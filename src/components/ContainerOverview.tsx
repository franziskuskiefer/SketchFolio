import React from 'react';
import { BookOpen, FilePenLine, FolderInput, Pencil, Plus, Trash2 } from 'lucide-react';
import type { ItemKind, WorkspaceItem } from '../types/notes';

interface ContainerOverviewProps {
  container: WorkspaceItem | null;
  rootFolderId: string;
  items: Record<string, WorkspaceItem>;
  dirtyNoteIds: Set<string>;
  onSelectNote: (noteId: string) => void;
  onSelectContainer: (containerId: string) => void;
  onOpenCreate: (kind: ItemKind, parentId: string) => void;
  onRequestRename: (item: WorkspaceItem) => void;
  onRequestMove: (item: WorkspaceItem) => void;
  onRequestDelete: (item: WorkspaceItem) => void;
}

function formatShortDate(iso: string): string {
  try {
    return new Intl.DateTimeFormat(undefined, {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
    }).format(new Date(iso));
  } catch {
    return '';
  }
}

export const ContainerOverview: React.FC<ContainerOverviewProps> = ({
  container,
  rootFolderId,
  items,
  dirtyNoteIds,
  onSelectNote,
  onSelectContainer,
  onOpenCreate,
  onRequestRename,
  onRequestMove,
  onRequestDelete,
}) => {
  const parentId = container?.id ?? rootFolderId;

  const children = Object.values(items)
    .filter((item) => item.parentId === parentId)
    .sort((a, b) => {
      const order: Record<ItemKind, number> = { notebook: 0, note: 1 };
      if (order[a.kind] !== order[b.kind]) return order[a.kind] - order[b.kind];
      return new Date(b.modifiedTime).getTime() - new Date(a.modifiedTime).getTime();
    });

  const notebooks = children.filter((c) => c.kind === 'notebook');
  const notes = children.filter((c) => c.kind === 'note');

  return (
    <div className="h-full overflow-y-auto bg-slate-50 px-6 py-8 dark:bg-slate-950">
      <div className="mx-auto max-w-5xl space-y-8">
        <div className="flex flex-wrap items-end justify-between gap-4 border-b border-slate-200 pb-6 dark:border-slate-800">
          <div>
            <div className="flex items-center gap-2.5">
              {container?.kind === 'notebook' && (
                <span
                  className="flex h-7 w-7 items-center justify-center rounded-lg text-white"
                  style={{ backgroundColor: container.color ?? '#4F46E5' }}
                >
                  <BookOpen className="h-4 w-4" />
                </span>
              )}
              <h1 className="font-display text-2xl font-bold tracking-tight text-slate-900 dark:text-slate-100">
                {container ? container.displayName : 'SketchFolio Workspace'}
              </h1>
            </div>
            <p className="mt-1.5 text-sm text-slate-500 dark:text-slate-400">
              {container
                ? `${notebooks.length} notebooks · ${notes.length} notes`
                : 'Select a note from the sidebar or create a new notebook or drawing.'}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {container && (
              <>
                <button
                  type="button"
                  onClick={() => onRequestRename(container)}
                  className="flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800 whitespace-nowrap"
                >
                  <Pencil className="h-3.5 w-3.5" />
                  <span>Rename</span>
                </button>
                <button
                  type="button"
                  onClick={() => onRequestMove(container)}
                  className="flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800 whitespace-nowrap"
                >
                  <FolderInput className="h-3.5 w-3.5" />
                  <span>Move</span>
                </button>
                <button
                  type="button"
                  onClick={() => onRequestDelete(container)}
                  className="flex items-center gap-1.5 rounded-lg border border-rose-200 bg-white px-3 py-2 text-xs font-medium text-rose-600 transition-colors hover:bg-rose-50 dark:border-rose-900/60 dark:bg-slate-900 dark:text-rose-400 dark:hover:bg-rose-950/40 whitespace-nowrap"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  <span>Delete</span>
                </button>
              </>
            )}

            <button
              type="button"
              onClick={() => onOpenCreate('note', parentId)}
              className="flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-2 text-xs font-medium text-white transition-colors hover:bg-indigo-700 whitespace-nowrap"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>New Note</span>
            </button>
            <button
              type="button"
              onClick={() => onOpenCreate('notebook', parentId)}
              className="flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800 whitespace-nowrap"
            >
              <BookOpen className="h-3.5 w-3.5" />
              <span>New Notebook</span>
            </button>
          </div>
        </div>

        {children.length === 0 ? (
          <div className="rounded-xl border border-dashed border-slate-300 bg-white px-6 py-12 text-center dark:border-slate-800 dark:bg-slate-900">
            <FilePenLine className="mx-auto h-8 w-8 text-slate-400" />
            <h2 className="mt-3 font-display text-base font-semibold text-slate-900 dark:text-slate-100">
              {container ? `No items inside "${container.displayName}"` : 'Your workspace is empty'}
            </h2>
            <p className="mx-auto mt-1.5 max-w-md text-xs leading-relaxed text-slate-500 dark:text-slate-400">
              Create an Excalidraw note from scratch or a structured template, or organize topics with notebooks saved directly to Google Drive.
            </p>
            <div className="mt-5 flex justify-center gap-2.5">
              <button
                type="button"
                onClick={() => onOpenCreate('note', parentId)}
                className="rounded-lg bg-indigo-600 px-4 py-2 text-xs font-medium text-white transition-colors hover:bg-indigo-700"
              >
                Create First Note
              </button>
              <button
                type="button"
                onClick={() => onOpenCreate('notebook', parentId)}
                className="rounded-lg border border-slate-200 bg-white px-4 py-2 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
              >
                Create Notebook
              </button>
            </div>
          </div>
        ) : (
          <div className="space-y-8">
            {notebooks.length > 0 && (
              <section>
                <h2 className="mb-3 font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Notebooks
                </h2>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                  {notebooks.map((nb) => (
                    <div
                      key={nb.id}
                      className="group relative flex items-start gap-3 rounded-xl border border-slate-200 bg-white p-4 transition-colors hover:border-indigo-400 dark:border-slate-800 dark:bg-slate-900 dark:hover:border-indigo-500"
                    >
                      <button
                        type="button"
                        onClick={() => onSelectContainer(nb.id)}
                        className="flex min-w-0 flex-1 items-start gap-3 text-left"
                      >
                        <span
                          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-white"
                          style={{ backgroundColor: nb.color ?? '#4F46E5' }}
                        >
                          <BookOpen className="h-4 w-4" />
                        </span>
                        <div className="min-w-0 flex-1">
                          <div className="truncate font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
                            {nb.displayName}
                          </div>
                          <div className="mt-1 flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                            <span className="font-mono tabular-nums">{nb.childrenIds.length} items</span>
                            <span aria-hidden="true">·</span>
                            <span>Updated {formatShortDate(nb.modifiedTime)}</span>
                          </div>
                        </div>
                      </button>

                      <button
                        type="button"
                        onClick={() => onRequestDelete(nb)}
                        aria-label={`Delete notebook ${nb.displayName}`}
                        title={`Delete ${nb.displayName}`}
                        className="shrink-0 rounded-lg p-1.5 text-slate-400 transition-colors hover:bg-rose-50 hover:text-rose-600 dark:text-slate-500 dark:hover:bg-rose-950/50 dark:hover:text-rose-400"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                  ))}
                </div>
              </section>
            )}

            {notes.length > 0 && (
              <section>
                <h2 className="mb-3 font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Notes
                </h2>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                  {notes.map((note) => {
                    const isDirty = dirtyNoteIds.has(note.id);
                    return (
                      <div
                        key={note.id}
                        className="group relative flex flex-col justify-between rounded-xl border border-slate-200 bg-white p-4 transition-colors hover:border-indigo-400 dark:border-slate-800 dark:bg-slate-900 dark:hover:border-indigo-500"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <button
                            type="button"
                            onClick={() => onSelectNote(note.id)}
                            className="flex min-w-0 flex-1 items-center gap-2 text-left"
                          >
                            <FilePenLine className="h-4 w-4 shrink-0 text-indigo-600 dark:text-indigo-400" />
                            <span className="truncate font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
                              {note.displayName}
                            </span>
                          </button>

                          <div className="flex shrink-0 items-center gap-1.5">
                            {isDirty && (
                              <span className="text-[11px] font-medium text-amber-600 dark:text-amber-400">
                                Edited
                              </span>
                            )}
                            <button
                              type="button"
                              onClick={() => onRequestDelete(note)}
                              aria-label={`Delete note ${note.displayName}`}
                              title={`Delete ${note.displayName}`}
                              className="rounded-lg p-1 text-slate-400 transition-colors hover:bg-rose-50 hover:text-rose-600 dark:text-slate-500 dark:hover:bg-rose-950/50 dark:hover:text-rose-400"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </div>

                        <button
                          type="button"
                          onClick={() => onSelectNote(note.id)}
                          className="mt-3 flex items-center gap-2 text-left text-xs text-slate-500 dark:text-slate-400"
                        >
                          <span className="font-mono tabular-nums">
                            {note.elementsCount ?? 0} elements
                          </span>
                          <span aria-hidden="true">·</span>
                          <span>{formatShortDate(note.modifiedTime)}</span>
                        </button>
                      </div>
                    );
                  })}
                </div>
              </section>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
