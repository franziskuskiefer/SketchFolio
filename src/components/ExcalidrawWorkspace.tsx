import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CaptureUpdateAction,
  Excalidraw,
  MainMenu,
  WelcomeScreen,
  exportToBlob,
  exportToSvg,
  newElementWith,
  reconcileElements,
  restore,
  restoreElements,
  serializeAsJSON,
} from '@excalidraw/excalidraw';
import type {
  AppState,
  BinaryFileData,
  BinaryFiles,
  Collaborator,
  ExcalidrawImperativeAPI,
  SocketId,
} from '@excalidraw/excalidraw/types';
import type {
  ExcalidrawElement,
  OrderedExcalidrawElement,
} from '@excalidraw/excalidraw/element/types';
import type { RemoteExcalidrawElement } from '@excalidraw/excalidraw/data/reconcile';
import {
  Check,
  Download,
  FilePlus2,
  ImagePlus,
  Lock,
  Menu,
  Palette,
  PanelLeftClose,
  PenTool,
  Radio,
  RefreshCw,
  RotateCcw,
  Save,
  Unlock,
  X,
} from 'lucide-react';
import type { PendingNoteDraft, WorkspaceItem } from '../types/notes';
import {
  createRuledPageElements,
  detectLegalPadColorFromScene,
  getElementBottomY,
  getPreferredLegalPadColor,
  isLightNonWhitePaperColor,
  isTemplateOrPageElement,
  loadSavedLibraryItems,
  rememberLegalPadColorFromScene,
  saveLibraryItems,
  toggleTemplateElementsLock,
} from '../utils/noteTemplates';
import { buildImportedMediaPages } from '../utils/mediaImport';
import {
  computeSceneFingerprint,
  mergeLiveTextEditorValue,
  shouldApplyRemoteScene,
  shouldEmitUnmountSnapshot,
  shouldFlushLiveApiSnapshot,
  shouldIgnoreCanvasChange,
} from '../utils/noteSyncController';
import {
  type CollabInviteParams,
  LIVE_SHARING_ENABLED,
  buildCollabShareUrl,
  generateRoomId,
  generateRoomKeyString,
  getSavedCollabDisplayName,
  hasSavedCollabDisplayName,
  pickCollaboratorColor,
  saveCollabDisplayName,
} from '../utils/collabCrypto';
import {
  type CollabConnectionStatus,
  type CollabParticipant,
  type CollabRole,
  type CollabViewportPayload,
  PeerCollabSession,
} from '../services/peerCollab';
import { LiveShareModal } from './LiveShareModal';

export type NoteSaveStatus = 'idle' | 'pending' | 'saving' | 'saved' | 'error';

const PEN_WIDTH_STORAGE_KEY = 'sketchfolio_pen_width';
const ONE_FINGER_PAN_STORAGE_KEY = 'sketchfolio_pen_one_finger_pan';
const AUTO_HIDE_PANEL_STORAGE_KEY = 'sketchfolio_auto_hide_style_panel';
const SPEN_BUTTON_ERASER_STORAGE_KEY = 'sketchfolio_spen_button_eraser';
const DEFAULT_PEN_WIDTH = 0.4;
let sessionPenDetected = false;
const PEN_WIDTH_PRESETS = [
  { label: '0.25', title: 'Ultra fine nib (~1.1px)', value: 0.25 },
  { label: '0.4', title: 'Fine handwriting (~1.7px)', value: 0.4 },
  { label: '0.7', title: 'Medium pen (~3.0px)', value: 0.7 },
  { label: '1.0', title: 'Excalidraw thin (~4.3px)', value: 1.0 },
  { label: '2.0', title: 'Marker (~8.5px)', value: 2.0 },
];

function clampPenWidth(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_PEN_WIDTH;
  return Math.round(Math.min(4, Math.max(0.15, value)) * 100) / 100;
}

function formatPenWidth(value: number): string {
  return value.toFixed(2).replace(/\.?0+$/, '');
}

function getComparableSceneVersion(elements: readonly ExcalidrawElement[]): number {
  let sum = 0;
  let count = 0;
  for (const el of elements) {
    if (!el.isDeleted) {
      sum += el.version ?? 0;
      count += 1;
    }
  }
  return sum * 100003 + count;
}

type PageLockState = 'none' | 'locked' | 'unlocked';

function computePageLockState(elements: readonly ExcalidrawElement[]): PageLockState {
  let hasTemplate = false;
  let hasUnlocked = false;
  for (const el of elements) {
    if (el.isDeleted) continue;
    if (isTemplateOrPageElement(el)) {
      hasTemplate = true;
      if (!el.locked) {
        hasUnlocked = true;
      }
    }
  }
  if (!hasTemplate) return 'none';
  return hasUnlocked ? 'unlocked' : 'locked';
}

interface ExcalidrawWorkspaceProps {
  note: WorkspaceItem;
  rawJson: string;
  draft: PendingNoteDraft | undefined;
  discardVersion: number;
  theme: 'light' | 'dark';
  autosaveEnabled: boolean;
  saveStatus: NoteSaveStatus;
  saveErrorMessage: string | null;
  userEmail?: string | null;
  guestInvite?: CollabInviteParams | null;
  isGuestCollab?: boolean;
  onGuestNoteNameChange?: (name: string) => void;
  onLeaveGuestCollab?: () => void;
  onToggleAutosave: () => void;
  onDraftChange: (draft: PendingNoteDraft) => void;
  onSaveNow: (serializedJson: string, elementsCount: number, sceneVersion?: number) => void;
  onRequestDiscard: () => void;
}

export const ExcalidrawWorkspace: React.FC<ExcalidrawWorkspaceProps> = ({
  note,
  rawJson,
  draft,
  discardVersion,
  theme,
  autosaveEnabled,
  saveStatus,
  saveErrorMessage,
  userEmail = null,
  guestInvite = null,
  isGuestCollab = false,
  onGuestNoteNameChange,
  onLeaveGuestCollab,
  onToggleAutosave,
  onDraftChange,
  onSaveNow,
  onRequestDiscard,
}) => {
  const excalidrawAPIRef = useRef<ExcalidrawImperativeAPI | null>(null);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const [penMenuOpen, setPenMenuOpen] = useState(false);
  const toolbarMenusRef = useRef<HTMLDivElement | null>(null);

  const [collabModalOpen, setCollabModalOpen] = useState(false);
  const [collabDisplayName, setCollabDisplayName] = useState<string>(() =>
    getSavedCollabDisplayName(userEmail)
  );
  const [collabActive, setCollabActive] = useState(false);
  const [collabRole, setCollabRole] = useState<CollabRole | null>(null);
  const [collabStatus, setCollabStatus] = useState<CollabConnectionStatus>('idle');
  const [collabError, setCollabError] = useState<string | null>(null);
  const [collabShareUrl, setCollabShareUrl] = useState<string | null>(null);
  const [collabParticipants, setCollabParticipants] = useState<CollabParticipant[]>([]);
  const [collabFollowingId, setCollabFollowingId] = useState<string | null>(null);
  const [collabFollowedByIds, setCollabFollowedByIds] = useState<string[]>([]);
  const [guestNamePromptOpen, setGuestNamePromptOpen] = useState<boolean>(
    () => isGuestCollab && !hasSavedCollabDisplayName()
  );
  const [guestNameDraft, setGuestNameDraft] = useState<string>('');

  const collabSessionRef = useRef<PeerCollabSession | null>(null);
  const collabSentVersionsRef = useRef<Map<string, string>>(new Map());
  const collabSentFileIdsRef = useRef<Set<string>>(new Set());
  const collaboratorsRef = useRef<Map<SocketId, Collaborator>>(new Map());
  const collabParticipantsRef = useRef<CollabParticipant[]>([]);
  const collabFollowingIdRef = useRef<string | null>(null);
  collabFollowingIdRef.current = collabFollowingId;
  const lastPointerBroadcastAtRef = useRef<number>(0);
  const lastViewportBroadcastAtRef = useRef<number>(0);
  const viewportBroadcastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isApplyingRemoteViewportRef = useRef<boolean>(false);
  const applyingViewportResetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const apiUnsubscribersRef = useRef<Array<() => void>>([]);
  const collabBroadcastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isGuestCollabRef = useRef(isGuestCollab);
  isGuestCollabRef.current = isGuestCollab;
  const noteNameRef = useRef(note.displayName);
  noteNameRef.current = note.displayName;
  const onGuestNoteNameChangeRef = useRef(onGuestNoteNameChange);
  onGuestNoteNameChangeRef.current = onGuestNoteNameChange;
  const onLeaveGuestCollabRef = useRef(onLeaveGuestCollab);
  onLeaveGuestCollabRef.current = onLeaveGuestCollab;
  const pendingGuestInitRef = useRef<{
    elements: readonly OrderedExcalidrawElement[];
    viewBackgroundColor: string;
    noteName: string;
    scrollX?: number;
    scrollY?: number;
    zoom?: number;
  } | null>(null);

  const [penWidth, setPenWidth] = useState<number>(() => {
    if (typeof window !== 'undefined') {
      const saved = Number.parseFloat(window.localStorage.getItem(PEN_WIDTH_STORAGE_KEY) ?? '');
      if (Number.isFinite(saved) && saved >= 0.15 && saved <= 4) {
        return clampPenWidth(saved);
      }
    }
    return DEFAULT_PEN_WIDTH;
  });

  const [oneFingerPanEnabled, setOneFingerPanEnabled] = useState<boolean>(() => {
    if (typeof window !== 'undefined') {
      const saved = window.localStorage.getItem(ONE_FINGER_PAN_STORAGE_KEY);
      if (saved === 'false') return false;
    }
    return true;
  });

  const [autoHideStylePanel, setAutoHideStylePanel] = useState<boolean>(() => {
    if (typeof window !== 'undefined') {
      const saved = window.localStorage.getItem(AUTO_HIDE_PANEL_STORAGE_KEY);
      if (saved === 'false') return false;
    }
    return true;
  });

  const [spenButtonEraser, setSpenButtonEraser] = useState<boolean>(() => {
    if (typeof window !== 'undefined') {
      const saved = window.localStorage.getItem(SPEN_BUTTON_ERASER_STORAGE_KEY);
      if (saved === 'false') return false;
    }
    return true;
  });
  const [spenProbeActive, setSpenProbeActive] = useState<boolean>(false);
  const [spenProbeResult, setSpenProbeResult] = useState<string | null>(null);
  const [spenProbeCopied, setSpenProbeCopied] = useState<boolean>(false);

  const [stylePanelHidden, setStylePanelHidden] = useState<boolean>(false);
  const [stylePanelPinned, setStylePanelPinned] = useState<boolean>(false);
  const [hasDesktopStylePanel, setHasDesktopStylePanel] = useState<boolean>(false);
  const [pageLockState, setPageLockState] = useState<PageLockState>('none');
  const [isImportingMedia, setIsImportingMedia] = useState<boolean>(false);
  const [importProgressLabel, setImportProgressLabel] = useState<string | null>(null);
  const [mediaImportError, setMediaImportError] = useState<string | null>(null);

  const pageLockStateRef = useRef<PageLockState>(pageLockState);
  pageLockStateRef.current = pageLockState;
  const previousToolBeforeUnlockRef = useRef<AppState['activeTool']['type'] | null>(null);
  const mediaInputRef = useRef<HTMLInputElement | null>(null);

  const penWidthRef = useRef(penWidth);
  penWidthRef.current = penWidth;

  const oneFingerPanRef = useRef(oneFingerPanEnabled);
  oneFingerPanRef.current = oneFingerPanEnabled;

  const autoHideStylePanelRef = useRef(autoHideStylePanel);
  autoHideStylePanelRef.current = autoHideStylePanel;

  const spenButtonEraserRef = useRef(spenButtonEraser);
  spenButtonEraserRef.current = spenButtonEraser;

  const stylePanelHiddenRef = useRef(stylePanelHidden);
  stylePanelHiddenRef.current = stylePanelHidden;

  const stylePanelPinnedRef = useRef(stylePanelPinned);
  stylePanelPinnedRef.current = stylePanelPinned;

  const canvasWrapperRef = useRef<HTMLDivElement | null>(null);
  const activePenPointersRef = useRef<Set<number>>(new Set());
  const activeTouchPointersRef = useRef<Map<number, { x: number; y: number }>>(new Map());
  const lastPenUpAtRef = useRef(0);
  const lastSpenBarrelAtRef = useRef(0);
  const spenHoverPrevToolRef = useRef<AppState['activeTool']['type'] | null>(null);
  const spenStrokeRestoreToolRef = useRef<AppState['activeTool']['type'] | null>(null);
  const spenTogglePrevToolRef = useRef<AppState['activeTool']['type'] | null>(null);
  const spenHoverButtonDownRef = useRef<boolean>(false);
  const lastSpenToggleAtRef = useRef<number>(0);
  const hoverLeaveTimerRef = useRef<number | null>(null);
  const autoSwitchToFreedrawRef = useRef<boolean>(!sessionPenDetected);
  const repatchedPenEventsRef = useRef<WeakSet<Event>>(new WeakSet());
  const panStateRef = useRef<{
    pointerId: number;
    lastX: number;
    lastY: number;
    hasMoved: boolean;
  } | null>(null);
  const pendingPanDeltaRef = useRef({ dx: 0, dy: 0 });
  const panRafRef = useRef<number | null>(null);

  const onDraftChangeRef = useRef(onDraftChange);
  onDraftChangeRef.current = onDraftChange;

  const onSaveNowRef = useRef(onSaveNow);
  onSaveNowRef.current = onSaveNow;

  const noteIdRef = useRef(note.id);
  noteIdRef.current = note.id;

  const draftSyncTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingDraftFlushCountRef = useRef(0);
  const lastReportedFingerprintRef = useRef<string>('');
  const lastEmittedFingerprintRef = useRef<string>('');
  const latestDiscardVersionRef = useRef(discardVersion);
  latestDiscardVersionRef.current = discardVersion;
  const isUnmountedRef = useRef(false);
  const initialDataRef = useRef<{
    elements: readonly ExcalidrawElement[];
    appState: Partial<AppState>;
    files: BinaryFiles;
  } | null>(null);
  const lastObservedCanvasRef = useRef<{
    elements: readonly ExcalidrawElement[];
    appState: AppState;
    files: BinaryFiles;
    fingerprint: string;
    version: number;
    activeCount: number;
  } | null>(null);
  const editingTextElementIdRef = useRef<string | null>(null);
  const liveWysiwygDraftTextRef = useRef<{ id: string; value: string } | null>(null);

  const isSaving = saveStatus === 'saving';

  useEffect(() => {
    window.localStorage.setItem(PEN_WIDTH_STORAGE_KEY, String(penWidth));
  }, [penWidth]);

  useEffect(() => {
    window.localStorage.setItem(ONE_FINGER_PAN_STORAGE_KEY, String(oneFingerPanEnabled));
  }, [oneFingerPanEnabled]);

  useEffect(() => {
    window.localStorage.setItem(AUTO_HIDE_PANEL_STORAGE_KEY, String(autoHideStylePanel));
  }, [autoHideStylePanel]);

  useEffect(() => {
    window.localStorage.setItem(SPEN_BUTTON_ERASER_STORAGE_KEY, String(spenButtonEraser));
  }, [spenButtonEraser]);

  useEffect(() => {
    if (!spenProbeActive) return;
    const recentLines: string[] = [];
    let lastKey = '';
    const pushLine = (key: string, line: string) => {
      if (key === lastKey && recentLines.length > 0) {
        recentLines[0] = line;
      } else {
        lastKey = key;
        recentLines.unshift(line);
        if (recentLines.length > 8) recentLines.pop();
      }
      setSpenProbeResult(recentLines.join('\n'));
    };
    const formatPointer = (e: PointerEvent) => {
      const syn = repatchedPenEventsRef.current.has(e) ? '[syn] ' : '';
      const tool = excalidrawAPIRef.current?.getAppState().activeTool.type ?? '?';
      const tgt = e.target instanceof Element ? e.target.tagName.toLowerCase() : '?';
      return `${syn}${e.type}(${e.pointerType || '?'}) b=${e.button} bs=${e.buttons} p=${e.pressure.toFixed(2)} tool=${tool} <${tgt}>`;
    };
    const handlePointer = (e: PointerEvent) => {
      if (e.pointerType === 'touch' && e.type === 'pointermove') return;
      if (
        e.pointerType === 'pen' ||
        e.button !== 0 ||
        (e.buttons & ~1) !== 0 ||
        e.type === 'pointerdown' ||
        e.type === 'pointerup' ||
        e.type === 'pointercancel'
      ) {
        const syn = repatchedPenEventsRef.current.has(e) ? 1 : 0;
        const tool = excalidrawAPIRef.current?.getAppState().activeTool.type ?? '?';
        const key = `${syn}:${e.type}:${e.pointerType}:${e.button}:${e.buttons}:${e.pressure > 0 ? 1 : 0}:${tool}`;
        pushLine(key, formatPointer(e));
      }
    };
    const handleKey = (e: KeyboardEvent) => {
      pushLine(`key:${e.code}`, `keydown · key=${e.key} code=${e.code}`);
    };
    window.addEventListener('pointerdown', handlePointer, { capture: true });
    window.addEventListener('pointermove', handlePointer, { capture: true });
    window.addEventListener('pointerup', handlePointer, { capture: true });
    window.addEventListener('pointercancel', handlePointer, { capture: true });
    window.addEventListener('keydown', handleKey, { capture: true });
    return () => {
      window.removeEventListener('pointerdown', handlePointer, { capture: true });
      window.removeEventListener('pointermove', handlePointer, { capture: true });
      window.removeEventListener('pointerup', handlePointer, { capture: true });
      window.removeEventListener('pointercancel', handlePointer, { capture: true });
      window.removeEventListener('keydown', handleKey, { capture: true });
    };
  }, [spenProbeActive]);

  const syncDesktopStylePanelPresence = useCallback(() => {
    const wrapper = canvasWrapperRef.current;
    if (!wrapper) return;
    const isMobile = Boolean(wrapper.querySelector('.excalidraw--mobile'));
    const hasLeftActions = Boolean(wrapper.querySelector('.selected-shape-actions'));
    setHasDesktopStylePanel(!isMobile && hasLeftActions);
  }, []);

  useEffect(() => {
    const wrapper = canvasWrapperRef.current;
    if (!wrapper) return;
    syncDesktopStylePanelPresence();

    const resizeObserver = new ResizeObserver(() => {
      syncDesktopStylePanelPresence();
    });
    resizeObserver.observe(wrapper);

    return () => {
      resizeObserver.disconnect();
    };
  }, [note.id, discardVersion, syncDesktopStylePanelPresence]);

  useEffect(() => {
    const wrapper = canvasWrapperRef.current;
    if (!wrapper) return;

    const resetPanGesture = () => {
      panStateRef.current = null;
      pendingPanDeltaRef.current = { dx: 0, dy: 0 };
      if (panRafRef.current !== null) {
        window.cancelAnimationFrame(panRafRef.current);
        panRafRef.current = null;
      }
    };

    const flushPanFrame = () => {
      panRafRef.current = null;
      const { dx, dy } = pendingPanDeltaRef.current;
      pendingPanDeltaRef.current = { dx: 0, dy: 0 };
      if (dx === 0 && dy === 0) return;

      const api = excalidrawAPIRef.current;
      if (!api) return;
      const appState = api.getAppState();
      if (
        !appState.penMode ||
        appState.viewModeEnabled ||
        appState.editingTextElement ||
        ['selection', 'text', 'image', 'hand'].includes(appState.activeTool.type)
      ) {
        return;
      }

      const zoom = appState.zoom?.value || 1;
      api.updateScene({
        appState: {
          scrollX: appState.scrollX + dx / zoom,
          scrollY: appState.scrollY + dy / zoom,
        },
        captureUpdate: CaptureUpdateAction.NEVER,
      });
    };

    const clearHoverLeaveTimer = () => {
      if (hoverLeaveTimerRef.current !== null) {
        window.clearTimeout(hoverLeaveTimerRef.current);
        hoverLeaveTimerRef.current = null;
      }
    };

    const scheduleRestoreAfterStroke = () => {
      if (spenStrokeRestoreToolRef.current && activePenPointersRef.current.size === 0) {
        const restoreTool = spenStrokeRestoreToolRef.current;
        spenStrokeRestoreToolRef.current = null;
        window.requestAnimationFrame(() => {
          const api = excalidrawAPIRef.current;
          if (!api) return;
          if (restoreTool !== 'custom' && api.getAppState().activeTool.type === 'eraser') {
            api.setActiveTool({ type: restoreTool });
          }
        });
      }
    };

    const dispatchSyntheticEraserDown = (
      target: HTMLCanvasElement,
      e: PointerEvent,
      guardPointerCapture: boolean
    ) => {
      const syntheticDown = new PointerEvent('pointerdown', {
        bubbles: true,
        cancelable: true,
        composed: true,
        view: window,
        clientX: e.clientX,
        clientY: e.clientY,
        screenX: e.screenX,
        screenY: e.screenY,
        ctrlKey: e.ctrlKey,
        shiftKey: e.shiftKey,
        altKey: e.altKey,
        metaKey: e.metaKey,
        button: 5,
        buttons: 32,
        pointerId: e.pointerId,
        width: e.width,
        height: e.height,
        pressure: e.pressure,
        tangentialPressure: e.tangentialPressure,
        tiltX: e.tiltX,
        tiltY: e.tiltY,
        twist: e.twist,
        pointerType: e.pointerType,
        isPrimary: e.isPrimary,
      });
      repatchedPenEventsRef.current.add(syntheticDown);
      if (!guardPointerCapture) {
        target.dispatchEvent(syntheticDown);
        return;
      }
      const hasOwnCapture = Object.prototype.hasOwnProperty.call(target, 'setPointerCapture');
      const origSetPointerCapture = target.setPointerCapture;
      target.setPointerCapture = (id: number) => {
        try {
          origSetPointerCapture.call(target, id);
        } catch {
          // Ignore NotFoundError if browser has not marked hover pointerId as captured
        }
      };
      try {
        target.dispatchEvent(syntheticDown);
      } finally {
        if (hasOwnCapture) {
          target.setPointerCapture = origSetPointerCapture;
        } else {
          delete (target as { setPointerCapture?: unknown }).setPointerCapture;
        }
      }
    };

    const handleWindowPointerDown = (e: PointerEvent) => {
      if (e.pointerType === 'pen') {
        clearHoverLeaveTimer();
        activePenPointersRef.current.add(e.pointerId);
      }
    };

    const handleWrapperPointerDown = (e: PointerEvent) => {
      if (e.pointerType === 'pen') {
        clearHoverLeaveTimer();
        activePenPointersRef.current.add(e.pointerId);
        resetPanGesture();
        sessionPenDetected = true;
        if (
          e.target instanceof HTMLCanvasElement &&
          autoSwitchToFreedrawRef.current
        ) {
          autoSwitchToFreedrawRef.current = false;
          const api = excalidrawAPIRef.current;
          if (api) {
            const appState = api.getAppState();
            if (
              !appState.viewModeEnabled &&
              !appState.editingTextElement &&
              appState.activeTool.type === 'hand'
            ) {
              api.setActiveTool({ type: 'freedraw' });
            }
          }
        }
        if (
          e.target instanceof HTMLCanvasElement &&
          autoHideStylePanelRef.current &&
          !stylePanelPinnedRef.current &&
          !stylePanelHiddenRef.current
        ) {
          stylePanelHiddenRef.current = true;
          setStylePanelHidden(true);
        }

        if (
          spenButtonEraserRef.current &&
          !repatchedPenEventsRef.current.has(e) &&
          e.target instanceof HTMLCanvasElement
        ) {
          const isExplicitBarrelOrEraser =
            e.button === 2 ||
            e.button === 5 ||
            (e.buttons & 2) !== 0 ||
            (e.buttons & 32) !== 0;
          const isHoverButtonActive = Boolean(spenHoverPrevToolRef.current);

          const api = excalidrawAPIRef.current;

          if (isExplicitBarrelOrEraser || isHoverButtonActive) {
            lastSpenBarrelAtRef.current = Date.now();
            if (spenHoverPrevToolRef.current) {
              spenStrokeRestoreToolRef.current = spenHoverPrevToolRef.current;
              spenHoverPrevToolRef.current = null;
            } else if (!spenStrokeRestoreToolRef.current && api) {
              const currentTool = api.getAppState().activeTool.type;
              if (currentTool !== 'eraser' && currentTool !== 'custom') {
                spenStrokeRestoreToolRef.current = currentTool;
              }
            }

            const needsNormalizedButton =
              (e.button !== 0 && e.button !== 5) ||
              (e.button !== 5 && (!api || api.getAppState().activeTool.type !== 'eraser'));

            if (needsNormalizedButton) {
              e.preventDefault();
              e.stopImmediatePropagation();
              dispatchSyntheticEraserDown(e.target, e, false);
            }
          }
        }
        return;
      }

      if (e.pointerType !== 'touch') return;
      if (!(e.target instanceof HTMLCanvasElement)) return;

      activeTouchPointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });

      if (activeTouchPointersRef.current.size >= 2) {
        // Yield to Excalidraw native two-finger pinch-zoom and two-finger pan
        resetPanGesture();
        return;
      }

      if (!oneFingerPanRef.current) return;
      if (activePenPointersRef.current.size > 0) return;
      if (Date.now() - lastPenUpAtRef.current <= 120) return;

      const api = excalidrawAPIRef.current;
      if (!api) return;
      const appState = api.getAppState();
      if (
        !appState.penMode ||
        appState.viewModeEnabled ||
        appState.editingTextElement ||
        ['selection', 'text', 'image', 'hand'].includes(appState.activeTool.type)
      ) {
        return;
      }

      panStateRef.current = {
        pointerId: e.pointerId,
        lastX: e.clientX,
        lastY: e.clientY,
        hasMoved: false,
      };
    };

    const handleWindowPointerMove = (e: PointerEvent) => {
      if (e.pointerType === 'pen') {
        clearHoverLeaveTimer();

        if (e.buttons === 0 && activePenPointersRef.current.has(e.pointerId)) {
          activePenPointersRef.current.delete(e.pointerId);
        }

        const api = excalidrawAPIRef.current;
        sessionPenDetected = true;
        if (
          autoSwitchToFreedrawRef.current &&
          e.target instanceof HTMLCanvasElement &&
          api
        ) {
          autoSwitchToFreedrawRef.current = false;
          const appState = api.getAppState();
          if (
            !appState.viewModeEnabled &&
            !appState.editingTextElement &&
            appState.activeTool.type === 'hand'
          ) {
            api.setActiveTool({ type: 'freedraw' });
          }
        }

        if (!spenButtonEraserRef.current) return;
        const isContact = activePenPointersRef.current.size > 0;
        const isExplicitBarrelOrEraser = (e.buttons & 2) !== 0 || (e.buttons & 32) !== 0;
        const isHoverOnlyPrimaryButton = !isContact && !isExplicitBarrelOrEraser && (e.buttons & 1) !== 0;

        if (isExplicitBarrelOrEraser || isHoverOnlyPrimaryButton) {
          lastSpenBarrelAtRef.current = Date.now();
        }

        if (!api) return;

        if (isContact) {
          spenHoverButtonDownRef.current = false;
          if (isExplicitBarrelOrEraser) {
            const appState = api.getAppState();
            const currentTool = appState.activeTool.type;
            if (
              !appState.viewModeEnabled &&
              !appState.editingTextElement &&
              currentTool !== 'eraser' &&
              currentTool !== 'custom'
            ) {
              spenStrokeRestoreToolRef.current = currentTool;
              api.setActiveTool({ type: 'eraser' });
            }
          }
          return;
        }

        // Standard stylus barrel button (buttons & 2 or 32): hold-to-erase while hovering
        if (isExplicitBarrelOrEraser) {
          spenHoverButtonDownRef.current = false;
          if (e.target instanceof Node && wrapper.contains(e.target)) {
            const appState = api.getAppState();
            const currentTool = appState.activeTool.type;
            if (
              !appState.viewModeEnabled &&
              !appState.editingTextElement &&
              currentTool !== 'eraser' &&
              currentTool !== 'custom'
            ) {
              spenHoverPrevToolRef.current = currentTool;
              api.setActiveTool({ type: 'eraser' });
            }
          }
          return;
        }

        // Android Chrome S Pen hover button (reports buttons=1 while hovering and blocks touch while held):
        // toggle between Eraser and Pen on rising edge so the user can erase with normal tip contact.
        if (isHoverOnlyPrimaryButton) {
          const wasDown = spenHoverButtonDownRef.current;
          spenHoverButtonDownRef.current = true;
          const now = Date.now();
          if (
            !wasDown &&
            now - lastPenUpAtRef.current > 180 &&
            now - lastSpenToggleAtRef.current > 250 &&
            e.target instanceof Node &&
            wrapper.contains(e.target)
          ) {
            const appState = api.getAppState();
            if (!appState.viewModeEnabled && !appState.editingTextElement) {
              const currentTool = appState.activeTool.type;
              if (currentTool === 'eraser') {
                const restoreTool =
                  spenTogglePrevToolRef.current &&
                  spenTogglePrevToolRef.current !== 'eraser' &&
                  spenTogglePrevToolRef.current !== 'custom'
                    ? spenTogglePrevToolRef.current
                    : 'freedraw';
                spenTogglePrevToolRef.current = null;
                api.setActiveTool({ type: restoreTool });
                lastSpenToggleAtRef.current = now;
              } else if (currentTool !== 'custom') {
                spenTogglePrevToolRef.current = currentTool;
                api.setActiveTool({ type: 'eraser' });
                lastSpenToggleAtRef.current = now;
              }
            }
          }
          return;
        }

        spenHoverButtonDownRef.current = false;
        if (spenHoverPrevToolRef.current) {
          const restoreTool = spenHoverPrevToolRef.current;
          spenHoverPrevToolRef.current = null;
          if (restoreTool !== 'custom' && api.getAppState().activeTool.type === 'eraser') {
            api.setActiveTool({ type: restoreTool });
          }
        }
        return;
      }

      if (e.pointerType !== 'touch') return;
      if (!activeTouchPointersRef.current.has(e.pointerId)) return;

      activeTouchPointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });

      if (
        activeTouchPointersRef.current.size !== 1 ||
        activePenPointersRef.current.size > 0 ||
        !oneFingerPanRef.current
      ) {
        resetPanGesture();
        return;
      }

      const pan = panStateRef.current;
      if (!pan || pan.pointerId !== e.pointerId) return;

      const dx = e.clientX - pan.lastX;
      const dy = e.clientY - pan.lastY;

      if (!pan.hasMoved) {
        if (Math.hypot(dx, dy) < 4) return;
        pan.hasMoved = true;
      }

      pan.lastX = e.clientX;
      pan.lastY = e.clientY;
      pendingPanDeltaRef.current.dx += dx;
      pendingPanDeltaRef.current.dy += dy;

      if (panRafRef.current === null) {
        panRafRef.current = window.requestAnimationFrame(flushPanFrame);
      }
    };

    const handleWrapperPointerLeave = (e: PointerEvent) => {
      if (e.pointerType !== 'pen') return;
      spenHoverButtonDownRef.current = false;
      if (activePenPointersRef.current.size > 0) return;
      if (!spenHoverPrevToolRef.current) return;
      clearHoverLeaveTimer();
      hoverLeaveTimerRef.current = window.setTimeout(() => {
        hoverLeaveTimerRef.current = null;
        if (activePenPointersRef.current.size > 0 || !spenHoverPrevToolRef.current) return;
        const api = excalidrawAPIRef.current;
        const restoreTool = spenHoverPrevToolRef.current;
        spenHoverPrevToolRef.current = null;
        if (api && restoreTool !== 'custom' && api.getAppState().activeTool.type === 'eraser') {
          api.setActiveTool({ type: restoreTool });
        }
      }, 120);
    };

    const handleWindowPointerEnd = (e: PointerEvent) => {
      if (e.pointerType === 'pen') {
        clearHoverLeaveTimer();
        spenHoverButtonDownRef.current = false;
        activePenPointersRef.current.delete(e.pointerId);
        lastPenUpAtRef.current = Date.now();
        scheduleRestoreAfterStroke();
        return;
      }

      if (e.pointerType !== 'touch') return;
      activeTouchPointersRef.current.delete(e.pointerId);
      if (panStateRef.current?.pointerId === e.pointerId) {
        resetPanGesture();
      }
    };

    const handleWrapperContextMenu = (e: MouseEvent) => {
      if (!spenButtonEraserRef.current) return;
      const pointerType = (e as unknown as { pointerType?: string }).pointerType;
      const recentBarrel = Date.now() - lastSpenBarrelAtRef.current < 800;
      if (pointerType === 'pen' || recentBarrel || activePenPointersRef.current.size > 0) {
        e.preventDefault();
        e.stopPropagation();
      }
    };

    const handleWrapperAuxClick = (e: MouseEvent) => {
      if (!spenButtonEraserRef.current) return;
      const pointerType = (e as unknown as { pointerType?: string }).pointerType;
      const recentBarrel = Date.now() - lastSpenBarrelAtRef.current < 800;
      if ((pointerType === 'pen' || recentBarrel) && (e.button === 2 || e.button === 5)) {
        e.preventDefault();
        e.stopPropagation();
      }
    };

    const handleWindowBlur = () => {
      clearHoverLeaveTimer();
      activePenPointersRef.current.clear();
      activeTouchPointersRef.current.clear();
      spenHoverButtonDownRef.current = false;
      spenHoverPrevToolRef.current = null;
      spenStrokeRestoreToolRef.current = null;
      resetPanGesture();
    };

    window.addEventListener('pointerdown', handleWindowPointerDown, { capture: true });
    wrapper.addEventListener('pointerdown', handleWrapperPointerDown, { capture: true });
    wrapper.addEventListener('pointerleave', handleWrapperPointerLeave);
    wrapper.addEventListener('contextmenu', handleWrapperContextMenu, { capture: true });
    wrapper.addEventListener('auxclick', handleWrapperAuxClick, { capture: true });
    window.addEventListener('pointermove', handleWindowPointerMove, { capture: true });
    window.addEventListener('pointerup', handleWindowPointerEnd, { capture: true });
    window.addEventListener('pointercancel', handleWindowPointerEnd, { capture: true });
    window.addEventListener('blur', handleWindowBlur);

    return () => {
      clearHoverLeaveTimer();
      window.removeEventListener('pointerdown', handleWindowPointerDown, { capture: true });
      wrapper.removeEventListener('pointerdown', handleWrapperPointerDown, { capture: true });
      wrapper.removeEventListener('pointerleave', handleWrapperPointerLeave);
      wrapper.removeEventListener('contextmenu', handleWrapperContextMenu, { capture: true });
      wrapper.removeEventListener('auxclick', handleWrapperAuxClick, { capture: true });
      window.removeEventListener('pointermove', handleWindowPointerMove, { capture: true });
      window.removeEventListener('pointerup', handleWindowPointerEnd, { capture: true });
      window.removeEventListener('pointercancel', handleWindowPointerEnd, { capture: true });
      window.removeEventListener('blur', handleWindowBlur);
      resetPanGesture();
    };
  }, [note.id, discardVersion]);

  const buildLiveSceneSnapshot = useCallback((api: ExcalidrawImperativeAPI) => {
    const rawElements = api.getSceneElementsIncludingDeleted();
    const appState = api.getAppState();
    const files = api.getFiles();
    const canvasFingerprint = computeSceneFingerprint(rawElements);
    const liveActiveCount = rawElements.filter((el) => !el.isDeleted).length;

    const openEditor =
      canvasWrapperRef.current?.querySelector<HTMLTextAreaElement>('textarea.excalidraw-wysiwyg') ??
      null;
    const editingId = appState.editingTextElement?.id ?? editingTextElementIdRef.current ?? null;
    const liveTextValue =
      openEditor?.value ??
      (editingId && liveWysiwygDraftTextRef.current?.id === editingId
        ? liveWysiwygDraftTextRef.current.value
        : null);
    const merged =
      editingId && liveTextValue !== null
        ? mergeLiveTextEditorValue(rawElements, editingId, liveTextValue)
        : { elements: rawElements, changed: false };

    const effectiveElements = merged.elements;
    const emittedFingerprint = merged.changed
      ? computeSceneFingerprint(effectiveElements)
      : canvasFingerprint;
    const activeElements = effectiveElements.filter((el) => !el.isDeleted);
    const serializedJson = serializeAsJSON(effectiveElements, appState, files, 'local');
    const version = getComparableSceneVersion(effectiveElements);

    return {
      isLoading: Boolean(appState.isLoading),
      liveActiveCount,
      canvasFingerprint,
      emittedFingerprint,
      serializedJson,
      elementsCount: activeElements.length,
      sceneVersion: version,
      canvasVersion: getComparableSceneVersion(rawElements),
      textWasMerged: merged.changed,
    };
  }, []);

  const getLastObservedActiveCount = useCallback((): number => {
    if (lastObservedCanvasRef.current) {
      return lastObservedCanvasRef.current.activeCount;
    }
    const initElements = initialDataRef.current?.elements;
    if (!initElements) return 0;
    return initElements.filter((el) => !el.isDeleted).length;
  }, []);

  const flushObservedSnapshotOnUnmount = useCallback(
    (targetNoteId: string, hadPendingTimer: boolean) => {
      if (isGuestCollabRef.current) return;
      const observed = lastObservedCanvasRef.current;
      const pendingText = liveWysiwygDraftTextRef.current;
      const base = observed ?? (pendingText ? initialDataRef.current : null);
      if (!base) return;

      const merged = pendingText
        ? mergeLiveTextEditorValue(base.elements, pendingText.id, pendingText.value)
        : { elements: base.elements, changed: false };
      const emittedFingerprint = merged.changed
        ? computeSceneFingerprint(merged.elements)
        : (observed?.fingerprint ?? computeSceneFingerprint(base.elements));

      if (
        !shouldEmitUnmountSnapshot({
          hasObservedSnapshot: Boolean(observed) || merged.changed,
          hadPendingTimer,
          textWasMerged: merged.changed,
          observedFingerprint: emittedFingerprint,
          lastEmittedFingerprint: lastEmittedFingerprintRef.current,
        })
      ) {
        return;
      }

      const activeElements = merged.elements.filter((el) => !el.isDeleted);
      const serializedJson = serializeAsJSON(merged.elements, base.appState, base.files, 'local');
      const version = getComparableSceneVersion(merged.elements);

      if (!merged.changed && observed) {
        lastReportedVersionRef.current = observed.version;
        lastReportedFingerprintRef.current = observed.fingerprint;
      }
      lastEmittedFingerprintRef.current = emittedFingerprint;
      lastKnownSceneJsonRef.current = serializedJson;
      onDraftChangeRef.current({
        noteId: targetNoteId,
        serializedJson,
        elementsCount: activeElements.length,
        sceneVersion: version,
      });
    },
    []
  );

  const flushLiveCanvasNow = useCallback(
    (targetNoteId: string, forceIfPendingTimer: boolean) => {
      if (isGuestCollabRef.current || isUnmountedRef.current) return;
      const api = excalidrawAPIRef.current;
      if (!api) return;
      try {
        const snapshot = buildLiveSceneSnapshot(api);
        if (
          !shouldFlushLiveApiSnapshot({
            isLoading: snapshot.isLoading,
            liveElementsCount: snapshot.liveActiveCount,
            lastObservedElementsCount: getLastObservedActiveCount(),
            lastObservedFingerprint: lastObservedCanvasRef.current?.fingerprint ?? null,
            lastEmittedFingerprint: lastEmittedFingerprintRef.current,
          })
        ) {
          return;
        }
        if (
          forceIfPendingTimer ||
          snapshot.textWasMerged ||
          snapshot.emittedFingerprint !== lastEmittedFingerprintRef.current
        ) {
          if (!snapshot.textWasMerged) {
            lastReportedVersionRef.current = snapshot.canvasVersion;
            lastReportedFingerprintRef.current = snapshot.canvasFingerprint;
          }
          lastEmittedFingerprintRef.current = snapshot.emittedFingerprint;
          lastKnownSceneJsonRef.current = snapshot.serializedJson;
          onDraftChangeRef.current({
            noteId: targetNoteId,
            serializedJson: snapshot.serializedJson,
            elementsCount: snapshot.elementsCount,
            sceneVersion: snapshot.sceneVersion,
          });
        }
      } catch {
        // Canvas API may already be torn down
      }
    },
    [buildLiveSceneSnapshot, getLastObservedActiveCount]
  );

  useEffect(() => {
    const cleanupNoteId = note.id;
    const cleanupDiscardVersion = discardVersion;
    isUnmountedRef.current = false;

    const handleWysiwygInput = (event: Event) => {
      const target = event.target;
      if (
        !(target instanceof HTMLTextAreaElement) ||
        !target.classList.contains('excalidraw-wysiwyg')
      ) {
        return;
      }
      const editingId =
        editingTextElementIdRef.current ??
        excalidrawAPIRef.current?.getAppState().editingTextElement?.id ??
        null;
      if (!editingId) return;
      editingTextElementIdRef.current = editingId;
      liveWysiwygDraftTextRef.current = {
        id: editingId,
        value: target.value,
      };
    };

    const handlePageHideOrUnload = () => {
      const hadPendingTimer = draftSyncTimerRef.current !== null;
      if (draftSyncTimerRef.current) {
        clearTimeout(draftSyncTimerRef.current);
        draftSyncTimerRef.current = null;
      }
      if (latestDiscardVersionRef.current !== cleanupDiscardVersion) return;
      flushLiveCanvasNow(cleanupNoteId, hadPendingTimer);
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        handlePageHideOrUnload();
      }
    };

    const wrapper = canvasWrapperRef.current;
    wrapper?.addEventListener('input', handleWysiwygInput, true);
    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('pagehide', handlePageHideOrUnload);
    window.addEventListener('beforeunload', handlePageHideOrUnload);

    return () => {
      isUnmountedRef.current = true;
      wrapper?.removeEventListener('input', handleWysiwygInput, true);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('pagehide', handlePageHideOrUnload);
      window.removeEventListener('beforeunload', handlePageHideOrUnload);

      const hadPendingTimer = draftSyncTimerRef.current !== null;
      if (draftSyncTimerRef.current) {
        clearTimeout(draftSyncTimerRef.current);
        draftSyncTimerRef.current = null;
      }
      const isDiscarding = latestDiscardVersionRef.current !== cleanupDiscardVersion;
      if (!isDiscarding) {
        // Excalidraw's class componentWillUnmount() replaces this.scene with an
        // empty Scene before React runs passive useEffect cleanups, so never read
        // excalidrawAPIRef.current here.
        flushObservedSnapshotOnUnmount(cleanupNoteId, hadPendingTimer);
      }
      excalidrawAPIRef.current = null;
    };
  }, [note.id, discardVersion, flushLiveCanvasNow, flushObservedSnapshotOnUnmount]);

  useEffect(() => {
    if (!penMenuOpen && spenProbeActive) {
      setSpenProbeActive(false);
    }
  }, [penMenuOpen, spenProbeActive]);

  useEffect(() => {
    if (!penMenuOpen && !moreMenuOpen) return;
    const handlePointerDown = (event: PointerEvent) => {
      if (spenProbeActive) return;
      if (
        toolbarMenusRef.current &&
        !toolbarMenusRef.current.contains(event.target as Node)
      ) {
        setPenMenuOpen(false);
        setMoreMenuOpen(false);
      }
    };
    window.addEventListener('pointerdown', handlePointerDown);
    return () => window.removeEventListener('pointerdown', handlePointerDown);
  }, [penMenuOpen, moreMenuOpen, spenProbeActive]);

  const sourceJson = draft?.serializedJson ?? rawJson;

  const initialData = useMemo(() => {
    const libraryItems = loadSavedLibraryItems();
    const defaultToolType: 'freedraw' | 'hand' = sessionPenDetected ? 'freedraw' : 'hand';
    const defaultActiveTool: AppState['activeTool'] = {
      type: defaultToolType,
      customType: null,
      locked: false,
      lastActiveTool: null,
    };
    try {
      const parsed = JSON.parse(sourceJson);
      const restored = restore(
        {
          elements: parsed.elements ?? [],
          appState: parsed.appState ?? {},
          files: parsed.files ?? {},
        },
        null,
        null
      );
      rememberLegalPadColorFromScene(restored.elements, restored.appState);
      return {
        elements: restored.elements,
        appState: {
          ...restored.appState,
          activeTool: defaultActiveTool,
          currentItemStrokeWidth: penWidthRef.current,
          theme,
        },
        files: restored.files,
        libraryItems,
      };
    } catch {
      return {
        elements: [],
        appState: {
          viewBackgroundColor: '#ffffff',
          activeTool: defaultActiveTool,
          currentItemStrokeWidth: penWidthRef.current,
          theme,
        },
        files: {},
        libraryItems,
      };
    }
    // Re-compute only when switching notes or explicitly discarding edits
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [note.id, discardVersion]);

  useEffect(() => {
    autoSwitchToFreedrawRef.current = !sessionPenDetected;
  }, [note.id, discardVersion]);

  useEffect(() => {
    const nextState = computePageLockState(initialData.elements);
    pageLockStateRef.current = nextState;
    setPageLockState(nextState);
    previousToolBeforeUnlockRef.current = null;
  }, [initialData]);

  const driveSceneVersion = useMemo(() => {
    try {
      const parsed = JSON.parse(rawJson);
      return getComparableSceneVersion(Array.isArray(parsed.elements) ? parsed.elements : []);
    } catch {
      return 0;
    }
  }, [rawJson]);

  const lastReportedVersionRef = useRef<number>(getComparableSceneVersion(initialData.elements));
  if (lastReportedFingerprintRef.current === '') {
    const initFp = computeSceneFingerprint(initialData.elements);
    lastReportedFingerprintRef.current = initFp;
    lastEmittedFingerprintRef.current = initFp;
  }
  const lastKnownSceneJsonRef = useRef<string>(sourceJson);

  initialDataRef.current = initialData;

  useEffect(() => {
    lastKnownSceneJsonRef.current = sourceJson;
    lastReportedVersionRef.current = getComparableSceneVersion(initialData.elements);
    const initFp = computeSceneFingerprint(initialData.elements);
    lastReportedFingerprintRef.current = initFp;
    lastEmittedFingerprintRef.current = initFp;
    isUnmountedRef.current = false;
    lastObservedCanvasRef.current = null;
    editingTextElementIdRef.current = null;
    liveWysiwygDraftTextRef.current = null;
  }, [note.id, discardVersion]);

  useEffect(() => {
    const api = excalidrawAPIRef.current;
    if (!api) return;
    const appState = api.getAppState();
    const liveCanvasFingerprint = computeSceneFingerprint(api.getSceneElementsIncludingDeleted());
    const hasOpenTextEditor = Boolean(
      appState.editingTextElement ||
        canvasWrapperRef.current?.querySelector('textarea.excalidraw-wysiwyg')
    );

    if (
      !shouldApplyRemoteScene({
        hasDraft: Boolean(draft),
        hasPendingDraftFlush:
          draftSyncTimerRef.current !== null || pendingDraftFlushCountRef.current > 0,
        isPointerDown: appState.cursorButton === 'down',
        isEditingText: hasOpenTextEditor,
        rawJson,
        lastKnownSceneJson: lastKnownSceneJsonRef.current,
        liveCanvasFingerprint,
        lastReportedFingerprint: lastReportedFingerprintRef.current,
      })
    ) {
      return;
    }

    try {
      const parsed = JSON.parse(rawJson);
      const restored = restore(
        {
          elements: parsed.elements ?? [],
          appState: parsed.appState ?? {},
          files: parsed.files ?? {},
        },
        null,
        null
      );
      lastKnownSceneJsonRef.current = rawJson;
      const nextVersion = getComparableSceneVersion(restored.elements);
      lastReportedVersionRef.current = nextVersion;
      const nextFp = computeSceneFingerprint(restored.elements);
      lastReportedFingerprintRef.current = nextFp;
      lastEmittedFingerprintRef.current = nextFp;

      const fileList = Object.values(restored.files ?? {});
      if (fileList.length > 0) {
        api.addFiles(fileList);
      }

      const nextLockState = computePageLockState(restored.elements);
      pageLockStateRef.current = nextLockState;
      setPageLockState(nextLockState);

      api.updateScene({
        elements: restored.elements,
        appState: {
          viewBackgroundColor: restored.appState.viewBackgroundColor,
        },
        captureUpdate: CaptureUpdateAction.NEVER,
      });
    } catch {
      // Ignore malformed remote JSON
    }
  }, [note.id, rawJson, draft]);

  const syncCollabSentState = useCallback((elements: readonly ExcalidrawElement[]) => {
    const map = collabSentVersionsRef.current;
    for (const el of elements) {
      map.set(el.id, `${el.version}:${el.versionNonce}`);
    }
  }, []);

  const broadcastLocalChanges = useCallback(
    (elements: readonly ExcalidrawElement[], files: BinaryFiles) => {
      const session = collabSessionRef.current;
      if (!session) return;

      const sentMap = collabSentVersionsRef.current;
      const changed: OrderedExcalidrawElement[] = [];
      for (const el of elements) {
        const key = `${el.version}:${el.versionNonce}`;
        if (sentMap.get(el.id) !== key) {
          sentMap.set(el.id, key);
          changed.push(el as OrderedExcalidrawElement);
        }
      }
      if (changed.length > 0) {
        session.broadcastElements(changed);
      }

      const sentFiles = collabSentFileIdsRef.current;
      for (const file of Object.values(files ?? {})) {
        if (!sentFiles.has(file.id)) {
          sentFiles.add(file.id);
          session.broadcastFile(file);
        }
      }
    },
    []
  );

  const syncCollaboratorsFromParticipants = useCallback((participants: CollabParticipant[]) => {
    const activeRemoteIds = new Set<string>();
    const map = collaboratorsRef.current;

    for (const p of participants) {
      if (p.isSelf) continue;
      activeRemoteIds.add(p.id);
      const existing = map.get(p.id as SocketId);
      map.set(p.id as SocketId, {
        ...existing,
        socketId: p.id as SocketId,
        id: p.id,
        username: p.username,
        color: p.color,
      });
    }

    for (const socketId of Array.from(map.keys())) {
      if (!activeRemoteIds.has(socketId)) {
        map.delete(socketId);
      }
    }

    const currentApi = excalidrawAPIRef.current;
    if (!currentApi) return;

    const currentFollowId = collabFollowingIdRef.current;
    if (currentFollowId && !activeRemoteIds.has(currentFollowId)) {
      collabFollowingIdRef.current = null;
      setCollabFollowingId(null);
      currentApi.updateScene({
        collaborators: new Map(map),
        appState: { userToFollow: null },
        captureUpdate: CaptureUpdateAction.NEVER,
      });
      return;
    }

    if (currentFollowId) {
      const target = participants.find((p) => p.id === currentFollowId);
      if (target) {
        const currentFollowState = currentApi.getAppState().userToFollow;
        if (currentFollowState && currentFollowState.username !== target.username) {
          currentApi.updateScene({
            collaborators: new Map(map),
            appState: {
              userToFollow: { socketId: target.id as SocketId, username: target.username },
            },
            captureUpdate: CaptureUpdateAction.NEVER,
          });
          return;
        }
      }
    }

    currentApi.updateScene({
      collaborators: new Map(map),
      captureUpdate: CaptureUpdateAction.NEVER,
    });
  }, []);

  const stopCollabSession = useCallback(
    (notifyGuestLeave = false) => {
      if (collabBroadcastTimerRef.current) {
        clearTimeout(collabBroadcastTimerRef.current);
        collabBroadcastTimerRef.current = null;
      }
      if (viewportBroadcastTimerRef.current) {
        clearTimeout(viewportBroadcastTimerRef.current);
        viewportBroadcastTimerRef.current = null;
      }
      if (applyingViewportResetTimerRef.current) {
        clearTimeout(applyingViewportResetTimerRef.current);
        applyingViewportResetTimerRef.current = null;
      }
      isApplyingRemoteViewportRef.current = false;

      const existing = collabSessionRef.current;
      collabSessionRef.current = null;
      if (existing) {
        existing.destroy();
      }
      collaboratorsRef.current.clear();
      collabParticipantsRef.current = [];
      collabSentVersionsRef.current.clear();
      collabSentFileIdsRef.current.clear();
      pendingGuestInitRef.current = null;
      collabFollowingIdRef.current = null;

      const api = excalidrawAPIRef.current;
      if (api) {
        try {
          api.updateScene({
            collaborators: new Map(),
            appState: { userToFollow: null },
            captureUpdate: CaptureUpdateAction.NEVER,
          });
        } catch {
          // Ignore if unmounted
        }
      }

      setCollabActive(false);
      setCollabRole(null);
      setCollabStatus('idle');
      setCollabError(null);
      setCollabShareUrl(null);
      setCollabParticipants([]);
      setCollabFollowingId(null);
      setCollabFollowedByIds([]);

      if (notifyGuestLeave && isGuestCollabRef.current) {
        onLeaveGuestCollabRef.current?.();
      }
    },
    []
  );

  const startCollabSession = useCallback(
    (params: { role: CollabRole; roomId: string; keyString: string }) => {
      stopCollabSession(false);

      const cleanName = collabDisplayName.trim() || getSavedCollabDisplayName(userEmail);
      if (params.role === 'host' || hasSavedCollabDisplayName()) {
        saveCollabDisplayName(cleanName);
      }
      setCollabDisplayName(cleanName);

      const color = pickCollaboratorColor(cleanName);
      const shareUrl = buildCollabShareUrl(params.roomId, params.keyString);

      setCollabActive(true);
      setCollabRole(params.role);
      setCollabStatus('connecting');
      setCollabError(null);
      setCollabShareUrl(shareUrl);

      if (params.role === 'guest' && !hasSavedCollabDisplayName()) {
        setGuestNameDraft('');
        setGuestNamePromptOpen(true);
      }

      const api = excalidrawAPIRef.current;
      if (api && params.role === 'host') {
        syncCollabSentState(api.getSceneElementsIncludingDeleted());
        for (const fileId of Object.keys(api.getFiles() ?? {})) {
          collabSentFileIdsRef.current.add(fileId);
        }
      }

      const session = new PeerCollabSession({
        role: params.role,
        roomId: params.roomId,
        keyString: params.keyString,
        username: cleanName,
        color,
        callbacks: {
          onStatusChange: (status, errMsg) => {
            if (collabSessionRef.current !== session) return;
            setCollabStatus(status);
            setCollabError(errMsg ?? null);
          },
          onParticipantsChange: (participants) => {
            if (collabSessionRef.current !== session) return;
            collabParticipantsRef.current = participants;
            setCollabParticipants(participants);
            syncCollaboratorsFromParticipants(participants);
          },
          onFollowedByChange: (followerIds) => {
            if (collabSessionRef.current !== session) return;
            setCollabFollowedByIds(followerIds);
          },
          getSelfViewport: () => {
            const currentApi = excalidrawAPIRef.current;
            if (!currentApi) return null;
            const appState = currentApi.getAppState();
            return {
              scrollX: appState.scrollX,
              scrollY: appState.scrollY,
              zoom: appState.zoom.value,
            };
          },
          onRemoteViewport: (senderId, viewport: CollabViewportPayload) => {
            if (collabSessionRef.current !== session) return;
            if (collabFollowingIdRef.current !== senderId) return;
            const currentApi = excalidrawAPIRef.current;
            if (!currentApi) return;
            if (
              !Number.isFinite(viewport.scrollX) ||
              !Number.isFinite(viewport.scrollY) ||
              !Number.isFinite(viewport.zoom) ||
              viewport.zoom <= 0
            ) {
              return;
            }
            isApplyingRemoteViewportRef.current = true;
            if (applyingViewportResetTimerRef.current) {
              clearTimeout(applyingViewportResetTimerRef.current);
            }
            currentApi.updateScene({
              appState: {
                scrollX: viewport.scrollX,
                scrollY: viewport.scrollY,
                zoom: { value: viewport.zoom as AppState['zoom']['value'] },
              },
              captureUpdate: CaptureUpdateAction.NEVER,
            });
            applyingViewportResetTimerRef.current = setTimeout(() => {
              isApplyingRemoteViewportRef.current = false;
              applyingViewportResetTimerRef.current = null;
            }, 80);
          },
          getHostSnapshot: () => {
            const currentApi = excalidrawAPIRef.current;
            if (!currentApi) return null;
            const appState = currentApi.getAppState();
            return {
              noteName: noteNameRef.current,
              viewBackgroundColor: appState.viewBackgroundColor || '#ffffff',
              elements: currentApi.getSceneElementsIncludingDeleted() as readonly OrderedExcalidrawElement[],
              files: currentApi.getFiles(),
              scrollX: appState.scrollX,
              scrollY: appState.scrollY,
              zoom: appState.zoom.value,
            };
          },
          onInitReceived: (snapshot) => {
            if (collabSessionRef.current !== session) return;
            onGuestNoteNameChangeRef.current?.(snapshot.noteName);
            const restoredElements = restoreElements(snapshot.elements, null, {
              repairBindings: true,
            });
            syncCollabSentState(restoredElements);
            const currentApi = excalidrawAPIRef.current;
            if (!currentApi) {
              pendingGuestInitRef.current = {
                elements: restoredElements,
                viewBackgroundColor: snapshot.viewBackgroundColor,
                noteName: snapshot.noteName,
                scrollX: snapshot.scrollX,
                scrollY: snapshot.scrollY,
                zoom: snapshot.zoom,
              };
              return;
            }
            const currentAppState = currentApi.getAppState();
            const nextScrollX =
              typeof snapshot.scrollX === 'number' && typeof snapshot.scrollY === 'number'
                ? snapshot.scrollX
                : currentAppState.scrollX;
            const nextScrollY =
              typeof snapshot.scrollX === 'number' && typeof snapshot.scrollY === 'number'
                ? snapshot.scrollY
                : currentAppState.scrollY;
            const nextZoom =
              typeof snapshot.zoom === 'number' && Number.isFinite(snapshot.zoom) && snapshot.zoom > 0
                ? { value: snapshot.zoom as AppState['zoom']['value'] }
                : currentAppState.zoom;
            currentApi.updateScene({
              elements: restoredElements,
              appState: {
                viewBackgroundColor: snapshot.viewBackgroundColor,
                scrollX: nextScrollX,
                scrollY: nextScrollY,
                zoom: nextZoom,
              },
              captureUpdate: CaptureUpdateAction.NEVER,
            });
            lastReportedVersionRef.current = getComparableSceneVersion(restoredElements);
            lastReportedFingerprintRef.current = computeSceneFingerprint(restoredElements);
          },
          onRemoteElements: (remoteElements) => {
            if (collabSessionRef.current !== session) return;
            const currentApi = excalidrawAPIRef.current;
            if (!currentApi) return;

            syncCollabSentState(remoteElements);
            const localElements =
              currentApi.getSceneElementsIncludingDeleted() as readonly OrderedExcalidrawElement[];
            const appState = currentApi.getAppState();
            const reconciled = reconcileElements(
              localElements,
              remoteElements as unknown as readonly RemoteExcalidrawElement[],
              appState
            );
            syncCollabSentState(reconciled);

            const nextVersion = getComparableSceneVersion(reconciled);
            lastReportedVersionRef.current = nextVersion;
            lastReportedFingerprintRef.current = computeSceneFingerprint(reconciled);

            currentApi.updateScene({
              elements: reconciled,
              captureUpdate: CaptureUpdateAction.NEVER,
            });

            if (!isGuestCollabRef.current) {
              const targetNoteId = noteIdRef.current;
              const files = currentApi.getFiles();
              const activeCount = reconciled.filter((el) => !el.isDeleted).length;
              const serializedJson = serializeAsJSON(reconciled, appState, files, 'local');
              lastKnownSceneJsonRef.current = serializedJson;
              pendingDraftFlushCountRef.current += 1;
              queueMicrotask(() => {
                try {
                  onDraftChangeRef.current({
                    noteId: targetNoteId,
                    serializedJson,
                    elementsCount: activeCount,
                    sceneVersion: nextVersion,
                  });
                } finally {
                  pendingDraftFlushCountRef.current = Math.max(
                    0,
                    pendingDraftFlushCountRef.current - 1
                  );
                }
              });
            }
          },
          onRemoteFile: (file: BinaryFileData) => {
            if (collabSessionRef.current !== session) return;
            collabSentFileIdsRef.current.add(file.id);
            const currentApi = excalidrawAPIRef.current;
            if (currentApi) {
              currentApi.addFiles([file]);
            }
          },
          onRemotePointer: (senderId, pointer) => {
            if (collabSessionRef.current !== session) return;
            const currentApi = excalidrawAPIRef.current;
            if (!currentApi) return;

            const participant = collabParticipantsRef.current.find((p) => p.id === senderId);
            const existing = collaboratorsRef.current.get(senderId as SocketId);
            collaboratorsRef.current.set(senderId as SocketId, {
              ...existing,
              socketId: senderId as SocketId,
              id: senderId,
              username: participant?.username ?? existing?.username ?? 'Guest',
              color: participant?.color ?? existing?.color ?? { background: '#EEF2FF', stroke: '#4F46E5' },
              pointer: {
                x: pointer.x,
                y: pointer.y,
                tool: pointer.tool,
              },
              button: pointer.button,
              selectedElementIds: pointer.selectedElementIds,
            });
            currentApi.updateScene({
              collaborators: new Map(collaboratorsRef.current),
              captureUpdate: CaptureUpdateAction.NEVER,
            });
          },
          onPeerLeft: (peerId) => {
            if (collabSessionRef.current !== session) return;
            const currentApi = excalidrawAPIRef.current;
            const removed = collaboratorsRef.current.delete(peerId as SocketId);
            const wasFollowing = collabFollowingIdRef.current === peerId;
            if (wasFollowing) {
              collabFollowingIdRef.current = null;
              setCollabFollowingId(null);
            }
            if ((removed || wasFollowing) && currentApi) {
              currentApi.updateScene({
                collaborators: new Map(collaboratorsRef.current),
                ...(wasFollowing ? { appState: { userToFollow: null } } : {}),
                captureUpdate: CaptureUpdateAction.NEVER,
              });
            }
          },
        },
      });

      collabSessionRef.current = session;
      void session.start();
    },
    [collabDisplayName, stopCollabSession, syncCollaboratorsFromParticipants, syncCollabSentState, userEmail]
  );

  const handleUpdateCollabDisplayName = useCallback((nextName: string) => {
    const clean = nextName.trim().slice(0, 32);
    if (!clean) return;
    saveCollabDisplayName(clean);
    setCollabDisplayName(clean);
    setGuestNamePromptOpen(false);
    const color = pickCollaboratorColor(clean);
    collabSessionRef.current?.updateProfile(clean, color);
  }, []);

  const handleToggleFollowParticipant = useCallback((participant: CollabParticipant) => {
    const currentApi = excalidrawAPIRef.current;
    if (!currentApi) return;
    const isAlreadyFollowing = collabFollowingIdRef.current === participant.id;
    currentApi.updateScene({
      appState: {
        userToFollow: isAlreadyFollowing
          ? null
          : { socketId: participant.id as SocketId, username: participant.username },
      },
      captureUpdate: CaptureUpdateAction.NEVER,
    });
  }, []);

  const handleStartHosting = useCallback(() => {
    const roomId = generateRoomId();
    const keyString = generateRoomKeyString();
    startCollabSession({ role: 'host', roomId, keyString });
  }, [startCollabSession]);

  const handlePointerUpdate = useCallback(
    (payload: {
      pointer: { x: number; y: number; tool: 'pointer' | 'laser' };
      button: 'down' | 'up';
    }) => {
      const session = collabSessionRef.current;
      if (!session) return;
      const now = Date.now();
      if (now - lastPointerBroadcastAtRef.current < 45 && payload.button === 'up') {
        return;
      }
      lastPointerBroadcastAtRef.current = now;
      const api = excalidrawAPIRef.current;
      const selectedElementIds = api?.getAppState().selectedElementIds ?? {};
      session.broadcastPointer({
        x: payload.pointer.x,
        y: payload.pointer.y,
        tool: payload.pointer.tool,
        button: payload.button,
        selectedElementIds,
      });
    },
    []
  );

  useEffect(() => {
    if (!LIVE_SHARING_ENABLED || !guestInvite) return;
    startCollabSession({
      role: 'guest',
      roomId: guestInvite.roomId,
      keyString: guestInvite.keyString,
    });
    return () => {
      stopCollabSession(false);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [guestInvite?.roomId, guestInvite?.keyString]);

  useEffect(() => {
    return () => {
      stopCollabSession(false);
    };
  }, [note.id, stopCollabSession]);

  const isDirty = !isGuestCollab && Boolean(draft && draft.sceneVersion !== driveSceneVersion);

  const handleExcalidrawAPI = useCallback(
    (api: ExcalidrawImperativeAPI) => {
      for (const unsub of apiUnsubscribersRef.current) {
        try {
          unsub();
        } catch {
          // Ignore unsubscribe errors
        }
      }
      apiUnsubscribersRef.current = [];
      excalidrawAPIRef.current = api;

      const unsubFollow = api.onUserFollow((payload) => {
        if (payload.action === 'FOLLOW') {
          const targetId = payload.userToFollow.socketId;
          collabFollowingIdRef.current = targetId;
          setCollabFollowingId(targetId);
          collabSessionRef.current?.setFollowing(targetId);
        } else {
          if (collabFollowingIdRef.current === payload.userToFollow.socketId) {
            collabFollowingIdRef.current = null;
            setCollabFollowingId(null);
            collabSessionRef.current?.setFollowing(null);
          }
        }
      });

      const unsubScroll = api.onScrollChange((scrollX, scrollY, zoom) => {
        if (isApplyingRemoteViewportRef.current) return;
        const session = collabSessionRef.current;
        if (!session || !session.hasFollowers()) return;
        const now = Date.now();
        const payload: CollabViewportPayload = { scrollX, scrollY, zoom: zoom.value };
        if (now - lastViewportBroadcastAtRef.current >= 60) {
          lastViewportBroadcastAtRef.current = now;
          session.broadcastViewport(payload);
        } else if (!viewportBroadcastTimerRef.current) {
          viewportBroadcastTimerRef.current = setTimeout(() => {
            viewportBroadcastTimerRef.current = null;
            const liveSession = collabSessionRef.current;
            const liveApi = excalidrawAPIRef.current;
            if (!liveSession || !liveApi || !liveSession.hasFollowers()) return;
            lastViewportBroadcastAtRef.current = Date.now();
            const appState = liveApi.getAppState();
            liveSession.broadcastViewport({
              scrollX: appState.scrollX,
              scrollY: appState.scrollY,
              zoom: appState.zoom.value,
            });
          }, 60);
        }
      });

      apiUnsubscribersRef.current.push(unsubFollow, unsubScroll);

      if (pendingGuestInitRef.current) {
        const snapshot = pendingGuestInitRef.current;
        pendingGuestInitRef.current = null;
        const currentAppState = api.getAppState();
        const hasScroll =
          typeof snapshot.scrollX === 'number' && typeof snapshot.scrollY === 'number';
        const hasZoom =
          typeof snapshot.zoom === 'number' && Number.isFinite(snapshot.zoom) && snapshot.zoom > 0;
        api.updateScene({
          elements: snapshot.elements,
          appState: {
            viewBackgroundColor: snapshot.viewBackgroundColor,
            scrollX: hasScroll ? snapshot.scrollX! : currentAppState.scrollX,
            scrollY: hasScroll ? snapshot.scrollY! : currentAppState.scrollY,
            zoom: hasZoom
              ? { value: snapshot.zoom as AppState['zoom']['value'] }
              : currentAppState.zoom,
          },
          captureUpdate: CaptureUpdateAction.NEVER,
        });
        lastReportedVersionRef.current = getComparableSceneVersion(snapshot.elements);
        lastReportedFingerprintRef.current = computeSceneFingerprint(snapshot.elements);
      }

      if (collabParticipantsRef.current.length > 0) {
        syncCollaboratorsFromParticipants(collabParticipantsRef.current);
      }

      window.requestAnimationFrame(() => syncDesktopStylePanelPresence());
    },
    [syncCollaboratorsFromParticipants, syncDesktopStylePanelPresence]
  );

  useEffect(() => {
    return () => {
      for (const unsub of apiUnsubscribersRef.current) {
        try {
          unsub();
        } catch {
          // Ignore unsubscribe errors
        }
      }
      apiUnsubscribersRef.current = [];
    };
  }, []);

  const applyPenWidth = useCallback((nextValue: number) => {
    const nextWidth = clampPenWidth(nextValue);
    penWidthRef.current = nextWidth;
    setPenWidth(nextWidth);

    const api = excalidrawAPIRef.current;
    if (!api) return;

    const appState = api.getAppState();
    const selectedIds = appState.selectedElementIds ?? {};
    const allElements = api.getSceneElementsIncludingDeleted();
    const hasSelectedFreedraw = allElements.some(
      (el) => !el.isDeleted && selectedIds[el.id] && el.type === 'freedraw'
    );

    if (hasSelectedFreedraw) {
      const updatedElements = allElements.map((el) =>
        !el.isDeleted && selectedIds[el.id] && el.type === 'freedraw'
          ? newElementWith(el, { strokeWidth: nextWidth })
          : el
      );
      api.updateScene({
        elements: updatedElements,
        appState: { currentItemStrokeWidth: nextWidth },
        captureUpdate: CaptureUpdateAction.IMMEDIATELY,
      });
    } else {
      api.updateScene({
        appState: { currentItemStrokeWidth: nextWidth },
      });
    }
  }, []);

  const handleActivatePenTool = useCallback(() => {
    const api = excalidrawAPIRef.current;
    if (api) {
      api.setActiveTool({ type: 'freedraw' });
      api.updateScene({
        appState: { currentItemStrokeWidth: penWidthRef.current },
      });
    }
    setPenMenuOpen(false);
  }, []);

  const handleAppendPage = useCallback(() => {
    const api = excalidrawAPIRef.current;
    if (!api) return;

    const allElements = api.getSceneElementsIncludingDeleted();
    const activeElements = allElements.filter((el) => !el.isDeleted);
    const appState = api.getAppState();
    const zoom = appState.zoom?.value || 1;

    let sheetX = 60;
    let sheetWidth = 960;
    let sheetHeight = 1240;
    let sheetStrokeColor: string | undefined;
    let ruledLineColor: string | undefined;
    let maxBottom = 0;

    for (const el of activeElements) {
      const bottom = getElementBottomY(el);
      if (bottom > maxBottom) {
        maxBottom = bottom;
      }
      if (el.type === 'rectangle' && el.width >= 500 && el.height >= 600) {
        sheetX = el.x;
        sheetWidth = el.width;
        sheetHeight = el.height;
        if (el.strokeColor && el.strokeColor !== 'transparent') {
          sheetStrokeColor = el.strokeColor;
        }
      } else if (
        el.type === 'line' &&
        el.height === 0 &&
        el.width >= 400 &&
        el.strokeColor &&
        el.strokeColor !== '#94a3b8'
      ) {
        ruledLineColor = el.strokeColor;
      }
    }

    const detectedPageColor =
      rememberLegalPadColorFromScene(activeElements, appState) ??
      detectLegalPadColorFromScene(activeElements, appState);
    const pageBackgroundColor =
      detectedPageColor && isLightNonWhitePaperColor(detectedPageColor)
        ? detectedPageColor
        : getPreferredLegalPadColor();

    const hasMarginSheet = activeElements.some(
      (el) => el.type === 'line' && el.strokeColor === '#fca5a5'
    );
    const shouldLockNewPage = pageLockStateRef.current !== 'unlocked';
    const nextY = activeElements.length > 0 ? Math.ceil(maxBottom + 64) : 40;
    const newPageElements = createRuledPageElements({
      x: sheetX,
      y: nextY,
      width: sheetWidth,
      height: sheetHeight,
      backgroundColor: pageBackgroundColor,
      strokeColor: sheetStrokeColor,
      ruledLineColor,
      includeMargin: hasMarginSheet,
      locked: shouldLockNewPage,
    });

    const pageLeftScreen = (sheetX + appState.scrollX) * zoom;
    const pageRightScreen = (sheetX + sheetWidth + appState.scrollX) * zoom;
    const needsHorizontalAlign = pageRightScreen < 80 || pageLeftScreen > appState.width - 80;

    const nextScrollX = needsHorizontalAlign
      ? appState.width / zoom > sheetWidth
        ? (appState.width / zoom - sheetWidth) / 2 - sheetX
        : 48 / zoom - sheetX
      : appState.scrollX;

    const nextElements = [...allElements, ...newPageElements];
    const nextLockState = computePageLockState(nextElements);
    pageLockStateRef.current = nextLockState;
    setPageLockState(nextLockState);

    api.updateScene({
      elements: nextElements,
      appState: {
        scrollX: nextScrollX,
        scrollY: 48 / zoom - nextY,
      },
      captureUpdate: CaptureUpdateAction.IMMEDIATELY,
    });
  }, []);

  const handleTogglePagesLock = useCallback(() => {
    const api = excalidrawAPIRef.current;
    if (!api) return;

    const allElements = api.getSceneElementsIncludingDeleted();
    const currentState = computePageLockState(allElements);
    if (currentState === 'none') return;

    const shouldLock = currentState === 'unlocked';
    const updatedElements = toggleTemplateElementsLock(allElements, shouldLock);
    const nextState: PageLockState = shouldLock ? 'locked' : 'unlocked';
    pageLockStateRef.current = nextState;
    setPageLockState(nextState);

    if (shouldLock) {
      api.updateScene({
        elements: updatedElements,
        appState: { selectedElementIds: {} },
        captureUpdate: CaptureUpdateAction.IMMEDIATELY,
      });
      const prevTool = previousToolBeforeUnlockRef.current;
      previousToolBeforeUnlockRef.current = null;
      if (prevTool && prevTool !== 'selection' && prevTool !== 'custom') {
        api.setActiveTool({ type: prevTool });
      }
    } else {
      const currentTool = api.getAppState().activeTool.type;
      if (currentTool !== 'selection') {
        previousToolBeforeUnlockRef.current = currentTool;
      }
      api.updateScene({
        elements: updatedElements,
        captureUpdate: CaptureUpdateAction.IMMEDIATELY,
      });
      api.setActiveTool({ type: 'selection' });
    }
  }, []);

  const handleImportMediaIntoNote = useCallback(async (fileList: FileList) => {
    const api = excalidrawAPIRef.current;
    if (!api || fileList.length === 0) return;

    setIsImportingMedia(true);
    setMediaImportError(null);
    setImportProgressLabel('Importing...');

    try {
      const allElements = api.getSceneElementsIncludingDeleted();
      const activeElements = allElements.filter((el) => !el.isDeleted);
      const appState = api.getAppState();
      const zoom = appState.zoom?.value || 1;

      let sheetX = 60;
      let targetWidth = 1280;
      let maxBottom = 0;

      for (const el of activeElements) {
        const bottom = getElementBottomY(el);
        if (bottom > maxBottom) {
          maxBottom = bottom;
        }
        if ((el.type === 'rectangle' || el.type === 'image') && el.width >= 500 && el.height >= 400) {
          sheetX = el.x;
          targetWidth = Math.min(1600, Math.max(960, el.width));
        }
      }

      const startY = activeElements.length > 0 ? Math.ceil(maxBottom + 64) : 40;
      const shouldLock = pageLockStateRef.current !== 'unlocked';

      const imported = await buildImportedMediaPages(fileList, {
        startX: sheetX,
        startY,
        targetWidth,
        locked: shouldLock,
        onProgress: (done, total) => {
          if (total > 1) {
            setImportProgressLabel(`Importing ${done}/${total}...`);
          }
        },
      });

      if (imported.filesList.length > 0) {
        api.addFiles(imported.filesList);
      }

      const nextElements = [...allElements, ...imported.elements];
      const nextLockState = computePageLockState(nextElements);
      pageLockStateRef.current = nextLockState;
      setPageLockState(nextLockState);

      const pageLeftScreen = (sheetX + appState.scrollX) * zoom;
      const pageRightScreen = (sheetX + targetWidth + appState.scrollX) * zoom;
      const needsHorizontalAlign = pageRightScreen < 80 || pageLeftScreen > appState.width - 80;

      const nextScrollX = needsHorizontalAlign
        ? appState.width / zoom > targetWidth
          ? (appState.width / zoom - targetWidth) / 2 - sheetX
          : 48 / zoom - sheetX
        : appState.scrollX;

      api.updateScene({
        elements: nextElements,
        appState: {
          scrollX: nextScrollX,
          scrollY: 48 / zoom - startY,
        },
        captureUpdate: CaptureUpdateAction.IMMEDIATELY,
      });
    } catch (err) {
      setMediaImportError(
        err instanceof Error ? err.message : 'Could not import the selected PDF or image.'
      );
    } finally {
      setIsImportingMedia(false);
      setImportProgressLabel(null);
    }
  }, []);

  const flushDraftSnapshot = useCallback(
    (
      targetNoteId: string,
      elements: readonly ExcalidrawElement[],
      appState: AppState,
      files: BinaryFiles,
      version: number,
      fingerprint: string
    ) => {
      if (draftSyncTimerRef.current) {
        clearTimeout(draftSyncTimerRef.current);
        draftSyncTimerRef.current = null;
      }
      rememberLegalPadColorFromScene(elements, appState);
      lastReportedVersionRef.current = version;
      lastReportedFingerprintRef.current = fingerprint;
      const activeElements = elements.filter((el) => !el.isDeleted);
      const serializedJson = serializeAsJSON(elements, appState, files, 'local');
      lastKnownSceneJsonRef.current = serializedJson;
      pendingDraftFlushCountRef.current += 1;
      queueMicrotask(() => {
        try {
          if (noteIdRef.current === targetNoteId) {
            lastEmittedFingerprintRef.current = fingerprint;
          }
          onDraftChangeRef.current({
            noteId: targetNoteId,
            serializedJson,
            elementsCount: activeElements.length,
            sceneVersion: version,
          });
        } finally {
          pendingDraftFlushCountRef.current = Math.max(0, pendingDraftFlushCountRef.current - 1);
        }
      });
    },
    []
  );

  const handleCanvasChange = useCallback(
    (elements: readonly ExcalidrawElement[], appState: AppState, files: BinaryFiles) => {
      if (
        shouldIgnoreCanvasChange({
          isLoading: appState.isLoading,
          isUnmounted: isUnmountedRef.current,
        })
      ) {
        return;
      }

      syncDesktopStylePanelPresence();
      if (autoSwitchToFreedrawRef.current && appState.activeTool.type !== 'hand') {
        autoSwitchToFreedrawRef.current = false;
      }
      if (
        typeof appState.currentItemStrokeWidth === 'number' &&
        Math.abs(appState.currentItemStrokeWidth - penWidthRef.current) > 0.001
      ) {
        const externalWidth = clampPenWidth(appState.currentItemStrokeWidth);
        penWidthRef.current = externalWidth;
        queueMicrotask(() => {
          setPenWidth(externalWidth);
        });
      }

      const nextLockState = computePageLockState(elements);
      if (nextLockState !== pageLockStateRef.current) {
        pageLockStateRef.current = nextLockState;
        queueMicrotask(() => {
          setPageLockState(nextLockState);
        });
      }

      const nextEditingTextId = appState.editingTextElement?.id ?? null;
      editingTextElementIdRef.current = nextEditingTextId;
      if (!nextEditingTextId) {
        liveWysiwygDraftTextRef.current = null;
      }

      const fingerprint = computeSceneFingerprint(elements);
      const version = getComparableSceneVersion(elements);
      lastObservedCanvasRef.current = {
        elements,
        appState,
        files,
        fingerprint,
        version,
        activeCount: elements.filter((el) => !el.isDeleted).length,
      };
      if (fingerprint === lastReportedFingerprintRef.current) {
        return;
      }

      const targetNoteId = noteIdRef.current;

      // Live collaboration delta broadcast (throttled while drawing)
      if (collabSessionRef.current) {
        if (appState.cursorButton === 'down') {
          if (!collabBroadcastTimerRef.current) {
            collabBroadcastTimerRef.current = setTimeout(() => {
              collabBroadcastTimerRef.current = null;
              const liveApi = excalidrawAPIRef.current;
              if (!liveApi) return;
              broadcastLocalChanges(
                liveApi.getSceneElementsIncludingDeleted(),
                liveApi.getFiles()
              );
            }, 60);
          }
        } else {
          if (collabBroadcastTimerRef.current) {
            clearTimeout(collabBroadcastTimerRef.current);
            collabBroadcastTimerRef.current = null;
          }
          broadcastLocalChanges(elements, files);
        }
      }

      if (isGuestCollabRef.current) {
        lastReportedVersionRef.current = version;
        lastReportedFingerprintRef.current = fingerprint;
        return;
      }

      // Defer JSON serialization and React parent updates while a pen/pointer stroke is actively moving
      if (appState.cursorButton === 'down') {
        if (draftSyncTimerRef.current) {
          clearTimeout(draftSyncTimerRef.current);
        }
        draftSyncTimerRef.current = setTimeout(() => {
          draftSyncTimerRef.current = null;
          const api = excalidrawAPIRef.current;
          if (!api || noteIdRef.current !== targetNoteId) return;
          const liveElements = api.getSceneElementsIncludingDeleted();
          const liveFingerprint = computeSceneFingerprint(liveElements);
          if (liveFingerprint === lastReportedFingerprintRef.current) return;
          const liveVersion = getComparableSceneVersion(liveElements);
          flushDraftSnapshot(
            targetNoteId,
            liveElements,
            api.getAppState(),
            api.getFiles(),
            liveVersion,
            liveFingerprint
          );
        }, 250);
        return;
      }

      flushDraftSnapshot(targetNoteId, elements, appState, files, version, fingerprint);
    },
    [broadcastLocalChanges, flushDraftSnapshot, syncDesktopStylePanelPresence]
  );

  const uiOptions = useMemo(
    () => ({
      canvasActions: {
        saveToActiveFile: false,
        loadScene: false,
        toggleTheme: false,
      },
    }),
    []
  );

  const excalidrawChildren = useMemo(
    () => (
      <>
        <MainMenu>
          {LIVE_SHARING_ENABLED && (
            <MainMenu.DefaultItems.LiveCollaborationTrigger
              isCollaborating={collabActive}
              onSelect={() => setCollabModalOpen(true)}
            />
          )}
          <MainMenu.DefaultItems.CommandPalette />
          <MainMenu.DefaultItems.SearchMenu />
          <MainMenu.Separator />
          <MainMenu.DefaultItems.ClearCanvas />
          <MainMenu.DefaultItems.ChangeCanvasBackground />
          <MainMenu.DefaultItems.Export />
          <MainMenu.DefaultItems.SaveAsImage />
          <MainMenu.DefaultItems.Help />
        </MainMenu>
        <WelcomeScreen>
          <WelcomeScreen.Hints.ToolbarHint />
          <WelcomeScreen.Hints.MenuHint />
        </WelcomeScreen>
      </>
    ),
    [collabActive]
  );

  const triggerSave = useCallback(() => {
    if (draftSyncTimerRef.current) {
      clearTimeout(draftSyncTimerRef.current);
      draftSyncTimerRef.current = null;
    }
    const api = excalidrawAPIRef.current;
    if (!api || isUnmountedRef.current) {
      if (draft) {
        lastReportedVersionRef.current = draft.sceneVersion;
        onSaveNowRef.current(draft.serializedJson, draft.elementsCount, draft.sceneVersion);
      }
      return;
    }
    const snapshot = buildLiveSceneSnapshot(api);
    if (
      !shouldFlushLiveApiSnapshot({
        isLoading: snapshot.isLoading,
        liveElementsCount: snapshot.liveActiveCount,
        lastObservedElementsCount: getLastObservedActiveCount(),
        lastObservedFingerprint: lastObservedCanvasRef.current?.fingerprint ?? null,
        lastEmittedFingerprint: lastEmittedFingerprintRef.current,
      })
    ) {
      if (draft) {
        lastReportedVersionRef.current = draft.sceneVersion;
        onSaveNowRef.current(draft.serializedJson, draft.elementsCount, draft.sceneVersion);
      }
      return;
    }
    if (!snapshot.textWasMerged) {
      lastReportedVersionRef.current = snapshot.canvasVersion;
      lastReportedFingerprintRef.current = snapshot.canvasFingerprint;
    }
    lastEmittedFingerprintRef.current = snapshot.emittedFingerprint;
    lastKnownSceneJsonRef.current = snapshot.serializedJson;
    onSaveNowRef.current(snapshot.serializedJson, snapshot.elementsCount, snapshot.sceneVersion);
  }, [buildLiveSceneSnapshot, draft, getLastObservedActiveCount]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
        if (isGuestCollabRef.current) return;
        e.preventDefault();
        triggerSave();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [triggerSave]);

  const handleExport = async (format: 'png' | 'svg' | 'excalidraw') => {
    setMoreMenuOpen(false);
    const api = excalidrawAPIRef.current;
    if (!api) return;
    const elements = api.getSceneElements();
    const appState = api.getAppState();
    const files = api.getFiles();
    const safeName = note.displayName.replace(/[^\w\- ]+/g, '_') || 'note';

    if (format === 'excalidraw') {
      const json = serializeAsJSON(elements, appState, files, 'local');
      const blob = new Blob([json], { type: 'application/json' });
      downloadBlob(blob, `${safeName}.excalidraw`);
      return;
    }

    if (format === 'svg') {
      const svg = await exportToSvg({ elements, appState, files });
      const svgText = new XMLSerializer().serializeToString(svg);
      const blob = new Blob([svgText], { type: 'image/svg+xml' });
      downloadBlob(blob, `${safeName}.svg`);
      return;
    }

    const blob = await exportToBlob({
      elements,
      appState,
      files,
      mimeType: 'image/png',
    });
    downloadBlob(blob, `${safeName}.png`);
  };

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col">
      <div className="relative z-20 flex h-11 shrink-0 flex-nowrap items-center justify-between gap-2 border-b border-slate-200 bg-white px-3 sm:px-4 dark:border-slate-800 dark:bg-slate-900">
        <div className="flex min-w-0 items-center gap-1.5 sm:gap-2">
          {pageLockState !== 'none' && (
            <button
              type="button"
              onClick={handleTogglePagesLock}
              aria-pressed={pageLockState === 'unlocked'}
              title={
                pageLockState === 'unlocked'
                  ? 'Pages and template elements are unlocked for dragging — tap to lock them back down'
                  : 'Unlock pages and template elements so you can tap and drag them'
              }
              className={`flex shrink-0 items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                pageLockState === 'unlocked'
                  ? 'border-amber-300 bg-amber-50 text-amber-800 hover:bg-amber-100 dark:border-amber-800/70 dark:bg-amber-950/50 dark:text-amber-300'
                  : 'border-slate-200 text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800'
              }`}
            >
              {pageLockState === 'unlocked' ? (
                <>
                  <Unlock className="h-3.5 w-3.5" />
                  <span className="hidden sm:inline">Lock pages</span>
                </>
              ) : (
                <>
                  <Lock className="h-3.5 w-3.5 text-slate-500 dark:text-slate-400" />
                  <span className="hidden sm:inline">Unlock pages</span>
                </>
              )}
            </button>
          )}

          {isImportingMedia && (
            <span className="flex shrink-0 items-center gap-1.5 rounded-lg bg-indigo-50 px-2.5 py-1 text-xs font-medium text-indigo-700 whitespace-nowrap dark:bg-indigo-950/50 dark:text-indigo-300">
              <RefreshCw className="h-3 w-3 animate-spin" />
              <span>{importProgressLabel || 'Importing...'}</span>
            </span>
          )}
        </div>

        <div ref={toolbarMenusRef} className="flex shrink-0 flex-nowrap items-center justify-end gap-1.5 sm:gap-2">
          {isDirty && (
            <button
              type="button"
              onClick={onRequestDiscard}
              disabled={isSaving}
              title="Discard unsaved local edits"
              aria-label="Discard unsaved local edits"
              className="flex shrink-0 items-center gap-1.5 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-600 transition-colors hover:bg-slate-50 hover:text-slate-900 disabled:opacity-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800 whitespace-nowrap"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Discard</span>
            </button>
          )}

          {!isGuestCollab && (!autosaveEnabled || saveStatus === 'error') && (
            <button
              type="button"
              onClick={triggerSave}
              disabled={isSaving || (!isDirty && saveStatus !== 'error')}
              title={saveErrorMessage ?? 'Save note to Google Drive'}
              className={`flex shrink-0 items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap sm:px-3 ${
                isDirty || saveStatus === 'error'
                  ? 'bg-indigo-600 text-white hover:bg-indigo-700'
                  : 'border border-slate-200 bg-slate-50 text-slate-400 dark:border-slate-800 dark:bg-slate-800/50 dark:text-slate-500'
              }`}
            >
              <Save className="h-3.5 w-3.5" />
              <span>
                {saveStatus === 'error' ? 'Retry' : isSaving ? 'Saving...' : 'Save'}
              </span>
            </button>
          )}

          {LIVE_SHARING_ENABLED && (
            <button
              type="button"
              onClick={() => {
                setPenMenuOpen(false);
                setMoreMenuOpen(false);
                setCollabModalOpen(true);
              }}
              title={
                collabActive
                  ? `Live collaboration active (${collabParticipants.length} in room)`
                  : 'Start encrypted peer-to-peer live collaboration'
              }
              aria-label="Live collaboration"
              className={`flex shrink-0 items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                collabActive && collabStatus === 'connected'
                  ? 'border-emerald-300 bg-emerald-50 text-emerald-700 hover:bg-emerald-100 dark:border-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300'
                  : collabActive && collabStatus === 'error'
                    ? 'border-rose-300 bg-rose-50 text-rose-700 hover:bg-rose-100 dark:border-rose-800 dark:bg-rose-950/50 dark:text-rose-300'
                    : 'border-slate-200 text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800'
              }`}
            >
              <Radio
                className={`h-3.5 w-3.5 shrink-0 ${
                  collabActive && collabStatus === 'connecting' ? 'animate-pulse' : ''
                }`}
              />
              {collabActive ? (
                <span className="font-mono tabular-nums">{collabParticipants.length}</span>
              ) : (
                <span className="hidden md:inline">Share</span>
              )}
            </button>
          )}

          <div className="relative shrink-0">
            <button
              type="button"
              onClick={() => {
                setMoreMenuOpen(false);
                setPenMenuOpen((prev) => !prev);
              }}
              aria-expanded={penMenuOpen}
              className="flex items-center gap-1.5 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800 whitespace-nowrap sm:gap-2 sm:px-3"
              title="Adjust handwriting and stroke width"
            >
              <PenTool className="h-3.5 w-3.5 text-slate-500 dark:text-slate-400" />
              <span className="font-mono tabular-nums">Pen · {formatPenWidth(penWidth)}</span>
            </button>

            {penMenuOpen && (
              <div className="absolute right-0 top-9 z-40 w-72 rounded-xl border border-slate-200 bg-white p-3.5 shadow-xl dark:border-slate-700 dark:bg-slate-900">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-slate-800 dark:text-slate-100">
                    Handwriting Width
                  </span>
                  <span className="font-mono text-xs tabular-nums text-slate-500 dark:text-slate-400">
                    {formatPenWidth(penWidth)} ({(penWidth * 4.25).toFixed(1)}px)
                  </span>
                </div>

                <div className="mt-2.5 flex h-9 items-center justify-center rounded-lg border border-slate-100 bg-slate-50 px-3 dark:border-slate-800 dark:bg-slate-950/60">
                  <svg viewBox="0 0 220 24" className="h-6 w-full text-slate-900 dark:text-slate-100">
                    <path
                      d="M 8 15 Q 42 5, 76 14 T 144 12 T 212 13"
                      fill="none"
                      stroke="currentColor"
                      strokeLinecap="round"
                      strokeWidth={Math.min(14, Math.max(0.8, penWidth * 4.25))}
                    />
                  </svg>
                </div>

                <div className="mt-3 grid grid-cols-5 gap-1.5">
                  {PEN_WIDTH_PRESETS.map((preset) => {
                    const isSelected = Math.abs(penWidth - preset.value) < 0.03;
                    return (
                      <button
                        key={preset.label}
                        type="button"
                        title={preset.title}
                        onClick={() => applyPenWidth(preset.value)}
                        className={`rounded-md border py-1 font-mono text-[11px] tabular-nums transition-colors ${
                          isSelected
                            ? 'border-indigo-600 bg-indigo-50 font-semibold text-indigo-700 dark:border-indigo-500 dark:bg-indigo-950/60 dark:text-indigo-300'
                            : 'border-slate-200 text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800'
                        }`}
                      >
                        {preset.label}
                      </button>
                    );
                  })}
                </div>

                <div className="mt-3">
                  <input
                    type="range"
                    min={0.15}
                    max={4}
                    step={0.05}
                    value={penWidth}
                    onChange={(e) => applyPenWidth(Number.parseFloat(e.target.value))}
                    aria-label="Handwriting stroke width"
                    className="h-1.5 w-full cursor-pointer accent-indigo-600"
                  />
                  <div className="mt-1 flex justify-between text-[10px] text-slate-400">
                    <span>Fine (0.15)</span>
                    <span>Default (0.4)</span>
                    <span>Thick (4.0)</span>
                  </div>
                </div>

                <div className="mt-3 flex items-center justify-between gap-3 border-t border-slate-100 pt-3 dark:border-slate-800">
                  <div>
                    <div className="text-xs font-medium text-slate-800 dark:text-slate-100">
                      One-finger pan
                    </div>
                    <div className="text-[10px] leading-snug text-slate-400">
                      Drag canvas with 1 finger while pen mode is active
                    </div>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={oneFingerPanEnabled}
                    aria-label="Toggle one-finger pan in pen mode"
                    onClick={() => setOneFingerPanEnabled((prev) => !prev)}
                    className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors ${
                      oneFingerPanEnabled
                        ? 'bg-indigo-600'
                        : 'bg-slate-200 dark:bg-slate-700'
                    }`}
                  >
                    <span
                      className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow-xs transition-transform ${
                        oneFingerPanEnabled ? 'translate-x-5' : 'translate-x-0.5'
                      }`}
                    />
                  </button>
                </div>

                <div className="mt-3 border-t border-slate-100 pt-3 dark:border-slate-800">
                  <div className="flex items-center justify-between gap-3">
                    <div>
                      <div className="text-xs font-medium text-slate-800 dark:text-slate-100">
                        S Pen button to erase
                      </div>
                      <div className="text-[10px] leading-snug text-slate-400">
                        Press side button while hovering to toggle Eraser
                      </div>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={spenButtonEraser}
                      aria-label="Toggle S Pen side button to erase"
                      onClick={() => setSpenButtonEraser((prev) => !prev)}
                      className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors ${
                        spenButtonEraser
                          ? 'bg-indigo-600'
                          : 'bg-slate-200 dark:bg-slate-700'
                      }`}
                    >
                      <span
                        className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow-xs transition-transform ${
                          spenButtonEraser ? 'translate-x-5' : 'translate-x-0.5'
                        }`}
                      />
                    </button>
                  </div>
                  <div className="mt-1.5 flex items-center justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setSpenProbeCopied(false);
                        setSpenProbeActive((prev) => {
                          const next = !prev;
                          setSpenProbeResult(
                            next ? 'Hover/touch with S Pen & press button...' : null
                          );
                          return next;
                        });
                      }}
                      className="text-[10px] font-medium text-indigo-600 hover:underline dark:text-indigo-400"
                    >
                      {spenProbeActive ? 'Stop button test' : 'Test S Pen button'}
                    </button>
                    {spenProbeActive && spenProbeResult && (
                      <button
                        type="button"
                        onClick={() => {
                          const text = spenProbeResult;
                          if (!text) return;
                          const markCopied = () => {
                            setSpenProbeCopied(true);
                            window.setTimeout(() => setSpenProbeCopied(false), 1800);
                          };
                          const fallbackCopy = () => {
                            const ta = document.createElement('textarea');
                            ta.value = text;
                            ta.style.position = 'fixed';
                            ta.style.opacity = '0';
                            document.body.appendChild(ta);
                            ta.select();
                            document.execCommand('copy');
                            document.body.removeChild(ta);
                            markCopied();
                          };
                          if (navigator.clipboard?.writeText) {
                            navigator.clipboard
                              .writeText(text)
                              .then(markCopied)
                              .catch(fallbackCopy);
                          } else {
                            fallbackCopy();
                          }
                        }}
                        className="rounded border border-slate-200 px-1.5 py-0.5 text-[10px] font-medium text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                      >
                        {spenProbeCopied ? 'Copied!' : 'Copy log'}
                      </button>
                    )}
                  </div>
                  {spenProbeActive && spenProbeResult && (
                    <div className="mt-1 max-h-32 select-text overflow-y-auto whitespace-pre-line rounded bg-slate-100 px-2 py-1 font-mono text-[10px] break-all text-slate-700 dark:bg-slate-800 dark:text-slate-200">
                      {spenProbeResult}
                    </div>
                  )}
                </div>

                <div className="mt-3 flex items-center justify-between gap-3 border-t border-slate-100 pt-3 dark:border-slate-800">
                  <div>
                    <div className="text-xs font-medium text-slate-800 dark:text-slate-100">
                      Auto-hide left panel
                    </div>
                    <div className="text-[10px] leading-snug text-slate-400">
                      Minimize Excalidraw style panel when writing with pen
                    </div>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={autoHideStylePanel}
                    aria-label="Toggle auto-hide left panel when writing with pen"
                    onClick={() => {
                      const next = !autoHideStylePanel;
                      autoHideStylePanelRef.current = next;
                      setAutoHideStylePanel(next);
                      stylePanelPinnedRef.current = false;
                      setStylePanelPinned(false);
                      if (!next) {
                        stylePanelHiddenRef.current = false;
                        setStylePanelHidden(false);
                      }
                    }}
                    className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors ${
                      autoHideStylePanel
                        ? 'bg-indigo-600'
                        : 'bg-slate-200 dark:bg-slate-700'
                    }`}
                  >
                    <span
                      className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow-xs transition-transform ${
                        autoHideStylePanel ? 'translate-x-5' : 'translate-x-0.5'
                      }`}
                    />
                  </button>
                </div>

                <button
                  type="button"
                  onClick={handleActivatePenTool}
                  className="mt-3 flex w-full items-center justify-center gap-1.5 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-slate-800 dark:bg-indigo-600 dark:hover:bg-indigo-500"
                >
                  <PenTool className="h-3.5 w-3.5" />
                  <span>Draw with Pen Tool</span>
                </button>
              </div>
            )}
          </div>

          <input
            ref={mediaInputRef}
            type="file"
            accept=".pdf,image/*"
            multiple
            className="hidden"
            onChange={(e) => {
              if (e.target.files && e.target.files.length > 0) {
                void handleImportMediaIntoNote(e.target.files);
                e.target.value = '';
              }
            }}
          />

          <div className="relative shrink-0">
            <button
              type="button"
              onClick={() => {
                setPenMenuOpen(false);
                setMoreMenuOpen((prev) => !prev);
              }}
              aria-expanded={moreMenuOpen}
              aria-label="Note actions, autosave, and export menu"
              title="Page tools, Autosave & Export"
              className="flex items-center justify-center rounded-lg border border-slate-200 p-1.5 text-slate-700 transition-colors hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
            >
              <Menu className="h-4 w-4" />
            </button>

            {moreMenuOpen && (
              <div className="absolute right-0 top-9 z-40 w-64 rounded-xl border border-slate-200 bg-white p-1.5 shadow-xl dark:border-slate-700 dark:bg-slate-900">
                <div className="rounded-lg bg-slate-50 px-2.5 py-2 dark:bg-slate-800/60">
                  <div className="truncate text-xs font-semibold text-slate-900 dark:text-slate-100">
                    {note.displayName}
                  </div>
                  <div
                    className={`mt-0.5 flex items-center gap-1.5 text-[11px] ${
                      saveStatus === 'error'
                        ? 'font-medium text-rose-600 dark:text-rose-400'
                        : isSaving
                        ? 'text-indigo-600 dark:text-indigo-400'
                        : 'text-slate-500 dark:text-slate-400'
                    }`}
                  >
                    {isSaving && <RefreshCw className="h-3 w-3 animate-spin" />}
                    {!isSaving && !isDirty && saveStatus !== 'error' && (
                      <Check className="h-3 w-3 text-emerald-600 dark:text-emerald-400" />
                    )}
                    <span className="truncate">
                      {saveStatus === 'error'
                        ? saveErrorMessage || 'Save failed'
                        : isSaving
                        ? 'Saving to Google Drive...'
                        : isDirty
                        ? autosaveEnabled
                          ? 'Pending autosave...'
                          : 'Unsaved local edits'
                        : 'Saved to Google Drive'}
                    </span>
                  </div>
                </div>

                <div className="my-1 border-t border-slate-100 dark:border-slate-800" />

                <button
                  type="button"
                  onClick={() => {
                    setMoreMenuOpen(false);
                    handleAppendPage();
                  }}
                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-800"
                >
                  <FilePlus2 className="h-3.5 w-3.5 text-indigo-600 dark:text-indigo-400" />
                  <span>Add Lined Page</span>
                </button>

                <button
                  type="button"
                  disabled={isImportingMedia}
                  onClick={() => {
                    setMoreMenuOpen(false);
                    mediaInputRef.current?.click();
                  }}
                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs text-slate-700 hover:bg-slate-100 disabled:opacity-50 dark:text-slate-200 dark:hover:bg-slate-800"
                >
                  <ImagePlus className="h-3.5 w-3.5 text-indigo-600 dark:text-indigo-400" />
                  <span>{isImportingMedia ? (importProgressLabel || 'Importing...') : 'Import PDF / Image'}</span>
                </button>

                {hasDesktopStylePanel && (
                  <button
                    type="button"
                    onClick={() => {
                      if (stylePanelHidden) {
                        stylePanelPinnedRef.current = true;
                        setStylePanelPinned(true);
                        stylePanelHiddenRef.current = false;
                        setStylePanelHidden(false);
                      } else {
                        stylePanelPinnedRef.current = false;
                        setStylePanelPinned(false);
                        stylePanelHiddenRef.current = true;
                        setStylePanelHidden(true);
                      }
                      setMoreMenuOpen(false);
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-800"
                  >
                    {stylePanelHidden ? (
                      <>
                        <Palette className="h-3.5 w-3.5 text-indigo-600 dark:text-indigo-400" />
                        <span>Show Styles Panel</span>
                      </>
                    ) : (
                      <>
                        <PanelLeftClose className="h-3.5 w-3.5 text-slate-400" />
                        <span>Hide Styles Panel</span>
                      </>
                    )}
                  </button>
                )}

                <div className="my-1 border-t border-slate-100 dark:border-slate-800" />

                <div className="flex items-center justify-between gap-3 rounded-lg px-2.5 py-2">
                  <div>
                    <div className="text-xs font-medium text-slate-800 dark:text-slate-100">
                      Autosave
                    </div>
                    <div className="text-[10px] leading-snug text-slate-400">
                      {autosaveEnabled ? 'Automatically syncing edits' : 'Manual save only'}
                    </div>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={autosaveEnabled}
                    aria-label="Toggle autosave to Google Drive"
                    onClick={onToggleAutosave}
                    className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors ${
                      autosaveEnabled
                        ? 'bg-emerald-600'
                        : 'bg-slate-200 dark:bg-slate-700'
                    }`}
                  >
                    <span
                      className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow-xs transition-transform ${
                        autosaveEnabled ? 'translate-x-5' : 'translate-x-0.5'
                      }`}
                    />
                  </button>
                </div>

                <div className="my-1 border-t border-slate-100 dark:border-slate-800" />

                <div className="px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                  Export
                </div>
                <button
                  type="button"
                  onClick={() => void handleExport('png')}
                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-800"
                >
                  <Download className="h-3.5 w-3.5 text-slate-400" />
                  <span>Download PNG Image</span>
                </button>
                <button
                  type="button"
                  onClick={() => void handleExport('svg')}
                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-800"
                >
                  <Download className="h-3.5 w-3.5 text-slate-400" />
                  <span>Download SVG Vector</span>
                </button>
                <button
                  type="button"
                  onClick={() => void handleExport('excalidraw')}
                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-800"
                >
                  <Download className="h-3.5 w-3.5 text-slate-400" />
                  <span>Download .excalidraw</span>
                </button>
              </div>
            )}
          </div>
        </div>
      </div>

      {mediaImportError && (
        <div className="flex items-center justify-between border-b border-rose-200 bg-rose-50 px-4 py-1.5 text-xs text-rose-700 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-300">
          <span>{mediaImportError}</span>
          <button
            type="button"
            onClick={() => setMediaImportError(null)}
            className="font-medium underline"
          >
            Dismiss
          </button>
        </div>
      )}

      <div
        ref={canvasWrapperRef}
        className={`excalidraw-wrapper relative isolate z-0 min-h-0 min-w-0 flex-1 overflow-hidden ${
          stylePanelHidden ? 'excalidraw-hide-left-panel' : ''
        }`}
      >
        {hasDesktopStylePanel && stylePanelHidden && (
          <button
            type="button"
            onClick={() => {
              stylePanelPinnedRef.current = false;
              setStylePanelPinned(false);
              stylePanelHiddenRef.current = false;
              setStylePanelHidden(false);
            }}
            title="Peek style panel (auto-hides again when writing)"
            aria-label="Show Excalidraw style panel"
            className="absolute left-4 top-[68px] z-[4] flex h-9 w-9 items-center justify-center rounded-lg border border-slate-200/90 bg-white/95 text-slate-700 shadow-xs backdrop-blur-xs transition-colors hover:bg-slate-50 hover:text-slate-950 dark:border-slate-700 dark:bg-slate-900/95 dark:text-slate-200 dark:hover:bg-slate-800"
          >
            <Palette className="h-4 w-4" />
          </button>
        )}

        {isGuestCollab && collabActive && collabStatus !== 'connected' && !collabModalOpen && (
          <div className="absolute left-1/2 top-3 z-[20] flex w-[min(92vw,420px)] -translate-x-1/2 items-center gap-2.5 rounded-xl border border-slate-200/90 bg-white/95 px-3 py-2 text-xs shadow-lg backdrop-blur-xs md:top-[70px] dark:border-slate-700 dark:bg-slate-900/95">
            {collabStatus === 'connecting' ? (
              <>
                <RefreshCw className="h-3.5 w-3.5 shrink-0 animate-spin text-indigo-600 dark:text-indigo-400" />
                <span className="min-w-0 flex-1 truncate text-slate-700 dark:text-slate-200">
                  {collabError || 'Connecting to host...'}
                </span>
              </>
            ) : (
              <>
                <span className="h-2 w-2 shrink-0 rounded-full bg-rose-500" />
                <span className="min-w-0 flex-1 leading-snug text-rose-700 dark:text-rose-400">
                  {collabError || 'Could not connect to host.'}
                </span>
                <button
                  type="button"
                  onClick={() => setCollabModalOpen(true)}
                  className="shrink-0 rounded-lg border border-slate-200 px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
                >
                  Settings
                </button>
                {guestInvite && (
                  <button
                    type="button"
                    onClick={() =>
                      startCollabSession({
                        role: 'guest',
                        roomId: guestInvite.roomId,
                        keyString: guestInvite.keyString,
                      })
                    }
                    className="shrink-0 rounded-lg bg-indigo-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-indigo-700"
                  >
                    Retry
                  </button>
                )}
              </>
            )}
          </div>
        )}

        {isGuestCollab &&
          collabActive &&
          collabStatus === 'connected' &&
          guestNamePromptOpen &&
          !collabModalOpen && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              handleUpdateCollabDisplayName(guestNameDraft || collabDisplayName);
            }}
            className="absolute left-1/2 top-3 z-[20] flex w-[min(92vw,340px)] -translate-x-1/2 items-center gap-2 rounded-xl border border-slate-200/90 bg-white/95 px-3 py-2 shadow-lg backdrop-blur-xs md:top-[70px] dark:border-slate-700 dark:bg-slate-900/95"
          >
            <input
              type="text"
              autoFocus
              maxLength={32}
              value={guestNameDraft}
              onChange={(e) => setGuestNameDraft(e.target.value)}
              placeholder="Set your name for this share..."
              aria-label="Your display name"
              className="min-w-0 flex-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs text-slate-900 placeholder:text-slate-400 focus:border-indigo-600 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:focus:bg-slate-900"
            />
            <button
              type="submit"
              className="shrink-0 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-indigo-700"
            >
              Join
            </button>
            <button
              type="button"
              onClick={() => setGuestNamePromptOpen(false)}
              aria-label="Dismiss name prompt"
              className="shrink-0 rounded-md p-1 text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </form>
        )}

        <Excalidraw
          key={`${note.id}-${discardVersion}`}
          excalidrawAPI={handleExcalidrawAPI}
          initialData={initialData}
          theme={theme}
          name={note.displayName}
          isCollaborating={LIVE_SHARING_ENABLED && collabActive}
          onPointerUpdate={LIVE_SHARING_ENABLED ? handlePointerUpdate : undefined}
          onChange={handleCanvasChange}
          onLibraryChange={saveLibraryItems}
          UIOptions={uiOptions}
        >
          {excalidrawChildren}
        </Excalidraw>
      </div>

      {LIVE_SHARING_ENABLED && collabModalOpen && (
        <LiveShareModal
          noteName={note.displayName}
          isActive={collabActive}
          role={collabRole}
          status={collabStatus}
          errorMessage={collabError}
          shareUrl={collabShareUrl}
          participants={collabParticipants}
          displayName={collabDisplayName}
          followingUserId={collabFollowingId}
          followedByIds={collabFollowedByIds}
          onChangeDisplayName={setCollabDisplayName}
          onSaveDisplayName={handleUpdateCollabDisplayName}
          onToggleFollow={handleToggleFollowParticipant}
          onStartSharing={handleStartHosting}
          onStopSession={() => stopCollabSession(true)}
          onRetry={
            collabRole === 'guest' && guestInvite
              ? () =>
                  startCollabSession({
                    role: 'guest',
                    roomId: guestInvite.roomId,
                    keyString: guestInvite.keyString,
                  })
              : collabRole === 'host'
                ? handleStartHosting
                : undefined
          }
          onClose={() => setCollabModalOpen(false)}
        />
      )}
    </div>
  );
};

function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}
