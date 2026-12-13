import {
  FONT_FAMILY,
  convertToExcalidrawElements,
  newElementWith,
  serializeAsJSON,
} from '@excalidraw/excalidraw';
import type { NoteTemplateId } from '../types/notes';

type SkeletonList = NonNullable<Parameters<typeof convertToExcalidrawElements>[0]>;
type LinePoints = NonNullable<Extract<SkeletonList[number], { type: 'line' }>['points']>;

function linePoints(dx: number, dy: number): LinePoints {
  return [
    [0, 0],
    [dx, dy],
  ] as unknown as LinePoints;
}

export interface NoteTemplateMeta {
  id: NoteTemplateId;
  name: string;
  description: string;
}

export function getCurrentDateNoteName(date = new Date()): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export const NOTE_TEMPLATES: NoteTemplateMeta[] = [
  {
    id: 'blank',
    name: 'Blank Canvas',
    description: 'Clean infinite canvas for freehand sketching and diagrams.',
  },
  {
    id: 'notebook_paper',
    name: 'Notebook Paper',
    description: 'Ruled sheet with margin line and locked background for handwriting.',
  },
  {
    id: 'journal',
    name: 'Daily Journal',
    description: 'Dated page with focus, gratitude, to-do list, and ruled reflections.',
  },
  {
    id: 'cornell',
    name: 'Cornell Notes',
    description: 'Structured cue column, main notes section, and summary block.',
  },
  {
    id: 'architecture',
    name: 'System Architecture',
    description: 'Starter boxes and arrows for technical flows and components.',
  },
  {
    id: 'mindmap',
    name: 'Mind Map',
    description: 'Central concept connected to four radial topic branches.',
  },
  {
    id: 'weekly',
    name: 'Weekly Planner',
    description: 'Five-day grid layout for sprint planning and daily notes.',
  },
];

export const NOTEBOOK_COLORS = [
  { name: 'Indigo', hex: '#4F46E5' },
  { name: 'Teal', hex: '#0D9488' },
  { name: 'Amber', hex: '#D97706' },
  { name: 'Rose', hex: '#E11D48' },
  { name: 'Slate', hex: '#475569' },
  { name: 'Emerald', hex: '#059669' },
];

export function createNoteJsonFromTemplate(
  templateId: NoteTemplateId,
  noteTitle: string
): { json: string; elementsCount: number } {
  const title = noteTitle.trim() || 'Untitled Note';

  if (templateId === 'blank') {
    const json = serializeAsJSON([], { viewBackgroundColor: '#ffffff' }, {}, 'local');
    return { json, elementsCount: 0 };
  }

  let skeletons: SkeletonList = [];

  if (templateId === 'notebook_paper') {
    const sheetX = 60;
    const sheetY = 40;
    const sheetWidth = 960;
    const sheetHeight = 1240;
    const marginX = 148;
    const headerBottomY = 128;
    const lineSpacing = 36;

    const ruledLines: SkeletonList = [];
    for (let y = headerBottomY + lineSpacing; y <= sheetY + sheetHeight - 36; y += lineSpacing) {
      ruledLines.push({
        type: 'line',
        x: sheetX,
        y,
        width: sheetWidth,
        height: 0,
        points: linePoints(sheetWidth, 0),
        strokeColor: '#dbeafe',
        strokeWidth: 0.6,
        roughness: 0,
      });
    }

    const punchHoleYs = [220, 640, 1060];
    const punchHoles: SkeletonList = punchHoleYs.map((holeY) => ({
      type: 'ellipse',
      x: sheetX + 26,
      y: holeY,
      width: 22,
      height: 22,
      strokeColor: '#cbd5e1',
      backgroundColor: '#f1f5f9',
      fillStyle: 'solid',
      strokeWidth: 0.75,
      roughness: 0,
    }));

    skeletons = [
      {
        type: 'rectangle',
        x: sheetX,
        y: sheetY,
        width: sheetWidth,
        height: sheetHeight,
        backgroundColor: '#ffffff',
        strokeColor: '#cbd5e1',
        fillStyle: 'solid',
        strokeWidth: 0.75,
        roughness: 0,
      },
      ...ruledLines,
      {
        type: 'line',
        x: sheetX,
        y: headerBottomY,
        width: sheetWidth,
        height: 0,
        points: linePoints(sheetWidth, 0),
        strokeColor: '#94a3b8',
        strokeWidth: 0.9,
        roughness: 0,
      },
      {
        type: 'line',
        x: marginX,
        y: sheetY,
        width: 0,
        height: sheetHeight,
        points: linePoints(0, sheetHeight),
        strokeColor: '#fca5a5',
        strokeWidth: 0.85,
        roughness: 0,
      },
      ...punchHoles,
      {
        type: 'text',
        x: marginX + 22,
        y: sheetY + 34,
        text: title,
        fontSize: 24,
        fontFamily: FONT_FAMILY.Helvetica,
        strokeColor: '#0f172a',
      },
    ];
  } else if (templateId === 'journal') {
    const sheetX = 60;
    const sheetY = 40;
    const sheetWidth = 960;
    const sheetHeight = 1340;
    const contentX = sheetX + 36;
    const contentWidth = sheetWidth - 72;

    const readableDate = new Intl.DateTimeFormat(undefined, {
      weekday: 'long',
      month: 'long',
      day: 'numeric',
      year: 'numeric',
    }).format(new Date());

    const todoColumnX = contentX;
    const todoColumnWidth = 328;
    const todoItems: SkeletonList = [];
    for (let i = 0; i < 11; i++) {
      const rowY = 424 + i * 66;
      todoItems.push(
        {
          type: 'rectangle',
          x: todoColumnX + 18,
          y: rowY,
          width: 20,
          height: 20,
          backgroundColor: '#ffffff',
          strokeColor: '#64748b',
          fillStyle: 'solid',
          strokeWidth: 1,
          roughness: 0,
        },
        {
          type: 'line',
          x: todoColumnX + 50,
          y: rowY + 20,
          width: todoColumnWidth - 70,
          height: 0,
          points: linePoints(todoColumnWidth - 70, 0),
          strokeColor: '#cbd5e1',
          strokeWidth: 0.75,
          roughness: 0,
        }
      );
    }

    const notesColumnX = contentX + todoColumnWidth + 24;
    const notesColumnWidth = contentWidth - todoColumnWidth - 24;
    const journalLines: SkeletonList = [];
    for (let y = 434; y <= 1156; y += 38) {
      journalLines.push({
        type: 'line',
        x: notesColumnX,
        y,
        width: notesColumnWidth,
        height: 0,
        points: linePoints(notesColumnWidth, 0),
        strokeColor: '#e2e8f0',
        strokeWidth: 0.65,
        roughness: 0,
      });
    }

    skeletons = [
      {
        type: 'rectangle',
        x: sheetX,
        y: sheetY,
        width: sheetWidth,
        height: sheetHeight,
        backgroundColor: '#fffdf8',
        strokeColor: '#cbd5e1',
        fillStyle: 'solid',
        strokeWidth: 0.75,
        roughness: 0,
      },
      {
        type: 'text',
        x: contentX,
        y: sheetY + 28,
        text: title,
        fontSize: 28,
        fontFamily: FONT_FAMILY.Helvetica,
        strokeColor: '#0f172a',
      },
      {
        type: 'text',
        x: contentX,
        y: sheetY + 68,
        text: readableDate,
        fontSize: 15,
        fontFamily: FONT_FAMILY.Helvetica,
        strokeColor: '#64748b',
      },
      {
        type: 'line',
        x: contentX,
        y: sheetY + 100,
        width: contentWidth,
        height: 0,
        points: linePoints(contentWidth, 0),
        strokeColor: '#cbd5e1',
        strokeWidth: 0.9,
        roughness: 0,
      },
      {
        type: 'rectangle',
        x: contentX,
        y: 162,
        width: 432,
        height: 182,
        backgroundColor: '#f8fafc',
        strokeColor: '#cbd5e1',
        fillStyle: 'solid',
        strokeWidth: 0.8,
        roughness: 0,
      },
      {
        type: 'text',
        x: contentX + 16,
        y: 178,
        text: 'FOCUS & INTENTIONS',
        fontSize: 14,
        fontFamily: FONT_FAMILY.Helvetica,
        strokeColor: '#4f46e5',
      },
      {
        type: 'rectangle',
        x: contentX + 456,
        y: 162,
        width: 432,
        height: 182,
        backgroundColor: '#fefce8',
        strokeColor: '#fde68a',
        fillStyle: 'solid',
        strokeWidth: 0.8,
        roughness: 0,
      },
      {
        type: 'text',
        x: contentX + 472,
        y: 178,
        text: 'GRATITUDE & HIGHLIGHTS',
        fontSize: 14,
        fontFamily: FONT_FAMILY.Helvetica,
        strokeColor: '#b45309',
      },
      {
        type: 'rectangle',
        x: todoColumnX,
        y: 364,
        width: todoColumnWidth,
        height: 804,
        backgroundColor: '#f8fafc',
        strokeColor: '#cbd5e1',
        fillStyle: 'solid',
        strokeWidth: 0.8,
        roughness: 0,
      },
      {
        type: 'text',
        x: todoColumnX + 18,
        y: 380,
        text: 'TO-DO LIST',
        fontSize: 14,
        fontFamily: FONT_FAMILY.Helvetica,
        strokeColor: '#0f172a',
      },
      ...todoItems,
      {
        type: 'text',
        x: notesColumnX,
        y: 380,
        text: 'THOUGHTS & REFLECTIONS',
        fontSize: 14,
        fontFamily: FONT_FAMILY.Helvetica,
        strokeColor: '#475569',
      },
      ...journalLines,
      {
        type: 'rectangle',
        x: contentX,
        y: 1192,
        width: contentWidth,
        height: 152,
        backgroundColor: '#f0fdf4',
        strokeColor: '#bbf7d0',
        fillStyle: 'solid',
        strokeWidth: 0.8,
        roughness: 0,
      },
      {
        type: 'text',
        x: contentX + 16,
        y: 1208,
        text: "TODAY'S WIN & TOMORROW'S PRIORITY",
        fontSize: 14,
        fontFamily: FONT_FAMILY.Helvetica,
        strokeColor: '#15803d',
      },
    ];
  } else if (templateId === 'cornell') {
    skeletons = [
      {
        type: 'rectangle',
        x: 80,
        y: 60,
        width: 960,
        height: 76,
        backgroundColor: '#eef2ff',
        strokeColor: '#4f46e5',
        fillStyle: 'solid',
        roughness: 1,
        label: {
          text: `${title} — Topic & Date`,
          fontSize: 22,
          strokeColor: '#1e1b4b',
        },
      },
      {
        type: 'rectangle',
        x: 80,
        y: 152,
        width: 260,
        height: 460,
        backgroundColor: '#f8fafc',
        strokeColor: '#64748b',
        fillStyle: 'solid',
        roughness: 1,
      },
      {
        type: 'text',
        x: 100,
        y: 170,
        text: 'CUES & QUESTIONS',
        fontSize: 16,
        fontFamily: FONT_FAMILY.Helvetica,
        strokeColor: '#475569',
      },
      {
        type: 'rectangle',
        x: 356,
        y: 152,
        width: 684,
        height: 460,
        backgroundColor: '#ffffff',
        strokeColor: '#64748b',
        fillStyle: 'solid',
        roughness: 1,
      },
      {
        type: 'text',
        x: 378,
        y: 170,
        text: 'MAIN NOTES & DIAGRAMS',
        fontSize: 16,
        fontFamily: FONT_FAMILY.Helvetica,
        strokeColor: '#475569',
      },
      {
        type: 'rectangle',
        x: 80,
        y: 628,
        width: 960,
        height: 150,
        backgroundColor: '#f8fafc',
        strokeColor: '#64748b',
        fillStyle: 'solid',
        roughness: 1,
      },
      {
        type: 'text',
        x: 100,
        y: 646,
        text: 'KEY TAKEAWAYS & SUMMARY',
        fontSize: 16,
        fontFamily: FONT_FAMILY.Helvetica,
        strokeColor: '#475569',
      },
    ];
  } else if (templateId === 'architecture') {
    skeletons = [
      {
        type: 'text',
        x: 120,
        y: 60,
        text: title,
        fontSize: 28,
        fontFamily: FONT_FAMILY.Helvetica,
        strokeColor: '#0f172a',
      },
      {
        type: 'rectangle',
        id: 'arch_client',
        x: 120,
        y: 180,
        width: 190,
        height: 90,
        backgroundColor: '#e0e7ff',
        strokeColor: '#4f46e5',
        fillStyle: 'solid',
        label: { text: 'Web Client' },
      },
      {
        type: 'rectangle',
        id: 'arch_gateway',
        x: 410,
        y: 180,
        width: 190,
        height: 90,
        backgroundColor: '#ccfbf1',
        strokeColor: '#0d9488',
        fillStyle: 'solid',
        label: { text: 'API Gateway' },
      },
      {
        type: 'rectangle',
        id: 'arch_service',
        x: 700,
        y: 120,
        width: 200,
        height: 90,
        backgroundColor: '#fef3c7',
        strokeColor: '#d97706',
        fillStyle: 'solid',
        label: { text: 'Core Service' },
      },
      {
        type: 'rectangle',
        id: 'arch_db',
        x: 700,
        y: 260,
        width: 200,
        height: 90,
        backgroundColor: '#f1f5f9',
        strokeColor: '#475569',
        fillStyle: 'solid',
        label: { text: 'Storage / DB' },
      },
      {
        type: 'arrow',
        x: 310,
        y: 225,
        width: 100,
        height: 0,
        start: { id: 'arch_client' },
        end: { id: 'arch_gateway' },
      },
      {
        type: 'arrow',
        x: 600,
        y: 210,
        width: 100,
        height: -45,
        start: { id: 'arch_gateway' },
        end: { id: 'arch_service' },
      },
      {
        type: 'arrow',
        x: 600,
        y: 240,
        width: 100,
        height: 65,
        start: { id: 'arch_gateway' },
        end: { id: 'arch_db' },
      },
    ];
  } else if (templateId === 'mindmap') {
    skeletons = [
      {
        type: 'ellipse',
        id: 'mm_center',
        x: 430,
        y: 260,
        width: 220,
        height: 110,
        backgroundColor: '#e0e7ff',
        strokeColor: '#4f46e5',
        fillStyle: 'solid',
        label: { text: title, fontSize: 20 },
      },
      {
        type: 'rectangle',
        id: 'mm_n1',
        x: 120,
        y: 120,
        width: 180,
        height: 76,
        backgroundColor: '#fef3c7',
        strokeColor: '#d97706',
        fillStyle: 'solid',
        label: { text: 'Core Goals' },
      },
      {
        type: 'rectangle',
        id: 'mm_n2',
        x: 760,
        y: 120,
        width: 180,
        height: 76,
        backgroundColor: '#ccfbf1',
        strokeColor: '#0d9488',
        fillStyle: 'solid',
        label: { text: 'Key Questions' },
      },
      {
        type: 'rectangle',
        id: 'mm_n3',
        x: 120,
        y: 430,
        width: 180,
        height: 76,
        backgroundColor: '#ffe4e6',
        strokeColor: '#e11d48',
        fillStyle: 'solid',
        label: { text: 'References' },
      },
      {
        type: 'rectangle',
        id: 'mm_n4',
        x: 760,
        y: 430,
        width: 180,
        height: 76,
        backgroundColor: '#d1fae5',
        strokeColor: '#059669',
        fillStyle: 'solid',
        label: { text: 'Next Actions' },
      },
      {
        type: 'arrow',
        x: 430,
        y: 280,
        width: -130,
        height: -110,
        start: { id: 'mm_center' },
        end: { id: 'mm_n1' },
      },
      {
        type: 'arrow',
        x: 650,
        y: 280,
        width: 110,
        height: -110,
        start: { id: 'mm_center' },
        end: { id: 'mm_n2' },
      },
      {
        type: 'arrow',
        x: 430,
        y: 350,
        width: -130,
        height: 110,
        start: { id: 'mm_center' },
        end: { id: 'mm_n3' },
      },
      {
        type: 'arrow',
        x: 650,
        y: 350,
        width: 110,
        height: 110,
        start: { id: 'mm_center' },
        end: { id: 'mm_n4' },
      },
    ];
  } else if (templateId === 'weekly') {
    const days = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'];
    skeletons = [
      {
        type: 'text',
        x: 60,
        y: 50,
        text: `${title} — Weekly Overview`,
        fontSize: 26,
        fontFamily: FONT_FAMILY.Helvetica,
        strokeColor: '#0f172a',
      },
      ...days.flatMap((day, idx) => {
        const x = 60 + idx * 212;
        return [
          {
            type: 'rectangle' as const,
            x,
            y: 110,
            width: 196,
            height: 54,
            backgroundColor: '#eef2ff',
            strokeColor: '#4f46e5',
            fillStyle: 'solid' as const,
            label: { text: day, fontSize: 18 },
          },
          {
            type: 'rectangle' as const,
            x,
            y: 172,
            width: 196,
            height: 440,
            backgroundColor: '#ffffff',
            strokeColor: '#94a3b8',
            fillStyle: 'solid' as const,
          },
        ];
      }),
    ];
  }

  const elements = convertToExcalidrawElements(skeletons).map((el) => {
    if (el.type === 'text' && !el.containerId) {
      return newElementWith(el, {
        locked: true,
        width: Math.ceil(el.width * 1.35 + 48),
      });
    }
    return newElementWith(el, { locked: true });
  });
  const json = serializeAsJSON(elements, { viewBackgroundColor: '#ffffff' }, {}, 'local');
  return { json, elementsCount: elements.length };
}
