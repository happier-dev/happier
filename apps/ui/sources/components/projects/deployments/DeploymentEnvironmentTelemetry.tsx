import * as React from 'react';
import type { DeploymentEnvironmentReadDetailV1, DeploymentReceiptReadDetailV1 } from '@happier-dev/deployments';

import { DeploymentTelemetryPanel } from './DeploymentTelemetryPanel';

type PanelProps = React.ComponentProps<typeof DeploymentTelemetryPanel>;
type Props = Omit<PanelProps, 'detail' | 'appAuthoredSampling' | 'appCollectorServices' | 'hostedServingDeploymentId' | 'telemetryApplied'> & Readonly<{
    detail: DeploymentEnvironmentReadDetailV1;
    servingReceipt: DeploymentReceiptReadDetailV1 | null;
}>;

const EMPTY_SERVICES: readonly string[] = Object.freeze([]);

/** Projects the serving deployment's facts for both native Telemetry entry points. */
export function DeploymentEnvironmentTelemetry({ servingReceipt, ...props }: Props) {
    const { detail } = props;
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
        appAuthoredSampling={sampling.some(fact => fact.provenance === 'authored')}
        appCollectorServices={collectorServices}
        hostedServingDeploymentId={hosted ? activeId : undefined}
        telemetryApplied={hosted ? undefined : activeId === null ? false : members?.some(member =>
            member.activation === 'succeeded' && member.currentDeploymentId === activeId
            && member.telemetryMachineId === detail.environment.telemetryMachineId && Boolean(member.telemetryTokenHash))}
    />;
}
