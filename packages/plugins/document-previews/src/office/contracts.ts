import {
    defineProtocolArray as array,
    defineProtocolLiteral as literal,
    defineProtocolNumber as number,
    defineProtocolObject as object,
    defineProtocolString as string,
    defineProtocolUnion as union,
} from '@happier-dev/plugin-sdk/protocol';
import { OfficeAddressSchema, OfficeHashSchema, OfficePlaceSchema, OfficeReadAddressSchema, OfficeSourceSchema } from './address.js';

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
}, closed);
const version = object({ sha256: OfficeHashSchema, revision: nonempty.optional() }, closed);

const officeChange = {
    changeId, source: OfficeSourceSchema, before: version, after: version,
    changes: array(delta), consequences: array(delta), notices: array(nonempty),
};
export const OfficeChangeSchema = object(officeChange, closed);
export const OfficeChangeRecordSchema = object({ ...officeChange, previousPictureParts: array(nonempty).optional() }, closed);

const previousPictureMayRemain = literal(true).optional();

const trackedCopy = object({ changeId, afterSha256: OfficeHashSchema, hadPriorRevisions: boolean }, closed);

export const OfficeInspectInputSchema = union([
    object({ address: OfficeReadAddressSchema }, closed),
    object({ changeId }, closed),
    object({ changeId, copyPair: object({ afterSha256: OfficeHashSchema }, closed) }, closed),
    object({ changeId, pictureBefore: pptxPlace }, closed),
    object({ source: OfficeSourceSchema, changeId: changeId.optional(), observedSha256: OfficeHashSchema.optional() }, closed),
]);
export const OfficeInspectResultSchema = union([
    object({ kind: literal('no_review'), notices: array(nonempty).optional(), trackedCopy: trackedCopy.optional(), previousPictureMayRemain }, closed),
    object({ kind: literal('docx_copy_pair'), beforeBase64: nonempty, afterBase64: nonempty }, closed),
    object({ kind: literal('picture_before'), contentType: nonempty, base64: nonempty }, closed),
    object({ kind: literal('inspected'), address: OfficeAddressSchema,
        picture: object({ description: string(), replaceable: boolean, reason: nonempty.optional() }, closed),
    }, closed),
    object({ kind: literal('inspected'), address: OfficeAddressSchema,
        pptxText: object({ text: string(), editable: boolean }, closed),
    }, closed),
    object({
        kind: literal('inspected'), address: OfficeAddressSchema, sheets: array(nonempty),
        cells: array(object({ ref: cellRef, value, formula: string().optional(), name: nonempty.optional(), text: string().optional() }, closed)),
    }, closed),
    object({
        kind: literal('inspected'), address: OfficeAddressSchema,
        outline: array(object({ paragraph: number({ integer: true, minimum: 0 }), text: string(), level: number() }, closed)),
        paragraphs: array(object({ paragraph: number({ integer: true, minimum: 0 }), text: string() }, closed)),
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
    cells: array(object({ ref: cellRef, value, was: value.optional() }, closed), { minItems: 1 }),
}, closed);
const replaceText = object({
    kind: literal('replaceText'), place: OfficePlaceSchema, text: string(), match: nonempty.optional(),
}, closed);
const pictureImage = union([object({ path: nonempty }, closed), object({ base64: nonempty }, closed)]);
const replacePicture = union([
    object({ kind: literal('replacePicture'), place: pptxPlace, image: pictureImage, description: string().optional() }, closed),
    object({ kind: literal('replacePicture'), place: pptxPlace, description: string() }, closed),
]);
const editOperation = union([setCells, replaceText, replacePicture]);
export const OfficeEditInputSchema = union([
    object({ address: OfficeAddressSchema, changeId: changeId.optional(), operations: array(editOperation, { minItems: 1 }) }, closed),
    object({ address: OfficeAddressSchema, joins: changeId, operations: array(union([replaceText, replacePicture]), { minItems: 1 }) }, closed),
    object({ changeId,
        operation: object({ kind: union([literal('undo'), literal('applyAgain'), literal('keep')]) }, closed) }, closed),
]);
export const OfficeEditResultSchema = union([
    object({ kind: literal('edited'), change: OfficeChangeSchema }, closed),
    object({ kind: literal('undone'), change: OfficeChangeSchema }, closed),
    object({ kind: literal('kept'), previousPictureMayRemain }, closed),
]);

export type OfficeChange = ReturnType<typeof OfficeChangeSchema.parse>;
export type OfficeChangeRecord = ReturnType<typeof OfficeChangeRecordSchema.parse>;
export type OfficeInspectInput = ReturnType<typeof OfficeInspectInputSchema.parse>;
export type OfficeInspectResult = ReturnType<typeof OfficeInspectResultSchema.parse>;
export type OfficeEditInput = ReturnType<typeof OfficeEditInputSchema.parse>;
export type OfficeEditResult = ReturnType<typeof OfficeEditResultSchema.parse>;
export type OfficeEditOperation = ReturnType<typeof editOperation.parse>;
export type ReplaceTextOperation = ReturnType<typeof replaceText.parse>;
export type XlsxOperation = ReturnType<typeof setCells.parse>;
export type XlsxValue = ReturnType<typeof value.parse>;
