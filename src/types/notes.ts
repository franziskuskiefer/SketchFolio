export type ItemKind = 'notebook' | 'note';

export interface WorkspaceItem {
  id: string;
  name: string;
  displayName: string;
  kind: ItemKind;
  parentId: string;
  mimeType: string;
  modifiedTime: string;
  createdTime: string;
  color?: string;
  elementsCount?: number;
  childrenIds: string[];
}

export type NoteTemplateId =
  | 'blank'
  | 'notebook_paper'
  | 'journal'
  | 'cornell'
  | 'architecture'
  | 'mindmap'
  | 'weekly';

export interface PendingNoteDraft {
  noteId: string;
  serializedJson: string;
  elementsCount: number;
  sceneVersion: number;
  /** Monotonic local revision so out-of-order saves/deletes never clobber newer edits. */
  revision?: number;
  /** Drive modifiedTime this draft is based on, preserved across reloads for conflict detection. */
  baseModifiedTime?: string;
  /** Epoch ms when the draft was last updated locally. */
  updatedAt?: number;
}
