import { defineProtocolArray, defineProtocolLiteral, defineProtocolObject, defineProtocolString, defineProtocolUnion } from '@happier-dev/plugin-sdk/protocol';
import { TriageConfiguredSourceConnectedAccountInstanceV1Schema, TriageGetResultV1Schema, TriageSourceFailureV1Schema, triageGetInputFieldsV1 } from '@happier-dev/triage-protocol/v1';

export const JiraDetailInputSchema = defineProtocolObject({
    v: defineProtocolLiteral(1), instance: TriageConfiguredSourceConnectedAccountInstanceV1Schema,
    ...triageGetInputFieldsV1,
    commentLookup: defineProtocolObject({
        body: defineProtocolString({ minLength: 1 }),
    }, { policy: 'closed' }).optional(),
}, { policy: 'closed' });
export type JiraDetailInput = ReturnType<typeof JiraDetailInputSchema.parse>;

const text = defineProtocolString({});
const overviewFields = {
    body: text,
    fields: defineProtocolArray(defineProtocolObject({ label: text, value: text }, { policy: 'closed' })),
};
export const JiraOverviewSchema = defineProtocolObject(overviewFields, { policy: 'closed' });
export type JiraOverview = ReturnType<typeof JiraOverviewSchema.parse>;

export const JiraDetailResultSchema = defineProtocolUnion([
    defineProtocolObject({ kind: defineProtocolLiteral('detail'), observation: TriageGetResultV1Schema,
        ...overviewFields,
    }, { policy: 'closed' }),
    defineProtocolObject({ kind: defineProtocolLiteral('commentLookup'), found: defineProtocolUnion([
        defineProtocolLiteral('present'), defineProtocolLiteral('absent'), defineProtocolLiteral('unknown'),
    ]) }, { policy: 'closed' }),
    defineProtocolObject({ kind: defineProtocolLiteral('failed'), failure: TriageSourceFailureV1Schema }, { policy: 'closed' }),
]);
export type JiraDetailResult = ReturnType<typeof JiraDetailResultSchema.parse>;
