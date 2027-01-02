import * as React from 'react';

import type { SavedAnalyticsViewV1 } from '@happier-dev/database-protocol/v1';
import { isDeploymentReadDemandActiveV1, type DeploymentReadDemandV1, type DeploymentReadFailureV1 } from '@happier-dev/deployments';
import { isPluginError, readPluginErrorRequestIdV1 } from '@happier-dev/plugin-sdk';
import { createCoalescedScheduler, type CoalescedScheduler } from '@happier-dev/plugin-sdk/async';
import { resolveProductAnalyticsPlacement } from '@happier-dev/plugin-sdk/database';
import { PLUGIN_DAEMON_DATABASE_DEFAULT_LIMITS_V1 } from '@happier-dev/plugin-sdk/storage';
import { ANALYTICS_VIEW_ARTIFACT_KIND_V1, deriveArtifactStoredKindV1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import {
    resolveDeploymentTelemetryCapabilitiesV1,
    resolveDeploymentTelemetryFunnelsV1,
} from '@happier-dev/protocol/deployments/deploymentTelemetryV1';
import { PAGE_EVENT_MISSING_ANALYTICS_NAME_V1 } from '@happier-dev/protocol/deployments/telemetryAnalyticsV1';
import { findMonitoringMetricCheck, projectMonitoringMetricChecks } from '@/components/workflows/checks/monitoringMetricChecks';
import { buildNumberCheckHref } from '@/components/workflows/checks/numberCheckRoute';
import { resolveTriggerEditorHref, type TriggerEditorHref } from '@/components/workflows/triggers/triggerEditorDestination';
import { readViewChecks } from '@/components/workflows/checks/viewCheck';
import { useWorkflowTriggerSets } from '@/components/workflows/triggers/useWorkflowTriggerSets';
import { observeHostedAnalyticsChanges } from '@/sync/api/deployments/observeHostedAnalyticsChanges';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { WorkflowActionError } from '@/sync/domains/workflows/workflowActionError';
import { createFrontDoorUiActionExecutor } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { subscribeHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { HappyError } from '@/utils/errors/errors';

import {
    createHostedAnalyticsReads, createTelemetryCaptureReads, createTelemetryCaptureTransport,
    telemetryCaptureFailure, TelemetryCaptureTransportContext, type TelemetryCaptureReads,
} from '../telemetryCaptureReads';
import { useDeploymentProject } from '../useDeploymentProject';
import { useDeploymentChangesRead, useDeploymentEnvironmentRecord } from '../useDeploymentReads';
import { useTelemetryCaptureStatus } from '../useTelemetryCaptureStatus';
import {
    deploymentProductViewEventNames, deploymentVersionEvents, hasDeploymentEventArrival, projectDeploymentEvents,
    type DeploymentEventArrival, type DeploymentEventGaps, type DeploymentEventReference,
} from './projectDeploymentEvents';
import { readDeploymentEventProductViews } from './readDeploymentEventProductViews';

export type DeploymentEventView = {
    name: string;
    meaning: string | null;
    source: 'page' | 'code' | 'builtIn';
    days: readonly number[];
    total: number;
    lastArrivedAtMs: number | null;
    waitsForFirst: boolean;
    /** Where and when a visitor last didn't have the part. Once it arrived since, others still have it. */
    missing: { address: string; sinceMs: number; arrivedSince: boolean } | null;
    /** Where it is counted, and the saved change that counts it. */
    place: { address: string; key: string } | null;
    uses: readonly (
        | { kind: 'funnel' | 'test' | 'product'; id: string; title: string }
        | { kind: 'check'; id: string; title: string; href: ReturnType<typeof buildNumberCheckHref> | TriggerEditorHref }
    )[];
};

export type DeploymentEventsResult = Readonly<{
    status: 'loading' | 'ready' | 'off' | 'denied' | 'unavailable';
    items: DeploymentEventView[];
    code: string | null;
    failure: DeploymentReadFailureV1 | null;
    retry(): Promise<void>;
    refresh(): Promise<void>;
}>;

const EMPTY_EVENTS: DeploymentEventView[] = [];
const CATALOG_PAGE_SIZE = PLUGIN_DAEMON_DATABASE_DEFAULT_LIMITS_V1.maximumResultRows - 1;
const PRODUCT_VIEW_ARTIFACT_KINDS = [deriveArtifactStoredKindV1({ kind: ANALYTICS_VIEW_ARTIFACT_KIND_V1 })];
const ACCOUNT_INLINE = { scope: 'account_inline' } as const;

type EventCatalog = {
    arrivals: readonly DeploymentEventArrival[] | null;
    gaps?: DeploymentEventGaps;
    failure: DeploymentReadFailureV1 | null;
};

async function readArrivals(reads: TelemetryCaptureReads, signal: AbortSignal): Promise<EventCatalog> {
    const arrivals: DeploymentEventArrival[] = [];
    const readAtMs = Date.now();
    const window = { since: 0, until: readAtMs + 1, limit: CATALOG_PAGE_SIZE };
    let supportsObservations = false;
    let offset = 0;
    for (;;) {
        const page = await reads.analytics('names', { ...window, offset, arrivalHistory: true }, signal);
        const events: readonly Parameters<typeof hasDeploymentEventArrival>[0][] = page.events;
        if (!events.every(hasDeploymentEventArrival)) {
            throw new HappyError('telemetry_arrival_history_unavailable', true, { code: 'telemetry_arrival_history_unavailable' });
        }
        if (page.hasMore && events.length === 0) {
            throw new HappyError('telemetry_unavailable', true, { code: 'telemetry_unavailable' });
        }
        supportsObservations ||= page.pageEventObservations !== undefined;
        arrivals.push(...events);
        if (!page.hasMore) break;
        offset += events.length;
    }
    if (!arrivals.some(row => row.name === PAGE_EVENT_MISSING_ANALYTICS_NAME_V1)) return { arrivals, failure: null };

    try {
        if (!supportsObservations) throw new HappyError('telemetry_unavailable', true, { code: 'telemetry_unavailable' });
        const sinceByRule = new Map<string, number>();
        for (let offset = 0;;) {
            const page = await reads.analytics('names', { ...window, offset, pageEventObservations: true }, signal);
            const observations = page.pageEventObservations;
            if (!observations || (page.hasMore && observations.length === 0)) {
                throw new HappyError('telemetry_unavailable', true, { code: 'telemetry_unavailable' });
            }
            for (const { ruleId, sinceMs } of observations) sinceByRule.set(ruleId, sinceMs);
            if (!page.hasMore) return { arrivals, gaps: { sinceByRule, readAtMs }, failure: null };
            offset += observations.length;
        }
    } catch (error) {
        return { arrivals, failure: readFailure(error) };
    }
}

export function isDenied(code: string | undefined) {
    return code === 'deployment_access_denied' || code === 'source_access_denied' || code === 'forbidden';
}

function readFailure(error: unknown): DeploymentReadFailureV1 {
    if (error instanceof WorkflowActionError && error.code) return {
        code: error.code,
        retryable: !isDenied(error.code),
        failureCause: error.failureCause,
        requestId: error.requestId,
        effectAttempted: error.actionFailure?.effectAttempted,
    };
    if (isPluginError(error)) return {
        code: error.code,
        retryable: error.retryable,
        failureCause: error.data?.failureCause,
        requestId: readPluginErrorRequestIdV1(error),
        effectAttempted: error.data?.effectAttempted,
    };
    const { code, failureCause, context } = telemetryCaptureFailure(error);
    return {
        code, retryable: error instanceof HappyError ? error.canTryAgain : !isDenied(code),
        failureCause,
        requestId: typeof context.requestId === 'string' ? context.requestId : undefined,
        effectAttempted: typeof context.effectAttempted === 'boolean' ? context.effectAttempted : undefined,
    };
}

export function useDeploymentEvents(
    lifetime: ServerAccountScopeLifetime | null,
    { projectSourceId, environmentId }: Readonly<{ projectSourceId: string | null; environmentId: string | null }>,
    demand: DeploymentReadDemandV1,
): DeploymentEventsResult {
    const { controller } = useDeploymentProject(lifetime, projectSourceId, demand);
    const environmentRead = useDeploymentEnvironmentRecord(controller, environmentId, demand);
    const { snapshot, refresh: refreshEnvironment } = environmentRead;
    const detail = snapshot.value;
    const environment = detail?.environment;
    const serverId = environment?.serverId;
    const placement = resolveProductAnalyticsPlacement(environment ?? {});
    const collectorId = placement.kind === 'collector' ? placement.machineId : undefined;
    const hosted = placement.kind === 'hosted';
    const eventsEnabled = hosted || (Boolean(collectorId) && resolveDeploymentTelemetryCapabilitiesV1(detail?.content?.telemetry).events);
    const contentUnavailable = Boolean(collectorId && !detail?.content);
    const { invoke: invokeOverride, queryHostedAnalytics, observeHostedChanges = observeHostedAnalyticsChanges } =
        React.useContext(TelemetryCaptureTransportContext);
    const reads = React.useMemo(() => {
        if (!lifetime?.isCurrent() || !environmentId || !serverId || !eventsEnabled || snapshot.failure) return null;
        if (hosted) return createHostedAnalyticsReads(
            { scope: lifetime.scope, environmentId, serverIdentityId: serverId }, { queryHostedAnalytics },
        );
        if (!collectorId) return null;
        const invoke = invokeOverride ?? createTelemetryCaptureTransport(createFrontDoorUiActionExecutor(
            undefined, { serverId: lifetime.scope.serverId, expectedAccountId: lifetime.scope.accountId },
        )).invoke;
        return createTelemetryCaptureReads(invoke,
            { scope: lifetime.scope, environmentId, serverIdentityId: serverId, collectorMachineId: collectorId });
    }, [lifetime, environmentId, serverId, eventsEnabled, snapshot.failure, hosted, collectorId, queryHostedAnalytics, invokeOverride]);

    const { snapshot: versions, refresh: refreshVersions } = useDeploymentChangesRead(reads ? controller : null, demand);
    const versionEvents = React.useMemo(() => deploymentVersionEvents(versions.value?.items ?? [], environmentId),
        [versions.value?.items, environmentId]);
    const versionFailure = versions.failure
        ?? (versions.value?.coverage === 'partial' ? { code: 'deployment_content_unavailable', retryable: true } : null);

    const active = isDeploymentReadDemandActiveV1(demand);
    const collectorReads = hosted ? null : reads;
    const { resource } = useTelemetryCaptureStatus(lifetime, collectorReads, active && collectorReads !== null, { follow: true });
    const sampleAt = resource?.value?.capabilityLastSampleAt?.events;
    const analyticsRevision = resource?.value?.analyticsRevision;
    const collectorReady = collectorReads !== null && resource?.pending !== 'initial';
    const [settled, setSettled] = React.useState<EventCatalog & { reads: TelemetryCaptureReads }>();
    const [watchFailure, setWatchFailure] = React.useState<{
        reads: TelemetryCaptureReads;
        failure: DeploymentReadFailureV1;
        retry: () => void;
    }>();
    const [views, setViews] = React.useState<{
        reads: TelemetryCaptureReads;
        value: readonly SavedAnalyticsViewV1[] | null;
        failure: DeploymentReadFailureV1 | null;
    }>();
    const scheduled = React.useRef<{ reads: TelemetryCaptureReads; arrivals: CoalescedScheduler; views: CoalescedScheduler } | null>(null);

    React.useEffect(() => {
        if (!active || !reads || !lifetime || !serverId || !environmentId) return;
        const cancellation = new AbortController();
        const { signal } = cancellation;
        const retirement = lifetime.onRetire(() => cancellation.abort());
        const current = () => !signal.aborted && lifetime.isCurrent();
        const arrivals = createCoalescedScheduler({
            async drain() {
                if (!current()) return;
                const catalog = await readArrivals(reads, signal).catch((error): EventCatalog =>
                    ({ arrivals: null, failure: readFailure(error) }));
                if (current()) setSettled({ reads, ...catalog });
            },
        });
        const productViews = createCoalescedScheduler({
            async drain() {
                if (!current()) return;
                try {
                    const value = await readDeploymentEventProductViews(lifetime, signal);
                    if (current()) setViews({ reads, value, failure: null });
                } catch (error) {
                    if (current()) setViews(previous => ({
                        reads, value: previous?.reads === reads ? previous.value : null, failure: readFailure(error),
                    }));
                }
            },
        });
        scheduled.current = { reads, arrivals, views: productViews };
        const stopViews = subscribeHomeAccountChange(productViews.trigger, {
            serverIds: [lifetime.scope.serverId], artifactKinds: PRODUCT_VIEW_ARTIFACT_KINDS,
        });
        productViews.trigger();
        const stop = hosted ? observeHostedChanges({ lifetime, serverId, environmentId, signal }, arrivals.trigger,
            (code, retry) => {
                if (current()) setWatchFailure(code ? { reads, failure: { code, retryable: !isDenied(code) }, retry } : undefined);
            }) : undefined;
        return () => {
            scheduled.current = null;
            cancellation.abort();
            arrivals.dispose();
            productViews.dispose();
            stopViews();
            retirement.dispose();
            stop?.();
        };
    }, [active, reads, lifetime, serverId, environmentId, hosted, observeHostedChanges]);

    React.useEffect(() => {
        if (collectorReady && scheduled.current?.reads === reads) scheduled.current.arrivals.trigger();
    }, [reads, active, collectorReady, analyticsRevision, sampleAt]);

    const viewSnapshot = views?.reads === reads ? views : undefined;
    const funnel = detail?.content?.telemetryFunnel;
    const funnels = React.useMemo(() => resolveDeploymentTelemetryFunnelsV1(funnel), [funnel]);
    const productViews = React.useMemo(() => viewSnapshot?.value?.flatMap(view => {
        if (!serverId || !environmentId) return [];
        const names = deploymentProductViewEventNames(view.source, { serverId, environmentId }, funnels);
        return names.length ? [{ view, names }] : [];
    }), [viewSnapshot?.value, serverId, environmentId, funnels]);
    const checkDemand = Boolean(productViews?.length);
    const { sets, status: checkStatus, failure: checkError, retry: retryChecks } = useWorkflowTriggerSets(
        checkDemand ? ACCOUNT_INLINE : null, lifetime, { demanded: active && checkDemand },
    );
    const homeId = lifetime?.scope.serverId;
    const references = React.useMemo((): DeploymentEventReference[] => [
        ...versionEvents.references,
        ...(homeId ? productViews?.flatMap(({ view, names }) => {
            const checks = readViewChecks(sets, view.artifactId).map((check): DeploymentEventView['uses'][number] => {
                const { set, triggerId } = check;
                const identity = { automationId: set.automationId, triggerId: triggerId ?? undefined, serverId: homeId };
                const number = triggerId ? findMonitoringMetricCheck(projectMonitoringMetricChecks([set]), { automationId: set.automationId, triggerId }) : undefined;
                const href = number && number.sourceKind !== 'list' ? buildNumberCheckHref({ ...identity, triggerId: number.triggerId })
                    : resolveTriggerEditorHref({ ...identity, scopeSessionId: set.scopeSessionId, workflowDefinitionId: set.target?.kind === 'workflow' ? set.target.ref : undefined });
                return { kind: 'check', id: set.automationId, href,
                    title: set.name ?? (check.kind === 'window' && 'title' in check.value ? check.value.title : view.title) };
            });
            return names.flatMap(name => [
                { name, use: { kind: 'product' as const, id: view.artifactId, title: view.title } },
                ...checks.map(use => ({ name, use })),
            ]);
        }) ?? [] : []),
    ], [homeId, productViews, sets, versionEvents.references]);
    const refresh = React.useCallback(async () => {
        const reader = scheduled.current;
        if (!reader || reader.reads !== reads) return refreshEnvironment();
        if (checkDemand) retryChecks();
        await Promise.all([reader.arrivals.flush({ ifRunning: 'join' }), reader.views.flush({ ifRunning: 'join' }), refreshVersions()]);
    }, [reads, refreshEnvironment, refreshVersions, checkDemand, retryChecks]);
    const heldWatchFailure = watchFailure?.reads === reads ? watchFailure : undefined;
    const retry = React.useCallback(() => {
        heldWatchFailure?.retry();
        return refresh();
    }, [heldWatchFailure, refresh]);
    const held = settled?.reads === reads ? settled : undefined;
    const disabled = held?.failure?.code === 'events_disabled';
    const primaryFailure = snapshot.failure ?? (held?.arrivals ? null : held?.failure)
        ?? heldWatchFailure?.failure ?? viewSnapshot?.failure
        ?? (checkDemand && checkStatus === 'failed' ? readFailure(checkError) : null)
        ?? (snapshot.status === 'ready' && contentUnavailable ? { code: 'deployment_content_unavailable', retryable: true } : null);
    const failure = primaryFailure ?? held?.failure ?? versionFailure;
    const status = isDenied(primaryFailure?.code) ? 'denied'
        : disabled ? 'off'
        : failure || snapshot.status === 'unavailable' ? 'unavailable'
        : snapshot.status === 'ready' && !eventsEnabled ? 'off'
        : held?.arrivals && versions.status === 'ready' && viewSnapshot?.value && checkStatus === 'ready' ? 'ready' : 'loading';
    const items = React.useMemo(() => held?.arrivals
        ? projectDeploymentEvents(held.arrivals, funnels, references, versionEvents.declarations, held.gaps) : EMPTY_EVENTS,
    [held?.arrivals, held?.gaps, funnels, references, versionEvents.declarations]);
    return { status, items: status === 'denied' || status === 'off' ? EMPTY_EVENTS : items,
        code: failure?.code ?? null, failure, retry, refresh };
}
