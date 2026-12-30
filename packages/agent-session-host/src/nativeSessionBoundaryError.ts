import { readActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import {
    readSessionRuntimeFailureCause,
    RunnerDaemonPluginServicesPreparationCauseV1Schema,
} from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { isPluginError, PluginError } from '@happier-dev/plugin-sdk/errors';

import { RuntimeTranscriptRequiredAdmissionError } from './runtimeTranscriptAdmissionError.js';

export const NATIVE_AGENT_SESSION_EFFECT_AUTHORITY_UNAVAILABLE_CODE =
    'native_agent_privileged_effect_authority_unavailable';
export const NATIVE_AGENT_SESSION_EFFECT_OUTCOME_UNKNOWN_CODE =
    'native_agent_privileged_effect_outcome_unknown';

export type NativeAgentSessionEffectBoundaryKind =
    | 'authority_unavailable_before_effect'
    | 'outcome_unknown_after_dispatch';

export class NativeAgentSessionEffectBoundaryError extends Error {
    readonly code:
        | typeof NATIVE_AGENT_SESSION_EFFECT_AUTHORITY_UNAVAILABLE_CODE
        | typeof NATIVE_AGENT_SESSION_EFFECT_OUTCOME_UNKNOWN_CODE;
    readonly kind: NativeAgentSessionEffectBoundaryKind;
    readonly retryable: boolean;

    constructor(kind: NativeAgentSessionEffectBoundaryKind) {
        const outcomeUnknown = kind === 'outcome_unknown_after_dispatch';
        super(
            outcomeUnknown
                ? 'The privileged Agent operation may have taken effect; its outcome is unknown'
                : 'Current daemon authority is unavailable before the privileged Agent operation',
        );
        this.name = 'NativeAgentSessionEffectBoundaryError';
        this.kind = kind;
        this.code = outcomeUnknown
            ? NATIVE_AGENT_SESSION_EFFECT_OUTCOME_UNKNOWN_CODE
            : NATIVE_AGENT_SESSION_EFFECT_AUTHORITY_UNAVAILABLE_CODE;
        this.retryable = !outcomeUnknown;
    }
}

export function createNativeAgentSessionEffectBoundaryError(
    kind: NativeAgentSessionEffectBoundaryKind,
): NativeAgentSessionEffectBoundaryError {
    return new NativeAgentSessionEffectBoundaryError(kind);
}

export function classifyNativeAgentSessionEffectBoundaryError(
    error: unknown,
): NativeAgentSessionEffectBoundaryKind | null {
    const code = inspectOwnErrorCodeDataProperty(error);
    if (code.kind !== 'string') return null;
    if (
        code.value
        === NATIVE_AGENT_SESSION_EFFECT_AUTHORITY_UNAVAILABLE_CODE
    ) return 'authority_unavailable_before_effect';
    if (
        code.value
        === NATIVE_AGENT_SESSION_EFFECT_OUTCOME_UNKNOWN_CODE
    ) return 'outcome_unknown_after_dispatch';
    return null;
}

/**
 * The exact-session host-services adapter is the public Plugin SDK boundary.
 * Keep only code-addressable expected failures in the PluginError ABI; ordinary
 * invariants remain ordinary errors for their owning caller to diagnose.
 */
export function projectNativeAgentSessionHostServiceError(error: unknown): unknown {
    // Plugin-corridor error owners (exec, sessionHooks, terminal host, context
    // services) construct canonical PluginErrors themselves, so only foreign host
    // domain errors are projected here.
    if (isPluginError(error)) return error;
    const nativeKind = classifyNativeAgentSessionEffectBoundaryError(error);
    if (nativeKind && error && typeof error === 'object') {
        const refusal = createNativeAgentSessionEffectBoundaryError(nativeKind);
        const retainedSessionCause = readSessionRuntimeFailureCause(error);
        // Vendor text and unbounded vendor codes stay at their native producer.
        const sessionCause = retainedSessionCause
            ? (({ providerErrorMessage: _message, providerErrorCode: _code, ...typed }) => typed)(retainedSessionCause)
            : undefined;
        const rawCause = readOwnDataProperty(error, 'failureCause');
        const actionCause = sessionCause?.actionCause
            ?? (!sessionCause && rawCause !== undefined ? readActionFailureCauseV1(rawCause) : undefined);
        const preparationCause = RunnerDaemonPluginServicesPreparationCauseV1Schema.safeParse(
            readOwnDataProperty(error, 'preparationCause'),
        );
        return new PluginError({
            code: refusal.code, message: refusal.message, retryable: refusal.retryable,
            ...(sessionCause || preparationCause.success ? { details: {
                ...(sessionCause ? { failureCause: sessionCause } : {}),
                ...(preparationCause.success ? { cause: preparationCause.data } : {}),
            } } : {}),
            ...(actionCause ? { failureCause: actionCause } : {}),
        });
    }
    if (error instanceof RuntimeTranscriptRequiredAdmissionError) {
        return new PluginError({
            code: error.code,
            message: error.message,
            retryable: false,
            details: {
                reason: error.reason,
                eventKind: error.eventKind,
            },
        });
    }
    return error;
}

export function readOwnDataProperty(value: object, property: string): unknown {
    try {
        const descriptor = Object.getOwnPropertyDescriptor(value, property);
        return descriptor && 'value' in descriptor ? descriptor.value : undefined;
    } catch {
        return undefined;
    }
}

export function inspectOwnErrorCodeDataProperty(
  error: unknown,
): Readonly<
  | { kind: 'absent' }
  | { kind: 'string'; value: string }
  | { kind: 'unsupported' }
> {
  if (
    (typeof error !== 'object' || error === null)
    && typeof error !== 'function'
  ) {
    return Object.freeze({ kind: 'absent' });
  }
  try {
    const descriptor = Object.getOwnPropertyDescriptor(error, 'code');
    if (!descriptor) return Object.freeze({ kind: 'absent' });
    if (!('value' in descriptor)) {
      return Object.freeze({ kind: 'unsupported' });
    }
    if (descriptor.value === undefined) {
      return Object.freeze({ kind: 'absent' });
    }
    return typeof descriptor.value === 'string'
      ? Object.freeze({ kind: 'string', value: descriptor.value })
      : Object.freeze({ kind: 'unsupported' });
  } catch {
    return Object.freeze({ kind: 'unsupported' });
  }
}
