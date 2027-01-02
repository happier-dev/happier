import {
    defineProtocolArray as array,
    defineProtocolLiteral as literal,
    defineProtocolNumber as number,
    defineProtocolObject as object,
    defineProtocolString as string,
    defineProtocolUnion as union,
} from '@happier-dev/plugin-sdk/protocol';
import type { PptxOperation } from './pptx.js';
import type { PptxPicturePlace } from './pptxPicture.js';
import { type OfficePlace, OfficeAddressSchema, OfficeHashSchema, OfficePlaceSchema, OfficeReadAddressSchema, OfficeSourceSchema, WorkspaceOfficeSourceSchema } from './address.js';

const closed = { policy: 'closed' } as const;
const nonempty = string({ minLength: 1 });
const changeId = string({ pattern: '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' });
const value = union([string(), number(), literal(true), literal(false), literal(null)]);
const cellRef = string({ pattern: '^[A-Za-z]+[1-9][0-9]*$' });
const pptxPlace = object({ format: literal('pptx'), slide: number({ integer: true, minimum: 0 }), shapeId: nonempty }, closed);
const boolean = union([literal(true), literal(false)]);
export const OfficeCellExcerptSchema = object({
    ref: cellRef,
    value,
    text: string().optional(),
    name: string().optional(),
}, closed);
const delta = object({
    place: OfficePlaceSchema, label: nonempty, before: value, after: value,
    name: nonempty.optional(), beforeText: string().optional(), afterText: string().optional(),
    part: union([literal('picture'), literal('pictureDescription')]).optional(),
    // The picture that was replaced, and the slides, counted from 1, that still show it.
    pictureBefore: object({ part: nonempty, slides: array(number({ integer: true, minimum: 1 }), { minItems: 1 }).optional() }, closed).optional(),
}, closed);
const groupId = OfficeHashSchema;
const version = object({ sha256: OfficeHashSchema, revision: nonempty.optional() }, closed);

const officeChange = {
    changeId, source: OfficeSourceSchema, before: version, after: version,
    groupId: groupId.optional(),
    changes: array(delta), consequences: array(delta), notices: array(nonempty),
};
export const OfficeChangeSchema = object(officeChange, closed);
export const OfficeChangeRecordSchema = object({
    ...officeChange, groupOrder: number().optional(), previousPictureParts: array(nonempty).optional(),
}, closed);

const previousPictureMayRemain = literal(true).optional();

const trackedCopy = object({ changeId, afterSha256: OfficeHashSchema, hadPriorRevisions: boolean }, closed);

// The question shows a place to write from these fields as they are, so paragraphs and slides count from 1 here.
const writtenSlide = { format: literal('pptx'), slideNumber: number({ integer: true, minimum: 1 }), shapeId: nonempty };
// `text`: the present words. The question shows them, and the edit refuses when the file holds others.
const writtenParagraph = object({ format: literal('docx'), paragraphNumber: number({ integer: true, minimum: 1 }), text: string(),
    // The paragraph as the page counts it for a reader, as Inspect gives it. It is checked like the words.
    shownAs: object({ paragraph: number({ integer: true, minimum: 1 }), under: nonempty.optional() }, closed).optional(),
}, closed);
const writtenSlideText = object({ ...writtenSlide, text: string() }, closed);
const writtenText = union([writtenParagraph, writtenSlideText]);
// `picture`: which picture of the slide this is, as Inspect names it. It is checked like the words.
const writtenPicture = object({ ...writtenSlide, picture: nonempty }, closed);

export const OfficeInspectInputSchema = union([
    object({ groupId }, closed),
    object({ address: OfficeReadAddressSchema }, closed),
    object({ changeId }, closed),
    object({ changeId, copyPair: object({ afterSha256: OfficeHashSchema }, closed), source: WorkspaceOfficeSourceSchema.optional() }, closed),
    object({ changeId, pictureBefore: pptxPlace, source: WorkspaceOfficeSourceSchema.optional() }, closed),
    object({ source: OfficeSourceSchema, changeId: changeId.optional(), observedSha256: OfficeHashSchema.optional() }, closed),
]);
export const OfficeInspectResultSchema = union([
    object({ kind: literal('review_group'), changes: array(object({
        changeId, source: OfficeSourceSchema, name: nonempty, place: OfficePlaceSchema, label: nonempty,
    }, closed)), unreadableFileCount: number({ integer: true, minimum: 0 }) }, closed),
    object({ kind: literal('no_review'), notices: array(nonempty).optional(), trackedCopy: trackedCopy.optional(), previousPictureMayRemain }, closed),
    object({ kind: literal('docx_copy_pair'), beforeBase64: nonempty, afterBase64: nonempty }, closed),
    object({ kind: literal('picture_before'), contentType: nonempty, base64: nonempty }, closed),
    object({ kind: literal('inspected'), address: OfficeAddressSchema,
        picture: object({ description: string(), replaceable: boolean, reason: nonempty.optional() }, closed),
        operationPlace: writtenPicture.optional(),
    }, closed),
    object({ kind: literal('inspected'), address: OfficeAddressSchema,
        pptxText: object({ text: string(), editable: boolean }, closed),
        operationPlace: writtenSlideText,
    }, closed),
    object({
        kind: literal('inspected'), address: OfficeAddressSchema, sheets: array(nonempty),
        cells: array(object({ ref: cellRef, value, formula: string().optional(), name: nonempty.optional(), text: string().optional() }, closed)),
    }, closed),
    object({
        kind: literal('inspected'), address: OfficeAddressSchema,
        outline: array(object({ paragraph: number({ integer: true, minimum: 0 }), text: string(), level: number() }, closed)),
        paragraphs: array(object({ paragraph: number({ integer: true, minimum: 0 }), text: string() }, closed)),
        operationPlace: writtenParagraph,
    }, closed),
    object({
        kind: literal('review'), state: union([literal('prepared'), literal('original'), literal('changed')]),
        change: OfficeChangeSchema, trackedCopy: trackedCopy.optional(), previousPictureMayRemain,
    }, closed),
    object({ kind: literal('review'), state: literal('could_not_check'), code: nonempty, change: OfficeChangeSchema.optional() }, closed),
]);

const setCells = object({
    kind: literal('setCells'),
    sheet: nonempty,
    // `was`: what the Agent read in the cell (a formula as "=…"). The question shows it, and the edit refuses when the cell holds something else.
    cells: array(object({ ref: cellRef, value, was: value }, closed), { minItems: 1 }),
}, closed);
const replaceText = object({ kind: literal('replaceText'), text: string(), match: nonempty.optional(), place: writtenText }, closed);
// `kind`: the question can't show the picture's own data, so it says that it came with the request.
const pictureImage = union([object({ path: nonempty }, closed), object({ kind: literal('sent'), base64: nonempty }, closed)]);
const replacePicture = union([
    object({ kind: literal('replacePicture'), place: writtenPicture, image: pictureImage, description: string().optional() }, closed),
    object({ kind: literal('replacePicture'), place: writtenPicture, description: string() }, closed),
]);
// One sheet per call, so every cell in the question belongs to the sheet it names.
const editOperations = union([array(setCells, { minItems: 1, maxItems: 1 }), array(union([replaceText, replacePicture]), { minItems: 1 })]);
// One object, so a call that leaves something out is told what is missing. `joins` names the open change of a presentation this one becomes part of.
export const OfficeEditInputSchema = object({
    address: OfficeAddressSchema, changeId: changeId.optional(), joins: changeId.optional(), operations: editOperations,
}, closed);
/** The person's answer to an open change or the warning carried to their typed edition. */
export const OfficeSettleInputSchema = union([
    object({ groupId, operation: object({ kind: union([literal('undo'), literal('keep')]) }, closed) }, closed),
    object({ changeId, source: WorkspaceOfficeSourceSchema.optional(),
        operation: object({ kind: union([literal('undo'), literal('applyAgain'), literal('keep')]) }, closed),
    }, closed),
    object({ source: WorkspaceOfficeSourceSchema,
        typedSave: object({ fromSha256: OfficeHashSchema, toSha256: OfficeHashSchema }, closed),
    }, closed),
]);
export const OfficeEditResultSchema = union([
    object({ kind: literal('edited'), change: OfficeChangeSchema }, closed),
    object({ kind: literal('undone'), change: OfficeChangeSchema }, closed),
    object({ kind: literal('kept'), previousPictureMayRemain }, closed),
]);

export const OfficeSettleResultSchema = union([
    OfficeEditResultSchema,
    object({ kind: literal('settled_group'), files: array(union([
        object({ name: nonempty, source: OfficeSourceSchema, status: literal('done'), previousPictureMayRemain }, closed),
        object({ name: nonempty, source: OfficeSourceSchema, status: literal('changed_meanwhile'), code: nonempty }, closed),
        object({ name: nonempty, source: OfficeSourceSchema, status: literal('not_reachable'), code: nonempty }, closed),
        // The person may not be allowed to see it, so nothing says which file it is.
        object({ status: literal('not_reachable'), code: nonempty }, closed),
    ])) }, closed),
]);

export type OfficeChange = ReturnType<typeof OfficeChangeSchema.parse>;
export type OfficeChangeRecord = ReturnType<typeof OfficeChangeRecordSchema.parse>;
export type OfficeInspectInput = ReturnType<typeof OfficeInspectInputSchema.parse>;
export type OfficeInspectResult = ReturnType<typeof OfficeInspectResultSchema.parse>;
export type OfficeEditInput = ReturnType<typeof OfficeEditInputSchema.parse>;
export type OfficeSettleInput = ReturnType<typeof OfficeSettleInputSchema.parse>;
export type OfficeSettleResult = ReturnType<typeof OfficeSettleResultSchema.parse>;
export type OfficeEditResult = ReturnType<typeof OfficeEditResultSchema.parse>;
/** An operation at the place the engine reads, counted from 0. */
export type ReplaceTextOperation = Omit<ReturnType<typeof replaceText.parse>, 'place'>
    & Pick<ReturnType<typeof writtenParagraph.parse>, 'shownAs'> & { place: Extract<OfficePlace, { format: 'docx' }> | PptxPicturePlace & { text: string } };
export type OfficeEditOperation = SetCells | ReplaceTextOperation
    | Omit<Extract<PptxOperation, { kind: 'replacePicture' }>, 'place'> & { place: PptxPicturePlace & { picture: string } };
type SetCells = ReturnType<typeof setCells.parse>;
type SetCell = SetCells['cells'][number];
/** The page saves typed cells itself, against the file it opened, so it leaves `was` out. */
export type XlsxOperation = Omit<SetCells, 'cells'> & { cells: readonly (Omit<SetCell, 'was'> & Partial<Pick<SetCell, 'was'>>)[] };
export type XlsxValue = ReturnType<typeof value.parse>;
