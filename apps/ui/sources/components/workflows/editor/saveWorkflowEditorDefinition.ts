import { ActionApprovalRequestCreatedResultAnswerSchema } from '@happier-dev/protocol/actions/actionApprovalRequestCreatedResultV1';
import { WORKFLOW_STORE_ACTION_IDS_V1 } from '@happier-dev/protocol/actions/actionIds';
import { WorkflowActionOutputSchemasV1, WorkflowDefinitionCreateResultV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import { WORKFLOW_AUTHORING_ACTION_ID } from '@happier-dev/protocol/actions/workflowAuthoringActionIds';
import { WorkflowDraftMutationResultV1Schema, type WorkflowDraftSaveInputV1 } from '@happier-dev/protocol/actions/workflowAuthoringAction';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { WORKFLOW_STORE_SETUP_ROOT_CONFLICT_V1 } from '@happier-dev/protocol/workflows/workflowStoreActionsV1';
import { omitWorkflowSavedFromV1, type WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';
import type { WorkflowIntendedTriggerV1 } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { callWorkflowAction, type WorkflowActionCallerContext, type WorkflowActionOperation } from '@/sync/domains/workflows/callWorkflowAction';
import { allocateWorkflowDefinitionId, createWorkflowDefinition, getWorkflowDefinition, updateWorkflowDefinition } from '@/sync/domains/workflows/workflowDefinitionActions';
import { projectWorkflowCaptureMetadata } from '@/sync/domains/workflows/workflowCaptureMetadata';
import { buildWorkflowEditorDraftFromDefinition } from '@/sync/domains/workflows/workflowAuthoring';
import { WorkflowActionError } from '@/sync/domains/workflows/workflowActionError';
import { updateRepositoryWorkflow } from '@/sync/domains/workflows/workflowRepositoryActions';
import { scopedHomeActionExecutor } from '@/sync/ops/actions/scopedHomeActionExecutor';
import type { WorkflowEditorDraft } from '@/sync/domains/workflows/workflowEditorDraft';
import { workflowEditorSnapshotsEqual } from './useWorkflowEditorHistory';

export type PendingWorkflowDefinitionUpdate = Pick<Parameters<typeof updateWorkflowDefinition>[0], 'definitionId' | 'expectedRevision' | 'metadata'>
    & Readonly<{ definition: WorkflowDefinitionV1 }>;

export type WorkflowEditorSavedRevision = Pick<Awaited<ReturnType<typeof createWorkflowDefinition>>, 'definitionId' | 'revision'>;

export function saveRepositoryWorkflowEditorDefinition(params: Parameters<typeof updateRepositoryWorkflow>[0]
    & Readonly<{ changed: boolean }>) {
    const { changed, ...update } = params;
    return update.expectedHash === null || changed ? updateRepositoryWorkflow(update) : Promise.resolve(null);
}
export type PendingWorkflowDefinitionCreate = Readonly<{
    input: Pick<Parameters<typeof createWorkflowDefinition>[0], 'metadata' | 'intendedTriggers' | 'owner'> & { definitionId: string; definition: WorkflowDefinitionV1 };
    draft: WorkflowEditorDraft;
    description: string;
}>;

export function parseMountedWorkflowDraftMutation(value: unknown) {
    const mutation = WorkflowDraftMutationResultV1Schema.safeParse(value);
    return mutation.success ? mutation.data : ActionApprovalRequestCreatedResultAnswerSchema.parse(value);
}

export async function saveMountedWorkflowDraft(accountLifetime: ServerAccountScopeLifetime,
    draftId: string, options?: WorkflowActionOperation & Pick<WorkflowDraftSaveInputV1, 'asCopy'>) {
    const { asCopy, ...operation } = options ?? {};
    const execute = createFrontDoorActionExecute(undefined, { useCapturedWorkflowDraftChildren: true });
    return await callWorkflowAction({ actionId: WORKFLOW_AUTHORING_ACTION_ID.draftSave,
        input: { scope: accountLifetime.scope, draftId, ...(asCopy ? { asCopy } : {}) }, accountLifetime, execute, ...operation,
        parseResult: parseMountedWorkflowDraftMutation });
}

/** The editor and the in-place sentence replay the same Create request after an uncertain result. */
export async function saveWorkflowEditorDefinition(params: Readonly<{
    draft: WorkflowEditorDraft;
    description: string;
    definition: WorkflowDefinitionV1;
    intendedTriggers?: readonly WorkflowIntendedTriggerV1[];
    owner?: PendingWorkflowDefinitionCreate['input']['owner'];
    saved: WorkflowEditorSavedRevision | null;
    baseline: Readonly<{ draft: WorkflowEditorDraft | null; description: string }>;
    pendingCreate: PendingWorkflowDefinitionCreate | null;
    retainCreate: (pending: PendingWorkflowDefinitionCreate | null) => void;
    copying?: boolean;
    onStoreCopySaved?: () => void;
    accountLifetime: ServerAccountScopeLifetime;
    caller?: WorkflowActionCallerContext;
    operation?: WorkflowActionOperation;
    isCurrent: () => boolean;
    trackUpdate?: (pending: PendingWorkflowDefinitionUpdate) => () => void;
    acknowledge: (result: Awaited<ReturnType<typeof createWorkflowDefinition>>, draft: WorkflowEditorDraft,
        description: string, kind: 'created' | 'updated') => void;
}>): Promise<WorkflowEditorSavedRevision | null> {
    const draft = params.copying && params.draft.savedFrom !== undefined
        ? { ...params.draft, savedFrom: undefined } : params.draft;
    const { description, accountLifetime, caller } = params;
    const definition = params.copying ? omitWorkflowSavedFromV1(params.definition) : params.definition;
    const trimmedDescription = description.trim();
    const metadata = { title: draft.name.trim(),
        ...(trimmedDescription.length === 0 ? {} : { description: trimmedDescription }),
        ...projectWorkflowCaptureMetadata(draft) };
    const intended = params.intendedTriggers === undefined ? {} : { intendedTriggers: params.intendedTriggers };
    const options = { accountLifetime, ...(caller === undefined ? {} : { context: caller, signal: caller.signal }), ...params.operation };
    let saved = params.saved;
    let baseline = params.baseline;
    const stagedSetup = draft.storeBundle;
    if (stagedSetup?.update && !params.copying) {
        const { update, memberIds, promptIds } = stagedSetup;
        const actionId = WORKFLOW_STORE_ACTION_IDS_V1.apply;
        const applied = await callWorkflowAction({
            actionId, ...options,
            ...(caller ? {} : { execute: scopedHomeActionExecutor(accountLifetime.scope),
                context: { surface: 'ui', authority: 'present_user' } }),
            input: { ...update, setup: {
                definitionId: update.mode === 'copy_separate' ? draft.draftId : update.definitionId,
                title: metadata.title, ...(metadata.description === undefined ? {} : { description: metadata.description }),
                definition, memberIds, promptIds,
            } },
            parseResult: WorkflowActionOutputSchemasV1[actionId].parse,
        });
        if (!params.isCurrent()) return null;
        const receipt = applied.kind === 'replaced' || applied.kind === 'separate' ? applied.receipt : undefined;
        if (!receipt) throw new WorkflowActionError({ rawCode: 'currentness_conflict', message: 'currentness_conflict' });
        const { storeBundle: _storeBundle, storeCopy: _storeCopy, ...acceptedDraft } = draft;
        params.acknowledge(receipt, acceptedDraft, description, applied.kind === 'separate' ? 'created' : 'updated');
        return { definitionId: receipt.definitionId, revision: receipt.revision };
    }
    if (params.copying || saved === null || params.pendingCreate !== null) {
        const storeBundle = saved === null || (params.copying && stagedSetup?.update)
            ? (params.pendingCreate?.draft ?? draft).storeBundle : undefined;
        const retained = params.pendingCreate ?? { input: {
            definitionId: storeBundle && !params.copying ? draft.draftId : await allocateWorkflowDefinitionId(accountLifetime, params.owner, options.signal),
            definition,
            metadata: { ...metadata, ...(draft.storeCopy === undefined || saved !== null ? {} : { storeCopy: draft.storeCopy }) }, ...intended, ...(params.owner ? { owner: params.owner } : {}) }, draft, description };
        let result;
        let accepted: Pick<PendingWorkflowDefinitionCreate, 'draft' | 'description'> = retained;
        if (storeBundle) {
            params.retainCreate(retained);
            const actionId = WORKFLOW_STORE_ACTION_IDS_V1.adopt;
            const { source, memberIds, promptIds } = storeBundle;
            const { definitionId, definition, metadata: { title, description } } = retained.input;
            try {
                const adopted = await callWorkflowAction({
                    actionId, ...options,
                    ...(caller ? {} : { execute: scopedHomeActionExecutor(accountLifetime.scope),
                        context: { surface: 'ui', authority: 'present_user' } }),
                    input: { source, setup: { definitionId, definition, title, description, memberIds, promptIds } },
                    parseResult: WorkflowActionOutputSchemasV1[actionId].parse,
                });
                result = WorkflowDefinitionCreateResultV1Schema.parse(adopted.receipt);
            } catch (error) {
                if (params.copying || !(error instanceof WorkflowActionError) || error.code !== 'currentness_conflict'
                    || !error.rawDetails || typeof error.rawDetails !== 'object' || !('reason' in error.rawDetails)
                    || error.rawDetails.reason !== WORKFLOW_STORE_SETUP_ROOT_CONFLICT_V1) throw error;
                const current = await getWorkflowDefinition({ definitionId, ...options });
                const lineage = current.metadata.storeCopy?.lineage;
                // Only the copy this draft created: a later edit elsewhere keeps the ordinary conflict.
                if (current.revision.headerVersion !== 1 || current.revision.bodyVersion !== 1
                    || current.access !== 'owner' || !lineage || lineage.memberKey !== undefined
                    || !sameStrictJsonValue(lineage.source, source)) throw error;
                result = current;
                accepted = {
                    draft: buildWorkflowEditorDraftFromDefinition({
                        draftId: draft.draftId, definition: current.definition, name: current.metadata.title,
                        editability: current.editability, ...projectWorkflowCaptureMetadata(current.metadata),
                        storeCopy: current.metadata.storeCopy, storeBundle,
                    }),
                    description: current.metadata.description ?? '',
                };
            }
        } else {
            const firstAttempt = params.pendingCreate === null;
            try {
                result = await createWorkflowDefinition({ ...retained.input, ...options,
                    ...(firstAttempt ? { onRequestValidated: () => params.retainCreate(retained) } : {}),
                });
            } catch (error) {
                // A no-effect refusal on replay cannot settle the earlier uncertain Create.
                if (firstAttempt && error instanceof WorkflowActionError && error.actionFailure?.effectAttempted === false) {
                    params.retainCreate(null);
                }
                throw error;
            }
        }
        if (!params.copying && retained.input.metadata?.storeCopy) params.onStoreCopySaved?.();
        if (!params.isCurrent()) return null;
        saved = { definitionId: result.definitionId, revision: result.revision };
        baseline = accepted;
        params.acknowledge(result, accepted.draft, accepted.description, 'created');
        params.retainCreate(null);
    }
    if (saved !== null && (!workflowEditorSnapshotsEqual(draft, baseline.draft) || description !== baseline.description)) {
        const update = { definitionId: saved.definitionId, expectedRevision: saved.revision, definition, metadata };
        const stopTracking = params.trackUpdate?.(update);
        try {
            const result = await updateWorkflowDefinition({ ...update, ...intended, ...options });
            if (!params.isCurrent()) return null;
            saved = { definitionId: result.definitionId, revision: result.revision };
            params.acknowledge(result, draft, description, 'updated');
        } finally {
            stopTracking?.();
        }
    }
    return saved;
}
