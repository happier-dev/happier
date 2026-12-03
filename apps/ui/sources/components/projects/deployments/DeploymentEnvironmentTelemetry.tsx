import * as React from 'react';
import type { DeploymentEnvironmentReadDetailV1, DeploymentReceiptReadDetailV1, DeploymentReadControllerV1,
    DeploymentReadDemandV1 } from '@happier-dev/deployments';

import { DeploymentTelemetryPanel } from './DeploymentTelemetryPanel';
import { readProductEventsEndpoint } from './productAnalytics/ProductEventsSnippet';
import { useDeploymentEnvironmentDomains } from './useDeploymentReads';

type PanelProps = React.ComponentProps<typeof DeploymentTelemetryPanel>;
type Props = Omit<PanelProps, 'detail' | 'appAuthoredSampling' | 'appCollectorServices' | 'hostedServingDeploymentId' | 'telemetryApplied' | 'eventsEndpoint'> & Readonly<{
    detail: DeploymentEnvironmentReadDetailV1;
    servingReceipt: DeploymentReceiptReadDetailV1 | null;
    controller: DeploymentReadControllerV1 | null;
    demand: DeploymentReadDemandV1;
}>;

const EMPTY_SERVICES: readonly string[] = Object.freeze([]);

/** Projects the serving deployment's facts for both native Telemetry entry points. */
export function DeploymentEnvironmentTelemetry({ servingReceipt, controller, demand, ...props }: Props) {
    const { detail } = props;
    const collectorId = detail.environment.telemetryMachineId;
    const boundEndpoint = React.useMemo(() => readProductEventsEndpoint(detail.content), [detail.content]);
    const wantsPublicDomain = !boundEndpoint.origin && Boolean(collectorId && detail.content?.telemetry?.events);
    const domains = useDeploymentEnvironmentDomains(wantsPublicDomain ? controller : null, detail.environment.id, demand);
    const collectorOrigin = wantsPublicDomain ? domains.result.items.find(({ domain, content }) =>
        domain.analyticsOrigin && content.target.kind === 'telemetry' && domain.placements?.some(capture =>
            capture.desired && capture.listener === 'privateOrigin'
            && (capture.telemetryCollector?.machineId ?? capture.placement.machineId) === collectorId))?.domain.analyticsOrigin : undefined;
    const eventsEndpoint = React.useMemo(() => collectorOrigin ? { ...boundEndpoint, origin: collectorOrigin } : boundEndpoint,
        [boundEndpoint, collectorOrigin]);
    const runtime = detail.runtimeTargetLink;
    const activeId = runtime?.activeDeploymentId ?? null;
    const hosted = runtime?.source.kind === 'plugin';
    const members = servingReceipt && servingReceipt.deployment.id === activeId ? servingReceipt.content?.machineResults : undefined;
    const sampling = React.useMemo(() => members?.flatMap(member => {
        const version = detail.memberVersions[member.machineId];
        return member.currentDeploymentId === activeId && version?.state === 'active' && !version.uncertain
            && version.installationId === member.installationId && version.deploymentId === activeId
            ? member.telemetrySampling ?? [] : [];
    }) ?? [], [activeId, detail.memberVersions, members]);
    const collectorServicesKey = [...new Set(sampling.filter(fact => fact.collectorOrigin === 'appOwned').map(fact => fact.service))].join('\0');
    const collectorServices = React.useMemo(() => collectorServicesKey ? collectorServicesKey.split('\0') : EMPTY_SERVICES, [collectorServicesKey]);

    return <DeploymentTelemetryPanel {...props}
        eventsEndpoint={eventsEndpoint}
        appAuthoredSampling={sampling.some(fact => fact.provenance === 'authored')}
        appCollectorServices={collectorServices}
        hostedServingDeploymentId={hosted ? activeId : undefined}
        telemetryApplied={hosted ? undefined : activeId === null ? false : members?.some(member =>
            member.activation === 'succeeded' && member.currentDeploymentId === activeId
            && member.telemetryMachineId === detail.environment.telemetryMachineId && Boolean(member.telemetryTokenHash))}
    />;
}
