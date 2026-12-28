import { describe, expect, it, vi } from 'vitest';
import type { PendingNoteDraft } from '../types/notes';
import {
  NoteSyncCoordinator,
  computeConflictDecision,
  computeSceneFingerprint,
  isNotFoundError,
  mergeBackupDraftsWithMemory,
  mergeLiveTextEditorValue,
  shouldAcceptDraftChange,
  shouldApplyRemoteScene,
  shouldAutoPurgeOrphanedDraft,
  shouldAutoRetryDraft,
  shouldClearDraftAfterSave,
  shouldEmitUnmountSnapshot,
  shouldFlushLiveApiSnapshot,
  shouldIgnoreCanvasChange,
  shouldOverwriteNoteContentFromRemote,
  shouldRenderWorkspaceEditor,
  shouldRetainRestoredDraft,
  stampDraftRevision,
  type DraftBackupAdapter,
  type NoteSyncTransport,
  type SyncConflictInfo,
} from './noteSyncController';
import { DriveApiError, formatDriveErrorMessage } from '../services/googleDrive';

function makeDraft(overrides: Partial<PendingNoteDraft> = {}): PendingNoteDraft {
  return {
    noteId: 'note-1',
    serializedJson: '{"elements":[{"id":"a","version":1}]}',
    elementsCount: 1,
    sceneVersion: 100004,
    ...overrides,
  };
}

function createMemoryBackupAdapter(): DraftBackupAdapter & {
  store: Map<string, PendingNoteDraft>;
  saveCalls: PendingNoteDraft[];
  removeCalls: Array<{ noteId: string; maxRevision?: number }>;
  flushCount: number;
} {
  const store = new Map<string, PendingNoteDraft>();
  const saveCalls: PendingNoteDraft[] = [];
  const removeCalls: Array<{ noteId: string; maxRevision?: number }> = [];
  let flushCount = 0;

  return {
    store,
    saveCalls,
    removeCalls,
    get flushCount() {
      return flushCount;
    },
    async save(draft) {
      saveCalls.push(draft);
      const existing = store.get(draft.noteId);
      if (
        existing &&
        typeof existing.revision === 'number' &&
        typeof draft.revision === 'number' &&
        existing.revision > draft.revision
      ) {
        return;
      }
      store.set(draft.noteId, draft);
    },
    async remove(noteId, maxRevision) {
      removeCalls.push({ noteId, maxRevision });
      if (typeof maxRevision === 'number') {
        const existing = store.get(noteId);
        if (existing && typeof existing.revision === 'number' && existing.revision > maxRevision) {
          return;
        }
      }
      store.delete(noteId);
    },
    async loadAll() {
      return Object.fromEntries(store.entries());
    },
    async flush() {
      flushCount += 1;
    },
  };
}

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeAuthError(message = 'Token expired'): Error {
  const err = new Error(message);
  err.name = 'DriveAuthError';
  return err;
}

describe('computeSceneFingerprint', () => {
  it('returns empty for an empty element array', () => {
    expect(computeSceneFingerprint([])).toBe('empty');
  });

  it('detects version, versionNonce, id, and isDeleted changes', () => {
    const base = [{ id: 'a', version: 1, versionNonce: 10, isDeleted: false }];
    const edited = [{ id: 'a', version: 2, versionNonce: 10, isDeleted: false }];
    const nonceChanged = [{ id: 'a', version: 1, versionNonce: 11, isDeleted: false }];
    const deleted = [{ id: 'a', version: 1, versionNonce: 10, isDeleted: true }];
    const differentId = [{ id: 'b', version: 1, versionNonce: 10, isDeleted: false }];

    const fpBase = computeSceneFingerprint(base);
    expect(computeSceneFingerprint(edited)).not.toBe(fpBase);
    expect(computeSceneFingerprint(nonceChanged)).not.toBe(fpBase);
    expect(computeSceneFingerprint(deleted)).not.toBe(fpBase);
    expect(computeSceneFingerprint(differentId)).not.toBe(fpBase);
  });

  it('does not collide when two elements swap version increments (old sum bug)', () => {
    const scene1 = [
      { id: 'a', version: 1, versionNonce: 1, isDeleted: false },
      { id: 'b', version: 3, versionNonce: 2, isDeleted: false },
    ];
    const scene2 = [
      { id: 'a', version: 2, versionNonce: 1, isDeleted: false },
      { id: 'b', version: 2, versionNonce: 2, isDeleted: false },
    ];
    expect(computeSceneFingerprint(scene1)).not.toBe(computeSceneFingerprint(scene2));
  });

  it('detects text and originalText edits even when version and versionNonce do not change', () => {
    const before = [
      { id: 't1', type: 'text', version: 1, versionNonce: 1, isDeleted: false, text: 'hello', originalText: 'hello' },
    ];
    const after = [
      { id: 't1', type: 'text', version: 1, versionNonce: 1, isDeleted: false, text: 'hello world', originalText: 'hello world' },
    ];
    const originalOnly = [
      { id: 't1', type: 'text', version: 1, versionNonce: 1, isDeleted: false, text: 'hello', originalText: 'hello!' },
    ];
    expect(computeSceneFingerprint(after)).not.toBe(computeSceneFingerprint(before));
    expect(computeSceneFingerprint(originalOnly)).not.toBe(computeSceneFingerprint(before));
  });
});

describe('mergeLiveTextEditorValue', () => {
  it('merges uncommitted text from an active WYSIWYG editor and bumps version/versionNonce', () => {
    const elements = [
      {
        id: 't1',
        type: 'text',
        version: 2,
        versionNonce: 100,
        isDeleted: false,
        text: 'Draft',
        originalText: 'Draft',
        updated: 1000,
      },
    ];

    const result = mergeLiveTextEditorValue(elements, 't1', 'Draft with unsaved typing', 2000);

    expect(result.changed).toBe(true);
    expect(result.elements[0].text).toBe('Draft with unsaved typing');
    expect(result.elements[0].originalText).toBe('Draft with unsaved typing');
    expect(result.elements[0].isDeleted).toBe(false);
    expect(result.elements[0].version).toBe(3);
    expect(result.elements[0].versionNonce).not.toBe(100);
    expect((result.elements[0] as { updated?: number }).updated).toBe(2000);
    // Does not mutate original array
    expect(elements[0].text).toBe('Draft');
  });

  it('marks whitespace-only text as deleted to match Excalidraw submit behavior', () => {
    const elements = [
      {
        id: 't1',
        type: 'text',
        version: 1,
        versionNonce: 1,
        isDeleted: false,
        text: 'old',
        originalText: 'old',
      },
    ];

    const result = mergeLiveTextEditorValue(elements, 't1', '   \n  ');
    expect(result.changed).toBe(true);
    expect(result.elements[0].isDeleted).toBe(true);
  });

  it('returns changed: false when no editor is open, id is not a text element, or text already matches', () => {
    const elements = [
      { id: 'r1', type: 'rectangle', version: 1, versionNonce: 1, isDeleted: false },
      {
        id: 't1',
        type: 'text',
        version: 1,
        versionNonce: 1,
        isDeleted: false,
        text: 'same',
        originalText: 'same',
      },
    ];

    expect(mergeLiveTextEditorValue(elements, null, 'hello').changed).toBe(false);
    expect(mergeLiveTextEditorValue(elements, 'r1', 'hello').changed).toBe(false);
    expect(mergeLiveTextEditorValue(elements, 'missing', 'hello').changed).toBe(false);
    expect(mergeLiveTextEditorValue(elements, 't1', 'same').changed).toBe(false);
  });
});

describe('shouldApplyRemoteScene', () => {
  const cleanParams = {
    hasDraft: false,
    hasPendingDraftFlush: false,
    isPointerDown: false,
    isEditingText: false,
    rawJson: '{"v":2}',
    lastKnownSceneJson: '{"v":1}',
    liveCanvasFingerprint: 'fp-1',
    lastReportedFingerprint: 'fp-1',
  };

  it('allows applying genuinely newer remote JSON when canvas is completely clean', () => {
    expect(shouldApplyRemoteScene(cleanParams)).toBe(true);
  });

  it('blocks overwrite when a draft exists', () => {
    expect(shouldApplyRemoteScene({ ...cleanParams, hasDraft: true })).toBe(false);
  });

  it('blocks overwrite during debounce or microtask flush window even before draft state updates', () => {
    expect(shouldApplyRemoteScene({ ...cleanParams, hasPendingDraftFlush: true })).toBe(false);
  });

  it('blocks overwrite while pointer is down or editing text', () => {
    expect(shouldApplyRemoteScene({ ...cleanParams, isPointerDown: true })).toBe(false);
    expect(shouldApplyRemoteScene({ ...cleanParams, isEditingText: true })).toBe(false);
  });

  it('blocks overwrite when rawJson equals lastKnownSceneJson', () => {
    expect(shouldApplyRemoteScene({ ...cleanParams, rawJson: '{"v":1}' })).toBe(false);
  });

  it('blocks overwrite when live canvas elements differ from lastReportedFingerprint', () => {
    expect(
      shouldApplyRemoteScene({ ...cleanParams, liveCanvasFingerprint: 'fp-local-unsynced' })
    ).toBe(false);
  });
});

describe('shouldClearDraftAfterSave', () => {
  it('clears when no draft remains', () => {
    expect(shouldClearDraftAfterSave(undefined, makeDraft({ revision: 1 }))).toBe(true);
  });

  it('preserves draft when revision advanced even if sceneVersion matches', () => {
    const saved = makeDraft({ revision: 1, sceneVersion: 100004, serializedJson: '{"v":1}' });
    const newest = makeDraft({ revision: 2, sceneVersion: 100004, serializedJson: '{"v":1}' });
    expect(shouldClearDraftAfterSave(newest, saved)).toBe(false);
  });

  it('preserves draft when serializedJson differs even if revision matches', () => {
    const saved = makeDraft({ revision: 1, serializedJson: '{"v":1}' });
    const newest = makeDraft({ revision: 1, serializedJson: '{"v":2}' });
    expect(shouldClearDraftAfterSave(newest, saved)).toBe(false);
  });

  it('clears when revision and serializedJson match exactly', () => {
    const saved = makeDraft({ revision: 3, serializedJson: '{"v":3}' });
    const newest = makeDraft({ revision: 3, serializedJson: '{"v":3}' });
    expect(shouldClearDraftAfterSave(newest, saved)).toBe(true);
  });
});

describe('conflict and backup merge helpers', () => {
  it('detects remote conflicts using draftBaseModifiedTime when in-memory baseline is missing after reload', () => {
    expect(
      computeConflictDecision({
        baselineModifiedTime: undefined,
        draftBaseModifiedTime: 't1',
        remoteModifiedTime: 't2',
        remoteExists: true,
      })
    ).toBe('conflict');
  });

  it('allows saving when remoteModifiedTime matches effective baseline', () => {
    expect(
      computeConflictDecision({
        baselineModifiedTime: undefined,
        draftBaseModifiedTime: 't1',
        remoteModifiedTime: 't1',
        remoteExists: true,
      })
    ).toBe('safeToSave');
  });

  it('reports remoteDeleted when remote file no longer exists', () => {
    expect(
      computeConflictDecision({
        baselineModifiedTime: 't1',
        remoteModifiedTime: null,
        remoteExists: false,
      })
    ).toBe('remoteDeleted');
  });

  it('always retains restored drafts even if missing from remote listing', () => {
    expect(shouldRetainRestoredDraft(makeDraft(), false)).toBe(true);
    expect(shouldRetainRestoredDraft(makeDraft(), true)).toBe(true);
  });

  it('prefers higher revision when merging backups with in-memory drafts', () => {
    const backup = {
      'n1': makeDraft({ noteId: 'n1', revision: 5, serializedJson: '{"v":5}' }),
      'n2': makeDraft({ noteId: 'n2', revision: 2, serializedJson: '{"v":2}' }),
      'n-offline': makeDraft({ noteId: 'n-offline', revision: 1, serializedJson: '{"v":1}' }),
    };
    const memory = {
      'n1': makeDraft({ noteId: 'n1', revision: 3, serializedJson: '{"v":3}' }),
      'n2': makeDraft({ noteId: 'n2', revision: 4, serializedJson: '{"v":4}' }),
    };
    const merged = mergeBackupDraftsWithMemory(backup, memory);
    expect(merged['n1'].serializedJson).toBe('{"v":5}');
    expect(merged['n2'].serializedJson).toBe('{"v":4}');
    expect(merged['n-offline'].serializedJson).toBe('{"v":1}');
  });

  it('preserves existing baseModifiedTime when stamping subsequent edits', () => {
    const v1 = stampDraftRevision(makeDraft({ serializedJson: '{"v":1}' }), {
      nextRevision: 1,
      baselineModifiedTime: 't1',
    });
    const v2 = stampDraftRevision(makeDraft({ serializedJson: '{"v":2}' }), {
      nextRevision: 2,
      existingDraft: v1,
      baselineModifiedTime: 't2-should-not-override-existing-draft',
    });
    expect(v1.baseModifiedTime).toBe('t1');
    expect(v2.baseModifiedTime).toBe('t1');
    expect(v2.revision).toBe(2);
  });

  it('blocks remote content overwrites when draft, in-flight save, or conflict exists', () => {
    expect(
      shouldOverwriteNoteContentFromRemote({
        hasDraft: false,
        hasInFlightSave: false,
        hasConflict: false,
      })
    ).toBe(true);
    expect(
      shouldOverwriteNoteContentFromRemote({
        hasDraft: true,
        hasInFlightSave: false,
        hasConflict: false,
      })
    ).toBe(false);
    expect(
      shouldOverwriteNoteContentFromRemote({
        hasDraft: false,
        hasInFlightSave: true,
        hasConflict: false,
      })
    ).toBe(false);
    expect(
      shouldOverwriteNoteContentFromRemote({
        hasDraft: false,
        hasInFlightSave: false,
        hasConflict: true,
      })
    ).toBe(false);
  });

  it('never renders the editor with an empty fallback when neither content nor draft is loaded', () => {
    expect(shouldRenderWorkspaceEditor({ hasContent: false, hasDraft: false })).toBe(false);
    expect(shouldRenderWorkspaceEditor({ hasContent: true, hasDraft: false })).toBe(true);
    expect(shouldRenderWorkspaceEditor({ hasContent: false, hasDraft: true })).toBe(true);
    expect(shouldRenderWorkspaceEditor({ hasContent: true, hasDraft: true })).toBe(true);
  });

  it('formats Google Drive 404 File not found errors with an actionable explanation', () => {
    const err = new DriveApiError('File not found: 1A3hjqjQqEmQAevsfAxNHvQelQAGE8uC', 404);
    const msg = formatDriveErrorMessage(err);
    expect(msg).toMatch(/deleted/i);
    expect(msg).toMatch(/Import/i);
    expect(msg).not.toContain('1A3hjqjQqEmQAevsfAxNHvQelQAGE8uC');

    const generic = new DriveApiError('Rate limit exceeded', 429);
    expect(formatDriveErrorMessage(generic)).toBe('Rate limit exceeded');
  });
});

describe('NoteSyncCoordinator concurrent editing and reconnect flows', () => {
  it('preserves V2 edited during in-flight V1 upload and saves V2 without false conflict', async () => {
    const backup = createMemoryBackupAdapter();
    const conflicts: SyncConflictInfo[] = [];
    const uploadDeferred = createDeferred<{ modifiedTime: string }>();
    const uploadedPayloads: string[] = [];
    let remoteModifiedTime = 't1';
    let remoteContent = '{"v":0}';

    const transport: NoteSyncTransport = {
      getToken: () => 'tok',
      async getRemoteMeta() {
        return { exists: true, modifiedTime: remoteModifiedTime };
      },
      async getRemoteContent() {
        return remoteContent;
      },
      async updateRemoteContent(_token, _noteId, json) {
        uploadedPayloads.push(json);
        if (uploadedPayloads.length === 1) {
          return uploadDeferred.promise;
        }
        remoteModifiedTime = 't3';
        remoteContent = json;
        return { modifiedTime: 't3' };
      },
      async listRemoteNoteIds() {
        return new Set(['note-1']);
      },
    };

    const coordinator = new NoteSyncCoordinator({
      transport,
      backup,
      onConflict: (info) => conflicts.push(info),
    });
    coordinator.loadedModifiedTimes['note-1'] = 't1';

    const v1 = coordinator.recordLocalEdit(makeDraft({ serializedJson: '{"v":1}', sceneVersion: 1 }));
    const savePromise = coordinator.saveNote('note-1', v1);

    // Wait a tick so V1 enters updateRemoteContent
    await Promise.resolve();
    await Promise.resolve();

    // User draws V2 while V1 is still uploading (even with same sceneVersion!)
    coordinator.recordLocalEdit(makeDraft({ serializedJson: '{"v":2}', sceneVersion: 1 }));

    // Now V1 completes on server with t2
    remoteModifiedTime = 't2';
    remoteContent = '{"v":1}';
    uploadDeferred.resolve({ modifiedTime: 't2' });

    const outcome = await savePromise;
    expect(outcome).toBe('saved');
    expect(conflicts).toHaveLength(0);
    expect(uploadedPayloads).toEqual(['{"v":1}', '{"v":2}']);
    expect(remoteContent).toBe('{"v":2}');
    expect(coordinator.drafts['note-1']).toBeUndefined();
    expect(backup.store.get('note-1')).toBeUndefined();
  });

  it('preserves local edits when token expires mid-edit and saves them BEFORE refreshing on reconnect', async () => {
    const backup = createMemoryBackupAdapter();
    let token: string | null = 'expired-tok';
    let failWithAuthError = true;
    const callOrder: string[] = [];
    let remoteContent = '{"v":0}';
    let remoteModifiedTime = 't1';

    const transport: NoteSyncTransport = {
      getToken: () => token,
      async getRemoteMeta() {
        return { exists: true, modifiedTime: remoteModifiedTime };
      },
      async getRemoteContent() {
        callOrder.push('getRemoteContent');
        return remoteContent;
      },
      async updateRemoteContent(_token, _noteId, json) {
        callOrder.push('updateRemoteContent');
        if (failWithAuthError) {
          throw makeAuthError();
        }
        remoteContent = json;
        remoteModifiedTime = 't2';
        return { modifiedTime: 't2' };
      },
      async listRemoteNoteIds() {
        callOrder.push('listRemoteNoteIds');
        return new Set(['note-1']);
      },
    };

    const coordinator = new NoteSyncCoordinator({ transport, backup });
    coordinator.loadedModifiedTimes['note-1'] = 't1';
    coordinator.noteContents['note-1'] = '{"v":0}';

    const edit = coordinator.recordLocalEdit(makeDraft({ serializedJson: '{"v":local-offline}' }));
    const firstAttempt = await coordinator.saveNote('note-1', edit);
    expect(firstAttempt).toBe('error');
    expect(coordinator.needsAuth).toBe(true);
    expect(coordinator.drafts['note-1']?.serializedJson).toBe('{"v":local-offline}');
    expect(backup.store.get('note-1')?.serializedJson).toBe('{"v":local-offline}');

    // Token vanishes completely -> still safe locally
    token = null;
    const secondAttempt = await coordinator.saveNote('note-1');
    expect(secondAttempt).toBe('error');
    expect(coordinator.drafts['note-1']?.serializedJson).toBe('{"v":local-offline}');

    // User reconnects with fresh token
    callOrder.length = 0;
    token = 'fresh-tok';
    failWithAuthError = false;
    await coordinator.reconnectAndSync();

    expect(callOrder[0]).toBe('updateRemoteContent');
    expect(callOrder).toContain('listRemoteNoteIds');
    expect(remoteContent).toBe('{"v":local-offline}');
    expect(coordinator.noteContents['note-1']).toBe('{"v":local-offline}');
    expect(coordinator.drafts['note-1']).toBeUndefined();
    expect(coordinator.needsAuth).toBe(false);
  });

  it('detects sync conflict after full app reload when another device edited remotely', async () => {
    const backup = createMemoryBackupAdapter();
    const conflicts: SyncConflictInfo[] = [];
    let remoteModifiedTime = 't1';
    let remoteContent = '{"v":"original"}';

    const transport: NoteSyncTransport = {
      getToken: () => 'tok',
      async getRemoteMeta() {
        return { exists: true, modifiedTime: remoteModifiedTime };
      },
      async getRemoteContent() {
        return remoteContent;
      },
      async updateRemoteContent(_token, _noteId, json) {
        remoteContent = json;
        remoteModifiedTime = 't3';
        return { modifiedTime: 't3' };
      },
      async listRemoteNoteIds() {
        return new Set(['note-1']);
      },
    };

    // Session 1: user edits offline starting from baseline t1
    const session1 = new NoteSyncCoordinator({
      transport: { ...transport, getToken: () => null },
      backup,
    });
    session1.loadedModifiedTimes['note-1'] = 't1';
    session1.recordLocalEdit(makeDraft({ serializedJson: '{"v":"local-offline"}' }));
    await session1.saveNote('note-1');
    await session1.flushBeforeReload();

    // Another device edits the same note remotely -> t2
    remoteModifiedTime = 't2';
    remoteContent = '{"v":"other-device"}';

    // Session 2: fresh coordinator (simulates full page reload; loadedModifiedTimes starts empty)
    const session2 = new NoteSyncCoordinator({
      transport,
      backup,
      onConflict: (info) => conflicts.push(info),
    });
    await session2.reconnectAndSync({ restoreFromBackup: true });

    expect(conflicts).toHaveLength(1);
    expect(conflicts[0].localDraft.serializedJson).toBe('{"v":"local-offline"}');
    expect(conflicts[0].remoteJson).toBe('{"v":"other-device"}');
    expect(conflicts[0].remoteModifiedTime).toBe('t2');
    // Neither side overwritten
    expect(remoteContent).toBe('{"v":"other-device"}');
    expect(session2.drafts['note-1']?.serializedJson).toBe('{"v":"local-offline"}');
    expect(backup.store.get('note-1')?.serializedJson).toBe('{"v":"local-offline"}');
  });

  it('retains local draft and backup when note was deleted remotely while editing offline', async () => {
    const backup = createMemoryBackupAdapter();
    const transport: NoteSyncTransport = {
      getToken: () => 'tok',
      async getRemoteMeta() {
        return { exists: false, modifiedTime: null };
      },
      async getRemoteContent() {
        throw new Error('Not found');
      },
      async updateRemoteContent() {
        throw new Error('Should not overwrite deleted note');
      },
      async listRemoteNoteIds() {
        return new Set();
      },
    };

    const coordinator = new NoteSyncCoordinator({ transport, backup });
    coordinator.loadedModifiedTimes['deleted-note'] = 't1';
    coordinator.recordLocalEdit(
      makeDraft({ noteId: 'deleted-note', serializedJson: '{"v":"important"}' })
    );

    await coordinator.reconnectAndSync({ restoreFromBackup: true });

    expect(coordinator.drafts['deleted-note']?.serializedJson).toBe('{"v":"important"}');
    expect(backup.store.get('deleted-note')?.serializedJson).toBe('{"v":"important"}');
    expect(coordinator.saveErrors['deleted-note']).toMatch(/deleted/i);
  });

  it('never overwrites an active note if the user starts editing while remote content is downloading', async () => {
    const backup = createMemoryBackupAdapter();
    const remoteDownload = createDeferred<string>();
    const transport: NoteSyncTransport = {
      getToken: () => 'tok',
      async getRemoteMeta() {
        return { exists: true, modifiedTime: 't2' };
      },
      async getRemoteContent() {
        return remoteDownload.promise;
      },
      async updateRemoteContent(_token, _noteId, json) {
        return { modifiedTime: 't3', json } as { modifiedTime: string };
      },
      async listRemoteNoteIds() {
        return new Set(['note-1']);
      },
    };

    const coordinator = new NoteSyncCoordinator({ transport, backup });
    coordinator.autosaveEnabled = false;
    coordinator.loadedModifiedTimes['note-1'] = 't1';
    coordinator.noteContents['note-1'] = '{"v":"initial"}';

    const syncPromise = coordinator.reconnectAndSync();
    await Promise.resolve();
    await Promise.resolve();

    // User starts drawing while remote content download is in flight
    coordinator.recordLocalEdit(makeDraft({ serializedJson: '{"v":"user-edit-mid-fetch"}' }));

    remoteDownload.resolve('{"v":"stale-remote"}');
    await syncPromise;

    expect(coordinator.noteContents['note-1']).toBe('{"v":"initial"}');
    expect(coordinator.drafts['note-1']?.serializedJson).toBe('{"v":"user-edit-mid-fetch"}');
  });

  it('keeps local drafts untouched on reconnect when autosave is disabled', async () => {
    const backup = createMemoryBackupAdapter();
    const updateSpy = vi.fn(async () => ({ modifiedTime: 't2' }));
    const transport: NoteSyncTransport = {
      getToken: () => 'tok',
      async getRemoteMeta() {
        return { exists: true, modifiedTime: 't2' };
      },
      async getRemoteContent() {
        return '{"v":"remote-newer"}';
      },
      updateRemoteContent: updateSpy,
      async listRemoteNoteIds() {
        return new Set(['note-1']);
      },
    };

    const coordinator = new NoteSyncCoordinator({ transport, backup });
    coordinator.autosaveEnabled = false;
    coordinator.loadedModifiedTimes['note-1'] = 't1';
    coordinator.noteContents['note-1'] = '{"v":"initial"}';
    coordinator.recordLocalEdit(makeDraft({ serializedJson: '{"v":"manual-draft"}' }));

    await coordinator.reconnectAndSync();

    expect(updateSpy).not.toHaveBeenCalled();
    expect(coordinator.drafts['note-1']?.serializedJson).toBe('{"v":"manual-draft"}');
    expect(coordinator.noteContents['note-1']).toBe('{"v":"initial"}');
  });

  it('flushBeforeReload awaits an in-flight save and uploads follow-up edits before flushing backups', async () => {
    const backup = createMemoryBackupAdapter();
    const firstUpload = createDeferred<{ modifiedTime: string }>();
    const uploaded: string[] = [];
    let remoteModifiedTime = 't1';

    const transport: NoteSyncTransport = {
      getToken: () => 'tok',
      async getRemoteMeta() {
        return { exists: true, modifiedTime: remoteModifiedTime };
      },
      async getRemoteContent() {
        return '{"v":0}';
      },
      async updateRemoteContent(_token, _noteId, json) {
        uploaded.push(json);
        if (uploaded.length === 1) {
          return firstUpload.promise;
        }
        remoteModifiedTime = 't3';
        return { modifiedTime: 't3' };
      },
      async listRemoteNoteIds() {
        return new Set(['note-1']);
      },
    };

    const coordinator = new NoteSyncCoordinator({ transport, backup });
    coordinator.loadedModifiedTimes['note-1'] = 't1';
    const v1 = coordinator.recordLocalEdit(makeDraft({ serializedJson: '{"v":1}' }));
    const inFlight = coordinator.saveNote('note-1', v1);

    await Promise.resolve();
    coordinator.recordLocalEdit(makeDraft({ serializedJson: '{"v":2}' }));

    const flushPromise = coordinator.flushBeforeReload();
    remoteModifiedTime = 't2';
    firstUpload.resolve({ modifiedTime: 't2' });

    await Promise.all([inFlight, flushPromise]);

    expect(uploaded).toEqual(['{"v":1}', '{"v":2}']);
    expect(coordinator.drafts['note-1']).toBeUndefined();
    expect(backup.flushCount).toBeGreaterThanOrEqual(1);
  });

  it('isolates concurrent edits across multiple notes independently', async () => {
    const backup = createMemoryBackupAdapter();
    const remote = new Map<string, { json: string; modifiedTime: string }>([
      ['note-a', { json: '{"a":0}', modifiedTime: 'a1' }],
      ['note-b', { json: '{"b":0}', modifiedTime: 'b1' }],
    ]);

    const transport: NoteSyncTransport = {
      getToken: () => 'tok',
      async getRemoteMeta(_token, noteId) {
        const entry = remote.get(noteId);
        return entry
          ? { exists: true, modifiedTime: entry.modifiedTime }
          : { exists: false, modifiedTime: null };
      },
      async getRemoteContent(_token, noteId) {
        return remote.get(noteId)?.json ?? '{}';
      },
      async updateRemoteContent(_token, noteId, json) {
        const nextMod = `${noteId}-saved`;
        remote.set(noteId, { json, modifiedTime: nextMod });
        return { modifiedTime: nextMod };
      },
      async listRemoteNoteIds() {
        return new Set(remote.keys());
      },
    };

    const coordinator = new NoteSyncCoordinator({ transport, backup });
    coordinator.loadedModifiedTimes['note-a'] = 'a1';
    coordinator.loadedModifiedTimes['note-b'] = 'b1';

    coordinator.recordLocalEdit(makeDraft({ noteId: 'note-a', serializedJson: '{"a":1}' }));
    coordinator.recordLocalEdit(makeDraft({ noteId: 'note-b', serializedJson: '{"b":1}' }));
    coordinator.recordLocalEdit(makeDraft({ noteId: 'note-a', serializedJson: '{"a":2}' }));

    await coordinator.reconnectAndSync();

    expect(remote.get('note-a')?.json).toBe('{"a":2}');
    expect(remote.get('note-b')?.json).toBe('{"b":1}');
    expect(Object.keys(coordinator.drafts)).toHaveLength(0);
    expect(backup.store.size).toBe(0);
  });

  it('preserves uncommitted text editor content captured right before reload or session expiry', async () => {
    const backup = createMemoryBackupAdapter();
    let token: string | null = null;
    let remoteContent = JSON.stringify({
      elements: [
        { id: 't1', type: 'text', version: 1, versionNonce: 1, isDeleted: false, text: 'Old', originalText: 'Old' },
      ],
    });
    let remoteModifiedTime = 't1';

    const transport: NoteSyncTransport = {
      getToken: () => token,
      async getRemoteMeta() {
        return { exists: true, modifiedTime: remoteModifiedTime };
      },
      async getRemoteContent() {
        return remoteContent;
      },
      async updateRemoteContent(_token, _noteId, json) {
        remoteContent = json;
        remoteModifiedTime = 't2';
        return { modifiedTime: 't2' };
      },
      async listRemoteNoteIds() {
        return new Set(['note-text']);
      },
    };

    // Simulate user typing inside an open text editor when pagehide/flushBeforeReload fires
    const session1 = new NoteSyncCoordinator({ transport, backup });
    session1.loadedModifiedTimes['note-text'] = 't1';
    const liveMerged = mergeLiveTextEditorValue(
      [{ id: 't1', type: 'text', version: 1, versionNonce: 1, isDeleted: false, text: 'Old', originalText: 'Old' }],
      't1',
      'New paragraph typed before blur'
    );
    expect(liveMerged.changed).toBe(true);
    session1.recordLocalEdit(
      makeDraft({
        noteId: 'note-text',
        serializedJson: JSON.stringify({ elements: liveMerged.elements }),
        elementsCount: 1,
      })
    );
    await session1.flushBeforeReload();

    // Reload and reconnect in a fresh coordinator
    token = 'fresh-tok';
    const session2 = new NoteSyncCoordinator({ transport, backup });
    await session2.reconnectAndSync({ restoreFromBackup: true });

    const parsed = JSON.parse(remoteContent);
    expect(parsed.elements[0].text).toBe('New paragraph typed before blur');
    expect(parsed.elements[0].originalText).toBe('New paragraph typed before blur');
    expect(session2.drafts['note-text']).toBeUndefined();
  });
});

describe('Excalidraw unmount and loading lifecycle guards', () => {
  const importedElements = [
    { id: 'r1', type: 'rectangle', version: 2, versionNonce: 101, isDeleted: false },
    { id: 't1', type: 'text', version: 1, versionNonce: 102, isDeleted: false, text: 'Imported note', originalText: 'Imported note' },
  ];
  const importedFp = computeSceneFingerprint(importedElements);

  it('ignores transient onChange emissions while loading or unmounted', () => {
    expect(shouldIgnoreCanvasChange({ isLoading: true, isUnmounted: false })).toBe(true);
    expect(shouldIgnoreCanvasChange({ isLoading: false, isUnmounted: true })).toBe(true);
    expect(shouldIgnoreCanvasChange({ isLoading: true, isUnmounted: true })).toBe(true);
    expect(shouldIgnoreCanvasChange({ isLoading: false, isUnmounted: false })).toBe(false);
    expect(shouldIgnoreCanvasChange({})).toBe(false);
  });

  it('blocks live API flushes while loading or when API resets to empty after unmount', () => {
    expect(
      shouldFlushLiveApiSnapshot({
        isLoading: true,
        liveElementsCount: 0,
        lastObservedElementsCount: 2,
        lastObservedFingerprint: importedFp,
        lastEmittedFingerprint: importedFp,
      })
    ).toBe(false);

    // Simulates Excalidraw componentWillUnmount() replacing this.scene with new Scene()
    expect(
      shouldFlushLiveApiSnapshot({
        isLoading: false,
        liveElementsCount: 0,
        lastObservedElementsCount: 2,
        lastObservedFingerprint: importedFp,
        lastEmittedFingerprint: importedFp,
      })
    ).toBe(false);

    // Allows intentional Clear Canvas after handleCanvasChange observed 0 active elements
    expect(
      shouldFlushLiveApiSnapshot({
        isLoading: false,
        liveElementsCount: 0,
        lastObservedElementsCount: 0,
        lastObservedFingerprint: 'empty',
        lastEmittedFingerprint: importedFp,
      })
    ).toBe(true);

    // Allows normal live edits while mounted
    expect(
      shouldFlushLiveApiSnapshot({
        isLoading: false,
        liveElementsCount: 3,
        lastObservedElementsCount: 2,
        lastObservedFingerprint: importedFp,
        lastEmittedFingerprint: importedFp,
      })
    ).toBe(true);
  });

  it('decides accurately whether unmount cleanup should emit last observed snapshot', () => {
    expect(
      shouldEmitUnmountSnapshot({
        hasObservedSnapshot: false,
        hadPendingTimer: false,
        textWasMerged: false,
        observedFingerprint: importedFp,
        lastEmittedFingerprint: importedFp,
      })
    ).toBe(false);

    expect(
      shouldEmitUnmountSnapshot({
        hasObservedSnapshot: true,
        hadPendingTimer: false,
        textWasMerged: false,
        observedFingerprint: importedFp,
        lastEmittedFingerprint: importedFp,
      })
    ).toBe(false);

    expect(
      shouldEmitUnmountSnapshot({
        hasObservedSnapshot: true,
        hadPendingTimer: true,
        textWasMerged: false,
        observedFingerprint: importedFp,
        lastEmittedFingerprint: importedFp,
      })
    ).toBe(true);

    expect(
      shouldEmitUnmountSnapshot({
        hasObservedSnapshot: true,
        hadPendingTimer: false,
        textWasMerged: true,
        observedFingerprint: 'fp-with-text',
        lastEmittedFingerprint: importedFp,
      })
    ).toBe(true);

    expect(
      shouldEmitUnmountSnapshot({
        hasObservedSnapshot: true,
        hadPendingTimer: false,
        textWasMerged: false,
        observedFingerprint: 'fp-new-stroke',
        lastEmittedFingerprint: importedFp,
      })
    ).toBe(true);
  });

  it('never empties an imported .excalidraw file when opened and closed after Excalidraw resets its API', async () => {
    const backup = createMemoryBackupAdapter();
    let remoteJson = JSON.stringify({ type: 'excalidraw', version: 2, elements: importedElements, appState: {}, files: {} });
    let remoteModifiedTime = 't1';
    const updateRemoteContent = vi.fn(async (_tok: string, _noteId: string, json: string) => {
      remoteJson = json;
      remoteModifiedTime = 't2';
      return { modifiedTime: remoteModifiedTime };
    });

    const transport: NoteSyncTransport = {
      getToken: () => 'tok',
      async getRemoteMeta() {
        return { exists: true, modifiedTime: remoteModifiedTime };
      },
      async getRemoteContent() {
        return remoteJson;
      },
      updateRemoteContent,
      async listRemoteNoteIds() {
        return new Set(['imported-1']);
      },
    };

    const coordinator = new NoteSyncCoordinator({ transport, backup });
    coordinator.loadedModifiedTimes['imported-1'] = 't1';

    // Simulate opening the imported file: Excalidraw renders initialData, emits onChange matching importedFp
    let lastObserved: { elements: typeof importedElements; fp: string; activeCount: number } | null = {
      elements: importedElements,
      fp: importedFp,
      activeCount: importedElements.length,
    };
    const lastEmittedFp = importedFp;

    // Simulate closing the file: React runs Excalidraw.componentWillUnmount() BEFORE useEffect cleanup,
    // resetting Excalidraw's internal scene API to []
    const tornDownApiElements: typeof importedElements = [];
    const allowLiveFlush = shouldFlushLiveApiSnapshot({
      isLoading: false,
      liveElementsCount: tornDownApiElements.length,
      lastObservedElementsCount: lastObserved.activeCount,
      lastObservedFingerprint: lastObserved.fp,
      lastEmittedFingerprint: lastEmittedFp,
    });
    expect(allowLiveFlush).toBe(false);

    const allowUnmountEmit = shouldEmitUnmountSnapshot({
      hasObservedSnapshot: Boolean(lastObserved),
      hadPendingTimer: false,
      textWasMerged: false,
      observedFingerprint: lastObserved.fp,
      lastEmittedFingerprint: lastEmittedFp,
    });
    expect(allowUnmountEmit).toBe(false);

    // No overwrite was recorded or pushed to Drive
    await coordinator.flushBeforeReload();
    expect(updateRemoteContent).not.toHaveBeenCalled();

    // Reopening still loads every imported element (fresh coordinator has no overwriting draft)
    const reopened = new NoteSyncCoordinator({ transport, backup });
    expect(reopened.drafts['imported-1']).toBeUndefined();
    const reopenedContent = await transport.getRemoteContent('tok', 'imported-1');
    const parsed = JSON.parse(reopenedContent);
    expect(parsed.elements).toHaveLength(2);
    expect(parsed.elements[1].text).toBe('Imported note');
    lastObserved = null;
  });

  it('ignores transient empty onChange emitted with isLoading: true during initializeScene()', async () => {
    const backup = createMemoryBackupAdapter();
    let remoteJson = JSON.stringify({ elements: importedElements });
    const updateRemoteContent = vi.fn(async (_tok: string, _noteId: string, json: string) => {
      remoteJson = json;
      return { modifiedTime: 't2' };
    });

    const coordinator = new NoteSyncCoordinator({
      transport: {
        getToken: () => 'tok',
        async getRemoteMeta() {
          return { exists: true, modifiedTime: 't1' };
        },
        async getRemoteContent() {
          return remoteJson;
        },
        updateRemoteContent,
        async listRemoteNoteIds() {
          return new Set(['imported-loading']);
        },
      },
      backup,
    });

    if (!shouldIgnoreCanvasChange({ isLoading: true, isUnmounted: false })) {
      coordinator.recordLocalEdit(
        makeDraft({
          noteId: 'imported-loading',
          serializedJson: JSON.stringify({ elements: [] }),
          elementsCount: 0,
        })
      );
    }

    await coordinator.flushBeforeReload();
    expect(updateRemoteContent).not.toHaveBeenCalled();
    expect(JSON.parse(remoteJson).elements).toHaveLength(2);
  });

  it('flushes a mid-debounce stroke from lastObserved on close even when Excalidraw API resets to empty', async () => {
    const backup = createMemoryBackupAdapter();
    let remoteJson = JSON.stringify({ elements: importedElements });
    const transport: NoteSyncTransport = {
      getToken: () => 'tok',
      async getRemoteMeta() {
        return { exists: true, modifiedTime: 't1' };
      },
      async getRemoteContent() {
        return remoteJson;
      },
      async updateRemoteContent(_tok, _noteId, json) {
        remoteJson = json;
        return { modifiedTime: 't2' };
      },
      async listRemoteNoteIds() {
        return new Set(['imported-stroke']);
      },
    };

    const coordinator = new NoteSyncCoordinator({ transport, backup });
    coordinator.loadedModifiedTimes['imported-stroke'] = 't1';

    const withNewStroke = [
      ...importedElements,
      { id: 'stroke-1', type: 'freedraw', version: 1, versionNonce: 999, isDeleted: false },
    ];
    const strokeFp = computeSceneFingerprint(withNewStroke);

    // User closes mid-debounce (hadPendingTimer = true); Excalidraw API already reset to []
    const shouldEmit = shouldEmitUnmountSnapshot({
      hasObservedSnapshot: true,
      hadPendingTimer: true,
      textWasMerged: false,
      observedFingerprint: strokeFp,
      lastEmittedFingerprint: importedFp,
    });
    expect(shouldEmit).toBe(true);

    const strokeDraft = coordinator.recordLocalEdit(
      makeDraft({
        noteId: 'imported-stroke',
        serializedJson: JSON.stringify({ elements: withNewStroke }),
        elementsCount: withNewStroke.length,
      })
    );
    await coordinator.saveNote('imported-stroke', strokeDraft);

    const parsed = JSON.parse(remoteJson);
    expect(parsed.elements).toHaveLength(3);
    expect(parsed.elements[2].id).toBe('stroke-1');
  });

  it('merges live WYSIWYG text captured via input events when closing before blur/commit', async () => {
    const backup = createMemoryBackupAdapter();
    let remoteJson = JSON.stringify({ elements: importedElements });
    const transport: NoteSyncTransport = {
      getToken: () => 'tok',
      async getRemoteMeta() {
        return { exists: true, modifiedTime: 't1' };
      },
      async getRemoteContent() {
        return remoteJson;
      },
      async updateRemoteContent(_tok, _noteId, json) {
        remoteJson = json;
        return { modifiedTime: 't2' };
      },
      async listRemoteNoteIds() {
        return new Set(['imported-text']);
      },
    };

    const coordinator = new NoteSyncCoordinator({ transport, backup });
    coordinator.loadedModifiedTimes['imported-text'] = 't1';

    // Excalidraw destroyed textarea.excalidraw-wysiwyg and reset its scene to [] during unmount,
    // so unmount cleanup merges from lastObserved + liveWysiwygDraftTextRef.
    const liveWysiwygDraftText = { id: 't1', value: 'Edited before close' };
    const merged = mergeLiveTextEditorValue(
      importedElements,
      liveWysiwygDraftText.id,
      liveWysiwygDraftText.value
    );
    const mergedFp = computeSceneFingerprint(merged.elements);

    expect(merged.changed).toBe(true);
    expect(
      shouldEmitUnmountSnapshot({
        hasObservedSnapshot: true,
        hadPendingTimer: false,
        textWasMerged: merged.changed,
        observedFingerprint: mergedFp,
        lastEmittedFingerprint: importedFp,
      })
    ).toBe(true);

    const textDraft = coordinator.recordLocalEdit(
      makeDraft({
        noteId: 'imported-text',
        serializedJson: JSON.stringify({ elements: merged.elements }),
        elementsCount: merged.elements.length,
      })
    );
    await coordinator.saveNote('imported-text', textDraft);

    const parsed = JSON.parse(remoteJson);
    expect(parsed.elements[1].text).toBe('Edited before close');
    expect(parsed.elements[1].originalText).toBe('Edited before close');
  });

  it('still persists an intentional Clear Canvas observed while mounted (isLoading: false)', async () => {
    const backup = createMemoryBackupAdapter();
    let remoteJson = JSON.stringify({ elements: importedElements });
    const transport: NoteSyncTransport = {
      getToken: () => 'tok',
      async getRemoteMeta() {
        return { exists: true, modifiedTime: 't1' };
      },
      async getRemoteContent() {
        return remoteJson;
      },
      async updateRemoteContent(_tok, _noteId, json) {
        remoteJson = json;
        return { modifiedTime: 't2' };
      },
      async listRemoteNoteIds() {
        return new Set(['imported-clear']);
      },
    };

    const coordinator = new NoteSyncCoordinator({ transport, backup });
    coordinator.loadedModifiedTimes['imported-clear'] = 't1';

    // User clicks Clear Canvas while mounted -> handleCanvasChange fires with [] and isLoading: false
    const clearedElements: typeof importedElements = [];
    const clearedFp = computeSceneFingerprint(clearedElements);
    expect(shouldIgnoreCanvasChange({ isLoading: false, isUnmounted: false })).toBe(false);
    expect(
      shouldEmitUnmountSnapshot({
        hasObservedSnapshot: true,
        hadPendingTimer: false,
        textWasMerged: false,
        observedFingerprint: clearedFp,
        lastEmittedFingerprint: importedFp,
      })
    ).toBe(true);

    const clearDraft = coordinator.recordLocalEdit(
      makeDraft({
        noteId: 'imported-clear',
        serializedJson: JSON.stringify({ elements: clearedElements }),
        elementsCount: 0,
      })
    );
    await coordinator.saveNote('imported-clear', clearDraft);

    expect(JSON.parse(remoteJson).elements).toHaveLength(0);
  });
});

describe('orphaned draft 404 suppression and delete guards', () => {
  it('identifies 404 errors structurally and rejects unsafe retries or late deletes', () => {
    expect(isNotFoundError(new DriveApiError('File not found: abc', 404))).toBe(true);
    expect(isNotFoundError({ status: 404 })).toBe(true);
    expect(isNotFoundError(new DriveApiError('Rate limited', 429))).toBe(false);
    expect(isNotFoundError(new Error('Network error'))).toBe(false);
    expect(isNotFoundError(null)).toBe(false);

    expect(
      shouldAutoRetryDraft({
        hasConflict: false,
        isRemoteDeleted: false,
        isDeleting: false,
        isInFlight: false,
      })
    ).toBe(true);
    expect(
      shouldAutoRetryDraft({
        hasConflict: false,
        isRemoteDeleted: true,
        isDeleting: false,
        isInFlight: false,
      })
    ).toBe(false);
    expect(
      shouldAutoRetryDraft({
        hasConflict: false,
        isRemoteDeleted: false,
        isDeleting: true,
        isInFlight: false,
      })
    ).toBe(false);

    expect(shouldAcceptDraftChange({ isDeleting: true })).toBe(false);
    expect(shouldAcceptDraftChange({ isDeleting: false })).toBe(true);

    expect(shouldAutoPurgeOrphanedDraft({ existsInListing: false, elementsCount: 0 })).toBe(true);
    expect(shouldAutoPurgeOrphanedDraft({ existsInListing: false, elementsCount: 2 })).toBe(false);
    expect(shouldAutoPurgeOrphanedDraft({ existsInListing: true, elementsCount: 0 })).toBe(false);
  });

  it('stops retrying an orphaned draft after updateRemoteContent returns 404 without baseModifiedTime', async () => {
    const backup = createMemoryBackupAdapter();
    const updateRemoteContent = vi.fn(async () => {
      throw new DriveApiError('File not found: orphan-1', 404);
    });
    const coordinator = new NoteSyncCoordinator({
      transport: {
        getToken: () => 'tok',
        async getRemoteMeta() {
          return { exists: false, modifiedTime: null };
        },
        async getRemoteContent() {
          throw new DriveApiError('File not found: orphan-1', 404);
        },
        updateRemoteContent,
        async listRemoteNoteIds() {
          return new Set();
        },
      },
      backup,
    });

    const draft = makeDraft({
      noteId: 'orphan-1',
      baseModifiedTime: undefined,
      elementsCount: 2,
    });
    coordinator.drafts['orphan-1'] = draft;

    const firstOutcome = await coordinator.saveNote('orphan-1', draft);
    expect(firstOutcome).toBe('error');
    expect(coordinator.remoteDeletedNoteIds.has('orphan-1')).toBe(true);
    expect(updateRemoteContent).toHaveBeenCalledTimes(1);

    // Subsequent retries (periodic sync, reconnect, reload flush) must not hit Drive again
    expect(await coordinator.saveNote('orphan-1', draft)).toBe('skipped');
    await coordinator.reconnectAndSync();
    await coordinator.flushBeforeReload();
    expect(updateRemoteContent).toHaveBeenCalledTimes(1);

    // User discarding clears both the draft and the deleted marker
    coordinator.discardDraft('orphan-1');
    expect(coordinator.drafts['orphan-1']).toBeUndefined();
    expect(coordinator.remoteDeletedNoteIds.has('orphan-1')).toBe(false);
  });

  it('stops retrying an orphaned draft after getRemoteMeta reports remoteDeleted', async () => {
    const backup = createMemoryBackupAdapter();
    const getRemoteMeta = vi.fn(async () => ({ exists: false, modifiedTime: null }));
    const updateRemoteContent = vi.fn(async () => ({ modifiedTime: 't2' }));
    const coordinator = new NoteSyncCoordinator({
      transport: {
        getToken: () => 'tok',
        getRemoteMeta,
        async getRemoteContent() {
          throw new DriveApiError('File not found', 404);
        },
        updateRemoteContent,
        async listRemoteNoteIds() {
          return new Set();
        },
      },
      backup,
    });

    const draft = makeDraft({ noteId: 'deleted-1', baseModifiedTime: 't1', elementsCount: 1 });
    coordinator.drafts['deleted-1'] = draft;

    expect(await coordinator.saveNote('deleted-1', draft)).toBe('error');
    expect(coordinator.remoteDeletedNoteIds.has('deleted-1')).toBe(true);
    expect(getRemoteMeta).toHaveBeenCalledTimes(1);
    expect(updateRemoteContent).not.toHaveBeenCalled();

    await coordinator.reconnectAndSync();
    await coordinator.flushBeforeReload();
    expect(getRemoteMeta).toHaveBeenCalledTimes(1);
  });

  it('ignores late unmount drafts emitted after a note is marked deleting', async () => {
    const backup = createMemoryBackupAdapter();
    const updateRemoteContent = vi.fn(async () => ({ modifiedTime: 't2' }));
    const coordinator = new NoteSyncCoordinator({
      transport: {
        getToken: () => 'tok',
        async getRemoteMeta() {
          return { exists: false, modifiedTime: null };
        },
        async getRemoteContent() {
          throw new DriveApiError('File not found', 404);
        },
        updateRemoteContent,
        async listRemoteNoteIds() {
          return new Set();
        },
      },
      backup,
    });

    coordinator.recordLocalEdit(makeDraft({ noteId: 'del-open', elementsCount: 1 }));
    coordinator.markDeleting('del-open');

    // Simulates ExcalidrawWorkspace unmount cleanup firing after setActiveNoteId(null)
    coordinator.recordLocalEdit(
      makeDraft({ noteId: 'del-open', serializedJson: '{"elements":[{"id":"late"}]}', elementsCount: 1 })
    );

    expect(coordinator.drafts['del-open']).toBeUndefined();
    await coordinator.reconnectAndSync();
    await coordinator.flushBeforeReload();
    expect(updateRemoteContent).not.toHaveBeenCalled();
  });
});


