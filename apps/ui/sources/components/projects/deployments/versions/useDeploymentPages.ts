import * as React from 'react';
import { resolveDeploymentTelemetryCapabilitiesV1 } from '@happier-dev/protocol/deployments/deploymentTelemetryV1';

import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { createFrontDoorUiActionExecutor } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { throwIfAborted } from '@/utils/runtime/abortSignals';

import { readProductBreakdown } from '../productAnalytics/productAnalyticsReads';
import { createHostedAnalyticsReads, createTelemetryCaptureReads, createTelemetryCaptureTransport,
    TelemetryCaptureTransportContext, type TelemetryCaptureReads } from '../telemetryCaptureReads';
import { useDeploymentLiveAddress } from '../useDeploymentLiveAddress';
import { useDeploymentProject } from '../useDeploymentProject';
import { useDeploymentEnvironmentRecord } from '../useDeploymentReads';

export type DeploymentPage = Readonly<{ path: string; title: string | null; visitorsPerWeek: number }>;
export type DeploymentPages = Readonly<{
    /** `loading` also while the address is still being read. */
    status: 'loading' | 'ready' | 'notCounted' | 'failed';
    address: string | null;
    pages: readonly DeploymentPage[];
}>;

const EMPTY_PAGES: readonly DeploymentPage[] = [];
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

async function readWeeklyPages(reads: TelemetryCaptureReads, signal: AbortSignal): Promise<readonly DeploymentPage[]> {
    const selection = { now: Date.now(), windowMs: WEEK_MS, filters: [] };
    const pages: DeploymentPage[] = [];
    let offset: number | undefined = 0;
    while (offset !== undefined) {
        const breakdown = await readProductBreakdown(reads, selection, 'top', null, signal, undefined, offset);
        throwIfAborted(signal);
        for (const row of breakdown.rows) {
            if (row.value !== null) pages.push({ path: row.key, title: null, visitorsPerWeek: row.value });
        }
        offset = breakdown.nextOffset;
    }
    return pages;
}

export function useDeploymentPages(lifetime: ServerAccountScopeLifetime | null, { projectSourceId, environmentId }: Readonly<{
    projectSourceId: string | null;
    environmentId: string | null;
}>): DeploymentPages {
    const presented = useLayoutPresentationActive();
    const demand = React.useMemo(() => ({ mounted: true, visible: presented, focused: presented }), [presented]);
    const { controller } = useDeploymentProject(lifetime, environmentId ? projectSourceId : null, demand);
    const { snapshot } = useDeploymentEnvironmentRecord(controller, environmentId, demand);
    const detail = snapshot.value;
    const { address: liveAddress, reading } = useDeploymentLiveAddress(controller, environmentId,
        detail?.runtimeTargetLink?.activeDeploymentId ?? null, demand);
    const address = liveAddress?.url ?? null;

    const { invoke, queryHostedAnalytics } = React.useContext(TelemetryCaptureTransportContext);
    const serverIdentityId = detail?.environment.serverId;
    const collectorMachineId = detail?.environment.telemetryMachineId;
    const hosted = detail?.environment.telemetryPlacement === 'hosted' && !collectorMachineId;
    const countsEvents = resolveDeploymentTelemetryCapabilitiesV1(detail?.content?.telemetry).events;
    const reads = React.useMemo(() => {
        if (!lifetime || !environmentId || !serverIdentityId || !countsEvents) return null;
        const environment = { scope: lifetime.scope, environmentId, serverIdentityId };
        if (hosted) return createHostedAnalyticsReads(environment, { queryHostedAnalytics });
        if (!collectorMachineId) return null;
        const invokeCollector = invoke ?? createTelemetryCaptureTransport(
            createFrontDoorUiActionExecutor(undefined, { serverId: lifetime.scope.serverId, expectedAccountId: lifetime.scope.accountId }),
        ).invoke;
        return createTelemetryCaptureReads(invokeCollector, { ...environment, collectorMachineId });
    }, [lifetime, environmentId, serverIdentityId, countsEvents, hosted, collectorMachineId, invoke, queryHostedAnalytics]);

    const [result, setResult] = React.useState<Readonly<{
        reads: TelemetryCaptureReads;
        status: 'ready' | 'failed';
        pages: readonly DeploymentPage[];
    }> | null>(null);
    React.useEffect(() => {
        if (!presented || !lifetime || !reads) return;
        const request = new AbortController();
        const retirement = lifetime.onRetire(() => request.abort());
        if (!request.signal.aborted) {
            void readWeeklyPages(reads, request.signal).then(pages => {
                if (!request.signal.aborted) setResult({ reads, status: 'ready', pages });
            }, () => {
                if (!request.signal.aborted) setResult({ reads, status: 'failed', pages: EMPTY_PAGES });
            });
        }
        return () => { request.abort(); retirement.dispose(); };
    }, [presented, lifetime, reads]);

    if (snapshot.status === 'unavailable' || (detail && !detail.content)) return { address, status: 'failed', pages: EMPTY_PAGES };
    if (!detail || reading) return { address, status: 'loading', pages: EMPTY_PAGES };
    if (!reads) return { address, status: 'notCounted', pages: EMPTY_PAGES };
    if (result?.reads !== reads) return { address, status: 'loading', pages: EMPTY_PAGES };
    return { address, status: result.status, pages: result.pages };
}
