import { projectNativeJsonValueForTransport } from '@happier-dev/protocol/json/strictJsonValue';
import { ManagedMachineFailureDetailsV1Schema, type ManagedMachineFailureDetailsV1, type ManagedNativeFailureDetailsV1 } from '@happier-dev/protocol/actions/operations/v1';
import { MachineProvisionerNativeCauseV1Schema, type MachineProvisionerNativeCauseV1 } from '@happier-dev/protocol/machines/managed/providerFactsV1';
import { parseActionExecuteFailure, projectActionFailureCauseV1, readActionFailureCauseV1,
    type ActionExecuteFailure, type ActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { PluginContributionIdentityV1 } from '@happier-dev/protocol/plugins/contributionIdentity';
import { isSessionSpawnNewActionIdV1, type ActionId } from '@happier-dev/protocol/actions/actionIds';
import { normalizeActionExecutorThrownError } from '@happier-dev/protocol/actions/executor/resultProjection';
import { SessionSpawnNewResultV1AnswerSchema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { isPluginErrorData } from '@happier-dev/protocol/plugins/errors';
import { PluginDiagnosticRemediationV1Schema } from '@happier-dev/protocol/daemon/pluginContributionIntrospection';
import { readMachineProvisionerOptionsRefusalV1 } from '@happier-dev/protocol/plugins/contributions/machineProvisioners';
import { MANAGED_INSPECT_ACTION_ID_V1, MANAGED_POWER_SET_ACTION_ID_V1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';
import { CLOUD_ACCOUNT_NOT_CONNECTED } from '@happier-dev/protocol/machines/managed/managedRefusalCodeV1';
import { HAPPIER_CLOUD_TERMS_REQUIRED_MESSAGE } from '@happier-dev/protocol/auth/hostedTermsAcceptance';
import { PluginError } from '../../plugins/errors.js';

export class ManagedMachineControllerError extends Error {
    constructor(readonly code: string, readonly status?: number,
        readonly details?: ManagedMachineFailureDetailsV1,
        readonly failureCause?: ActionFailureCauseV1, cause?: unknown) {
        // Confirmed cancellation is an Action outcome even without a child result.
        const retainedCause = cause ?? (code === 'cancelled'
            ? { ok: false, errorCode: code, error: code } satisfies ActionExecuteFailure
            : undefined);
        // A setup refusal that names its remedy says it wherever only the message travels: SSH tasks and the terminal.
        super((details?.kind === 'managedBootstrap' ? details.failure?.remedy : undefined) ?? code, retainedCause ? { cause: retainedCause } : undefined);
        this.name = 'ManagedMachineControllerError';
    }

    /** This owner authors its public code; the shared adapter still filters native details. */
    toActionFailure(phase: string): ActionExecuteFailure {
        let publicChild: ActionExecuteFailure | null = null;
        try { publicChild = parseActionExecuteFailure(this.cause); }
        catch { /* A private cause accessor must not replace the original failure. */ }
        if (publicChild) return { ok: false, ...normalizeActionExecutorThrownError(this, phase) };
        // Carry the authored code as the cause, so the private log diagnostic names it as the public failure does.
        const failureCause = this.failureCause
            ?? readActionFailureCauseV1({ ...projectActionFailureCauseV1(this, phase), errorCode: this.code });
        const normalized = normalizeActionExecutorThrownError(
            new ManagedMachineControllerError(this.code, this.status, this.details, failureCause, this.cause), phase);
        return { ok: false, ...normalized, errorCode: this.code,
            ...(this.code === 'terms_acceptance_required' ? { error: HAPPIER_CLOUD_TERMS_REQUIRED_MESSAGE } : {}),
            ...(this.code === 'provider_unavailable' ? { error: 'The provider is unavailable. Try again shortly.' } : {}),
            ...(phase === MANAGED_POWER_SET_ACTION_ID_V1 && this.code === 'controller_unavailable' && this.status === 409
                ? { error: 'Power control needs an available controller. Re-attach a controller to this managed Machine and retry.' } : {}),
            ...(phase === MANAGED_INSPECT_ACTION_ID_V1 && this.code === 'controller_unavailable' && this.status === 409
                ? { error: 'Run this check from an unshared Happier Machine on this Account, or re-attach a controller and retry.' } : {}),
            ...(failureCause && 'nativeErrorReason' in failureCause && failureCause.nativeErrorReason === CLOUD_ACCOUNT_NOT_CONNECTED
                ? { error: "This Preset has no cloud account connected, so it can't create a computer. Connect one in the Preset, or ask whoever manages it." } : {}),
        };
    }

    /** Reporting failure must not erase a native cause or turn uncertainty into refusal. */
    static fromUnknownNativeResult(result: Readonly<{
        kind: string; code?: string; nativeCause?: MachineProvisionerNativeCauseV1;
    }>): ManagedMachineControllerError | undefined {
        if (result.kind !== 'unknown' || !result.nativeCause) return undefined;
        return new ManagedMachineControllerError(result.code ?? 'native_intent_unconfirmed', undefined,
            { kind: 'managedNative', nativeCause: result.nativeCause });
    }

    /** Child Actions return public failures, never raw exceptions or message text. */
    static fromActionFailure(failure: ActionExecuteFailure, phase: ActionId,
        action?: PluginContributionIdentityV1): ManagedMachineControllerError {
        const error = new ManagedMachineControllerError(failure.errorCode);
        const parsedDetails = ManagedMachineFailureDetailsV1Schema.safeParse(failure.details);
        const details = parsedDetails.success ? parsedDetails.data : readManagedNativeFailureDetails(failure, action);
        const spawn = isSessionSpawnNewActionIdV1(phase) ? SessionSpawnNewResultV1AnswerSchema.safeParse(failure.details) : undefined;
        const publicDetails = spawn?.success && spawn.data.type === 'error' && spawn.data.code === failure.errorCode
            ? spawn.data : details;
        const failureCause = failure.failureCause ?? projectActionFailureCauseV1(error, phase);
        const authored = isPluginErrorData(failure.details) && failure.details.code === failure.errorCode ? failure.details : undefined;
        const message = authored?.message?.trim();
        const remediation = PluginDiagnosticRemediationV1Schema.safeParse(authored && 'remediation' in authored ? authored.remediation : undefined);
        const optionsRefusal = (phase === 'machines.provisioners.options' || phase === 'machines.managed.acquire')
            && authored && 'details' in authored
            ? readMachineProvisionerOptionsRefusalV1(failure.errorCode, authored.details) : undefined;
        // Keep native-only diagnostics in their existing closed shape. Authored
        // repairs travel as the existing public Action failure in Error.cause.
        const presentation = authored && (message && message !== authored.code || remediation.success || optionsRefusal)
            ? { error: message || failure.errorCode,
                details: new PluginError({ code: authored.code, message, retryable: authored.retryable,
                    ...(remediation.success ? { remediation: remediation.data } : {}),
                    ...(optionsRefusal || details ? { details: projectNativeJsonValueForTransport(optionsRefusal ?? details) } : {}) }).data }
            : failure.error.trim() && failure.error !== failure.errorCode || publicDetails !== details
                ? { error: failure.error.trim() || failure.errorCode, ...(publicDetails ? { details: publicDetails } : {}) }
                : undefined;
        // A code-only child failure still carries an authored result through the controller boundary.
        const retained = presentation ?? normalizeActionExecutorThrownError(new this(failure.errorCode, undefined, details, failureCause), phase);
        const cause: ActionExecuteFailure = { ...retained, ok: false, errorCode: failure.errorCode, failureCause,
            ...(failure.requestId === undefined ? {} : { requestId: failure.requestId }),
            ...(failure.effectAttempted === undefined ? {} : { effectAttempted: failure.effectAttempted }) };
        return new this(failure.errorCode, undefined, details, failureCause, cause);
    }

    /** A settled child response can identify why its effect remains unconfirmed. */
    static fromChildResultFailure(phase: ActionId, errorCode: string, causeCode = errorCode): ManagedMachineControllerError {
        return this.fromActionFailure({ ok: false, errorCode, error: errorCode,
            failureCause: { phase, errorClass: 'ManagedMachineControllerError', errorCode: causeCode, httpStatus: null } }, phase);
    }
}

/** Preserve only canonical schema paths/codes or the closed native PluginError diagnostic. */
export function readManagedNativeFailureDetails(failure: ActionExecuteFailure, action?: PluginContributionIdentityV1): ManagedNativeFailureDetailsV1 | undefined {
    if (failure.errorCode === 'plugin_action_input_schema_invalid' && action && failure.details
        && typeof failure.details === 'object' && !Array.isArray(failure.details) && 'issues' in failure.details) {
        const cause = MachineProvisionerNativeCauseV1Schema.safeParse({ localCause: failure.errorCode, action, issues: failure.details.issues });
        if (cause.success) return { kind: 'managedNative', nativeCause: cause.data };
    }
    const { details: data, errorCode: code } = failure;
    if (!isPluginErrorData(data) || data.code !== code || !('details' in data)) return undefined;
    const details = data.details;
    if (!details || typeof details !== 'object' || Array.isArray(details) || !('nativeCause' in details)) return undefined;
    const cause = MachineProvisionerNativeCauseV1Schema.safeParse(details.nativeCause);
    return cause.success ? { kind: 'managedNative', nativeCause: cause.data } : undefined;
}

export class ManagedMachineNativeRefusal extends ManagedMachineControllerError {}
export class ManagedMachineNativeEffectGuardRefusal extends ManagedMachineNativeRefusal {}
export class ManagedMachineNativeObservationFailure extends ManagedMachineControllerError {}
export class ManagedRetentionWaitSuperseded extends ManagedMachineControllerError {
    constructor() { super('intent_changed'); }
}
