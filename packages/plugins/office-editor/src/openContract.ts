import { ConnectedOfficeReviewSchema } from '@happier-dev/plugins-document-previews/office-recovery-contract';
import { OfficeHashSchema, OfficeSourceSchema } from '@happier-dev/plugins-document-previews/office-address';
import { ConnectedAccountActionFormSelectionProtocolV1Schema } from '@happier-dev/protocol/connect/connectedAccountPurposeBindings';
import { defineProtocolLiteral as literal, defineProtocolObject as object, defineProtocolString as string, defineProtocolUnion as union } from '@happier-dev/plugin-sdk/protocol';

import { OFFICE_EDITOR_PLUGIN_ID } from './connection.js';

export const OFFICE_EDITOR_OPEN = { pluginId: OFFICE_EDITOR_PLUGIN_ID, localId: 'open' } as const;
export const OFFICE_EDITOR_RECOVERY_ACTIONS = {
    inspect: { pluginId: OFFICE_EDITOR_PLUGIN_ID, localId: 'recovery-read' },
    discard: { pluginId: OFFICE_EDITOR_PLUGIN_ID, localId: 'recovery-discard' },
} as const;
export const OFFICE_EDITOR_REVIEW_PHASE = 'office_editor_review';
export const OFFICE_EDITOR_AWAITING_READ_PHASE = 'office_editor_awaiting_read';
export const OFFICE_EDITOR_HOLDER_READ_PHASE = 'office_editor_holder_read';
export const OFFICE_EDITOR_HOLDER_UNREACHABLE = 'office_editor_holder_unreachable';
const closed = { policy: 'closed' } as const;
const text = string({ minLength: 1 });
export const officeEditorEditionSchema = object({ revision: text, sha256: OfficeHashSchema }, closed);
export const officeEditorReviewSchema = ConnectedOfficeReviewSchema;
export const officeEditorOpenInput = object({
    source: OfficeSourceSchema,
    edition: officeEditorEditionSchema,
    title: text,
    destination: text,
    parentOrigin: text,
    selection: ConnectedAccountActionFormSelectionProtocolV1Schema,
}, closed);

export const officeEditorLaunch = object({
    editorUrl: text,
    form: object({ access_token: text, access_token_ttl: text }, closed),
}, closed);
export const officeEditorOutcome = union([
    object({ kind: union([literal('saved'), literal('unchanged')]), edition: officeEditorEditionSchema, review: officeEditorReviewSchema }, closed),
    object({ kind: literal('refused'), edition: officeEditorEditionSchema, code: text, review: officeEditorReviewSchema,
        recovery: object({ id: text }, closed).optional() }, closed),
    object({ kind: literal('stopped'), edition: officeEditorEditionSchema, review: officeEditorReviewSchema,
        lastSave: union([literal('none'), literal('saved'), literal('refused')]),
        recovery: object({ id: text }, closed).optional() }, closed),
]);
export const officeEditorOpenResult = union([officeEditorLaunch, officeEditorOutcome]);
export type OfficeEditorOpenInput = ReturnType<typeof officeEditorOpenInput.parse>;
export type OfficeEditorLaunch = ReturnType<typeof officeEditorLaunch.parse>;
export type OfficeEditorOutcome = ReturnType<typeof officeEditorOutcome.parse>;
