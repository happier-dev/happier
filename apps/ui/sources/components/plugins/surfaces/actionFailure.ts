import { PERSONAL_ACCOUNT_SHARE_NOT_RETAINABLE } from '@happier-dev/protocol/plugins/actions/v2';
import { DEMO_UNAVAILABLE, isDemoUnavailable } from '@/sync/runtime/demoUnavailable';
import { isPluginError, PluginError, readPluginErrorRequestIdV1 } from '@happier-dev/plugin-sdk';
import { createPluginActionHandlerNotStartedError } from '@happier-dev/cli-common/plugins/registration/actionHandlerInvocation';
import { isActionOutcomeUnknownErrorCodeV1, parseActionExecuteFailure, projectActionFailureCauseV1, type ActionExecuteResult, type ActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import {
    PLUGIN_ACTION_CURRENT_INTENT_REJECTED_CODE,
    PLUGIN_ACTION_OUTCOME_UNKNOWN_CODE,
    readPluginActionFailureAuthorPayload,
    readPluginActionFailureHandlerInvocation,
    pluginActionDeclarationIsReadOnlyForInput,
    type PluginActionInvocationResult,
} from '@happier-dev/protocol/plugins/actions/invocation';
import type { PluginDiagnosticRemediationV1 } from '@happier-dev/protocol/daemon/pluginContributionIntrospection';
import type { PluginUiHostApiErrorPayloadV1, PluginUiJsonValueV1 } from '@happier-dev/protocol/plugins/ui';
import type { PluginUiActionFailureV1 } from '@happier-dev/protocol/plugins/ui/client';
import type { PluginUiActionProjection } from '@/sync/domains/plugins/ui/projection';
import { resolveReasonCopy } from '@/sync/domains/surfaces/copy';
import { isDesignRepositoryMachineAccessRefusal } from '@/sync/domains/machines/readContributedActionMachineAccess';
import { resolveRequesterAccountMaterialCauseCopy } from '@/sync/domains/surfaces/copy/resolveReasonCopy';
import { RESTRICTED_MACHINE_REASON } from '@happier-dev/protocol/sessions/creation/requesterCustodyAccessV1';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { getStorage } from '@/sync/domains/state/storageStore';
import { t } from '@/text';
import { getMachineDisplayName } from '@/utils/sessions/machineDisplayNames';

import {
    createPluginSurfaceHostApiError,
    createPluginSurfaceHostApiPluginErrorData,
    readPluginSurfaceHostApiErrorPayload,
    readPluginSurfaceHostApiFailureMetadata,
} from './createPluginSurfaceHostApi';
import { isJsonObject, projectNativeJsonValueForTransport, StrictJsonValueSchema, type JsonValue } from '@happier-dev/protocol/json/strictJsonValue';

export type PluginSurfaceActionDispatchOutcome = Pick<ActionExecuteResult, 'automationNotices'> & (
    | Readonly<{ ok: true; result: PluginUiJsonValueV1 }>
    | Readonly<{
        ok: false;
        code: string;
        reason: string;
        message?: string;
        retryable?: boolean;
        remediation?: PluginDiagnosticRemediationV1;
        diagnostics?: readonly string[];
        layer?: PluginUiHostApiErrorPayloadV1['layer'];
        phase?: PluginUiHostApiErrorPayloadV1['phase'];
        details?: PluginUiJsonValueV1;
        requestId?: string;
        effectAttempted?: boolean;
        failureCause?: ActionFailureCauseV1;
        actionHandlerInvocation?: 'notStarted';
    }>);

type Failure = Extract<PluginSurfaceActionDispatchOutcome, Readonly<{ ok: false }>>;
type FailureMetadata = Omit<Failure, 'ok' | 'code' | 'reason'>;
type ActionEffectDeclaration = Pick<PluginUiActionProjection, 'readOnly' | 'accountActionDeclaration'>;

export function createPluginSurfaceActionFailure(code: string, reason: string, author?: FailureMetadata): Failure {
    const cause = author?.failureCause;
    const restrictedMessage = cause && !isDesignRepositoryMachineAccessRefusal(cause) && 'nativeErrorReason' in cause && cause.nativeErrorReason === RESTRICTED_MACHINE_REASON
        ? resolveRequesterAccountMaterialCauseCopy(code, cause) : undefined;
    const message = restrictedMessage ?? author?.message ?? (reason === 'plugin_surface_client_action_unavailable'
        ? resolveReasonCopy({ kind: 'pluginRuntime', reasonCode: reason }).body
        : undefined);
    return {
        ok: false, code, reason,
        ...(author?.requestId === undefined ? {} : { requestId: author.requestId }),
        ...(author?.effectAttempted === undefined ? {} : { effectAttempted: author.effectAttempted }),
        ...(message === undefined ? {} : { message }),
        ...(author?.retryable === undefined ? {} : { retryable: author.retryable }),
        ...(author?.remediation === undefined ? {} : { remediation: author.remediation }),
        ...(author?.diagnostics === undefined ? {} : { diagnostics: author.diagnostics }),
        ...(author?.layer === undefined ? {} : { layer: author.layer }),
        ...(author?.phase === undefined ? {} : { phase: author.phase }),
        ...(author?.details === undefined ? {} : { details: author.details }),
        ...(author?.failureCause === undefined ? {} : { failureCause: author.failureCause }),
        ...(author?.actionHandlerInvocation === undefined ? {} : { actionHandlerInvocation: author.actionHandlerInvocation }),
        ...(author?.automationNotices === undefined ? {} : { automationNotices: author.automationNotices }),
    };
}

/** A refusal settled before the Action hand-over can safely report that no handler started. */
export function createPluginSurfaceActionPreInvocationFailure(code: string, reason: string, author?: FailureMetadata): Failure {
    return createPluginSurfaceActionFailure(code, reason, { ...author, actionHandlerInvocation: 'notStarted' });
}

/** The host's response and a nested author call retain the same producer diagnostics. */
export function createPluginSurfaceActionFailurePayload(outcome: Failure,
    options?: Readonly<{ connectionPendingEligible?: boolean }>): PluginUiJsonValueV1 {
    return createPluginSurfaceHostApiError(outcome.code, outcome.diagnostics ?? [outcome.reason], outcome.message,
        { ...options, ...outcome });
}

/** The failure a mounted Action settled with, as the Action's own envelope, or null when it did not fail. */
export function readPluginSurfaceActionFailure(result: unknown):
    (PluginUiActionFailureV1 & Pick<PluginUiHostApiErrorPayloadV1, 'diagnostics'>) | null {
    const failure = readPluginSurfaceHostApiErrorPayload(result);
    if (!failure) return null;
    // The host payload names a lost reply by diagnostic; the presenter knows it by the Action's own code.
    return { ...failure, ok: false, errorCode: failure.diagnostics?.includes('plugin_ui_action_outcome_unknown')
        ? PLUGIN_ACTION_OUTCOME_UNKNOWN_CODE : failure.code };
}

export function createPluginSurfaceActionFailureError(outcome: Failure, requestId?: string): PluginError {
    const data = {
        ...createPluginSurfaceHostApiPluginErrorData(outcome.reason === 'plugin_ui_action_outcome_unknown'
            ? PLUGIN_ACTION_OUTCOME_UNKNOWN_CODE : outcome.reason,
            outcome.diagnostics ?? [outcome.reason], outcome.message, { ...outcome, requestId: outcome.requestId ?? requestId }),
        ...(outcome.remediation === undefined ? {} : { remediation: outcome.remediation }),

        ...(outcome.failureCause === undefined ? {} : { failureCause: outcome.failureCause }),
    };
    return outcome.actionHandlerInvocation === 'notStarted'
        ? createPluginActionHandlerNotStartedError(data) : new PluginError(data);
}

/** An Action's details are opaque to its envelope; only what is plain data goes on to the person or the author. */
export function readActionFailureDetails(details: unknown): JsonValue | undefined {
    if (details === undefined) return undefined;
    try { return projectNativeJsonValueForTransport(details); } catch { return undefined; }
}

/** One projection for typed host, daemon and client Action refusals. */
export function projectPluginActionFailure(result: Readonly<{
    code: string; message?: string; retryable?: boolean; data?: PluginUiJsonValueV1;
    details?: unknown; failureCause?: ActionFailureCauseV1;
    remediation?: PluginDiagnosticRemediationV1; requestId?: string; effectAttempted?: boolean;
    actionHandlerInvocation?: 'notStarted';
}>): Failure {
    const details = readActionFailureDetails(result.details);
    const author = readPluginActionFailureAuthorPayload(result.data ?? {
        ...(isJsonObject(details) ? details : {}),
        ...(details === undefined ? {} : { details }),
        ...(result.failureCause === undefined ? {} : { failureCause: result.failureCause }),
        ...(result.remediation === undefined ? {} : { remediation: result.remediation }),
    });
    const correlation = isJsonObject(result.data) ? result.data : {};
    const requestId = result.requestId ?? readPluginErrorRequestIdV1({ details: author.details })
        ?? (typeof correlation.requestId === 'string' ? correlation.requestId : undefined);
    const { diagnostics, effectAttempted: authoredEffectAttempted, ...payload } = author;
    // Only the typed Action result or its author envelope can report an effect.
    const effectAttempted = result.effectAttempted ?? (result.data === undefined || result.data === null ? undefined : authoredEffectAttempted);
    const actionHandlerInvocation = result.actionHandlerInvocation ?? readPluginActionFailureHandlerInvocation({ ...result, message: result.message ?? result.code });
    return createPluginSurfaceActionFailure(result.code, result.code, {
        ...payload,
        ...readPluginSurfaceHostApiFailureMetadata(author.details),
        ...(diagnostics === undefined ? {} : { diagnostics: diagnostics.map(diagnostic => diagnostic.code) }),
        ...(result.message === undefined ? {} : { message: result.message }),
        ...(result.retryable === undefined ? {} : { retryable: result.retryable }),
        ...(requestId === undefined ? {} : { requestId }),
        ...(effectAttempted === undefined ? {} : { effectAttempted }),
        ...(actionHandlerInvocation === undefined ? {} : { actionHandlerInvocation }),
    });
}

/** A deliberate decline remains a decision, not an unavailable operation. */
export function actionDeclinedFailure(code: string, author?: FailureMetadata): Failure | null {
    return code === PLUGIN_ACTION_CURRENT_INTENT_REJECTED_CODE
        ? createPluginSurfaceActionFailure('denied', code, author) : null;
}

/** A lost reply leaves writes unsettled and a declared read safely retryable. */
export function actionOutcomeUnknownFailure(
    code: string,
    declaration: ActionEffectDeclaration | boolean,
    input: unknown,
    author?: FailureMetadata,
): Failure | null {
    if (!isActionOutcomeUnknownErrorCodeV1(code)) return null;
    const readOnly = typeof declaration === 'boolean' ? declaration
        : pluginActionDeclarationIsReadOnlyForInput(declaration.accountActionDeclaration ?? declaration, input);
    if (readOnly) {
        const failedRead = 'plugin_ui_action_read_failed';
        return createPluginSurfaceActionFailure(failedRead, failedRead, {
            message: t('ui.pluginUi.actionReadFailed'),
            retryable: true,
            requestId: author?.requestId,
            details: author?.details,
            failureCause: author?.failureCause,
            automationNotices: author?.automationNotices,
        });
    }
    if (author?.failureCause || code !== PLUGIN_ACTION_OUTCOME_UNKNOWN_CODE) return null;
    return createPluginSurfaceActionFailure('timeout', 'plugin_ui_action_outcome_unknown',
        { ...author, layer: 'transport', phase: 'settlement', retryable: false });
}

const PLUGIN_SURFACE_CONTRIBUTED_ACTION_UNAVAILABLE_CODE = 'plugin_surface_contributed_action_unavailable';

/**
 * Why a daemon-placed contributed Action has no usable Machine binding. The code stays the one
 * consumers already key on; the reason rides as a second diagnostic, which Action failure
 * projections (Session-handoff failure codes, host error payloads) already carry unchanged.
 */
export type ContributedActionUnavailableReason =
    | 'binding_missing' // the dispatch carries no Machine binding for the Action
    | 'interaction_disabled' // the mount holds a binding but its Machine interaction is not enabled
    | 'machine_unavailable'; // the selected Machine finished admission as unreachable

export function contributedActionUnavailableFailure(reason: ContributedActionUnavailableReason): Failure {
    const code = PLUGIN_SURFACE_CONTRIBUTED_ACTION_UNAVAILABLE_CODE;
    return createPluginSurfaceActionPreInvocationFailure('unavailable', code, { diagnostics: [code, `${code}:${reason}`] });
}

export function clientActionFailure(code: string, author?: FailureMetadata): Failure {
    return actionDeclinedFailure(code, author) ?? createPluginSurfaceActionFailure(
        isDemoUnavailable(code) || author?.layer || author?.failureCause ? code : code === 'plugin_action_generation_retired' ? 'stale_surface' : 'unavailable', code, author);
}

/** Lazy preparation can refuse before invocation; retain the same authored recovery. */
export function clientActionPreparationFailure(error: unknown): Failure {
    if (isDemoUnavailable(error)) {
        const failure = parseActionExecuteFailure(error);
        return projectPluginActionFailure({ ...failure, code: DEMO_UNAVAILABLE,
            details: StrictJsonValueSchema.safeParse(failure?.details).data });
    }
    const code = error && typeof error === 'object' && 'code' in error && typeof error.code === 'string'
        ? error.code : 'activation_failed';
    const metadata = readPluginSurfaceHostApiFailureMetadata(error);
    const authored = isPluginError(error) ? error : undefined;
    const author = readPluginActionFailureAuthorPayload(authored?.data);
    const actionHandlerInvocation = authored ? readPluginActionFailureHandlerInvocation({
        code: authored.code, message: authored.message, data: authored.data,
    }) : undefined;
    if (authored && (author.failureCause || (
        code !== PLUGIN_ACTION_CURRENT_INTENT_REJECTED_CODE && code !== 'plugin_action_generation_retired'
    ))) return projectPluginActionFailure({ code, data: authored.data,
        message: authored.data.message ?? (metadata.layer ? resolveReasonCopy({ kind: 'pluginRuntime', reasonCode: code }).body : undefined),
        retryable: authored.retryable, actionHandlerInvocation });
    return clientActionFailure(code, {
        ...(actionHandlerInvocation === undefined ? {} : { actionHandlerInvocation }),
        ...metadata,
        ...(authored?.data.message === undefined
            ? metadata.layer ? { message: resolveReasonCopy({ kind: 'pluginRuntime', reasonCode: code }).body } : {}
            : { message: authored.data.message }),
        ...(author.details === undefined ? {} : { details: author.details }),
        ...(author.failureCause === undefined ? {} : { failureCause: author.failureCause }),
        ...(author.remediation === undefined ? {} : { remediation: author.remediation }),
        ...(error && typeof error === 'object' && 'retryable' in error && typeof error.retryable === 'boolean'
            ? { retryable: error.retryable } : {}),
        ...(author.diagnostics?.length ? { diagnostics: author.diagnostics.map(diagnostic => diagnostic.code) }
            : error && typeof error === 'object' && 'diagnostics' in error && Array.isArray(error.diagnostics)
                ? { diagnostics: error.diagnostics.filter((value: unknown): value is string => typeof value === 'string') } : {}),
    });
}

/** The invocation owner has already admitted the author's structured failure. */
export function projectClientActionInvocationFailure(
    result: Exclude<PluginActionInvocationResult, Readonly<{ status: 'executed' }>>,
    declaration: ActionEffectDeclaration | boolean,
    input: unknown,
): Failure {
    if (result.status === 'invalid') {
        const issue = result.issues?.find(issue => issue.code === PERSONAL_ACCOUNT_SHARE_NOT_RETAINABLE);
        return projectPluginActionFailure({ code: result.code, ...(issue ? { message: issue.message } : {}) });
    }
    const metadata = projectPluginActionFailure(result.status === 'unavailable' && result.message === result.code
        ? { ...result, message: undefined }
        : result);
    return actionOutcomeUnknownFailure(result.code, declaration, input, metadata)
        ?? (result.status === 'unavailable' && !metadata.failureCause ? clientActionFailure(result.code, metadata) : metadata);
}

/** Retain the schema owner's public field paths and the Machine that supplied that schema. */
export function projectDaemonActionPreparationFailure(
    result: Exclude<PluginActionInvocationResult, Readonly<{ status: 'executed' }>>,
    declaration: ActionEffectDeclaration,
    input: unknown,
    binding: Readonly<{ machineId: string; serverId?: string | null }>,
): Failure {
    if (result.status !== 'invalid' || !result.issues?.length
        || result.issues.some(issue => issue.code === PERSONAL_ACCOUNT_SHARE_NOT_RETAINABLE)) {
        return projectClientActionInvocationFailure(result, declaration, input);
    }
    const { machineId, serverId } = binding;
    const state = getStorage().getState();
    const machine = serverId && state.profileScope && areServerProfileIdentifiersEquivalent(serverId, state.profileScope.serverId)
        ? state.machineDisplayById[machineId] : undefined;
    const path = result.issues[0]!.path.join('.');
    const reason = t('pluginRuntime.invalidParameters');
    return projectPluginActionFailure({
        code: result.code,
        message: t('errors.fieldError', { field: getMachineDisplayName(machine) ?? machineId,
            reason: path ? t('errors.fieldError', { field: path, reason }) : reason }),
        details: { machineId, issues: result.issues.map(({ code, path }) => ({ code, path: [...path] })) },
        failureCause: projectActionFailureCauseV1({ code: result.code, name: 'TypeError' },
            'action.input_validation', { allowUnknownErrorCode: true }),
        effectAttempted: false,
        actionHandlerInvocation: 'notStarted',
    });
}
