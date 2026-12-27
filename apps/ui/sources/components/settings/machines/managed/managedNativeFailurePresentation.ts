import { ManagedControllerRequestFailureDetailsV1Schema, ManagedGuestHomeFailureDetailsV1Schema, ManagedNativeFailureDetailsV1Schema, type ActionOperationSnapshotV1 } from '@happier-dev/protocol/actions/operations/v1';
import type { MachineProvisionerNativeCauseV1, ProviderObservationV1 } from '@happier-dev/protocol/machines/managed/providerFactsV1';
import type { HomeEnrollmentCarrierFailure } from '@happier-dev/protocol/ssh/commandFailure';
import { ExternalActionHttpErrorSchema } from '@happier-dev/protocol/actions/externalActionApi';
import type { ActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { describeManagedAcquisitionRefusal } from '@/sync/ops/actions/managedAcquisitionFailureCopy';
import { presentActionExecutionFailure } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';

export { describeManagedAcquisitionRefusal } from '@/sync/ops/actions/managedAcquisitionFailureCopy';
import { SETTINGS_ROUTES } from '@/components/settings/catalog/routes';
import { MACHINE_PRESET_ACCOUNT_ENCRYPTION_OFF, MACHINE_PRESET_TEAM_KEY_PENDING } from '@/sync/domains/machines/presets/machinePresetReadFailure';
import { t } from '@/text';
import type { ManagedProvisionerFailure } from './managedProvisionerClient';

type ManagedReadFailure = Omit<ManagedProvisionerFailure, 'kind'>;

export function presentManagedReadFailure(failure: ManagedReadFailure, providerId: string,
    localize: (pluginId: string, status: NonNullable<ManagedReadFailure['status']>) => string,
) {
    const message = failure.message ?? (failure.status ? localize(providerId, failure.status) : undefined);
    return presentActionExecutionFailure({
        ok: false, errorCode: failure.code, message, remediation: failure.remediation,
        details: failure.details, failureCause: failure.failureCause, requestId: failure.requestId,
    }, t('managedMachines.options.unavailable'));
}

/** Existing Details disclosures accept only typed causes and the Action's correlation identity. */
export function describeManagedActionFailureDiagnostic(code: string, details?: unknown, requestId?: string, failureCause?: ActionFailureCauseV1): string {
    let diagnostic = code;
    const native = ManagedNativeFailureDetailsV1Schema.safeParse(details);
    const controller = ManagedControllerRequestFailureDetailsV1Schema.safeParse(details);
    const guestHome = ManagedGuestHomeFailureDetailsV1Schema.safeParse(details);
    if (native.success) diagnostic = describeManagedNativeFailureDiagnostic(code, native.data.nativeCause);
    else if (guestHome.success) diagnostic = describeManagedHomeCarrierFailureDiagnostic(code, guestHome.data.carrierFailure);
    else if (controller.success) diagnostic = [code, controller.data.category,
        controller.data.status ? `HTTP ${controller.data.status}` : undefined,
        controller.data.code === code ? undefined : controller.data.code].filter(Boolean).join(' · ');
    else {
        const parsed = ExternalActionHttpErrorSchema.safeParse(details);
        if (parsed.success && 'code' in parsed.data && parsed.data.code === 'action_outcome_unknown'
            && parsed.data.code === code && 'diagnostic' in parsed.data) {
            const cause = parsed.data.diagnostic;
            diagnostic = [code, cause.reason, 'errorCode' in cause ? cause.errorCode : undefined].filter(Boolean).join(' · ');
        }
    }
    if (failureCause) {
        const presentation = presentActionExecutionFailure({ ok: false, errorCode: code, failureCause });
        diagnostic = [diagnostic, ...presentation.technicalDetails.filter(detail => detail.key !== 'code').map(detail => detail.value)].join(' · ');
    }
    return requestId ? `${diagnostic} · ${t('session.startFailure.requestId', { id: requestId })}` : diagnostic;
}

/** Technical facts and privacy-projected command stderr for the existing Details disclosure. */
export function describeManagedNativeCause(cause: MachineProvisionerNativeCauseV1): string {
    if ('localCause' in cause && cause.localCause === 'native_command_failed') {
        const failure = cause.failureCause ? presentActionExecutionFailure({ ok: false,
            errorCode: 'action_failed', failureCause: cause.failureCause }) : undefined;
        return [cause.command, cause.exitCode === null ? 'interrupted' : `exit ${cause.exitCode}`, cause.stderr,
            ...(failure?.technicalDetails.filter(detail => detail.key !== 'code').map(detail => detail.value) ?? []),
            cause.stderrTruncated ? 'stderr truncated' : null].filter(Boolean).join(' · ');
    }
    if ('localCause' in cause && cause.localCause === 'plugin_action_input_schema_invalid') {
        return [cause.localCause, `${cause.action.pluginId}/${cause.action.localId}`,
            ...cause.issues.map(issue => `${issue.path.join('.') || '<root>'}: ${issue.code}`)].join(' · ');
    }
    if ('localCause' in cause) return ['httpStatus' in cause ? `HTTP ${cause.httpStatus}` : null, cause.localCause].filter(Boolean).join(' · ');
    if ('httpStatusClass' in cause) return [`HTTP ${cause.httpStatusClass}`, cause.code, cause.fields?.join(', ')].filter(Boolean).join(' · ');
    if ('grpcStatusCode' in cause) return `gRPC ${cause.grpcStatusCode}`;
    return cause.sdkError;
}

export function describeManagedNativeFailureDiagnostic(code: string, cause?: MachineProvisionerNativeCauseV1): string {
    return cause ? `${code} · ${describeManagedNativeCause(cause)}` : code;
}

function describeManagedHomeCarrierFailureDiagnostic(code: string, cause?: HomeEnrollmentCarrierFailure): string {
    return cause ? [code, cause.attemptedCarrier, cause.reason,
        ...(cause.irohAttempt ? ['iroh', cause.irohAttempt.reason] : [])].join(' · ') : code;
}

export function describeManagedObservationDiagnostic(observation: Pick<ProviderObservationV1, 'reason' | 'nativeCause' | 'carrierFailure'>): string {
    return describeManagedHomeCarrierFailureDiagnostic(
        describeManagedNativeFailureDiagnostic(observation.reason ?? 'provider_unavailable', observation.nativeCause), observation.carrierFailure);
}

/** A preset's availability card presents the typed use-time refusal, never the controller label or inventory read. */
export function describeManagedPresetAvailabilityFailure(code: string): string {
    if (code === 'team_seat_required') return t('session.startFailure.teamCredentialBinding.presetSeatRequired');
    return describeManagedAcquisitionRefusal(code) ?? t('managedMachines.options.unavailable');
}

/**
 * The Home admitted the read, but this Account cannot open the Team preset yet: its key is still to be delivered, or
 * the Account does not use encryption. Neither is a failure, so its surfaces show the title and reason only: no code
 * behind Details and no Retry. `settings` is the page where the person can change it.
 */
export function describeManagedPresetUnopened(code: string | null | undefined): Readonly<{
    title: string;
    reason: string;
    settings?: Readonly<{ label: string; route: string }>;
}> | null {
    if (code === MACHINE_PRESET_TEAM_KEY_PENDING) return {
        title: t('machinePresets.keyPendingTitle'),
        reason: t('machinePresets.keyPendingReason'),
    };
    if (code === MACHINE_PRESET_ACCOUNT_ENCRYPTION_OFF) return {
        title: t('machinePresets.encryptionOffTitle'),
        reason: t('machinePresets.encryptionOffReason'),
        settings: { label: t('teams.credentials.share.keyAction'), route: SETTINGS_ROUTES.accountSecurity },
    };
    return null;
}

export function describeManagedPresetReadFailure(code: string | null, denied = false): Readonly<{
    title: string;
    retryable: boolean;
}> {
    if (denied || code === 'permission_denied' || code === 'preset_not_found' || code === 'signed_out'
        || code === 'action_account_scope_changed') return { title: t('machinePresets.accessLost'), retryable: false };
    if (code === 'invalid_request') return { title: t('homeGovernance.invalidRead'), retryable: false };
    return { title: t('machinePresets.loadFailed'), retryable: true };
}

export function describeManagedOperationDiagnostic(error: NonNullable<ActionOperationSnapshotV1['error']>): string {
    const details = error.details;
    if (details && 'kind' in details && (details.kind === 'managedNative' || details.kind === 'managedGuestHome')) {
        return describeManagedActionFailureDiagnostic(error.errorCode, details, undefined, error.failureCause);
    }
    return [describeManagedActionFailureDiagnostic(error.errorCode, details, undefined, error.failureCause), error.error]
        .filter((part, index, parts) => part && parts.indexOf(part) === index).join(' · ');
}
