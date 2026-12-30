import {
    defineProtocolLiteral as literal,
    defineProtocolObject as object,
    defineProtocolString as string,
    defineProtocolUnion as union,
} from '@happier-dev/plugin-sdk/protocol';

import { OfficeHashSchema, OfficeEditorSourceSchema } from './documentSource.js';

const closed = { policy: 'closed' } as const;
const nonempty = string({ minLength: 1 });
const changeId = string({ pattern: '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' });

const connectedHead = object({ revision: nonempty, sha256: OfficeHashSchema }, closed);
export const ConnectedOfficeReviewSchema = object({ title: nonempty, destination: nonempty }, closed);
export const ConnectedOfficeRecoverySchema = object({
    id: changeId, opened: connectedHead, bytesBase64: nonempty, review: ConnectedOfficeReviewSchema.optional(),
}, closed);
export const ConnectedOfficeRecoveryStageSchema = object({
    source: OfficeEditorSourceSchema, opened: connectedHead, review: ConnectedOfficeReviewSchema.optional(),
}, closed);
export const ConnectedOfficeRecoveryReadInputSchema = object({ source: OfficeEditorSourceSchema, observedRevision: nonempty, observedSha256: OfficeHashSchema,
    recovery: object({ id: changeId.optional() }, closed) }, closed);
export const ConnectedOfficeRecoveryReadResultSchema = union([
    object({ kind: literal('no_connected_recovery') }, closed),
    object({ kind: literal('connected_recovery'), recovery: ConnectedOfficeRecoverySchema }, closed),
]);
export const ConnectedOfficeRecoveryDiscardInputSchema = object({ source: OfficeEditorSourceSchema, observedRevision: nonempty, observedSha256: OfficeHashSchema,
    discardRecovery: object({ id: changeId }, closed) }, closed);
export const ConnectedOfficeRecoveryDiscardResultSchema = object({ kind: literal('connected_recovery_discarded') }, closed);

export type ConnectedOfficeRecovery = ReturnType<typeof ConnectedOfficeRecoverySchema.parse>;
export type ConnectedOfficeRecoveryReadInput = ReturnType<typeof ConnectedOfficeRecoveryReadInputSchema.parse>;
export type ConnectedOfficeRecoveryReadResult = ReturnType<typeof ConnectedOfficeRecoveryReadResultSchema.parse>;
export type ConnectedOfficeRecoveryDiscardInput = ReturnType<typeof ConnectedOfficeRecoveryDiscardInputSchema.parse>;
export type ConnectedOfficeRecoveryDiscardResult = ReturnType<typeof ConnectedOfficeRecoveryDiscardResultSchema.parse>;
