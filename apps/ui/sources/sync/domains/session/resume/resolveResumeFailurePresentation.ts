import { isDirectSharedSignInWaitCodeV1 } from '@happier-dev/protocol/teams/credentials/sessionBindingRejectionV1';
import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { normalizeSpawnSessionErrorDetail, readSpawnSessionRefusalCode, SESSION_MANAGED_TARGET_BUSY_CODE, SPAWN_SESSION_ERROR_CODES, type SessionSpawnLaunchErrorV1 } from '@happier-dev/protocol/spawnSession';
import { CONNECTED_SERVICE_UX_DIAGNOSTIC_CODES, readConnectedServiceUxDiagnosticFromError } from '@happier-dev/protocol/connect/connectedServiceUxDiagnostics';
import { writePersistedBackendTargetRefV2, type PersistedBackendTargetRefV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { isSessionNativeConversationUnreachable, isSessionSharedModelAccessRemoved, presentSessionStartupFailureCause, presentSessionStartupFailureRecovery, presentSessionTeamCredentialBindingRejection } from '@/components/sessions/presentation/sessionRuntimeIssuePresentation';
import { isMachineAgentStartRefusalCode, type MachineAgentStartRefusalCode } from '@/components/machines/agents/machineAgentStartRefusalCode';
import { resolveSessionSpawnNewConnectedAccountFailure, resolveSessionSpawnNewResultFailureMessage } from '@/sync/ops/actions/sessionSpawnFailurePresentation';
import { describeManagedAcquisitionRefusal } from '@/sync/ops/actions/managedAcquisitionFailureCopy';
import { resolveActionExecutionFailureMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { describeSessionSharedModelRefusal, type SharedModelSession } from '@/providers/connection/sharedModelRefusal';
import { redactBugReportSensitiveText } from '@happier-dev/protocol/bugs/reports/redaction';
import { readMachineAvailabilityReason, resolveMachineTargetUnavailableReasonCopy } from '@/sync/domains/surfaces/copy/resolveReasonCopy';
import type { SessionRuntimeTeamCredentialDenialDetailsV1 } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { teamCredentialReconnectPresentation } from '@/components/settings/teams/credentials/sourceHealthPresentation';
import { t } from '@/text';

export type ResumeFailurePresentation = Readonly<
    | { kind: 'alert'; message: string; errorCode?: string; reasonCode?: string; teamCredential?: SessionRuntimeTeamCredentialDenialDetailsV1; recovery?: 'connected_accounts' | 'machine_runtime_reload' | 'continue_from_transcript' | 'choose_account' | 'choose_model' }
    /** A Team requires another sign-in; the Team is named when the refusal names it. */
    | { kind: 'alert'; message: string; errorCode: 'team_authentication_required'; reasonCode?: undefined; recovery: 'team_sign_in'; signInTeamId: string | null }
    | { kind: 'directory_missing'; errorCode: typeof SPAWN_SESSION_ERROR_CODES.SESSION_DIRECTORY_MISSING }
    | { kind: 'agent_setup'; errorCode: MachineAgentStartRefusalCode; failureCause?: SessionSpawnLaunchErrorV1['failureCause'] }
    | { kind: 'plugin_disabled'; message: string; errorCode: 'plugin_disabled'; pluginId: string | null }
>;

/** Only the Session's owner can go on from this refusal: any recovery step, or any kind of its own, is theirs. */
export function resumeFailureNeedsOwner(presentation: ResumeFailurePresentation): boolean {
    return presentation.kind !== 'alert' || presentation.errorCode === CONNECTED_SERVICE_UX_DIAGNOSTIC_CODES.connectedServiceCredentialReconnectRequired
        || presentation.recovery !== undefined || presentation.reasonCode === 'machine_offline';
}

export function resolveResumeFailurePresentation(result: Readonly<{
    errorCode?: string | null;
    errorMessage?: string | null;
    details?: unknown;
    errorDetail?: unknown;
    failureCause?: ActionExecuteFailure['failureCause'];
}>, fallbackMessage: string, agentTarget?: PersistedBackendTargetRefV2 | null, session?: SharedModelSession | null): ResumeFailurePresentation {
    const errorCode = typeof result.errorCode === 'string' ? result.errorCode.trim() : '';
    if (errorCode === 'team_authentication_required') {
        const signInTeamId: unknown = result.details && typeof result.details === 'object' ? Reflect.get(result.details, 'signInTeamId') : undefined;
        return { kind: 'alert', message: t('session.access.authenticationRequired'), errorCode, recovery: 'team_sign_in',
            signInTeamId: typeof signInTeamId === 'string' && signInTeamId ? signInTeamId : null };
    }
    if (errorCode === 'target_unavailable' && readMachineAvailabilityReason(result.details) === 'machine_offline') {
        return { kind: 'alert', errorCode, reasonCode: 'machine_offline',
            message: resolveMachineTargetUnavailableReasonCopy(result.details) ?? fallbackMessage };
    }
    const detail = normalizeSpawnSessionErrorDetail(result.errorDetail ?? (result.details && typeof result.details === 'object'
        ? Reflect.get(result.details, 'errorDetail') : undefined));
    const launchError = detail?.kind === 'launch_error' ? detail : null;
    const requesterResumeCause = result.failureCause?.phase === 'session.message.requester_resume'
        ? result.failureCause.errorCode : null;
    const cause = readSpawnSessionRefusalCode(detail) ?? requesterResumeCause ?? undefined;
    if (isSessionSharedModelAccessRemoved(cause ?? errorCode, launchError)) {
        return { kind: 'alert', errorCode: cause ?? errorCode,
            message: presentSessionTeamCredentialBindingRejection('access_removed'), recovery: 'choose_model' };
    }
    if (detail?.kind === 'launch_error' && detail.teamCredential) {
        const reconnect = teamCredentialReconnectPresentation(detail.teamCredential.reasonCode);
        if (reconnect) return { kind: 'alert', errorCode: detail.code, message: reconnect.message, teamCredential: detail.teamCredential, recovery: 'choose_model' };
    }
    // The Agent can no longer reopen this conversation: Resume cannot recover it, Continue from its transcript can.
    if (isSessionNativeConversationUnreachable(detail ?? cause ?? errorCode)) return { kind: 'alert', message: t('session.resumeConversationUnavailable'),
        errorCode: errorCode || cause,
        reasonCode: detail?.kind === 'connected_service_resume_unreachable' ? detail.reason : cause ?? errorCode,
        recovery: 'continue_from_transcript' };
    const startupRecovery = presentSessionStartupFailureRecovery([cause, errorCode]);
    if (startupRecovery) return { kind: 'alert', message: startupRecovery.message,
        errorCode: cause || errorCode, recovery: startupRecovery.recovery };
    const agentSetupCode = isMachineAgentStartRefusalCode(cause) ? cause
        : isMachineAgentStartRefusalCode(errorCode) ? errorCode : null;
    if (agentSetupCode) {
        const failureCause = detail?.kind === 'launch_error' ? detail.failureCause : undefined;
        return { kind: 'agent_setup', errorCode: agentSetupCode,
            ...(failureCause && { failureCause }) };
    }
    if (errorCode === 'plugin_disabled') {
        const target = agentTarget?.kind === 'backend' ? writePersistedBackendTargetRefV2(agentTarget) : agentTarget;
        return { kind: 'plugin_disabled', errorCode, pluginId: target?.kind === 'agent' ? target.identity.pluginId : null,
            message: presentSessionStartupFailureCause(errorCode) ?? fallbackMessage };
    }
    if (cause === SPAWN_SESSION_ERROR_CODES.SESSION_DIRECTORY_MISSING || errorCode === SPAWN_SESSION_ERROR_CODES.SESSION_DIRECTORY_MISSING) {
        return { kind: 'directory_missing', errorCode: SPAWN_SESSION_ERROR_CODES.SESSION_DIRECTORY_MISSING };
    }
    if (detail?.kind === 'provider_error') {
        return { kind: 'alert', errorCode: detail.providerError.code,
            message: resolveSessionSpawnNewResultFailureMessage({ type: 'error', code: 'spawn_failed',
                retryable: detail.providerError.retryable, providerError: detail.providerError }) };
    }
    if (detail?.kind === 'launch_error') {
        const pool = resolveSessionSpawnNewConnectedAccountFailure({ type: 'error', code: 'spawn_failed',
            retryable: false, launchError: detail });
        if (pool) return { kind: 'alert',
            errorCode: errorCode === 'resume_failed' ? SPAWN_SESSION_ERROR_CODES.SPAWN_VALIDATION_FAILED : errorCode || detail.code,
            reasonCode: detail.code, recovery: 'connected_accounts', message: pool.message };
    }
    const diagnostic = readConnectedServiceUxDiagnosticFromError({ errorDetail: detail });
    if (diagnostic?.retryable && diagnostic.code === CONNECTED_SERVICE_UX_DIAGNOSTIC_CODES.providerSessionStateUnavailableForResume) {
        const reason = diagnostic.diagnostics?.reason;
        return { kind: 'alert', message: fallbackMessage, errorCode: diagnostic.code, reasonCode: typeof reason === 'string' ? reason : undefined };
    }
    if (diagnostic) return { kind: 'alert', errorCode: diagnostic.code,
        message: resolveSessionSpawnNewResultFailureMessage({ type: 'error', code: 'spawn_failed', retryable: diagnostic.retryable,
            launchError: { kind: 'launch_error', code: diagnostic.code, uxDiagnostic: diagnostic, message: fallbackMessage } }) };
    const ownerCode = cause ?? errorCode;
    if (ownerCode === SESSION_MANAGED_TARGET_BUSY_CODE) {
        const message = describeManagedAcquisitionRefusal(ownerCode);
        if (message) return { kind: 'alert', errorCode: ownerCode, message };
    }
    const runtimeCause = detail?.kind === 'launch_error' ? detail.failureCause : undefined;
    const sharedModel = describeSessionSharedModelRefusal(ownerCode, runtimeCause, session);
    if (ownerCode && sharedModel) return { kind: 'alert', errorCode: ownerCode, message: sharedModel };
    const causeMessage = presentSessionStartupFailureCause(ownerCode, undefined, runtimeCause);
    if (ownerCode && causeMessage) return { kind: 'alert', errorCode: ownerCode,
        message: isDirectSharedSignInWaitCodeV1(ownerCode) ? causeMessage
            : t('errors.errorWithCode', { message: causeMessage, code: ownerCode }) };
    if (detail?.kind === 'launch_error') {
        return { kind: 'alert', errorCode: ownerCode,
            message: redactBugReportSensitiveText(detail.message).trim() || fallbackMessage };
    }
    if (errorCode === SPAWN_SESSION_ERROR_CODES.SPAWN_VALIDATION_FAILED) {
        return { kind: 'alert', message: fallbackMessage, errorCode };
    }
    const message = typeof result.errorMessage === 'string' ? result.errorMessage.trim() : '';
    // A refusal may carry only its code, alone or with the Action it names: the person reads its words.
    const reason = errorCode && (message === errorCode || message.startsWith(`${errorCode}:`)) ? resolveActionExecutionFailureMessage(
        { ok: false, errorCode, error: message, ...(result.failureCause ? { failureCause: result.failureCause } : {}) }, fallbackMessage) : message;
    return { kind: 'alert', message: reason || fallbackMessage, ...(errorCode ? { errorCode } : {}) };
}
