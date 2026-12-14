import {
  convertToExcalidrawElements,
  newElementWith,
  serializeAsJSON,
} from '@excalidraw/excalidraw';
import type {
  FileId,
  NonDeletedExcalidrawElement,
} from '@excalidraw/excalidraw/element/types';
import type {
  BinaryFileData,
  BinaryFiles,
  DataURL,
} from '@excalidraw/excalidraw/types';
import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { createUniqueGroupId } from './noteTemplates';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

const STANDARD_FONT_DATA_URL = (() => {
  const base = import.meta.env.BASE_URL || './';
  const normalizedBase = base.endsWith('/') ? base : `${base}/`;
  return `${normalizedBase}pdfjs-standard-fonts/`;
})();

const SUPPORTED_EXCALIDRAW_IMAGE_MIMES = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
  'image/svg+xml',
]);

type SupportedMime =
  | 'image/png'
  | 'image/jpeg'
  | 'image/webp'
  | 'image/gif'
  | 'image/svg+xml';

export interface ImportedMediaResult {
  elements: NonDeletedExcalidrawElement[];
  files: BinaryFiles;
  filesList: BinaryFileData[];
  pageCount: number;
  suggestedName: string;
}

export interface ImportMediaOptions {
  startX?: number;
  startY?: number;
  targetWidth?: number;
  locked?: boolean;
  onProgress?: (done: number, total: number) => void;
}

function createUniqueFileId(): FileId {
  const rand =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().replace(/-/g, '')
      : `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
  return `sf_file_${rand}` as FileId;
}

export function isPdfFile(file: File): boolean {
  return (
    file.type === 'application/pdf' ||
    file.name.toLowerCase().endsWith('.pdf')
  );
}

export function isImageFile(file: File): boolean {
  if (file.type.startsWith('image/')) return true;
  return /\.(png|jpe?g|webp|gif|svg|bmp|heic|heif)$/i.test(file.name);
}

export function isExcalidrawFile(file: File): boolean {
  return /\.(excalidraw|json)$/i.test(file.name);
}

function readFileAsDataURL(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        resolve(reader.result);
      } else {
        reject(new Error(`Could not read "${file.name}".`));
      }
    };
    reader.onerror = () => reject(new Error(`Failed to read "${file.name}".`));
    reader.readAsDataURL(file);
  });
}

function loadImageElement(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Could not decode image file.'));
    img.src = src;
  });
}

function canvasToBestDataUrl(
  canvas: HTMLCanvasElement,
  preferLossless: boolean
): { dataURL: string; mimeType: SupportedMime } {
  const pngUrl = canvas.toDataURL('image/png');
  // Lossless PNG keeps text razor-sharp and is usually small for text/vector PDFs;
  // only fall back to high-quality WebP for very large scanned/photo-heavy pages.
  if (preferLossless || pngUrl.length <= 3_500_000) {
    return { dataURL: pngUrl, mimeType: 'image/png' };
  }
  const webpUrl = canvas.toDataURL('image/webp', 0.96);
  if (webpUrl.startsWith('data:image/webp') && webpUrl.length < pngUrl.length) {
    return { dataURL: webpUrl, mimeType: 'image/webp' };
  }
  return {
    dataURL: pngUrl,
    mimeType: 'image/png',
  };
}

const MAX_PDF_RENDER_PIXELS = 14_000_000;

function computePdfRenderScale(baseWidth: number, baseHeight: number, numPages: number): number {
  const safeWidth = Math.max(1, baseWidth);
  const safeHeight = Math.max(1, baseHeight);
  const desiredRenderWidth = numPages <= 12 ? 2600 : numPages <= 30 ? 2200 : 1850;
  const targetScale = desiredRenderWidth / safeWidth;
  const maxSafeScale = Math.sqrt(MAX_PDF_RENDER_PIXELS / (safeWidth * safeHeight));
  return Math.min(4.2, maxSafeScale, Math.max(1.8, targetScale));
}

async function normalizeImageFile(file: File): Promise<{
  dataURL: string;
  mimeType: SupportedMime;
  width: number;
  height: number;
}> {
  const rawUrl = await readFileAsDataURL(file);
  const img = await loadImageElement(rawUrl);
  const naturalWidth = Math.max(1, img.naturalWidth || img.width || 800);
  const naturalHeight = Math.max(1, img.naturalHeight || img.height || 600);

  const detectedMime = file.type.toLowerCase();
  if (SUPPORTED_EXCALIDRAW_IMAGE_MIMES.has(detectedMime)) {
    return {
      dataURL: rawUrl,
      mimeType: detectedMime as SupportedMime,
      width: naturalWidth,
      height: naturalHeight,
    };
  }

  // Re-encode non-standard formats (e.g. BMP/HEIC) to PNG so Excalidraw renders reliably
  const canvas = document.createElement('canvas');
  canvas.width = naturalWidth;
  canvas.height = naturalHeight;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error(`Could not process image "${file.name}".`);
  }
  ctx.drawImage(img, 0, 0, naturalWidth, naturalHeight);
  const pngUrl = canvas.toDataURL('image/png');
  canvas.width = 0;
  canvas.height = 0;

  return {
    dataURL: pngUrl,
    mimeType: 'image/png',
    width: naturalWidth,
    height: naturalHeight,
  };
}

function makePageElements(params: {
  x: number;
  y: number;
  width: number;
  height: number;
  fileId: FileId;
  locked: boolean;
  groupPrefix: string;
  withPaperFrame: boolean;
}): NonDeletedExcalidrawElement[] {
  const groupId = createUniqueGroupId(params.groupPrefix);
  const skeletons = params.withPaperFrame
    ? [
        {
          type: 'rectangle' as const,
          x: params.x,
          y: params.y,
          width: params.width,
          height: params.height,
          backgroundColor: '#ffffff',
          strokeColor: '#cbd5e1',
          fillStyle: 'solid' as const,
          strokeWidth: 0.75,
          roughness: 0,
        },
        {
          type: 'image' as const,
          x: params.x,
          y: params.y,
          width: params.width,
          height: params.height,
          fileId: params.fileId,
          status: 'saved' as const,
        },
      ]
    : [
        {
          type: 'image' as const,
          x: params.x,
          y: params.y,
          width: params.width,
          height: params.height,
          fileId: params.fileId,
          status: 'saved' as const,
        },
      ];

  return convertToExcalidrawElements(skeletons).map((el) => {
    const existingCustomData = (el.customData ?? {}) as Record<string, unknown>;
    return newElementWith(el, {
      locked: params.locked,
      groupIds: [groupId],
      customData: { ...existingCustomData, sketchfolioTemplate: true },
    });
  }) as NonDeletedExcalidrawElement[];
}

export async function buildImportedMediaPages(
  filesInput: FileList | File[],
  options: ImportMediaOptions = {}
): Promise<ImportedMediaResult> {
  const inputList = Array.from(filesInput);
  if (inputList.length === 0) {
    throw new Error('No files selected.');
  }

  const startX = options.startX ?? 60;
  let currentY = options.startY ?? 40;
  const targetWidth = options.targetWidth ?? 1280;
  const locked = options.locked ?? true;
  const pageGap = 64;

  const allElements: NonDeletedExcalidrawElement[] = [];
  const filesMap: BinaryFiles = {};
  const filesList: BinaryFileData[] = [];
  let pageCount = 0;

  const firstFile = inputList[0];
  const suggestedName =
    firstFile.name.replace(/\.(pdf|png|jpe?g|webp|gif|svg|bmp|heic|heif)$/i, '') ||
    'Imported Document';

  for (const file of inputList) {
    if (isPdfFile(file)) {
      const arrayBuffer = await file.arrayBuffer();
      const loadingTask = pdfjsLib.getDocument({
        data: new Uint8Array(arrayBuffer),
        standardFontDataUrl: STANDARD_FONT_DATA_URL,
      });
      const pdfDoc = await loadingTask.promise;
      const numPages = pdfDoc.numPages;

      try {
        for (let pageNumber = 1; pageNumber <= numPages; pageNumber++) {
          const page = await pdfDoc.getPage(pageNumber);
          const baseViewport = page.getViewport({ scale: 1 });
          const renderScale = computePdfRenderScale(
            baseViewport.width,
            baseViewport.height,
            numPages
          );
          const viewport = page.getViewport({ scale: renderScale });

          const canvas = document.createElement('canvas');
          canvas.width = Math.max(1, Math.round(viewport.width));
          canvas.height = Math.max(1, Math.round(viewport.height));
          const ctx = canvas.getContext('2d', { alpha: false });
          if (!ctx) {
            throw new Error('Could not create canvas context for PDF rendering.');
          }

          ctx.imageSmoothingEnabled = true;
          ctx.imageSmoothingQuality = 'high';
          // Paint crisp white paper backing before rendering PDF content
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, canvas.width, canvas.height);

          await page.render({
            canvasContext: ctx,
            viewport,
            canvas,
            intent: 'print',
          }).promise;

          const { dataURL, mimeType } = canvasToBestDataUrl(canvas, numPages <= 20);
          canvas.width = 0;
          canvas.height = 0;
          page.cleanup();

          const displayWidth = Math.max(1200, targetWidth);
          const displayHeight = Math.max(
            120,
            Math.round(displayWidth * (viewport.height / Math.max(1, viewport.width)))
          );

          const fileId = createUniqueFileId();
          const now = Date.now();
          const fileData: BinaryFileData = {
            id: fileId,
            mimeType,
            dataURL: dataURL as DataURL,
            created: now,
            lastRetrieved: now,
          };

          filesMap[fileId] = fileData;
          filesList.push(fileData);

          const pageElements = makePageElements({
            x: startX,
            y: currentY,
            width: displayWidth,
            height: displayHeight,
            fileId,
            locked,
            groupPrefix: 'sketchfolio-pdf-page',
            withPaperFrame: true,
          });
          allElements.push(...pageElements);

          currentY += displayHeight + pageGap;
          pageCount += 1;
          options.onProgress?.(pageNumber, numPages);
        }
      } finally {
        await loadingTask.destroy();
      }
    } else if (isImageFile(file)) {
      const normalized = await normalizeImageFile(file);
      const displayWidth =
        normalized.width > targetWidth
          ? targetWidth
          : normalized.width < 360
            ? Math.min(640, normalized.width * 2)
            : normalized.width;
      const displayHeight = Math.max(
        40,
        Math.round(displayWidth * (normalized.height / Math.max(1, normalized.width)))
      );

      const fileId = createUniqueFileId();
      const now = Date.now();
      const fileData: BinaryFileData = {
        id: fileId,
        mimeType: normalized.mimeType,
        dataURL: normalized.dataURL as DataURL,
        created: now,
        lastRetrieved: now,
      };

      filesMap[fileId] = fileData;
      filesList.push(fileData);

      const imageElements = makePageElements({
        x: startX,
        y: currentY,
        width: displayWidth,
        height: displayHeight,
        fileId,
        locked,
        groupPrefix: 'sketchfolio-image',
        withPaperFrame: false,
      });
      allElements.push(...imageElements);

      currentY += displayHeight + pageGap;
      pageCount += 1;
      options.onProgress?.(pageCount, inputList.length);
    } else {
      throw new Error(
        `Unsupported file "${file.name}". Choose a PDF, image, or .excalidraw file.`
      );
    }
  }

  return {
    elements: allElements,
    files: filesMap,
    filesList,
    pageCount,
    suggestedName,
  };
}

export async function createNoteJsonFromImportedMedia(
  filesInput: FileList | File[],
  options: ImportMediaOptions = {}
): Promise<{
  json: string;
  elementsCount: number;
  pageCount: number;
  suggestedName: string;
}> {
  const result = await buildImportedMediaPages(filesInput, options);
  const json = serializeAsJSON(
    result.elements,
    { viewBackgroundColor: '#ffffff' },
    result.files,
    'local'
  );
  return {
    json,
    elementsCount: result.elements.length,
    pageCount: result.pageCount,
    suggestedName: result.suggestedName,
  };
}
