import {
    defineProtocolArray, defineProtocolLiteral, defineProtocolNumber, defineProtocolObject,
    defineProtocolString, defineProtocolUnion,
} from '@happier-dev/plugin-sdk/protocol';
import {
    TriageSourceConnectedAccountBindingV1Schema, TriageSourceFailureV1Schema,
} from '@happier-dev/triage-protocol/v1';

const positiveId = defineProtocolNumber({ integer: true, minimum: 1, maximum: Number.MAX_SAFE_INTEGER });
const offset = defineProtocolNumber({ integer: true, minimum: 0, maximum: Number.MAX_SAFE_INTEGER });
const string = defineProtocolString({ minLength: 1 });
const target = { binding: TriageSourceConnectedAccountBindingV1Schema, teamPathId: positiveId };
const unavailable = defineProtocolObject({
    kind: defineProtocolLiteral('unavailable'), failure: TriageSourceFailureV1Schema,
}, { policy: 'closed' });
const row = { id: positiveId, title: string };

export const PosthogSavedInsightsInputSchema = defineProtocolObject({
    ...target, offset: offset.optional(),
}, { policy: 'closed' });
export const PosthogSavedInsightsResultSchema = defineProtocolUnion([
    defineProtocolObject({
        kind: defineProtocolLiteral('page'),
        rows: defineProtocolArray(defineProtocolObject(row, { policy: 'closed' })),
        nextOffset: defineProtocolUnion([offset, defineProtocolLiteral(null)]),
    }, { policy: 'closed' }),
    unavailable,
]);
export const PosthogSavedInsightInputSchema = defineProtocolObject({
    ...target, insightId: positiveId,
}, { policy: 'closed' });
export const PosthogSavedInsightResultSchema = defineProtocolUnion([
    defineProtocolObject({
        kind: defineProtocolLiteral('ready'), ...row,
        asOf: defineProtocolNumber(),
        window: defineProtocolObject({
            start: defineProtocolNumber(), end: defineProtocolNumber(),
        }, { policy: 'closed' }).optional(),
        sensitive: defineProtocolUnion([defineProtocolLiteral(true), defineProtocolLiteral(false)]),
        series: defineProtocolArray(defineProtocolObject({
            id: string, label: string,
            points: defineProtocolArray(defineProtocolObject({
                id: string,
                x: defineProtocolNumber(),
                y: defineProtocolUnion([defineProtocolNumber(), defineProtocolLiteral(null)]),
            }, { policy: 'closed' })),
        }, { policy: 'closed' })),
    }, { policy: 'closed' }),
    defineProtocolObject({ kind: defineProtocolLiteral('empty') }, { policy: 'closed' }),
    unavailable,
]);
