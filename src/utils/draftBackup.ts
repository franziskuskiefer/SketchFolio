import type { PendingNoteDraft } from '../types/notes';

const DB_NAME = 'sketchfolio_local_drafts';
const STORE_NAME = 'drafts';
const DB_VERSION = 1;

// Serialize IndexedDB writes/deletes per note so an older delete can never wipe a newer draft.
const noteOpChains = new Map<string, Promise<void>>();
const latestQueuedRevision = new Map<string, number>();

function enqueueNoteOp(noteId: string, op: () => Promise<void>): Promise<void> {
  const previous = noteOpChains.get(noteId) ?? Promise.resolve();
  const next = previous
    .catch(() => {
      // Never let a prior failure break the queue for future writes
    })
    .then(op)
    .finally(() => {
      if (noteOpChains.get(noteId) === next) {
        noteOpChains.delete(noteId);
      }
    });
  noteOpChains.set(noteId, next);
  return next;
}

function openDraftDb(): Promise<IDBDatabase | null> {
  if (typeof window === 'undefined' || !('indexedDB' in window)) {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    try {
      const request = window.indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME, { keyPath: 'noteId' });
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export function savePendingDraftBackup(draft: PendingNoteDraft): Promise<void> {
  const revision = draft.revision ?? 0;
  const currentMax = latestQueuedRevision.get(draft.noteId) ?? -1;
  if (revision >= currentMax) {
    latestQueuedRevision.set(draft.noteId, revision);
  }

  return enqueueNoteOp(draft.noteId, async () => {
    const db = await openDraftDb();
    if (!db) return;
    await new Promise<void>((resolve) => {
      try {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        const store = tx.objectStore(STORE_NAME);
        const existingReq = store.get(draft.noteId);
        existingReq.onsuccess = () => {
          const existing = existingReq.result as PendingNoteDraft | undefined;
          const existingRev = existing?.revision ?? -1;
          const incomingRev = draft.revision ?? 0;
          // Never overwrite a newer backed-up revision with an older write
          if (existing && existingRev > incomingRev) {
            return;
          }
          store.put(draft);
        };
        tx.oncomplete = () => {
          db.close();
          resolve();
        };
        tx.onerror = () => {
          db.close();
          resolve();
        };
      } catch {
        db.close();
        resolve();
      }
    });
  });
}

export function deletePendingDraftBackup(noteId: string, maxRevision?: number): Promise<void> {
  return enqueueNoteOp(noteId, async () => {
    if (typeof maxRevision === 'number') {
      const queuedRev = latestQueuedRevision.get(noteId);
      if (typeof queuedRev === 'number' && queuedRev > maxRevision) {
        return;
      }
    }

    const db = await openDraftDb();
    if (!db) return;
    await new Promise<void>((resolve) => {
      try {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        const store = tx.objectStore(STORE_NAME);
        if (typeof maxRevision === 'number') {
          const existingReq = store.get(noteId);
          existingReq.onsuccess = () => {
            const existing = existingReq.result as PendingNoteDraft | undefined;
            const existingRev = existing?.revision ?? -1;
            if (existing && existingRev > maxRevision) {
              return;
            }
            store.delete(noteId);
            if ((latestQueuedRevision.get(noteId) ?? -1) <= maxRevision) {
              latestQueuedRevision.delete(noteId);
            }
          };
        } else {
          store.delete(noteId);
          latestQueuedRevision.delete(noteId);
        }
        tx.oncomplete = () => {
          db.close();
          resolve();
        };
        tx.onerror = () => {
          db.close();
          resolve();
        };
      } catch {
        db.close();
        resolve();
      }
    });
  });
}

export async function flushPendingDraftBackups(noteId?: string): Promise<void> {
  if (noteId) {
    const chain = noteOpChains.get(noteId);
    if (chain) await chain;
    return;
  }
  const pending = Array.from(noteOpChains.values());
  if (pending.length > 0) {
    await Promise.allSettled(pending);
  }
}

export async function loadAllPendingDraftBackups(): Promise<Record<string, PendingNoteDraft>> {
  await flushPendingDraftBackups();
  const db = await openDraftDb();
  if (!db) return {};
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).getAll();
      req.onsuccess = () => {
        db.close();
        const result: Record<string, PendingNoteDraft> = {};
        const rows = Array.isArray(req.result) ? (req.result as PendingNoteDraft[]) : [];
        for (const row of rows) {
          if (row && typeof row.noteId === 'string' && typeof row.serializedJson === 'string') {
            result[row.noteId] = row;
            if (typeof row.revision === 'number') {
              const prev = latestQueuedRevision.get(row.noteId) ?? -1;
              if (row.revision > prev) {
                latestQueuedRevision.set(row.noteId, row.revision);
              }
            }
          }
        }
        resolve(result);
      };
      req.onerror = () => {
        db.close();
        resolve({});
      };
    } catch {
      db.close();
      resolve({});
    }
  });
}

export async function clearAllPendingDraftBackups(): Promise<void> {
  await flushPendingDraftBackups();
  latestQueuedRevision.clear();
  const db = await openDraftDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).clear();
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        resolve();
      };
    } catch {
      db.close();
      resolve();
    }
  });
}
