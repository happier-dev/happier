import type { AgentSessionProviderBinding, AgentSessionRuntimeEvent } from '@happier-dev/plugin-sdk/agents/runtime';
import type { JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import {
    readSessionRuntimeFailureCause,
    SessionRuntimeFailureCauseV1Schema,
    SessionRuntimeIssueSourceV1Schema,
    SessionRuntimeUsageLimitDetailsV1Schema,
    type SessionRuntimeIssueV1,
} from '@happier-dev/protocol/sessions/control/runtimeIssueV1';

// Native issue actions are published to Session viewers. Carry an explicit HTTPS
// destination, without URL credentials, and keep recovery authority separate.
function readPublicIssueLink(action: NonNullable<SessionRuntimeIssueV1['usageLimit']>['action']) {
    if (action?.kind !== 'open_url' || !URL.canParse(action.url)) return undefined;
    const url = new URL(action.url);
    return url.protocol === 'https:' && !url.username && !url.password ? action : undefined;
}

type PublicAuthClassificationProjector = (value: unknown) => JsonValue | null;

type NativeAgentRuntimeDiagnostic = Extract<
    AgentSessionRuntimeEvent,
    { kind: 'turn-failed' }
>['diagnostic'];

/** The admitted binding identifies which credential the upstream refused. */
export function projectBoundProviderKeyRefusal<T extends Readonly<{ code: string }>>(
    diagnostic: T,
    binding: AgentSessionProviderBinding | undefined,
): T {
    if (!binding?.connectionId || binding.upstream.credential !== 'apiKey'
        || binding.upstream.normalizedUrl === null || diagnostic.code === 'provider_endpoint_unauthorized') return diagnostic;
    const cause = readSessionRuntimeFailureCause(diagnostic);
    return cause?.httpStatus === 401 && cause.failureReason === 'authentication_required'
        ? { ...diagnostic, code: 'provider_endpoint_unauthorized' }
        : diagnostic;
}

function projectPublicNativeAgentRuntimeDiagnostic(
    diagnostic: NativeAgentRuntimeDiagnostic,
    projectPublicAuthClassification: PublicAuthClassificationProjector | undefined,
): NativeAgentRuntimeDiagnostic {
    const source = readDeclaredNativeRuntimeIssueSource(diagnostic.details);
    const details = diagnostic.details && typeof diagnostic.details === 'object' && !Array.isArray(diagnostic.details)
        ? diagnostic.details as Readonly<Record<string, unknown>> : null;
    const occurredAt = readDeclaredNativeRuntimeIssueOccurredAt(details);
    const failureCause = SessionRuntimeFailureCauseV1Schema.safeParse(details?.failureCause);
    const publicClassification = source ? projectPublicAuthClassification?.(details?.runtimeAuthClassification) : undefined;
    const measuredQuota = SessionRuntimeUsageLimitDetailsV1Schema.safeParse(details?.usageLimit).data;
    const action = readPublicIssueLink(measuredQuota?.action);
    return {
        code: diagnostic.code,
        severity: diagnostic.severity,
        ...(diagnostic.message !== undefined ? { message: diagnostic.message } : {}),
        ...(diagnostic.remediation !== undefined ? { remediation: diagnostic.remediation } : {}),
        ...(source || failureCause.success ? { details: {
            v: 1,
            ...(source ? { source } : {}),
            ...(occurredAt !== undefined ? { occurredAt } : {}),
            ...(failureCause.success ? { failureCause: failureCause.data } : {}),
            ...(publicClassification ? { runtimeAuthClassification: publicClassification } : {}),
            // The Agent supplies measurements and the public issue link. Account
            // identity and recovery decisions come from the auth classification.
            ...(measuredQuota ? { usageLimit: {
                v: measuredQuota.v,
                resetAtMs: measuredQuota.resetAtMs,
                retryAfterMs: measuredQuota.retryAfterMs,
                quotaScope: measuredQuota.quotaScope,
                recoverability: 'wait',
                ...(action ? { action } : {}),
                ...(measuredQuota.providerLimitId === undefined ? {} : { providerLimitId: measuredQuota.providerLimitId }),
                ...(measuredQuota.limitCategory === undefined ? {} : { limitCategory: measuredQuota.limitCategory }),
                ...(measuredQuota.connectedService ? { connectedService: {
                    serviceId: measuredQuota.connectedService.serviceId, profileId: null, groupId: null,
                } } : {}),
                ...(measuredQuota.utilization === undefined ? {} : { utilization: measuredQuota.utilization }),
                ...(measuredQuota.effectiveMeterId === undefined ? {} : { effectiveMeterId: measuredQuota.effectiveMeterId }),
                ...(measuredQuota.effectiveRemainingPct === undefined ? {} : { effectiveRemainingPct: measuredQuota.effectiveRemainingPct }),
                ...(measuredQuota.allWindows === undefined ? {} : { allWindows: measuredQuota.allWindows }),
            } } : {}),
            ...(measuredQuota && details?.usageLimitEvidence === 'terminal_text' ? { usageLimitEvidence: 'terminal_text' } : {}),
        } } : {}),
    };
}

export function readDeclaredNativeRuntimeIssueSource(details: unknown) {
    if (!details || typeof details !== 'object' || Array.isArray(details)) return null;
    const candidate = details as Readonly<Record<string, unknown>>;
    if (candidate.v !== 1) return null;
    const source = SessionRuntimeIssueSourceV1Schema.safeParse(candidate.source);
    return source.success ? source.data : null;
}

/** An explicit null records that the provider refusal had no source clock. */
export function readDeclaredNativeRuntimeIssueOccurredAt(details: unknown): number | null | undefined {
    if (!details || typeof details !== 'object' || Array.isArray(details)) return undefined;
    const candidate = details as Readonly<Record<string, unknown>>;
    if (candidate.v !== 1) return undefined;
    const occurredAt = candidate.occurredAt;
    return occurredAt === null || (typeof occurredAt === 'number' && Number.isSafeInteger(occurredAt) && occurredAt >= 0)
        ? occurredAt : undefined;
}

export function projectPublicNativeAgentRuntimeEvent(
    event: AgentSessionRuntimeEvent,
    projectPublicAuthClassification?: PublicAuthClassificationProjector,
): AgentSessionRuntimeEvent {
    const projectDiagnostic = (diagnostic: NativeAgentRuntimeDiagnostic) =>
        projectPublicNativeAgentRuntimeDiagnostic(diagnostic, projectPublicAuthClassification);
    switch (event.kind) {
        case 'turn-complete':
            return event.lengthStop ? { ...event, lengthStop: projectDiagnostic(event.lengthStop) } : event;
        case 'input-rejected':
            return {
                ...event,
                diagnostic: projectDiagnostic(event.diagnostic),
            };
        case 'input-custody-unknown':
        case 'input-delivery-failed':
            return {
                ...event,
                issue: projectDiagnostic(event.issue),
            };
        case 'turn-failed':
            return {
                ...event,
                diagnostic: projectDiagnostic(event.diagnostic),
            };
        case 'turn-cancelled':
        case 'runtime-ended':
            return event.diagnostic
                ? {
                    ...event,
                    diagnostic: projectDiagnostic(event.diagnostic),
                }
                : event;
        case 'context-compaction':
            if (event.phase === 'failed' || event.phase === 'outcomeUnknown') {
                return {
                    ...event,
                    diagnostic: projectDiagnostic(event.diagnostic),
                };
            }
            if (event.phase === 'cancelled' && event.diagnostic) {
                return {
                    ...event,
                    diagnostic: projectDiagnostic(event.diagnostic),
                };
            }
            return event;
        default:
            return event;
    }
}

export const NATIVE_AGENT_RUNTIME_ENDED_CODE = 'native_agent_runtime_ended';

export function createNativeAgentRuntimeEndedError(issue: SessionRuntimeIssueV1 | null): Error {
    const preview = issue?.sanitizedPreview?.trim();
    return Object.assign(new Error(issue
        ? `Native Agent runtime ended (${issue.code})${preview ? `: ${preview}` : ''}`
        : 'Native Agent runtime is ended, disposing, or disposed'), {
        code: issue?.code ?? NATIVE_AGENT_RUNTIME_ENDED_CODE,
        ...(issue?.failureCause ? { failureCause: issue.failureCause } : {}),
    });
}
