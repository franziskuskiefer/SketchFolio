import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  BookOpen,
  Check,
  CloudDownload,
  CopyPlus,
  FilePenLine,
  FolderInput,
  GitMerge,
  Upload,
  X,
} from 'lucide-react';
import type { ItemKind, NoteTemplateId, WorkspaceItem } from '../types/notes';
import {
  NOTEBOOK_COLORS,
  NOTE_TEMPLATES,
  getCurrentDateNoteName,
} from '../utils/noteTemplates';

interface BaseModalProps {
  onClose: () => void;
  title: string;
  children: React.ReactNode;
}

const BaseModal: React.FC<BaseModalProps> = ({ onClose, title, children }) => {
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/45 p-4 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="modal-title"
      onClick={onClose}
    >
      <div
        className="w-full max-w-lg rounded-xl border border-slate-200 bg-white shadow-xl dark:border-slate-800 dark:bg-slate-900"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4 dark:border-slate-800">
          <h2 id="modal-title" className="font-display text-base font-semibold text-slate-900 dark:text-slate-100">
            {title}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close dialog"
            className="rounded-lg p-1.5 text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900 focus-visible:outline-2 focus-visible:outline-indigo-600 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="p-5">{children}</div>
      </div>
    </div>
  );
};

interface CreateItemModalProps {
  initialKind: ItemKind;
  initialParentId: string;
  rootFolderId: string;
  items: Record<string, WorkspaceItem>;
  isSubmitting: boolean;
  onClose: () => void;
  onCreate: (payload: {
    kind: ItemKind;
    name: string;
    parentId: string;
    color?: string;
    templateId?: NoteTemplateId;
  }) => Promise<void>;
}

export const CreateItemModal: React.FC<CreateItemModalProps> = ({
  initialKind,
  initialParentId,
  rootFolderId,
  items,
  isSubmitting,
  onClose,
  onCreate,
}) => {
  const [kind, setKind] = useState<ItemKind>(initialKind);
  const [name, setName] = useState('');
  const [autoFilledDateName, setAutoFilledDateName] = useState<string | null>(null);
  const [parentId, setParentId] = useState(initialParentId);
  const [color, setColor] = useState(NOTEBOOK_COLORS[0].hex);
  const [templateId, setTemplateId] = useState<NoteTemplateId>('blank');

  const handleSelectTemplate = (nextTemplate: NoteTemplateId) => {
    setTemplateId(nextTemplate);
    if (nextTemplate === 'journal') {
      const todayName = getCurrentDateNoteName();
      if (!name.trim() || name === autoFilledDateName) {
        setName(todayName);
        setAutoFilledDateName(todayName);
      }
    } else if (autoFilledDateName && name === autoFilledDateName) {
      setName('');
      setAutoFilledDateName(null);
    }
  };

  const containers = Object.values(items)
    .filter((item) => item.kind === 'notebook')
    .sort((a, b) => a.displayName.localeCompare(b.displayName));

  const getPathLabel = (containerId: string): string => {
    if (containerId === rootFolderId) return 'SketchFolio Notes (Root)';
    const parts: string[] = [];
    let current: WorkspaceItem | undefined = items[containerId];
    let guard = 0;
    while (current && guard < 10) {
      parts.unshift(current.displayName);
      current = current.parentId !== rootFolderId ? items[current.parentId] : undefined;
      guard++;
    }
    return parts.join(' / ');
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const fallbackName =
      kind === 'notebook'
        ? 'New Notebook'
        : templateId === 'journal'
          ? getCurrentDateNoteName()
          : 'Untitled Note';
    await onCreate({
      kind,
      name: name.trim() || fallbackName,
      parentId,
      color: kind === 'notebook' ? color : undefined,
      templateId: kind === 'note' ? templateId : undefined,
    });
  };

  const kindLabel = kind === 'notebook' ? 'Notebook' : 'Note';

  return (
    <BaseModal title={`Create ${kindLabel} in Google Drive`} onClose={onClose}>
      <form onSubmit={handleSubmit} className="space-y-4">
        <div className="grid grid-cols-2 gap-1.5 rounded-lg bg-slate-100 p-1 dark:bg-slate-800/80">
          {(
            [
              { id: 'note', label: 'Note', icon: FilePenLine },
              { id: 'notebook', label: 'Notebook', icon: BookOpen },
            ] as const
          ).map((tab) => {
            const Icon = tab.icon;
            const active = kind === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setKind(tab.id)}
                className={`flex items-center justify-center gap-1.5 rounded-md px-3 py-2 text-xs font-medium transition-colors whitespace-nowrap ${
                  active
                    ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-900 dark:text-slate-100'
                    : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100'
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>

        <div>
          <label
            htmlFor="create-item-name"
            className="mb-1.5 block text-xs font-medium text-slate-700 dark:text-slate-300"
          >
            {kindLabel} Name
          </label>
          <input
            id="create-item-name"
            type="text"
            autoFocus
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={kind === 'notebook' ? 'e.g. Architecture Sketches' : 'e.g. System Overview'}
            className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-indigo-600 focus:outline-none focus:ring-2 focus:ring-indigo-600/20 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
          />
        </div>

        <div>
          <label
            htmlFor="create-item-parent"
            className="mb-1.5 block text-xs font-medium text-slate-700 dark:text-slate-300"
          >
            Save Location in Google Drive
          </label>
          <select
            id="create-item-parent"
            value={parentId}
            onChange={(e) => setParentId(e.target.value)}
            className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-600 focus:outline-none focus:ring-2 focus:ring-indigo-600/20 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
          >
            <option value={rootFolderId}>SketchFolio Notes (Root)</option>
            {containers.map((c) => (
              <option key={c.id} value={c.id}>
                {getPathLabel(c.id)}
              </option>
            ))}
          </select>
        </div>

        {kind === 'notebook' && (
          <div>
            <span className="mb-2 block text-xs font-medium text-slate-700 dark:text-slate-300">
              Notebook Cover Color
            </span>
            <div className="flex flex-wrap gap-2">
              {NOTEBOOK_COLORS.map((swatch) => (
                <button
                  key={swatch.hex}
                  type="button"
                  onClick={() => setColor(swatch.hex)}
                  aria-label={`Select ${swatch.name}`}
                  className={`flex h-8 w-8 items-center justify-center rounded-lg border transition-transform ${
                    color === swatch.hex
                      ? 'scale-105 border-slate-900 ring-2 ring-indigo-500/40 dark:border-white'
                      : 'border-slate-200 dark:border-slate-700'
                  }`}
                  style={{ backgroundColor: swatch.hex }}
                >
                  {color === swatch.hex && <Check className="h-4 w-4 text-white" />}
                </button>
              ))}
            </div>
          </div>
        )}

        {kind === 'note' && (
          <div>
            <span className="mb-2 block text-xs font-medium text-slate-700 dark:text-slate-300">
              Starter Template
            </span>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {NOTE_TEMPLATES.map((tpl) => {
                const selected = templateId === tpl.id;
                return (
                  <button
                    key={tpl.id}
                    type="button"
                    onClick={() => handleSelectTemplate(tpl.id)}
                    className={`rounded-lg border p-2.5 text-left transition-colors ${
                      selected
                        ? 'border-indigo-600 bg-indigo-50/70 dark:border-indigo-500 dark:bg-indigo-950/40'
                        : 'border-slate-200 hover:border-slate-300 dark:border-slate-800 dark:hover:border-slate-700'
                    }`}
                  >
                    <div className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                      {tpl.name}
                    </div>
                    <div className="mt-0.5 line-clamp-2 text-[11px] leading-snug text-slate-500 dark:text-slate-400">
                      {tpl.description}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        <div className="flex items-center justify-end gap-2.5 border-t border-slate-200 pt-4 dark:border-slate-800">
          <button
            type="button"
            onClick={onClose}
            disabled={isSubmitting}
            className="rounded-lg border border-slate-300 px-4 py-2 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={isSubmitting}
            className="rounded-lg bg-indigo-600 px-4 py-2 text-xs font-medium text-white transition-colors hover:bg-indigo-700 disabled:opacity-60"
          >
            {isSubmitting ? 'Creating in Drive...' : `Create ${kindLabel}`}
          </button>
        </div>
      </form>
    </BaseModal>
  );
};

interface RenameItemModalProps {
  item: WorkspaceItem;
  isSubmitting: boolean;
  onClose: () => void;
  onConfirmRename: (item: WorkspaceItem, newName: string, newColor?: string) => Promise<void>;
}

export const RenameItemModal: React.FC<RenameItemModalProps> = ({
  item,
  isSubmitting,
  onClose,
  onConfirmRename,
}) => {
  const [name, setName] = useState(item.displayName);
  const [color, setColor] = useState(item.color ?? NOTEBOOK_COLORS[0].hex);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    await onConfirmRename(item, name.trim(), item.kind === 'notebook' ? color : undefined);
  };

  return (
    <BaseModal
      title={`Update ${item.kind === 'notebook' ? 'Notebook' : 'Note'} in Google Drive`}
      onClose={onClose}
    >
      <form onSubmit={handleSubmit} className="space-y-4">
        <p className="text-xs leading-relaxed text-slate-600 dark:text-slate-400">
          This will rename <span className="font-medium text-slate-900 dark:text-slate-200">{item.displayName}</span> directly in your Google Drive.
        </p>
        <div>
          <label
            htmlFor="rename-item-input"
            className="mb-1.5 block text-xs font-medium text-slate-700 dark:text-slate-300"
          >
            New Name
          </label>
          <input
            id="rename-item-input"
            type="text"
            autoFocus
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-600 focus:outline-none focus:ring-2 focus:ring-indigo-600/20 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
          />
        </div>

        {item.kind === 'notebook' && (
          <div>
            <span className="mb-2 block text-xs font-medium text-slate-700 dark:text-slate-300">
              Notebook Color
            </span>
            <div className="flex flex-wrap gap-2">
              {NOTEBOOK_COLORS.map((swatch) => (
                <button
                  key={swatch.hex}
                  type="button"
                  onClick={() => setColor(swatch.hex)}
                  aria-label={`Select ${swatch.name}`}
                  className={`flex h-8 w-8 items-center justify-center rounded-lg border transition-transform ${
                    color === swatch.hex
                      ? 'scale-105 border-slate-900 ring-2 ring-indigo-500/40 dark:border-white'
                      : 'border-slate-200 dark:border-slate-700'
                  }`}
                  style={{ backgroundColor: swatch.hex }}
                >
                  {color === swatch.hex && <Check className="h-4 w-4 text-white" />}
                </button>
              ))}
            </div>
          </div>
        )}

        <div className="flex items-center justify-end gap-2.5 border-t border-slate-200 pt-4 dark:border-slate-800">
          <button
            type="button"
            onClick={onClose}
            disabled={isSubmitting}
            className="rounded-lg border border-slate-300 px-4 py-2 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={isSubmitting || !name.trim()}
            className="rounded-lg bg-indigo-600 px-4 py-2 text-xs font-medium text-white transition-colors hover:bg-indigo-700 disabled:opacity-60"
          >
            {isSubmitting ? 'Updating...' : 'Confirm Rename'}
          </button>
        </div>
      </form>
    </BaseModal>
  );
};

interface MoveItemModalProps {
  item: WorkspaceItem;
  rootFolderId: string;
  items: Record<string, WorkspaceItem>;
  isSubmitting: boolean;
  onClose: () => void;
  onConfirmMove: (item: WorkspaceItem, newParentId: string) => Promise<void>;
}

export const MoveItemModal: React.FC<MoveItemModalProps> = ({
  item,
  rootFolderId,
  items,
  isSubmitting,
  onClose,
  onConfirmMove,
}) => {
  const [targetParentId, setTargetParentId] = useState(item.parentId);

  // Collect all descendant IDs of `item` so we cannot move a folder/notebook inside itself
  const forbiddenIds = new Set<string>([item.id]);
  const collectDescendants = (id: string) => {
    const node = items[id];
    if (!node) return;
    for (const childId of node.childrenIds) {
      forbiddenIds.add(childId);
      collectDescendants(childId);
    }
  };
  collectDescendants(item.id);

  const destinations = Object.values(items)
    .filter((c) => c.kind === 'notebook' && !forbiddenIds.has(c.id))
    .sort((a, b) => a.displayName.localeCompare(b.displayName));

  const getPathLabel = (containerId: string): string => {
    if (containerId === rootFolderId) return 'SketchFolio Notes (Root)';
    const parts: string[] = [];
    let current: WorkspaceItem | undefined = items[containerId];
    let guard = 0;
    while (current && guard < 10) {
      parts.unshift(current.displayName);
      current = current.parentId !== rootFolderId ? items[current.parentId] : undefined;
      guard++;
    }
    return parts.join(' / ');
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (targetParentId === item.parentId) {
      onClose();
      return;
    }
    await onConfirmMove(item, targetParentId);
  };

  return (
    <BaseModal title={`Move "${item.displayName}" in Google Drive`} onClose={onClose}>
      <form onSubmit={handleSubmit} className="space-y-4">
        <div className="flex items-start gap-3 rounded-lg border border-slate-200 bg-slate-50 p-3 dark:border-slate-800 dark:bg-slate-800/50">
          <FolderInput className="mt-0.5 h-4 w-4 shrink-0 text-indigo-600 dark:text-indigo-400" />
          <p className="text-xs leading-relaxed text-slate-600 dark:text-slate-300">
            Select a destination notebook or root folder. Confirming will update this item&apos;s location in your Google Drive.
          </p>
        </div>

        <div>
          <label
            htmlFor="move-destination"
            className="mb-1.5 block text-xs font-medium text-slate-700 dark:text-slate-300"
          >
            Destination
          </label>
          <select
            id="move-destination"
            value={targetParentId}
            onChange={(e) => setTargetParentId(e.target.value)}
            className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-600 focus:outline-none focus:ring-2 focus:ring-indigo-600/20 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
          >
            <option value={rootFolderId}>SketchFolio Notes (Root)</option>
            {destinations.map((dest) => (
              <option key={dest.id} value={dest.id}>
                {getPathLabel(dest.id)}
              </option>
            ))}
          </select>
        </div>

        <div className="flex items-center justify-end gap-2.5 border-t border-slate-200 pt-4 dark:border-slate-800">
          <button
            type="button"
            onClick={onClose}
            disabled={isSubmitting}
            className="rounded-lg border border-slate-300 px-4 py-2 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={isSubmitting || targetParentId === item.parentId}
            className="rounded-lg bg-indigo-600 px-4 py-2 text-xs font-medium text-white transition-colors hover:bg-indigo-700 disabled:opacity-60"
          >
            {isSubmitting ? 'Moving...' : 'Confirm Move'}
          </button>
        </div>
      </form>
    </BaseModal>
  );
};

interface ConfirmActionModalProps {
  title: string;
  description: string;
  confirmLabel: string;
  tone: 'primary' | 'danger';
  isSubmitting: boolean;
  errorMessage?: string | null;
  reconnectLabel?: string;
  isReconnecting?: boolean;
  onReconnect?: () => Promise<void> | void;
  onClose: () => void;
  onConfirm: () => Promise<void> | void;
}

export const ConfirmActionModal: React.FC<ConfirmActionModalProps> = ({
  title,
  description,
  confirmLabel,
  tone,
  isSubmitting,
  errorMessage,
  reconnectLabel,
  isReconnecting = false,
  onReconnect,
  onClose,
  onConfirm,
}) => {
  return (
    <BaseModal title={title} onClose={onClose}>
      <div className="space-y-4">
        <div className="flex items-start gap-3">
          {tone === 'danger' && (
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-rose-50 text-rose-600 dark:bg-rose-950/60 dark:text-rose-400">
              <AlertTriangle className="h-4 w-4" />
            </div>
          )}
          <p className="text-sm leading-relaxed text-slate-600 dark:text-slate-300">{description}</p>
        </div>

        {errorMessage && (
          <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-300">
            {errorMessage}
          </div>
        )}

        <div className="flex flex-wrap items-center justify-end gap-2.5 border-t border-slate-200 pt-4 dark:border-slate-800">
          <button
            type="button"
            onClick={onClose}
            disabled={isSubmitting || isReconnecting}
            className="rounded-lg border border-slate-300 px-4 py-2 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
          >
            Cancel
          </button>
          {onReconnect && (
            <button
              type="button"
              onClick={() => void onReconnect()}
              disabled={isReconnecting || isSubmitting}
              className="rounded-lg bg-amber-600 px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-amber-700 disabled:opacity-60"
            >
              {isReconnecting ? 'Reconnecting...' : reconnectLabel || 'Reconnect Drive'}
            </button>
          )}
          <button
            type="button"
            onClick={() => void onConfirm()}
            disabled={isSubmitting || isReconnecting}
            className={`rounded-lg px-4 py-2 text-xs font-medium text-white transition-colors disabled:opacity-60 ${
              tone === 'danger'
                ? 'bg-rose-600 hover:bg-rose-700'
                : 'bg-indigo-600 hover:bg-indigo-700'
            }`}
          >
            {isSubmitting ? 'Working...' : confirmLabel}
          </button>
        </div>
      </div>
    </BaseModal>
  );
};

export type ConflictResolutionChoice = 'merge' | 'saveCopy' | 'keepMine' | 'useRemote';

interface ConflictResolutionModalProps {
  noteName: string;
  remoteModifiedTime: string;
  activeChoice: ConflictResolutionChoice | null;
  errorMessage?: string | null;
  isReconnecting?: boolean;
  onReconnect?: () => Promise<void> | void;
  onResolve: (choice: ConflictResolutionChoice) => Promise<void> | void;
  onClose: () => void;
}

export const ConflictResolutionModal: React.FC<ConflictResolutionModalProps> = ({
  noteName,
  remoteModifiedTime,
  activeChoice,
  errorMessage,
  isReconnecting = false,
  onReconnect,
  onResolve,
  onClose,
}) => {
  const isBusy = activeChoice !== null || isReconnecting;
  let formattedRemoteTime = remoteModifiedTime;
  try {
    formattedRemoteTime = new Date(remoteModifiedTime).toLocaleString();
  } catch {
    // Keep raw ISO timestamp if formatting fails
  }

  return (
    <BaseModal title="Sync Conflict Detected" onClose={isBusy ? () => {} : onClose}>
      <div className="space-y-4">
        <div className="flex items-start gap-3 rounded-lg border border-amber-200 bg-amber-50 p-3 dark:border-amber-900/60 dark:bg-amber-950/40">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
          <div className="text-xs leading-relaxed text-amber-950 dark:text-amber-200">
            <p>
              <strong>&ldquo;{noteName}&rdquo;</strong> was updated in Google Drive (
              <span className="font-medium">{formattedRemoteTime}</span>) while you also have local edits.
            </p>
            <p className="mt-1 text-amber-800 dark:text-amber-300">
              Saving now would overwrite the Drive changes. Choose how you want to resolve both versions:
            </p>
          </div>
        </div>

        {errorMessage && (
          <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-300">
            {errorMessage}
          </div>
        )}

        <div className="space-y-2">
          <button
            type="button"
            disabled={isBusy}
            onClick={() => void onResolve('merge')}
            className="flex w-full items-start gap-3 rounded-xl border border-indigo-200 bg-indigo-50/70 p-3 text-left transition-colors hover:bg-indigo-100/70 disabled:opacity-60 dark:border-indigo-800/70 dark:bg-indigo-950/40 dark:hover:bg-indigo-950/70"
          >
            <GitMerge className="mt-0.5 h-4 w-4 shrink-0 text-indigo-600 dark:text-indigo-400" />
            <div className="min-w-0 flex-1">
              <div className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                {activeChoice === 'merge' ? 'Merging both versions...' : 'Merge Both Versions (Recommended)'}
              </div>
              <div className="mt-0.5 text-[11px] leading-snug text-slate-600 dark:text-slate-300">
                Combine strokes, pages, and files from both Google Drive and your local edits into this note.
              </div>
            </div>
          </button>

          <button
            type="button"
            disabled={isBusy}
            onClick={() => void onResolve('saveCopy')}
            className="flex w-full items-start gap-3 rounded-xl border border-slate-200 bg-white p-3 text-left transition-colors hover:bg-slate-50 disabled:opacity-60 dark:border-slate-700 dark:bg-slate-900 dark:hover:bg-slate-800"
          >
            <CopyPlus className="mt-0.5 h-4 w-4 shrink-0 text-slate-600 dark:text-slate-300" />
            <div className="min-w-0 flex-1">
              <div className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                {activeChoice === 'saveCopy' ? 'Saving local copy...' : 'Save Mine as a Copy'}
              </div>
              <div className="mt-0.5 text-[11px] leading-snug text-slate-500 dark:text-slate-400">
                Save your edits as &ldquo;{noteName} (Conflict Copy)&rdquo; in Drive and load the Drive version here.
              </div>
            </div>
          </button>

          <button
            type="button"
            disabled={isBusy}
            onClick={() => void onResolve('keepMine')}
            className="flex w-full items-start gap-3 rounded-xl border border-slate-200 bg-white p-3 text-left transition-colors hover:bg-slate-50 disabled:opacity-60 dark:border-slate-700 dark:bg-slate-900 dark:hover:bg-slate-800"
          >
            <Upload className="mt-0.5 h-4 w-4 shrink-0 text-slate-600 dark:text-slate-300" />
            <div className="min-w-0 flex-1">
              <div className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                {activeChoice === 'keepMine' ? 'Uploading your version...' : 'Keep Mine (Overwrite Drive)'}
              </div>
              <div className="mt-0.5 text-[11px] leading-snug text-slate-500 dark:text-slate-400">
                Replace the version currently stored in Google Drive with your local edits.
              </div>
            </div>
          </button>

          <button
            type="button"
            disabled={isBusy}
            onClick={() => void onResolve('useRemote')}
            className="flex w-full items-start gap-3 rounded-xl border border-rose-200 bg-white p-3 text-left transition-colors hover:bg-rose-50/70 disabled:opacity-60 dark:border-rose-900/50 dark:bg-slate-900 dark:hover:bg-rose-950/30"
          >
            <CloudDownload className="mt-0.5 h-4 w-4 shrink-0 text-rose-600 dark:text-rose-400" />
            <div className="min-w-0 flex-1">
              <div className="text-xs font-semibold text-rose-700 dark:text-rose-300">
                {activeChoice === 'useRemote' ? 'Loading Drive version...' : 'Use Google Drive Version (Discard Mine)'}
              </div>
              <div className="mt-0.5 text-[11px] leading-snug text-slate-500 dark:text-slate-400">
                Discard your local unsaved edits and load the latest file from Google Drive.
              </div>
            </div>
          </button>
        </div>

        <div className="flex flex-wrap items-center justify-end gap-2.5 border-t border-slate-200 pt-3 dark:border-slate-800">
          {onReconnect && (
            <button
              type="button"
              onClick={() => void onReconnect()}
              disabled={isBusy}
              className="rounded-lg bg-amber-600 px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-amber-700 disabled:opacity-60"
            >
              {isReconnecting ? 'Reconnecting...' : 'Reconnect Drive'}
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            disabled={isBusy}
            className="rounded-lg border border-slate-300 px-4 py-2 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 disabled:opacity-60 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
          >
            Decide Later
          </button>
        </div>
      </div>
    </BaseModal>
  );
};
