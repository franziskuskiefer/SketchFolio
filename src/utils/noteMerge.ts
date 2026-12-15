import {
  getSceneVersion,
  reconcileElements,
  restore,
  serializeAsJSON,
} from '@excalidraw/excalidraw';
import type { RemoteExcalidrawElement } from '@excalidraw/excalidraw/data/reconcile';
import type { ExcalidrawElement, OrderedExcalidrawElement } from '@excalidraw/excalidraw/element/types';
import type { AppState, BinaryFiles } from '@excalidraw/excalidraw/types';

export interface MergedNoteResult {
  json: string;
  elementsCount: number;
  sceneVersion: number;
}

export function countActiveElementsInJson(rawJson: string): number {
  try {
    const parsed = JSON.parse(rawJson);
    if (!Array.isArray(parsed?.elements)) return 0;
    return parsed.elements.filter((el: { isDeleted?: boolean }) => !el?.isDeleted).length;
  } catch {
    return 0;
  }
}

function parseAndRestoreScene(rawJson: string) {
  try {
    const parsed = JSON.parse(rawJson);
    return restore(
      {
        elements: parsed?.elements ?? [],
        appState: parsed?.appState ?? {},
        files: parsed?.files ?? {},
      },
      null,
      null
    );
  } catch {
    return restore({ elements: [], appState: {}, files: {} }, null, null);
  }
}

function fallbackMergeElements(
  localElements: readonly ExcalidrawElement[],
  remoteElements: readonly ExcalidrawElement[]
): ExcalidrawElement[] {
  const byId = new Map<string, ExcalidrawElement>();
  const order: string[] = [];

  for (const el of remoteElements) {
    byId.set(el.id, el);
    order.push(el.id);
  }

  for (const el of localElements) {
    const existing = byId.get(el.id);
    if (!existing) {
      byId.set(el.id, el);
      order.push(el.id);
      continue;
    }

    const existingVersion = existing.version ?? 0;
    const localVersion = el.version ?? 0;
    if (localVersion > existingVersion) {
      byId.set(el.id, el);
    } else if (localVersion === existingVersion && (el.updated ?? 0) >= (existing.updated ?? 0)) {
      byId.set(el.id, el);
    }
  }

  return order.map((id) => byId.get(id)!);
}

export function mergeExcalidrawNotes(localJson: string, remoteJson: string): MergedNoteResult {
  const localScene = parseAndRestoreScene(localJson);
  const remoteScene = parseAndRestoreScene(remoteJson);

  let mergedElements: readonly ExcalidrawElement[];
  try {
    mergedElements = reconcileElements(
      localScene.elements as readonly OrderedExcalidrawElement[],
      remoteScene.elements as unknown as readonly RemoteExcalidrawElement[],
      localScene.appState as AppState
    );
  } catch {
    mergedElements = fallbackMergeElements(localScene.elements, remoteScene.elements);
  }

  const mergedFiles: BinaryFiles = {
    ...remoteScene.files,
    ...localScene.files,
  };

  const mergedAppState: Partial<AppState> = {
    ...remoteScene.appState,
    ...localScene.appState,
  };

  const json = serializeAsJSON(mergedElements, mergedAppState, mergedFiles, 'local');
  const elementsCount = mergedElements.filter((el) => !el.isDeleted).length;
  const sceneVersion = getSceneVersion(mergedElements);

  return {
    json,
    elementsCount,
    sceneVersion,
  };
}
