import * as React from 'react';

import type { VersionComparisonInputV1 } from '@happier-dev/database-protocol';
import type { DeploymentReadControllerV1, DeploymentReadDemandV1, DeploymentVersionTestReadingV1 } from '@happier-dev/deployments';
import { resolveProductAnalyticsPlacement } from '@happier-dev/plugin-sdk/database';
import { resolveDeploymentTelemetryCapabilitiesV1 } from '@happier-dev/protocol/deployments/deploymentTelemetryV1';

import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { createFrontDoorUiActionExecutor } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';

import { createHostedAnalyticsReads, createTelemetryCaptureReads, createTelemetryCaptureTransport, telemetryCaptureFailure,
    TelemetryCaptureTransportContext } from '../telemetryCaptureReads';
import { useDeploymentProject } from '../useDeploymentProject';
import { useDeploymentEnvironmentRecord, useDeploymentVersionComparisonRead } from '../useDeploymentReads';
import type { DeploymentVersionView } from './deploymentVersionViews';
import type { DeploymentTestReading } from './testReading';

export type ComparisonRead = Parameters<DeploymentReadControllerV1['acquireVersionComparison']>[3];
export type DeploymentTestReadingPlacement = Readonly<{ status: 'loading' | 'off' | 'unavailable' }> | Readonly<{ status: 'ready'; key: string }>;
export type DeploymentTestReadingAddress = Readonly<{ projectSourceId: string | null; environmentId: string | null }>;

type DeploymentTestReadingResult = Readonly<{
    status: 'loading' | 'ready' | 'off' | 'unavailable';
    reading: DeploymentTestReading | null;
    retry(): Promise<void>;
}>;

export function useDeploymentTestReadingResource(controller: DeploymentReadControllerV1 | null, environmentId: string | null,
    saved: DeploymentVersionTestReadingV1 | undefined, placement: DeploymentTestReadingPlacement, read: ComparisonRead,
    demand: DeploymentReadDemandV1): DeploymentTestReadingResult {
    const live = saved?.state === 'live' ? saved.comparison : null;
    const { snapshot, refresh } = useDeploymentVersionComparisonRead(
        controller, environmentId, placement.status === 'ready' ? placement.key : null, live, read, demand,
    );
    return React.useMemo(() => {
        if (!saved) return { status: 'off', reading: null, retry: refresh };
        if (saved.state === 'settled') {
            return { status: 'ready', reading: { comparison: saved.comparison, measures: saved.measures }, retry: refresh };
        }
        if (placement.status !== 'ready') return { status: placement.status, reading: null, retry: refresh };
        return {
            status: snapshot.status === 'idle' ? 'loading' : snapshot.status,
            reading: snapshot.value ? { comparison: snapshot.value, measures: saved.measures } : null,
            retry: refresh,
        };
    }, [saved, placement.status, refresh, snapshot]);
}

export function useDeploymentTestComparisonSource(lifetime: ServerAccountScopeLifetime | null,
    { projectSourceId, environmentId }: DeploymentTestReadingAddress, live: boolean, demand: DeploymentReadDemandV1) {
    const { controller } = useDeploymentProject(live ? lifetime : null, projectSourceId, demand);
    const environmentRead = useDeploymentEnvironmentRecord(controller, live ? environmentId : null, demand);
    const { snapshot } = environmentRead;
    const detail = snapshot.value;
    const environment = detail?.environment;
    const serverId = environment?.serverId;
    const source = environment ? resolveProductAnalyticsPlacement(environment) : null;
    const collectorId = source?.kind === 'collector' ? source.machineId : null;
    const hosted = source?.kind === 'hosted';
    const eventsEnabled = hosted || (collectorId !== null && resolveDeploymentTelemetryCapabilitiesV1(detail?.content?.telemetry).events);
    const { invoke: invokeOverride, queryHostedAnalytics } = React.useContext(TelemetryCaptureTransportContext);
    const reads = React.useMemo(() => {
        if (!lifetime || !environmentId || !serverId || !eventsEnabled || snapshot.failure) return null;
        if (hosted) return createHostedAnalyticsReads({ scope: lifetime.scope, environmentId, serverIdentityId: serverId }, { queryHostedAnalytics });
        if (!collectorId) return null;
        const invoke = invokeOverride ?? createTelemetryCaptureTransport(createFrontDoorUiActionExecutor(
            undefined, { serverId: lifetime.scope.serverId, expectedAccountId: lifetime.scope.accountId },
        )).invoke;
        return createTelemetryCaptureReads(invoke,
            { scope: lifetime.scope, environmentId, serverIdentityId: serverId, collectorMachineId: collectorId });
    }, [lifetime, environmentId, serverId, eventsEnabled, snapshot.failure, hosted, collectorId, queryHostedAnalytics, invokeOverride]);
    const read = React.useCallback<ComparisonRead>(async (comparison: VersionComparisonInputV1, signal) => {
        if (!reads) return { ok: false, failure: { code: 'telemetry_unavailable', retryable: true } };
        try {
            return { ok: true, value: await reads.analytics('versionComparison', comparison, signal) };
        } catch (error) {
            const { code, failureCause, context } = telemetryCaptureFailure(error);
            return { ok: false, failure: {
                code, failureCause,
                requestId: typeof context.requestId === 'string' ? context.requestId : undefined,
                effectAttempted: typeof context.effectAttempted === 'boolean' ? context.effectAttempted : undefined,
                retryable: code !== 'deployment_access_denied' && code !== 'source_access_denied' && code !== 'forbidden',
            } };
        }
    }, [reads]);
    const placement: DeploymentTestReadingPlacement = reads ? { status: 'ready', key: JSON.stringify([serverId, hosted, collectorId]) }
        : snapshot.failure || (collectorId && !detail?.content) ? { status: 'unavailable' }
        : snapshot.status === 'ready' ? { status: 'off' } : { status: 'loading' };
    return { controller, placement, reads, read, kind: hosted ? 'hosted' as const : collectorId ? 'collector' as const : null, retryPlacement: environmentRead.refresh };
}

export function useDeploymentTestReading(lifetime: ServerAccountScopeLifetime | null, address: DeploymentTestReadingAddress,
    version: DeploymentVersionView | null, demand: DeploymentReadDemandV1): DeploymentTestReadingResult {
    const { projectSourceId, environmentId } = address;
    const scoped = Boolean(lifetime?.isCurrent() && projectSourceId && environmentId && version?.environmentId === environmentId);
    const test = scoped ? version?.test : null;
    const saved = test?.reading?.state === 'live' && test.state === 'decide' ? undefined : test?.reading;
    const { controller, placement, read, retryPlacement } = useDeploymentTestComparisonSource(lifetime, address, saved?.state === 'live', demand);
    const result = useDeploymentTestReadingResource(controller, environmentId, saved, placement, read, demand);
    return saved?.state === 'live' && placement.status === 'unavailable' ? { ...result, retry: retryPlacement } : result;
}
