import { resolveAgentRoutingId, resolveBundledAgentIdFromContributionIdentity } from '@happier-dev/agents/runtime/identity/routing';
import type { UsageEventIngestRequest, UsageNativeAccountingSubject, UsageNativeAccountingEvidence, UsageRequestAttribution } from '@happier-dev/protocol';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { readUsageAccountingMetadata, type UsageAccountRuntimeEventIngestRequest } from '@happier-dev/protocol/usage/usageAnalyticsContracts';

import {
    normalizeUsageObservation,
    type UsageObservation,
    type UsageObservationBoundaryInput,
    type UsageObservationScope,
} from './usageObservation';

function asNullableTrimmedString(value: unknown): string | null {
    return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

function clampNonNegative(value: unknown): number {
    return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0;
}

function inferIsCumulative(scope: UsageObservationScope): boolean {
    return scope !== 'turn_delta';
}

function resolveUsageTokens(observation: UsageObservation): UsageEventIngestRequest['tokens'] {
    return observation.tokens ?? {
        input: null,
        output: null,
        reasoning: null,
        cacheRead: null,
        cacheWrite: null,
        total: null,
    };
}

function resolveUsageCost(observation: UsageObservation): UsageEventIngestRequest['cost'] {
    return observation.cost
        ? {
              ...observation.cost,
              breakdown: observation.cost.breakdown ?? {},
          }
        : {
              reportedUsd: null,
              estimatedUsd: null,
              currency: 'USD',
              breakdown: {},
          };
}

function hasUsageData(request: Readonly<{
    tokens: UsageEventIngestRequest['tokens'];
    cost: UsageEventIngestRequest['cost'];
    context: UsageEventIngestRequest['context'];
}>): boolean {
    return (
        Object.values(request.tokens).some(value => value != null) ||
        request.cost.reportedUsd != null ||
        request.cost.estimatedUsd != null ||
        request.cost.invoiceUsd != null ||
        request.context?.usedTokens != null ||
        request.context?.windowTokens != null
    );
}

function buildMeasuredUsageEvent(params: Readonly<{
    observedAt: number;
    observation: UsageObservationBoundaryInput;
    backendMode?: string | null;
    externalKey?: string | null;
}>) {
    const observation = normalizeUsageObservation(params.observation);
    if (!observation) return null;

    const tokens = resolveUsageTokens(observation);
    const cost = resolveUsageCost(observation);
    const context =
        observation.contextUsedTokens != null || observation.contextWindowTokens != null
            ? {
                  usedTokens:
                      observation.contextUsedTokens != null
                          ? clampNonNegative(observation.contextUsedTokens)
                          : null,
                  windowTokens:
                      observation.contextWindowTokens != null
                          ? clampNonNegative(observation.contextWindowTokens)
                          : null,
              }
            : undefined;

    return { observation, event: {
        observedAt: Math.max(0, Math.trunc(params.observedAt)),
        agentId: observation.provider,
        backendMode: asNullableTrimmedString(params.backendMode),
        modelId: asNullableTrimmedString(observation.modelId),
        source: observation.source,
        scope: observation.scope,
        externalKey: asNullableTrimmedString(params.externalKey),
        isCumulative: inferIsCumulative(observation.scope),
        tokens,
        cost,
        context,
        ...(observation.promptCache ? { promptCache: observation.promptCache } : {}),
    } };
}

export function buildAccountRuntimeUsageEventIngestRequest(
    params: Parameters<typeof buildMeasuredUsageEvent>[0] & Pick<UsageAccountRuntimeEventIngestRequest, 'overlap'>,
): UsageAccountRuntimeEventIngestRequest | null {
    const measured = buildMeasuredUsageEvent(params);
    if (!measured) return null;
    const { event } = measured;
    // Without a Session or a native-history subject, cumulative counter snapshots cannot be reconciled.
    if (event.scope !== 'turn_delta' || !event.externalKey || !hasUsageData(event)) return null;
    return { ...event, subject: { kind: 'account_runtime', v: 1 }, scope: event.scope, isCumulative: false, externalKey: event.externalKey,
        ...(params.overlap ? { overlap: params.overlap } : {}),
    };
}

export function buildUsageEventIngestRequest(params: Readonly<{
    sessionId?: string;
    subject?: UsageNativeAccountingSubject;
    nativeSessionLink?: UsageEventIngestRequest['nativeSessionLink'];
    accounting?: UsageNativeAccountingEvidence;
    attribution?: UsageRequestAttribution;
    observedAt: number;
    observation: UsageObservationBoundaryInput;
    backendMode?: string | null;
    projectKey?: string | null;
    workspaceId?: string | null;
    machineId?: string | null;
    turnId?: string | null;
    externalKey?: string | null;
    metadata?: Record<string, unknown>;
}>): UsageEventIngestRequest | null {
    const sessionId = asNullableTrimmedString(params.sessionId);
    if ((!sessionId && !params.subject) || (sessionId && params.subject)) return null;
    if (params.subject && !asNullableTrimmedString(params.externalKey)) return null;

    const measured = buildMeasuredUsageEvent(params);
    if (!measured) return null;
    const { observation, event } = measured;

    if (!hasUsageData(event) && !params.subject) {
        const accounting = readUsageAccountingMetadata(params.metadata);
        if (!accounting?.nativeSessionId && !accounting?.nativeSessionKey) return null;
    }

    const metadata = params.subject ? {} : {
        ...(observation.key ? { observationKey: observation.key } : {}),
        ...(params.metadata ?? {}),
    };
    const nativeAgent = params.subject?.agent;
    // The SDK allows a local id inside this registered contribution. Home uses host routing ids.
    const agentId = nativeAgent && resolveAgentRoutingId(observation.provider, [{ id: nativeAgent.localId, identity: nativeAgent }])
        ? resolveBundledAgentIdFromContributionIdentity(nativeAgent) ?? buildQualifiedPluginContributionKey(nativeAgent)
        : observation.provider;

    return {
        ...event,
        ...(params.subject ? { subject: params.subject } : { sessionId: sessionId! }),
        ...(params.subject && params.nativeSessionLink ? { nativeSessionLink: params.nativeSessionLink } : {}),
        ...(params.subject && params.accounting ? { accounting: params.accounting } : {}),
        ...(!params.subject && params.attribution && observation.scope === 'turn_delta' && params.turnId === params.attribution.turnId ? { attribution: params.attribution } : {}),
        agentId,
        projectKey: asNullableTrimmedString(params.projectKey),
        workspaceId: asNullableTrimmedString(params.workspaceId),
        machineId: params.subject?.machineId ?? asNullableTrimmedString(params.machineId),
        turnId: asNullableTrimmedString(params.turnId),
        metadata: Object.keys(metadata).length > 0 ? metadata : undefined,
    };
}
