import { t } from '@/text';
import { ManagedNativeFailureDetailsV1Schema } from '@happier-dev/protocol/actions/operations/v1';
import { PAIRING_CONTENT_RELINK_REQUIRED } from '@happier-dev/protocol/crypto/pairingProvisioning';
import { SESSION_MANAGED_TARGET_BUSY_CODE } from '@happier-dev/protocol/spawnSession';
import { VERCEL_RESOURCE_STOPPED_CODE } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { CONCURRENT_COMPUTER_LIMIT_REACHED, HOSTED_LAUNCH_REQUIRES_PLAIN_PRESET } from '@happier-dev/protocol/machines/managed/managedRefusalCodeV1';
import { resolveSystemTaskFailureMessage } from '@/components/systemTasks/resolveSystemTaskFailureMessage';

/**
 * The typed use-time refusal of a managed acquisition in one sentence, or `null` for a code it does not know.
 * A preset's availability card and a failed creation's step read the same words; the machine list says the
 * controller one too.
 */
export function describeManagedAcquisitionRefusal(code: string, details?: unknown): string | null {
    switch (code) {
        case SESSION_MANAGED_TARGET_BUSY_CODE: return t('sessionInfo.managedTargetBusy');
        case 'permission_denied': return t('session.startFailure.cause.permission_denied');
        case 'team_seat_required': return t('session.startFailure.teamCredentialBinding.presetSeatRequired');
        case 'controller_unavailable': return t('managedMachines.controller.requiredUnnamed');
        // The provider account it was made with was removed or connected again under another identity.
        case 'plugin_connected_account_binding_unavailable':
        case 'credential_snapshot_unavailable':
        case 'credential_unavailable': return t('session.startFailure.cause.credential_unavailable');
        // The Home's way to the provider account did not answer.
        case 'broker_operation_unavailable':
        case 'provider_unavailable': return t('session.startFailure.cause.provider_unavailable');
        case 'acquisition_disabled': return t('session.startFailure.cause.acquisition_disabled');
        case 'cloud_runs_required': return t('workflows.triggers.composerSentence.needsCloudRuns');
        case 'preset_not_found':
        case 'preset_archived': return t('session.startFailure.cause.preset_unavailable');
        case 'account_mode_mismatch': return t('session.startFailure.cause.account_mode_mismatch');
        case 'no_trusted_machine_online': return t('session.startFailure.cause.no_trusted_machine_online');
        case 'full_access_required': return t('managedMachines.creation.fullAccessRequired');
        case 'terms_acceptance_required': return t('session.startFailure.cause.terms_acceptance_required');
        case 'insufficient_credits': return t('session.startFailure.cause.insufficient_credits');
        case 'spend_limit_reached': return t('session.startFailure.cause.spend_limit_reached');
        case CONCURRENT_COMPUTER_LIMIT_REACHED: return t('session.startFailure.cause.concurrent_computer_limit_reached');
        // An admin allows only some sizes for new computers.
        case 'broker_rental_entry_changed': return t('cloudComputers.rentalTermsChanged');
        case 'home_compute_policy_excluded': return t('session.startFailure.cause.home_compute_policy_excluded');
        case 'team_compute_policy_excluded': return t('session.startFailure.cause.team_compute_policy_excluded');
        case 'plan_lapsed': return t('session.startFailure.cause.plan_lapsed');
        // Only for a person's own provider account: a Home keeps why its own refuses for its operator.
        case 'native_billing_required': return t('session.startFailure.cause.provider_bill_unpaid');
        case 'lease_unavailable': return t('session.startFailure.cause.lease_unavailable');
        case HOSTED_LAUNCH_REQUIRES_PLAIN_PRESET: return t('managedOneOff.hostedLaunchRequiresPlainPreset');
        case 'recipient_key_unavailable':
        case 'encryption-material-unavailable':
        case PAIRING_CONTENT_RELINK_REQUIRED: return t('machineSignIn.needsRecoveryKeyDevice');
        case 'machine_setup_app_preparation_unavailable': return t('cloudComputers.appSetupUnavailable');
        case 'controller_pairing_required': return t('session.startFailure.cause.controller_pairing_required');
        case 'controller_retired': return t('session.startFailure.cause.controller_retired');
        case 'request_conflict': return t('session.startFailure.cause.request_conflict');
        case 'intent_changed': return t('session.startFailure.cause.intent_changed');
        case 'native_intent_unsupported': return t('managedMachines.creation.intentUnsupported');
        case 'connected_service_credential_reconnect_required': return t('managedMachines.creation.signInEnded');
        case 'native_setup_failed': {
            const parsed = ManagedNativeFailureDetailsV1Schema.safeParse(details);
            const cause = parsed.success ? parsed.data.nativeCause : undefined;
            if (!cause || !('localCause' in cause) || cause.localCause !== 'native_command_failed' || cause.command !== 'up') return null;
            // The devcontainer CLI exits with 1 on a failed build; BuildKit includes the Dockerfile step's own exit code.
            const step = cause.stderr?.match(/^(?:\[[^\r\n\]]+\] )?(?:#\d+ )?ERROR: (?:failed to solve: )?process "(.+)" did not complete successfully: exit code: (\d+)$/mu);
            return step?.[1] && step[2] ? t('managedMachines.creation.devcontainerBuildFailed', { command: step[1], exitCode: step[2] }) : null;
        }
        case 'devcontainer_config_unreadable': {
            const parsed = ManagedNativeFailureDetailsV1Schema.safeParse(details);
            const cause = parsed.success ? parsed.data.nativeCause : undefined;
            const location = cause && 'localCause' in cause && cause.localCause === code ? cause.location : undefined;
            return t('managedMachines.creation.devcontainerConfigUnreadable', {
                location: location ? `${location.line}:${location.column}` : undefined,
            });
        }
        case 'computer_unreadable': return t('managedMachines.creation.computerUnreadable');
        case 'computer_key_unavailable': return t('managedMachines.creation.computerKeyUnavailable');
        case 'managed_not_found':
        case 'native_resource_absent': return t('session.startFailure.cause.managed_not_found');
        case 'child_unavailable': return t('errors.machineStopped');
        case 'enrollment_retired': return t('session.startFailure.cause.enrollment_retired');
        case 'guest_payload_missing':
        case 'home_sign_in_address_missing':
        case 'preset_limit_reached':
        case VERCEL_RESOURCE_STOPPED_CODE: return resolveSystemTaskFailureMessage({ code }) ?? null;
        default: return null;
    }
}
