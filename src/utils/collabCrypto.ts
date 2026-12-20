export const LIVE_SHARING_ENABLED = false;

export interface CollabInviteParams {
  roomId: string;
  keyString: string;
}

const HASH_PREFIX = 'collab=';
const ROOM_ID_PATTERN = /^[a-zA-Z0-9_-]{8,64}$/;
const KEY_PATTERN = /^[a-zA-Z0-9_-]{20,128}$/;

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlToBytes(input: string): Uint8Array {
  const normalized = input.replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function generateRoomId(): string {
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export function generateRoomKeyString(): string {
  const bytes = new Uint8Array(32); // 256-bit AES-GCM key
  crypto.getRandomValues(bytes);
  return bytesToBase64Url(bytes);
}

export async function importRoomKey(keyString: string): Promise<CryptoKey> {
  const raw = base64UrlToBytes(keyString);
  return crypto.subtle.importKey('raw', raw as BufferSource, { name: 'AES-GCM' }, false, [
    'encrypt',
    'decrypt',
  ]);
}

export interface EncryptedEnvelope {
  iv: string;
  ct: string;
}

export async function encryptPayload(
  key: CryptoKey,
  payload: unknown
): Promise<EncryptedEnvelope> {
  const iv = new Uint8Array(12);
  crypto.getRandomValues(iv);
  const encoded = new TextEncoder().encode(JSON.stringify(payload));
  const ciphertext = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: iv as BufferSource },
    key,
    encoded as BufferSource
  );
  return {
    iv: bytesToBase64Url(iv),
    ct: bytesToBase64Url(new Uint8Array(ciphertext)),
  };
}

export async function decryptPayload<T = unknown>(
  key: CryptoKey,
  envelope: EncryptedEnvelope
): Promise<T> {
  const iv = base64UrlToBytes(envelope.iv);
  const ct = base64UrlToBytes(envelope.ct);
  const plaintext = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: iv as BufferSource },
    key,
    ct as BufferSource
  );
  const text = new TextDecoder().decode(plaintext);
  return JSON.parse(text) as T;
}

export function buildCollabShareUrl(roomId: string, keyString: string): string {
  const base = `${window.location.origin}${window.location.pathname}${window.location.search}`;
  return `${base}#${HASH_PREFIX}${encodeURIComponent(roomId)},${encodeURIComponent(keyString)}`;
}

export function parseCollabInviteFromHash(hash = window.location.hash): CollabInviteParams | null {
  if (!hash) return null;
  const raw = hash.startsWith('#') ? hash.slice(1) : hash;
  const parts = raw.split('&');
  for (const part of parts) {
    if (!part.startsWith(HASH_PREFIX)) continue;
    const value = part.slice(HASH_PREFIX.length);
    const commaIdx = value.indexOf(',');
    if (commaIdx <= 0) return null;
    const roomId = decodeURIComponent(value.slice(0, commaIdx));
    const keyString = decodeURIComponent(value.slice(commaIdx + 1));
    if (ROOM_ID_PATTERN.test(roomId) && KEY_PATTERN.test(keyString)) {
      return { roomId, keyString };
    }
    return null;
  }
  return null;
}

export function clearCollabHashFromUrl(): void {
  const hash = window.location.hash;
  if (!hash || !hash.includes(HASH_PREFIX)) return;
  const cleanUrl = `${window.location.pathname}${window.location.search}`;
  window.history.replaceState(null, '', cleanUrl);
}

const COLLAB_COLORS = [
  { background: '#EEF2FF', stroke: '#4F46E5' },
  { background: '#ECFDF5', stroke: '#059669' },
  { background: '#FEF3C7', stroke: '#D97706' },
  { background: '#FFE4E6', stroke: '#E11D48' },
  { background: '#E0F2FE', stroke: '#0284C7' },
  { background: '#F3E8FF', stroke: '#7C3AED' },
  { background: '#FFEDD5', stroke: '#EA580C' },
  { background: '#CCFBF1', stroke: '#0D9488' },
];

export function pickCollaboratorColor(seed?: string): { background: string; stroke: string } {
  if (!seed) {
    return COLLAB_COLORS[Math.floor(Math.random() * COLLAB_COLORS.length)];
  }
  let hash = 0;
  for (let i = 0; i < seed.length; i++) {
    hash = (hash * 31 + seed.charCodeAt(i)) | 0;
  }
  return COLLAB_COLORS[Math.abs(hash) % COLLAB_COLORS.length];
}

const DISPLAY_NAME_KEY = 'sketchfolio_collab_name';

export function hasSavedCollabDisplayName(): boolean {
  try {
    const saved = window.localStorage.getItem(DISPLAY_NAME_KEY);
    return Boolean(saved && saved.trim());
  } catch {
    return false;
  }
}

export function getSavedCollabDisplayName(fallbackEmail?: string | null): string {
  try {
    const saved = window.localStorage.getItem(DISPLAY_NAME_KEY);
    if (saved && saved.trim()) return saved.trim().slice(0, 32);
  } catch {
    // Ignore storage errors
  }
  if (fallbackEmail) {
    const localPart = fallbackEmail.split('@')[0]?.trim();
    if (localPart) return localPart.slice(0, 32);
  }
  return `Guest ${Math.floor(100 + Math.random() * 900)}`;
}

export function saveCollabDisplayName(name: string): void {
  try {
    const clean = name.trim().slice(0, 32);
    if (clean) {
      window.localStorage.setItem(DISPLAY_NAME_KEY, clean);
    }
  } catch {
    // Ignore storage errors
  }
}

export interface CustomTurnConfig {
  url: string;
  username: string;
  credential: string;
}

const TURN_CONFIG_KEY = 'sketchfolio_collab_turn';

export function getSavedTurnConfig(): CustomTurnConfig | null {
  try {
    const raw = window.localStorage.getItem(TURN_CONFIG_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CustomTurnConfig>;
    const url = typeof parsed.url === 'string' ? parsed.url.trim() : '';
    if (!url || (!url.startsWith('turn:') && !url.startsWith('turns:'))) {
      return null;
    }
    return {
      url,
      username: typeof parsed.username === 'string' ? parsed.username.trim() : '',
      credential: typeof parsed.credential === 'string' ? parsed.credential : '',
    };
  } catch {
    return null;
  }
}

export function saveTurnConfig(config: CustomTurnConfig | null): void {
  try {
    if (!config || !config.url.trim()) {
      window.localStorage.removeItem(TURN_CONFIG_KEY);
      return;
    }
    window.localStorage.setItem(
      TURN_CONFIG_KEY,
      JSON.stringify({
        url: config.url.trim(),
        username: config.username.trim(),
        credential: config.credential,
      })
    );
  } catch {
    // Ignore storage errors
  }
}
