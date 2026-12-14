import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  BookOpen,
  ChevronDown,
  ChevronRight,
  Copy,
  FilePenLine,
  MoreHorizontal,
  Pencil,
  Plus,
  Search,
  Trash2,
  Upload,
  FolderInput,
} from 'lucide-react';
import type { ItemKind, WorkspaceItem } from '../types/notes';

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
  const treeRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!openMenuId) return;
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as HTMLElement | null;
      if (!target?.closest('[data-sidebar-menu-root]')) {
        setOpenMenuId(null);
      }
    };
    window.addEventListener('pointerdown', handlePointerDown);
    return () => window.removeEventListener('pointerdown', handlePointerDown);
  }, [openMenuId]);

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

  const rootChildren = useMemo(() => {
    const kindOrder: Record<ItemKind, number> = { notebook: 0, note: 1 };
    return Object.values(items)
      .filter((item) => item.parentId === rootFolderId)
      .sort((a, b) => {
        if (kindOrder[a.kind] !== kindOrder[b.kind]) {
          return kindOrder[a.kind] - kindOrder[b.kind];
        }
        return a.displayName.localeCompare(b.displayName, undefined, { sensitivity: 'base' });
      });
  }, [items, rootFolderId]);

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
            {item.childrenIds.map((childId) => renderNode(childId, depth + 1))}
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

        <div className="relative mt-2.5">
          <Search className="pointer-events-none absolute left-2.5 top-2.5 h-3.5 w-3.5 text-slate-400" />
          <input
            type="search"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Filter notes and notebooks..."
            aria-label="Filter notes and notebooks"
            className="w-full rounded-lg border border-slate-200 bg-slate-50 py-1.5 pl-8 pr-2.5 text-xs text-slate-900 placeholder:text-slate-400 focus:border-indigo-600 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:focus:bg-slate-900"
          />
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
