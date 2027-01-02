import { ActionApprovalRequestCreatedResultAnswerSchema } from '@happier-dev/protocol/actions/actionApprovalRequestCreatedResultV1';
import {
    type ActionApprovalRequestCreatedResult,
    type ActionExecuteFailure,
} from '@happier-dev/protocol/actions/actionExecutionResult';

import type { DeploymentVersionDraftV1, DeploymentVersionReadableItemV1, DeploymentVersionServingV1, DeploymentVersionStartPublicationV1 } from '@happier-dev/protocol/deployments/deploymentVersionsV1';

import type { PageEditorPublicationRefusalReason, PageEditorPublishInput, PageEditorPublishState, PageEditorVersion, PageEditorVersionId, PageEditorWhere } from './types';

type RecordTarget = Readonly<{ environmentId: string; key: string }>;
type RecordMutation = Readonly<RecordTarget & { expectedRevision: number | null }>;
type RecordRevision = Readonly<{ revision: number }>;
type PublishedState = Exclude<PageEditorPublishState, 'never'>;
type RecordPublication = Pick<PublishedState, 'revision' | 'audience'> & Partial<Pick<PublishedState, 'share' | 'named'>>
    & Pick<NonNullable<DeploymentVersionReadableItemV1['audience']>, 'visitors' | 'restricted'>;
type PublishedRevision = RecordRevision & Readonly<{ publication?: RecordPublication | null }>;
type PublicationRequest = RecordMutation & {
    draft: PageEditorRecordDraft;
    versionId: PageEditorVersionId;
    audience: PageEditorPublishInput['audience'];
    share: number | null;
    compareWithToday: boolean;
};

export type PageEditorPreparedComparison = Readonly<{
    publication: DeploymentVersionStartPublicationV1;
    row: DeploymentVersionReadableItemV1 & { serving: DeploymentVersionServingV1 };
    draft: DeploymentVersionDraftV1;
    /** Nobody has the change now because it was turned off; the proposed rules can't say. */
    turnedOff: boolean;
}>;

export type PageEditorRecordDraft = Readonly<{
    name: string | null;
    pageAddress: string;
    where: PageEditorWhere;
    versions: readonly (PageEditorVersion & { name?: string })[];
}>;

export type PageEditorRecordSnapshot = Readonly<{
    revision: number;
    draft: PageEditorRecordDraft;
    publication: RecordPublication | null;
}>;

export type PageEditorRecordResult<T> =
    | Readonly<{ kind: 'ok'; value: T }>
    | Readonly<{ kind: 'changed' | 'refused'; failure: ActionExecuteFailure }>
    | Readonly<{ kind: 'refused'; reason: PageEditorPublicationRefusalReason }>
    | Readonly<{ kind: 'approvalNeeded'; approvalId: string; approval: ActionApprovalRequestCreatedResult }>
    | Readonly<{ kind: 'unavailable'; block: 'versionRecordUnavailable' | 'privateDraftSaveUnavailable' | 'revisionPublishingUnavailable' }>;

export type PageEditorAddressNotChecked = Readonly<{ ok: false; reason: Extract<PageEditorPublicationRefusalReason, 'addressNotChecked'> }>;

type RecordActionResult<T> =
    | ActionExecuteFailure
    | PageEditorAddressNotChecked
    | Readonly<{ ok: true; result: T | ActionApprovalRequestCreatedResult }>;

// The Home/Artifact owner receives and opens the private record. The publication
// owner seals that same parent draft, issues the immutable URL, and admits the audience.
export type PageEditorRecordPorts = Readonly<{
    save?: (input: RecordMutation & { draft: PageEditorRecordDraft }) => Promise<RecordActionResult<RecordRevision>>;
    reopen?: (target: RecordTarget, signal?: AbortSignal) => Promise<RecordActionResult<PageEditorRecordSnapshot | null>>;
    publish?: (input: PublicationRequest) => Promise<RecordActionResult<PublishedRevision>>;
    prepareComparison?: (input: PublicationRequest) => Promise<RecordActionResult<PageEditorPreparedComparison>>;
    turnOff?: (input: RecordMutation) => Promise<RecordActionResult<RecordRevision>>;
}>;

export type PageEditorRecord = Readonly<{
    reopen: (signal?: AbortSignal) => Promise<PageEditorRecordResult<PageEditorRecordSnapshot | null>>;
    save: (expectedRevision: number | null, draft: PageEditorRecordDraft) => Promise<PageEditorRecordResult<RecordRevision>>;
    publish: (...args: PublishArguments) => Promise<PageEditorRecordResult<PublishedRevision>>;
    prepareComparison: (...args: PublishArguments) => Promise<PageEditorRecordResult<PageEditorPreparedComparison>>;
    turnOff: (expectedRevision: number | null) => Promise<PageEditorRecordResult<RecordRevision>>;
}>;

type PublishArguments = [
    expectedRevision: number | null, draft: PageEditorRecordDraft, versionId: PageEditorVersionId, input: PageEditorPublishInput,
];

function isApproval(value: unknown): value is ActionApprovalRequestCreatedResult {
    return ActionApprovalRequestCreatedResultAnswerSchema.safeParse(value).success;
}

function readRecordResult<T>(response: RecordActionResult<T>): PageEditorRecordResult<T> {
    if (!response.ok) {
        if ('reason' in response) return { kind: 'refused', reason: response.reason };
        return { kind: response.errorCode === 'deployment_conflict' ? 'changed' : 'refused', failure: response };
    }
    const result = response.result;
    if (isApproval(result)) {
        return { kind: 'approvalNeeded', approvalId: result.artifactId, approval: result };
    }
    return { kind: 'ok', value: result };
}

export function createPageEditorRecord(target: RecordTarget, ports: PageEditorRecordPorts): PageEditorRecord {
    async function publish<T>(apply: ((input: PublicationRequest) => Promise<RecordActionResult<T>>) | undefined,
        [expectedRevision, draft, versionId, input]: PublishArguments): Promise<PageEditorRecordResult<T>> {
        const { audience, share } = input;
        const validShare = audience === 'share'
            ? share !== null && Number.isInteger(share) && share >= 1 && share <= 99
            : share === null;
        if (!validShare) return { kind: 'refused', reason: 'invalidShare' };
        return apply ? readRecordResult(await apply({
            ...target, expectedRevision, draft: { ...draft, name: input.name }, versionId,
            audience, share, compareWithToday: input.compareWithToday,
        })) : { kind: 'unavailable', block: 'revisionPublishingUnavailable' };
    }
    return {
        reopen: async signal => ports.reopen
            ? readRecordResult(await ports.reopen(target, signal))
            : { kind: 'unavailable', block: 'versionRecordUnavailable' },
        save: async (expectedRevision, draft) => ports.save
            ? readRecordResult(await ports.save({ ...target, expectedRevision, draft }))
            : { kind: 'unavailable', block: 'privateDraftSaveUnavailable' },
        publish: (...args) => publish(ports.publish, args),
        prepareComparison: (...args) => publish(ports.prepareComparison, args),
        turnOff: async expectedRevision => ports.turnOff
            ? readRecordResult(await ports.turnOff({ ...target, expectedRevision }))
            : { kind: 'unavailable', block: 'versionRecordUnavailable' },
    };
}
