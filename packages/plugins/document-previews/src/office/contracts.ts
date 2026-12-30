import {
    defineProtocolArray as array,
    defineProtocolLiteral as literal,
    defineProtocolNumber as number,
    defineProtocolObject as object,
    defineProtocolString as string,
    defineProtocolUnion as union,
} from '@happier-dev/plugin-sdk/protocol';
import { OfficeAddressSchema, OfficeHashSchema, OfficePlaceSchema, OfficeSourceSchema } from './address.js';

const closed = { policy: 'closed' } as const;
const nonempty = string({ minLength: 1 });
const changeId = string({ pattern: '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' });
const value = union([string(), number(), literal(true), literal(false), literal(null)]);
const cellRef = string({ pattern: '^[A-Za-z]+[1-9][0-9]*$' });
export const OfficeCellExcerptSchema = object({
    ref: cellRef,
    value,
    text: string().optional(),
    name: string().optional(),
}, closed);
const delta = object({
    place: OfficePlaceSchema, label: nonempty, before: value, after: value,
    name: nonempty.optional(), beforeText: string().optional(), afterText: string().optional(),
}, closed);
const version = object({ sha256: OfficeHashSchema, revision: nonempty.optional() }, closed);

const connectedHead = object({ revision: nonempty, sha256: OfficeHashSchema }, closed);
export const ConnectedOfficeReviewSchema = object({ title: nonempty, destination: nonempty }, closed);
export const ConnectedOfficeRecoverySchema = object({
    id: changeId, opened: connectedHead, bytesBase64: nonempty, review: ConnectedOfficeReviewSchema.optional(),
}, closed);
export const ConnectedOfficeRecoveryStageSchema = object({
    source: OfficeSourceSchema, opened: connectedHead, review: ConnectedOfficeReviewSchema.optional(),
}, closed);
export const ConnectedOfficeRecoveryReadInputSchema = object({ source: OfficeSourceSchema, observedRevision: nonempty, observedSha256: OfficeHashSchema,
    recovery: object({ id: changeId.optional() }, closed) }, closed);
export const ConnectedOfficeRecoveryReadResultSchema = union([
    object({ kind: literal('no_connected_recovery') }, closed),
    object({ kind: literal('connected_recovery'), recovery: ConnectedOfficeRecoverySchema }, closed),
]);
export const ConnectedOfficeRecoveryDiscardInputSchema = object({ source: OfficeSourceSchema, observedRevision: nonempty, observedSha256: OfficeHashSchema,
    discardRecovery: object({ id: changeId }, closed) }, closed);
export const ConnectedOfficeRecoveryDiscardResultSchema = object({ kind: literal('connected_recovery_discarded') }, closed);

export const OfficeChangeSchema = object({
    changeId, source: OfficeSourceSchema, before: version, after: version,
    changes: array(delta), consequences: array(delta), notices: array(nonempty),
}, closed);

export const OfficeInspectInputSchema = union([
    object({ address: OfficeAddressSchema }, closed),
    object({ changeId }, closed),
    object({ source: OfficeSourceSchema, changeId: changeId.optional(), observedSha256: OfficeHashSchema.optional() }, closed),
]);
export const OfficeInspectResultSchema = union([
    object({ kind: literal('no_review'), notices: array(nonempty).optional() }, closed),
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
        change: OfficeChangeSchema,
    }, closed),
    object({ kind: literal('review'), state: literal('could_not_check'), code: nonempty, change: OfficeChangeSchema.optional() }, closed),
]);

const setCells = object({
    kind: literal('setCells'),
    sheet: nonempty,
    cells: array(object({ ref: cellRef, value }, closed), { minItems: 1 }),
}, closed);
const replaceText = object({
    kind: literal('replaceText'), place: OfficePlaceSchema, text: string(), match: nonempty.optional(),
}, closed);
const editOperation = union([setCells, replaceText]);
export const OfficeEditInputSchema = union([
    object({ address: OfficeAddressSchema, changeId: changeId.optional(), operations: array(editOperation, { minItems: 1 }) }, closed),
    object({ changeId, operation: object({ kind: union([literal('undo'), literal('applyAgain'), literal('keep')]) }, closed) }, closed),
]);
export const OfficeEditResultSchema = union([
    object({ kind: literal('edited'), change: OfficeChangeSchema }, closed),
    object({ kind: literal('undone'), change: OfficeChangeSchema }, closed),
    object({ kind: literal('kept') }, closed),
]);

export type OfficeChange = ReturnType<typeof OfficeChangeSchema.parse>;
export type OfficeInspectInput = ReturnType<typeof OfficeInspectInputSchema.parse>;
export type OfficeInspectResult = ReturnType<typeof OfficeInspectResultSchema.parse>;
export type OfficeEditInput = ReturnType<typeof OfficeEditInputSchema.parse>;
export type OfficeEditResult = ReturnType<typeof OfficeEditResultSchema.parse>;
export type OfficeEditOperation = ReturnType<typeof editOperation.parse>;
export type ReplaceTextOperation = ReturnType<typeof replaceText.parse>;
export type XlsxOperation = ReturnType<typeof setCells.parse>;
export type XlsxValue = ReturnType<typeof value.parse>;

export type ConnectedOfficeRecovery = ReturnType<typeof ConnectedOfficeRecoverySchema.parse>;
export type ConnectedOfficeRecoveryReadInput = ReturnType<typeof ConnectedOfficeRecoveryReadInputSchema.parse>;
export type ConnectedOfficeRecoveryReadResult = ReturnType<typeof ConnectedOfficeRecoveryReadResultSchema.parse>;
export type ConnectedOfficeRecoveryDiscardInput = ReturnType<typeof ConnectedOfficeRecoveryDiscardInputSchema.parse>;
export type ConnectedOfficeRecoveryDiscardResult = ReturnType<typeof ConnectedOfficeRecoveryDiscardResultSchema.parse>;
