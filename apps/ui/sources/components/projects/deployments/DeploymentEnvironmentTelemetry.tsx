import * as React from 'react';
import type { DeploymentEnvironmentReadDetailV1, DeploymentReceiptReadDetailV1, DeploymentReadControllerV1,
    DeploymentReadDemandV1 } from '@happier-dev/deployments';
import { hasPublicTelemetryCollectorIngressV1, readDeploymentDomainHostnameV1 } from '@happier-dev/protocol/deployments/deploymentDomainContentV1';

import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { getServerProfileById } from '@/sync/domains/server/serverProfiles';
import { t } from '@/text';
import { readDeploymentEnvironmentTelemetryRoute } from './deploymentReadTransport';
import { DeploymentTelemetryPanel, DeploymentTelemetryTabs, type TelemetryTab } from './DeploymentTelemetryPanel';
import { deploymentReceiptAtMs } from './deploymentPresentation';
import { readProductEventsEndpoint } from './productAnalytics/ProductEventsSnippet';
import { useDeploymentEnvironmentDomains } from './useDeploymentReads';

type PanelProps = React.ComponentProps<typeof DeploymentTelemetryPanel>;
type Props = Omit<PanelProps, 'detail' | 'appAuthoredSampling' | 'appCollectorServices' | 'servicesWithoutOtlp'
    | 'servingDeploymentId' | 'hostedDeploymentPluginId' | 'telemetryApplied' | 'eventsEndpoint' | 'lastDeployAtMs'> & Readonly<{
    detail: DeploymentEnvironmentReadDetailV1;
    servingReceipt: DeploymentReceiptReadDetailV1 | null;
    controller: DeploymentReadControllerV1 | null;
    demand: DeploymentReadDemandV1;
}>;

const EMPTY_SERVICES: readonly string[] = Object.freeze([]);

/** An exact Source reader can use Capture without opening the Environment's private Artifact. */
export function DeploymentEnvironmentSourceCapture({ lifetime, environmentId, projectSourceId, active, initialTelemetryTab,
    fallback }: Readonly<{
    lifetime: ServerAccountScopeLifetime;
    environmentId: string;
    projectSourceId?: string;
    active: boolean;
    initialTelemetryTab?: TelemetryTab;
    fallback: React.ReactNode;
}>) {
    const [attempt, retry] = React.useReducer((count: number) => count + 1, 0);
    const [result, setResult] = React.useState<Readonly<{
        lifetime: ServerAccountScopeLifetime;
        environmentId: string;
        projectSourceId?: string;
        attempt: number;
        read: Awaited<ReturnType<typeof readDeploymentEnvironmentTelemetryRoute>>;
    }> | null>(null);

    React.useEffect(() => {
        if (!active || !lifetime.isCurrent()) return;
        const controller = new AbortController();
        const retire = lifetime.onRetire(() => controller.abort());
        const settle = (read: NonNullable<typeof result>['read']) => {
            if (!controller.signal.aborted) setResult({ lifetime, environmentId, projectSourceId, attempt, read });
        };
        void readDeploymentEnvironmentTelemetryRoute({ lifetime, environmentId, projectSourceId, signal: controller.signal }).then(settle,
            () => settle({ ok: false, failure: { code: 'deployment_read_failed', retryable: true } }));
        return () => { controller.abort(); retire.dispose(); };
    }, [active, lifetime, environmentId, projectSourceId, attempt]);

    if (!active || !lifetime.isCurrent()) return null;
    const read = result?.lifetime === lifetime && result.environmentId === environmentId
        && result.projectSourceId === projectSourceId && result.attempt === attempt ? result.read : null;
    if (!read) return <SurfaceStateCard kind="loading" title={t('common.loading')} />;
    if (!read.ok) return <SurfaceStateCard kind="unavailable" title={t('deploymentTelemetry.unavailable.title')}
        diagnosticCode={read.failure.code}
        action={read.failure.retryable ? { label: t('common.retry'), onPress: retry } : undefined} />;
    if (!read.value) return fallback;
    const { collectorMachineId, ...address } = read.value;
    return <DeploymentTelemetryTabs environment={{ id: environmentId, ...address }} lifetime={lifetime}
        collectorId={collectorMachineId} active={active} initialTelemetryTab={initialTelemetryTab} />;
}

/** Projects the serving deployment's facts for both native Telemetry entry points. */
export const DeploymentEnvironmentTelemetry = React.memo(function DeploymentEnvironmentTelemetry({ servingReceipt, controller, demand, ...props }: Props) {
    const { detail } = props;
    const collectorId = detail.environment.telemetryMachineId;
    const telemetryPlacement = detail.environment.telemetryPlacement;
    const boundEndpoint = React.useMemo(() => readProductEventsEndpoint(detail.content), [detail.content]);
    const wantsPublicDomain = !boundEndpoint.origin && Boolean(collectorId && detail.content?.telemetry?.events);
    const domains = useDeploymentEnvironmentDomains(wantsPublicDomain ? controller : null, detail.environment.id, demand);
    const collectorDomain = wantsPublicDomain ? domains.result.items.find(({ domain, content }) => {
        if (domain.state !== 'active' || content.target.kind !== 'telemetry') return false;
        const origin = domain.placements?.find(capture =>
            capture.desired && capture.listener === 'privateOrigin'
            && (capture.telemetryCollector?.machineId ?? capture.placement.machineId) === collectorId);
        return origin !== undefined && hasPublicTelemetryCollectorIngressV1(content, origin.placement,
            domain.placements?.some(capture => capture.desired && capture.listener === 'public') === true);
    }) : undefined;
    const collectorHostname = readDeploymentDomainHostnameV1(collectorDomain?.content.hostname);
    const collectorOrigin = collectorHostname ? `https://${collectorHostname}` : undefined;
    const hostedServerOrigin = React.useMemo(() => {
        if (telemetryPlacement !== 'hosted' || boundEndpoint.origin || !props.lifetime) return undefined;
        const serverUrl = getServerProfileById(props.lifetime.scope.serverId)?.serverUrl;
        if (!serverUrl) return undefined;
        try {
            const url = new URL(serverUrl);
            return url.protocol === 'https:' || url.protocol === 'http:' ? url.origin : undefined;
        } catch {
            return undefined;
        }
    }, [boundEndpoint.origin, telemetryPlacement, props.lifetime]);
    const eventsEndpoint = React.useMemo(
        () => collectorOrigin
            ? { ...boundEndpoint, origin: collectorOrigin }
            : hostedServerOrigin
                ? { ...boundEndpoint, origin: hostedServerOrigin, hosted: true }
                : boundEndpoint,
        [boundEndpoint, collectorOrigin, hostedServerOrigin],
    );
    const runtime = detail.runtimeTargetLink;
    const activeId = runtime?.activeDeploymentId ?? null;
    const hostedDeploymentPluginId = runtime?.source.kind === 'plugin' ? runtime.source.contribution.pluginId : undefined;
    const activeReceipt = servingReceipt?.deployment.id === activeId ? servingReceipt : null;
    const members = activeReceipt?.content?.machineResults;
    const managedCredential = detail.content?.bindings.find(binding =>
        binding.purpose === 'variable' && binding.phase === 'runtime'
        && binding.managedBy === 'telemetry' && binding.name === 'OTEL_EXPORTER_OTLP_HEADERS'
        && binding.source.kind === 'secret');
    const runningBindings = activeReceipt?.content?.ownServer?.approvedInputBasis?.bindings;
    const runningCredential = runningBindings?.find(binding =>
        binding.purpose === 'variable' && binding.phase === 'runtime'
        && binding.name === 'OTEL_EXPORTER_OTLP_HEADERS' && binding.source.kind === 'secret');
    const managedCredentialPending = detail.secretRevisions.some(member => member.facts.some(fact =>
        fact.phase === 'runtime' && fact.name === 'OTEL_EXPORTER_OTLP_HEADERS' && fact.status === 'redeploy_required'))
        || (managedCredential !== undefined && runningBindings !== undefined && (
            !runningCredential
            || runningCredential.source.ref !== managedCredential.source.ref
            || runningCredential.source.resourceRevision !== managedCredential.source.resourceRevision
        ));
    const sampling = React.useMemo(() => members?.flatMap(member => {
        const version = detail.memberVersions[member.machineId];
        return member.currentDeploymentId === activeId && version?.state === 'active' && !version.uncertain
            && version.installationId === member.installationId && version.deploymentId === activeId
            ? member.telemetrySampling ?? [] : [];
    }) ?? [], [activeId, detail.memberVersions, members]);
    const collectorServicesKey = [...new Set(sampling.filter(fact => fact.collectorOrigin === 'appOwned').map(fact => fact.service))].join('\0');
    const collectorServices = React.useMemo(() => collectorServicesKey ? collectorServicesKey.split('\0') : EMPTY_SERVICES, [collectorServicesKey]);
    // The deploy reports every service without OTLP keys. A database service sends no telemetry of its own, so it needs none.
    const databases = detail.content?.template?.data;
    const servicesWithoutOtlpKey = [...new Set(sampling.filter(fact => fact.declaresNoOtlpKeys
        && !databases?.some(data => data.service === fact.service)).map(fact => fact.service))].join('\0');
    const servicesWithoutOtlp = React.useMemo(() => servicesWithoutOtlpKey ? servicesWithoutOtlpKey.split('\0') : EMPTY_SERVICES,
        [servicesWithoutOtlpKey]);

    return <DeploymentTelemetryPanel {...props}
        eventsEndpoint={eventsEndpoint}
        lastDeployAtMs={activeReceipt ? deploymentReceiptAtMs(activeReceipt.deployment) : undefined}
        appAuthoredSampling={sampling.some(fact => fact.provenance === 'authored')}
        appCollectorServices={collectorServices}
        servicesWithoutOtlp={servicesWithoutOtlp}
        servingDeploymentId={activeId}
        hostedDeploymentPluginId={hostedDeploymentPluginId}
        telemetryApplied={hostedDeploymentPluginId !== undefined ? undefined : activeId === null || managedCredentialPending ? false : members?.some(member =>
            member.activation === 'succeeded' && member.currentDeploymentId === activeId
            && member.telemetryMachineId === detail.environment.telemetryMachineId && Boolean(member.telemetryTokenHash))}
    />;
});
