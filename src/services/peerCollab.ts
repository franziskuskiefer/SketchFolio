import Peer, { type DataConnection } from 'peerjs';
import type { BinaryFileData, BinaryFiles } from '@excalidraw/excalidraw/types';
import type { OrderedExcalidrawElement } from '@excalidraw/excalidraw/element/types';
import {
  type EncryptedEnvelope,
  decryptPayload,
  encryptPayload,
  getSavedTurnConfig,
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

export interface CollabViewportPayload {
  scrollX: number;
  scrollY: number;
  zoom: number;
}

export interface CollabInitSnapshot {
  noteName: string;
  viewBackgroundColor: string;
  elements: readonly OrderedExcalidrawElement[];
  fileIds: string[];
  scrollX?: number;
  scrollY?: number;
  zoom?: number;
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
      type: 'update_profile';
      senderId: string;
      username: string;
      color: { background: string; stroke: string };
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
      scrollX?: number;
      scrollY?: number;
      zoom?: number;
    }
  | {
      type: 'elements';
      senderId: string;
      elements: readonly OrderedExcalidrawElement[];
    }
  | {
      type: 'file';
      senderId: string;
      file: BinaryFileData;
    }
  | {
      type: 'pointer';
      senderId: string;
      pointer: CollabPointerPayload;
    }
  | {
      type: 'follow';
      senderId: string;
      targetId: string | null;
      action: 'FOLLOW' | 'UNFOLLOW';
    }
  | {
      type: 'viewport';
      senderId: string;
      viewport: CollabViewportPayload;
    }
  | {
      type: 'ping';
      senderId: string;
      ts: number;
    }
  | {
      type: 'pong';
      senderId: string;
      ts: number;
    }
  | {
      type: 'leave';
      senderId: string;
    };

/**
 * PeerJS JSON DataConnection enforces chunkedMTU = 16,300 bytes per frame.
 * Chunk every encrypted envelope above 10,000 chars into small JSON frames
 * so init snapshots, large strokes, and embedded images/PDFs never drop.
 */
interface WireChunkFrame {
  __sfChunk: 1;
  id: string;
  i: number;
  n: number;
  d: string;
}

const PEER_ID_PREFIX = 'sketchfolio-v1-';
const MAX_WIRE_CHUNK_CHARS = 10_000;
const MAX_DIRECT_ENVELOPE_CHARS = 12_000;
const BACKPRESSURE_BYTES = 512 * 1024;
const HEARTBEAT_INTERVAL_MS = 5_000;
const HEARTBEAT_TIMEOUT_MS = 14_000;
const CONNECT_TIMEOUT_MS = 20_000;

function isWireChunkFrame(value: unknown): value is WireChunkFrame {
  if (!value || typeof value !== 'object') return false;
  const c = value as Record<string, unknown>;
  return (
    c.__sfChunk === 1 &&
    typeof c.id === 'string' &&
    typeof c.i === 'number' &&
    typeof c.n === 'number' &&
    typeof c.d === 'string'
  );
}

function isEncryptedEnvelope(value: unknown): value is EncryptedEnvelope {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Record<string, unknown>;
  return typeof candidate.iv === 'string' && typeof candidate.ct === 'string';
}

function buildRtcConfig(): RTCConfiguration {
  const iceServers: RTCIceServer[] = [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
    { urls: 'stun:stun.cloudflare.com:3478' },
  ];

  const customTurn = getSavedTurnConfig();
  if (customTurn) {
    const urls = customTurn.url
      .split(',')
      .map((u) => u.trim())
      .filter((u) => u.startsWith('turn:') || u.startsWith('turns:'));
    if (urls.length > 0) {
      iceServers.push({
        urls,
        ...(customTurn.username ? { username: customTurn.username } : {}),
        ...(customTurn.credential ? { credential: customTurn.credential } : {}),
      });
    }
  }

  return {
    iceServers,
    iceCandidatePoolSize: 4,
  };
}

function waitForBufferDrain(conn: DataConnection): Promise<void> {
  const dc = (conn as unknown as { dataChannel?: RTCDataChannel }).dataChannel;
  if (!dc || dc.bufferedAmount <= BACKPRESSURE_BYTES) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      dc.removeEventListener('bufferedamountlow', done);
      resolve();
    };
    const timer = window.setTimeout(done, 40);
    dc.addEventListener('bufferedamountlow', done, { once: true });
  });
}

export interface PeerCollabCallbacks {
  onStatusChange: (status: CollabConnectionStatus, errorMessage?: string | null) => void;
  onParticipantsChange: (participants: CollabParticipant[]) => void;
  onInitReceived: (snapshot: CollabInitSnapshot) => void;
  onRemoteElements: (elements: readonly OrderedExcalidrawElement[], senderId: string) => void;
  onRemoteFile: (file: BinaryFileData) => void;
  onRemotePointer: (senderId: string, pointer: CollabPointerPayload) => void;
  onRemoteViewport?: (senderId: string, viewport: CollabViewportPayload) => void;
  onFollowedByChange?: (followerIds: string[]) => void;
  onPeerLeft: (peerId: string) => void;
  getSelfViewport?: () => CollabViewportPayload | null;
  getHostSnapshot?: () => {
    noteName: string;
    viewBackgroundColor: string;
    elements: readonly OrderedExcalidrawElement[];
    files: BinaryFiles;
    scrollX?: number;
    scrollY?: number;
    zoom?: number;
  } | null;
}

export class PeerCollabSession {
  readonly role: CollabRole;
  readonly roomId: string;
  readonly keyString: string;
  readonly selfId: string;
  username: string;
  color: { background: string; stroke: string };

  private peer: Peer | null = null;
  private cryptoKey: CryptoKey | null = null;
  private leaveEnvelope: EncryptedEnvelope | null = null;
  private connections = new Map<string, DataConnection>();
  private connQueues = new Map<string, Promise<void>>();
  private lastSeenAt = new Map<string, number>();
  private participants = new Map<string, CollabParticipant>();
  private followedBy = new Set<string>();
  private followingTargetId: string | null = null;
  private chunkBuffers = new Map<string, { total: number; parts: string[] }>();
  private chunkSeq = 0;
  private heartbeatTimer: number | null = null;
  private connectTimer: number | null = null;
  private callbacks: PeerCollabCallbacks;
  private destroyed = false;
  private handlePageUnloadBound: () => void;
  private handleVisibilityChangeBound: () => void;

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

    this.handlePageUnloadBound = () => {
      this.sendSyncLeave();
    };
    this.handleVisibilityChangeBound = () => {
      if (document.visibilityState === 'visible') {
        const now = Date.now();
        for (const peerId of this.connections.keys()) {
          this.lastSeenAt.set(peerId, now);
        }
      }
    };
  }

  async start(): Promise<void> {
    if (this.destroyed) return;
    this.callbacks.onStatusChange('connecting', null);
    this.emitParticipants();

    try {
      this.cryptoKey = await importRoomKey(this.keyString);
      this.leaveEnvelope = await encryptPayload(this.cryptoKey, {
        type: 'leave',
        senderId: this.selfId,
      } satisfies CollabMessage);
    } catch {
      this.callbacks.onStatusChange('error', 'Invalid encryption key in collaboration link.');
      return;
    }

    if (this.destroyed) return;

    window.addEventListener('pagehide', this.handlePageUnloadBound);
    window.addEventListener('beforeunload', this.handlePageUnloadBound);
    document.addEventListener('visibilitychange', this.handleVisibilityChangeBound);

    this.startHeartbeat();

    const peer = new Peer(this.selfId, {
      debug: 0,
      config: buildRtcConfig(),
    });
    this.peer = peer;

    this.callbacks.onStatusChange(
      'connecting',
      this.role === 'host' ? 'Opening room on signaling server...' : 'Contacting signaling server...'
    );

    peer.on('open', () => {
      if (this.destroyed) return;
      if (this.role === 'host') {
        this.callbacks.onStatusChange('connected', null);
      } else {
        this.callbacks.onStatusChange('connecting', 'Negotiating peer-to-peer connection...');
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
      } else if (errType === 'webrtc') {
        message = 'Peer-to-peer WebRTC negotiation failed. Try retrying or switching networks.';
      }
      this.clearConnectTimer();
      this.callbacks.onStatusChange('error', message);
    });
  }

  private clearConnectTimer(): void {
    if (this.connectTimer !== null) {
      window.clearTimeout(this.connectTimer);
      this.connectTimer = null;
    }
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

  private startHeartbeat(): void {
    if (this.heartbeatTimer !== null) {
      window.clearInterval(this.heartbeatTimer);
    }
    this.heartbeatTimer = window.setInterval(() => {
      if (this.destroyed || document.visibilityState === 'hidden') return;
      const now = Date.now();

      for (const [peerId, conn] of Array.from(this.connections.entries())) {
        const lastSeen = this.lastSeenAt.get(peerId) ?? now;
        const pc = (conn as unknown as { peerConnection?: RTCPeerConnection }).peerConnection;
        const isPcDead =
          pc?.connectionState === 'failed' ||
          pc?.connectionState === 'closed' ||
          pc?.iceConnectionState === 'failed' ||
          pc?.iceConnectionState === 'closed';

        if (!conn.open || isPcDead || now - lastSeen > HEARTBEAT_TIMEOUT_MS) {
          this.removePeer(peerId, true);
          try {
            conn.close();
          } catch {
            // Ignore close errors
          }
        } else {
          this.enqueueMessageToConn(conn, {
            type: 'ping',
            senderId: this.selfId,
            ts: now,
          });
        }
      }
    }, HEARTBEAT_INTERVAL_MS);
  }

  private removePeer(peerId: string, notifyHostDisconnect = false): void {
    const hadConn = this.connections.delete(peerId);
    this.connQueues.delete(peerId);
    this.lastSeenAt.delete(peerId);
    for (const key of Array.from(this.chunkBuffers.keys())) {
      if (key.startsWith(`${peerId}:`)) {
        this.chunkBuffers.delete(key);
      }
    }

    const hadParticipant = this.participants.delete(peerId);
    const hadFollower = this.followedBy.delete(peerId);
    if (hadFollower) {
      this.emitFollowedBy();
    }
    if (this.followingTargetId === peerId) {
      this.followingTargetId = null;
    }

    if (hadParticipant) {
      this.emitParticipants();
    }
    if (hadConn || hadParticipant) {
      this.callbacks.onPeerLeft(peerId);
    }

    if (this.role === 'host' && (hadConn || hadParticipant)) {
      if (notifyHostDisconnect) {
        this.broadcastMessage({
          type: 'leave',
          senderId: peerId,
        });
      }
      this.broadcastRoster();
    } else if (this.role === 'guest' && hadConn && !this.destroyed) {
      this.callbacks.onStatusChange('error', 'Disconnected from host. Your local copy is safe.');
    }
  }

  private attachConnection(conn: DataConnection): void {
    const peerId = conn.peer;
    let watchedPc: RTCPeerConnection | null = null;
    let openedOnce = false;

    const failBeforeOpen = (message: string) => {
      if (this.destroyed || openedOnce) return;
      this.clearConnectTimer();
      try {
        conn.close();
      } catch {
        // Ignore close errors
      }
      if (this.role === 'guest') {
        this.callbacks.onStatusChange('error', message);
      }
    };

    const handleDisconnect = () => {
      if (!openedOnce) {
        failBeforeOpen(
          'Could not connect peer-to-peer between these networks. A strict firewall or NAT may require a TURN relay server (configurable in Live Collaboration settings).'
        );
        return;
      }
      if (this.connections.get(peerId) !== conn) return;
      this.removePeer(peerId, true);
    };

    const watchPeerConnection = () => {
      const pc = (conn as unknown as { peerConnection?: RTCPeerConnection }).peerConnection;
      if (!pc || pc === watchedPc) return;
      watchedPc = pc;
      const checkState = () => {
        const failed =
          pc.connectionState === 'failed' ||
          pc.connectionState === 'closed' ||
          pc.iceConnectionState === 'failed' ||
          pc.iceConnectionState === 'closed';
        if (failed) {
          handleDisconnect();
        }
      };
      pc.addEventListener('connectionstatechange', checkState);
      pc.addEventListener('iceconnectionstatechange', checkState);
    };

    if (this.role === 'guest') {
      this.clearConnectTimer();
      this.connectTimer = window.setTimeout(() => {
        if (!conn.open && !openedOnce && !this.destroyed) {
          failBeforeOpen(
            'Timed out connecting peer-to-peer. One network may block direct WebRTC — try retrying or configure a TURN relay server in Live Collaboration settings.'
          );
        }
      }, CONNECT_TIMEOUT_MS);
    }

    // Attach pre-open ICE listeners so cross-network failures report quickly
    conn.on('iceStateChanged', (state: RTCIceConnectionState) => {
      if (state === 'failed' || state === 'closed') {
        handleDisconnect();
      }
    });
    watchPeerConnection();

    conn.on('open', () => {
      if (this.destroyed) {
        conn.close();
        return;
      }
      openedOnce = true;
      this.clearConnectTimer();
      this.connections.set(peerId, conn);
      this.lastSeenAt.set(peerId, Date.now());
      watchPeerConnection();

      this.enqueueMessageToConn(conn, {
        type: 'hello',
        senderId: this.selfId,
        username: this.username,
        color: this.color,
        role: this.role,
      });

      if (this.role === 'guest') {
        this.callbacks.onStatusChange('connected', null);
      }
    });

    conn.on('data', (raw) => {
      if (this.destroyed || !this.cryptoKey) return;
      this.lastSeenAt.set(peerId, Date.now());
      if (isWireChunkFrame(raw)) {
        this.handleIncomingChunkFrame(conn, raw);
        return;
      }
      if (isEncryptedEnvelope(raw)) {
        void this.handleIncomingEnvelope(conn, raw);
      }
    });

    conn.on('close', handleDisconnect);
    // Do NOT tear down the connection on non-fatal PeerJS errors (e.g. message-too-big).
    // PeerJS will emit 'close' if the channel actually closes.
    conn.on('error', () => {
      // Non-fatal transport warning ignored to keep session alive
    });
  }

  private handleIncomingChunkFrame(conn: DataConnection, frame: WireChunkFrame): void {
    const bufferKey = `${conn.peer}:${frame.id}`;
    let entry = this.chunkBuffers.get(bufferKey);
    if (!entry || entry.total !== frame.n) {
      entry = { total: frame.n, parts: new Array<string>(frame.n) };
      this.chunkBuffers.set(bufferKey, entry);
    }
    if (frame.i < 0 || frame.i >= frame.n) return;
    entry.parts[frame.i] = frame.d;

    for (let i = 0; i < entry.total; i++) {
      if (entry.parts[i] === undefined) return;
    }

    this.chunkBuffers.delete(bufferKey);
    try {
      const parsed = JSON.parse(entry.parts.join('')) as unknown;
      if (isEncryptedEnvelope(parsed)) {
        void this.handleIncomingEnvelope(conn, parsed);
      }
    } catch {
      // Ignore malformed chunk sequence
    }
  }

  private sendInitToGuest(conn: DataConnection): void {
    const snapshot = this.callbacks.getHostSnapshot?.();
    if (!snapshot) return;
    const fileEntries = Object.values(snapshot.files ?? {});

    this.enqueueMessageToConn(conn, {
      type: 'init',
      noteName: snapshot.noteName,
      viewBackgroundColor: snapshot.viewBackgroundColor,
      elements: snapshot.elements,
      fileIds: fileEntries.map((f) => f.id),
      scrollX: snapshot.scrollX,
      scrollY: snapshot.scrollY,
      zoom: snapshot.zoom,
    });

    for (const file of fileEntries) {
      this.enqueueMessageToConn(conn, {
        type: 'file',
        senderId: this.selfId,
        file,
      });
    }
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
          // Send initial snapshot AFTER receiving guest's hello so we know
          // the guest's DataChannel, crypto key, and data listener are ready.
          if (msg.role === 'guest') {
            this.sendInitToGuest(sourceConn);
          }
        }
        break;
      }

      case 'update_profile': {
        if (msg.senderId === this.selfId) break;
        const cleanName = (msg.username || 'Guest').trim().slice(0, 32) || 'Guest';
        const existing = this.participants.get(msg.senderId);
        this.participants.set(msg.senderId, {
          id: msg.senderId,
          username: cleanName,
          color: msg.color,
          role: existing?.role ?? 'guest',
          isSelf: false,
        });
        this.emitParticipants();
        if (this.role === 'host') {
          this.relayEnvelopeExcept(sourceConn.peer, envelope);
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
          const removedIds: string[] = [];
          for (const oldId of this.participants.keys()) {
            if (!next.has(oldId)) {
              removedIds.push(oldId);
            }
          }
          this.participants = next;
          let followerChanged = false;
          for (const removedId of removedIds) {
            if (this.followedBy.delete(removedId)) {
              followerChanged = true;
            }
            if (this.followingTargetId === removedId) {
              this.followingTargetId = null;
            }
            this.callbacks.onPeerLeft(removedId);
          }
          if (followerChanged) {
            this.emitFollowedBy();
          }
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
            scrollX: typeof msg.scrollX === 'number' ? msg.scrollX : undefined,
            scrollY: typeof msg.scrollY === 'number' ? msg.scrollY : undefined,
            zoom: typeof msg.zoom === 'number' ? msg.zoom : undefined,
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

      case 'file': {
        if (msg.senderId !== this.selfId && msg.file && typeof msg.file.id === 'string') {
          this.callbacks.onRemoteFile(msg.file);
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

      case 'follow': {
        if (msg.senderId === this.selfId) break;
        if (msg.action === 'FOLLOW' && msg.targetId === this.selfId) {
          if (!this.followedBy.has(msg.senderId)) {
            this.followedBy.add(msg.senderId);
            this.emitFollowedBy();
          }
          const selfViewport = this.callbacks.getSelfViewport?.();
          if (selfViewport) {
            this.sendViewportImmediate(selfViewport, msg.senderId);
          }
        } else if (msg.action === 'UNFOLLOW') {
          if (this.followedBy.delete(msg.senderId)) {
            this.emitFollowedBy();
          }
        } else if (msg.action === 'FOLLOW' && msg.targetId !== this.selfId) {
          // If this sender switched to following someone else, remove them from our followers
          if (this.followedBy.delete(msg.senderId)) {
            this.emitFollowedBy();
          }
        }
        if (this.role === 'host') {
          this.relayEnvelopeExcept(sourceConn.peer, envelope);
        }
        break;
      }

      case 'viewport': {
        if (msg.senderId !== this.selfId && msg.viewport) {
          this.callbacks.onRemoteViewport?.(msg.senderId, msg.viewport);
          if (this.role === 'host') {
            this.relayEnvelopeExcept(sourceConn.peer, envelope);
          }
        }
        break;
      }

      case 'ping': {
        if (msg.senderId !== this.selfId && sourceConn.open) {
          this.enqueueMessageToConn(sourceConn, {
            type: 'pong',
            senderId: this.selfId,
            ts: msg.ts,
          });
        }
        break;
      }

      case 'pong': {
        // lastSeenAt was already updated when frame arrived
        break;
      }

      case 'leave': {
        const departingId = msg.senderId;
        if (departingId === this.selfId) break;
        if (this.role === 'host') {
          this.relayEnvelopeExcept(sourceConn.peer, envelope);
          const departingConn = this.connections.get(departingId);
          this.removePeer(departingId, false);
          if (departingConn) {
            try {
              departingConn.close();
            } catch {
              // Ignore close errors
            }
          }
        } else {
          if (this.connections.has(departingId)) {
            this.removePeer(departingId, false);
          } else {
            const hadParticipant = this.participants.delete(departingId);
            const hadFollower = this.followedBy.delete(departingId);
            if (hadFollower) this.emitFollowedBy();
            if (this.followingTargetId === departingId) this.followingTargetId = null;
            if (hadParticipant) this.emitParticipants();
            this.callbacks.onPeerLeft(departingId);
          }
        }
        break;
      }
    }
  }

  private async sendEnvelopeFrames(conn: DataConnection, envelope: EncryptedEnvelope): Promise<void> {
    if (!conn.open || this.destroyed) return;
    const serialized = JSON.stringify(envelope);

    if (serialized.length <= MAX_DIRECT_ENVELOPE_CHARS) {
      await waitForBufferDrain(conn);
      if (conn.open && !this.destroyed) {
        conn.send(envelope);
      }
      return;
    }

    const chunkId = `${++this.chunkSeq}-${Math.random().toString(36).slice(2, 6)}`;
    const total = Math.ceil(serialized.length / MAX_WIRE_CHUNK_CHARS);
    for (let i = 0; i < total; i++) {
      if (!conn.open || this.destroyed) return;
      await waitForBufferDrain(conn);
      if (!conn.open || this.destroyed) return;
      const frame: WireChunkFrame = {
        __sfChunk: 1,
        id: chunkId,
        i,
        n: total,
        d: serialized.slice(i * MAX_WIRE_CHUNK_CHARS, (i + 1) * MAX_WIRE_CHUNK_CHARS),
      };
      conn.send(frame);
    }
  }

  private enqueueEnvelopeToConn(conn: DataConnection, envelope: EncryptedEnvelope): void {
    const peerId = conn.peer;
    const prev = this.connQueues.get(peerId) ?? Promise.resolve();
    const next = prev
      .then(() => this.sendEnvelopeFrames(conn, envelope))
      .catch(() => {
        // Keep queue alive for subsequent messages
      });
    this.connQueues.set(peerId, next);
  }

  private enqueueMessageToConn(conn: DataConnection, message: CollabMessage): void {
    if (!this.cryptoKey || !conn.open || this.destroyed) return;
    const key = this.cryptoKey;
    const peerId = conn.peer;
    const prev = this.connQueues.get(peerId) ?? Promise.resolve();
    const next = prev
      .then(async () => {
        if (!conn.open || this.destroyed) return;
        const envelope = await encryptPayload(key, message);
        await this.sendEnvelopeFrames(conn, envelope);
      })
      .catch(() => {
        // Keep queue alive for subsequent messages
      });
    this.connQueues.set(peerId, next);
  }

  private relayEnvelopeExcept(excludedPeerId: string, envelope: EncryptedEnvelope): void {
    for (const [peerId, conn] of this.connections.entries()) {
      if (peerId === excludedPeerId || !conn.open) continue;
      this.enqueueEnvelopeToConn(conn, envelope);
    }
  }

  private broadcastMessage(message: CollabMessage): void {
    if (!this.cryptoKey || this.destroyed || this.connections.size === 0) return;
    const key = this.cryptoKey;
    void encryptPayload(key, message)
      .then((envelope) => {
        if (this.destroyed) return;
        for (const conn of this.connections.values()) {
          if (conn.open) {
            this.enqueueEnvelopeToConn(conn, envelope);
          }
        }
      })
      .catch(() => {
        // Ignore encryption failure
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

  private emitFollowedBy(): void {
    this.callbacks.onFollowedByChange?.(Array.from(this.followedBy.values()));
  }

  private sendSyncLeave(): void {
    if (!this.leaveEnvelope) return;
    for (const conn of this.connections.values()) {
      if (!conn.open) continue;
      try {
        conn.send(this.leaveEnvelope);
      } catch {
        // Ignore send errors while tearing down
      }
    }
  }

  private sendViewportImmediate(viewport: CollabViewportPayload, targetPeerId?: string): void {
    if (this.connections.size === 0 || this.destroyed) return;
    const message: CollabMessage = {
      type: 'viewport',
      senderId: this.selfId,
      viewport,
    };
    if (targetPeerId && this.role === 'host') {
      const targetConn = this.connections.get(targetPeerId);
      if (targetConn && targetConn.open) {
        this.enqueueMessageToConn(targetConn, message);
        return;
      }
    }
    this.broadcastMessage(message);
  }

  updateProfile(username: string, color: { background: string; stroke: string }): void {
    const cleanName = username.trim().slice(0, 32) || 'Guest';
    this.username = cleanName;
    this.color = color;
    this.participants.set(this.selfId, {
      id: this.selfId,
      username: cleanName,
      color,
      role: this.role,
      isSelf: true,
    });
    this.emitParticipants();
    this.broadcastMessage({
      type: 'update_profile',
      senderId: this.selfId,
      username: cleanName,
      color,
    });
    if (this.role === 'host') {
      this.broadcastRoster();
    }
  }

  setFollowing(targetId: string | null): void {
    const nextTarget = targetId && targetId !== this.selfId ? targetId : null;
    const prevTarget = this.followingTargetId;
    if (prevTarget === nextTarget) return;

    if (prevTarget) {
      this.broadcastMessage({
        type: 'follow',
        senderId: this.selfId,
        targetId: prevTarget,
        action: 'UNFOLLOW',
      });
    }
    this.followingTargetId = nextTarget;
    if (nextTarget) {
      this.broadcastMessage({
        type: 'follow',
        senderId: this.selfId,
        targetId: nextTarget,
        action: 'FOLLOW',
      });
    }
  }

  hasFollowers(): boolean {
    return this.followedBy.size > 0;
  }

  broadcastViewport(viewport: CollabViewportPayload): void {
    if (this.followedBy.size === 0 || this.connections.size === 0) return;
    this.broadcastMessage({
      type: 'viewport',
      senderId: this.selfId,
      viewport,
    });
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
    this.broadcastMessage({
      type: 'file',
      senderId: this.selfId,
      file,
    });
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

    window.removeEventListener('pagehide', this.handlePageUnloadBound);
    window.removeEventListener('beforeunload', this.handlePageUnloadBound);
    document.removeEventListener('visibilitychange', this.handleVisibilityChangeBound);

    if (this.heartbeatTimer !== null) {
      window.clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    this.clearConnectTimer();

    this.sendSyncLeave();

    const connsToClose = Array.from(this.connections.values());
    const peerToDestroy = this.peer;
    this.peer = null;
    this.connections.clear();
    this.connQueues.clear();
    this.lastSeenAt.clear();
    this.participants.clear();
    this.followedBy.clear();
    this.followingTargetId = null;
    this.chunkBuffers.clear();

    const finishClose = () => {
      for (const conn of connsToClose) {
        try {
          conn.close();
        } catch {
          // Ignore close errors
        }
      }
      if (peerToDestroy) {
        try {
          peerToDestroy.destroy();
        } catch {
          // Ignore destroy errors
        }
      }
    };

    if (connsToClose.length > 0 && this.leaveEnvelope) {
      window.setTimeout(finishClose, 60);
    } else {
      finishClose();
    }

    this.callbacks.onStatusChange('closed', null);
  }
}
