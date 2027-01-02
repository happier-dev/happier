import {
    defineProtocolArray, defineProtocolJsonValue, defineProtocolLiteral, defineProtocolNumber,
    defineProtocolObject, defineProtocolString, defineProtocolUnion,
} from '@happier-dev/plugin-sdk/protocol';
import { TriageSourceConnectedAccountBindingV1Schema, TriageSourceFailureV1Schema } from '@happier-dev/triage-protocol/v1';

export const POSTHOG_CONNECTED_RELEASE_ACTION_IDS = {
    listConnectedReleases: 'posthog/list-connected-releases',
    setConnectedFlagEnabled: 'posthog/set-connected-flag-enabled',
} as const;

export const POSTHOG_CONNECTED_RELEASE_ORIGIN_MISMATCH = 'posthog/connected-release-origin-mismatch';
export const POSTHOG_RESOURCE_NOT_FOUND = 'posthog/not-found';

const closed = { policy: 'closed' } as const;
const text = defineProtocolString({ minLength: 1 });
const enabled = defineProtocolUnion([defineProtocolLiteral(true), defineProtocolLiteral(false)]);
const target = {
    binding: TriageSourceConnectedAccountBindingV1Schema,
    scope: defineProtocolObject({ projectId: text, environmentId: text.optional(), origin: text.optional() }, closed),
};
const audience = defineProtocolUnion([
    defineProtocolObject({ kind: defineProtocolLiteral('unknown') }, closed),
    defineProtocolObject({
        kind: defineProtocolLiteral('rules'),
        rules: defineProtocolArray(defineProtocolObject({
            rolloutPercentage: defineProtocolNumber({ minimum: 0, maximum: 100 }).optional(),
            conditions: defineProtocolArray(defineProtocolObject({
                type: text, key: text, operator: text.optional(), value: defineProtocolJsonValue(),
            }, closed)),
        }, closed)),
    }, closed),
]);

export const ConnectedReleaseRowSchema = defineProtocolObject({
    id: text, title: text, provider: text, url: text, audience,
    flagId: text.optional(), flagVersion: text.optional(), flagEnabled: enabled.optional(),
    state: defineProtocolUnion([
        defineProtocolLiteral('enabled'), defineProtocolLiteral('disabled'), defineProtocolLiteral('archived'),
        defineProtocolLiteral('draft'), defineProtocolLiteral('scheduled'), defineProtocolLiteral('running'),
        defineProtocolLiteral('paused'), defineProtocolLiteral('exposureFrozen'),
        defineProtocolLiteral('ended'), defineProtocolLiteral('unknown'),
    ]),
}, closed);
export const ListConnectedReleasesInputSchema = defineProtocolObject({
    ...target,
    kind: defineProtocolUnion([defineProtocolLiteral('flags'), defineProtocolLiteral('experiments')]),
    cursor: text.optional(),
}, closed);
export const ListConnectedReleasesResultSchema = defineProtocolUnion([
    defineProtocolObject({
        kind: defineProtocolLiteral('page'),
        rows: defineProtocolArray(ConnectedReleaseRowSchema),
        nextCursor: defineProtocolUnion([text, defineProtocolLiteral(null)]),
    }, closed),
    defineProtocolObject({ kind: defineProtocolLiteral('unavailable'), failure: TriageSourceFailureV1Schema }, closed),
]);
export const SetConnectedFlagEnabledInputSchema = defineProtocolObject({
    ...target, flagId: text, flagVersion: text.optional(), enabled,
}, closed);
export const SetConnectedFlagEnabledResultSchema = defineProtocolUnion([
    defineProtocolObject({ kind: defineProtocolLiteral('confirmed'), flagId: text, enabled, flagVersion: text.optional() }, closed),
    defineProtocolObject({ kind: defineProtocolLiteral('refused'), failure: TriageSourceFailureV1Schema }, closed),
    defineProtocolObject({ kind: defineProtocolLiteral('notKnown'), failure: TriageSourceFailureV1Schema }, closed),
]);
