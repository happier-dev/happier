import type { UnattributedApproval } from '@happier-dev/agent-session-host/nativeSessionOperationTypes';
import type {
    InteractionTransientApprovalAuthorRequestV1,
    InteractionTransientAuthorQuestionV1,
    InteractionTransientAuthorRequestV1,
    InteractionTransientChoiceSelectionV1,
    InteractionTransientConfirmationAuthorRequestV1,
    InteractionTransientConfirmationResultV1,
    InteractionTransientQuestionAnswerV1,
    InteractionTransientQuestionsAuthorRequestV1,
    InteractionTransientQuestionsResultV1,
    InteractionTransientRequesterV1,
    InteractionTransientResultV1,
    SessionInputCausalPermissionAuthorityV1,
} from '@happier-dev/protocol';
import type {
    CurrentSessionPresentationIntentV1,
    CurrentSessionPresentationOwnerV1,
} from '@happier-dev/protocol/sessions';
import type { PluginDiagnosticData, PluginServices } from '@happier-dev/plugin-sdk';
import type { AgentRuntimeContext } from '@happier-dev/plugin-sdk/agents/runtime';
import type { PermissionRequestOwner } from '@/agent/permissions/permissionRequestOwner';
import type { AcpPermissionCallContext } from '@/agent/acp/permissions/acpPermissionHandler';

/**
 * Host-private aliases of the Protocol interaction contract. These retain the
 * current-Session seam's names without introducing a second request/result
 * vocabulary or an author-controlled request stamp.
 */
export type HostSessionQuestion = InteractionTransientAuthorQuestionV1;
export type HostSessionChoiceAnswer = InteractionTransientChoiceSelectionV1;
export type HostSessionQuestionAnswer = InteractionTransientQuestionAnswerV1;
export type HostSessionApprovalRequest = InteractionTransientApprovalAuthorRequestV1;
export type HostSessionQuestionsRequest = InteractionTransientQuestionsAuthorRequestV1;
export type HostSessionConfirmationRequest = InteractionTransientConfirmationAuthorRequestV1;
export type HostSessionInteractionRequest = InteractionTransientAuthorRequestV1;
export type HostSessionApprovalResult = Awaited<ReturnType<AgentRuntimeContext['services']['interactions']['requestApproval']>> & Readonly<{ personRefused?: true }>;
export type HostSessionQuestionsResult = InteractionTransientQuestionsResultV1;
export type HostSessionConfirmationResult = InteractionTransientConfirmationResultV1;
export type HostSessionInteractionResult = InteractionTransientResultV1;

/**
 * Requester facts are derived by the invocation owner, while the canonical
 * current-Session owner adds request/session identity, timestamps, expiry,
 * and all lifecycle settlement. The optional fallback is only host-originated
 * caller attribution; the Native Agent adapter passes it to that same owner.
 */
export type HostSessionInteractionOptions = Readonly<{
    buildNativeChoices?: import('@happier-dev/agents').SessionPermissionChoicesProducerV1;
    admitPlanRevision?: AcpPermissionCallContext['admitPlanRevision'];
    planExitChoiceId?: AcpPermissionCallContext['planExitChoiceId'];
    signal?: AbortSignal;
    requester?: InteractionTransientRequesterV1;
    permissionContext?: Readonly<{
        origin?: AcpPermissionCallContext['origin'];
        owner?: PermissionRequestOwner;
        lifetime?: 'turn' | 'occurrence';
        /** Native tool call correlation. An approval's routing ID still comes from its subject or request. */
        toolCallId?: string;
        sidechainId?: AcpPermissionCallContext['sidechainId'];
        /** Exact active turn, stamped by the invocation host rather than a plugin. */
        turnId?: string | null;
        /** Immutable authority carried from the exact admitted input, if any. */
        causalPermissionAuthority?: SessionInputCausalPermissionAuthorityV1 | null;
        callerPermissionMode?: string | null;
        actionRequestAttributionV1?: AcpPermissionCallContext['actionRequestAttributionV1'];
        requireExplicitApproval?: AcpPermissionCallContext['requireExplicitApproval'];
        nativeSubagentInheritsPlan?: AcpPermissionCallContext['nativeSubagentInheritsPlan'];
        followsSessionPolicy?: AcpPermissionCallContext['followsSessionPolicy'];
        hostPermissionIntent?: AcpPermissionCallContext['hostPermissionIntent'];
    }>;
}>;

export type HostNativeChildPermissionContext = Readonly<{
    turnId: string;
    causalPermissionAuthority: SessionInputCausalPermissionAuthorityV1;
    callerPermissionMode?: string | null;
    actionRequestAttributionV1?: AcpPermissionCallContext['actionRequestAttributionV1'];
    followsSessionPolicy?: true;
    lifetime: 'occurrence';
}>;

export interface HostCurrentSessionInteractionsService {
    readUnattributedApproval?(phase: 'idle'): UnattributedApproval | Promise<UnattributedApproval>;
    captureNativeChildPermissionContext?(turnId: string): HostNativeChildPermissionContext | undefined;
    request(request: HostSessionApprovalRequest, options?: HostSessionInteractionOptions): Promise<HostSessionApprovalResult>;
    request(request: HostSessionQuestionsRequest, options?: HostSessionInteractionOptions): Promise<HostSessionQuestionsResult>;
    request(request: HostSessionConfirmationRequest, options?: HostSessionInteractionOptions): Promise<HostSessionConfirmationResult>;
}

export type HostSessionPresentationStatefulResult =
    | Readonly<{ status: 'applied' | 'unchanged'; revision: string }>
    | Readonly<{ status: 'conflict' | 'unavailable'; diagnostic: PluginDiagnosticData }>;
export type HostSessionPresentationOneShotResult = HostSessionPresentationStatefulResult
    | Readonly<{ status: 'outcomeUnknown'; diagnostic: PluginDiagnosticData }>;

/** Invocation facts are host-stamped before the session owner adds `sessionId`. */
export type HostSessionPresentationOwner = Readonly<
    Omit<CurrentSessionPresentationOwnerV1, 'sessionId'>
>;

/** One host-stamping owner for every Plugin invocation presentation identity. */
export function createHostSessionPresentationOwner(input: Readonly<{
    pluginId: string;
    contributionId: string;
    generationId: string;
    invocationId: string;
}>): HostSessionPresentationOwner {
    return Object.freeze({
        pluginId: input.pluginId,
        contributionId: input.contributionId,
        generationId: input.generationId,
        invocationId: input.invocationId,
    });
}

export interface HostCurrentSessionPresentationService {
    notify(request: { operationId: string; message: string; severity: 'info' | 'warning' | 'error' }, options?: { signal?: AbortSignal }): Promise<HostSessionPresentationOneShotResult>;
    setStatus(request: { operationId: string; key: string; text: string | null; owner: HostSessionPresentationOwner }, options?: { signal?: AbortSignal }): Promise<HostSessionPresentationStatefulResult>;
    setWidget(request: { operationId: string; key: string; placement: 'beforeComposer' | 'afterComposer'; lines: readonly string[] | null; owner: HostSessionPresentationOwner }, options?: { signal?: AbortSignal }): Promise<HostSessionPresentationStatefulResult>;
    /** Retirement cleanup removes every transient row owned by this exact invocation. */
    purgeOwner(request: {
        operationId: string;
        owner: HostSessionPresentationOwner;
    }): Promise<HostSessionPresentationStatefulResult>;
    replaceComposerText(request: { operationId: string; text: string }, options?: { signal?: AbortSignal }): Promise<HostSessionPresentationOneShotResult>;
    /** Applies one reversible intent to the exact bound current Session UI. */
    present(request: { operationId: string; intent: CurrentSessionPresentationIntentV1 }, options?: { signal?: AbortSignal }): Promise<HostSessionPresentationOneShotResult>;
}

export type HostCurrentSessionUiServices = Readonly<{
    interactions: HostCurrentSessionInteractionsService;
    presentation?: HostCurrentSessionPresentationService;
    readObservedActiveTurnId?(): string | null;
    readUnattributedApproval?(phase?: 'idle'): UnattributedApproval | Promise<UnattributedApproval>;
}>;

/** Host-local name for the exact public service bag carried into Agent code. */
export type HostPluginServices = PluginServices;
