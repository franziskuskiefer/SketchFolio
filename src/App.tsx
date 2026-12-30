import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Check,
  ChevronRight,
  LogOut,
  Moon,
  PanelLeft,
  PanelLeftClose,
  RefreshCw,
  Sun,
} from 'lucide-react';
import {
  type GoogleUser,
  getAccessToken,
  getSavedUserHint,
  googleSignIn,
  invalidateAccessToken,
  logout,
  preloadGoogleIdentityServices,
} from './services/googleAuth';
import {
  DriveApiError,
  DriveAuthError,
  createDriveNotebook,
  createDriveNote,
  ensureRootFolder,
  formatDriveErrorMessage,
  getDriveFileModifiedTime,
  getDriveNoteContent,
  listWorkspaceItems,
  moveDriveItem,
  renameDriveItem,
  trashDriveItem,
  updateDriveNoteContent,
} from './services/googleDrive';
import type {
  ItemKind,
  NoteTemplateId,
  PendingNoteDraft,
  WorkspaceItem,
} from './types/notes';
import { createNoteJsonFromTemplate } from './utils/noteTemplates';
import { countActiveElementsInJson, mergeExcalidrawNotes } from './utils/noteMerge';
import {
  clearAllPendingDraftBackups,
  deletePendingDraftBackup,
  flushPendingDraftBackups,
  loadAllPendingDraftBackups,
  savePendingDraftBackup,
} from './utils/draftBackup';
import {
  computeConflictDecision,
  isNotFoundError,
  mergeBackupDraftsWithMemory,
  shouldAcceptDraftChange,
  shouldAutoPurgeOrphanedDraft,
  shouldAutoRetryDraft,
  shouldClearDraftAfterSave,
  shouldOverwriteNoteContentFromRemote,
  shouldRenderWorkspaceEditor,
  shouldRetainRestoredDraft,
  stampDraftRevision,
} from './utils/noteSyncController';
import {
  createNoteJsonFromImportedMedia,
  isExcalidrawFile,
  isImageFile,
  isPdfFile,
} from './utils/mediaImport';
import { AuthGate } from './components/AuthGate';
import { SidebarTree } from './components/SidebarTree';
import {
  ExcalidrawWorkspace,
  type NoteSaveStatus,
} from './components/ExcalidrawWorkspace';
import { ContainerOverview } from './components/ContainerOverview';
import {
  ConfirmActionModal,
  ConflictResolutionModal,
  CreateItemModal,
  MoveItemModal,
  RenameItemModal,
  type ConflictResolutionChoice,
} from './components/Modals';
import { PWAInstallButton } from './components/PWAInstallButton';
import { PWAUpdateButton } from './components/PWAUpdateButton';
import { OfflineIndicator } from './components/OfflineIndicator';
import {
  BackgroundOpsToast,
  type BackgroundOperation,
} from './components/BackgroundOpsToast';
import {
  type CollabInviteParams,
  LIVE_SHARING_ENABLED,
  clearCollabHashFromUrl,
  parseCollabInviteFromHash,
} from './utils/collabCrypto';
import { checkForPWAUpdate } from './hooks/usePWAUpdate';

type ModalState =
  | { type: 'none' }
  | { type: 'create'; kind: ItemKind; parentId: string }
  | { type: 'rename'; item: WorkspaceItem }
  | { type: 'move'; item: WorkspaceItem }
  | { type: 'confirmDelete'; item: WorkspaceItem; descendantCount: number }
  | { type: 'confirmDiscard'; note: WorkspaceItem }
  | {
      type: 'confirmDuplicate';
      note: WorkspaceItem;
    }
  | {
      type: 'confirmImport';
      fileName: string;
      contentJson: string;
      elementsCount: number;
      pageCount?: number;
      parentId: string;
    }
  | {
      type: 'conflict';
      noteId: string;
      noteName: string;
      parentId: string;
      localDraft: PendingNoteDraft;
      remoteJson: string;
      remoteModifiedTime: string;
    };

const LAST_LOCATION_KEY = 'sketchfolio_last_view';
const LEGACY_SESSION_LOCATION_KEY = 'sketchfolio_active_view';

function isWideLandscapeViewport(): boolean {
  if (typeof window === 'undefined') return true;
  return window.innerWidth >= 1024 && window.innerWidth > window.innerHeight;
}

export default function App() {
  const [user, setUser] = useState<GoogleUser | null>(() => getSavedUserHint());
  const [needsAuth, setNeedsAuth] = useState<boolean>(true);
  const [hasEnteredWorkspace, setHasEnteredWorkspace] = useState<boolean>(false);
  const [guestInvite, setGuestInvite] = useState<CollabInviteParams | null>(() =>
    LIVE_SHARING_ENABLED && typeof window !== 'undefined' ? parseCollabInviteFromHash() : null
  );
  const [guestNoteName, setGuestNoteName] = useState<string>('Shared Note');
  const [isSigningIn, setIsSigningIn] = useState<boolean>(false);
  const [authError, setAuthError] = useState<string | null>(null);

  const [theme, setTheme] = useState<'light' | 'dark'>(() => {
    if (typeof window !== 'undefined') {
      const saved = window.localStorage.getItem('sketchfolio_theme');
      if (saved === 'dark' || saved === 'light') return saved;
    }
    return 'light';
  });

  const [isWideLandscape, setIsWideLandscape] = useState<boolean>(() => isWideLandscapeViewport());
  const [sidebarOpen, setSidebarOpen] = useState<boolean>(() => isWideLandscapeViewport());
  const wasWideLandscapeRef = useRef<boolean>(isWideLandscape);
  const [rootFolderId, setRootFolderId] = useState<string>('');
  const [items, setItems] = useState<Record<string, WorkspaceItem>>({});
  const [isSyncing, setIsSyncing] = useState(false);
  const [workspaceError, setWorkspaceError] = useState<string | null>(null);

  const [selectedContainerId, setSelectedContainerId] = useState<string>('');
  const [activeNoteId, setActiveNoteId] = useState<string | null>(null);
  const [noteContents, setNoteContents] = useState<Record<string, string>>({});
  const [isLoadingNote, setIsLoadingNote] = useState(false);

  const [drafts, setDrafts] = useState<Record<string, PendingNoteDraft>>({});
  const [discardVersion, setDiscardVersion] = useState(0);
  const [autosaveEnabled, setAutosaveEnabled] = useState<boolean>(() => {
    if (typeof window !== 'undefined') {
      const saved = window.localStorage.getItem('sketchfolio_autosave');
      if (saved === 'false') return false;
    }
    return true;
  });
  const [saveStatusByNote, setSaveStatusByNote] = useState<Record<string, NoteSaveStatus>>({});
  const [saveErrorByNote, setSaveErrorByNote] = useState<Record<string, string | null>>({});
  const [modal, setModal] = useState<ModalState>({ type: 'none' });
  const [conflictAction, setConflictAction] = useState<ConflictResolutionChoice | null>(null);
  const [backgroundOps, setBackgroundOps] = useState<BackgroundOperation[]>([]);
  const [isImportingFiles, setIsImportingFiles] = useState(false);
  const [importProgressLabel, setImportProgressLabel] = useState<string | null>(null);

  const [hasRestoredLocation, setHasRestoredLocation] = useState(false);

  const latestDraftsRef = useRef<Record<string, PendingNoteDraft>>({});
  const autosaveTimersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
  const bgOpTimersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
  const bgOpCounterRef = useRef(0);
  const inFlightMutationCountRef = useRef(0);
  const inFlightSaveRef = useRef<Set<string>>(new Set());
  const inFlightSavePromisesRef = useRef<
    Map<string, Promise<'saved' | 'conflict' | 'error' | 'skipped'>>
  >(new Map());
  const [remoteDeletedNoteIds, setRemoteDeletedNoteIds] = useState<string[]>([]);
  const draftRevisionRef = useRef<number>(0);
  const conflictNoteIdsRef = useRef<Set<string>>(new Set());
  const remoteDeletedNoteIdsRef = useRef<Set<string>>(new Set());
  const deletingNoteIdsRef = useRef<Set<string>>(new Set());
  const autosaveEnabledRef = useRef(autosaveEnabled);
  autosaveEnabledRef.current = autosaveEnabled;
  const hasEnteredWorkspaceRef = useRef(hasEnteredWorkspace);
  hasEnteredWorkspaceRef.current = hasEnteredWorkspace;
  const userEmailRef = useRef<string | null>(user?.email ?? null);
  userEmailRef.current = user?.email ?? null;
  const activeNoteIdRef = useRef(activeNoteId);
  activeNoteIdRef.current = activeNoteId;
  const selectedContainerIdRef = useRef(selectedContainerId);
  selectedContainerIdRef.current = selectedContainerId;
  const rootFolderIdRef = useRef(rootFolderId);
  rootFolderIdRef.current = rootFolderId;
  const itemsRef = useRef(items);
  itemsRef.current = items;
  const noteContentsRef = useRef(noteContents);
  noteContentsRef.current = noteContents;
  const loadedModifiedTimeRef = useRef<Record<string, string>>({});
  const syncInFlightRef = useRef<boolean>(false);
  const lastBackgroundSyncAtRef = useRef<number>(0);

  const dismissBackgroundOp = useCallback((id: string) => {
    const existingTimer = bgOpTimersRef.current.get(id);
    if (existingTimer) {
      clearTimeout(existingTimer);
      bgOpTimersRef.current.delete(id);
    }
    setBackgroundOps((prev) => prev.filter((op) => op.id !== id));
  }, []);

  const startBackgroundOp = useCallback((label: string): string => {
    const id = `bg-op-${++bgOpCounterRef.current}`;
    setBackgroundOps((prev) => [...prev, { id, status: 'running', label }]);
    return id;
  }, []);

  const finishBackgroundOp = useCallback(
    (
      id: string,
      label: string,
      extra?: { actionLabel?: string; onAction?: () => void }
    ) => {
      setBackgroundOps((prev) =>
        prev.map((op) =>
          op.id === id
            ? {
                ...op,
                status: 'done',
                label,
                detail: undefined,
                actionLabel: extra?.actionLabel,
                onAction: extra?.onAction,
              }
            : op
        )
      );
      const existingTimer = bgOpTimersRef.current.get(id);
      if (existingTimer) clearTimeout(existingTimer);
      const timer = setTimeout(() => {
        bgOpTimersRef.current.delete(id);
        setBackgroundOps((prev) => prev.filter((op) => op.id !== id));
      }, extra?.actionLabel ? 6000 : 3000);
      bgOpTimersRef.current.set(id, timer);
    },
    []
  );

  const failBackgroundOp = useCallback((id: string, label: string, detail?: string) => {
    const existingTimer = bgOpTimersRef.current.get(id);
    if (existingTimer) {
      clearTimeout(existingTimer);
      bgOpTimersRef.current.delete(id);
    }
    setBackgroundOps((prev) =>
      prev.map((op) =>
        op.id === id
          ? {
              ...op,
              status: 'error',
              label,
              detail,
              actionLabel: undefined,
              onAction: undefined,
            }
          : op
      )
    );
  }, []);

  useEffect(() => {
    window.localStorage.setItem('sketchfolio_autosave', String(autosaveEnabled));
  }, [autosaveEnabled]);

  useEffect(() => {
    const timers = autosaveTimersRef.current;
    const bgTimers = bgOpTimersRef.current;
    return () => {
      for (const timer of timers.values()) {
        clearTimeout(timer);
      }
      timers.clear();
      for (const timer of bgTimers.values()) {
        clearTimeout(timer);
      }
      bgTimers.clear();
    };
  }, []);

  useEffect(() => {
    const root = document.documentElement;
    if (theme === 'dark') {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
    window.localStorage.setItem('sketchfolio_theme', theme);
  }, [theme]);

  useEffect(() => {
    const resetViewportScroll = () => {
      if (window.scrollX !== 0 || window.scrollY !== 0) {
        window.scrollTo(0, 0);
      }
    };
    const handleViewportChange = () => {
      const nextWideLandscape = isWideLandscapeViewport();
      setIsWideLandscape(nextWideLandscape);
      if (wasWideLandscapeRef.current && !nextWideLandscape) {
        setSidebarOpen(false);
      }
      wasWideLandscapeRef.current = nextWideLandscape;
    };
    window.addEventListener('scroll', resetViewportScroll, { passive: true });
    window.addEventListener('focusin', resetViewportScroll, { passive: true });
    window.addEventListener('resize', handleViewportChange, { passive: true });
    window.addEventListener('orientationchange', handleViewportChange, { passive: true });
    return () => {
      window.removeEventListener('scroll', resetViewportScroll);
      window.removeEventListener('focusin', resetViewportScroll);
      window.removeEventListener('resize', handleViewportChange);
      window.removeEventListener('orientationchange', handleViewportChange);
    };
  }, []);

  useEffect(() => {
    if (needsAuth || !hasEnteredWorkspace || !rootFolderId || !hasRestoredLocation) {
      return;
    }
    try {
      window.localStorage.setItem(
        LAST_LOCATION_KEY,
        JSON.stringify({
          email: user?.email ?? null,
          containerId: selectedContainerId || rootFolderId,
          noteId: activeNoteId,
        })
      );
    } catch {
      // Ignore storage errors
    }
  }, [needsAuth, hasEnteredWorkspace, rootFolderId, hasRestoredLocation, selectedContainerId, activeNoteId, user?.email]);

  const handleDriveFailure = useCallback((err: unknown) => {
    if (err instanceof DriveAuthError) {
      invalidateAccessToken();
      setNeedsAuth(true);
      setAuthError(err.message);
      return;
    }
    setWorkspaceError(formatDriveErrorMessage(err));
  }, []);

  const loadWorkspace = useCallback(
    async (
      token: string,
      options:
        | boolean
        | {
            restoreLastLocation?: boolean;
            background?: boolean;
            forceActiveRefresh?: boolean;
          } = false
    ) => {
      const normalized =
        typeof options === 'boolean' ? { restoreLastLocation: options } : options;
      const restoreLastLocation = normalized.restoreLastLocation ?? false;
      const background = normalized.background ?? false;
      const forceActiveRefresh = normalized.forceActiveRefresh ?? false;

      if (syncInFlightRef.current) {
        return;
      }

      syncInFlightRef.current = true;
      if (!background) {
        setIsSyncing(true);
        setWorkspaceError(null);
      }

      try {
        const rootId =
          background && rootFolderIdRef.current
            ? rootFolderIdRef.current
            : await ensureRootFolder(token);
        rootFolderIdRef.current = rootId;
        setRootFolderId(rootId);

        const loadedItems = await listWorkspaceItems(token, rootId);
        setItems(loadedItems);

        let nextContainerId = rootId;
        let nextNoteId: string | null = null;

        if (restoreLastLocation) {
          try {
            const raw =
              window.localStorage.getItem(LAST_LOCATION_KEY) ??
              window.sessionStorage.getItem(LEGACY_SESSION_LOCATION_KEY);
            if (raw) {
              const saved = JSON.parse(raw) as {
                email?: string | null;
                containerId?: string;
                noteId?: string | null;
              };
              const currentEmail = userEmailRef.current;
              const matchesAccount =
                !saved.email || !currentEmail || saved.email === currentEmail;
              if (matchesAccount) {
                if (saved.noteId && loadedItems[saved.noteId]?.kind === 'note') {
                  nextNoteId = saved.noteId;
                  nextContainerId = loadedItems[saved.noteId].parentId || rootId;
                } else if (
                  saved.containerId &&
                  (saved.containerId === rootId || loadedItems[saved.containerId]?.kind === 'notebook')
                ) {
                  nextContainerId = saved.containerId;
                }
              }
            }
          } catch {
            // Ignore malformed saved location
          }
        }

        setSelectedContainerId((prev) => {
          if (restoreLastLocation) return nextContainerId;
          if (prev && (prev === rootId || loadedItems[prev]?.kind === 'notebook')) {
            return prev;
          }
          return rootId;
        });
        if (restoreLastLocation) {
          if (nextNoteId) {
            setActiveNoteId(nextNoteId);
          }
          setHasRestoredLocation(true);
        }

        if (restoreLastLocation) {
          const backedUpDrafts = await loadAllPendingDraftBackups();
          const retainedBackedUp: Record<string, PendingNoteDraft> = {};
          let maxRev = draftRevisionRef.current;
          for (const [id, backup] of Object.entries(backedUpDrafts)) {
            const existsRemotely = loadedItems[id]?.kind === 'note';
            if (shouldRetainRestoredDraft(backup, existsRemotely)) {
              retainedBackedUp[id] = backup;
              if (typeof backup.revision === 'number' && backup.revision > maxRev) {
                maxRev = backup.revision;
              }
              if (!loadedModifiedTimeRef.current[id] && backup.baseModifiedTime) {
                loadedModifiedTimeRef.current[id] = backup.baseModifiedTime;
              }
            }
          }
          draftRevisionRef.current = maxRev;
          if (Object.keys(retainedBackedUp).length > 0) {
            const merged = mergeBackupDraftsWithMemory(
              retainedBackedUp,
              latestDraftsRef.current
            );
            latestDraftsRef.current = merged;
            setDrafts(merged);
            setSaveStatusByNote((prev) => {
              const next = { ...prev };
              for (const id of Object.keys(retainedBackedUp)) {
                next[id] = 'pending';
              }
              return next;
            });
          }
        }

        const targetActiveId = restoreLastLocation ? nextNoteId : activeNoteIdRef.current;

        // Evict deleted or remotely modified non-active notes from cache so opening them fetches latest
        const staleCacheIds: string[] = [];
        for (const cachedId of Object.keys(noteContentsRef.current)) {
          if (cachedId === targetActiveId) continue;
          if (
            !shouldOverwriteNoteContentFromRemote({
              hasDraft: Boolean(latestDraftsRef.current[cachedId]),
              hasInFlightSave: inFlightSaveRef.current.has(cachedId),
              hasConflict: conflictNoteIdsRef.current.has(cachedId),
            })
          ) {
            continue;
          }
          const remoteItem = loadedItems[cachedId];
          if (
            !remoteItem ||
            (loadedModifiedTimeRef.current[cachedId] &&
              loadedModifiedTimeRef.current[cachedId] !== remoteItem.modifiedTime)
          ) {
            staleCacheIds.push(cachedId);
            delete loadedModifiedTimeRef.current[cachedId];
          }
        }
        if (staleCacheIds.length > 0) {
          setNoteContents((prev) => {
            const next = { ...prev };
            for (const id of staleCacheIds) {
              delete next[id];
            }
            return next;
          });
        }

        if (targetActiveId) {
          const remoteActive = loadedItems[targetActiveId];
          if (!remoteActive && !latestDraftsRef.current[targetActiveId]) {
            if (!restoreLastLocation) {
              setActiveNoteId(null);
            }
          } else if (
            remoteActive &&
            shouldOverwriteNoteContentFromRemote({
              hasDraft: Boolean(latestDraftsRef.current[targetActiveId]),
              hasInFlightSave: inFlightSaveRef.current.has(targetActiveId),
              hasConflict: conflictNoteIdsRef.current.has(targetActiveId),
            })
          ) {
            const isMissingContent = noteContentsRef.current[targetActiveId] === undefined;
            const hasNewerRemote =
              loadedModifiedTimeRef.current[targetActiveId] !== remoteActive.modifiedTime;
            const shouldFetchActive =
              restoreLastLocation || forceActiveRefresh || isMissingContent || hasNewerRemote;

            if (shouldFetchActive) {
              if (restoreLastLocation || isMissingContent) {
                setIsLoadingNote(true);
              }
              try {
                const content = await getDriveNoteContent(token, targetActiveId);
                // Re-check before applying in case user started editing while download was in flight
                if (
                  shouldOverwriteNoteContentFromRemote({
                    hasDraft: Boolean(latestDraftsRef.current[targetActiveId]),
                    hasInFlightSave: inFlightSaveRef.current.has(targetActiveId),
                    hasConflict: conflictNoteIdsRef.current.has(targetActiveId),
                  })
                ) {
                  loadedModifiedTimeRef.current[targetActiveId] = remoteActive.modifiedTime;
                  setNoteContents((prev) =>
                    prev[targetActiveId] === content ? prev : { ...prev, [targetActiveId]: content }
                  );
                }
                if (restoreLastLocation) {
                  setActiveNoteId(targetActiveId);
                }
              } catch (noteErr) {
                if (noteErr instanceof DriveApiError && noteErr.status === 404) {
                  if (!latestDraftsRef.current[targetActiveId]) {
                    setActiveNoteId(null);
                    setItems((prev) => {
                      if (!prev[targetActiveId]) return prev;
                      const next = { ...prev };
                      delete next[targetActiveId];
                      return next;
                    });
                    delete loadedModifiedTimeRef.current[targetActiveId];
                  } else {
                    remoteDeletedNoteIdsRef.current.add(targetActiveId);
                    setRemoteDeletedNoteIds(Array.from(remoteDeletedNoteIdsRef.current));
                  }
                  setWorkspaceError(formatDriveErrorMessage(noteErr));
                  return;
                }
                if (restoreLastLocation) {
                  setActiveNoteId(null);
                  throw noteErr;
                }
                if (noteErr instanceof DriveAuthError) {
                  throw noteErr;
                }
                if (!background) {
                  throw noteErr;
                }
              } finally {
                if (restoreLastLocation || isMissingContent) {
                  setIsLoadingNote(false);
                }
              }
            } else if (restoreLastLocation) {
              setActiveNoteId(targetActiveId);
            }
          } else if (
            restoreLastLocation &&
            (remoteActive || latestDraftsRef.current[targetActiveId])
          ) {
            setActiveNoteId(targetActiveId);
          }
        }
      } catch (err) {
        if (err instanceof DriveAuthError || !background) {
          handleDriveFailure(err);
        }
      } finally {
        syncInFlightRef.current = false;
        lastBackgroundSyncAtRef.current = Date.now();
        if (!background) {
          setIsSyncing(false);
        }
      }
    },
    [handleDriveFailure]
  );

  useEffect(() => {
    preloadGoogleIdentityServices();
  }, []);

  const clearNoteAutosaveTimer = useCallback((noteId: string) => {
    const existing = autosaveTimersRef.current.get(noteId);
    if (existing) {
      clearTimeout(existing);
      autosaveTimersRef.current.delete(noteId);
    }
  }, []);

  const markNoteRemoteDeleted = useCallback((noteId: string) => {
    if (!remoteDeletedNoteIdsRef.current.has(noteId)) {
      remoteDeletedNoteIdsRef.current.add(noteId);
      setRemoteDeletedNoteIds(Array.from(remoteDeletedNoteIdsRef.current));
    }
  }, []);

  const clearNoteRemoteDeleted = useCallback((noteId: string) => {
    if (remoteDeletedNoteIdsRef.current.delete(noteId)) {
      setRemoteDeletedNoteIds(Array.from(remoteDeletedNoteIdsRef.current));
    }
  }, []);

  const purgeLocalNoteDraft = useCallback(
    (noteId: string) => {
      clearNoteAutosaveTimer(noteId);
      conflictNoteIdsRef.current.delete(noteId);
      clearNoteRemoteDeleted(noteId);
      delete latestDraftsRef.current[noteId];
      delete loadedModifiedTimeRef.current[noteId];
      void deletePendingDraftBackup(noteId);
      setDrafts((prev) => {
        if (!prev[noteId]) return prev;
        const next = { ...prev };
        delete next[noteId];
        return next;
      });
      setSaveStatusByNote((prev) => {
        if (!(noteId in prev)) return prev;
        const next = { ...prev };
        delete next[noteId];
        return next;
      });
      setSaveErrorByNote((prev) => {
        if (!(noteId in prev)) return prev;
        const next = { ...prev };
        delete next[noteId];
        return next;
      });
    },
    [clearNoteAutosaveTimer, clearNoteRemoteDeleted]
  );

  const handleConfirmedRemoteDeleted = useCallback(
    (noteId: string, draftToSave: PendingNoteDraft): 'error' | 'skipped' => {
      clearNoteAutosaveTimer(noteId);
      if (
        shouldAutoPurgeOrphanedDraft({
          existsInListing: Boolean(itemsRef.current[noteId]),
          elementsCount: draftToSave.elementsCount,
        })
      ) {
        purgeLocalNoteDraft(noteId);
        return 'skipped';
      }
      markNoteRemoteDeleted(noteId);
      setSaveStatusByNote((prev) => ({ ...prev, [noteId]: 'error' }));
      setSaveErrorByNote((prev) => ({
        ...prev,
        [noteId]:
          'This note was deleted or moved to Trash in Google Drive. Save a copy or discard local edits.',
      }));
      return 'error';
    },
    [clearNoteAutosaveTimer, markNoteRemoteDeleted, purgeLocalNoteDraft]
  );

  const performSaveNote = useCallback(
    async (
      noteId: string,
      draftToSave: PendingNoteDraft,
      options?: { skipConflictCheck?: boolean }
    ): Promise<'saved' | 'conflict' | 'error' | 'skipped'> => {
      if (
        !shouldAutoRetryDraft({
          hasConflict: !options?.skipConflictCheck && conflictNoteIdsRef.current.has(noteId),
          isRemoteDeleted: remoteDeletedNoteIdsRef.current.has(noteId),
          isDeleting: deletingNoteIdsRef.current.has(noteId),
          isInFlight: inFlightSaveRef.current.has(noteId),
        })
      ) {
        return 'skipped';
      }

      const token = getAccessToken();
      if (!token) {
        setNeedsAuth(true);
        setAuthError(
          hasEnteredWorkspaceRef.current
            ? 'Your Google Drive session expired — keep writing locally and tap Reconnect Drive to sync.'
            : 'Please sign in with Google to save your note to Google Drive.'
        );
        setSaveStatusByNote((prev) => ({ ...prev, [noteId]: 'error' }));
        setSaveErrorByNote((prev) => ({
          ...prev,
          [noteId]: 'Session expired — backed up locally. Tap Reconnect Drive to sync.',
        }));
        return 'error';
      }

      inFlightSaveRef.current.add(noteId);
      setSaveStatusByNote((prev) => ({ ...prev, [noteId]: 'saving' }));
      setSaveErrorByNote((prev) => ({ ...prev, [noteId]: null }));

      const runPromise = (async (): Promise<'saved' | 'conflict' | 'error' | 'skipped'> => {
        try {
          const baselineModifiedTime = loadedModifiedTimeRef.current[noteId];
          const draftBaseModifiedTime = draftToSave.baseModifiedTime;
          if (!options?.skipConflictCheck && (baselineModifiedTime || draftBaseModifiedTime)) {
            const remoteMeta = await getDriveFileModifiedTime(token, noteId);
            const decision = computeConflictDecision({
              baselineModifiedTime,
              draftBaseModifiedTime,
              remoteModifiedTime: remoteMeta.modifiedTime,
              remoteExists: remoteMeta.exists,
            });
            if (decision === 'remoteDeleted') {
              return handleConfirmedRemoteDeleted(noteId, draftToSave);
            }

            if (decision === 'conflict' && remoteMeta.modifiedTime) {
              const remoteJson = await getDriveNoteContent(token, noteId);
              clearNoteAutosaveTimer(noteId);
              conflictNoteIdsRef.current.add(noteId);
              setSaveStatusByNote((prev) => ({ ...prev, [noteId]: 'error' }));
              setSaveErrorByNote((prev) => ({
                ...prev,
                [noteId]: 'Sync conflict — newer version found in Google Drive.',
              }));

              const noteItem = itemsRef.current[noteId];
              const latestLocal = latestDraftsRef.current[noteId] ?? draftToSave;
              setConflictAction(null);
              setModal({
                type: 'conflict',
                noteId,
                noteName: noteItem?.displayName ?? 'Note',
                parentId: noteItem?.parentId || rootFolderIdRef.current,
                localDraft: latestLocal,
                remoteJson,
                remoteModifiedTime: remoteMeta.modifiedTime,
              });
              return 'conflict';
            }
          }

          const { modifiedTime } = await updateDriveNoteContent(
            token,
            noteId,
            draftToSave.serializedJson,
            draftToSave.elementsCount
          );

          conflictNoteIdsRef.current.delete(noteId);
          loadedModifiedTimeRef.current[noteId] = modifiedTime;
          setNoteContents((prev) => ({
            ...prev,
            [noteId]: draftToSave.serializedJson,
          }));
          setItems((prev) => {
            const current = prev[noteId];
            if (!current) return prev;
            return {
              ...prev,
              [noteId]: {
                ...current,
                modifiedTime,
                elementsCount: draftToSave.elementsCount,
              },
            };
          });

          const newestDraft = latestDraftsRef.current[noteId];
          if (shouldClearDraftAfterSave(newestDraft, draftToSave)) {
            delete latestDraftsRef.current[noteId];
            void deletePendingDraftBackup(noteId, draftToSave.revision);
            setDrafts((prev) => {
              if (!prev[noteId]) return prev;
              const next = { ...prev };
              delete next[noteId];
              return next;
            });
            setSaveStatusByNote((prev) => ({ ...prev, [noteId]: 'saved' }));
          } else if (newestDraft) {
            // Update the newer local draft's baseline to the commit we just wrote so it won't false-conflict
            const refreshedDraft: PendingNoteDraft = {
              ...newestDraft,
              baseModifiedTime: modifiedTime,
            };
            latestDraftsRef.current[noteId] = refreshedDraft;
            void savePendingDraftBackup(refreshedDraft);
            setDrafts((prev) => ({ ...prev, [noteId]: refreshedDraft }));

            if (autosaveEnabledRef.current) {
              // User continued drawing while upload was in flight; schedule immediate follow-up save
              clearNoteAutosaveTimer(noteId);
              const timer = setTimeout(() => {
                autosaveTimersRef.current.delete(noteId);
                const latest = latestDraftsRef.current[noteId];
                if (latest) {
                  void performSaveNote(noteId, latest);
                }
              }, 400);
              autosaveTimersRef.current.set(noteId, timer);
            }
            setSaveStatusByNote((prev) => ({ ...prev, [noteId]: 'pending' }));
          }

          return 'saved';
        } catch (err) {
          if (isNotFoundError(err)) {
            return handleConfirmedRemoteDeleted(noteId, draftToSave);
          }
          const message =
            err instanceof Error ? err.message : 'Failed to save note to Google Drive.';
          setSaveStatusByNote((prev) => ({ ...prev, [noteId]: 'error' }));
          setSaveErrorByNote((prev) => ({ ...prev, [noteId]: message }));
          handleDriveFailure(err);
          return 'error';
        } finally {
          inFlightSaveRef.current.delete(noteId);
          inFlightSavePromisesRef.current.delete(noteId);
        }
      })();

      inFlightSavePromisesRef.current.set(noteId, runPromise);
      return runPromise;
    },
    [clearNoteAutosaveTimer, handleConfirmedRemoteDeleted, handleDriveFailure]
  );

  const handleLogin = async (options?: { selectAccount?: boolean }) => {
    const wasInWorkspace = hasEnteredWorkspaceRef.current;
    const previousEmail = userEmailRef.current;
    setIsSigningIn(true);
    setAuthError(null);
    try {
      const result = await googleSignIn(options);
      const switchedAccount =
        Boolean(previousEmail) &&
        Boolean(result.user.email) &&
        previousEmail !== result.user.email;
      userEmailRef.current = result.user.email ?? null;
      setUser(result.user);
      setNeedsAuth(false);
      setHasEnteredWorkspace(true);
      hasEnteredWorkspaceRef.current = true;

      if (switchedAccount) {
        for (const timer of autosaveTimersRef.current.values()) {
          clearTimeout(timer);
        }
        autosaveTimersRef.current.clear();
        conflictNoteIdsRef.current.clear();
        remoteDeletedNoteIdsRef.current.clear();
        deletingNoteIdsRef.current.clear();
        setRemoteDeletedNoteIds([]);
        latestDraftsRef.current = {};
        loadedModifiedTimeRef.current = {};
        rootFolderIdRef.current = '';
        setRootFolderId('');
        setItems({});
        setNoteContents({});
        setDrafts({});
        setSaveStatusByNote({});
        setSaveErrorByNote({});
        setActiveNoteId(null);
        setSelectedContainerId('');
        setWorkspaceError(null);
        await loadWorkspace(result.accessToken, false);
        setHasRestoredLocation(true);
        return;
      }

      if (wasInWorkspace) {
        for (const [noteId, pending] of Object.entries(latestDraftsRef.current)) {
          if (
            !shouldAutoRetryDraft({
              hasConflict: conflictNoteIdsRef.current.has(noteId),
              isRemoteDeleted: remoteDeletedNoteIdsRef.current.has(noteId),
              isDeleting: deletingNoteIdsRef.current.has(noteId),
              isInFlight: inFlightSaveRef.current.has(noteId),
            })
          ) {
            continue;
          }
          clearNoteAutosaveTimer(noteId);
          await performSaveNote(noteId, pending);
        }
        await loadWorkspace(result.accessToken, false);
      } else {
        await loadWorkspace(result.accessToken, true);
        if (autosaveEnabledRef.current) {
          for (const [noteId, pending] of Object.entries(latestDraftsRef.current)) {
            if (
              !shouldAutoRetryDraft({
                hasConflict: conflictNoteIdsRef.current.has(noteId),
                isRemoteDeleted: remoteDeletedNoteIdsRef.current.has(noteId),
                isDeleting: deletingNoteIdsRef.current.has(noteId),
                isInFlight: inFlightSaveRef.current.has(noteId),
              })
            ) {
              continue;
            }
            clearNoteAutosaveTimer(noteId);
            await performSaveNote(noteId, pending);
          }
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Google sign-in failed.';
      setAuthError(msg);
    } finally {
      setIsSigningIn(false);
    }
  };

  const flushPendingNote = useCallback(
    (noteId: string | null) => {
      if (!noteId || !autosaveEnabledRef.current) return;
      clearNoteAutosaveTimer(noteId);
      const pending = latestDraftsRef.current[noteId];
      if (pending) {
        void performSaveNote(noteId, pending);
      }
    },
    [clearNoteAutosaveTimer, performSaveNote]
  );

  const handleDraftChange = useCallback(
    (incomingDraft: PendingNoteDraft) => {
      if (!shouldAcceptDraftChange({ isDeleting: deletingNoteIdsRef.current.has(incomingDraft.noteId) })) {
        return;
      }
      const nextDraft = stampDraftRevision(incomingDraft, {
        nextRevision: ++draftRevisionRef.current,
        existingDraft: latestDraftsRef.current[incomingDraft.noteId],
        baselineModifiedTime: loadedModifiedTimeRef.current[incomingDraft.noteId],
      });
      latestDraftsRef.current[nextDraft.noteId] = nextDraft;
      void savePendingDraftBackup(nextDraft);
      setDrafts((prev) => ({ ...prev, [nextDraft.noteId]: nextDraft }));
      setSaveErrorByNote((prev) => ({ ...prev, [nextDraft.noteId]: null }));

      clearNoteAutosaveTimer(nextDraft.noteId);

      if (conflictNoteIdsRef.current.has(nextDraft.noteId)) {
        setSaveStatusByNote((prev) => ({ ...prev, [nextDraft.noteId]: 'error' }));
        setSaveErrorByNote((prev) => ({
          ...prev,
          [nextDraft.noteId]: 'Sync conflict — click Retry save to resolve.',
        }));
        return;
      }

      if (remoteDeletedNoteIdsRef.current.has(nextDraft.noteId)) {
        setSaveStatusByNote((prev) => ({ ...prev, [nextDraft.noteId]: 'error' }));
        setSaveErrorByNote((prev) => ({
          ...prev,
          [nextDraft.noteId]:
            'This note was deleted or moved to Trash in Google Drive. Save a copy or discard local edits.',
        }));
        return;
      }

      if (!autosaveEnabledRef.current) {
        setSaveStatusByNote((prev) => ({ ...prev, [nextDraft.noteId]: 'pending' }));
        return;
      }

      // If this draft was flushed while switching away from the note, save right away
      if (activeNoteIdRef.current !== nextDraft.noteId) {
        setSaveStatusByNote((prev) => ({ ...prev, [nextDraft.noteId]: 'pending' }));
        void performSaveNote(nextDraft.noteId, nextDraft);
        return;
      }

      setSaveStatusByNote((prev) => ({ ...prev, [nextDraft.noteId]: 'pending' }));
      const timer = setTimeout(() => {
        autosaveTimersRef.current.delete(nextDraft.noteId);
        const latest = latestDraftsRef.current[nextDraft.noteId];
        if (latest) {
          void performSaveNote(nextDraft.noteId, latest);
        }
      }, 1200);
      autosaveTimersRef.current.set(nextDraft.noteId, timer);
    },
    [clearNoteAutosaveTimer, performSaveNote]
  );

  const handleSaveNoteNow = useCallback(
    (noteId: string, serializedJson: string, elementsCount: number, sceneVersion?: number) => {
      clearNoteAutosaveTimer(noteId);
      conflictNoteIdsRef.current.delete(noteId);
      const currentDraft = latestDraftsRef.current[noteId];
      const draftToSave = stampDraftRevision(
        {
          noteId,
          serializedJson,
          elementsCount,
          sceneVersion: sceneVersion ?? currentDraft?.sceneVersion ?? Date.now(),
        },
        {
          nextRevision: ++draftRevisionRef.current,
          existingDraft: currentDraft,
          baselineModifiedTime: loadedModifiedTimeRef.current[noteId],
        }
      );
      latestDraftsRef.current[noteId] = draftToSave;
      void savePendingDraftBackup(draftToSave);
      setDrafts((prev) => ({ ...prev, [noteId]: draftToSave }));
      void performSaveNote(noteId, draftToSave);
    },
    [clearNoteAutosaveTimer, performSaveNote]
  );

  const handleLogout = async () => {
    for (const timer of autosaveTimersRef.current.values()) {
      clearTimeout(timer);
    }
    autosaveTimersRef.current.clear();
    for (const timer of bgOpTimersRef.current.values()) {
      clearTimeout(timer);
    }
    bgOpTimersRef.current.clear();
    setBackgroundOps([]);
    conflictNoteIdsRef.current.clear();
    remoteDeletedNoteIdsRef.current.clear();
    deletingNoteIdsRef.current.clear();
    setRemoteDeletedNoteIds([]);
    latestDraftsRef.current = {};
    await clearAllPendingDraftBackups();
    try {
      window.localStorage.removeItem(LAST_LOCATION_KEY);
      window.sessionStorage.removeItem(LEGACY_SESSION_LOCATION_KEY);
    } catch {
      // Ignore storage errors
    }
    await logout();
    userEmailRef.current = null;
    setUser(null);
    setHasEnteredWorkspace(false);
    hasEnteredWorkspaceRef.current = false;
    setHasRestoredLocation(false);
    setNeedsAuth(true);
    setItems({});
    setRootFolderId('');
    rootFolderIdRef.current = '';
    loadedModifiedTimeRef.current = {};
    setActiveNoteId(null);
    setSelectedContainerId('');
    setNoteContents({});
    setDrafts({});
    setSaveStatusByNote({});
    setSaveErrorByNote({});
    setModal({ type: 'none' });
  };

  const requireToken = useCallback((): string | null => {
    const token = getAccessToken();
    if (!token) {
      setNeedsAuth(true);
      setAuthError(
        hasEnteredWorkspaceRef.current
          ? 'Your Google Drive session expired. Tap "Reconnect Drive" to sync with Google Drive.'
          : 'Please sign in with Google to access Google Drive.'
      );
      return null;
    }
    return token;
  }, []);

  const handleSelectNote = async (noteId: string) => {
    if (!isWideLandscape) {
      setSidebarOpen(false);
    }
    if (activeNoteId && activeNoteId !== noteId) {
      flushPendingNote(activeNoteId);
    }
    const noteItem = items[noteId];
    if (noteItem) {
      setSelectedContainerId(noteItem.parentId);
    }

    const cachedContent = noteContentsRef.current[noteId];
    const hasDraft = Boolean(latestDraftsRef.current[noteId]);
    const isOnline = typeof navigator === 'undefined' || navigator.onLine !== false;
    const token = getAccessToken();

    if (!isOnline || !token) {
      if (cachedContent !== undefined || hasDraft) {
        setActiveNoteId(noteId);
        if (!token && isOnline) {
          requireToken();
        }
        return;
      }
      requireToken();
      return;
    }

    // Open immediately from local draft or cache if present, while pulling latest metadata/content from Drive
    if (cachedContent !== undefined || hasDraft) {
      setActiveNoteId(noteId);
    } else {
      setActiveNoteId(noteId);
      setIsLoadingNote(true);
    }
    setWorkspaceError(null);

    try {
      const remoteMeta = await getDriveFileModifiedTime(token, noteId);
      if (!remoteMeta.exists) {
        if (!hasDraft && cachedContent === undefined) {
          if (activeNoteIdRef.current === noteId) {
            setActiveNoteId(null);
          }
          setItems((prev) => {
            if (!prev[noteId]) return prev;
            const next = { ...prev };
            delete next[noteId];
            return next;
          });
          delete loadedModifiedTimeRef.current[noteId];
          setWorkspaceError('This note no longer exists in Google Drive and was removed from the list.');
        } else {
          markNoteRemoteDeleted(noteId);
          setSaveStatusByNote((prev) => ({ ...prev, [noteId]: 'error' }));
          setSaveErrorByNote((prev) => ({
            ...prev,
            [noteId]:
              'This note was deleted or moved to Trash in Google Drive. Save a copy or discard local edits.',
          }));
        }
        return;
      }

      const baselineModified = loadedModifiedTimeRef.current[noteId];
      const latestDraft = latestDraftsRef.current[noteId];

      if (latestDraft) {
        if (
          remoteMeta.modifiedTime &&
          baselineModified &&
          remoteMeta.modifiedTime !== baselineModified
        ) {
          const remoteJson = await getDriveNoteContent(token, noteId);
          clearNoteAutosaveTimer(noteId);
          conflictNoteIdsRef.current.add(noteId);
          setSaveStatusByNote((prev) => ({ ...prev, [noteId]: 'error' }));
          setSaveErrorByNote((prev) => ({
            ...prev,
            [noteId]: 'Sync conflict — newer version found in Google Drive.',
          }));
          setConflictAction(null);
          setModal({
            type: 'conflict',
            noteId,
            noteName: noteItem?.displayName ?? 'Note',
            parentId: noteItem?.parentId || rootFolderIdRef.current,
            localDraft: latestDraft,
            remoteJson,
            remoteModifiedTime: remoteMeta.modifiedTime,
          });
        }
        return;
      }

      const needsRemoteContent =
        cachedContent === undefined ||
        !baselineModified ||
        (remoteMeta.modifiedTime !== null && remoteMeta.modifiedTime !== baselineModified);

      if (needsRemoteContent) {
        const content = await getDriveNoteContent(token, noteId);
        const targetModified = remoteMeta.modifiedTime ?? noteItem?.modifiedTime;
        const draftStartedDuringFetch = latestDraftsRef.current[noteId];

        if (!draftStartedDuringFetch && !inFlightSaveRef.current.has(noteId)) {
          if (targetModified) {
            loadedModifiedTimeRef.current[noteId] = targetModified;
            setItems((prev) => {
              const current = prev[noteId];
              if (!current || current.modifiedTime === targetModified) return prev;
              return {
                ...prev,
                [noteId]: {
                  ...current,
                  modifiedTime: targetModified,
                },
              };
            });
          }
          setNoteContents((prev) =>
            prev[noteId] === content ? prev : { ...prev, [noteId]: content }
          );
        } else if (
          draftStartedDuringFetch &&
          remoteMeta.modifiedTime &&
          baselineModified &&
          remoteMeta.modifiedTime !== baselineModified
        ) {
          conflictNoteIdsRef.current.add(noteId);
          setConflictAction(null);
          setModal({
            type: 'conflict',
            noteId,
            noteName: noteItem?.displayName ?? 'Note',
            parentId: noteItem?.parentId || rootFolderIdRef.current,
            localDraft: draftStartedDuringFetch,
            remoteJson: content,
            remoteModifiedTime: remoteMeta.modifiedTime,
          });
        }
      }
    } catch (err) {
      if (
        activeNoteIdRef.current === noteId &&
        cachedContent === undefined &&
        !latestDraftsRef.current[noteId]
      ) {
        setActiveNoteId(null);
      }
      if (err instanceof DriveAuthError || (cachedContent === undefined && !latestDraftsRef.current[noteId])) {
        handleDriveFailure(err);
      }
    } finally {
      if (activeNoteIdRef.current === noteId || cachedContent === undefined) {
        setIsLoadingNote(false);
      }
    }
  };

  const handleSelectContainer = (containerId: string) => {
    if (activeNoteId) {
      flushPendingNote(activeNoteId);
    }
    setActiveNoteId(null);
    setSelectedContainerId(containerId);
  };

  const collectSubtreeIds = (itemId: string): Set<string> => {
    const ids = new Set<string>([itemId]);
    const walk = (id: string) => {
      const node = items[id];
      if (!node) return;
      for (const childId of node.childrenIds) {
        if (!ids.has(childId)) {
          ids.add(childId);
          walk(childId);
        }
      }
    };
    walk(itemId);
    return ids;
  };

  const countAllDescendants = (itemId: string): number => {
    return Math.max(0, collectSubtreeIds(itemId).size - 1);
  };

  const insertItemOptimistically = useCallback(
    (created: WorkspaceItem, currentRootId: string) => {
      setItems((prev) => {
        const next: Record<string, WorkspaceItem> = {
          ...prev,
          [created.id]: created,
        };
        if (created.parentId && created.parentId !== currentRootId && prev[created.parentId]) {
          const parent = prev[created.parentId];
          if (!parent.childrenIds.includes(created.id)) {
            next[created.parentId] = {
              ...parent,
              childrenIds: [...parent.childrenIds, created.id],
            };
          }
        }
        return next;
      });
    },
    []
  );

  const reconcileAfterBackgroundMutation = useCallback(
    async (token: string, expectedRootId: string) => {
      if (
        inFlightMutationCountRef.current > 0 ||
        syncInFlightRef.current ||
        !expectedRootId ||
        rootFolderIdRef.current !== expectedRootId
      ) {
        return;
      }
      try {
        const refreshed = await listWorkspaceItems(token, expectedRootId);
        if (
          inFlightMutationCountRef.current === 0 &&
          rootFolderIdRef.current === expectedRootId
        ) {
          setItems(refreshed);
        }
      } catch (err) {
        if (err instanceof DriveAuthError) {
          invalidateAccessToken();
          setNeedsAuth(true);
          setAuthError(err.message);
        }
      }
    },
    []
  );

  const reportBackgroundError = useCallback(
    (opId: string, failureLabel: string, err: unknown) => {
      if (err instanceof DriveAuthError) {
        invalidateAccessToken();
        setNeedsAuth(true);
        setAuthError(err.message);
        failBackgroundOp(opId, failureLabel, 'Session expired — tap Reconnect Drive.');
        return;
      }
      const msg = formatDriveErrorMessage(err);
      failBackgroundOp(opId, failureLabel, msg);
    },
    [failBackgroundOp]
  );

  const handleCreateItem = async (payload: {
    kind: ItemKind;
    name: string;
    parentId: string;
    color?: string;
    templateId?: NoteTemplateId;
  }) => {
    const token = requireToken();
    if (!token) return;

    const currentRootId = rootFolderIdRef.current;
    const initialActiveId = activeNoteIdRef.current;
    const initialContainerId = selectedContainerIdRef.current;
    const displayName =
      payload.name.trim() || (payload.kind === 'note' ? 'Untitled Note' : 'Untitled Notebook');

    setWorkspaceError(null);
    setModal({ type: 'none' });

    const opId = startBackgroundOp(
      `Creating ${payload.kind === 'note' ? 'note' : 'notebook'} "${displayName}"...`
    );
    inFlightMutationCountRef.current += 1;

    void (async () => {
      try {
        if (payload.kind === 'note') {
          const { json, elementsCount } = createNoteJsonFromTemplate(
            payload.templateId ?? 'blank',
            payload.name
          );
          const created = await createDriveNote(
            token,
            payload.name,
            payload.parentId,
            json,
            elementsCount
          );
          if (rootFolderIdRef.current !== currentRootId) return;
          loadedModifiedTimeRef.current[created.id] = created.modifiedTime;
          setNoteContents((prev) => ({ ...prev, [created.id]: json }));
          insertItemOptimistically(created, currentRootId);

          if (activeNoteIdRef.current === initialActiveId) {
            setActiveNoteId(created.id);
            setSelectedContainerId(created.parentId || currentRootId);
            if (!isWideLandscape) {
              setSidebarOpen(false);
            }
            finishBackgroundOp(opId, `Created "${created.displayName}"`);
          } else {
            finishBackgroundOp(opId, `Created "${created.displayName}"`, {
              actionLabel: 'Open',
              onAction: () => void handleSelectNote(created.id),
            });
          }
        } else {
          const created = await createDriveNotebook(
            token,
            payload.name,
            payload.parentId,
            payload.color
          );
          if (rootFolderIdRef.current !== currentRootId) return;
          insertItemOptimistically(created, currentRootId);
          if (
            activeNoteIdRef.current === initialActiveId &&
            selectedContainerIdRef.current === initialContainerId
          ) {
            setSelectedContainerId(created.id);
            setActiveNoteId(null);
          }
          finishBackgroundOp(opId, `Created "${created.displayName}"`);
        }
      } catch (err) {
        reportBackgroundError(opId, `Failed to create "${displayName}"`, err);
      } finally {
        inFlightMutationCountRef.current = Math.max(0, inFlightMutationCountRef.current - 1);
        void reconcileAfterBackgroundMutation(token, currentRootId);
      }
    })();
  };

  const handleConfirmRename = async (
    item: WorkspaceItem,
    newName: string,
    newColor?: string
  ) => {
    const token = requireToken();
    if (!token) return;

    const currentRootId = rootFolderIdRef.current;
    const trimmedName = newName.trim() || item.displayName;
    const prevSnapshot = itemsRef.current[item.id];

    setWorkspaceError(null);
    setModal({ type: 'none' });

    // Optimistic update
    setItems((prev) => {
      const current = prev[item.id];
      if (!current) return prev;
      return {
        ...prev,
        [item.id]: {
          ...current,
          displayName: trimmedName,
          name: item.kind === 'note' ? `${trimmedName}.excalidraw` : trimmedName,
          color: item.kind === 'notebook' ? (newColor ?? current.color) : current.color,
        },
      };
    });

    const opId = startBackgroundOp(`Renaming "${item.displayName}"...`);
    inFlightMutationCountRef.current += 1;

    void (async () => {
      try {
        const updated = await renameDriveItem(token, item, newName, newColor);
        if (rootFolderIdRef.current !== currentRootId) return;
        setItems((prev) => {
          const current = prev[item.id];
          if (!current) return prev;
          return {
            ...prev,
            [item.id]: {
              ...current,
              name: updated.name,
              displayName: updated.displayName,
              modifiedTime: updated.modifiedTime,
              color: updated.color,
            },
          };
        });
        finishBackgroundOp(opId, `Renamed to "${updated.displayName}"`);
      } catch (err) {
        if (rootFolderIdRef.current === currentRootId && prevSnapshot) {
          setItems((prev) => ({
            ...prev,
            [item.id]: prevSnapshot,
          }));
        }
        reportBackgroundError(opId, `Failed to rename "${item.displayName}"`, err);
      } finally {
        inFlightMutationCountRef.current = Math.max(0, inFlightMutationCountRef.current - 1);
        void reconcileAfterBackgroundMutation(token, currentRootId);
      }
    })();
  };

  const handleConfirmMove = async (item: WorkspaceItem, newParentId: string) => {
    const token = requireToken();
    if (!token) return;

    const currentRootId = rootFolderIdRef.current;
    const oldParentId = item.parentId;
    const prevSnapshot = itemsRef.current;
    const destName =
      newParentId === currentRootId
        ? 'All Notebooks'
        : itemsRef.current[newParentId]?.displayName ?? 'destination';

    setWorkspaceError(null);
    setModal({ type: 'none' });

    // Optimistic update
    setItems((prev) => {
      const current = prev[item.id];
      if (!current) return prev;
      const next: Record<string, WorkspaceItem> = {
        ...prev,
        [item.id]: {
          ...current,
          parentId: newParentId,
        },
      };
      if (oldParentId && oldParentId !== currentRootId && prev[oldParentId]) {
        next[oldParentId] = {
          ...prev[oldParentId],
          childrenIds: prev[oldParentId].childrenIds.filter((id) => id !== item.id),
        };
      }
      if (newParentId && newParentId !== currentRootId && prev[newParentId]) {
        const destChildren = prev[newParentId].childrenIds;
        if (!destChildren.includes(item.id)) {
          next[newParentId] = {
            ...prev[newParentId],
            childrenIds: [...destChildren, item.id],
          };
        }
      }
      return next;
    });

    const opId = startBackgroundOp(`Moving "${item.displayName}"...`);
    inFlightMutationCountRef.current += 1;

    void (async () => {
      try {
        const { modifiedTime } = await moveDriveItem(token, item.id, oldParentId, newParentId);
        if (rootFolderIdRef.current !== currentRootId) return;
        setItems((prev) => {
          const current = prev[item.id];
          if (!current) return prev;
          return {
            ...prev,
            [item.id]: {
              ...current,
              parentId: newParentId,
              modifiedTime,
            },
          };
        });
        finishBackgroundOp(opId, `Moved "${item.displayName}" to ${destName}`);
      } catch (err) {
        if (rootFolderIdRef.current === currentRootId) {
          setItems(prevSnapshot);
        }
        reportBackgroundError(opId, `Failed to move "${item.displayName}"`, err);
      } finally {
        inFlightMutationCountRef.current = Math.max(0, inFlightMutationCountRef.current - 1);
        void reconcileAfterBackgroundMutation(token, currentRootId);
      }
    })();
  };

  const handleConfirmDelete = async () => {
    if (modal.type !== 'confirmDelete') return;
    const token = requireToken();
    if (!token) return;

    const target = modal.item;
    const currentRootId = rootFolderIdRef.current;
    const affectedIds = collectSubtreeIds(target.id);
    const prevItemsSnapshot = itemsRef.current;
    const prevActiveNoteId = activeNoteId;
    const prevSelectedContainerId = selectedContainerId;

    const deletedDraftsSnapshot: Record<string, PendingNoteDraft> = {};
    for (const id of affectedIds) {
      deletingNoteIdsRef.current.add(id);
      clearNoteAutosaveTimer(id);
      conflictNoteIdsRef.current.delete(id);
      clearNoteRemoteDeleted(id);
      if (latestDraftsRef.current[id]) {
        deletedDraftsSnapshot[id] = latestDraftsRef.current[id];
      }
      delete latestDraftsRef.current[id];
      delete loadedModifiedTimeRef.current[id];
    }

    setWorkspaceError(null);
    setModal({ type: 'none' });

    if (activeNoteId && affectedIds.has(activeNoteId)) {
      setActiveNoteId(null);
    }
    if (selectedContainerId && affectedIds.has(selectedContainerId)) {
      setSelectedContainerId(target.parentId || currentRootId);
    }
    setDrafts((prev) => {
      const next = { ...prev };
      for (const id of affectedIds) {
        delete next[id];
      }
      return next;
    });
    setNoteContents((prev) => {
      const next = { ...prev };
      for (const id of affectedIds) {
        delete next[id];
      }
      return next;
    });
    setSaveStatusByNote((prev) => {
      const next = { ...prev };
      for (const id of affectedIds) {
        delete next[id];
      }
      return next;
    });
    setSaveErrorByNote((prev) => {
      const next = { ...prev };
      for (const id of affectedIds) {
        delete next[id];
      }
      return next;
    });

    // Optimistic removal
    setItems((prev) => {
      const next: Record<string, WorkspaceItem> = {};
      for (const [id, entry] of Object.entries(prev)) {
        if (affectedIds.has(id)) continue;
        if (entry.childrenIds.some((childId) => affectedIds.has(childId))) {
          next[id] = {
            ...entry,
            childrenIds: entry.childrenIds.filter((childId) => !affectedIds.has(childId)),
          };
        } else {
          next[id] = entry;
        }
      }
      return next;
    });

    const opId = startBackgroundOp(`Deleting "${target.displayName}"...`);
    inFlightMutationCountRef.current += 1;

    void (async () => {
      try {
        await trashDriveItem(token, target.id);
        for (const id of affectedIds) {
          void deletePendingDraftBackup(id);
        }
        if (rootFolderIdRef.current !== currentRootId) return;
        finishBackgroundOp(opId, `Moved "${target.displayName}" to Trash`);
      } catch (err) {
        if (isNotFoundError(err)) {
          for (const id of affectedIds) {
            void deletePendingDraftBackup(id);
          }
          if (rootFolderIdRef.current === currentRootId) {
            finishBackgroundOp(opId, `Removed "${target.displayName}" (already deleted in Drive)`);
          }
          return;
        }
        for (const id of affectedIds) {
          deletingNoteIdsRef.current.delete(id);
        }
        if (rootFolderIdRef.current === currentRootId) {
          setItems(prevItemsSnapshot);
          if (Object.keys(deletedDraftsSnapshot).length > 0) {
            latestDraftsRef.current = {
              ...deletedDraftsSnapshot,
              ...latestDraftsRef.current,
            };
            setDrafts((prev) => ({ ...deletedDraftsSnapshot, ...prev }));
          }
          if (prevActiveNoteId && affectedIds.has(prevActiveNoteId) && !activeNoteIdRef.current) {
            setActiveNoteId(prevActiveNoteId);
          }
          if (prevSelectedContainerId && affectedIds.has(prevSelectedContainerId)) {
            setSelectedContainerId(prevSelectedContainerId);
          }
        }
        reportBackgroundError(opId, `Failed to delete "${target.displayName}"`, err);
      } finally {
        inFlightMutationCountRef.current = Math.max(0, inFlightMutationCountRef.current - 1);
        void reconcileAfterBackgroundMutation(token, currentRootId);
      }
    })();
  };

  const handleConfirmDuplicate = async () => {
    if (modal.type !== 'confirmDuplicate') return;
    const token = requireToken();
    if (!token) return;

    const sourceNote = modal.note;
    const currentRootId = rootFolderIdRef.current;
    const initialActiveId = activeNoteIdRef.current;
    const cachedJson =
      drafts[sourceNote.id]?.serializedJson ?? noteContents[sourceNote.id] ?? null;

    setWorkspaceError(null);
    setModal({ type: 'none' });

    const opId = startBackgroundOp(`Duplicating "${sourceNote.displayName}"...`);
    inFlightMutationCountRef.current += 1;

    void (async () => {
      try {
        const json = cachedJson ?? (await getDriveNoteContent(token, sourceNote.id));
        let elementsCount = sourceNote.elementsCount ?? 0;
        try {
          const parsed = JSON.parse(json);
          if (Array.isArray(parsed.elements)) {
            elementsCount = parsed.elements.filter((el: { isDeleted?: boolean }) => !el.isDeleted).length;
          }
        } catch {
          // Fallback to existing count
        }

        const created = await createDriveNote(
          token,
          `${sourceNote.displayName} (Copy)`,
          sourceNote.parentId,
          json,
          elementsCount
        );
        if (rootFolderIdRef.current !== currentRootId) return;
        loadedModifiedTimeRef.current[created.id] = created.modifiedTime;
        setNoteContents((prev) => ({ ...prev, [created.id]: json }));
        insertItemOptimistically(created, currentRootId);

        if (activeNoteIdRef.current === initialActiveId) {
          setActiveNoteId(created.id);
          if (!isWideLandscape) {
            setSidebarOpen(false);
          }
          finishBackgroundOp(opId, `Created "${created.displayName}"`);
        } else {
          finishBackgroundOp(opId, `Created "${created.displayName}"`, {
            actionLabel: 'Open',
            onAction: () => void handleSelectNote(created.id),
          });
        }
      } catch (err) {
        reportBackgroundError(opId, `Failed to duplicate "${sourceNote.displayName}"`, err);
      } finally {
        inFlightMutationCountRef.current = Math.max(0, inFlightMutationCountRef.current - 1);
        void reconcileAfterBackgroundMutation(token, currentRootId);
      }
    })();
  };

  const handleImportFiles = async (files: FileList, parentId: string) => {
    const firstFile = files[0];
    if (!firstFile) return;

    if (isPdfFile(firstFile) || isImageFile(firstFile)) {
      setIsImportingFiles(true);
      setImportProgressLabel('Preparing document...');
      setWorkspaceError(null);
      try {
        const imported = await createNoteJsonFromImportedMedia(files, {
          locked: true,
          onProgress: (done, total) => {
            setImportProgressLabel(
              total > 1 ? `Rendering page ${done}/${total}...` : 'Rendering...'
            );
          },
        });
        setModal({
          type: 'confirmImport',
          fileName: imported.suggestedName,
          contentJson: imported.json,
          elementsCount: imported.elementsCount,
          pageCount: imported.pageCount,
          parentId: parentId || rootFolderId,
        });
      } catch (err) {
        setWorkspaceError(
          err instanceof Error ? err.message : 'Could not import the selected PDF or image.'
        );
      } finally {
        setIsImportingFiles(false);
        setImportProgressLabel(null);
      }
      return;
    }

    if (!isExcalidrawFile(firstFile)) {
      setWorkspaceError('Please choose a PDF, image (PNG/JPG/WebP), or .excalidraw file.');
      return;
    }

    try {
      const text = await firstFile.text();
      const parsed = JSON.parse(text);
      const elementsCount = Array.isArray(parsed.elements)
        ? parsed.elements.filter((el: { isDeleted?: boolean }) => !el.isDeleted).length
        : 0;
      const cleanName = firstFile.name.replace(/\.excalidraw(\.json)?$/i, '') || 'Imported Note';
      setModal({
        type: 'confirmImport',
        fileName: cleanName,
        contentJson: text,
        elementsCount,
        parentId: parentId || rootFolderId,
      });
    } catch {
      setWorkspaceError('Could not parse the selected file as a valid Excalidraw JSON note.');
    }
  };

  const handleConfirmImport = async () => {
    if (modal.type !== 'confirmImport') return;
    const token = requireToken();
    if (!token) return;

    const { fileName, parentId, contentJson, elementsCount } = modal;
    const currentRootId = rootFolderIdRef.current;
    const initialActiveId = activeNoteIdRef.current;

    setWorkspaceError(null);
    setModal({ type: 'none' });

    const opId = startBackgroundOp(`Uploading "${fileName}"...`);
    inFlightMutationCountRef.current += 1;

    void (async () => {
      try {
        const created = await createDriveNote(
          token,
          fileName,
          parentId,
          contentJson,
          elementsCount
        );
        if (rootFolderIdRef.current !== currentRootId) return;
        loadedModifiedTimeRef.current[created.id] = created.modifiedTime;
        noteContentsRef.current = { ...noteContentsRef.current, [created.id]: contentJson };
        setNoteContents((prev) => ({ ...prev, [created.id]: contentJson }));
        insertItemOptimistically(created, currentRootId);

        if (activeNoteIdRef.current === initialActiveId) {
          setActiveNoteId(created.id);
          if (!isWideLandscape) {
            setSidebarOpen(false);
          }
          finishBackgroundOp(opId, `Uploaded "${created.displayName}"`);
        } else {
          finishBackgroundOp(opId, `Uploaded "${created.displayName}"`, {
            actionLabel: 'Open',
            onAction: () => void handleSelectNote(created.id),
          });
        }
      } catch (err) {
        reportBackgroundError(opId, `Failed to upload "${fileName}"`, err);
      } finally {
        inFlightMutationCountRef.current = Math.max(0, inFlightMutationCountRef.current - 1);
        void reconcileAfterBackgroundMutation(token, currentRootId);
      }
    })();
  };

  const dirtyNoteIds = useMemo(() => new Set(Object.keys(drafts)), [drafts]);

  const breadcrumbs = useMemo(() => {
    const trail: Array<{ id: string; label: string; isNote: boolean }> = [];
    let currentId: string | undefined = activeNoteId ?? selectedContainerId;
    let guard = 0;

    while (currentId && currentId !== rootFolderId && guard < 12) {
      const node: WorkspaceItem | undefined = items[currentId];
      if (!node) break;
      trail.unshift({
        id: node.id,
        label: node.displayName,
        isNote: node.kind === 'note',
      });
      currentId = node.parentId;
      guard++;
    }

    return trail;
  }, [activeNoteId, selectedContainerId, items, rootFolderId]);

  const handleManualSync = useCallback(async () => {
    checkForPWAUpdate(5_000);
    const token = requireToken();
    if (!token) return;

    const currentNoteId = activeNoteIdRef.current;
    if (currentNoteId) {
      const pending = latestDraftsRef.current[currentNoteId];
      if (
        pending &&
        !remoteDeletedNoteIdsRef.current.has(currentNoteId) &&
        !deletingNoteIdsRef.current.has(currentNoteId)
      ) {
        conflictNoteIdsRef.current.delete(currentNoteId);
        if (autosaveEnabledRef.current) {
          clearNoteAutosaveTimer(currentNoteId);
          const saveOutcome = await performSaveNote(currentNoteId, pending);
          if (saveOutcome === 'conflict') {
            return;
          }
        } else {
          const baselineModifiedTime = loadedModifiedTimeRef.current[currentNoteId];
          if (baselineModifiedTime) {
            try {
              const remoteMeta = await getDriveFileModifiedTime(token, currentNoteId);
              if (
                remoteMeta.exists &&
                remoteMeta.modifiedTime &&
                remoteMeta.modifiedTime !== baselineModifiedTime
              ) {
                const remoteJson = await getDriveNoteContent(token, currentNoteId);
                const noteItem = itemsRef.current[currentNoteId];
                conflictNoteIdsRef.current.add(currentNoteId);
                setConflictAction(null);
                setModal({
                  type: 'conflict',
                  noteId: currentNoteId,
                  noteName: noteItem?.displayName ?? 'Note',
                  parentId: noteItem?.parentId || rootFolderIdRef.current,
                  localDraft: pending,
                  remoteJson,
                  remoteModifiedTime: remoteMeta.modifiedTime,
                });
                return;
              }
            } catch (err) {
              handleDriveFailure(err);
              return;
            }
          }
        }
      }
    }

    await loadWorkspace(token, { forceActiveRefresh: true });
  }, [clearNoteAutosaveTimer, handleDriveFailure, loadWorkspace, performSaveNote, requireToken]);

  const handleResolveConflict = useCallback(
    async (choice: ConflictResolutionChoice) => {
      if (modal.type !== 'conflict') return;
      const { noteId, noteName, parentId, localDraft, remoteJson, remoteModifiedTime } = modal;

      if (choice === 'useRemote') {
        setConflictAction('useRemote');
        clearNoteAutosaveTimer(noteId);
        conflictNoteIdsRef.current.delete(noteId);
        delete latestDraftsRef.current[noteId];
        void deletePendingDraftBackup(noteId);
        loadedModifiedTimeRef.current[noteId] = remoteModifiedTime;
        const remoteCount = countActiveElementsInJson(remoteJson);
        setNoteContents((prev) => ({ ...prev, [noteId]: remoteJson }));
        setItems((prev) => {
          const current = prev[noteId];
          if (!current) return prev;
          return {
            ...prev,
            [noteId]: {
              ...current,
              modifiedTime: remoteModifiedTime,
              elementsCount: remoteCount,
            },
          };
        });
        setDrafts((prev) => {
          if (!prev[noteId]) return prev;
          const next = { ...prev };
          delete next[noteId];
          return next;
        });
        setSaveStatusByNote((prev) => ({ ...prev, [noteId]: 'saved' }));
        setSaveErrorByNote((prev) => ({ ...prev, [noteId]: null }));
        if (activeNoteIdRef.current === noteId) {
          setDiscardVersion((v) => v + 1);
        }
        setConflictAction(null);
        setModal({ type: 'none' });
        return;
      }

      const token = requireToken();
      if (!token) return;

      setConflictAction(choice);
      setWorkspaceError(null);

      try {
        if (choice === 'keepMine') {
          const saveOutcome = await performSaveNote(noteId, localDraft, {
            skipConflictCheck: true,
          });
          if (saveOutcome === 'saved') {
            setModal({ type: 'none' });
          }
          return;
        }

        if (choice === 'saveCopy') {
          clearNoteAutosaveTimer(noteId);
          const createdCopy = await createDriveNote(
            token,
            `${noteName} (Conflict Copy)`,
            parentId || rootFolderIdRef.current,
            localDraft.serializedJson,
            localDraft.elementsCount
          );
          loadedModifiedTimeRef.current[createdCopy.id] = createdCopy.modifiedTime;
          loadedModifiedTimeRef.current[noteId] = remoteModifiedTime;

          conflictNoteIdsRef.current.delete(noteId);
          delete latestDraftsRef.current[noteId];
          void deletePendingDraftBackup(noteId);

          const remoteCount = countActiveElementsInJson(remoteJson);
          setNoteContents((prev) => ({
            ...prev,
            [createdCopy.id]: localDraft.serializedJson,
            [noteId]: remoteJson,
          }));
          setDrafts((prev) => {
            if (!prev[noteId]) return prev;
            const next = { ...prev };
            delete next[noteId];
            return next;
          });
          setSaveStatusByNote((prev) => ({
            ...prev,
            [noteId]: 'saved',
            [createdCopy.id]: 'saved',
          }));
          setSaveErrorByNote((prev) => ({
            ...prev,
            [noteId]: null,
            [createdCopy.id]: null,
          }));

          const refreshed = await listWorkspaceItems(token, rootFolderIdRef.current);
          setItems(refreshed);
          setItems((prev) => {
            const orig = prev[noteId];
            if (!orig) return prev;
            return {
              ...prev,
              [noteId]: {
                ...orig,
                modifiedTime: remoteModifiedTime,
                elementsCount: remoteCount,
              },
            };
          });
          if (activeNoteIdRef.current === noteId) {
            setDiscardVersion((v) => v + 1);
          }
          setModal({ type: 'none' });
          return;
        }

        if (choice === 'merge') {
          clearNoteAutosaveTimer(noteId);
          const merged = mergeExcalidrawNotes(localDraft.serializedJson, remoteJson);
          const { modifiedTime } = await updateDriveNoteContent(
            token,
            noteId,
            merged.json,
            merged.elementsCount
          );

          conflictNoteIdsRef.current.delete(noteId);
          loadedModifiedTimeRef.current[noteId] = modifiedTime;
          delete latestDraftsRef.current[noteId];
          void deletePendingDraftBackup(noteId);

          setNoteContents((prev) => ({ ...prev, [noteId]: merged.json }));
          setItems((prev) => {
            const current = prev[noteId];
            if (!current) return prev;
            return {
              ...prev,
              [noteId]: {
                ...current,
                modifiedTime,
                elementsCount: merged.elementsCount,
              },
            };
          });
          setDrafts((prev) => {
            if (!prev[noteId]) return prev;
            const next = { ...prev };
            delete next[noteId];
            return next;
          });
          setSaveStatusByNote((prev) => ({ ...prev, [noteId]: 'saved' }));
          setSaveErrorByNote((prev) => ({ ...prev, [noteId]: null }));
          if (activeNoteIdRef.current === noteId) {
            setDiscardVersion((v) => v + 1);
          }
          setModal({ type: 'none' });
        }
      } catch (err) {
        handleDriveFailure(err);
      } finally {
        setConflictAction(null);
      }
    },
    [clearNoteAutosaveTimer, handleDriveFailure, modal, performSaveNote, requireToken]
  );

  const handleFlushDraftsBeforeRefresh = useCallback(async () => {
    const activeSaves = Array.from(inFlightSavePromisesRef.current.values());
    if (activeSaves.length > 0) {
      await Promise.allSettled(activeSaves);
    }

    const token = getAccessToken();
    if (token && (typeof navigator === 'undefined' || navigator.onLine !== false)) {
      const entries = Object.entries(latestDraftsRef.current);
      for (const [id, pending] of entries) {
        if (
          !shouldAutoRetryDraft({
            hasConflict: conflictNoteIdsRef.current.has(id),
            isRemoteDeleted: remoteDeletedNoteIdsRef.current.has(id),
            isDeleting: deletingNoteIdsRef.current.has(id),
            isInFlight: inFlightSaveRef.current.has(id),
          })
        ) {
          continue;
        }
        clearNoteAutosaveTimer(id);
        await performSaveNote(id, pending);
      }
    }

    await flushPendingDraftBackups();
  }, [clearNoteAutosaveTimer, performSaveNote]);

  const handleRecoverMissingDraft = useCallback(
    async (noteId: string) => {
      const token = requireToken();
      if (!token) return;
      const draftToRecover = latestDraftsRef.current[noteId];
      if (!draftToRecover) {
        purgeLocalNoteDraft(noteId);
        return;
      }
      const existingItem = itemsRef.current[noteId];
      const baseName = existingItem?.displayName || 'Recovered Note';
      const parentId =
        existingItem?.parentId && itemsRef.current[existingItem.parentId]
          ? existingItem.parentId
          : rootFolderIdRef.current;
      const opId = startBackgroundOp(`Saving "${baseName} (Recovered)"...`);
      try {
        const created = await createDriveNote(
          token,
          `${baseName} (Recovered)`,
          parentId,
          draftToRecover.serializedJson,
          draftToRecover.elementsCount
        );
        loadedModifiedTimeRef.current[created.id] = created.modifiedTime;
        noteContentsRef.current = {
          ...noteContentsRef.current,
          [created.id]: draftToRecover.serializedJson,
        };
        setNoteContents((prev) => ({ ...prev, [created.id]: draftToRecover.serializedJson }));
        insertItemOptimistically(created, rootFolderIdRef.current);
        purgeLocalNoteDraft(noteId);
        setActiveNoteId(created.id);
        finishBackgroundOp(opId, `Saved "${created.displayName}"`);
      } catch (err) {
        reportBackgroundError(opId, `Failed to recover "${baseName}"`, err);
      }
    },
    [
      finishBackgroundOp,
      insertItemOptimistically,
      purgeLocalNoteDraft,
      reportBackgroundError,
      requireToken,
      startBackgroundOp,
    ]
  );

  useEffect(() => {
    if (!hasEnteredWorkspace || needsAuth || !rootFolderId) return;

    const retryPendingDrafts = () => {
      if (!autosaveEnabledRef.current) return;
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
      const token = getAccessToken();
      if (!token) return;
      for (const [noteId, pending] of Object.entries(latestDraftsRef.current)) {
        if (
          !shouldAutoRetryDraft({
            hasConflict: conflictNoteIdsRef.current.has(noteId),
            isRemoteDeleted: remoteDeletedNoteIdsRef.current.has(noteId),
            isDeleting: deletingNoteIdsRef.current.has(noteId),
            isInFlight: inFlightSaveRef.current.has(noteId),
          })
        ) {
          continue;
        }
        clearNoteAutosaveTimer(noteId);
        void performSaveNote(noteId, pending);
      }
    };

    const triggerBackgroundRefresh = (minGapMs: number) => {
      if (document.visibilityState === 'hidden') return;
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
      retryPendingDrafts();
      if (Date.now() - lastBackgroundSyncAtRef.current < minGapMs) return;
      const token = getAccessToken();
      if (!token) return;
      void loadWorkspace(token, { background: true });
    };

    const intervalId = window.setInterval(() => {
      triggerBackgroundRefresh(20_000);
    }, 25_000);

    const handleVisibilityOrFocus = () => {
      if (document.visibilityState === 'visible') {
        triggerBackgroundRefresh(8_000);
      } else if (document.visibilityState === 'hidden') {
        retryPendingDrafts();
        void flushPendingDraftBackups();
      }
    };

    const handlePageHide = () => {
      retryPendingDrafts();
      void flushPendingDraftBackups();
    };

    const handleOnline = () => {
      retryPendingDrafts();
      triggerBackgroundRefresh(3_000);
    };

    document.addEventListener('visibilitychange', handleVisibilityOrFocus);
    window.addEventListener('focus', handleVisibilityOrFocus);
    window.addEventListener('pagehide', handlePageHide);
    window.addEventListener('online', handleOnline);

    return () => {
      window.clearInterval(intervalId);
      document.removeEventListener('visibilitychange', handleVisibilityOrFocus);
      window.removeEventListener('focus', handleVisibilityOrFocus);
      window.removeEventListener('pagehide', handlePageHide);
      window.removeEventListener('online', handleOnline);
    };
  }, [hasEnteredWorkspace, needsAuth, rootFolderId, loadWorkspace, clearNoteAutosaveTimer, performSaveNote]);

  useEffect(() => {
    if (!LIVE_SHARING_ENABLED) return;
    const handleHashChange = () => {
      const invite = parseCollabInviteFromHash();
      if (invite) {
        setGuestInvite(invite);
        setGuestNoteName('Shared Note');
      }
    };
    window.addEventListener('hashchange', handleHashChange);
    return () => window.removeEventListener('hashchange', handleHashChange);
  }, []);

  const handleLeaveGuestCollab = useCallback(() => {
    clearCollabHashFromUrl();
    setGuestInvite(null);
    setGuestNoteName('Shared Note');
  }, []);

  if (guestInvite) {
    const guestNote: WorkspaceItem = {
      id: `collab-${guestInvite.roomId}`,
      name: `${guestNoteName}.excalidraw`,
      displayName: guestNoteName,
      kind: 'note',
      parentId: '',
      mimeType: 'application/json',
      modifiedTime: new Date().toISOString(),
      createdTime: new Date().toISOString(),
      childrenIds: [],
    };

    return (
      <div className="fixed inset-0 flex flex-col overflow-hidden bg-slate-50 text-slate-900 dark:bg-slate-950 dark:text-slate-100">
        <header className="relative z-30 flex h-14 shrink-0 flex-nowrap items-center justify-between gap-2 border-b border-slate-200 bg-white px-3 sm:gap-3 sm:px-4 dark:border-slate-800 dark:bg-slate-900">
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <span className="font-display text-sm font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0 sm:text-base dark:text-slate-100">
              SketchFolio
            </span>
            <ChevronRight className="h-3.5 w-3.5 shrink-0 text-slate-400" />
            <span className="truncate text-xs font-medium text-slate-700 sm:text-sm dark:text-slate-200">
              {guestNoteName}
            </span>
            <span className="hidden shrink-0 rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-semibold text-emerald-700 sm:inline dark:bg-emerald-950/60 dark:text-emerald-300">
              Live Guest
            </span>
          </div>

          <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
            <button
              type="button"
              onClick={() => setTheme((prev) => (prev === 'light' ? 'dark' : 'light'))}
              aria-label={theme === 'light' ? 'Switch to dark theme' : 'Switch to light theme'}
              className="shrink-0 rounded-lg border border-slate-200 p-1.5 text-slate-600 transition-colors hover:bg-slate-50 hover:text-slate-900 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-slate-100"
            >
              {theme === 'light' ? <Moon className="h-4 w-4" /> : <Sun className="h-4 w-4" />}
            </button>
            <button
              type="button"
              onClick={handleLeaveGuestCollab}
              className="flex shrink-0 items-center gap-1.5 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 whitespace-nowrap dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
            >
              <LogOut className="h-3.5 w-3.5" />
              <span>Leave</span>
            </button>
          </div>
        </header>

        <main className="relative z-0 min-h-0 flex-1 overflow-hidden">
          <ExcalidrawWorkspace
            note={guestNote}
            rawJson='{"type":"excalidraw","version":2,"elements":[],"appState":{"viewBackgroundColor":"#ffffff"},"files":{}}'
            draft={undefined}
            discardVersion={0}
            theme={theme}
            autosaveEnabled={false}
            saveStatus="idle"
            saveErrorMessage={null}
            userEmail={user?.email ?? null}
            guestInvite={guestInvite}
            isGuestCollab
            onGuestNoteNameChange={setGuestNoteName}
            onLeaveGuestCollab={handleLeaveGuestCollab}
            onToggleAutosave={() => {}}
            onDraftChange={() => {}}
            onSaveNow={() => {}}
            onRequestDiscard={() => {}}
          />
        </main>

        <OfflineIndicator />
      </div>
    );
  }

  if (!hasEnteredWorkspace && needsAuth) {
    return (
      <AuthGate
        existingEmail={user?.email ?? null}
        isSigningIn={isSigningIn}
        errorMessage={authError}
        onSignIn={() => void handleLogin()}
        onSelectAccount={() => void handleLogin({ selectAccount: true })}
        onSignOut={() => void handleLogout()}
      />
    );
  }

  const activeNote = activeNoteId ? items[activeNoteId] ?? null : null;
  const activeContainer =
    !activeNote && selectedContainerId && selectedContainerId !== rootFolderId
      ? items[selectedContainerId] ?? null
      : null;
  const activeSaveStatus: NoteSaveStatus = activeNote
    ? (saveStatusByNote[activeNote.id] ?? 'idle')
    : 'idle';
  const activeIsDirty = Boolean(activeNote && drafts[activeNote.id]);
  const activeSaveError = activeNote ? (saveErrorByNote[activeNote.id] ?? null) : null;

  return (
    <div className="fixed inset-0 flex flex-col overflow-hidden bg-slate-50 text-slate-900 dark:bg-slate-950 dark:text-slate-100">
      <header className="relative z-30 flex h-14 shrink-0 flex-nowrap items-center justify-between gap-2 border-b border-slate-200 bg-white px-3 sm:gap-3 sm:px-4 dark:border-slate-800 dark:bg-slate-900">
        <div className="flex min-w-0 flex-1 items-center gap-2 sm:gap-2.5">
          <button
            type="button"
            onClick={() => setSidebarOpen((prev) => !prev)}
            aria-label={sidebarOpen ? 'Hide sidebar' : 'Show sidebar'}
            className="shrink-0 rounded-lg p-1.5 text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-100"
          >
            {sidebarOpen ? (
              <PanelLeftClose className="h-4 w-4" />
            ) : (
              <PanelLeft className="h-4 w-4" />
            )}
          </button>

          <button
            type="button"
            onClick={() => handleSelectContainer(rootFolderId)}
            className="font-display text-sm font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0 sm:text-base dark:text-slate-100"
          >
            SketchFolio
          </button>

          {(activeNote || activeContainer) && (
            <div className="flex min-w-0 items-center gap-1 text-xs md:hidden">
              <ChevronRight className="h-3.5 w-3.5 shrink-0 text-slate-400" />
              <span className="truncate font-medium text-slate-800 dark:text-slate-100">
                {activeNote ? activeNote.displayName : activeContainer?.displayName}
              </span>
            </div>
          )}

          {breadcrumbs.length > 0 && (
            <nav aria-label="Breadcrumb" className="hidden min-w-0 items-center gap-1 text-xs md:flex">
              {breadcrumbs.map((crumb) => (
                <div key={crumb.id} className="flex min-w-0 items-center gap-1">
                  <ChevronRight className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                  <button
                    type="button"
                    onClick={() => {
                      if (!crumb.isNote) handleSelectContainer(crumb.id);
                    }}
                    className={`max-w-[160px] truncate rounded px-1.5 py-0.5 transition-colors ${
                      crumb.isNote
                        ? 'font-medium text-slate-900 dark:text-slate-100'
                        : 'text-slate-500 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-100'
                    }`}
                  >
                    {crumb.label}
                  </button>
                </div>
              ))}
            </nav>
          )}
        </div>

        <div className="flex shrink-0 flex-nowrap items-center gap-1.5 sm:gap-2">
          {activeNote && (
            activeSaveStatus === 'error' ? (
              <button
                type="button"
                onClick={() => {
                  const pending = latestDraftsRef.current[activeNote.id];
                  conflictNoteIdsRef.current.delete(activeNote.id);
                  if (pending) {
                    void performSaveNote(activeNote.id, pending);
                  } else {
                    void handleManualSync();
                  }
                }}
                title={activeSaveError ?? 'Drive save failed — click to retry'}
                className="flex shrink-0 items-center gap-1 rounded-lg border border-rose-200 bg-rose-50 px-2 py-1 text-xs font-medium text-rose-700 transition-colors hover:bg-rose-100 whitespace-nowrap dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-300"
              >
                <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                <span className="hidden sm:inline">Save failed</span>
              </button>
            ) : (
              <div
                title={
                  activeSaveStatus === 'saving'
                    ? 'Saving to Google Drive...'
                    : activeIsDirty
                    ? autosaveEnabled
                      ? 'Pending autosave to Google Drive'
                      : 'Unsaved local edits'
                    : 'Saved to Google Drive'
                }
                className={`flex shrink-0 items-center gap-1 rounded-lg px-1.5 py-1 text-xs whitespace-nowrap sm:px-2 ${
                  activeSaveStatus === 'saving'
                    ? 'text-indigo-600 dark:text-indigo-400'
                    : activeIsDirty
                    ? 'text-amber-700 dark:text-amber-300'
                    : 'text-slate-500 dark:text-slate-400'
                }`}
              >
                {activeSaveStatus === 'saving' ? (
                  <RefreshCw className="h-3.5 w-3.5 animate-spin shrink-0" />
                ) : activeIsDirty ? (
                  <span className="h-2 w-2 shrink-0 rounded-full bg-amber-500" aria-hidden="true" />
                ) : (
                  <Check className="h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
                )}
                <span className="hidden lg:inline">
                  {activeSaveStatus === 'saving'
                    ? 'Saving...'
                    : activeIsDirty
                    ? autosaveEnabled
                      ? 'Pending...'
                      : 'Unsaved'
                    : 'Saved'}
                </span>
              </div>
            )
          )}

          <PWAUpdateButton onBeforeRefresh={handleFlushDraftsBeforeRefresh} />
          <PWAInstallButton />

          <button
            type="button"
            onClick={() => void handleManualSync()}
            disabled={isSyncing}
            title="Sync with Google Drive"
            aria-label="Sync with Google Drive"
            className="flex shrink-0 items-center gap-1.5 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800 whitespace-nowrap sm:px-3"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${isSyncing ? 'animate-spin' : ''}`} />
            <span className="hidden md:inline">Sync</span>
          </button>

          <button
            type="button"
            onClick={() => setTheme((prev) => (prev === 'light' ? 'dark' : 'light'))}
            aria-label={theme === 'light' ? 'Switch to dark theme' : 'Switch to light theme'}
            className="shrink-0 rounded-lg border border-slate-200 p-1.5 text-slate-600 transition-colors hover:bg-slate-50 hover:text-slate-900 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-slate-100"
          >
            {theme === 'light' ? <Moon className="h-4 w-4" /> : <Sun className="h-4 w-4" />}
          </button>

          <div className="flex shrink-0 items-center gap-1.5 border-l border-slate-200 pl-2 sm:gap-2 sm:pl-2.5 dark:border-slate-800">
            {needsAuth ? (
              <button
                type="button"
                onClick={() => void handleLogin()}
                disabled={isSigningIn}
                title={
                  authError ||
                  'Google Drive session expired — tap to reconnect (changes are backed up locally)'
                }
                className="flex shrink-0 items-center gap-1.5 rounded-lg bg-amber-500 px-2.5 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-amber-600 disabled:opacity-60 whitespace-nowrap sm:px-3"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${isSigningIn ? 'animate-spin' : ''}`} />
                <span className="sm:hidden">{isSigningIn ? '...' : 'Reconnect'}</span>
                <span className="hidden sm:inline">
                  {isSigningIn ? 'Reconnecting...' : 'Reconnect Drive'}
                </span>
              </button>
            ) : (
              (user?.email || user?.displayName) && (
                <span className="hidden max-w-[160px] truncate text-xs text-slate-600 xl:inline dark:text-slate-300">
                  {user.email ?? user.displayName}
                </span>
              )
            )}
            <button
              type="button"
              onClick={() => void handleLogout()}
              title="Sign out"
              aria-label="Sign out"
              className="flex shrink-0 items-center gap-1.5 rounded-lg border border-slate-200 px-2 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800 whitespace-nowrap sm:px-2.5"
            >
              <LogOut className="h-3.5 w-3.5" />
              <span className="hidden md:inline">Sign out</span>
            </button>
          </div>
        </div>
      </header>

      {workspaceError && (
        <div className="flex items-center justify-between border-b border-rose-200 bg-rose-50 px-4 py-2 text-xs text-rose-700 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-300">
          <span>{workspaceError}</span>
          <button
            type="button"
            onClick={() => setWorkspaceError(null)}
            className="font-medium underline"
          >
            Dismiss
          </button>
        </div>
      )}

      {(() => {
        const missingIds = remoteDeletedNoteIds.filter((id) => Boolean(drafts[id]));
        if (missingIds.length === 0) return null;
        const firstId = missingIds[0];
        const firstName = items[firstId]?.displayName;
        return (
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-amber-200 bg-amber-50 px-4 py-2 text-xs text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-200">
            <span>
              {missingIds.length === 1
                ? firstName
                  ? `Local changes for "${firstName}" couldn't sync because the file was deleted in Google Drive.`
                  : "A local draft couldn't sync because its file was deleted in Google Drive."
                : `${missingIds.length} local drafts couldn't sync because their files were deleted in Google Drive.`}
            </span>
            <div className="flex shrink-0 items-center gap-2">
              <button
                type="button"
                onClick={() => void handleRecoverMissingDraft(firstId)}
                className="rounded border border-amber-300 bg-white px-2.5 py-1 font-medium text-amber-900 hover:bg-amber-100 dark:border-amber-800 dark:bg-amber-900/40 dark:text-amber-100 dark:hover:bg-amber-900/70"
              >
                Save as new note
              </button>
              <button
                type="button"
                onClick={() => {
                  for (const id of missingIds) {
                    purgeLocalNoteDraft(id);
                  }
                }}
                className="font-medium underline hover:opacity-80"
              >
                {missingIds.length === 1 ? 'Discard' : 'Discard all'}
              </button>
            </div>
          </div>
        );
      })()}

      <div className="relative flex min-h-0 flex-1 overflow-hidden">
        {sidebarOpen && (
          <>
            {!isWideLandscape && (
              <div
                className="absolute inset-0 z-10 bg-slate-950/25 backdrop-blur-[1px]"
                onClick={() => setSidebarOpen(false)}
                aria-hidden="true"
              />
            )}
            <div
              className={
                isWideLandscape
                  ? 'contents'
                  : 'absolute inset-y-0 left-0 z-20 flex shadow-xl'
              }
            >
              <SidebarTree
                rootFolderId={rootFolderId}
                items={items}
                activeNoteId={activeNoteId}
                selectedContainerId={selectedContainerId || rootFolderId}
                dirtyNoteIds={dirtyNoteIds}
                isLoading={isSyncing && Object.keys(items).length === 0}
                isImporting={isImportingFiles}
                importProgressLabel={importProgressLabel}
                onSelectNote={(noteId) => void handleSelectNote(noteId)}
                onSelectContainer={handleSelectContainer}
                onOpenCreate={(kind, parentId) =>
                  setModal({ type: 'create', kind, parentId: parentId || rootFolderId })
                }
                onOpenRename={(item) => setModal({ type: 'rename', item })}
                onOpenMove={(item) => setModal({ type: 'move', item })}
                onDuplicateNote={(item) => setModal({ type: 'confirmDuplicate', note: item })}
                onRequestDelete={(item) =>
                  setModal({
                    type: 'confirmDelete',
                    item,
                    descendantCount: countAllDescendants(item.id),
                  })
                }
                onImportFiles={(files, parentId) => void handleImportFiles(files, parentId)}
              />
            </div>
          </>
        )}

        <main className="relative z-0 min-w-0 flex-1 overflow-hidden">
          {activeNote ? (
            !shouldRenderWorkspaceEditor({
              hasContent: noteContents[activeNote.id] !== undefined,
              hasDraft: Boolean(drafts[activeNote.id]),
            }) ? (
              <div className="flex h-full items-center justify-center bg-slate-50 px-6 dark:bg-slate-950">
                {isLoadingNote ? (
                  <div className="text-center">
                    <RefreshCw className="mx-auto h-6 w-6 animate-spin text-indigo-600" />
                    <p className="mt-2.5 text-xs font-medium text-slate-600 dark:text-slate-300">
                      Loading &ldquo;{activeNote.displayName}&rdquo; from Google Drive...
                    </p>
                  </div>
                ) : (
                  <div className="max-w-sm rounded-xl border border-slate-200 bg-white p-5 text-center shadow-xs dark:border-slate-800 dark:bg-slate-900">
                    <AlertCircle className="mx-auto h-6 w-6 text-rose-500" />
                    <p className="mt-2 text-sm font-medium text-slate-900 dark:text-slate-100">
                      Couldn&rsquo;t load &ldquo;{activeNote.displayName}&rdquo;
                    </p>
                    <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                      This note was not loaded from Google Drive yet, so it wasn&rsquo;t opened as blank to protect your data.
                    </p>
                    <div className="mt-4 flex items-center justify-center gap-2">
                      <button
                        type="button"
                        onClick={() => void handleSelectNote(activeNote.id)}
                        className="rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-indigo-700"
                      >
                        Retry
                      </button>
                      <button
                        type="button"
                        onClick={() => handleSelectContainer(activeNote.parentId || rootFolderId)}
                        className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
                      >
                        Close
                      </button>
                    </div>
                  </div>
                )}
              </div>
            ) : (
              <ExcalidrawWorkspace
                key={activeNote.id}
                note={activeNote}
                rawJson={
                  noteContents[activeNote.id] ??
                  drafts[activeNote.id]?.serializedJson ??
                  '{"type":"excalidraw","version":2,"elements":[],"appState":{"viewBackgroundColor":"#ffffff"},"files":{}}'
                }
                draft={drafts[activeNote.id]}
                discardVersion={discardVersion}
                theme={theme}
                autosaveEnabled={autosaveEnabled}
                saveStatus={saveStatusByNote[activeNote.id] ?? 'idle'}
                saveErrorMessage={saveErrorByNote[activeNote.id] ?? null}
                userEmail={user?.email ?? null}
                onToggleAutosave={() => {
                  setAutosaveEnabled((prev) => {
                    const next = !prev;
                    if (next && activeNoteId) {
                      const pending = latestDraftsRef.current[activeNoteId];
                      if (pending) {
                        void performSaveNote(activeNoteId, pending);
                      }
                    } else if (!next && activeNoteId) {
                      clearNoteAutosaveTimer(activeNoteId);
                    }
                    return next;
                  });
                }}
                onDraftChange={handleDraftChange}
                onSaveNow={(serializedJson, elementsCount, sceneVersion) =>
                  handleSaveNoteNow(activeNote.id, serializedJson, elementsCount, sceneVersion)
                }
                onRequestDiscard={() => {
                  setModal({ type: 'confirmDiscard', note: activeNote });
                }}
              />
            )
          ) : (
            <ContainerOverview
              container={activeContainer}
              rootFolderId={rootFolderId}
              items={items}
              dirtyNoteIds={dirtyNoteIds}
              onSelectNote={(noteId) => void handleSelectNote(noteId)}
              onSelectContainer={handleSelectContainer}
              onOpenCreate={(kind, parentId) =>
                setModal({ type: 'create', kind, parentId: parentId || rootFolderId })
              }
              onRequestRename={(item) => setModal({ type: 'rename', item })}
              onRequestMove={(item) => setModal({ type: 'move', item })}
              onRequestDelete={(item) =>
                setModal({
                  type: 'confirmDelete',
                  item,
                  descendantCount: countAllDescendants(item.id),
                })
              }
            />
          )}
        </main>
      </div>

      {modal.type === 'create' && (
        <CreateItemModal
          initialKind={modal.kind}
          initialParentId={modal.parentId}
          rootFolderId={rootFolderId}
          items={items}
          isSubmitting={false}
          onClose={() => setModal({ type: 'none' })}
          onCreate={handleCreateItem}
        />
      )}

      {modal.type === 'rename' && (
        <RenameItemModal
          item={modal.item}
          isSubmitting={false}
          onClose={() => setModal({ type: 'none' })}
          onConfirmRename={handleConfirmRename}
        />
      )}

      {modal.type === 'move' && (
        <MoveItemModal
          item={modal.item}
          rootFolderId={rootFolderId}
          items={items}
          isSubmitting={false}
          onClose={() => setModal({ type: 'none' })}
          onConfirmMove={handleConfirmMove}
        />
      )}

      {modal.type === 'confirmDelete' && (
        <ConfirmActionModal
          title={`Delete ${modal.item.kind === 'notebook' ? 'Notebook' : 'Note'}`}
          description={
            modal.descendantCount > 0
              ? `Delete "${modal.item.displayName}" and move its ${modal.descendantCount} nested item(s) to Google Drive Trash? You can restore them from Google Drive Trash if needed.`
              : `Delete "${modal.item.displayName}" and move it to Google Drive Trash? You can restore it from Google Drive Trash if needed.`
          }
          confirmLabel="Delete"
          tone="danger"
          isSubmitting={false}
          errorMessage={workspaceError}
          onClose={() => {
            setWorkspaceError(null);
            setModal({ type: 'none' });
          }}
          onConfirm={handleConfirmDelete}
        />
      )}

      {modal.type === 'confirmDiscard' && (
        <ConfirmActionModal
          title="Discard Unsaved Canvas Edits"
          description={`Discard your local unsaved changes to "${modal.note.displayName}" and revert to the version currently stored in Google Drive?`}
          confirmLabel="Discard Edits"
          tone="danger"
          isSubmitting={false}
          onClose={() => setModal({ type: 'none' })}
          onConfirm={() => {
            clearNoteAutosaveTimer(modal.note.id);
            delete latestDraftsRef.current[modal.note.id];
            void deletePendingDraftBackup(modal.note.id);
            setDrafts((prev) => {
              const next = { ...prev };
              delete next[modal.note.id];
              return next;
            });
            setSaveStatusByNote((prev) => ({ ...prev, [modal.note.id]: 'idle' }));
            setSaveErrorByNote((prev) => ({ ...prev, [modal.note.id]: null }));
            setDiscardVersion((v) => v + 1);
            setModal({ type: 'none' });
          }}
        />
      )}

      {modal.type === 'confirmDuplicate' && (
        <ConfirmActionModal
          title="Duplicate Note in Google Drive"
          description={`Create a new copy "${modal.note.displayName} (Copy)" inside the same Google Drive location?`}
          confirmLabel="Create Copy"
          tone="primary"
          isSubmitting={false}
          errorMessage={
            needsAuth
              ? authError || 'Google Drive session expired. Reconnect Drive, then try again.'
              : workspaceError
          }
          reconnectLabel="Reconnect Drive"
          isReconnecting={isSigningIn}
          onReconnect={needsAuth ? handleLogin : undefined}
          onClose={() => {
            setWorkspaceError(null);
            setModal({ type: 'none' });
          }}
          onConfirm={handleConfirmDuplicate}
        />
      )}

      {modal.type === 'confirmImport' && (
        <ConfirmActionModal
          title="Upload Imported Note to Google Drive"
          description={
            modal.pageCount
              ? `Save "${modal.fileName}" (${modal.pageCount} ${modal.pageCount === 1 ? 'page' : 'pages'}) as a new annotatable note in Google Drive?`
              : `Save "${modal.fileName}" as a new Excalidraw note in Google Drive?`
          }
          confirmLabel="Upload to Drive"
          tone="primary"
          isSubmitting={false}
          errorMessage={
            needsAuth
              ? authError || 'Google Drive session expired — reconnect Drive, then tap Upload to Drive.'
              : workspaceError
          }
          reconnectLabel="Reconnect Drive"
          isReconnecting={isSigningIn}
          onReconnect={needsAuth ? handleLogin : undefined}
          onClose={() => {
            setWorkspaceError(null);
            setModal({ type: 'none' });
          }}
          onConfirm={handleConfirmImport}
        />
      )}

      {modal.type === 'conflict' && (
        <ConflictResolutionModal
          noteName={modal.noteName}
          remoteModifiedTime={modal.remoteModifiedTime}
          activeChoice={conflictAction}
          errorMessage={
            needsAuth
              ? authError || 'Google Drive session expired — reconnect Drive, then choose an option.'
              : workspaceError
          }
          isReconnecting={isSigningIn}
          onReconnect={needsAuth ? handleLogin : undefined}
          onResolve={handleResolveConflict}
          onClose={() => {
            setWorkspaceError(null);
            setConflictAction(null);
            setModal({ type: 'none' });
          }}
        />
      )}

      <BackgroundOpsToast operations={backgroundOps} onDismiss={dismissBackgroundOp} />
      <OfflineIndicator />
    </div>
  );
}
