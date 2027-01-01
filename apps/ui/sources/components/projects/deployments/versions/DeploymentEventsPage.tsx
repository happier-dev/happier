import * as React from 'react';
import type { DeploymentReadDemandV1 } from '@happier-dev/deployments';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { RouteBarTitle } from '@/components/ui/layout/RouteBarTitle';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';

import { deploymentInsightsPath } from '../deploymentInsightsNavigation';
import { useDeploymentLiveAddress } from '../useDeploymentLiveAddress';
import { useDeploymentProject } from '../useDeploymentProject';
import { useDeploymentEnvironmentRecord } from '../useDeploymentReads';
import { DeploymentEventsView } from './DeploymentEventsView';
import { useAddEvent } from './useAddEvent';
import { useDeploymentPagePictures, useDeploymentPictureMachineId } from './useDeploymentPagePictures';
import { useDeploymentEvents } from './useDeploymentEvents';

/** What the app of one Environment tells Insights. */
export function DeploymentEventsPage({ lifetime, demand, projectSourceId, environmentId, eventName, open }: Readonly<{
    lifetime: ServerAccountScopeLifetime;
    demand: DeploymentReadDemandV1;
    projectSourceId: string;
    environmentId: string;
    eventName?: string;
    open: (subPath: string) => void;
}>) {
    const address = React.useMemo(() => ({ id: environmentId, projectSourceId }), [environmentId, projectSourceId]);
    const read = useDeploymentEvents(lifetime, { projectSourceId, environmentId }, demand);
    const items = React.useMemo(() => eventName ? read.items.filter(({ name }) => name === eventName) : read.items, [read.items, eventName]);
    const router = useRouter();
    const project = useDeploymentProject(lifetime, projectSourceId, demand);
    const environment = useDeploymentEnvironmentRecord(project.controller, environmentId, demand).snapshot.value;
    const { address: live } = useDeploymentLiveAddress(project.controller, environmentId, environment?.runtimeTargetLink?.activeDeploymentId ?? null, demand);
    const mayDeploy = environment?.environment.capabilities.deploy === true;
    const liveUrl = live?.url;
    const event = useAddEvent(lifetime, { projectSourceId, environmentId });
    const nowMs = React.useMemo(() => Date.now(), [items]);
    const pictureMachineId = useDeploymentPictureMachineId(lifetime.scope.serverId, projectSourceId);
    const pageAddresses = React.useMemo(() => [...new Set(items.flatMap(({ place }) => place ? [place.address] : []))], [items]);
    const pictures = useDeploymentPagePictures(lifetime, pictureMachineId, pageAddresses);
    if (items.length === 0 && read.status !== 'ready') {
        if (read.status === 'off') {
            return <SurfaceStateCard kind="empty" title={t('visitorVersions.eventsEmptyTitle')} reason={t('visitorVersions.eventsOff')}
                action={{ label: t('visitorVersions.turnOnInsights'), onPress: () => open(deploymentInsightsPath(address, 'enable')) }} />;
        }
        const loading = read.status === 'loading', older = read.code === 'telemetry_arrival_history_unavailable';
        return <SurfaceStateCard kind={loading ? 'loading' : read.status === 'denied' ? 'denied' : 'unavailable'}
            title={t(loading ? 'common.loading' : older ? 'visitorVersions.eventsOlder' : 'visitorVersions.notRead')} reason={older ? t('visitorVersions.eventsOlderBody') : undefined} diagnosticCode={read.code ?? undefined}
            action={read.failure?.retryable ? { label: t('common.retry'), onPress: read.retry } : undefined} />;
    }
    return <>
        <RouteBarTitle title={t('visitorVersions.events')} subtitle={environment?.content?.name} />
        <DeploymentEventsView events={items} nowMs={nowMs} pictures={pictures} incomplete={read.status === 'unavailable'} onRetry={read.failure?.retryable ? read.retry : undefined}
        onOpenUse={(use, fromEvent) => {
            if (use.kind === 'check') router.pushRetainingCurrent(use.href);
            else open(use.kind === 'test' ? deploymentInsightsPath(address, 'tests', use.id, { fromEvent }) : deploymentInsightsPath(address, 'product', use.id));
        }}
        onOpenTests={() => open(deploymentInsightsPath(address, 'tests'))}
        {...(mayDeploy ? { onPointAgain: event.pointAgain, onMakePartOfCode: event.makePartOfCode, onTellMe: event.tellMe, ...(liveUrl ? { onAdd: () => event.add(liveUrl) } : {}) } : {})}
        onUseInTest={(name) => open(deploymentInsightsPath(address, 'newTest', name))} />
    </>;
}
