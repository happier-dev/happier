import * as React from 'react';
import { isProjectSurfaceBuiltinWidgetIdV1, type BuiltinWidgetIdV1, type WidgetSurfaceRefV1 } from '@happier-dev/protocol/widgets';
import { DEPLOYMENT_STATUS_WIDGET_ID_V1 } from '@happier-dev/protocol/widgets/builtinWidgetDescriptorV1';
import type { JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { ConfiguredWidgetTargetResolution } from '@/sync/domains/widgets/widgetBinding';
import { UnavailableInstalledWidget } from '@/components/widgets/InstalledWidgetSurface';
import { isUsageBuiltinWidgetId } from '@/components/settings/usage/widgets/usageBuiltinWidgetId';
import { YourHomeWidgetBody } from '@/components/hub/yourHome/YourHomeWidgetBody';
import { isMachineBuiltinWidgetId } from '@/components/machines/widgets/machineBuiltinWidgetId';
import { retryableLazy } from '@/components/ui/performance/retryableLazy';
import { WidgetFrameLoadingBody } from '@/components/widgets/frame/WidgetFrameLoadingBody';
import { t } from '@/text';

const LazyProjectBuiltinWidgetBody = retryableLazy(async () => ({
    default: (await import('@/components/projects/widgets/ProjectBuiltinWidgetBodyHost')).ProjectBuiltinWidgetBody,
}));
const LazyUsageWidgetBody = retryableLazy(async () => ({
    default: (await import('@/components/settings/usage/widgets/UsageWidgetBodyHost')).UsageWidgetBody,
}));
const LazyMachineWidgetBody = retryableLazy(async () => ({
    default: (await import('@/components/machines/widgets/MachineWidgetBody')).MachineWidgetBody,
}));
const LazyServiceCheckWidgetBody = retryableLazy(async () => ({
    default: (await import('@/components/projects/deployments/ServiceCheckWidget')).ServiceCheckWidgetBody,
}));
const LazyDeploymentStatusWidget = retryableLazy(async () => ({
    default: (await import('@/components/projects/deployments/DeploymentStatusWidget')).DeploymentStatusWidget,
}));
const LazyAppLocalServicesGlance = retryableLazy(async () => ({
    default: (await import('./LocalServicesGlance')).AppLocalServicesGlance,
}));
const LazyBuiltinSessionWidgetBody = retryableLazy(async () => ({
    default: (await import('./BuiltinSessionWidgetBody')).BuiltinSessionWidgetBody,
}));

/** Native bodies and actions, below the generic binder's exact readable Session. */
export function BuiltinWidgetBody(props: Readonly<{ id: BuiltinWidgetIdV1;
    target: Extract<ConfiguredWidgetTargetResolution, { status: 'ready' }>['target'];
    input: Readonly<Record<string, JsonValue>>; serverId: string; testID: string;
    widgetSurface?: WidgetSurfaceRefV1; widgetInstanceId?: string; isWidgetCurrent?: () => boolean;
}>) {
    // The active Home's machines and sessions: an App read with no inputs.
    if (props.target.kind === 'app' && props.id === 'your_home') return <YourHomeWidgetBody testID={props.testID} />;
    // App reads: Usage definitions resolve no Session/Workspace target; their admitted input is the query.
    if (props.target.kind === 'app' && isUsageBuiltinWidgetId(props.id)) {
        return (
            <React.Suspense fallback={<WidgetFrameLoadingBody testID={`${props.testID}.loading`} accessibilityLabel={t('usage.board.page.loading')} />}>
                <LazyUsageWidgetBody id={props.id} input={props.input} serverId={props.serverId} testID={props.testID}
                    widgetSurface={props.widgetSurface} widgetInstanceId={props.widgetInstanceId} isWidgetCurrent={props.isWidgetCurrent} />
            </React.Suspense>
        );
    }
    // Machine widgets: App reads whose admitted input names the machine (or, Activity, all machines).
    if (props.target.kind === 'app' && isMachineBuiltinWidgetId(props.id)) {
        return (
            <React.Suspense fallback={null}>
                <LazyMachineWidgetBody id={props.id} input={props.input} serverId={props.serverId} testID={props.testID} />
            </React.Suspense>
        );
    }
    if (props.target.kind === 'app' && props.id === 'local_services_app') {
        return (
            <React.Suspense fallback={<WidgetFrameLoadingBody testID={`${props.testID}.loading`} accessibilityLabel={t('widgetGlances.servicesLoading')} />}>
                <LazyAppLocalServicesGlance serverId={props.serverId} testID={props.testID} />
            </React.Suspense>
        );
    }
    // One saved Check: an App read whose admitted input names the Check.
    if (props.target.kind === 'app' && props.id === 'service_check') {
        return (
            <React.Suspense fallback={null}>
                <LazyServiceCheckWidgetBody input={props.input} serverId={props.serverId} testID={props.testID} />
            </React.Suspense>
        );
    }
    if (props.target.kind === 'app' && props.id === DEPLOYMENT_STATUS_WIDGET_ID_V1) {
        return <React.Suspense fallback={null}><LazyDeploymentStatusWidget serverId={props.serverId} testID={props.testID} /></React.Suspense>;
    }
    if (props.target.kind === 'project' && isProjectSurfaceBuiltinWidgetIdV1(props.id)) {
        return (
            <React.Suspense fallback={null}>
                <LazyProjectBuiltinWidgetBody id={props.id} target={props.target} serverId={props.serverId} testID={props.testID} />
            </React.Suspense>
        );
    }
    if (props.target.kind === 'workspace' && !isProjectSurfaceBuiltinWidgetIdV1(props.id)) {
        return (
            <React.Suspense fallback={null}>
                <LazyProjectBuiltinWidgetBody id={props.id} workspace={props.target.workspace} checkout={props.target.checkout} testID={props.testID} />
            </React.Suspense>
        );
    }
    if (props.target.kind !== 'session' || !props.target.session) return <UnavailableInstalledWidget
        unresolved={{ state: 'unavailable', reasonCode: 'widget_type_unavailable' }} testID={props.testID} />;
    return (
        <React.Suspense fallback={null}>
            <LazyBuiltinSessionWidgetBody id={props.id} session={props.target.session} serverId={props.serverId} testID={props.testID} />
        </React.Suspense>
    );
}
