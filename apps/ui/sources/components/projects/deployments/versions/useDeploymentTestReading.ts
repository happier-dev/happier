import * as React from 'react';

import type { VersionComparisonInputV1, VersionComparisonResultV1 } from '@happier-dev/database-protocol';
import type { DeploymentReadControllerV1, DeploymentReadDemandV1, DeploymentReadResultV1, DeploymentVersionTestReadingV1 } from '@happier-dev/deployments';
import { productAnalyticsBreakdownLimit } from '@happier-dev/plugins-telemetry/capture-views';
import { resolveProductAnalyticsPlacement } from '@happier-dev/plugin-sdk/database';
import { resolveDeploymentTelemetryCapabilitiesV1 } from '@happier-dev/protocol/deployments/deploymentTelemetryV1';

import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { createFrontDoorUiActionExecutor } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';

import { createHostedAnalyticsReads, createTelemetryCaptureReads, createTelemetryCaptureTransport, telemetryCaptureFailure,
    TelemetryCaptureTransportContext, type TelemetryAnalyticsResult } from '../telemetryCaptureReads';
import { useDeploymentProject } from '../useDeploymentProject';
import { useDeploymentEnvironmentRecord, useDeploymentVersionComparisonRead } from '../useDeploymentReads';
import type { DeploymentVersionView } from './deploymentVersionViews';
import type { DeploymentTestReading } from './testReading';

type ComparisonTransportResult = TelemetryAnalyticsResult<'versionComparison'>;
type ExplorationResult = Exclude<ComparisonTransportResult, VersionComparisonResultV1>;
function isExplorationResult(value: ComparisonTransportResult): value is ExplorationResult {
    return 'kind' in value;
}

type ComparisonReader<T> = (comparison: VersionComparisonInputV1, signal: AbortSignal) => Promise<DeploymentReadResultV1<T>>;
export type ComparisonRead = ComparisonReader<VersionComparisonResultV1>;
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
    const telemetryFunnel = detail?.contentStorageMode === 'e2ee' && detail.content ? detail.content.telemetryFunnel ?? null : undefined;
    const eventsEnabled = hosted || (collectorId !== null && resolveDeploymentTelemetryCapabilitiesV1(detail?.content?.telemetry).events);
    const { invoke: invokeOverride, queryHostedAnalytics } = React.useContext(TelemetryCaptureTransportContext);
    const reads = React.useMemo(() => {
        if (!lifetime || !environmentId || !serverId || !eventsEnabled || snapshot.failure) return null;
        if (hosted) return createHostedAnalyticsReads(
            { scope: lifetime.scope, environmentId, serverIdentityId: serverId, telemetryFunnel }, { queryHostedAnalytics });
        if (!collectorId) return null;
        const invoke = invokeOverride ?? createTelemetryCaptureTransport(createFrontDoorUiActionExecutor(
            undefined, { serverId: lifetime.scope.serverId, expectedAccountId: lifetime.scope.accountId },
        )).invoke;
        return createTelemetryCaptureReads(invoke,
            { scope: lifetime.scope, environmentId, serverIdentityId: serverId, collectorMachineId: collectorId });
    }, [lifetime, environmentId, serverId, eventsEnabled, snapshot.failure, hosted, collectorId, telemetryFunnel, queryHostedAnalytics, invokeOverride]);
    const request = React.useCallback<ComparisonReader<ComparisonTransportResult>>(async (comparison, signal) => {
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
    const read = React.useCallback<ComparisonRead>(async (comparison, signal) => {
        const result = await request(comparison, signal);
        if (!result.ok) return result;
        if (!isExplorationResult(result.value)) return { ok: true, value: result.value };
        return { ok: false, failure: { code: 'telemetry_unreadable', retryable: true } };
    }, [request]);
    const readExploration = React.useCallback<ComparisonReader<ExplorationResult>>(async (comparison, signal) => {
        const result = await request(comparison, signal);
        if (!result.ok) return result;
        if (isExplorationResult(result.value)) return { ok: true, value: result.value };
        return { ok: false, failure: { code: 'telemetry_unreadable', retryable: true } };
    }, [request]);
    const placement: DeploymentTestReadingPlacement = reads ? { status: 'ready', key: JSON.stringify([serverId, hosted, collectorId]) }
        : snapshot.failure || (collectorId && !detail?.content) ? { status: 'unavailable' }
        : snapshot.status === 'ready' ? { status: 'off' } : { status: 'loading' };
    return { controller, detail, placement, reads, read, readExploration, placementFailure: snapshot.failure, kind: hosted ? 'hosted' as const : collectorId ? 'collector' as const : null, retryPlacement: environmentRead.refresh };
}

type TestVersion = Pick<DeploymentVersionView, 'environmentId' | 'test'>;

function useSelectedTestReading(lifetime: ServerAccountScopeLifetime | null, address: DeploymentTestReadingAddress,
    version: TestVersion | null) {
    const { projectSourceId, environmentId } = address;
    const scoped = Boolean(lifetime?.isCurrent() && projectSourceId && environmentId && version?.environmentId === environmentId);
    return scoped ? version?.test?.reading : undefined;
}

function readExplorationOperands(reading: DeploymentVersionTestReadingV1 | undefined): VersionComparisonInputV1 | null {
    if (reading?.state === 'live') return reading.comparison;
    if (!reading?.operands) return null;
    return { ...reading.operands, savedEvidence: { readAt: reading.comparison.readAt,
        assigned: reading.comparison.versions.reduce((total, version) => total + version.assigned, 0) } };
}

export function useDeploymentTestGroupReading(lifetime: ServerAccountScopeLifetime | null, address: DeploymentTestReadingAddress,
    version: TestVersion | null, group: NonNullable<VersionComparisonInputV1['visitorGroup']>,
    demand: DeploymentReadDemandV1): DeploymentTestReadingResult {
    const reading = useSelectedTestReading(lifetime, address, version);
    const selected = React.useMemo((): DeploymentVersionTestReadingV1 | undefined => {
        const operands = readExplorationOperands(reading);
        return reading && operands ? { state: 'live', measures: reading.measures,
            comparison: { ...operands, visitorGroup: group } } : undefined;
    }, [reading, group]);
    const { controller, placement, read, retryPlacement } = useDeploymentTestComparisonSource(lifetime, address, !!selected, demand);
    const result = useDeploymentTestReadingResource(controller, address.environmentId, selected, placement, read, demand);
    return selected && placement.status === 'unavailable' ? { ...result, retry: retryPlacement } : result;
}

type Detail = NonNullable<VersionComparisonInputV1['detail']>;
const wayDetail = { kind: 'way' } as const;

function useDeploymentTestExploration(lifetime: ServerAccountScopeLifetime | null, address: DeploymentTestReadingAddress,
    version: TestVersion | null, detail: Detail, demand: DeploymentReadDemandV1) {
    const reading = useSelectedTestReading(lifetime, address, version);
    const input = React.useMemo(() => {
        const operands = readExplorationOperands(reading);
        return operands ? { ...operands, detail } : null;
    }, [reading, detail]);
    const { controller, placement, readExploration, placementFailure, retryPlacement } = useDeploymentTestComparisonSource(lifetime, address, !!input, demand);
    const { snapshot, refresh } = useDeploymentVersionComparisonRead(controller, address.environmentId,
        placement.status === 'ready' ? placement.key : null, input, readExploration, demand);
    const status = !input ? 'off' : placement.status !== 'ready' ? placement.status
        : snapshot.status === 'idle' ? 'loading' : snapshot.status;
    return { status, snapshot, placementFailure, retry: placement.status === 'unavailable' ? retryPlacement : refresh };
}

export function useDeploymentTestBreakdown(lifetime: ServerAccountScopeLifetime | null, address: DeploymentTestReadingAddress,
    version: TestVersion | null, dimension: Extract<Detail, { kind: 'breakdown' }>['dimension'],
    demand: DeploymentReadDemandV1) {
    const detail = React.useMemo<Detail>(() => ({ kind: 'breakdown', dimension, limit: productAnalyticsBreakdownLimit }), [dimension]);
    const { status, snapshot, retry } = useDeploymentTestExploration(lifetime, address, version, detail, demand);
    const value = snapshot.value;
    return { status, reading: value?.kind === 'breakdown' ? value : null, failure: snapshot.failure, retry };
}

export function useDeploymentTestWay(lifetime: ServerAccountScopeLifetime | null, address: DeploymentTestReadingAddress,
    version: TestVersion | null, demand: DeploymentReadDemandV1) {
    const { status, snapshot, placementFailure, retry } = useDeploymentTestExploration(lifetime, address, version, wayDetail, demand);
    const value = snapshot.value;
    return { status, reading: value?.kind === 'way' ? value : null, failure: placementFailure ?? snapshot.failure, retry };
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
