import type { ItemKind, WorkspaceItem } from '../types/notes';

const DRIVE_FILES_API = 'https://www.googleapis.com/drive/v3/files';
const DRIVE_UPLOAD_API = 'https://www.googleapis.com/upload/drive/v3/files';
const FOLDER_MIME = 'application/vnd.google-apps.folder';
const NOTE_MIME = 'application/json';
const ROOT_FOLDER_NAME = 'SketchFolio Notes';

export class DriveAuthError extends Error {
  constructor(message = 'Google Drive session expired. Please sign in again.') {
    super(message);
    this.name = 'DriveAuthError';
  }
}

export class DriveApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = 'DriveApiError';
    this.status = status;
  }
}

export function formatDriveErrorMessage(
  err: unknown,
  fallback = 'Google Drive operation failed.'
): string {
  if (err instanceof DriveApiError && err.status === 404) {
    if (/file not found/i.test(err.message)) {
      return 'File not found in Google Drive. It may have been deleted, moved, or copied into Drive outside SketchFolio (use Import in SketchFolio so the app has access to it).';
    }
    return 'This item could not be found in Google Drive. It may have been deleted or moved.';
  }
  return err instanceof Error ? err.message : fallback;
}

interface RawDriveFile {
  id: string;
  name: string;
  mimeType: string;
  parents?: string[];
  createdTime?: string;
  modifiedTime?: string;
  appProperties?: Record<string, string>;
}

function stripNoteExtension(name: string): string {
  return name.replace(/\.excalidraw(\.json)?$/i, '');
}

function ensureNoteExtension(displayName: string): string {
  const trimmed = displayName.trim() || 'Untitled Note';
  if (/\.excalidraw$/i.test(trimmed)) {
    return trimmed;
  }
  return `${trimmed}.excalidraw`;
}

async function driveFetch(url: string, token: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  headers.set('Authorization', `Bearer ${token}`);

  const response = await fetch(url, {
    cache: 'no-store',
    ...init,
    headers,
  });

  if (response.status === 401) {
    let authDetail: string | undefined;
    try {
      const errData = await response.json();
      if (errData?.error?.message) {
        authDetail = `Google Drive session expired (${errData.error.message}). Please reconnect Drive.`;
      }
    } catch {
      // Ignore parse failure on 401 body
    }
    throw new DriveAuthError(authDetail);
  }

  if (!response.ok) {
    let message = `Google Drive request failed (${response.status})`;
    try {
      const errData = await response.json();
      if (errData?.error?.message) {
        message = errData.error.message;
      }
    } catch {
      // Ignore parse failure on error body
    }
    throw new DriveApiError(message, response.status);
  }

  return response;
}

export async function ensureRootFolder(token: string): Promise<string> {
  const query = encodeURIComponent(
    `mimeType = '${FOLDER_MIME}' and trashed = false and appProperties has { key='sfRoot' and value='true' }`
  );
  const fields = encodeURIComponent('files(id,name)');
  const listRes = await driveFetch(`${DRIVE_FILES_API}?q=${query}&fields=${fields}&pageSize=10`, token);
  const listData = (await listRes.json()) as { files?: RawDriveFile[] };

  if (listData.files && listData.files.length > 0) {
    return listData.files[0].id;
  }

  // Fallback check by exact folder name in case an earlier folder exists without appProperties
  const nameQuery = encodeURIComponent(
    `mimeType = '${FOLDER_MIME}' and trashed = false and name = '${ROOT_FOLDER_NAME}' and 'root' in parents`
  );
  const fallbackRes = await driveFetch(`${DRIVE_FILES_API}?q=${nameQuery}&fields=${fields}&pageSize=5`, token);
  const fallbackData = (await fallbackRes.json()) as { files?: RawDriveFile[] };
  if (fallbackData.files && fallbackData.files.length > 0) {
    return fallbackData.files[0].id;
  }

  const createRes = await driveFetch(`${DRIVE_FILES_API}?fields=id,name`, token, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: ROOT_FOLDER_NAME,
      mimeType: FOLDER_MIME,
      appProperties: {
        sfRoot: 'true',
      },
    }),
  });
  const created = (await createRes.json()) as RawDriveFile;
  return created.id;
}

export async function listWorkspaceItems(
  token: string,
  rootFolderId: string
): Promise<Record<string, WorkspaceItem>> {
  const allFiles: RawDriveFile[] = [];
  let pageToken: string | undefined;

  do {
    const query = encodeURIComponent('trashed = false');
    const fields = encodeURIComponent(
      'nextPageToken,files(id,name,mimeType,parents,createdTime,modifiedTime,appProperties)'
    );
    const url = `${DRIVE_FILES_API}?q=${query}&fields=${fields}&pageSize=1000${
      pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ''
    }`;
    const res = await driveFetch(url, token);
    const data = (await res.json()) as { files?: RawDriveFile[]; nextPageToken?: string };
    if (data.files) {
      allFiles.push(...data.files);
    }
    pageToken = data.nextPageToken;
  } while (pageToken);

  // Build parent -> child adjacency so we only surface items inside our SketchFolio root folder
  const byId = new Map<string, RawDriveFile>();
  for (const file of allFiles) {
    byId.set(file.id, file);
  }

  const isUnderRoot = (file: RawDriveFile, visited = new Set<string>()): boolean => {
    if (!file.parents || file.parents.length === 0) return false;
    for (const parentId of file.parents) {
      if (parentId === rootFolderId) return true;
      if (visited.has(parentId)) continue;
      const parentFile = byId.get(parentId);
      if (parentFile) {
        visited.add(parentId);
        if (isUnderRoot(parentFile, visited)) return true;
      }
    }
    return false;
  };

  const items: Record<string, WorkspaceItem> = {};

  for (const file of allFiles) {
    if (file.id === rootFolderId) continue;
    if (!isUnderRoot(file)) continue;

    const sfType = file.appProperties?.sfType;
    const kind: ItemKind =
      file.mimeType === FOLDER_MIME || sfType === 'notebook' || sfType === 'folder'
        ? 'notebook'
        : 'note';

    const parentId =
      file.parents?.find((p) => p === rootFolderId || byId.has(p)) ?? rootFolderId;

    const elementsCountRaw = file.appProperties?.sfElements;
    const elementsCount = elementsCountRaw ? Number.parseInt(elementsCountRaw, 10) : undefined;

    items[file.id] = {
      id: file.id,
      name: file.name,
      displayName: kind === 'note' ? stripNoteExtension(file.name) : file.name,
      kind,
      parentId,
      mimeType: file.mimeType,
      modifiedTime: file.modifiedTime ?? new Date().toISOString(),
      createdTime: file.createdTime ?? new Date().toISOString(),
      color: file.appProperties?.sfColor,
      elementsCount: Number.isFinite(elementsCount) ? elementsCount : undefined,
      childrenIds: [],
    };
  }

  for (const item of Object.values(items)) {
    if (item.parentId !== rootFolderId && items[item.parentId]) {
      items[item.parentId].childrenIds.push(item.id);
    }
  }

  // Sort children: notebooks first, notes second, then alphabetically
  const kindOrder: Record<ItemKind, number> = { notebook: 0, note: 1 };
  for (const item of Object.values(items)) {
    item.childrenIds.sort((aId, bId) => {
      const a = items[aId];
      const b = items[bId];
      if (kindOrder[a.kind] !== kindOrder[b.kind]) {
        return kindOrder[a.kind] - kindOrder[b.kind];
      }
      return a.displayName.localeCompare(b.displayName, undefined, { sensitivity: 'base' });
    });
  }

  return items;
}

export async function createDriveNotebook(
  token: string,
  name: string,
  parentId: string,
  color?: string
): Promise<WorkspaceItem> {
  const cleanName = name.trim() || 'Untitled Notebook';
  const appProperties: Record<string, string> = {
    sfType: 'notebook',
  };
  if (color) {
    appProperties.sfColor = color;
  }

  const res = await driveFetch(
    `${DRIVE_FILES_API}?fields=id,name,mimeType,parents,createdTime,modifiedTime,appProperties`,
    token,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: cleanName,
        mimeType: FOLDER_MIME,
        parents: [parentId],
        appProperties,
      }),
    }
  );

  const file = (await res.json()) as RawDriveFile;
  return {
    id: file.id,
    name: file.name,
    displayName: file.name,
    kind: 'notebook',
    parentId,
    mimeType: FOLDER_MIME,
    modifiedTime: file.modifiedTime ?? new Date().toISOString(),
    createdTime: file.createdTime ?? new Date().toISOString(),
    color: file.appProperties?.sfColor,
    childrenIds: [],
  };
}

const MULTIPART_THRESHOLD_BYTES = Math.floor(3.5 * 1024 * 1024);

function buildMultipartBody(metadata: Record<string, unknown>, contentJson: string) {
  const boundary = `sketchfolio_boundary_${Date.now()}_${Math.random().toString(36).slice(2)}`;
  const firstPartHeader =
    `--${boundary}\r\n` +
    'Content-Type: application/json; charset=UTF-8\r\n\r\n';
  const secondPartHeader =
    `\r\n--${boundary}\r\n` +
    'Content-Type: application/json; charset=UTF-8\r\n\r\n';
  const closeDelim = `\r\n--${boundary}--`;

  const body = new Blob(
    [firstPartHeader, JSON.stringify(metadata), secondPartHeader, contentJson, closeDelim],
    { type: `multipart/related; boundary=${boundary}` }
  );

  return {
    boundary,
    body,
  };
}

async function uploadViaResumableSession(params: {
  token: string;
  url: string;
  method: 'POST' | 'PATCH';
  metadata: Record<string, unknown>;
  contentBlob: Blob;
}): Promise<RawDriveFile> {
  const initRes = await driveFetch(params.url, params.token, {
    method: params.method,
    headers: {
      'Content-Type': 'application/json; charset=UTF-8',
      'X-Upload-Content-Type': NOTE_MIME,
      'X-Upload-Content-Length': String(params.contentBlob.size),
    },
    body: JSON.stringify(params.metadata),
  });

  const sessionUri = initRes.headers.get('Location');
  if (!sessionUri) {
    throw new DriveApiError(
      'Google Drive did not return a resumable upload URL for this large note.',
      500
    );
  }

  const uploadRes = await fetch(sessionUri, {
    method: 'PUT',
    headers: {
      'Content-Type': NOTE_MIME,
    },
    body: params.contentBlob,
  });

  if (uploadRes.status === 401) {
    throw new DriveAuthError();
  }

  if (!uploadRes.ok) {
    let message = `Google Drive upload failed (${uploadRes.status})`;
    try {
      const errData = await uploadRes.json();
      if (errData?.error?.message) {
        message = errData.error.message;
      }
    } catch {
      // Ignore parse failure on error body
    }
    throw new DriveApiError(message, uploadRes.status);
  }

  return (await uploadRes.json()) as RawDriveFile;
}

export async function createDriveNote(
  token: string,
  displayName: string,
  parentId: string,
  contentJson: string,
  elementsCount: number
): Promise<WorkspaceItem> {
  const fileName = ensureNoteExtension(displayName);
  const metadata = {
    name: fileName,
    mimeType: NOTE_MIME,
    parents: [parentId],
    appProperties: {
      sfType: 'note',
      sfElements: String(elementsCount),
    },
  };

  const fields = 'id,name,mimeType,parents,createdTime,modifiedTime,appProperties';
  const contentBlob = new Blob([contentJson], { type: NOTE_MIME });

  let file: RawDriveFile;
  if (contentBlob.size >= MULTIPART_THRESHOLD_BYTES) {
    file = await uploadViaResumableSession({
      token,
      url: `${DRIVE_UPLOAD_API}?uploadType=resumable&fields=${fields}`,
      method: 'POST',
      metadata,
      contentBlob,
    });
  } else {
    const { boundary, body } = buildMultipartBody(metadata, contentJson);
    const res = await driveFetch(
      `${DRIVE_UPLOAD_API}?uploadType=multipart&fields=${fields}`,
      token,
      {
        method: 'POST',
        headers: {
          'Content-Type': `multipart/related; boundary=${boundary}`,
        },
        body,
      }
    );
    file = (await res.json()) as RawDriveFile;
  }

  return {
    id: file.id,
    name: file.name,
    displayName: stripNoteExtension(file.name),
    kind: 'note',
    parentId,
    mimeType: file.mimeType,
    modifiedTime: file.modifiedTime ?? new Date().toISOString(),
    createdTime: file.createdTime ?? new Date().toISOString(),
    elementsCount,
    childrenIds: [],
  };
}

export async function getDriveFileModifiedTime(
  token: string,
  fileId: string
): Promise<{ exists: boolean; modifiedTime: string | null }> {
  try {
    const res = await driveFetch(
      `${DRIVE_FILES_API}/${encodeURIComponent(fileId)}?fields=id,modifiedTime,trashed`,
      token
    );
    const file = (await res.json()) as RawDriveFile & { trashed?: boolean };
    if (file.trashed) {
      return { exists: false, modifiedTime: null };
    }
    return {
      exists: true,
      modifiedTime: file.modifiedTime ?? null,
    };
  } catch (err) {
    if (err instanceof DriveApiError && err.status === 404) {
      return { exists: false, modifiedTime: null };
    }
    throw err;
  }
}

export async function getDriveNoteContent(token: string, fileId: string): Promise<string> {
  const res = await driveFetch(`${DRIVE_FILES_API}/${encodeURIComponent(fileId)}?alt=media`, token);
  return res.text();
}

export async function updateDriveNoteContent(
  token: string,
  fileId: string,
  contentJson: string,
  elementsCount: number
): Promise<{ modifiedTime: string }> {
  const metadata = {
    appProperties: {
      sfType: 'note',
      sfElements: String(elementsCount),
    },
  };
  const fields = 'id,modifiedTime,appProperties';
  const contentBlob = new Blob([contentJson], { type: NOTE_MIME });

  let file: RawDriveFile;
  if (contentBlob.size >= MULTIPART_THRESHOLD_BYTES) {
    file = await uploadViaResumableSession({
      token,
      url: `${DRIVE_UPLOAD_API}/${encodeURIComponent(fileId)}?uploadType=resumable&fields=${fields}`,
      method: 'PATCH',
      metadata,
      contentBlob,
    });
  } else {
    const { boundary, body } = buildMultipartBody(metadata, contentJson);
    const res = await driveFetch(
      `${DRIVE_UPLOAD_API}/${encodeURIComponent(fileId)}?uploadType=multipart&fields=${fields}`,
      token,
      {
        method: 'PATCH',
        headers: {
          'Content-Type': `multipart/related; boundary=${boundary}`,
        },
        body,
      }
    );
    file = (await res.json()) as RawDriveFile;
  }

  return {
    modifiedTime: file.modifiedTime ?? new Date().toISOString(),
  };
}

export async function renameDriveItem(
  token: string,
  item: WorkspaceItem,
  newDisplayName: string,
  newColor?: string
): Promise<{ name: string; displayName: string; modifiedTime: string; color?: string }> {
  const nextName =
    item.kind === 'note' ? ensureNoteExtension(newDisplayName) : newDisplayName.trim();

  const body: Record<string, unknown> = {
    name: nextName,
  };

  if (item.kind === 'notebook' && newColor) {
    body.appProperties = {
      sfType: 'notebook',
      sfColor: newColor,
    };
  }

  const res = await driveFetch(
    `${DRIVE_FILES_API}/${encodeURIComponent(item.id)}?fields=id,name,modifiedTime,appProperties`,
    token,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }
  );

  const file = (await res.json()) as RawDriveFile;
  return {
    name: file.name,
    displayName: item.kind === 'note' ? stripNoteExtension(file.name) : file.name,
    modifiedTime: file.modifiedTime ?? new Date().toISOString(),
    color: file.appProperties?.sfColor ?? item.color,
  };
}

export async function moveDriveItem(
  token: string,
  fileId: string,
  currentParentId: string,
  newParentId: string
): Promise<{ modifiedTime: string }> {
  const params = new URLSearchParams({
    addParents: newParentId,
    removeParents: currentParentId,
    fields: 'id,parents,modifiedTime',
  });

  const res = await driveFetch(
    `${DRIVE_FILES_API}/${encodeURIComponent(fileId)}?${params.toString()}`,
    token,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    }
  );

  const file = (await res.json()) as RawDriveFile;
  return {
    modifiedTime: file.modifiedTime ?? new Date().toISOString(),
  };
}

export async function trashDriveItem(token: string, fileId: string): Promise<void> {
  await driveFetch(`${DRIVE_FILES_API}/${encodeURIComponent(fileId)}?fields=id,trashed`, token, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ trashed: true }),
  });
}
