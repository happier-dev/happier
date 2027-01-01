import { answerReader } from '@happier-dev/protocol/json/storedReadSchema';
import { WorkflowDefinitionCreateRequestV1Schema, WorkflowDefinitionCreateResultV1Schema, WorkflowDefinitionDeleteRequestV1Schema, WorkflowDefinitionDeleteResultV1Schema, WorkflowDefinitionGetRequestV1Schema, WorkflowDefinitionGetResultV1Schema, WorkflowDefinitionListRequestV1Schema, WorkflowDefinitionListResultV1Schema, WorkflowDefinitionUpdateRequestV1Schema, WorkflowDefinitionUpdateResultV1Schema, type WorkflowDefinitionCreateRequestV1, type WorkflowDefinitionCreateResultV1, type WorkflowDefinitionDeleteResultV1, type WorkflowDefinitionGetResultV1, type WorkflowDefinitionListResultV1, type WorkflowDefinitionUpdateResultV1 } from '@happier-dev/protocol/workflows/actionsV1';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import type { WorkflowIntendedTriggerV1 } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import { WorkflowDefinitionArtifactHeaderV1ReadSchema, type WorkflowArtifactRevisionV1, type WorkflowDefinitionMetadataV1 } from '@happier-dev/protocol/workflows/workflowDefinitionV1';

import { publishWorkflowPostWriteFailure, publishWorkflowScheduleOlderVersionNotice } from '@/components/workflows/presentation/workflowPostWriteNotice';
import { HappyError } from '@/utils/errors/errors';
import { randomUUID } from '@/platform/randomUUID';
import { throwIfAborted } from '@/utils/runtime/abortSignals';
import { WorkflowActionError } from '@/sync/domains/workflows/workflowActionError';
import { callWorkflowAction, type WorkflowActionCallerContext, type WorkflowActionOperation } from './callWorkflowAction';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { publishHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { WorkflowDefinitionExportResultV1Schema, type WorkflowDefinitionExportResultV1 } from '@happier-dev/protocol/workflows/actionsV1';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { WorkflowDefinitionCaptureRequestV1Schema, WorkflowDefinitionCaptureResultV1Schema,
    WorkflowReviewCaptureRequestV1Schema, WorkflowReviewCaptureResultV1Schema,
    WorkflowSessionCaptureRequestV1Schema, WorkflowSessionCaptureResultV1Schema, WorkflowSessionCaptureSourcesV1Schema,
    type WorkflowSessionCaptureRequestV1,
    type WorkflowDefinitionCaptureRequestV1, type WorkflowDefinitionCaptureResultV1,
    type WorkflowReviewCaptureRequestV1, type WorkflowReviewCaptureResultV1 } from '@happier-dev/protocol/workflows/actionsV1';

/** Read/transform only; persistence and start remain their existing Actions. */
export async function captureWorkflowDefinition(params: WorkflowDefinitionCaptureRequestV1 & Readonly<{
    signal?: AbortSignal; accountLifetime?: ServerAccountScopeLifetime | null;
}>): Promise<WorkflowDefinitionCaptureResultV1> {
    const { signal, accountLifetime, ...input } = params;
    return callDefinitionAction({ actionId: 'workflow.definition.capture', input: WorkflowDefinitionCaptureRequestV1Schema.parse(input),
        parseResult: value => WorkflowDefinitionCaptureResultV1Schema.parse(value), ...signalOption(signal),
        ...(accountLifetime === undefined ? {} : { accountLifetime }) });
}

export async function captureReviewWorkflowDefinitions(input: WorkflowReviewCaptureRequestV1,
    accountLifetime: ServerAccountScopeLifetime, signal?: AbortSignal): Promise<WorkflowReviewCaptureResultV1> {
    return callDefinitionAction({ actionId: 'workflow.definition.capture', input: WorkflowReviewCaptureRequestV1Schema.parse(input),
        parseResult: value => WorkflowReviewCaptureResultV1Schema.parse(value), accountLifetime, ...signalOption(signal) });
}

export type WorkflowSessionCaptureSelection = Extract<WorkflowSessionCaptureRequestV1, { itemIds: readonly string[] }>;

export function listWorkflowSessionCaptureSources(session: WorkflowSessionCaptureRequestV1['session'],
    accountLifetime: ServerAccountScopeLifetime, signal?: AbortSignal) {
    return callSessionCaptureAction({ kind: 'session', session }, value => WorkflowSessionCaptureSourcesV1Schema.parse(value),
        accountLifetime, signal);
}

export function captureWorkflowSessionDefinition(input: WorkflowSessionCaptureSelection,
    accountLifetime: ServerAccountScopeLifetime, signal?: AbortSignal) {
    return callSessionCaptureAction(input, value => WorkflowSessionCaptureResultV1Schema.parse(value), accountLifetime, signal);
}

function callSessionCaptureAction<TResult>(input: WorkflowSessionCaptureRequestV1, parseResult: (value: unknown) => TResult,
    accountLifetime: ServerAccountScopeLifetime, signal?: AbortSignal): Promise<TResult> {
    return callDefinitionAction({ actionId: 'workflow.definition.capture', input: WorkflowSessionCaptureRequestV1Schema.parse(input),
        parseResult, context: { serverId: input.session.serverId }, accountLifetime, ...signalOption(signal) });
}

/** Export reads the saved Artifact once at the canonical document owner. The platform owns delivery. */
export async function exportSavedWorkflowDocument(params: Readonly<{ definitionId: string; signal?: AbortSignal }>): Promise<Extract<WorkflowDefinitionExportResultV1, { definitionId: string }>> {
    return callDefinitionAction({ actionId: 'workflow.definition.export',
        input: WorkflowDefinitionGetRequestV1Schema.parse({ definitionId: params.definitionId }),
        parseResult: (value) => answerReader(WorkflowDefinitionExportResultV1Schema.def.options[0]).parse(value), ...signalOption(params.signal) });
}

/**
 * The workflow library client: `workflow.definition.list/get/create/update/delete`.
 *
 * The library is an Account-scoped view of Artifact kind
 * `workflow-definition.v1`, alongside read-only plugin sources from the serving
 * machine's canonical projection. This module is deliberately thin: it names the
 * Action, hands the one Action front door a request the canonical Protocol
 * schema accepts, and parses the reply through the canonical result schema. It
 * adds no transport, no CRUD service and no local definition cache, so the row,
 * detail and edit surfaces all read the same identity, scope and Action owner.
 *
 * Parsing in both directions is the fail-closed boundary: a malformed request
 * never reaches the front door, and a malformed or partially migrated reply
 * never reaches a screen.
 *
 * Failures are raised as the existing canonical {@link WorkflowActionError},
 * which preserves the closed `WORKFLOW_OPERATION_ERROR_CODES_V1` vocabulary, so
 * a save conflict is recognized by code rather than by matching prose.
 */

/** Dispatch and failure mapping live at the one shared workflow Action seam. */
function callDefinitionAction<TResult>(params: Readonly<{
    actionId: ActionId;
    input: unknown;
    parseResult: (value: unknown) => TResult;
    context?: WorkflowActionCallerContext;
    accountLifetime?: ServerAccountScopeLifetime | null;
    confirmed?: true;
}> & WorkflowActionOperation): Promise<TResult> {
    return callWorkflowAction({
        ...params,
        fallbackMessage: 'Workflow definition request failed',
    });
}

function signalOption(signal: AbortSignal | undefined): Readonly<{ signal?: AbortSignal }> {
    return signal === undefined ? {} : { signal };
}

/** One shared page of Account workflows and current read-only plugin descriptors. */
export async function listWorkflowDefinitions(params: Readonly<{
    cursor?: string;
    limit?: number;
    workflow?: string;
    definitionId?: string;
    definitionIds?: readonly string[];
    signal?: AbortSignal;
    accountLifetime?: ServerAccountScopeLifetime | null;
}> = {}): Promise<WorkflowDefinitionListResultV1> {
    const input = WorkflowDefinitionListRequestV1Schema.parse({
        ...(params.cursor === undefined ? {} : { cursor: params.cursor }),
        ...(params.limit === undefined ? {} : { limit: params.limit }),
        ...(params.workflow === undefined ? {} : { workflow: params.workflow }),
        ...(params.definitionId === undefined ? {} : { definitionId: params.definitionId }),
        ...(params.definitionIds === undefined ? {} : { definitionIds: params.definitionIds }),
    });
    return callDefinitionAction({
        actionId: 'workflow.definition.list',
        input,
        parseResult: (value) => WorkflowDefinitionListResultV1Schema.parse(value),
        ...(params.accountLifetime === undefined ? {} : { accountLifetime: params.accountLifetime }),
        ...signalOption(params.signal),
    });
}

/**
 * One saved workflow with the exact Artifact revision it was read at. Edit
 * opens on that revision and returns it as `expectedRevision` when saving.
 */
export async function getWorkflowDefinition(params: Readonly<{
    definitionId: string;
    signal?: AbortSignal;
    context?: WorkflowActionCallerContext;
    accountLifetime?: ServerAccountScopeLifetime | null;
}>): Promise<WorkflowDefinitionGetResultV1> {
    const input = WorkflowDefinitionGetRequestV1Schema.parse({ definitionId: params.definitionId });
    return callDefinitionAction({
        actionId: 'workflow.definition.get',
        input,
        parseResult: (value) => WorkflowDefinitionGetResultV1Schema.parse(value),
        ...(params.accountLifetime === undefined ? {} : { accountLifetime: params.accountLifetime }),
        ...(params.context === undefined ? {} : { context: params.context }),
        ...signalOption(params.signal),
    });
}

/** An accepted editor can revalidate its Artifact revision and access without opening its body. */
export async function readWorkflowDefinitionRevision(params: Readonly<{
    definitionId: string;
    accountLifetime: ServerAccountScopeLifetime;
    signal: AbortSignal;
}>): Promise<Pick<WorkflowDefinitionGetResultV1, 'definitionId' | 'revision' | 'access'> | null> {
    const { definitionId, accountLifetime, signal } = params;
    const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
    const account = await captureLazyActionAccountContext(accountLifetime.scope.serverId, signal, undefined, accountLifetime.scope);
    try {
        const artifact = await account.readArtifactHeader(definitionId, { signal, fresh: true });
        account.assertCurrent();
        if (!artifact?.isDecrypted || !artifact.access || artifact.id !== definitionId) return null;
        const header = WorkflowDefinitionArtifactHeaderV1ReadSchema.safeParse(artifact.rawHeader);
        if (!header.success || header.data.definitionId !== definitionId
            || header.data.revision.headerVersion !== artifact.headerVersion
            || header.data.revision.bodyVersion !== artifact.bodyVersion) return null;
        return { definitionId, revision: header.data.revision, access: artifact.access };
    } catch (error) {
        throwIfAborted(signal);
        // Older Homes without the header projection retain the exact read.
        if (error instanceof HappyError && (error.status === 400 || error.status === 404 || error.status === 405)) return null;
        throw error;
    } finally {
        account.dispose();
    }
}

/**
 * Store a reusable definition. `definition` is the authored candidate in the
 * canonical ingress dialect; the request schema and the Action owner normalize
 * it, so the caller never invents a second serialization.
 */
/** Reserve the identity when the caller must keep it through a save retry. */
export async function allocateWorkflowDefinitionId(
    lifetime: ServerAccountScopeLifetime, owner?: WorkflowDefinitionCreateRequestV1['owner'], signal?: AbortSignal, source?: string,
): Promise<string> {
    if (owner?.kind === 'team') return randomUUID();
    const { scope } = lifetime;
    const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
    const account = await captureLazyActionAccountContext(scope.serverId, signal, undefined, scope);
    return account.allocateLibraryArtifactId(source, signal).finally(() => account.dispose());
}

export async function createWorkflowDefinition(params: Readonly<{
    definitionId?: string;
    definition: unknown;
    metadata: WorkflowDefinitionMetadataV1;
    intendedTriggers?: readonly WorkflowIntendedTriggerV1[];
    schedule?: WorkflowDefinitionCreateRequestV1['schedule'];
    owner?: WorkflowDefinitionCreateRequestV1['owner'];
    context?: WorkflowActionCallerContext;
    accountLifetime?: ServerAccountScopeLifetime | null;
    onRequestValidated?: () => void;
}> & WorkflowActionOperation): Promise<WorkflowDefinitionCreateResultV1> {
    const input = WorkflowDefinitionCreateRequestV1Schema.parse({
        ...(params.definitionId === undefined ? {} : { definitionId: params.definitionId }),
        definition: params.definition,
        metadata: params.metadata,
        ...(params.intendedTriggers === undefined ? {} : { intendedTriggers: params.intendedTriggers }),
        ...(params.schedule === undefined ? {} : { schedule: params.schedule }),
        ...(params.owner === undefined ? {} : { owner: params.owner }),
    });
    params.onRequestValidated?.();
    return callDefinitionAction({
        actionId: 'workflow.definition.create',
        input,
        parseResult: (value) => WorkflowDefinitionCreateResultV1Schema.parse(value),
        ...(params.accountLifetime === undefined ? {} : { accountLifetime: params.accountLifetime }),
        ...(params.context === undefined ? {} : { context: params.context }),
        ...signalOption(params.signal),
        ...(params.operationProgress === undefined ? {} : { operationProgress: params.operationProgress }),
    });
}

/**
 * Save over an existing definition at the revision the editor opened.
 *
 * `expectedRevision` is required by the canonical request, so a save that lost
 * a race is a currentness conflict the editor can present — never a silent
 * last-writer-wins overwrite of someone else's work.
 */
export async function updateWorkflowDefinition(params: Readonly<{
    definitionId: string;
    expectedRevision: WorkflowArtifactRevisionV1;
    definition: unknown;
    metadata: WorkflowDefinitionMetadataV1;
    intendedTriggers?: readonly WorkflowIntendedTriggerV1[];
    context?: WorkflowActionCallerContext;
    accountLifetime?: ServerAccountScopeLifetime | null;
}> & WorkflowActionOperation): Promise<WorkflowDefinitionUpdateResultV1> {
    const input = WorkflowDefinitionUpdateRequestV1Schema.parse({
        definitionId: params.definitionId,
        expectedRevision: params.expectedRevision,
        definition: params.definition,
        metadata: params.metadata,
        ...(params.intendedTriggers === undefined ? {} : { intendedTriggers: params.intendedTriggers }),
    });
    const lifetime = params.accountLifetime === undefined ? captureActiveServerAccountScopeLifetime() : params.accountLifetime;
    const saved = await callDefinitionAction({
        actionId: 'workflow.definition.update',
        input,
        parseResult: (value) => WorkflowDefinitionUpdateResultV1Schema.parse(value),
        ...(params.accountLifetime === undefined ? {} : { accountLifetime: params.accountLifetime }),
        ...(params.context === undefined ? {} : { context: params.context }),
        ...signalOption(params.signal),
        ...(params.operationProgress === undefined ? {} : { operationProgress: params.operationProgress }),
    });
    // A trigger that runs without the person's devices holds its own copy. What isn't renewed now is on the next read.
    if (lifetime) void import('./renewTriggersAfterKeyChange').then(async ({ renewTriggersAfterWorkflowSave }) => {
        const failed = await renewTriggersAfterWorkflowSave(lifetime.scope);
        if (lifetime.isCurrent()) publishWorkflowScheduleOlderVersionNotice(params.definitionId, failed);
    }).catch(() => undefined);
    return saved;
}

/** Take the saved link to its Discussion away. Everything else about the Workflow is saved as it stands. */
export async function unlinkWorkflowDefinitionDiscussion(params: Readonly<{
    definitionId: string;
    accountLifetime: ServerAccountScopeLifetime;
}>): Promise<void> {
    const { definition, revision, metadata: { captureProvenance: _link, ...metadata } } = await getWorkflowDefinition(params);
    await updateWorkflowDefinition({ ...params, expectedRevision: revision, definition, metadata });
}

/**
 * Remove a definition and its attached triggers. Admitted Runs are unaffected;
 * that contract is the Action owner's, not this client's.
 */
export async function deleteWorkflowDefinition(params: Readonly<{
    definitionId: string;
    /** The saved title the caller already read, for local landing feedback after the row disappears. */
    title?: string;
    /** A press takes back the Workflow it has just saved itself, so there is nothing to ask the person. */
    confirmed?: true;
    signal?: AbortSignal;
    onTransportIssued?: () => void;
    accountLifetime?: ServerAccountScopeLifetime | null;
}>): Promise<WorkflowDefinitionDeleteResultV1> {
    const input = WorkflowDefinitionDeleteRequestV1Schema.parse({ definitionId: params.definitionId });
    const lifetime = params.accountLifetime === undefined ? captureActiveServerAccountScopeLifetime() : params.accountLifetime;
    const result = await callDefinitionAction({
        actionId: 'workflow.definition.delete',
        input,
        parseResult: (value) => WorkflowDefinitionDeleteResultV1Schema.parse(value),
        ...(params.confirmed ? { confirmed: params.confirmed } : {}),
        ...(params.accountLifetime === undefined ? {} : { accountLifetime: params.accountLifetime }),
        ...signalOption(params.signal),
        ...(params.onTransportIssued ? { context: { onTransportIssued: params.onTransportIssued } } : {}),
    });
    if (lifetime?.isCurrent()) {
        // The feed publishes content changes to every client, including this one.
        publishHomeAccountChange(lifetime.scope.serverId, undefined, {
            workflowDefinitionsAffect: false,
            deletedWorkflowDefinitionIds: [input.definitionId],
            ...(params.title === undefined ? {} : { deletedArtifactTitles: { [input.definitionId]: params.title } }),
        });
        publishWorkflowPostWriteFailure(`workflow-definition-follow-up:${input.definitionId}`, result.postWriteFailure);
    }
    return result;
}

/**
 * Whether a rejected save is the canonical `currentness_conflict`.
 *
 * The code comes from the closed `WORKFLOW_OPERATION_ERROR_CODES_V1` vocabulary
 * carried by {@link WorkflowActionError}; an `Error` that merely happens to
 * mention the phrase is not a conflict, because a transport failure must not be
 * presented as "someone else saved a newer version".
 */
export function isWorkflowDefinitionConflictError(error: unknown): boolean {
    return error instanceof WorkflowActionError && error.code === 'currentness_conflict';
}
