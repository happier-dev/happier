import * as React from 'react';
import { WidgetFrameDemandContext, WidgetFrameInstanceIdContext } from '@/components/widgets/frame/widgetFrameDemand';
import { View, type LayoutChangeEvent } from 'react-native';
import { WidgetPresentationProvider, useWidgetPresentation } from '@happier-dev/plugin-ui';
import { useWidgetBodyRowHeight, widgetFootprintBodyRows } from '@/components/widgets/frame/widgetFrameBody';
import type { JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { getWidgetSizeFootprintV1, normalizeWidgetSizeForSurfaceV1, readBuiltinWidgetDescriptorV1, type WidgetDefinitionV1, type WidgetInputBindingsV1, type WidgetSizeV1, type WidgetInstanceV1, type WidgetSurfaceRefV1 } from '@happier-dev/protocol/widgets';
import { declaresSessionWork } from '@happier-dev/protocol/plugins/ui';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { readWidgetDefinitionNetworkOverrideV1 } from '@happier-dev/protocol/widgets/widgetDefinitionV1';

import { ConfiguredInstalledWidgetSurface, ConfiguredWidgetRefusal, UnavailableInstalledWidget } from '@/components/widgets/InstalledWidgetSurface';
import { BuiltinWidgetBody } from '@/components/sessions/companion/glances/BuiltinWidgetBody';
import { describeAuthoredWidgetDefinitionV1, readWidgetDescriptor, readWidgetPluginAbsence, type WidgetCandidate } from '@/components/widgets/widgetCatalog';
import { DeclarativeWidgetDocument } from '@/components/widgets/DeclarativeWidgetDocument';
import { WidgetMachineNoticeBoundary } from './WidgetMachineNotice';
import { homeHasMachine } from '@/components/machines/add/machineAddPaths';
import type { AppShellPluginUiSurfaceProjection } from '@/components/appShell/plugins/AppShellPluginUiProjection';
import type { WidgetPresentation } from '@/sync/domains/plugins/ui/widgetContract';
import {
    isStaticAppBuiltinWidgetDescriptor,
    useConfiguredAppBuiltinWidgetTarget,
    useConfiguredWidgetTarget,
} from '@/sync/domains/widgets/useConfiguredWidgetTarget';
import type { WidgetInputRepairOutcome } from '@/sync/domains/widgets/widgetBinding';
import { useWidgetDefinition, type AddressedWidgetDefinition, type MountedWidgetDefinitionV1 } from '@/sync/domains/widgets/useWidgetDefinition';
import { useWidgetInstanceDescriptor } from './useWidgetInstanceDescriptor';
import { useWidgetDefinitionOthersCanWrite } from './useWidgetDefinitionOthersCanWrite';
import { storage, useActiveServerAccountScopeLifetime, useIsMachineListSettled, useMachineListForServer } from '@/sync/domains/state/storage';
import type { ServerAccountScope, ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { HostedHtmlSurfaceAdapter } from '@/components/ui/surfaces/hostedHtml/HostedHtmlSurfaceAdapter';
import { useSessionCallerHostedHtmlRuntimeState } from '@/components/ui/surfaces/hostedHtml/useSessionCallerHostedHtmlRuntime';
import type { ConfiguredWidgetTargetResolution } from '@/sync/domains/widgets/widgetBinding';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { isPublicProfileWidgetSurfaceV1 } from '@happier-dev/protocol/widgets';
import { PublicProfileWidgetSurface } from '@/components/settings/account/publicProfile/PublicProfileWidgetSurface';
import { useProjectContext } from '@/components/projects/useProjectContext';
import { t } from '@/text';
import { readPluginProjectTarget, usePluginSessionSurfaceTarget } from '@/components/plugins/surfaces/pluginSurfaceContext';
import { mountedPluginUiSections } from '@/sync/domains/plugins/ui/projectionSections';
import { PluginSurfaceProjectionDemand } from '@/components/plugins/surfaces/PluginSurfaceProjectionDemand';
import type { ProjectWidgetAreaContextV1 } from '@/sync/domains/widgets/projectWidgetAreaContext';

/** The host supplies admitted context and presentation; the configured binder owns exact target admission. */
export type WidgetSurfaceProps = Readonly<{
    scope: WidgetSurfaceRefV1;
    /** Captured only by the layout host after its actual Artifact read admits this viewer. */
    admittedViewer?: ServerAccountScope;
    accountLifetime?: ServerAccountScopeLifetime;
    /** The row a page of another Home already opened for this saved widget; absent on the app's current Home. */
    addressed?: AddressedWidgetDefinition;
    /** From the layout host's own read: someone besides the owner can change this surface. */
    othersCanWrite?: boolean;
    /** Board attribution applies to its inline HTML definition's Actions. */
    boardActionContentWrittenByViewer?: true;
    /** Exact containing document admission, supplied by its canonical layout host. */
    isCurrent?: () => boolean;
    /** Factual pending document observation, independent from effect admission. */
    isReadPending?: () => boolean;
    providedContext: Readonly<Record<string, readonly JsonValue[]>>;
    projectContext?: ProjectWidgetAreaContextV1 | null;
    /** Value composition only; providedContext retains the host's admitted read facts. */
    groupBindings?: WidgetInputBindingsV1;
    descriptor: WidgetCandidate | null;
    instance: WidgetInstanceV1;
    appRuntime: AppShellPluginUiSurfaceProjection;
    presentation: WidgetPresentation;
    size?: WidgetSizeV1;
    recordRevision: string;
    enabled?: boolean;
    /** Admitted navigation content; no widget body or Resource subscription is mounted. */
    reference?: React.ReactNode;
    onRepairInputs?: (outcome: WidgetInputRepairOutcome) => void;
    onManagePlugin?: () => void;
    onIntrinsicHeightChange?: (height: number) => void;
    /** The frame observes this body's exact definition read; it never starts another read for its title. */
    onDefinitionRead?: (state: MountedWidgetDefinitionV1['state'], name?: string) => void;
    testID: string;
}>;

function StaticAppBuiltinInstanceBody(props: WidgetSurfaceProps & Readonly<{ descriptor: WidgetCandidate }>): React.ReactElement {
    const resolution = useConfiguredAppBuiltinWidgetTarget(props);
    useReportBindingDemand(resolution.status);
    const definition = props.instance.definition;
    if (definition.kind === 'builtin') {
        if (resolution.status !== 'ready') return <ConfiguredWidgetRefusal resolution={resolution} testID={props.testID} onRepairInputs={props.onRepairInputs} onManagePlugin={props.onManagePlugin} />;
        if (props.reference !== undefined) return <>{props.reference}</>;
        const descriptor = readBuiltinWidgetDescriptorV1(definition);
        if (descriptor) return <BuiltinWidgetBody id={descriptor.definition.id} target={resolution.target}
            input={resolution.input} serverId={props.scope.serverId} testID={props.testID}
            widgetSurface={props.scope} widgetInstanceId={props.instance.id} isWidgetCurrent={props.isCurrent} />;
    }
    return <UnavailableInstalledWidget unresolved={{ state: 'unavailable', reasonCode: 'widget_type_unavailable' }} testID={props.testID} />;
}

function InstalledInstanceBody(props: WidgetSurfaceProps & Readonly<{ descriptor: WidgetCandidate }>): React.ReactElement {
    const resolution = useConfiguredWidgetTarget(props);
    useReportBindingDemand(resolution.status);
    const definition = props.instance.definition;
    if (definition.kind === 'builtin') {
        if (resolution.status !== 'ready') return <ConfiguredWidgetRefusal resolution={resolution} testID={props.testID} onRepairInputs={props.onRepairInputs} onManagePlugin={props.onManagePlugin} />;
        if (props.reference !== undefined) return <>{props.reference}</>;
        const descriptor = readBuiltinWidgetDescriptorV1(definition);
        if (descriptor) return <BuiltinWidgetBody id={descriptor.definition.id} target={resolution.target}
            input={resolution.input} serverId={props.scope.serverId} testID={props.testID}
            widgetSurface={props.scope} widgetInstanceId={props.instance.id} isWidgetCurrent={props.isCurrent} />;
    }
    if (definition.kind !== 'installed') {
        return <UnavailableInstalledWidget unresolved={{ state: 'unavailable', reasonCode: 'widget_type_unavailable' }} testID={props.testID} />;
    }
    return <ConfiguredInstalledWidgetSurface
        resolution={resolution}
        isCurrent={props.isCurrent}
        source={{ kind: 'installedSurface', surface: definition.surface }}
        guestNetworkOverride={props.instance.networkOverride}
        presentation={props.presentation}
        onManagePlugin={props.onManagePlugin}
        onRepairInputs={props.onRepairInputs}
        onIntrinsicHeightChange={props.onIntrinsicHeightChange}
        reference={props.reference}
        testID={props.testID}
    />;
}

function AuthoredReadyBody(props: WidgetSurfaceProps & Readonly<{ descriptor: WidgetCandidate; definitionOthersCanWrite: boolean | undefined }>): React.ReactElement {
    const resolution = useConfiguredWidgetTarget(props);
    useReportBindingDemand(resolution.status);
    const latest = React.useRef(resolution);
    latest.current = resolution;
    const activeLifetime = useActiveServerAccountScopeLifetime();
    const lifetime = props.accountLifetime ?? activeLifetime;
    const definition = props.descriptor.authoredDefinition!;
    const isCurrent = React.useCallback(() => {
        if (latest.current !== resolution || resolution.status !== 'ready' || !lifetime?.isCurrent() || props.isCurrent?.() === false) return false;
        if (resolution.target.kind !== 'session') return true;
        const session = storage.getState().sessions[resolution.target.sessionId];
        return session?.serverId === props.scope.serverId && session.access?.capabilities.readTranscript === true;
    }, [resolution, lifetime, props.scope.serverId, props.isCurrent]);
    if (resolution.status !== 'ready') return <ConfiguredWidgetRefusal resolution={resolution} testID={props.testID} onRepairInputs={props.onRepairInputs} onManagePlugin={props.onManagePlugin} />;
    if (!lifetime) return <UnavailableInstalledWidget unresolved={{ state: 'unavailable', reasonCode: 'widget_scope_unavailable' }} testID={props.testID} />;
    if (definition.body.kind !== 'installed' && props.reference !== undefined) return <>{props.reference}</>;
    switch (definition.body.kind) {
        case 'builtin': return isCurrent() ? <BuiltinWidgetBody id={definition.body.id} target={resolution.target}
            input={resolution.input} serverId={props.scope.serverId} testID={props.testID}
            widgetSurface={props.scope} widgetInstanceId={props.instance.id} isWidgetCurrent={isCurrent} /> : <UnavailableInstalledWidget
            unresolved={{ state: 'unavailable', reasonCode: 'widget_scope_unavailable' }} testID={props.testID} />;
        case 'declarative': return <>
            {resolution.target.kind !== 'session' && props.enabled !== false && isCurrent()
                ? [...new Set(props.descriptor.resources?.map(resource => resource.pluginId))].map(pluginId =>
                    <PluginSurfaceProjectionDemand key={pluginId} pluginId={pluginId} accountScope={lifetime.scope}
                        sections={mountedPluginUiSections(pluginId)} />)
                : null}
            <DeclarativeWidgetDocument document={definition.body.document}
                input={resolution.input} runtime={resolution.runtime} accountLifetime={lifetime} isCurrent={isCurrent}
                sessionId={resolution.target.kind === 'session' ? resolution.target.sessionId : undefined} enabled={props.enabled} testID={props.testID} />
        </>;
        case 'html': return <AuthoredHtmlBody {...props} definition={definition} body={definition.body} resolution={resolution} isCurrent={isCurrent} />;
        case 'installed': return <ConfiguredInstalledWidgetSurface resolution={resolution} isCurrent={isCurrent} source={{ kind: 'installedSurface', surface: definition.body.surface }}
            guestNetworkOverride={props.instance.networkOverride ?? readWidgetDefinitionNetworkOverrideV1(definition)}
            presentation={props.presentation} onManagePlugin={props.onManagePlugin}
            onRepairInputs={props.onRepairInputs} onIntrinsicHeightChange={props.onIntrinsicHeightChange} reference={props.reference} testID={props.testID} />;
    }
}

function useReportBindingDemand(status: ConfiguredWidgetTargetResolution['status']) {
    const demand = React.useContext(WidgetFrameDemandContext);
    const id = React.useContext(WidgetFrameInstanceIdContext);
    React.useLayoutEffect(() => id === null ? undefined : demand?.refuse(id, status !== 'ready' && status !== 'loading'), [demand, id, status]);
}

/** An authored copy borrows only its destination viewer's current authority. */
function AuthoredHtmlBody(props: WidgetSurfaceProps & Readonly<{
    definitionOthersCanWrite: boolean | undefined;
    definition: WidgetDefinitionV1;
    body: Extract<WidgetDefinitionV1['body'], { kind: 'html' }>;
    resolution?: Extract<ConfiguredWidgetTargetResolution, { status: 'ready' }>;
    isCurrent: () => boolean;
}>): React.ReactElement {
    // A Session's Board and companion hold that Session's content; every other surface is its Account's.
    // A surface or saved definition another person can edit can hold their HTML even for its owner.
    const owner = props.scope.owner;
    const declaration = props.body.requestedCapabilities ?? props.body.source.requestedCapabilities;
    const target = props.resolution?.target;
    const sessionWork = props.resolution === undefined;
    const sessionId = sessionWork && (owner.kind === 'sessionBoard' || owner.kind === 'companion') ? owner.sessionId
        : target?.kind === 'session' ? target.sessionId : undefined;
    const savedDefinition = props.instance.definition.kind === 'artifact';
    const othersCanWrite = props.othersCanWrite === true || savedDefinition && props.definitionOthersCanWrite !== false;
    const runtimeState = useSessionCallerHostedHtmlRuntimeState(props.scope.serverId, sessionId, props.resolution?.runtime, props.isCurrent,
        owner.kind === 'sessionBoard' || owner.kind === 'companion' ? { kind: 'session', sessionId: owner.sessionId, othersCanWrite }
            : { kind: 'account', accountId: props.scope.accountId, othersCanWrite });
    const checkout = target?.kind === 'workspace' ? target.checkout : null;
    const projectContext = useProjectContext({ serverId: props.scope.serverId, projectRef: checkout, activeCheckout: checkout });
    const projectTarget = React.useMemo(() => projectContext.target ? readPluginProjectTarget(projectContext.target) : null, [projectContext.target]);
    const sessionTarget = usePluginSessionSurfaceTarget({ serverId: props.scope.serverId, sessionId, authority: props.resolution?.runtime.accountLifetime });
    const network = React.useMemo(() => props.instance.networkOverride ?? readWidgetDefinitionNetworkOverrideV1(props.definition),
        [props.instance.networkOverride, props.definition]);
    const requestedCapabilities = React.useMemo(() => sessionWork || network === undefined ? declaration : {
        ...declaration, network: network.network, networkOrigins: network.networkOrigins,
    }, [declaration, network, sessionWork]);
    const runtime = runtimeState.runtime;
    if (!runtime || !props.isCurrent() || (checkout && !projectTarget)) return <UnavailableInstalledWidget
        unresolved={{ state: runtimeState.kind === 'waiting' ? 'loading' : 'unavailable',
            reasonCode: 'widget_scope_unavailable' }} testID={props.testID} />;
    // A saved definition mounts once its writers fact is known, so its first request is classified.
    if (savedDefinition && props.othersCanWrite !== true && props.definitionOthersCanWrite === undefined) return <UnavailableInstalledWidget
        unresolved={{ state: 'loading', reasonCode: 'widget_scope_unavailable' }} testID={props.testID} />;
    return <HostedHtmlSurfaceAdapter sessionId={sessionId} title={props.definition.name} recordRevision={props.recordRevision}
        approvalSubject={`widget:${props.definition.id}:${props.instance.id}`} source={props.body.source}
        requestedCapabilities={requestedCapabilities} input={props.resolution?.input}
        target={checkout ? projectTarget! : sessionId
            ? sessionTarget ?? { kind: 'session', sessionId } : { kind: 'app' }} runtime={runtime}
        boardActionContentWrittenByViewer={props.boardActionContentWrittenByViewer}
        onIntrinsicHeightChange={props.onIntrinsicHeightChange} testID={props.testID} />;
}

const currentWidget = () => true;

function AuthoredInstanceBody(props: WidgetSurfaceProps): React.ReactElement {
    const opened = useWidgetDefinition(props.scope, props.instance.definition, props.enabled !== false, props.admittedViewer, props.addressed, props.accountLifetime);
    const definitionOthersCanWrite = useWidgetDefinitionOthersCanWrite(
        props.instance.definition, opened.definition, opened.artifact, props.accountLifetime,
        props.enabled !== false && props.othersCanWrite !== true,
    );
    const definition = opened.definition;
    const definitionName = definition?.name;
    React.useEffect(() => {
        props.onDefinitionRead?.(opened.state, definitionName);
    }, [props.onDefinitionRead, opened.state, definitionName]);
    const reference = props.instance.definition;
    if (!definition || (reference.kind !== 'artifact' && reference.kind !== 'inline')) return <UnavailableInstalledWidget reasonKind="widget"
        unresolved={{ state: opened.state === 'loading' ? 'loading' : 'unavailable', reasonCode: opened.reasonCode ?? 'widget_type_unavailable' }}
        definitionOwner={props.scope} testID={props.testID} />;
    if (definition.body.kind === 'html') {
        const declaration = definition.body.requestedCapabilities ?? definition.body.source.requestedCapabilities;
        if (declaresSessionWork(declaration?.resources)) {
            if (props.reference !== undefined) return <>{props.reference}</>;
            const owner = props.scope.owner;
            if (owner.kind !== 'sessionBoard' && owner.kind !== 'companion') return <SurfaceStateCard
                kind="unavailable" title={t('sessionBoard.item.workOutsideSession')} accessibilitySemantics="status" testID={props.testID} />;
            // A Work visual takes its address from the containing Session and the mount's viewer.
            return <AuthoredHtmlBody {...props} definition={definition} body={definition.body}
                definitionOthersCanWrite={definitionOthersCanWrite} isCurrent={props.isCurrent ?? currentWidget} />;
        }
    }
    const installed = definition.body.kind === 'installed' ? readWidgetDescriptor(props.appRuntime.pluginUiProjection, definition.body) : null;
    const descriptor = describeAuthoredWidgetDefinitionV1(definition, reference, installed);
    return <>
        {definition.body.kind === 'installed' ? <PluginSurfaceProjectionDemand pluginId={definition.body.surface.pluginId}
            accountScope={props.appRuntime.accountLifetime?.scope ?? null}
            sections={mountedPluginUiSections(definition.body.surface.pluginId)}
            enabled={props.enabled !== false && props.isCurrent?.() !== false} /> : null}
        <AuthoredReadyBody {...props} descriptor={descriptor} definitionOthersCanWrite={definitionOthersCanWrite} />
    </>;
}

/** One mounted instance body shared by Home, Board and Companion; hosts retain their frame. */
function WidgetSurfaceBody(props: WidgetSurfaceProps): React.ReactElement {
    const builtin = props.instance.definition.kind === 'builtin';
    const current = props.isCurrent?.() !== false;
    const pending = !current && props.isReadPending?.() === true;
    const nativeBody = builtin && props.descriptor
        ? (isStaticAppBuiltinWidgetDescriptor(props.descriptor)
            ? <StaticAppBuiltinInstanceBody {...props} descriptor={props.descriptor} />
            : <InstalledInstanceBody {...props} descriptor={props.descriptor} />)
        : null;
    // Preserve the committed subtree, including its Resource subscription and
    // admitted input, while the containing layout is reread. This is mounted
    // presentation continuity, not admission for a new body or target.
    const admitted = React.useRef<Readonly<{ scope: WidgetSurfaceRefV1; instanceId: string; body: React.ReactElement }> | null>(null);
    const retainedBody = builtin && pending && admitted.current?.instanceId === props.instance.id
        && sameStrictJsonValue(admitted.current.scope, props.scope)
        ? admitted.current.body : null;
    React.useLayoutEffect(() => {
        if (current && nativeBody) admitted.current = { scope: props.scope, instanceId: props.instance.id, body: nativeBody };
        else if (!retainedBody) admitted.current = null;
    });
    if (builtin && !current) {
        if (retainedBody) return retainedBody;
        return <UnavailableInstalledWidget reasonKind="widget"
            unresolved={{ state: pending ? 'loading' : 'unavailable', reasonCode: 'widget_scope_unavailable' }} testID={props.testID} />;
    }
    if (props.instance.definition.kind === 'artifact' || props.instance.definition.kind === 'inline') return <AuthoredInstanceBody {...props} />;
    if (!props.descriptor) {
        const establishing = props.instance.definition.kind === 'installed' && props.appRuntime.phase === 'establishing';
        if (establishing) return <UnavailableInstalledWidget
            unresolved={{ state: 'loading', reasonCode: 'widget_projection_establishing' }} testID={props.testID} />;
        if (props.instance.definition.kind === 'installed' && props.appRuntime.unavailableReasonCode) return <UnavailableInstalledWidget
            unresolved={{ state: 'unavailable', reasonCode: props.appRuntime.unavailableReasonCode }} testID={props.testID} />;
        const reasonCode = readWidgetPluginAbsence(props.instance.definition, props.appRuntime) ?? 'widget_type_unavailable';
        return <ConfiguredWidgetRefusal resolution={{ status: 'unavailable', reasonCode, repair: { kind: 'type_unavailable' } }}
            testID={props.testID} onManagePlugin={props.onManagePlugin} />;
    }
    return nativeBody ?? <InstalledInstanceBody {...props} descriptor={props.descriptor} />;
}

/** One measured body box for all renderers. Reflow is presentation and never persists a size. */
export function WidgetSurface(props: WidgetSurfaceProps): React.ReactElement {
    const inherited = useWidgetPresentation();
    const publicProfile = isPublicProfileWidgetSurfaceV1(props.scope);
    const presentationInstance = !inherited || publicProfile ? props.instance : null;
    const descriptor = useWidgetInstanceDescriptor(props.scope, presentationInstance, props.descriptor, props.addressed, props.accountLifetime);
    const [width, setWidth] = React.useState<number>();
    const onLayout = React.useCallback((event: LayoutChangeEvent) => {
        const measured = event.nativeEvent.layout.width;
        if (!Number.isFinite(measured) || measured <= 0) return;
        setWidth(measured);
    }, []);
    const size = inherited ? undefined : normalizeWidgetSizeForSurfaceV1(props.scope.owner.kind, props.size, descriptor?.sizeDeclaration);
    const footprint = size ? getWidgetSizeFootprintV1(props.scope.owner.kind, size) : undefined;
    const rowHeight = useWidgetBodyRowHeight();
    // A framed body consumes its one viewport owner unchanged (especially Board's native width×height).
    // An unframed body (a saved widget's page, a setup preview) measures only its width: its room is the
    // height its size declares on this surface, never its own box, which a chart filling that room would
    // grow every frame. Neither path turns measured pixels into saved intent.
    const declaredHeight = footprint ? widgetFootprintBodyRows(footprint) * rowHeight : undefined;
    const value = React.useMemo(() => inherited ?? (size && footprint ? { size, footprint,
        ...(width !== undefined && declaredHeight !== undefined ? { geometry: { width, height: declaredHeight } } : {}) } : undefined),
        [inherited, size, footprint, width, declaredHeight]);
    // It fills the frame's body room, so a state that replaces the body can sit balanced in it.
    const installed = props.instance.definition.kind === 'installed' ? props.instance.definition.surface : null;
    // PRs & Issues reads through a computer; a Home known to have none never asks it.
    const runsOnMachine = installed?.pluginId === 'happier.triage' && installed.localId === 'latest';
    const machineHomeId = runsOnMachine ? props.appRuntime.accountLifetime?.scope.serverId ?? null : null;
    const machineListSettled = useIsMachineListSettled(machineHomeId);
    const machineMissing = homeHasMachine(useMachineListForServer(machineHomeId ?? '', machineHomeId !== null)) === false && machineListSettled;
    const body = <View testID={`${props.testID}.geometry`} onLayout={inherited ? undefined : onLayout} style={{ minWidth: 0, flexGrow: 1 }}>
        {!publicProfile && props.instance.definition.kind === 'installed' ? <PluginSurfaceProjectionDemand
            pluginId={props.instance.definition.surface.pluginId} accountScope={props.appRuntime.accountLifetime?.scope ?? null}
            sections={mountedPluginUiSections(props.instance.definition.surface.pluginId)}
            enabled={props.enabled !== false && props.isCurrent?.() !== false} /> : null}
        <WidgetMachineNoticeBoundary
            testID={props.testID}
            serverId={props.appRuntime.accountLifetime?.scope.serverId}
            onIntrinsicHeightChange={props.onIntrinsicHeightChange}
            missingMachineReason={runsOnMachine ? t('widgetGlances.triageNeedsMachineReason') : undefined}
            machineMissing={machineMissing}
        >
            {reportBodyHeight => publicProfile ? <PublicProfileWidgetSurface instance={props.instance} descriptor={descriptor}
                size={props.size} testID={props.testID} /> : <WidgetSurfaceBody {...props} onIntrinsicHeightChange={reportBodyHeight} />}
        </WidgetMachineNoticeBoundary>
    </View>;
    return inherited ? body : <WidgetPresentationProvider value={value}>{body}</WidgetPresentationProvider>;
}
