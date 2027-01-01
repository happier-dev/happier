import { t, type TranslationKey } from '@/text';
import { MACHINE_REGISTRATION_LIMIT_REACHED } from '@happier-dev/protocol/machines/identity/installationIdentity';
import { readRemoteEnrollmentGuestErrorCode } from '@happier-dev/protocol/ssh/commandFailure';
import { MACHINE_RESTART_CONFIRM_DISPATCH_PHASE_V1 } from '@happier-dev/protocol/actions/specs/machine/reboot';
import type { ActionOperationFailureV1 } from '@happier-dev/protocol/actions/operations/v1';
import { readManagedBootstrapReasonV1, VERCEL_RESOURCE_STOPPED_CODE } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { resolveCliAcquisitionFailureMessage } from './cliAcquisitionPresentation';
import { resolveSshSignInFailureCopy } from '@/sync/domains/machines/sshSignInFailureCopy';

/**
 * Failure codes whose daemon sentence the app replaces with its own copy.
 * Setup decisions and admission failures name their remedy in the user's language.
 */
const SYSTEM_TASK_FAILURE_TRANSLATION_KEYS: Readonly<Record<string, TranslationKey>> = {
    tailscale_operator_authorization_refused: 'settings.relayAccess.tailscaleOperatorAuthorizationRefused',
    tailscale_funnel_open: 'homeGovernance.reach.relayAddressPublic',
    managed_controller_request_failed: 'managedMachines.detail.controllerRequestFailed',
    [VERCEL_RESOURCE_STOPPED_CODE]: 'managedMachines.creation.vercelSessionEnded',
    home_not_guest_reachable: 'managedMachines.creation.homeNotGuestReachable',
    managed_guest_cli_signed_release_missing: 'managedMachines.creation.signedReleaseMissing',
    guest_payload_missing: 'managedMachines.creation.homeFilesMissing',
    preset_limit_reached: 'machinePresets.limitWaits',
    pool_no_available_machine: 'machinePresets.poolNoMachine',
    remote_cli_update_required: 'setupOnboarding.remoteSshChecklist.remoteCliUpdateRequired',
    system_task_setup_in_progress: 'machine.thisComputer.setupAlreadyRunning',
    service_reconciliation_declined: 'machine.backgroundServicePrompt.replaceDeclined',
    release_channel_switch_declined: 'machine.backgroundServicePrompt.channelSwitchDeclined',
    // R12: the one-CLI question was dismissed (or Keep was not possible), or the kept CLI is gone.
    cli_choice_unanswered: 'machine.thisComputer.cliChoice.unanswered',
    cli_own_missing: 'machine.thisComputer.cliChoice.ownMissing',
};

/** The Home refused the computer being connected because the Account's Machine places are all taken. */
export function isMachineLimitRefusal(error: Readonly<{ code?: string | null; message?: string | null }>): boolean {
    return readRemoteEnrollmentGuestErrorCode(error.code, error.message) === MACHINE_REGISTRATION_LIMIT_REACHED;
}

/** The message to show for a failed system task: app copy for known codes, else the task's own message. */
export function resolveSystemTaskFailureMessage(
    error: Readonly<{ code?: string | null; message?: string | null; details?: ActionOperationFailureV1['details'];
        failureCause?: ActionOperationFailureV1['failureCause'] }>,
): string | undefined {
    const code = readManagedBootstrapReasonV1(error.code ?? undefined)?.code ?? error.code;
    if (code === 'required_fact_unavailable' && error.failureCause?.phase === MACHINE_RESTART_CONFIRM_DISPATCH_PHASE_V1) {
        return t('inbox.work.managedComputer.restartNotConfirmed');
    }
    if (code === 'home_sign_in_address_missing') {
        return [t('managedMachines.creation.homeSignInAddressMissing'), t('managedMachines.creation.homeSignInAddressAdministrator')].join(' ');
    }
    if (isMachineLimitRefusal(error)) return `${t('session.usageLimitRecovery.banner.title')} · ${t('planSurface.quotaLive.machines')}`;
    const sshFailure = resolveSshSignInFailureCopy(code, error.message);
    if (sshFailure) return sshFailure;
    const acquisitionFailure = code ? resolveCliAcquisitionFailureMessage(code) : undefined;
    if (acquisitionFailure) return acquisitionFailure;
    const key = code ? SYSTEM_TASK_FAILURE_TRANSLATION_KEYS[code] : undefined;
    if (key) {
        const details = error.details;
        return code === 'home_not_guest_reachable' && details && 'kind' in details && details.kind === 'managedGuestHome'
            ? `${t(details.reason === 'authored_network' ? 'managedMachines.creation.homeAuthoredNetworkNotReachable' : key)} (${details.homeOrigin})` : t(key);
    }
    const message = typeof error.message === 'string' ? error.message.trim() : '';
    if (message.startsWith('Unable to resolve bundled hsetup executor. Checked:')) {
        return t('settings.desktopSetupHelperMissing');
    }
    return message.length > 0 ? message : undefined;
}
