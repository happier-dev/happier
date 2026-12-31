import { writeSessionAnswerConsentSentenceV1 } from '@happier-dev/protocol/sessions/context/sessionInstructionsV1';
import { readSessionMetadataMutationFailureCodeV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { PROMPT_DOCUMENT_ACTION_SPECS } from '@happier-dev/protocol/actions/specs/prompts';
import { SessionInstructionsSetInputV1Schema } from '@happier-dev/protocol/actions/sessionStateFieldActions';
import type { ActionExecuteFailure, ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { ActionApprovalRequestCreatedResultSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { UiActionExecutorContext } from '@/sync/ops/actions/defaultActionExecutor';
import type { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import type { MountedAuthoringActionExecute } from '@/sync/ops/actions/sessionAuthoringActions';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { PromptDocArtifactRefV1Schema, type PromptDocArtifactRefV1 } from '@happier-dev/protocol/prompts/library/promptArtifactRefsV1';
import type { SessionInstructionsAuthoringDraft } from '@/sync/domains/state/sessionInstructionsDraft';
import { t } from '@/text';

export type SessionInstructionsTarget = Readonly<{
    sessionId: string;
    serverId: string;
    expectedMetadataRevision: number;
}>;

export type SessionInstructionsAuthoringResult = Readonly<{
    result: ActionExecuteResult;
    createdRef: PromptDocArtifactRefV1 | null;
    /** The caller retains its draft until the attachment result is accepted. */
    draft: SessionInstructionsAuthoringDraft;
}>;

let cachedPromptDocCreateOutputSchema: (typeof PROMPT_DOCUMENT_ACTION_SPECS)[number]['outputSchema'] | undefined;
function readPromptDocCreateOutputSchema() {
    if (cachedPromptDocCreateOutputSchema === undefined) {
        cachedPromptDocCreateOutputSchema = PROMPT_DOCUMENT_ACTION_SPECS.find(spec => spec.id === 'prompt_doc.create')?.outputSchema;
    }
    return cachedPromptDocCreateOutputSchema;
}

let frontDoorExecute: ReturnType<typeof createFrontDoorActionExecute> | null = null;

async function execute(
    actionId: ActionId,
    input: unknown,
    context: UiActionExecutorContext,
    executeAction?: MountedAuthoringActionExecute,
): Promise<ActionExecuteResult> {
    if (executeAction) return executeAction(actionId, input, { signal: context.signal });
    if (frontDoorExecute === null) {
        const { createFrontDoorActionExecute } = await import('@/sync/ops/actions/frontDoorRuntimeActionExecutor');
        frontDoorExecute ??= createFrontDoorActionExecute();
    }
    return frontDoorExecute(actionId, input, context);
}

async function createWithExecutor(
    context: UiActionExecutorContext & Readonly<{ serverId: string }>,
    draft: SessionInstructionsAuthoringDraft,
    executeAction?: MountedAuthoringActionExecute,
): Promise<SessionInstructionsAuthoringResult> {
    const title = draft.title.trim() || t('sessionInstructions.title');
    const created = await execute('prompt_doc.create', { ...draft, title }, context, executeAction);
    if (!created.ok || ActionApprovalRequestCreatedResultSchema.safeParse(created.result).success)
        return { result: created, createdRef: null, draft };
    const output: unknown = readPromptDocCreateOutputSchema()?.parse(created.result);
    const ref = PromptDocArtifactRefV1Schema.parse({ kind: 'doc', serverId: context.serverId,
        artifactId: output && typeof output === 'object' && 'artifactId' in output ? output.artifactId : undefined });
    return { result: created, createdRef: ref, draft };
}

async function create(serverId: string, draft: SessionInstructionsAuthoringDraft,
    signal?: AbortSignal, expectedAccountId?: string,
    executeAction?: MountedAuthoringActionExecute): Promise<SessionInstructionsAuthoringResult> {
    return createWithExecutor({
        serverId, surface: 'ui', authority: 'present_user', ...(signal ? { signal } : {}),
        ...(expectedAccountId !== undefined ? { expectedAccountId } : {}),
    }, draft, executeAction);
}

async function set(target: SessionInstructionsTarget, ref: PromptDocArtifactRefV1 | null, signal?: AbortSignal,
    executeAction?: MountedAuthoringActionExecute): Promise<ActionExecuteResult> {
    return execute('session.instructions.set', { ...target, ref }, {
        serverId: target.serverId, surface: 'ui', authority: 'present_user', ...(signal ? { signal } : {}),
    }, executeAction);
}

async function createAndAttach(target: SessionInstructionsTarget, draft: SessionInstructionsAuthoringDraft,
    signal?: AbortSignal, executeAction?: MountedAuthoringActionExecute): Promise<SessionInstructionsAuthoringResult> {
    // Validate the exact reviewed Session target before creating a reusable document.
    SessionInstructionsSetInputV1Schema.parse({ ...target, ref: null });
    const context = { serverId: target.serverId, surface: 'ui', authority: 'present_user', ...(signal ? { signal } : {}) } as const;
    const created = await createWithExecutor(context, draft, executeAction);
    if (!created.createdRef) return created;
    const ref = created.createdRef;
    // A conflict or an unknown attachment outcome keeps the created document reusable.
    const result = await execute('session.instructions.set', { ...target, ref }, context, executeAction);
    return { result, createdRef: ref, draft };
}

/** The present owner already saved the policy row and supplies the same captured Account for this separate effect. */
async function setAnswerConsentSentence(sessionId: string, sentence: string | null, accountLifetime: ServerAccountScopeLifetime):
    Promise<Readonly<{ ok: true }> | ActionExecuteFailure> {
    try {
        const { sync } = await import('@/sync/sync');
        await sync.patchSessionMetadataWithRetry(sessionId, metadata => writeSessionAnswerConsentSentenceV1(metadata, sentence), { accountLifetime });
        return { ok: true };
    } catch (error) {
        const errorCode = readSessionMetadataMutationFailureCodeV1(error);
        return { ok: false, errorCode, error: errorCode };
    }
}

/** Session Instructions owns the Library attachment and the Session-only consent sentence. */
export const sessionInstructionsActions = { set, create, createAndAttach, setAnswerConsentSentence };
