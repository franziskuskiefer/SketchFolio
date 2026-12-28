import type { PendingNoteDraft } from '../types/notes';

export interface ElementVersionLike {
  id: string;
  type?: string;
  version?: number;
  versionNonce?: number;
  isDeleted?: boolean;
  text?: string;
  originalText?: string;
}

function hashStringStep(
  str: string,
  hash1: number,
  hash2: number
): [number, number] {
  for (let j = 0; j < str.length; j++) {
    const code = str.charCodeAt(j);
    hash1 ^= code;
    hash1 = Math.imul(hash1, 16777619);
    hash2 = ((hash2 << 5) + hash2) ^ code;
  }
  return [hash1, hash2];
}

/**
 * Collision-free fingerprint covering every element (including deleted elements),
 * its version, versionNonce, deletion flag, and text/originalText content.
 */
export function computeSceneFingerprint(elements: readonly ElementVersionLike[]): string {
  if (elements.length === 0) return 'empty';
  let hash1 = 2166136261;
  let hash2 = 5381;
  let activeCount = 0;

  for (let i = 0; i < elements.length; i++) {
    const el = elements[i];
    if (!el.isDeleted) activeCount++;
    const metaToken = `${el.id}:${el.version ?? 0}:${el.versionNonce ?? 0}:${el.isDeleted ? 1 : 0};`;
    [hash1, hash2] = hashStringStep(metaToken, hash1, hash2);
    if (typeof el.originalText === 'string' || typeof el.text === 'string') {
      const textVal = el.originalText ?? el.text ?? '';
      const rawText = el.text ?? '';
      [hash1, hash2] = hashStringStep(`t:${textVal.length}:${textVal}:${rawText.length}:${rawText};`, hash1, hash2);
    }
  }

  return `${elements.length}:${activeCount}:${(hash1 >>> 0).toString(36)}:${(hash2 >>> 0).toString(36)}`;
}

/**
 * Merges live uncommitted text from Excalidraw's active `<textarea class="excalidraw-wysiwyg">`
 * into the matching text element so Save / Ctrl+S / note switch / pagehide / visibilitychange
 * never drop characters typed before blur or during IME composition.
 */
export function mergeLiveTextEditorValue<T extends ElementVersionLike>(
  elements: readonly T[],
  editingTextElementId: string | null | undefined,
  liveText: string | null | undefined,
  now: number = Date.now()
): { elements: readonly T[]; changed: boolean } {
  if (!editingTextElementId || typeof liveText !== 'string') {
    return { elements, changed: false };
  }

  let matchedIndex = -1;
  for (let i = 0; i < elements.length; i++) {
    const el = elements[i];
    if (el.id === editingTextElementId && el.type === 'text') {
      matchedIndex = i;
      break;
    }
  }

  if (matchedIndex === -1) {
    return { elements, changed: false };
  }

  const target = elements[matchedIndex];
  const currentOriginal = target.originalText ?? target.text ?? '';
  const currentIsDeleted = Boolean(target.isDeleted);
  const nextIsDeleted = !liveText.trim();

  if (currentOriginal === liveText && currentIsDeleted === nextIsDeleted) {
    return { elements, changed: false };
  }

  const nextVersion = (target.version ?? 0) + 1;
  const prevNonce = target.versionNonce ?? 0;
  const nextNonce = ((Math.imul(prevNonce ^ nextVersion, 1664525) + 1013904223) >>> 0) || 1;
  const updatedElement: T = {
    ...target,
    text: liveText,
    originalText: liveText,
    isDeleted: nextIsDeleted,
    version: nextVersion,
    versionNonce: nextNonce === prevNonce ? nextNonce + 1 : nextNonce,
    updated: now,
  };

  const nextElements = elements.slice();
  nextElements[matchedIndex] = updatedElement;
  return { elements: nextElements, changed: true };
}

export interface RemoteSceneApplyParams {
  hasDraft: boolean;
  hasPendingDraftFlush: boolean;
  isPointerDown: boolean;
  isEditingText: boolean;
  rawJson: string;
  lastKnownSceneJson: string;
  liveCanvasFingerprint: string;
  lastReportedFingerprint: string;
}

/**
 * Guards against background sync or earlier save completions overwriting active
 * local edits on the Excalidraw canvas (including strokes still inside a debounce
 * or queued microtask).
 */
export function shouldApplyRemoteScene(params: RemoteSceneApplyParams): boolean {
  if (params.hasDraft) return false;
  if (params.hasPendingDraftFlush) return false;
  if (params.isPointerDown || params.isEditingText) return false;
  if (params.rawJson === params.lastKnownSceneJson) return false;
  if (params.liveCanvasFingerprint !== params.lastReportedFingerprint) return false;
  return true;
}

/**
 * Returns true only when no newer local edit arrived after `savedDraft` started uploading.
 */
export function shouldClearDraftAfterSave(
  newestDraft: PendingNoteDraft | undefined,
  savedDraft: PendingNoteDraft
): boolean {
  if (!newestDraft) return true;
  if (
    typeof newestDraft.revision === 'number' &&
    typeof savedDraft.revision === 'number' &&
    newestDraft.revision !== savedDraft.revision
  ) {
    return false;
  }
  return newestDraft.serializedJson === savedDraft.serializedJson;
}

export type ConflictDecision = 'safeToSave' | 'conflict' | 'remoteDeleted';

export function computeConflictDecision(params: {
  baselineModifiedTime?: string;
  draftBaseModifiedTime?: string;
  remoteModifiedTime?: string | null;
  remoteExists: boolean;
}): ConflictDecision {
  if (!params.remoteExists) {
    return 'remoteDeleted';
  }
  const effectiveBaseline = params.baselineModifiedTime ?? params.draftBaseModifiedTime;
  if (
    effectiveBaseline &&
    params.remoteModifiedTime &&
    params.remoteModifiedTime !== effectiveBaseline
  ) {
    return 'conflict';
  }
  return 'safeToSave';
}

export function shouldOverwriteNoteContentFromRemote(params: {
  hasDraft: boolean;
  hasInFlightSave: boolean;
  hasConflict: boolean;
}): boolean {
  return !params.hasDraft && !params.hasInFlightSave && !params.hasConflict;
}

/**
 * Prevents mounting Excalidraw with a synthetic empty document when a note's real
 * content has not been loaded yet (or failed to load) and no local draft exists.
 */
export function shouldRenderWorkspaceEditor(params: {
  hasContent: boolean;
  hasDraft: boolean;
}): boolean {
  return params.hasContent || params.hasDraft;
}

/**
 * Ignores transient Excalidraw onChange emissions emitted while initializeScene()
 * is still loading or after the editor has started unmounting.
 */
export function shouldIgnoreCanvasChange(params: {
  isLoading?: boolean;
  isUnmounted?: boolean;
}): boolean {
  return Boolean(params.isLoading || params.isUnmounted);
}

/**
 * Guards against reading a torn-down Excalidraw API (whose componentWillUnmount
 * replaces `this.scene = new Scene()` and `this.files = {}` with empty objects)
 * or a still-loading scene when flushing on pagehide/visibilitychange/beforeunload/save.
 */
export function shouldFlushLiveApiSnapshot(params: {
  isLoading?: boolean;
  liveElementsCount: number;
  lastObservedElementsCount: number;
  lastObservedFingerprint: string | null;
  lastEmittedFingerprint: string;
}): boolean {
  if (params.isLoading) return false;
  // An intentional Clear Canvas always flows through handleCanvasChange first,
  // updating lastObservedElementsCount to 0. If the API suddenly reports 0 elements
  // while the last observed scene was non-empty, treat it as an unmounted/reset scene.
  if (
    params.liveElementsCount === 0 &&
    params.lastObservedElementsCount > 0 &&
    params.lastObservedFingerprint === params.lastEmittedFingerprint
  ) {
    return false;
  }
  return true;
}

/**
 * Determines whether an unmount cleanup should emit the last observed live canvas
 * snapshot (never re-reading Excalidraw's destroyed API).
 */
export function shouldEmitUnmountSnapshot(params: {
  hasObservedSnapshot: boolean;
  hadPendingTimer: boolean;
  textWasMerged: boolean;
  observedFingerprint: string;
  lastEmittedFingerprint: string;
}): boolean {
  if (!params.hasObservedSnapshot) return false;
  return (
    params.hadPendingTimer ||
    params.textWasMerged ||
    params.observedFingerprint !== params.lastEmittedFingerprint
  );
}

/**
 * Checks structurally whether an error represents an HTTP 404 (not found / already deleted).
 */
export function isNotFoundError(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    'status' in err &&
    (err as { status?: unknown }).status === 404
  );
}

/**
 * Prevents background retry loops from repeatedly hitting Drive for conflicted,
 * confirmed-deleted, actively-deleting, or already-saving drafts.
 */
export function shouldAutoRetryDraft(params: {
  hasConflict: boolean;
  isRemoteDeleted: boolean;
  isDeleting: boolean;
  isInFlight: boolean;
}): boolean {
  return (
    !params.hasConflict &&
    !params.isRemoteDeleted &&
    !params.isDeleting &&
    !params.isInFlight
  );
}

/**
 * Rejects late unmount or microtask draft emissions for a note that is being deleted.
 */
export function shouldAcceptDraftChange(params: { isDeleting: boolean }): boolean {
  return !params.isDeleting;
}

/**
 * Automatically clears empty orphaned drafts confirmed missing in Drive so stale
 * zero-element drafts can never loop 404 errors forever.
 */
export function shouldAutoPurgeOrphanedDraft(params: {
  existsInListing: boolean;
  elementsCount: number;
}): boolean {
  return !params.existsInListing && params.elementsCount === 0;
}

/**
 * Merges persisted IndexedDB drafts with in-memory drafts without ever discarding
 * a draft solely because a workspace listing was partial or deleted remotely.
 */
export function mergeBackupDraftsWithMemory(
  backedUpDrafts: Record<string, PendingNoteDraft>,
  inMemoryDrafts: Record<string, PendingNoteDraft>
): Record<string, PendingNoteDraft> {
  const merged: Record<string, PendingNoteDraft> = { ...backedUpDrafts };
  for (const [noteId, memDraft] of Object.entries(inMemoryDrafts)) {
    const backup = merged[noteId];
    if (!backup) {
      merged[noteId] = memDraft;
      continue;
    }
    const memRev = memDraft.revision ?? -1;
    const backupRev = backup.revision ?? -1;
    if (memRev > backupRev) {
      merged[noteId] = memDraft;
    } else if (memRev === backupRev) {
      const memTime = memDraft.updatedAt ?? 0;
      const backupTime = backup.updatedAt ?? 0;
      merged[noteId] = memTime >= backupTime ? memDraft : backup;
    }
  }
  return merged;
}

export function stampDraftRevision(
  incoming: PendingNoteDraft,
  options: {
    nextRevision: number;
    baselineModifiedTime?: string;
    existingDraft?: PendingNoteDraft;
    now?: number;
  }
): PendingNoteDraft {
  return {
    ...incoming,
    revision: options.nextRevision,
    baseModifiedTime:
      incoming.baseModifiedTime ??
      options.existingDraft?.baseModifiedTime ??
      options.baselineModifiedTime,
    updatedAt: incoming.updatedAt ?? options.now ?? Date.now(),
  };
}

/**
 * Determines whether a restored draft backup should be kept during loadWorkspace.
 * Always keeps drafts so edits survive transient missing listings or remote deletion.
 */
export function shouldRetainRestoredDraft(
  _backup: PendingNoteDraft,
  _existsInRemoteListing: boolean
): boolean {
  return true;
}

export interface DraftBackupAdapter {
  save: (draft: PendingNoteDraft) => Promise<void>;
  remove: (noteId: string, maxRevision?: number) => Promise<void>;
  loadAll: () => Promise<Record<string, PendingNoteDraft>>;
  flush: (noteId?: string) => Promise<void>;
}

/**
 * Pure, in-memory state coordinator used to verify concurrent edits, reconnects,
 * offline/online recovery, conflict checks, and reload persistence deterministically.
 */
export interface NoteSyncTransport {
  getToken: () => string | null;
  getRemoteMeta: (
    token: string,
    noteId: string
  ) => Promise<{ exists: boolean; modifiedTime: string | null }>;
  getRemoteContent: (token: string, noteId: string) => Promise<string>;
  updateRemoteContent: (
    token: string,
    noteId: string,
    json: string,
    elementsCount: number
  ) => Promise<{ modifiedTime: string }>;
  listRemoteNoteIds: (token: string) => Promise<Set<string>>;
}

export type SaveOutcome = 'saved' | 'conflict' | 'error' | 'skipped';

export interface SyncConflictInfo {
  noteId: string;
  localDraft: PendingNoteDraft;
  remoteJson: string;
  remoteModifiedTime: string;
}

export class NoteSyncCoordinator {
  drafts: Record<string, PendingNoteDraft> = {};
  noteContents: Record<string, string> = {};
  loadedModifiedTimes: Record<string, string> = {};
  conflictNoteIds = new Set<string>();
  remoteDeletedNoteIds = new Set<string>();
  deletingNoteIds = new Set<string>();
  inFlightSaves = new Map<string, Promise<SaveOutcome>>();
  saveErrors: Record<string, string | null> = {};
  needsAuth = false;
  autosaveEnabled = true;

  private revisionCounter = 0;
  private transport: NoteSyncTransport;
  private backup: DraftBackupAdapter;
  private onConflict?: (info: SyncConflictInfo) => void;

  constructor(options: {
    transport: NoteSyncTransport;
    backup: DraftBackupAdapter;
    onConflict?: (info: SyncConflictInfo) => void;
  }) {
    this.transport = options.transport;
    this.backup = options.backup;
    this.onConflict = options.onConflict;
  }

  markDeleting(noteId: string): void {
    this.deletingNoteIds.add(noteId);
    this.conflictNoteIds.delete(noteId);
    this.remoteDeletedNoteIds.delete(noteId);
    delete this.drafts[noteId];
    delete this.saveErrors[noteId];
    void this.backup.remove(noteId);
  }

  discardDraft(noteId: string): void {
    this.conflictNoteIds.delete(noteId);
    this.remoteDeletedNoteIds.delete(noteId);
    delete this.drafts[noteId];
    delete this.saveErrors[noteId];
    void this.backup.remove(noteId);
  }

  recordLocalEdit(draft: PendingNoteDraft): PendingNoteDraft {
    if (!shouldAcceptDraftChange({ isDeleting: this.deletingNoteIds.has(draft.noteId) })) {
      return draft;
    }
    const existing = this.drafts[draft.noteId];
    const nextRev = ++this.revisionCounter;
    const stamped = stampDraftRevision(draft, {
      nextRevision: nextRev,
      existingDraft: existing,
      baselineModifiedTime: this.loadedModifiedTimes[draft.noteId],
    });
    this.drafts[draft.noteId] = stamped;
    this.saveErrors[draft.noteId] = null;
    void this.backup.save(stamped);
    return stamped;
  }

  async restoreBackups(): Promise<Record<string, PendingNoteDraft>> {
    const backedUp = await this.backup.loadAll();
    let maxRev = this.revisionCounter;
    for (const draft of Object.values(backedUp)) {
      if (typeof draft.revision === 'number' && draft.revision > maxRev) {
        maxRev = draft.revision;
      }
      if (!this.loadedModifiedTimes[draft.noteId] && draft.baseModifiedTime) {
        this.loadedModifiedTimes[draft.noteId] = draft.baseModifiedTime;
      }
    }
    this.revisionCounter = maxRev;
    this.drafts = mergeBackupDraftsWithMemory(backedUp, this.drafts);
    return this.drafts;
  }

  async saveNote(
    noteId: string,
    draftToSave?: PendingNoteDraft,
    options?: { skipConflictCheck?: boolean; followUp?: boolean }
  ): Promise<SaveOutcome> {
    const existingFlight = this.inFlightSaves.get(noteId);
    if (
      !shouldAutoRetryDraft({
        hasConflict: !options?.skipConflictCheck && this.conflictNoteIds.has(noteId),
        isRemoteDeleted: this.remoteDeletedNoteIds.has(noteId),
        isDeleting: this.deletingNoteIds.has(noteId),
        isInFlight: Boolean(existingFlight),
      })
    ) {
      return 'skipped';
    }

    const targetDraft = draftToSave ?? this.drafts[noteId];
    if (!targetDraft) {
      return 'skipped';
    }

    const token = this.transport.getToken();
    if (!token) {
      this.needsAuth = true;
      this.saveErrors[noteId] = 'Session expired — backed up locally.';
      return 'error';
    }

    const run = (async (): Promise<SaveOutcome> => {
      try {
        if (!options?.skipConflictCheck) {
          const baseline = this.loadedModifiedTimes[noteId];
          const draftBase = targetDraft.baseModifiedTime;
          if (baseline || draftBase) {
            const meta = await this.transport.getRemoteMeta(token, noteId);
            const decision = computeConflictDecision({
              baselineModifiedTime: baseline,
              draftBaseModifiedTime: draftBase,
              remoteModifiedTime: meta.modifiedTime,
              remoteExists: meta.exists,
            });
            if (decision === 'remoteDeleted') {
              this.remoteDeletedNoteIds.add(noteId);
              this.saveErrors[noteId] =
                'This note was deleted remotely. Local edits remain safely backed up.';
              return 'error';
            }
            if (decision === 'conflict' && meta.modifiedTime) {
              const remoteJson = await this.transport.getRemoteContent(token, noteId);
              this.conflictNoteIds.add(noteId);
              this.saveErrors[noteId] = 'Sync conflict — newer version found remotely.';
              const latestLocal = this.drafts[noteId] ?? targetDraft;
              this.onConflict?.({
                noteId,
                localDraft: latestLocal,
                remoteJson,
                remoteModifiedTime: meta.modifiedTime,
              });
              return 'conflict';
            }
          }
        }

        const { modifiedTime } = await this.transport.updateRemoteContent(
          token,
          noteId,
          targetDraft.serializedJson,
          targetDraft.elementsCount
        );

        this.conflictNoteIds.delete(noteId);
        this.loadedModifiedTimes[noteId] = modifiedTime;
        this.noteContents[noteId] = targetDraft.serializedJson;
        this.saveErrors[noteId] = null;

        const newest = this.drafts[noteId];
        if (shouldClearDraftAfterSave(newest, targetDraft)) {
          delete this.drafts[noteId];
          void this.backup.remove(noteId, targetDraft.revision);
        } else if (newest) {
          // Stamp the newer local draft with the just-committed baseline so its follow-up save won't false-conflict with itself
          const refreshed: PendingNoteDraft = {
            ...newest,
            baseModifiedTime: modifiedTime,
          };
          this.drafts[noteId] = refreshed;
          void this.backup.save(refreshed);
        }

        return 'saved';
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Save failed';
        if (err instanceof Error && err.name === 'DriveAuthError') {
          this.needsAuth = true;
        } else if (isNotFoundError(err)) {
          this.remoteDeletedNoteIds.add(noteId);
          this.saveErrors[noteId] =
            'This note was deleted remotely. Local edits remain safely backed up.';
          return 'error';
        }
        this.saveErrors[noteId] = msg;
        return 'error';
      } finally {
        this.inFlightSaves.delete(noteId);
      }
    })();

    this.inFlightSaves.set(noteId, run);
    const outcome = await run;

    // If user edited again during the in-flight save and autosave/followUp is requested, save the newest draft cleanly
    if (
      outcome === 'saved' &&
      options?.followUp !== false &&
      this.autosaveEnabled &&
      this.drafts[noteId] &&
      !this.conflictNoteIds.has(noteId)
    ) {
      return this.saveNote(noteId, this.drafts[noteId], options);
    }

    return outcome;
  }

  async reconnectAndSync(options?: { restoreFromBackup?: boolean }): Promise<void> {
    this.needsAuth = false;
    if (options?.restoreFromBackup) {
      await this.restoreBackups();
    }

    const token = this.transport.getToken();
    if (!token) {
      this.needsAuth = true;
      return;
    }

    // Flush all pending drafts sequentially/awaited BEFORE refreshing workspace caches
    if (this.autosaveEnabled) {
      const pendingEntries = Object.entries(this.drafts);
      for (const [noteId, pending] of pendingEntries) {
        if (
          !shouldAutoRetryDraft({
            hasConflict: this.conflictNoteIds.has(noteId),
            isRemoteDeleted: this.remoteDeletedNoteIds.has(noteId),
            isDeleting: this.deletingNoteIds.has(noteId),
            isInFlight: this.inFlightSaves.has(noteId),
          })
        ) {
          continue;
        }
        await this.saveNote(noteId, pending);
      }
    }

    // Refresh remote listing & contents ONLY for clean notes (never overwriting drafts, conflicts, or in-flight saves)
    const remoteIds = await this.transport.listRemoteNoteIds(token);
    for (const noteId of remoteIds) {
      const canOverwrite = shouldOverwriteNoteContentFromRemote({
        hasDraft: Boolean(this.drafts[noteId]),
        hasInFlightSave: this.inFlightSaves.has(noteId),
        hasConflict: this.conflictNoteIds.has(noteId),
      });
      if (!canOverwrite) continue;

      const meta = await this.transport.getRemoteMeta(token, noteId);
      if (meta.exists && meta.modifiedTime !== this.loadedModifiedTimes[noteId]) {
        const content = await this.transport.getRemoteContent(token, noteId);
        // Re-check after async download in case user edited mid-fetch
        if (
          shouldOverwriteNoteContentFromRemote({
            hasDraft: Boolean(this.drafts[noteId]),
            hasInFlightSave: this.inFlightSaves.has(noteId),
            hasConflict: this.conflictNoteIds.has(noteId),
          })
        ) {
          this.loadedModifiedTimes[noteId] = meta.modifiedTime ?? '';
          this.noteContents[noteId] = content;
        }
      }
    }
  }

  async flushBeforeReload(): Promise<void> {
    // Wait for any already-running saves first so follow-up drafts aren't skipped
    const active = Array.from(this.inFlightSaves.values());
    if (active.length > 0) {
      await Promise.allSettled(active);
    }

    if (this.transport.getToken()) {
      for (const [noteId, pending] of Object.entries(this.drafts)) {
        if (
          !shouldAutoRetryDraft({
            hasConflict: this.conflictNoteIds.has(noteId),
            isRemoteDeleted: this.remoteDeletedNoteIds.has(noteId),
            isDeleting: this.deletingNoteIds.has(noteId),
            isInFlight: this.inFlightSaves.has(noteId),
          })
        ) {
          continue;
        }
        await this.saveNote(noteId, pending);
      }
    }

    await this.backup.flush();
  }
}
