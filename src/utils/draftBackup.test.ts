import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PendingNoteDraft } from '../types/notes';
import {
  clearAllPendingDraftBackups,
  deletePendingDraftBackup,
  flushPendingDraftBackups,
  loadAllPendingDraftBackups,
  savePendingDraftBackup,
} from './draftBackup';

interface MockRequest<T = unknown> {
  result: T;
  onsuccess: (() => void) | null;
  onerror: (() => void) | null;
  onupgradeneeded?: (() => void) | null;
}

function createFakeIndexedDB(options?: {
  onBeforeTx?: (noteId: string | null, op: 'get' | 'put' | 'delete' | 'getAll' | 'clear') => Promise<void> | void;
}) {
  const rows = new Map<string, PendingNoteDraft>();

  const makeDatabase = () => {
    const objectStoreNames = {
      contains: () => true,
    };
    const db = {
      objectStoreNames,
      createObjectStore: () => ({}),
      close: () => {},
      transaction: (_storeName: string, _mode: 'readonly' | 'readwrite') => {
        const tx = {
          oncomplete: null as (() => void) | null,
          onerror: null as (() => void) | null,
          objectStore: () => {
            const runWithDelay = async (
              key: string | null,
              op: 'get' | 'put' | 'delete' | 'getAll' | 'clear',
              exec: () => unknown,
              req: MockRequest<unknown>,
              completeTx: boolean
            ) => {
              await options?.onBeforeTx?.(key, op);
              req.result = exec();
              req.onsuccess?.();
              if (completeTx) {
                queueMicrotask(() => tx.oncomplete?.());
              }
            };

            return {
              get(key: string) {
                const req: MockRequest<PendingNoteDraft | undefined> = {
                  result: undefined,
                  onsuccess: null,
                  onerror: null,
                };
                void runWithDelay(key, 'get', () => rows.get(key), req, false).then(() => {
                  // Allow synchronous put/delete issued inside onsuccess to run before completing tx
                  queueMicrotask(() => tx.oncomplete?.());
                });
                return req;
              },
              put(value: PendingNoteDraft) {
                const req: MockRequest<void> = {
                  result: undefined,
                  onsuccess: null,
                  onerror: null,
                };
                rows.set(value.noteId, value);
                queueMicrotask(() => {
                  req.onsuccess?.();
                  tx.oncomplete?.();
                });
                return req;
              },
              delete(key: string) {
                const req: MockRequest<void> = {
                  result: undefined,
                  onsuccess: null,
                  onerror: null,
                };
                rows.delete(key);
                queueMicrotask(() => {
                  req.onsuccess?.();
                  tx.oncomplete?.();
                });
                return req;
              },
              getAll() {
                const req: MockRequest<PendingNoteDraft[]> = {
                  result: [],
                  onsuccess: null,
                  onerror: null,
                };
                void runWithDelay(null, 'getAll', () => Array.from(rows.values()), req, true);
                return req;
              },
              clear() {
                const req: MockRequest<void> = {
                  result: undefined,
                  onsuccess: null,
                  onerror: null,
                };
                rows.clear();
                queueMicrotask(() => {
                  req.onsuccess?.();
                  tx.oncomplete?.();
                });
                return req;
              },
            };
          },
        };
        return tx;
      },
    };
    return db;
  };

  return {
    rows,
    indexedDB: {
      open: () => {
        const req: MockRequest<ReturnType<typeof makeDatabase>> = {
          result: makeDatabase(),
          onsuccess: null,
          onerror: null,
          onupgradeneeded: null,
        };
        queueMicrotask(() => {
          req.onupgradeneeded?.();
          req.onsuccess?.();
        });
        return req;
      },
    },
  };
}

describe('draftBackup serialized revision-guarded IndexedDB persistence', () => {
  const originalWindow = globalThis.window;

  beforeEach(() => {
    const fake = createFakeIndexedDB();
    vi.stubGlobal('window', { indexedDB: fake.indexedDB });
  });

  afterEach(async () => {
    await clearAllPendingDraftBackups();
    if (originalWindow === undefined) {
      vi.unstubAllGlobals();
    } else {
      vi.stubGlobal('window', originalWindow);
    }
  });

  it('prevents a stale deletePendingDraftBackup(noteId, rev1) from deleting newer rev2', async () => {
    const p1 = savePendingDraftBackup({
      noteId: 'race-1',
      serializedJson: '{"v":1}',
      elementsCount: 1,
      sceneVersion: 10,
      revision: 1,
    });
    const p2 = savePendingDraftBackup({
      noteId: 'race-1',
      serializedJson: '{"v":2}',
      elementsCount: 2,
      sceneVersion: 20,
      revision: 2,
    });
    // Stale delete from rev 1 completes/runs AFTER rev 2 is queued
    const pDeleteStale = deletePendingDraftBackup('race-1', 1);

    await Promise.all([p1, p2, pDeleteStale]);
    const loaded = await loadAllPendingDraftBackups();

    expect(loaded['race-1']?.serializedJson).toBe('{"v":2}');
    expect(loaded['race-1']?.revision).toBe(2);
  });

  it('prevents an older revision write from overwriting a newer backed-up revision', async () => {
    await savePendingDraftBackup({
      noteId: 'race-2',
      serializedJson: '{"v":5}',
      elementsCount: 5,
      sceneVersion: 50,
      revision: 5,
    });
    await savePendingDraftBackup({
      noteId: 'race-2',
      serializedJson: '{"v":3}',
      elementsCount: 3,
      sceneVersion: 30,
      revision: 3,
    });

    const loaded = await loadAllPendingDraftBackups();
    expect(loaded['race-2']?.serializedJson).toBe('{"v":5}');
    expect(loaded['race-2']?.revision).toBe(5);
  });

  it('deletes the draft unconditionally when no maxRevision is provided (explicit discard)', async () => {
    await savePendingDraftBackup({
      noteId: 'discard-1',
      serializedJson: '{"v":10}',
      elementsCount: 10,
      sceneVersion: 100,
      revision: 10,
    });
    await deletePendingDraftBackup('discard-1');

    const loaded = await loadAllPendingDraftBackups();
    expect(loaded['discard-1']).toBeUndefined();
  });

  it('flushPendingDraftBackups resolves only after queued async writes complete', async () => {
    let releaseGet!: () => void;
    const gate = new Promise<void>((res) => {
      releaseGet = res;
    });
    let writeDone = false;

    const fake = createFakeIndexedDB({
      onBeforeTx: async (_noteId, op) => {
        if (op === 'get') {
          await gate;
        }
      },
    });
    vi.stubGlobal('window', { indexedDB: fake.indexedDB });

    void savePendingDraftBackup({
      noteId: 'flush-1',
      serializedJson: '{"v":"flushed"}',
      elementsCount: 1,
      sceneVersion: 1,
      revision: 1,
    }).then(() => {
      writeDone = true;
    });

    const flushPromise = flushPendingDraftBackups('flush-1');
    await Promise.resolve();
    expect(writeDone).toBe(false);

    releaseGet();
    await flushPromise;
    expect(writeDone).toBe(true);
    expect(fake.rows.get('flush-1')?.serializedJson).toBe('{"v":"flushed"}');
  });
});
