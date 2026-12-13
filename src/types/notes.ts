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
}
