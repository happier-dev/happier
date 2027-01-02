import type { SessionMachineReachability } from '@/sync/domains/machines/reachability/resolveSessionMachineReachability';
import type { Session } from '@/sync/domains/state/storageTypes';
import { normalizeToolNameForView } from '@happier-dev/session-core/tools';
import type { SessionOwnWorkEnd } from '@happier-dev/session-core/transcript';
import { isSessionProcessLost, isSessionStoppedOrArchived, readSessionOwnWorkEnd } from '@/sync/domains/session/control/sessionStopHold';
import { isPendingRequestAnswerableV1 } from '@happier-dev/protocol/sessions/personal/attention';
import { buildAgentRequestSemanticSummary, hasSecretAgentRequestQuestion, isStructuredAgentQuestion } from '@happier-dev/protocol/activity/agentRequestSummary';
import { isSessionActionConfirmationRequest } from '@happier-dev/protocol/sessions/metadata/sessionActionConfirmationsV1';

export type AnswerableRequest = Readonly<{
    turnId?: string | null; createdAt?: number | null;
    kind?: 'permission' | 'user_action'; tool?: string; source?: string; questionV1?: unknown; arguments?: unknown;
}>;

/**
 * Whether this request can't be answered before the Session's computer is back. While that computer is away the Home
 * keeps an answer to a permission or a question, for one exact request named by its Turn and creation time. A form that
 * does more than answer needs the running agent: a history to import, or a plan, also when it is asked as a permission.
 * So does a question for a secret, whose answer is never kept.
 */
export function requestWaitsForMachine(
    interaction: Pick<TranscriptInteraction, 'machineOffline'>,
    request: AnswerableRequest,
): boolean {
    if (interaction.machineOffline !== true) return false;
    if (!request.turnId?.trim() || typeof request.createdAt !== 'number') return true;
    if (normalizeToolNameForView(request.tool ?? '') === 'ExitPlanMode') return true;
    if (request.kind !== 'user_action' || isSessionActionConfirmationRequest(request)) return false;
    const toolName = request.tool ?? '';
    return !isStructuredAgentQuestion({ toolName, requestKind: request.kind, questionV1: request.questionV1 })
        || hasSecretAgentRequestQuestion(buildAgentRequestSemanticSummary({ kind: request.kind, toolName, toolInput: request.arguments }).questions);
}

/**
 * Whether this is a question whose answer the agent gets once the Session is resumed. The Session's process was lost, so
 * a permission or a plan has nothing left to act on, but the answer that the Home would keep for a question still
 * reaches the agent as a message.
 */
export function isQuestionAnsweredAfterResume(
    interaction: Pick<TranscriptInteraction, 'processLost'>,
    request: AnswerableRequest,
): boolean {
    return interaction.processLost === true && request.kind === 'user_action' && !isSessionActionConfirmationRequest(request)
        && !requestWaitsForMachine({ machineOffline: true }, request);
}

/** Whether the Home keeps an answer to this open request until its computer is back or its Session is resumed. */
export function isAnswerKeptForRequest(
    interaction: Pick<TranscriptInteraction, 'machineOffline' | 'processLost' | 'canApprovePermissions'>,
    request: AnswerableRequest,
): boolean {
    return isQuestionAnsweredAfterResume(interaction, request) || (interaction.machineOffline === true
        && interaction.canApprovePermissions && !requestWaitsForMachine(interaction, request));
}

/** Native prompts need a live runtime, or a Home that keeps the answer for it; host Action decisions retain their approval grant. */
export function isTranscriptPendingRequestAnswerable(
    session: Parameters<typeof deriveTranscriptInteractionFromSession>[0],
    request: AnswerableRequest & Readonly<{ kind: 'permission' | 'user_action'; source?: string }>,
    machineReachability?: SessionMachineReachability,
): boolean {
    return isPendingRequestAnswerableHere(deriveTranscriptInteractionFromSession(session, machineReachability), request);
}

/** The same question for a surface that already reads its transcript's interaction. */
export function isPendingRequestAnswerableHere(
    interaction: TranscriptInteraction,
    request: AnswerableRequest & Readonly<{ kind: 'permission' | 'user_action' }>,
): boolean {
    if (isSessionActionConfirmationRequest(request)) return interaction.canApproveActions === true;
    if (interaction.permissionDisabledReason === 'inactive' ? !isQuestionAnsweredAfterResume(interaction, request)
        : requestWaitsForMachine(interaction, request)) return false;
    return isPendingRequestAnswerableV1(request, {
        canSubmitAgentInput: interaction.canSendMessages,
        canApprovePermissions: interaction.canApprovePermissions,
    });
}

/**
 * Why this presentation cannot answer a prompt. `openSession` is the embedded read-only view: the
 * prompt is answerable, but in the full Session rather than here.
 */
export type TranscriptPermissionDisabledReason = 'public' | 'readOnly' | 'historicalReadOnly' | 'notGranted' | 'inactive' | 'openSession'
    /** This one request can't be answered before the Session's computer is back (`requestWaitsForMachine`). */
    | 'machineAway' | 'waitingForOwner';

/** A Session's tray retains read-only prompts, but hides runtime prompts while its Session is inactive. */
export function shouldShowSessionRuntimePrompts(reason: TranscriptPermissionDisabledReason | undefined): boolean {
    return reason !== 'inactive';
}

/** A runtime question can stay in its tray after a lost process if its answer reaches the resumed Session. */
export function shouldShowSessionRuntimeQuestion(
    interaction: Pick<TranscriptInteraction, 'permissionDisabledReason' | 'processLost'>,
    request: AnswerableRequest,
): boolean {
    return shouldShowSessionRuntimePrompts(interaction.permissionDisabledReason)
        || isQuestionAnsweredAfterResume(interaction, request);
}

export function isReadOnlyTranscriptPermissionReason(
    reason: TranscriptPermissionDisabledReason | undefined,
): reason is 'readOnly' | 'historicalReadOnly' {
    return reason === 'readOnly' || reason === 'historicalReadOnly';
}

export type TranscriptInteraction = Readonly<{
    canSendMessages: boolean;
    canApprovePermissions: boolean;
    /** Artifact decisions retain the access grant when the agent process is inactive. */
    canApproveActions?: boolean;
    /** Action grant for creating a fork from this transcript surface. Missing grants fail closed. */
    canFork?: boolean;
    /** Grant for opening session/workspace file surfaces. Missing grants fail closed. */
    canOpenFiles?: boolean;
    /** Grant for resolving and opening session media previews. Missing grants fail closed. */
    canPreviewMedia?: boolean;
    permissionDisabledReason?: TranscriptPermissionDisabledReason;
    /**
     * The Session reads as inactive while its Machine is offline: its open work is out of reach, not known to have ended.
     * Its requests can still be answered, and the Home keeps the answer; whatever else needs a running agent can't be done.
     */
    machineOffline?: boolean;
    /** The Session's process is known to be lost (`isSessionProcessLost`): only a question can still be answered (`isQuestionAnsweredAfterResume`). */
    processLost?: boolean;
    /** The Session's own work can end even while its transcript stays open. */
    ownWorkEnd?: SessionOwnWorkEnd | null;
    /** Why that Machine is away when it is known ("Asleep"): its rows say this instead of "Machine offline". */
    machinePowerWord?: string;
}>;

/**
 * Known write denial for one exact Session — the opposite question from
 * {@link deriveTranscriptInteraction}'s `canSendMessages`.
 *
 * `canSendMessages` fails closed, which is correct before mutating: an
 * unloaded Session, an absent access projection or an offline Home all read as
 * "cannot send". That answer must not decide whether an affordance is offered,
 * because it would take composing away from a writer whose Session simply has
 * not loaded yet. This returns `true` only when the exact Session's own access
 * projection states the capability is denied; everything else stays enabled
 * with the server as the authority.
 */
export function isSessionWriteKnownDenied(
    session: Readonly<Pick<Session, 'access' | 'historicalContentReadOnly'>> | null | undefined,
): boolean {
    return session?.historicalContentReadOnly === true || session?.access?.capabilities.submitAgentInput === false;
}

export function deriveTranscriptInteractionFromSession(
    session: Readonly<{
        access?: Session['access'];
        active?: boolean | null | undefined;
        presence?: 'online' | number | null | undefined;
        historicalContentReadOnly?: Session['historicalContentReadOnly'];
        /** Already read with `isSessionProcessLost`, for a caller that passes only a few of the Session's facts. */
        processLost?: boolean;
        ownWorkEnd?: SessionOwnWorkEnd | null;
    }> & Parameters<typeof readSessionOwnWorkEnd>[0],
    machineReachability?: SessionMachineReachability,
    machinePowerWord?: string | null,
): TranscriptInteraction {
    // Treat `session.active` as the source of truth. When `active` is missing/unknown, be conservative
    // and treat the session as inactive for interaction surfaces like permission approvals.
    const isSessionActive = session.active === true;
    const machineOffline = !isSessionActive && machineReachability === 'unreachable';
    const processLost = !isSessionActive && (session.processLost ?? isSessionProcessLost(session));
    // Only its computer is away, so what the agent asked is still open, unless its process was lost or somebody ended the Session.
    const acceptsAnswers = isSessionActive || (machineOffline && !processLost && !isSessionStoppedOrArchived(session));

    const ownWorkEnd = session.ownWorkEnd === undefined ? readSessionOwnWorkEnd(session) : session.ownWorkEnd;
    const interaction: TranscriptInteraction = {
        ...deriveTranscriptInteraction({ kind: 'session', access: session.access, isSessionActive: acceptsAnswers }),
        ...(machineOffline && !session.historicalContentReadOnly ? { machineOffline: true, ...(machinePowerWord ? { machinePowerWord } : {}) } : {}),
        ...(processLost && !session.historicalContentReadOnly ? { processLost: true } : {}),
        ...(ownWorkEnd ? { ownWorkEnd } : {}),
    };
    if (!session.historicalContentReadOnly) return interaction;
    return {
        ...interaction,
        canSendMessages: false,
        canApprovePermissions: false,
        canApproveActions: false,
        canFork: false,
        permissionDisabledReason: 'historicalReadOnly',
    };
}

export function deriveTranscriptInteraction(
    input:
        | Readonly<{
              kind: 'session';
              access?: Session['access'];
              isSessionActive?: boolean | null | undefined;
          }>
        | Readonly<{
              kind: 'public';
          }>,
): TranscriptInteraction {
    if (input.kind === 'public') {
        return {
            canSendMessages: false,
            canApprovePermissions: false,
            canApproveActions: false,
            canFork: false,
            canOpenFiles: false,
            canPreviewMedia: false,
            permissionDisabledReason: 'public',
        };
    }

    const canSendMessages = input.access?.capabilities.submitAgentInput === true;
    const baseCanApprovePermissions = input.access?.capabilities.approveRuntimePermissions === true;
    const isSessionActive = input.isSessionActive !== false;
    const canApprovePermissions = baseCanApprovePermissions && isSessionActive;
    const permissionDisabledReason: TranscriptInteraction['permissionDisabledReason'] = !isSessionActive
        ? 'inactive'
        : canApprovePermissions
            ? undefined
            : input.access?.level === 'view'
                ? 'readOnly'
                : 'notGranted';

    return {
        canSendMessages,
        canApprovePermissions,
        canApproveActions: baseCanApprovePermissions,
        canFork: canSendMessages,
        canOpenFiles: input.access?.capabilities.readTranscript === true,
        canPreviewMedia: input.access?.capabilities.readTranscript === true,
        permissionDisabledReason,
    };
}
