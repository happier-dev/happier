import { z } from '../../zodRuntimePolicy.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';

export const ImageMarkColorV1Schema = lazyZodSchema(() => z.enum(['red', 'orange', 'yellow', 'green', 'blue', 'purple', 'ink']));
export const ImageMarkSizeV1Schema = lazyZodSchema(() => z.enum(['s', 'm', 'l']));
export const ImagePointV1Schema = lazyZodSchema(() => z.strictObject({ x: z.number(), y: z.number() }));
export const ImageRectV1Schema = lazyZodSchema(() => z.strictObject({
  x: z.number(), y: z.number(), width: z.number().check(z.positive()), height: z.number().check(z.positive()),
}));
export const ImageMarksImageV1Schema = lazyZodSchema(() => z.strictObject({
  width: z.number().check(z.positive()), height: z.number().check(z.positive()), scale: z.number().check(z.positive()),
}));
const boxKinds = ['rectangle', 'ellipse'] as const;
const strokeKinds = ['freehand', 'highlighter'] as const;

function createImageMarkVariants() {
  const identity = { id: z.string().check(z.minLength(1)) };
  const style = { color: ImageMarkColorV1Schema, size: ImageMarkSizeV1Schema };
  const arrow = z.strictObject({ ...identity, ...style, kind: z.literal('arrow'), from: ImagePointV1Schema, to: ImagePointV1Schema });
  const box = z.strictObject({ ...identity, ...style, kind: z.enum(boxKinds), rect: ImageRectV1Schema });
  const stroke = z.strictObject({ ...identity, ...style, kind: z.enum(strokeKinds), points: z.array(ImagePointV1Schema).check(z.minLength(1)) });
  const other = [
    z.strictObject({ ...identity, ...style, kind: z.literal('text'), at: ImagePointV1Schema, text: z.string() }),
    // A numbered step may carry the person's note for the agent; numbers alone are fine.
    z.strictObject({ ...identity, ...style, kind: z.literal('step'), at: ImagePointV1Schema, note: z.optional(z.string()) }),
    z.strictObject({ ...identity, kind: z.literal('blur'), rect: ImageRectV1Schema, size: ImageMarkSizeV1Schema }),
    z.strictObject({ ...identity, kind: z.literal('element'), rect: ImageRectV1Schema, label: z.string(), color: ImageMarkColorV1Schema }),
  ] as const;
  return { arrow, box, stroke, other };
}

export const ImageMarkV1Schema = lazyZodSchema(() => {
  const { arrow, box, stroke, other } = createImageMarkVariants();
  return z.discriminatedUnion('kind', [
    arrow,
    z.strictObject({ ...box.shape, kind: z.literal(boxKinds[0]) }),
    z.strictObject({ ...box.shape, kind: z.literal(boxKinds[1]) }),
    z.strictObject({ ...stroke.shape, kind: z.literal(strokeKinds[0]) }),
    z.strictObject({ ...stroke.shape, kind: z.literal(strokeKinds[1]) }),
    ...other,
  ]);
});

export const ImageMarkVoiceV1Schema = lazyZodSchema(() => {
  const { arrow, box, stroke, other } = createImageMarkVariants();
  return z.discriminatedUnion('kind', [arrow, box, stroke, ...other]);
});
export const ImageMarksDocumentV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1), image: ImageMarksImageV1Schema, crop: z.optional(ImageRectV1Schema), marks: z.array(ImageMarkV1Schema),
}).check(z.refine(doc => new Set(doc.marks.map(mark => mark.id)).size === doc.marks.length, { message: 'Duplicate mark identity' })));

export const ImageMarksOperationV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('mark.add'), mark: ImageMarkV1Schema }),
  z.strictObject({ kind: z.literal('mark.update'), mark: ImageMarkV1Schema }),
  z.strictObject({ kind: z.literal('mark.remove'), id: z.string().check(z.minLength(1)) }),
  z.strictObject({ kind: z.literal('mark.reorder'), id: z.string().check(z.minLength(1)), index: z.number().check(z.int(), z.nonnegative()) }),
  z.strictObject({ kind: z.literal('crop.set'), rect: ImageRectV1Schema }),
  z.strictObject({ kind: z.literal('crop.clear') }),
  z.strictObject({ kind: z.literal('reset') }),
]));

export type ImageMarkColorV1 = z.infer<typeof ImageMarkColorV1Schema>;
export type ImageMarkSizeV1 = z.infer<typeof ImageMarkSizeV1Schema>;
export type ImagePointV1 = z.infer<typeof ImagePointV1Schema>;
export type ImageRectV1 = z.infer<typeof ImageRectV1Schema>;
export type ImageMarksImageV1 = z.infer<typeof ImageMarksImageV1Schema>;
export type ImageMarkV1 = z.infer<typeof ImageMarkV1Schema>;
export type ImageMarksDocumentV1 = z.infer<typeof ImageMarksDocumentV1Schema>;
export type ImageMarksOperationV1 = z.infer<typeof ImageMarksOperationV1Schema>;

export function hasBlur(document: ImageMarksDocumentV1): boolean {
  return countBlurMarks(document) > 0;
}
export function countBlurMarks(document: ImageMarksDocumentV1): number {
  let count = 0;
  for (const mark of document.marks) if (mark.kind === 'blur') count += 1;
  return count;
}
export function isEmptyEdit(document: ImageMarksDocumentV1): boolean {
  return document.marks.length === 0 && document.crop === undefined;
}
export function stepNumbers(document: ImageMarksDocumentV1): Readonly<Record<string, number>> {
  const numbers: Record<string, number> = {};
  let next = 1;
  for (const mark of document.marks) if (mark.kind === 'step') numbers[mark.id] = next++;
  return numbers;
}

/**
 * The agent's words for a picture's numbered steps: a lead line naming them ("Numbered marks:", or the caller's
 * label such as "Numbered marks on [Image #1]"), then "N. note" in number order from `firstNumber` (a video
 * frame may continue its message's numbering). A step without a note reads "N. (no note)" so the list matches
 * the picture. When a caller supplies a visibility predicate, omitted steps keep their places in the numbering.
 */
export function formatStepNotes(document: ImageMarksDocumentV1, options: Readonly<{
  firstNumber?: number;
  label?: string;
  includeStep?: (mark: Extract<ImageMarkV1, { kind: 'step' }>) => boolean;
}> = {}): string | null {
  const lines: string[] = [];
  let next = options.firstNumber ?? 1;
  for (const mark of document.marks) {
    if (mark.kind !== 'step') continue;
    const number = next++;
    if (options.includeStep && !options.includeStep(mark)) continue;
    const note = mark.note?.trim() ?? '';
    lines.push(`${number}. ${note ? note.split('\n').join('\n   ') : '(no note)'}`);
  }
  return lines.length > 0 ? [`${options.label ?? 'Numbered marks'}:`, ...lines].join('\n') : null;
}

type ImageSize = Readonly<{ width: number; height: number }>;
/** The side Voice's model counts on every picture: positions are thousandths of its width and height. */
export const NORMALIZED_IMAGE_SIZE_V1: ImageSize = { width: 1000, height: 1000 };

/** The same mark on the same picture, counted at another size, in whole numbers. */
export function resizeImageMark(mark: ImageMarkV1, from: ImageSize, to: ImageSize): ImageMarkV1 {
  const x = (value: number) => Math.round(value * to.width / from.width);
  const y = (value: number) => Math.round(value * to.height / from.height);
  const point = (value: ImagePointV1): ImagePointV1 => ({ x: x(value.x), y: y(value.y) });
  switch (mark.kind) {
    case 'arrow': return { ...mark, from: point(mark.from), to: point(mark.to) };
    case 'freehand':
    case 'highlighter': return { ...mark, points: mark.points.map(point) };
    case 'text':
    case 'step': return { ...mark, at: point(mark.at) };
    default: return { ...mark, rect: { ...point(mark.rect), width: Math.max(1, x(mark.rect.width)), height: Math.max(1, y(mark.rect.height)) } };
  }
}

/** Admitted operations share one owner between interactive edits and headless Actions. */
export function applyImageMarksOperations(document: ImageMarksDocumentV1, operations: readonly ImageMarksOperationV1[]): ImageMarksDocumentV1 {
  let next = document;
  for (const operation of operations) {
    switch (operation.kind) {
      case 'mark.add':
        if (next.marks.some(mark => mark.id === operation.mark.id)) throw new Error('Duplicate mark identity');
        next = { ...next, marks: [...next.marks, operation.mark] };
        break;
      case 'mark.update': {
        const index = next.marks.findIndex(mark => mark.id === operation.mark.id);
        if (index >= 0 && next.marks[index] !== operation.mark) next = { ...next, marks: next.marks.map((mark, i) => i === index ? operation.mark : mark) };
        break;
      }
      case 'mark.remove':
        if (next.marks.some(mark => mark.id === operation.id)) next = { ...next, marks: next.marks.filter(mark => mark.id !== operation.id) };
        break;
      case 'mark.reorder': {
        const index = next.marks.findIndex(mark => mark.id === operation.id);
        const destination = Math.min(operation.index, next.marks.length - 1);
        if (index < 0 || index === destination) break;
        const marks = [...next.marks];
        const [mark] = marks.splice(index, 1);
        marks.splice(destination, 0, mark!);
        next = { ...next, marks };
        break;
      }
      case 'crop.set': next = { ...next, crop: operation.rect }; break;
      case 'crop.clear': {
        if (!next.crop) break;
        const { crop: _crop, ...uncropped } = next;
        next = uncropped;
        break;
      }
      case 'reset': if (!isEmptyEdit(next)) next = { v: 1, image: next.image, marks: [] }; break;
    }
  }
  return next;
}
