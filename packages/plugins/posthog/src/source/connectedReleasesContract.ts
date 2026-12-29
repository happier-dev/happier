import {
    defineProtocolLiteral,
    defineProtocolObject, defineProtocolString, defineProtocolUnion,
} from '@happier-dev/plugin-sdk/protocol';
import { TriageSourceConnectedAccountBindingV1Schema, TriageSourceFailureV1Schema } from '@happier-dev/triage-protocol/v1';

const closed = { policy: 'closed' } as const;
const text = defineProtocolString({ minLength: 1 });
const enabled = defineProtocolUnion([defineProtocolLiteral(true), defineProtocolLiteral(false)]);
const target = {
    binding: TriageSourceConnectedAccountBindingV1Schema,
    scope: defineProtocolObject({ projectId: text, environmentId: text.optional() }, closed),
};
export const SetConnectedFlagEnabledInputSchema = defineProtocolObject({
    ...target, flagId: text, flagVersion: text.optional(), enabled,
}, closed);
export const SetConnectedFlagEnabledResultSchema = defineProtocolUnion([
    defineProtocolObject({ kind: defineProtocolLiteral('confirmed'), flagId: text, enabled }, closed),
    defineProtocolObject({ kind: defineProtocolLiteral('refused'), failure: TriageSourceFailureV1Schema }, closed),
    defineProtocolObject({ kind: defineProtocolLiteral('notKnown'), failure: TriageSourceFailureV1Schema }, closed),
]);
