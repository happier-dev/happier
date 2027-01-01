import { PluginContributionIdentityV1Schema } from '@happier-dev/plugin-sdk/manifest';
import { defineProtocolArray, defineProtocolLiteral, defineProtocolObject, defineProtocolString, defineProtocolUnion, InternalTaskGraphPreviewV1ProtocolSchema, InternalTaskPlanCreateInputV1ProtocolSchema, ScmHostingRepositoryIdentityV1ProtocolSchema, TodoClaimMutationV1ProtocolSchema, TriageIdentifierV1ProtocolSchema } from '@happier-dev/plugin-sdk/protocol';
import { SessionTargetV1Schema } from '@happier-dev/plugin-sdk/sessions';
export { TRIAGE_TASKS_CREATE_ACTION_LOCAL_ID_V1, TRIAGE_TASKS_DELETE_ACTION_LOCAL_ID_V1 } from '@happier-dev/triage-protocol/v1';
import {
    TriageEntryLocatorV1Schema,
    TriageEntryRefV1Schema,
    TriageSourceInstanceIdV1Schema,
    TriageSourceScopeUnitIdV1Schema,
    TriageTaskCreateFieldsV1Schema,
    TriageTaskFieldsV1Schema,
    TriageTaskWriteResultV1Schema,
    TriageTaskWriteInvocationFailureV1Schema,
    TriageSourceFailureV1Schema,
    TriageTaskTransitionFieldValuesV1Schema,
    TriageTaskVersionV1Schema,
} from '@happier-dev/triage-protocol/v1';
import { TriageListKindIdV1Schema } from './listEntriesProtocol.js';
import { TriageTaskOriginReviewV1Schema } from './taskReviewProtocol.js';
import { TriageTaskOriginErrorV1Schema } from './taskOriginProtocol.js';

export const TRIAGE_TASKS_LIST_ACTION_LOCAL_ID_V1 = 'tasks/list-v1';
export const TRIAGE_TASKS_EDIT_ACTION_LOCAL_ID_V1 = 'tasks/edit-v1';
export { TRIAGE_TASKS_TRANSITION_ACTION_LOCAL_ID_V1 } from '@happier-dev/plugin-sdk/protocol';
export const TRIAGE_TASKS_LINK_ACTION_LOCAL_ID_V1 = 'tasks/link-v1';
export const TRIAGE_TASKS_OPEN_CREATE_ACTION_LOCAL_ID_V1 = 'tasks/open-create-v1';
export const TRIAGE_TASKS_CHECK_WRITE_ACTION_LOCAL_ID_V1 = 'tasks/check-write-v1';
export const TriageCheckTaskWriteInputV1Schema = defineProtocolObject({
    v: defineProtocolLiteral(1), entryRef: TriageEntryRefV1Schema,
}, { policy: 'closed' });
/** Reviewable draft text, never a provider write or an imported task. */
export const TriageTaskDraftOriginV1Schema = defineProtocolObject({
    sessionId: defineProtocolString({ minLength: 1 }),
    serverId: defineProtocolString({ minLength: 1 }).optional(),
    sessionTitle: defineProtocolString().optional(),
    messageId: defineProtocolString({ minLength: 1 }),
    observedRevision: defineProtocolString({ minLength: 1 }),
    role: defineProtocolUnion([defineProtocolLiteral('user'), defineProtocolLiteral('agent'), defineProtocolLiteral('event'), defineProtocolLiteral('unknown')]),
    quote: defineProtocolString().optional(),
    /** A suggestion only, taken from the Session's accepted checkout. */
    repository: ScmHostingRepositoryIdentityV1ProtocolSchema.optional(),
}, { policy: 'closed' });
const TriageTaskDraftDiscussionOriginV1Schema = defineProtocolObject({
    serverId: defineProtocolString({ minLength: 1 }),
    discussionId: defineProtocolString({ minLength: 1 }),
    title: defineProtocolString().optional(),
    participantAccountIds: defineProtocolArray(defineProtocolString({ minLength: 1 })).optional(),
    hasCollectiveGrant: defineProtocolLiteral(true).optional(),
    quotes: defineProtocolArray(defineProtocolObject({
        messageId: defineProtocolString({ minLength: 1 }),
        author: defineProtocolString(),
        authorAccountId: defineProtocolString({ minLength: 1 }).optional(),
        text: defineProtocolString(),
    }, { policy: 'closed' }), { minItems: 1 }),
}, { policy: 'closed' });

const triageTaskDraftFields = {
    title: defineProtocolString().optional(), body: defineProtocolString().optional(),
    origin: TriageTaskDraftOriginV1Schema.optional(),
    originDiscussion: TriageTaskDraftDiscussionOriginV1Schema.optional(),
    originError: TriageTaskOriginErrorV1Schema.optional(),
    originReview: TriageTaskOriginReviewV1Schema.optional(),
    linkSession: SessionTargetV1Schema.optional(),
};
export const TriageTaskDraftV1Schema = defineProtocolObject(triageTaskDraftFields, { policy: 'closed' });
export const TriageOpenTaskDraftInputV1Schema = defineProtocolObject({
    ...triageTaskDraftFields,
    detailsTarget: defineProtocolUnion([defineProtocolLiteral('app'), defineProtocolLiteral('session')]).optional(),
}, { policy: 'closed' });
export type TriageTaskDraftV1 = ReturnType<typeof TriageTaskDraftV1Schema.parse>;
export const TriageTaskDraftLaunchV1Schema = defineProtocolObject({
    v: defineProtocolLiteral(1), kind: defineProtocolLiteral('createTask'), draftId: defineProtocolString(),
}, { policy: 'closed' });

const taskCreationDestination = {
    source: PluginContributionIdentityV1Schema,
    sourceInstanceId: TriageSourceInstanceIdV1Schema,
    kindId: TriageListKindIdV1Schema,
    /** Source-owned selection returned by listCreationPlaces. */
    placeId: TriageSourceScopeUnitIdV1Schema.optional(),
    initialStatusId: TriageIdentifierV1ProtocolSchema.optional(),
};

/** Callers name a configured address; only the Account owner supplies its configuration. */
export const TriageCreateTaskActionInputV1Schema = defineProtocolObject({
    v: defineProtocolLiteral(1),
    ...taskCreationDestination,
    fields: TriageTaskCreateFieldsV1Schema,
    /** Qualified issue for an internal Task with a job destination. */
    about: TriageEntryRefV1Schema.optional(),
    /** A separate, optional relationship write after confirmed creation only. */
    linkSession: SessionTargetV1Schema.optional(),
    originError: TriageTaskOriginErrorV1Schema.optional(),
    originReview: TriageTaskOriginReviewV1Schema.optional(),
}, { policy: 'closed' });
export type TriageCreateTaskActionInputV1 = ReturnType<typeof TriageCreateTaskActionInputV1Schema.parse>;

/** Provider writes keep their canonical result; the aggregate reports both phases. */
export const TriageCreateTaskActionResultV1Schema = defineProtocolUnion([
    TriageTaskWriteResultV1Schema,
    defineProtocolObject({
        kind: defineProtocolLiteral('createdAndLinkAttempted'),
        creation: TriageTaskWriteResultV1Schema,
        sessionLink: defineProtocolUnion([defineProtocolLiteral('linked'), defineProtocolLiteral('failed'), defineProtocolLiteral('unknown')]).optional(),
        sessionLinkFailure: TriageTaskWriteInvocationFailureV1Schema.optional(),
        originErrorLink: defineProtocolUnion([defineProtocolLiteral('linked'), defineProtocolLiteral('failed'), defineProtocolLiteral('unknown')]).optional(),
        originErrorLinkFailure: TriageTaskWriteInvocationFailureV1Schema.optional(),
        reviewLink: defineProtocolUnion([defineProtocolLiteral('linked'), defineProtocolLiteral('failed'), defineProtocolLiteral('unknown')]).optional(),
        reviewLinkFailure: TriageTaskWriteInvocationFailureV1Schema.optional(),
    }, { policy: 'closed' }),
]);
export type TriageCreateTaskActionResultV1 = ReturnType<typeof TriageCreateTaskActionResultV1Schema.parse>;

const entryAddress = {
    v: defineProtocolLiteral(1),
    sourceInstanceId: TriageSourceInstanceIdV1Schema,
    entryRef: TriageEntryRefV1Schema,
    lastKnownLocator: TriageEntryLocatorV1Schema.optional(),
    expectedVersion: TriageTaskVersionV1Schema.optional(),
};
export const TriageEditTaskActionInputV1Schema = defineProtocolObject({
    ...entryAddress,
    fields: TriageTaskFieldsV1Schema,
}, { policy: 'closed' });
export type TriageEditTaskActionInputV1 = ReturnType<typeof TriageEditTaskActionInputV1Schema.parse>;

export const TriageTransitionTaskActionInputV1Schema = defineProtocolObject({
    ...entryAddress,
    transitionId: TriageListKindIdV1Schema,
    fieldValues: TriageTaskTransitionFieldValuesV1Schema.optional(),
    claim: TodoClaimMutationV1ProtocolSchema.optional(),
}, { policy: 'closed' });
export type TriageTransitionTaskActionInputV1 = ReturnType<typeof TriageTransitionTaskActionInputV1Schema.parse>;

const taskIdentifier = defineProtocolString({ minLength: 1 });
const taskActionScope = defineProtocolObject({ serverId: taskIdentifier, accountId: taskIdentifier }, { policy: 'closed' });
export const TriageDeleteTaskActionInputV1Schema = defineProtocolObject({
    v: defineProtocolLiteral(1),
    taskId: taskIdentifier,
    ownerAccountId: taskIdentifier.optional(),
    scope: taskActionScope.optional(),
    expected: InternalTaskGraphPreviewV1ProtocolSchema.optional(),
}, { policy: 'closed' });
export type TriageDeleteTaskActionInputV1 = ReturnType<typeof TriageDeleteTaskActionInputV1Schema.parse>;

export const TriageDeleteTaskActionResultV1Schema = defineProtocolUnion([
    defineProtocolObject({ status: defineProtocolLiteral('deleted'), scope: taskActionScope, taskId: taskIdentifier }, { policy: 'closed' }),
    defineProtocolObject({ status: defineProtocolLiteral('unavailable') }, { policy: 'closed' }),
    defineProtocolObject({
        status: defineProtocolUnion([defineProtocolLiteral('failed'), defineProtocolLiteral('refused'), defineProtocolLiteral('uncertain')]),
        reason: defineProtocolString(),
    }, { policy: 'closed' }),
]);
export type TriageDeleteTaskActionResultV1 = ReturnType<typeof TriageDeleteTaskActionResultV1Schema.parse>;

export { TRIAGE_TASKS_COPY_JOB_ACTION_LOCAL_ID_V1 } from '@happier-dev/plugin-sdk/protocol';
const copyDestination = defineProtocolObject(taskCreationDestination, { policy: 'closed' });
const copyItems = defineProtocolArray(defineProtocolObject({
    taskId: taskIdentifier,
    fields: TriageTaskCreateFieldsV1Schema,
}, { policy: 'closed' }), { minItems: 1 });
export const TriageCopyJobInputV1Schema = defineProtocolUnion([
    defineProtocolObject({
        v: defineProtocolLiteral(1),
        jobTaskId: taskIdentifier,
        confirmMissingTasks: defineProtocolArray(defineProtocolObject({
            taskId: taskIdentifier, expectedVersion: TriageTaskVersionV1Schema,
        }, { policy: 'closed' }), { minItems: 1 }).optional(),
        destination: copyDestination,
        items: copyItems,
    }, { policy: 'closed' }),
    defineProtocolObject({
        v: defineProtocolLiteral(1),
        draft: InternalTaskPlanCreateInputV1ProtocolSchema,
        destination: copyDestination,
        jobFields: TriageTaskCreateFieldsV1Schema,
        items: copyItems,
    }, { policy: 'closed' }),
]);
const copyPartOutcomeV1 = defineProtocolObject({
    taskId: taskIdentifier,
    outcome: defineProtocolUnion([
        defineProtocolObject({ kind: defineProtocolLiteral('made'), entryRef: TriageEntryRefV1Schema }, { policy: 'closed' }),
        defineProtocolObject({ kind: defineProtocolLiteral('refused'), reason: taskIdentifier, failure: TriageSourceFailureV1Schema.optional() }, { policy: 'closed' }),
        defineProtocolObject({ kind: defineProtocolLiteral('unknown'), expectedVersion: TriageTaskVersionV1Schema.optional(),
            failure: TriageSourceFailureV1Schema.optional() }, { policy: 'closed' }),
    ]),
}, { policy: 'closed' });
export const TriageCopyJobResultV1Schema = defineProtocolUnion([
    defineProtocolObject({ kind: defineProtocolLiteral('copied'), jobTaskId: taskIdentifier, items: defineProtocolArray(copyPartOutcomeV1) }, { policy: 'closed' }),
    defineProtocolObject({ kind: defineProtocolLiteral('refused'), reason: taskIdentifier }, { policy: 'closed' }),
]);
export type TriageCopyJobInputV1 = ReturnType<typeof TriageCopyJobInputV1Schema.parse>;
export type TriageCopyJobResultV1 = ReturnType<typeof TriageCopyJobResultV1Schema.parse>;
