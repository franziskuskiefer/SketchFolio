import Peer, { type DataConnection } from 'peerjs';
import type { BinaryFileData, BinaryFiles } from '@excalidraw/excalidraw/types';
import type { OrderedExcalidrawElement } from '@excalidraw/excalidraw/element/types';
import {
  type EncryptedEnvelope,
  decryptPayload,
  encryptPayload,
  importRoomKey,
} from '../utils/collabCrypto';

export type CollabRole = 'host' | 'guest';
export type CollabConnectionStatus = 'idle' | 'connecting' | 'connected' | 'error' | 'closed';

export interface CollabParticipant {
  id: string;
  username: string;
  color: { background: string; stroke: string };
  role: CollabRole;
  isSelf?: boolean;
}

export interface CollabPointerPayload {
  x: number;
  y: number;
  tool: 'pointer' | 'laser';
  button: 'up' | 'down';
  selectedElementIds: Record<string, true>;
}

export interface CollabInitSnapshot {
  noteName: string;
  viewBackgroundColor: string;
  elements: readonly OrderedExcalidrawElement[];
  fileIds: string[];
}

type CollabMessage =
  | {
      type: 'hello';
      senderId: string;
      username: string;
      color: { background: string; stroke: string };
      role: CollabRole;
    }
  | {
      type: 'roster';
      participants: CollabParticipant[];
    }
  | {
      type: 'init';
      noteName: string;
      viewBackgroundColor: string;
      elements: readonly OrderedExcalidrawElement[];
      fileIds: string[];
    }
  | {
      type: 'elements';
      senderId: string;
      elements: readonly OrderedExcalidrawElement[];
    }
  | {
      type: 'file_chunk';
      senderId: string;
      fileId: string;
      chunkIndex: number;
      totalChunks: number;
      data: string;
    }
  | {
      type: 'pointer';
      senderId: string;
      pointer: CollabPointerPayload;
    }
  | {
      type: 'leave';
      senderId: string;
    };

const PEER_ID_PREFIX = 'sketchfolio-v1-';
const FILE_CHUNK_SIZE = 48 * 1024;

function isEncryptedEnvelope(value: unknown): value is EncryptedEnvelope {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Record<string, unknown>;
  return typeof candidate.iv === 'string' && typeof candidate.ct === 'string';
}

const RTC_CONFIG: RTCConfiguration = {
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
    { urls: 'stun:stun2.l.google.com:19302' },
  ],
};

export interface PeerCollabCallbacks {
  onStatusChange: (status: CollabConnectionStatus, errorMessage?: string | null) => void;
  onParticipantsChange: (participants: CollabParticipant[]) => void;
  onInitReceived: (snapshot: CollabInitSnapshot) => void;
  onRemoteElements: (elements: readonly OrderedExcalidrawElement[], senderId: string) => void;
  onRemoteFile: (file: BinaryFileData) => void;
  onRemotePointer: (senderId: string, pointer: CollabPointerPayload) => void;
  onPeerLeft: (peerId: string) => void;
  getHostSnapshot?: () => {
    noteName: string;
    viewBackgroundColor: string;
    elements: readonly OrderedExcalidrawElement[];
    files: BinaryFiles;
  } | null;
}

export class PeerCollabSession {
  readonly role: CollabRole;
  readonly roomId: string;
  readonly keyString: string;
  readonly selfId: string;
  readonly username: string;
  readonly color: { background: string; stroke: string };

  private peer: Peer | null = null;
  private cryptoKey: CryptoKey | null = null;
  private connections = new Map<string, DataConnection>();
  private participants = new Map<string, CollabParticipant>();
  private fileBuffers = new Map<string, { total: number; chunks: string[] }>();
  private callbacks: PeerCollabCallbacks;
  private destroyed = false;
  private sendQueue: Promise<void> = Promise.resolve();

  constructor(params: {
    role: CollabRole;
    roomId: string;
    keyString: string;
    username: string;
    color: { background: string; stroke: string };
    callbacks: PeerCollabCallbacks;
  }) {
    this.role = params.role;
    this.roomId = params.roomId;
    this.keyString = params.keyString;
    this.username = params.username;
    this.color = params.color;
    this.callbacks = params.callbacks;
    this.selfId =
      params.role === 'host'
        ? `${PEER_ID_PREFIX}${params.roomId}`
        : `${PEER_ID_PREFIX}${params.roomId}-g-${Math.random().toString(36).slice(2, 10)}`;

    this.participants.set(this.selfId, {
      id: this.selfId,
      username: this.username,
      color: this.color,
      role: this.role,
      isSelf: true,
    });
  }

  async start(): Promise<void> {
    if (this.destroyed) return;
    this.callbacks.onStatusChange('connecting', null);
    this.emitParticipants();

    try {
      this.cryptoKey = await importRoomKey(this.keyString);
    } catch {
      this.callbacks.onStatusChange('error', 'Invalid encryption key in collaboration link.');
      return;
    }

    if (this.destroyed) return;

    const peer = new Peer(this.selfId, {
      debug: 0,
      config: RTC_CONFIG,
    });
    this.peer = peer;

    peer.on('open', () => {
      if (this.destroyed) return;
      if (this.role === 'host') {
        this.callbacks.onStatusChange('connected', null);
      } else {
        this.connectToHost();
      }
    });

    peer.on('connection', (conn) => {
      if (this.destroyed || this.role !== 'host') {
        conn.close();
        return;
      }
      this.attachConnection(conn);
    });

    peer.on('disconnected', () => {
      if (this.destroyed) return;
      // Attempt signaling reconnection without dropping active WebRTC data channels
      try {
        peer.reconnect();
      } catch {
        // Ignore reconnect errors while closing
      }
    });

    peer.on('error', (err) => {
      if (this.destroyed) return;
      const errType = (err as { type?: string })?.type;
      let message = err.message || 'Could not establish live session.';
      if (errType === 'peer-unavailable') {
        message = 'Host is offline or this room has ended.';
      } else if (errType === 'unavailable-id') {
        message = 'This room ID is already active in another tab.';
      } else if (errType === 'network' || errType === 'server-error') {
        message = 'Unable to reach PeerJS signaling server. Check your internet connection.';
      }
      this.callbacks.onStatusChange('error', message);
    });
  }

  private connectToHost(): void {
    if (!this.peer || this.destroyed) return;
    const hostPeerId = `${PEER_ID_PREFIX}${this.roomId}`;
    const conn = this.peer.connect(hostPeerId, {
      reliable: true,
      serialization: 'json',
    });
    this.attachConnection(conn);
  }

  private attachConnection(conn: DataConnection): void {
    const peerId = conn.peer;

    conn.on('open', () => {
      if (this.destroyed) {
        conn.close();
        return;
      }
      this.connections.set(peerId, conn);

      void this.sendEncryptedToConn(conn, {
        type: 'hello',
        senderId: this.selfId,
        username: this.username,
        color: this.color,
        role: this.role,
      });

      if (this.role === 'guest') {
        this.callbacks.onStatusChange('connected', null);
      } else if (this.role === 'host') {
        const snapshot = this.callbacks.getHostSnapshot?.();
        if (snapshot) {
          const fileEntries = Object.values(snapshot.files ?? {});
          void this.sendEncryptedToConn(conn, {
            type: 'init',
            noteName: snapshot.noteName,
            viewBackgroundColor: snapshot.viewBackgroundColor,
            elements: snapshot.elements,
            fileIds: fileEntries.map((f) => f.id),
          });
          for (const file of fileEntries) {
            void this.sendFileToConn(conn, file, this.selfId);
          }
        }
      }
    });

    conn.on('data', (raw) => {
      if (this.destroyed || !this.cryptoKey) return;
      if (!isEncryptedEnvelope(raw)) return;
      void this.handleIncomingEnvelope(conn, raw);
    });

    const handleDisconnect = () => {
      if (this.connections.get(peerId) === conn) {
        this.connections.delete(peerId);
      }
      const hadParticipant = this.participants.delete(peerId);
      if (hadParticipant) {
        this.emitParticipants();
      }
      this.callbacks.onPeerLeft(peerId);

      if (this.role === 'host') {
        this.broadcastRoster();
      } else if (!this.destroyed) {
        this.callbacks.onStatusChange('error', 'Disconnected from host. Your local copy is safe.');
      }
    };

    conn.on('close', handleDisconnect);
    conn.on('error', handleDisconnect);
  }

  private async handleIncomingEnvelope(
    sourceConn: DataConnection,
    envelope: EncryptedEnvelope
  ): Promise<void> {
    if (!this.cryptoKey || this.destroyed) return;

    let msg: CollabMessage;
    try {
      msg = await decryptPayload<CollabMessage>(this.cryptoKey, envelope);
    } catch {
      // Ignore malformed or wrong-key packets
      return;
    }

    if (this.destroyed || !msg || typeof msg !== 'object') return;

    switch (msg.type) {
      case 'hello': {
        this.participants.set(msg.senderId, {
          id: msg.senderId,
          username: (msg.username || 'Guest').slice(0, 32),
          color: msg.color,
          role: msg.role,
          isSelf: false,
        });
        this.emitParticipants();
        if (this.role === 'host') {
          this.broadcastRoster();
        }
        break;
      }

      case 'roster': {
        if (this.role === 'guest') {
          const next = new Map<string, CollabParticipant>();
          for (const p of msg.participants) {
            next.set(p.id, { ...p, isSelf: p.id === this.selfId });
          }
          if (!next.has(this.selfId)) {
            next.set(this.selfId, {
              id: this.selfId,
              username: this.username,
              color: this.color,
              role: this.role,
              isSelf: true,
            });
          }
          this.participants = next;
          this.emitParticipants();
        }
        break;
      }

      case 'init': {
        if (this.role === 'guest') {
          this.callbacks.onInitReceived({
            noteName: msg.noteName || 'Shared Note',
            viewBackgroundColor: msg.viewBackgroundColor || '#ffffff',
            elements: Array.isArray(msg.elements) ? msg.elements : [],
            fileIds: Array.isArray(msg.fileIds) ? msg.fileIds : [],
          });
        }
        break;
      }

      case 'elements': {
        if (msg.senderId !== this.selfId && Array.isArray(msg.elements)) {
          this.callbacks.onRemoteElements(msg.elements, msg.senderId);
          if (this.role === 'host') {
            this.relayEnvelopeExcept(sourceConn.peer, envelope);
          }
        }
        break;
      }

      case 'file_chunk': {
        if (msg.senderId !== this.selfId) {
          this.handleIncomingFileChunk(msg);
          if (this.role === 'host') {
            this.relayEnvelopeExcept(sourceConn.peer, envelope);
          }
        }
        break;
      }

      case 'pointer': {
        if (msg.senderId !== this.selfId && msg.pointer) {
          this.callbacks.onRemotePointer(msg.senderId, msg.pointer);
          if (this.role === 'host') {
            this.relayEnvelopeExcept(sourceConn.peer, envelope);
          }
        }
        break;
      }

      case 'leave': {
        this.participants.delete(msg.senderId);
        this.emitParticipants();
        this.callbacks.onPeerLeft(msg.senderId);
        if (this.role === 'host') {
          this.broadcastRoster();
        }
        break;
      }
    }
  }

  private handleIncomingFileChunk(msg: Extract<CollabMessage, { type: 'file_chunk' }>): void {
    const bufferKey = `${msg.senderId}:${msg.fileId}`;
    let entry = this.fileBuffers.get(bufferKey);
    if (!entry || entry.total !== msg.totalChunks) {
      entry = { total: msg.totalChunks, chunks: new Array<string>(msg.totalChunks) };
      this.fileBuffers.set(bufferKey, entry);
    }
    entry.chunks[msg.chunkIndex] = msg.data;

    let complete = true;
    for (let i = 0; i < entry.total; i++) {
      if (entry.chunks[i] === undefined) {
        complete = false;
        break;
      }
    }

    if (complete) {
      this.fileBuffers.delete(bufferKey);
      try {
        const fileData = JSON.parse(entry.chunks.join('')) as BinaryFileData;
        if (fileData && typeof fileData.id === 'string' && typeof fileData.dataURL === 'string') {
          this.callbacks.onRemoteFile(fileData);
        }
      } catch {
        // Ignore malformed file payload
      }
    }
  }

  private relayEnvelopeExcept(excludedPeerId: string, envelope: EncryptedEnvelope): void {
    for (const [peerId, conn] of this.connections.entries()) {
      if (peerId === excludedPeerId || !conn.open) continue;
      try {
        conn.send(envelope);
      } catch {
        // Ignore send errors on closing channels
      }
    }
  }

  private sendEncryptedToConn(conn: DataConnection, message: CollabMessage): Promise<void> {
    if (!this.cryptoKey || !conn.open || this.destroyed) {
      return Promise.resolve();
    }
    const key = this.cryptoKey;
    return encryptPayload(key, message)
      .then((envelope) => {
        if (conn.open && !this.destroyed) {
          conn.send(envelope);
        }
      })
      .catch(() => {
        // Ignore transient send errors
      });
  }

  private broadcastMessage(message: CollabMessage): void {
    if (!this.cryptoKey || this.destroyed || this.connections.size === 0) return;
    const key = this.cryptoKey;
    this.sendQueue = this.sendQueue
      .then(async () => {
        if (this.destroyed || this.connections.size === 0) return;
        const envelope = await encryptPayload(key, message);
        for (const conn of this.connections.values()) {
          if (conn.open) {
            try {
              conn.send(envelope);
            } catch {
              // Ignore closing channels
            }
          }
        }
      })
      .catch(() => {
        // Keep queue alive
      });
  }

  private broadcastRoster(): void {
    this.broadcastMessage({
      type: 'roster',
      participants: Array.from(this.participants.values()).map((p) => ({
        ...p,
        isSelf: undefined,
      })),
    });
  }

  private emitParticipants(): void {
    this.callbacks.onParticipantsChange(Array.from(this.participants.values()));
  }

  private async sendFileToConn(
    conn: DataConnection,
    file: BinaryFileData,
    senderId: string
  ): Promise<void> {
    const serialized = JSON.stringify(file);
    const totalChunks = Math.max(1, Math.ceil(serialized.length / FILE_CHUNK_SIZE));
    for (let chunkIndex = 0; chunkIndex < totalChunks; chunkIndex++) {
      if (this.destroyed || !conn.open) return;
      const data = serialized.slice(chunkIndex * FILE_CHUNK_SIZE, (chunkIndex + 1) * FILE_CHUNK_SIZE);
      await this.sendEncryptedToConn(conn, {
        type: 'file_chunk',
        senderId,
        fileId: file.id,
        chunkIndex,
        totalChunks,
        data,
      });
    }
  }

  broadcastElements(elements: readonly OrderedExcalidrawElement[]): void {
    if (elements.length === 0) return;
    this.broadcastMessage({
      type: 'elements',
      senderId: this.selfId,
      elements,
    });
  }

  broadcastFile(file: BinaryFileData): void {
    if (this.connections.size === 0) return;
    const serialized = JSON.stringify(file);
    const totalChunks = Math.max(1, Math.ceil(serialized.length / FILE_CHUNK_SIZE));
    for (let chunkIndex = 0; chunkIndex < totalChunks; chunkIndex++) {
      const data = serialized.slice(chunkIndex * FILE_CHUNK_SIZE, (chunkIndex + 1) * FILE_CHUNK_SIZE);
      this.broadcastMessage({
        type: 'file_chunk',
        senderId: this.selfId,
        fileId: file.id,
        chunkIndex,
        totalChunks,
        data,
      });
    }
  }

  broadcastPointer(pointer: CollabPointerPayload): void {
    this.broadcastMessage({
      type: 'pointer',
      senderId: this.selfId,
      pointer,
    });
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;

    for (const conn of this.connections.values()) {
      try {
        conn.close();
      } catch {
        // Ignore close errors
      }
    }
    this.connections.clear();
    this.participants.clear();
    this.fileBuffers.clear();

    if (this.peer) {
      try {
        this.peer.destroy();
      } catch {
        // Ignore destroy errors
      }
      this.peer = null;
    }

    this.callbacks.onStatusChange('closed', null);
  }
}
