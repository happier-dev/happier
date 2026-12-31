import { defineProtocolArray, defineProtocolObject, defineProtocolUnion } from '@happier-dev/plugin-sdk/protocol';
import { campaignFields, cloudCredential, closed, parts, providerOperand, publicationFields, scheduledProject, sha256, text, timestamp } from './postRecords.js';
import { composeTarget, publishComposeInput } from './composePublication.js';
import type { JsonValue } from '@happier-dev/plugin-sdk';
import { ConnectedAccountActionFormOwnOrTeamSelectionV1Schema, type QualifiedConnectedAccountRef } from '@happier-dev/plugin-sdk/connected-accounts';

const scheduleFields = {
    scheduledAt: timestamp, ...publicationFields,
    project: scheduledProject, siteId: text.optional(),
};
const retainedProviderOperand = {
    ...providerOperand,
    account: ConnectedAccountActionFormOwnOrTeamSelectionV1Schema.optional(),
};
const singleScheduleInput = defineProtocolObject({
    ...scheduleFields, ...retainedProviderOperand, parts, contentHash: sha256.optional(),
    cloudCredential: cloudCredential.optional(),
}, closed);
export const scheduledTeamOperand = { teamId: text.optional() };
const composeScheduleInput = defineProtocolObject({
    ...scheduleFields, ...scheduledTeamOperand,
    targets: defineProtocolArray(composeTarget({ parts, contentHash: sha256.optional(), publicToken: text.optional(),
        cloudCredential: cloudCredential.optional() }), { minItems: 1 }),
}, closed);
export const scheduleInput = defineProtocolUnion([singleScheduleInput, composeScheduleInput]);

export const updateInput = defineProtocolObject({
    scheduledPostId: text, ...retainedProviderOperand, ...scheduledTeamOperand, parts: parts.optional(),
    expectedRevision: timestamp.optional(),
    ...campaignFields, scheduledAt: timestamp.optional(), contentHash: sha256.optional(), cloudCredential: cloudCredential.optional(),
}, closed);
const publishSingleInput = defineProtocolObject({
    ...providerOperand, ...scheduledTeamOperand, parts, ...campaignFields, contentHash: sha256.optional(), scheduledPostId: text.optional(), startIndex: timestamp.optional(),
}, closed);
export const publishInput = defineProtocolUnion([publishSingleInput, publishComposeInput]);
export type SingleScheduleInput = ReturnType<typeof singleScheduleInput.parse>;
export type ComposeScheduleInput = ReturnType<typeof composeScheduleInput.parse>;
export type ScheduleResult = { scheduledPostId: string; automationId: string };
export type ScheduleTargetOutcome = { status: 'scheduled' } & ScheduleResult;
export type TargetFailure =
    | { status: 'failed'; cause: { code: string; details?: JsonValue } }
    | { status: 'outcome_unknown' };
export type ComposeScheduleResult = { targets: { account: QualifiedConnectedAccountRef; outcome: ScheduleTargetOutcome }[] };
