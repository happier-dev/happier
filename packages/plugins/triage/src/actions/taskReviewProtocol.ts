import { defineProtocolLiteral, defineProtocolObject, defineProtocolUnion } from '@happier-dev/plugin-sdk/protocol';
import { TriageEntryRefV1Schema, TriageTaskOriginReviewV1Schema } from '@happier-dev/triage-protocol/v1';
import { TriageUserMarkDisplayV1Schema } from './userMarksProtocol.js';

export {
    TRIAGE_TASKS_READ_ORIGIN_REVIEW_ACTION_LOCAL_ID_V1,
    TriageReadTaskOriginReviewInputV1Schema,
    TriageReadTaskOriginReviewResultV1Schema,
    TriageTaskOriginReviewV1Schema,
    type TriageTaskOriginReviewV1,
} from '@happier-dev/triage-protocol/v1';

export const TRIAGE_TASKS_SET_ORIGIN_REVIEW_ACTION_LOCAL_ID_V1 = 'tasks/set-origin-review-v1';

export const TriageSetTaskOriginReviewInputV1Schema = defineProtocolObject({
    v: defineProtocolLiteral(1), entryRef: TriageEntryRefV1Schema,
    displayAtMark: TriageUserMarkDisplayV1Schema,
    originReview: defineProtocolUnion([TriageTaskOriginReviewV1Schema, defineProtocolLiteral(null)]),
}, { policy: 'closed' });
export const TriageSetTaskOriginReviewResultV1Schema = defineProtocolObject({
    v: defineProtocolLiteral(1),
    status: defineProtocolUnion([defineProtocolLiteral('linked'), defineProtocolLiteral('unlinked'), defineProtocolLiteral('conflict')]),
}, { policy: 'closed' });
