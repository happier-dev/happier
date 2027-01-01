import { RunnerActivationClientError } from '@/sync/api/ephemeralRunner/runnerActivationClient';
import { resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { t } from '@/text';
import { formatResetAtTime } from '@/utils/time/formatResetAtTime';

import type { TemporaryComputerLaunchBlock } from './temporaryComputerLaunchReadiness';
import { waitsForTemporaryComputerRateLimitReset, type TemporaryComputerAvailability } from './useTemporaryComputerAvailability';
import { TemporaryComputerMaterializationResultError } from './useTemporaryComputerLaunch';

export function describeTemporaryComputerLaunchFailure(error: unknown, fallback: string): string {
    if (error instanceof TemporaryComputerMaterializationResultError) {
        switch (error.reason) {
            case 'creator_unavailable': return t('newSession.requesterCredentialsUnavailableBody');
            case 'binding_mismatch':
            case 'manifest_mismatch': return t('newSession.startTargetChanged');
            case 'encryption_mismatch': return t('secrets.catalog.status.recipient_mode_unsupported');
            case 'identity_taken': return t('errors.actionTargetUnavailable');
            case 'session_create_rejected': return t('newSession.failedToStart');
            default: return fallback;
        }
    }
    if (error instanceof RunnerActivationClientError) {
        switch (error.serverCode) {
            case 'runner_artifact_not_published': return t('newSession.temporaryComputer.unavailable.notPublished');
            case 'runner_artifact_target_not_published': return t('newSession.temporaryComputer.unavailable.platformRetired');
            case 'runner_artifact_identity_mismatch': return t('newSession.startTargetChanged');
            case 'credential_authentication_evidence_unavailable': return t('newSession.requesterCredentialsUnavailableBody');
            case 'not_found': return t('errors.actionTargetUnavailable');
            case 'encryption_setup_required':
                return resolveActionExecutionErrorMessage({ code: 'recipient_key_unavailable', details: { reason: error.serverCode } }, fallback);
        }
        return resolveActionExecutionErrorMessage({ code: error.serverCode, status: error.status }, fallback, { closedCodesOnly: true });
    }
    return fallback;
}

/**
 * The one place a Temporary-computer destination or launch problem becomes copy.
 *
 * Both pickers and the launch surface read it, so a user who is told "choose a
 * Team model" in the picker is told the same thing by the blocked Send, instead
 * of two surfaces inventing two different explanations for one fact.
 */
export function describeTemporaryComputerUnavailability(
    availability: TemporaryComputerAvailability,
): string | null {
    if (availability.status === 'available') return null;
    if (availability.status === 'loading') return t('newSession.temporaryComputer.unavailable.loading');
    if (availability.publicationFailure?.reason === 'rate_limited') {
        const resetAtMs = availability.publicationFailure.resetAtMs;
        if (resetAtMs != null && !waitsForTemporaryComputerRateLimitReset(availability)) {
            return t('newSession.temporaryComputer.unavailable.unreachable');
        }
        return resetAtMs == null
            ? t('newSession.temporaryComputer.unavailable.rateLimited')
            : t('newSession.temporaryComputer.unavailable.rateLimitedUntil', {
                // The shared reset-time owner: "10:32" today, a weekday this week, else a date (never a full timestamp).
                time: formatResetAtTime(resetAtMs),
            });
    }
    switch (availability.reason) {
        case 'automation_unsupported':
            return t('newSession.temporaryComputer.unavailable.automation');
        case 'feature_disabled':
        case 'home_unavailable':
        case 'home_identity_unavailable':
        case 'account_scope_unavailable':
            return t('newSession.temporaryComputer.unavailable.notAvailable');
        case 'artifact_unavailable':
            return t('newSession.temporaryComputer.unavailable.notPublished');
        default:
            // A transport or protocol failure is not proof that no package
            // exists, so it reads as "could not check", never "not published".
            return t('newSession.temporaryComputer.unavailable.unreachable');
    }
}

export function describeTemporaryComputerLaunchBlock(block: TemporaryComputerLaunchBlock): string {
    switch (block) {
        case 'agent_managed_install_undeclared':
            return t('newSession.temporaryComputer.blocked.agentUnsupported');
        case 'agent_plugin_distribution_unacquirable':
            return t('newSession.temporaryComputer.blocked.pluginUnacquirable');
        case 'team_credential_model_unselected':
            return t('newSession.temporaryComputer.blocked.modelUnselected');
        case 'team_credential_resource_unavailable':
            return t('newSession.temporaryComputer.blocked.modelUnavailable');
        case 'broker_selection_unavailable':
            return t('newSession.temporaryComputer.blocked.brokerUnavailable');
        case 'authoring_connectedServices_unsupported':
            return `${t('connectedServices.title')}: ${t('newSession.connectedServicesReasonNotPortable')}`;
        case 'authoring_environmentVariables_unsupported':
            return `${t('profiles.environmentVariables.title')}: ${t('newSession.profileReasonNotPortable')}`;
        case 'authoring_windowsRemoteSessionLaunchMode_unsupported':
        case 'authoring_windowsRemoteSessionConsole_unsupported':
            return `${t('machine.windows.remoteSessionModeTitle')}: ${t('newSession.mcpReasonNotPortable')}`;
        case 'authoring_windowsTerminalWindowName_unsupported':
            return `${t('settingsSession.windows.windowNameTitle')}: ${t('newSession.mcpReasonNotPortable')}`;
        case 'authoring_runtimeDescriptorV1_unsupported':
            return `${t('settingsSession.advanced.title')}: ${t('newSession.mcpReasonNotPortable')}`;
        case 'authoring_automation_unsupported':
            return `${t('newSession.automationChip.default')}: ${t('newSession.temporaryComputer.unavailable.automation')}`;
    }
}
