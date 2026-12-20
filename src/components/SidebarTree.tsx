import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUpDown,
  BookOpen,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  FilePenLine,
  FolderInput,
  MoreHorizontal,
  Pencil,
  Plus,
  Search,
  Trash2,
  Upload,
} from 'lucide-react';
import type { ItemKind, WorkspaceItem } from '../types/notes';

export type SidebarSortOrder = 'updated-asc' | 'updated-desc' | 'name-asc' | 'name-desc';

const NOTEBOOK_SORT_STORAGE_KEY = 'sketchfolio_sidebar_notebook_sort';
const NOTE_SORT_STORAGE_KEY = 'sketchfolio_sidebar_note_sort_v2';

const SORT_OPTIONS: Array<{ value: SidebarSortOrder; label: string; shortLabel: string }> = [
  { value: 'updated-desc', label: 'Most recently updated', shortLabel: 'Newest' },
  { value: 'updated-asc', label: 'Least recently updated', shortLabel: 'Oldest' },
  { value: 'name-asc', label: 'Name (A–Z)', shortLabel: 'A–Z' },
  { value: 'name-desc', label: 'Name (Z–A)', shortLabel: 'Z–A' },
];

const NOTEBOOK_SORT_OPTIONS: Array<{ value: SidebarSortOrder; label: string }> = [
  { value: 'name-asc', label: 'Name (A–Z)' },
  { value: 'name-desc', label: 'Name (Z–A)' },
  { value: 'updated-desc', label: 'Most recently updated' },
  { value: 'updated-asc', label: 'Least recently updated' },
];

const NOTE_SORT_OPTIONS: Array<{ value: SidebarSortOrder; label: string }> = [
  { value: 'updated-desc', label: 'Most recently updated' },
  { value: 'updated-asc', label: 'Least recently updated' },
  { value: 'name-asc', label: 'Name (A–Z)' },
  { value: 'name-desc', label: 'Name (Z–A)' },
];

function parseModifiedTimestamp(iso?: string): number {
  if (!iso) return 0;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : 0;
}

function readSavedSortOrder(storageKey: string, fallback: SidebarSortOrder): SidebarSortOrder {
  if (typeof window === 'undefined') return fallback;
  try {
    const saved = window.localStorage.getItem(storageKey);
    if (
      saved === 'updated-asc' ||
      saved === 'updated-desc' ||
      saved === 'name-asc' ||
      saved === 'name-desc'
    ) {
      return saved;
    }
  } catch {
    // Ignore storage errors
  }
  return fallback;
}

interface SidebarTreeProps {
  rootFolderId: string;
  items: Record<string, WorkspaceItem>;
  activeNoteId: string | null;
  selectedContainerId: string;
  dirtyNoteIds: Set<string>;
  isLoading: boolean;
  onSelectNote: (noteId: string) => void;
  onSelectContainer: (containerId: string) => void;
  onOpenCreate: (kind: ItemKind, parentId: string) => void;
  onOpenRename: (item: WorkspaceItem) => void;
  onOpenMove: (item: WorkspaceItem) => void;
  onDuplicateNote: (item: WorkspaceItem) => void;
  onRequestDelete: (item: WorkspaceItem) => void;
  onImportFiles: (files: FileList, parentId: string) => void;
  isImporting?: boolean;
  importProgressLabel?: string | null;
}

export const SidebarTree: React.FC<SidebarTreeProps> = ({
  rootFolderId,
  items,
  activeNoteId,
  selectedContainerId,
  dirtyNoteIds,
  isLoading,
  onSelectNote,
  onSelectContainer,
  onOpenCreate,
  onOpenRename,
  onOpenMove,
  onDuplicateNote,
  onRequestDelete,
  onImportFiles,
  isImporting = false,
  importProgressLabel = null,
}) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [expandedIds, setExpandedIds] = useState<Set<string>>(() => new Set());
  const [openMenuId, setOpenMenuId] = useState<string | null>(null);
  const [notebookSortOrder, setNotebookSortOrder] = useState<SidebarSortOrder>(() =>
    readSavedSortOrder(NOTEBOOK_SORT_STORAGE_KEY, 'name-asc')
  );
  const [noteSortOrder, setNoteSortOrder] = useState<SidebarSortOrder>(() =>
    readSavedSortOrder(NOTE_SORT_STORAGE_KEY, 'updated-desc')
  );
  const [sortMenuOpen, setSortMenuOpen] = useState(false);
  const treeRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    try {
      window.localStorage.setItem(NOTEBOOK_SORT_STORAGE_KEY, notebookSortOrder);
    } catch {
      // Ignore storage errors
    }
  }, [notebookSortOrder]);

  useEffect(() => {
    try {
      window.localStorage.setItem(NOTE_SORT_STORAGE_KEY, noteSortOrder);
    } catch {
      // Ignore storage errors
    }
  }, [noteSortOrder]);

  useEffect(() => {
    if (!openMenuId && !sortMenuOpen) return;
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as HTMLElement | null;
      if (openMenuId && !target?.closest('[data-sidebar-menu-root]')) {
        setOpenMenuId(null);
      }
      if (sortMenuOpen && !target?.closest('[data-sidebar-sort-root]')) {
        setSortMenuOpen(false);
      }
    };
    window.addEventListener('pointerdown', handlePointerDown);
    return () => window.removeEventListener('pointerdown', handlePointerDown);
  }, [openMenuId, sortMenuOpen]);

  const toggleExpand = (id: string) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  };

  const effectiveModifiedTimes = useMemo(() => {
    const cache: Record<string, number> = {};
    const visiting = new Set<string>();

    const compute = (id: string): number => {
      if (cache[id] !== undefined) return cache[id];
      const item = items[id];
      if (!item) return 0;

      let latest = parseModifiedTimestamp(item.modifiedTime);
      if (item.kind === 'notebook' && !visiting.has(id)) {
        visiting.add(id);
        for (const childId of item.childrenIds) {
          const childLatest = compute(childId);
          if (childLatest > latest) {
            latest = childLatest;
          }
        }
        visiting.delete(id);
      }
      cache[id] = latest;
      return latest;
    };

    for (const id of Object.keys(items)) {
      compute(id);
    }
    return cache;
  }, [items]);

  const compareItems = useCallback(
    (a: WorkspaceItem, b: WorkspaceItem): number => {
      const kindOrder: Record<ItemKind, number> = { notebook: 0, note: 1 };
      if (kindOrder[a.kind] !== kindOrder[b.kind]) {
        return kindOrder[a.kind] - kindOrder[b.kind];
      }

      const activeSortOrder = a.kind === 'notebook' ? notebookSortOrder : noteSortOrder;

      if (activeSortOrder === 'updated-asc' || activeSortOrder === 'updated-desc') {
        const aTime = effectiveModifiedTimes[a.id] ?? parseModifiedTimestamp(a.modifiedTime);
        const bTime = effectiveModifiedTimes[b.id] ?? parseModifiedTimestamp(b.modifiedTime);
        if (aTime !== bTime) {
          return activeSortOrder === 'updated-asc' ? aTime - bTime : bTime - aTime;
        }
      }

      if (activeSortOrder === 'name-desc') {
        const nameCmp = b.displayName.localeCompare(a.displayName, undefined, {
          sensitivity: 'base',
        });
        if (nameCmp !== 0) return nameCmp;
      } else {
        const nameCmp = a.displayName.localeCompare(b.displayName, undefined, {
          sensitivity: 'base',
        });
        if (nameCmp !== 0) return nameCmp;
      }

      return a.id.localeCompare(b.id);
    },
    [effectiveModifiedTimes, notebookSortOrder, noteSortOrder]
  );

  const rootChildren = useMemo(() => {
    return Object.values(items)
      .filter((item) => item.parentId === rootFolderId)
      .sort(compareItems);
  }, [items, rootFolderId, compareItems]);

  const notebookSortShort =
    SORT_OPTIONS.find((opt) => opt.value === notebookSortOrder)?.shortLabel ?? 'A–Z';
  const noteSortShort =
    SORT_OPTIONS.find((opt) => opt.value === noteSortOrder)?.shortLabel ?? 'Newest';
  const currentSortSummary = `Sort — Notebooks: ${notebookSortShort} · Notes: ${noteSortShort}`;

  const normalizedQuery = searchQuery.trim().toLowerCase();

  const matchingIds = useMemo(() => {
    if (!normalizedQuery) return null;
    const matched = new Set<string>();

    const markAncestors = (item: WorkspaceItem) => {
      let currentParentId = item.parentId;
      let guard = 0;
      while (currentParentId && currentParentId !== rootFolderId && guard < 12) {
        matched.add(currentParentId);
        currentParentId = items[currentParentId]?.parentId ?? '';
        guard++;
      }
    };

    for (const item of Object.values(items)) {
      if (item.displayName.toLowerCase().includes(normalizedQuery)) {
        matched.add(item.id);
        markAncestors(item);
      }
    }

    return matched;
  }, [items, rootFolderId, normalizedQuery]);

  const countDescendants = (item: WorkspaceItem): number => {
    let count = 0;
    for (const childId of item.childrenIds) {
      const child = items[childId];
      if (!child) continue;
      if (child.kind === 'note') count += 1;
      else count += countDescendants(child);
    }
    return count;
  };

  const renderNode = (itemId: string, depth: number): React.ReactNode => {
    const item = items[itemId];
    if (!item) return null;
    if (matchingIds && !matchingIds.has(item.id)) return null;

    const isContainer = item.kind === 'notebook';
    const isExpanded = Boolean(normalizedQuery) || expandedIds.has(item.id);
    const isActiveNote = item.kind === 'note' && item.id === activeNoteId;
    const isSelectedContainer = isContainer && item.id === selectedContainerId && !activeNoteId;
    const isDirty = item.kind === 'note' && dirtyNoteIds.has(item.id);
    const menuOpen = openMenuId === item.id;
    const noteCount = isContainer ? countDescendants(item) : 0;

    return (
      <div key={item.id}>
        <div
          className={`group relative flex items-center gap-1.5 rounded-lg px-2 py-1.5 text-sm transition-colors ${
            isActiveNote
              ? 'bg-indigo-50 text-indigo-950 font-medium dark:bg-indigo-950/60 dark:text-indigo-100'
              : isSelectedContainer
                ? 'bg-slate-100 text-slate-900 font-medium dark:bg-slate-800/80 dark:text-slate-100'
                : 'text-slate-700 hover:bg-slate-100/80 dark:text-slate-300 dark:hover:bg-slate-800/60'
          }`}
          style={{ paddingLeft: `${8 + depth * 14}px` }}
        >
          {isContainer ? (
            <button
              type="button"
              onClick={() => toggleExpand(item.id)}
              aria-label={isExpanded ? `Collapse ${item.displayName}` : `Expand ${item.displayName}`}
              className="flex h-5 w-5 shrink-0 items-center justify-center rounded text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
            >
              {isExpanded ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
            </button>
          ) : (
            <span className="w-5 shrink-0" />
          )}

          <button
            type="button"
            onClick={() => {
              setOpenMenuId(null);
              if (item.kind === 'note') {
                onSelectNote(item.id);
              } else {
                onSelectContainer(item.id);
                if (!expandedIds.has(item.id)) {
                  toggleExpand(item.id);
                }
              }
            }}
            className="flex min-w-0 flex-1 items-center gap-2 text-left"
          >
            {item.kind === 'notebook' ? (
              <span
                className="flex h-5 w-5 shrink-0 items-center justify-center rounded text-white"
                style={{ backgroundColor: item.color ?? '#4F46E5' }}
              >
                <BookOpen className="h-3 w-3" />
              </span>
            ) : (
              <FilePenLine
                className={`h-4 w-4 shrink-0 ${
                  isActiveNote ? 'text-indigo-600 dark:text-indigo-400' : 'text-slate-400 dark:text-slate-500'
                }`}
              />
            )}

            <span className="truncate text-[13px]">{item.displayName}</span>

            {isDirty && (
              <span className="shrink-0 text-[11px] font-medium text-amber-600 dark:text-amber-400">
                Edited
              </span>
            )}
          </button>

          {isContainer && (
            <span className="shrink-0 font-mono text-[11px] tabular-nums text-slate-400 dark:text-slate-500">
              {noteCount}
            </span>
          )}

          <div data-sidebar-menu-root className="relative shrink-0">
            <button
              type="button"
              aria-label={`Actions for ${item.displayName}`}
              aria-expanded={menuOpen}
              onClick={(e) => {
                e.stopPropagation();
                setOpenMenuId(menuOpen ? null : item.id);
              }}
              className={`rounded p-1 transition-colors hover:bg-slate-200/80 hover:text-slate-900 dark:hover:bg-slate-700 dark:hover:text-slate-100 ${
                menuOpen
                  ? 'bg-slate-200/80 text-slate-900 dark:bg-slate-700 dark:text-slate-100'
                  : 'text-slate-400 opacity-75 group-hover:opacity-100 focus:opacity-100'
              }`}
            >
              <MoreHorizontal className="h-3.5 w-3.5" />
            </button>

            {menuOpen && (
              <div className="absolute right-0 top-7 z-30 w-44 rounded-lg border border-slate-200 bg-white py-1 shadow-lg dark:border-slate-700 dark:bg-slate-900">
              {isContainer && (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      setOpenMenuId(null);
                      onOpenCreate('note', item.id);
                    }}
                    className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-800"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    <span>New Note Inside</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setOpenMenuId(null);
                      onOpenCreate('notebook', item.id);
                    }}
                    className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-800"
                  >
                    <BookOpen className="h-3.5 w-3.5" />
                    <span>New Sub-Notebook</span>
                  </button>
                  <div className="my-1 border-t border-slate-100 dark:border-slate-800" />
                </>
              )}

              {item.kind === 'note' && (
                <button
                  type="button"
                  onClick={() => {
                    setOpenMenuId(null);
                    onDuplicateNote(item);
                  }}
                  className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-800"
                >
                  <Copy className="h-3.5 w-3.5" />
                  <span>Duplicate Note</span>
                </button>
              )}

              <button
                type="button"
                onClick={() => {
                  setOpenMenuId(null);
                  onOpenRename(item);
                }}
                className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-800"
              >
                <Pencil className="h-3.5 w-3.5" />
                <span>{item.kind === 'notebook' ? 'Rename / Color' : 'Rename'}</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setOpenMenuId(null);
                  onOpenMove(item);
                }}
                className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-800"
              >
                <FolderInput className="h-3.5 w-3.5" />
                <span>Move to...</span>
              </button>

              <div className="my-1 border-t border-slate-100 dark:border-slate-800" />

              <button
                type="button"
                onClick={() => {
                  setOpenMenuId(null);
                  onRequestDelete(item);
                }}
                className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs text-rose-600 hover:bg-rose-50 dark:text-rose-400 dark:hover:bg-rose-950/40"
              >
                <Trash2 className="h-3.5 w-3.5" />
                <span>{item.kind === 'notebook' ? 'Delete Notebook' : 'Delete Note'}</span>
              </button>
              </div>
            )}
          </div>
        </div>

        {isContainer && isExpanded && item.childrenIds.length > 0 && (
          <div className="mt-0.5 space-y-0.5">
            {item.childrenIds
              .map((childId) => items[childId])
              .filter((child): child is WorkspaceItem => Boolean(child))
              .sort(compareItems)
              .map((child) => renderNode(child.id, depth + 1))}
          </div>
        )}
      </div>
    );
  };

  return (
    <aside className="relative z-20 flex h-full w-72 shrink-0 flex-col border-r border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
      <div className="border-b border-slate-200 p-3 dark:border-slate-800">
        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={() => onOpenCreate('note', selectedContainerId)}
            className="flex items-center justify-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-2 text-xs font-medium text-white transition-colors hover:bg-indigo-700 whitespace-nowrap"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>New Note</span>
          </button>
          <button
            type="button"
            onClick={() => onOpenCreate('notebook', selectedContainerId)}
            className="flex items-center justify-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700 whitespace-nowrap"
          >
            <BookOpen className="h-3.5 w-3.5" />
            <span>New Notebook</span>
          </button>
        </div>

        <div className="mt-2.5 flex items-center gap-1.5">
          <div className="relative min-w-0 flex-1">
            <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-slate-400" />
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Filter notes and notebooks..."
              aria-label="Filter notes and notebooks"
              className="h-8 w-full rounded-lg border border-slate-200 bg-slate-50 pl-8 pr-2.5 text-xs text-slate-900 placeholder:text-slate-400 focus:border-indigo-600 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:focus:bg-slate-900"
            />
          </div>

          <div data-sidebar-sort-root className="relative shrink-0">
            <button
              type="button"
              onClick={() => setSortMenuOpen((prev) => !prev)}
              aria-haspopup="menu"
              aria-expanded={sortMenuOpen}
              aria-label={currentSortSummary}
              title={currentSortSummary}
              className={`flex h-8 w-8 items-center justify-center rounded-lg border transition-colors ${
                sortMenuOpen
                  ? 'border-indigo-300 bg-indigo-50 text-indigo-700 dark:border-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300'
                  : 'border-slate-200 bg-slate-50 text-slate-600 hover:bg-slate-100 hover:text-slate-900 dark:border-slate-700 dark:bg-slate-800/80 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-slate-100'
              }`}
            >
              <ArrowUpDown className="h-3.5 w-3.5" />
            </button>

            {sortMenuOpen && (
              <div
                role="menu"
                aria-label="Sidebar sort order"
                className="absolute right-0 top-9 z-30 w-56 rounded-lg border border-slate-200 bg-white py-1.5 shadow-lg dark:border-slate-700 dark:bg-slate-900"
              >
                <div className="px-3 pb-1 pt-0.5 text-[10px] font-semibold uppercase tracking-wider text-slate-400 dark:text-slate-500">
                  Notebooks
                </div>
                {NOTEBOOK_SORT_OPTIONS.map((option) => {
                  const isSelected = notebookSortOrder === option.value;
                  return (
                    <button
                      key={`nb-${option.value}`}
                      type="button"
                      role="menuitemradio"
                      aria-checked={isSelected}
                      onClick={() => {
                        setNotebookSortOrder(option.value);
                        setSortMenuOpen(false);
                      }}
                      className={`flex w-full items-center justify-between gap-2 px-3 py-1.5 text-left text-xs transition-colors ${
                        isSelected
                          ? 'bg-indigo-50 font-medium text-indigo-700 dark:bg-indigo-950/50 dark:text-indigo-300'
                          : 'text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-800'
                      }`}
                    >
                      <span>{option.label}</span>
                      {isSelected && <Check className="h-3.5 w-3.5 shrink-0" />}
                    </button>
                  );
                })}

                <div className="my-1.5 border-t border-slate-100 dark:border-slate-800" />

                <div className="px-3 pb-1 pt-0.5 text-[10px] font-semibold uppercase tracking-wider text-slate-400 dark:text-slate-500">
                  Notes
                </div>
                {NOTE_SORT_OPTIONS.map((option) => {
                  const isSelected = noteSortOrder === option.value;
                  return (
                    <button
                      key={`note-${option.value}`}
                      type="button"
                      role="menuitemradio"
                      aria-checked={isSelected}
                      onClick={() => {
                        setNoteSortOrder(option.value);
                        setSortMenuOpen(false);
                      }}
                      className={`flex w-full items-center justify-between gap-2 px-3 py-1.5 text-left text-xs transition-colors ${
                        isSelected
                          ? 'bg-indigo-50 font-medium text-indigo-700 dark:bg-indigo-950/50 dark:text-indigo-300'
                          : 'text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-800'
                      }`}
                    >
                      <span>{option.label}</span>
                      {isSelected && <Check className="h-3.5 w-3.5 shrink-0" />}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </div>

      <div ref={treeRef} className="flex-1 overflow-y-auto px-2 py-2.5">
        <button
          type="button"
          onClick={() => onSelectContainer(rootFolderId)}
          className={`mb-1.5 flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-xs font-medium transition-colors ${
            selectedContainerId === rootFolderId && !activeNoteId
              ? 'bg-slate-100 text-slate-900 dark:bg-slate-800 dark:text-slate-100'
              : 'text-slate-500 hover:bg-slate-50 hover:text-slate-800 dark:text-slate-400 dark:hover:bg-slate-800/50 dark:hover:text-slate-200'
          }`}
        >
          <span>All Notebooks</span>
          <span className="font-mono text-[11px] tabular-nums text-slate-400">
            {Object.values(items).filter((i) => i.kind === 'note').length}
          </span>
        </button>

        {isLoading ? (
          <div className="space-y-2 px-2 py-3">
            <div className="h-7 animate-pulse rounded-md bg-slate-100 dark:bg-slate-800" />
            <div className="h-7 animate-pulse rounded-md bg-slate-100 dark:bg-slate-800" />
            <div className="h-7 animate-pulse rounded-md bg-slate-100 dark:bg-slate-800" />
          </div>
        ) : rootChildren.length === 0 ? (
          <div className="px-3 py-6 text-center">
            <p className="text-xs leading-relaxed text-slate-500 dark:text-slate-400">
              No notebooks or notes yet. Create your first item above to store it in Google Drive.
            </p>
          </div>
        ) : (
          <div className="space-y-0.5">{rootChildren.map((item) => renderNode(item.id, 0))}</div>
        )}
      </div>

      <div className="border-t border-slate-200 p-2.5 dark:border-slate-800">
        <label
          className={`flex items-center justify-center gap-1.5 rounded-lg border border-dashed px-3 py-2 text-xs font-medium transition-colors ${
            isImporting
              ? 'cursor-wait border-indigo-400 bg-indigo-50/50 text-indigo-700 dark:border-indigo-700 dark:bg-indigo-950/30 dark:text-indigo-300'
              : 'cursor-pointer border-slate-300 text-slate-600 hover:border-indigo-500 hover:bg-indigo-50/40 hover:text-indigo-700 dark:border-slate-700 dark:text-slate-400 dark:hover:border-indigo-500 dark:hover:bg-indigo-950/30 dark:hover:text-indigo-300'
          }`}
        >
          <Upload className="h-3.5 w-3.5 shrink-0" />
          <span className="truncate">
            {isImporting ? (importProgressLabel || 'Preparing import...') : 'Import PDF, Image, or Note'}
          </span>
          <input
            type="file"
            accept=".excalidraw,.json,.pdf,image/*"
            multiple
            disabled={isImporting}
            className="hidden"
            onChange={(e) => {
              if (e.target.files && e.target.files.length > 0) {
                onImportFiles(e.target.files, selectedContainerId);
                e.target.value = '';
              }
            }}
          />
        </label>
      </div>
    </aside>
  );
};
