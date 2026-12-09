import * as React from 'react';
import { Platform } from 'react-native';

import { tryRenderWebPortal } from '@/components/ui/popover/portal';
import { useActiveServerSnapshot } from '@/hooks/server/useActiveServerSnapshot';
import { resolveVerifiedLocalBrowserRecordingCaptureMachineId } from '@/sync/domains/browser/recording/localReverseCaptureOwnership';
import { useStorage, useAllMachines } from '@/sync/domains/state/storage';
import { CurrentSessionPresentationRuntime } from '@/components/sessions/presentation/CurrentSessionPresentationRuntime';
import { ActionOperationRuntime } from '@/sync/domains/actionOperations/actionOperationRuntime';
import { resolveDesktopWindowContext } from '@/desktop/window/isDesktopAuxiliaryWindowContext';
import { useDesktopHomeResponder } from '@/desktop/window/appWindowRuntime';

function createDeferredRuntimeMount<TProps extends Record<string, unknown> = Record<string, never>>(
    load: () => Promise<React.ComponentType<TProps>>,
    isEnabled?: () => boolean,
) {
    let cached: React.ComponentType<TProps> | null = null;
    let pending: Promise<React.ComponentType<TProps>> | null = null;
    const ensureLoaded = (): Promise<React.ComponentType<TProps>> => {
        if (cached) return Promise.resolve(cached);
        if (!pending) {
            pending = load()
                .then((Component) => {
                    cached = Component;
                    return Component;
                })
                .catch((error) => {
                    pending = null;
                    throw error;
                });
        }
        return pending;
    };
    return React.memo(function DeferredRuntimeMount(props: TProps) {
        const enabled = isEnabled ? isEnabled() : true;
        const [Runtime, setRuntime] = React.useState<React.ComponentType<TProps> | null>(() => (enabled ? cached : null));

        React.useEffect(() => {
            if (!enabled) {
                setRuntime(null);
                return;
            }
            if (Runtime !== null) return;
            let mounted = true;
            void ensureLoaded().then((Loaded) => {
                if (mounted) setRuntime(() => Loaded);
            });
            return () => {
                mounted = false;
            };
        }, [Runtime, enabled]);

        if (!enabled || Runtime === null) return null;
        return <Runtime {...props} />;
    });
}

const IosActivitySurfacesRuntimeMount = createDeferredRuntimeMount(
    () => import('@/activity/adapters/ios/runtime/ActivitySurfacesRuntime').then((module) => module.ActivitySurfacesRuntime),
    () => Platform.OS === 'ios',
);

const NativeMemoryPressureRuntimeMount = createDeferredRuntimeMount(
    () => import('./NativeMemoryPressureRuntime').then((module) => module.NativeMemoryPressureRuntime),
    () => Platform.OS !== 'web',
);

const DeferredActivityBadgeRuntime = createDeferredRuntimeMount(
    () => import('@/activity/badges/ActivityBadgeRuntime').then((module) => module.ActivityBadgeRuntime),
);

const DeferredSessionAttentionReminderRuntime = createDeferredRuntimeMount(
    () => import('@/activity/attention/runtime/SessionAttentionReminderRuntime').then((module) => module.SessionAttentionReminderRuntime),
);

const DeferredActivityLocalNotificationRuntime = createDeferredRuntimeMount(
    () => import('@/activity/notifications/runtime/ActivityLocalNotificationRuntime').then((module) => module.ActivityLocalNotificationRuntime),
);

const DeferredPushNotificationPermissionPrimingRuntime = createDeferredRuntimeMount(
    () => import('@/activity/notifications/permission/PushNotificationPermissionPrimingRuntime').then((module) => module.PushNotificationPermissionPrimingRuntime),
);

const DeferredDesktopActivityOverlayRuntime = createDeferredRuntimeMount(
    () => import('@/activity/adapters/desktop/runtime/DesktopActivityOverlayRuntime').then((module) => module.DesktopActivityOverlayRuntime),
);

const DeferredDesktopPetOverlayRuntimeMount = createDeferredRuntimeMount(
    () => import('@/components/pets/runtime/DesktopPetOverlayRuntimeMount').then((module) => module.DesktopPetOverlayRuntimeMount),
);

const DeferredPetAppShellCompanionMount = createDeferredRuntimeMount(
    () => import('@/components/pets/runtime/PetAppShellCompanionMount').then((module) => module.PetAppShellCompanionMount),
);

const DeferredVoiceKeyboardRuntime = createDeferredRuntimeMount(
    () => import('@/components/voice/attempt/VoiceKeyboardRuntime').then((module) => module.VoiceKeyboardRuntime),
);

const DeferredRequesterMachineNoticeRuntime = createDeferredRuntimeMount(
    () => import('@/components/machines/managed/RequesterMachineNoticeRuntime').then((module) => module.RequesterMachineNoticeRuntime),
);

const DeferredEntityDragRealmPreview = createDeferredRuntimeMount(
    () => import('./EntityDragRealmPreview').then((module) => module.EntityDragRealmPreview),
);

const DeferredClientActionReverseRuntime = createDeferredRuntimeMount<Readonly<{ sideChatOnly?: boolean }>>(
    () => import('./ClientActionReverseRuntime').then((module) => module.ClientActionReverseRuntime),
);

const DeferredOnboardingShowcaseAutoShowMount = createDeferredRuntimeMount(
    () => import('@/onboarding/showcase').then((module) => module.OnboardingShowcaseAutoShowMount),
);

const DeferredReleaseNotesAutoShowMount = createDeferredRuntimeMount(
    () => import('@/changelog/releaseNotes').then((module) => module.ReleaseNotesAutoShowMount),
);

type DesktopBrowserRecordingLoadedDeps = Readonly<{
    useLocalDaemonControl: typeof import('@/components/settings/machines/localControl/useLocalDaemonControl')['useLocalDaemonControl'];
    DesktopBrowserRecordingReverseCaptureRuntime: typeof import('@/sync/domains/browser/recording/DesktopBrowserRecordingReverseCaptureRuntime')['DesktopBrowserRecordingReverseCaptureRuntime'];
}>;

let cachedDesktopBrowserRecordingDeps: DesktopBrowserRecordingLoadedDeps | null = null;
let pendingDesktopBrowserRecordingDeps: Promise<DesktopBrowserRecordingLoadedDeps> | null = null;

function loadDesktopBrowserRecordingDeps(): Promise<DesktopBrowserRecordingLoadedDeps> {
    if (cachedDesktopBrowserRecordingDeps) return Promise.resolve(cachedDesktopBrowserRecordingDeps);
    if (!pendingDesktopBrowserRecordingDeps) {
        pendingDesktopBrowserRecordingDeps = Promise.all([
            import('@/components/settings/machines/localControl/useLocalDaemonControl'),
            import('@/sync/domains/browser/recording/DesktopBrowserRecordingReverseCaptureRuntime'),
        ])
            .then(([localDaemonMod, captureMod]) => {
                const deps: DesktopBrowserRecordingLoadedDeps = {
                    useLocalDaemonControl: localDaemonMod.useLocalDaemonControl,
                    DesktopBrowserRecordingReverseCaptureRuntime: captureMod.DesktopBrowserRecordingReverseCaptureRuntime,
                };
                cachedDesktopBrowserRecordingDeps = deps;
                return deps;
            })
            .catch((error) => {
                pendingDesktopBrowserRecordingDeps = null;
                throw error;
            });
    }
    return pendingDesktopBrowserRecordingDeps;
}

function DesktopBrowserRecordingReverseCaptureRuntimeMount(): React.ReactElement | null {
    const uiAccountId = useStorage((state) => state.profile?.id?.trim() || null);
    const [deps, setDeps] = React.useState<DesktopBrowserRecordingLoadedDeps | null>(() => cachedDesktopBrowserRecordingDeps);

    React.useEffect(() => {
        if (!uiAccountId || deps !== null) return;
        let mounted = true;
        void loadDesktopBrowserRecordingDeps().then((loaded) => {
            if (mounted) setDeps(loaded);
        });
        return () => {
            mounted = false;
        };
    }, [deps, uiAccountId]);

    return uiAccountId && deps ? <DesktopBrowserRecordingForAccount uiAccountId={uiAccountId} deps={deps} /> : null;
}

function DesktopBrowserRecordingForAccount({ uiAccountId, deps }: Readonly<{
    uiAccountId: string;
    deps: DesktopBrowserRecordingLoadedDeps;
}>): React.ReactElement {
    const localDaemonControl = deps.useLocalDaemonControl();
    const activeServerSnapshot = useActiveServerSnapshot();
    const daemonMachineId = localDaemonControl.status?.machineId?.trim() ?? '';
    // One boolean from the active Home's list: other Machines' publications leave this always-mounted owner quiet.
    const isMachineVisibleOnActiveServer = useAllMachines(React.useCallback((machines: readonly { id: string }[]) => Boolean(
        daemonMachineId && machines.some((machine) => machine.id.trim() === daemonMachineId),
    ), [daemonMachineId]));
    const verifiedMachineId = React.useMemo(
        () => resolveVerifiedLocalBrowserRecordingCaptureMachineId({
            daemonStatus: localDaemonControl.status,
            activeRelayUrl: activeServerSnapshot.serverUrl,
            activeLocalRelayUrl: activeServerSnapshot.activeLocalRelayUrl,
            uiAccountId,
            isMachineVisibleOnActiveServer,
        }),
        [
            activeServerSnapshot.activeLocalRelayUrl,
            activeServerSnapshot.serverUrl,
            isMachineVisibleOnActiveServer,
            localDaemonControl.status,
            uiAccountId,
        ],
    );
    const CaptureRuntime = deps.DesktopBrowserRecordingReverseCaptureRuntime;
    return (
        <CaptureRuntime
            machineId={verifiedMachineId}
        />
    );
}

function AppReverseRuntimeMounts({ isDesktopShell }: Readonly<{ isDesktopShell: boolean }>) {
    const homeResponder = useDesktopHomeResponder();
    return <>
        <DeferredClientActionReverseRuntime sideChatOnly={!homeResponder} />
        {homeResponder && isDesktopShell ? <DesktopBrowserRecordingReverseCaptureRuntimeMount /> : null}
    </>;
}

export const AuthenticatedAppRuntimeMounts = React.memo(function AuthenticatedAppRuntimeMounts(props: Readonly<{
    isAuthenticated: boolean;
    isDesktopShell: boolean;
}>) {
    const context = resolveDesktopWindowContext();
    if (context.role === 'presenter') return null;
    return <>
        {context.role === 'primary' ? <AppWideRuntimeMounts {...props} /> : null}
        {props.isAuthenticated ? <ActionOperationRuntime /> : null}
        {props.isAuthenticated ? <CurrentSessionPresentationRuntime /> : null}
        {props.isAuthenticated ? <DeferredVoiceKeyboardRuntime /> : null}
        {props.isAuthenticated ? <DeferredEntityDragRealmPreview /> : null}
        {props.isAuthenticated ? <AppReverseRuntimeMounts isDesktopShell={props.isDesktopShell} /> : null}
    </>;
});

/** One retained primary realm owns OS effects, app ingress and automatic presentations. */
function AppWideRuntimeMounts(props: Readonly<{ isAuthenticated: boolean; isDesktopShell: boolean }>) {
    // The route navigator is retained but display:none while the desktop workspace is
    // active. Global floating companions must render outside that hidden DOM branch;
    // the existing web portal preserves their React context and runtime ownership.
    const floatingCompanions = (
        <>
            <DeferredPetAppShellCompanionMount />
        </>
    );
    return (
        <>
            <DeferredActivityBadgeRuntime />
            {props.isAuthenticated ? <DeferredSessionAttentionReminderRuntime /> : null}
            {props.isAuthenticated ? <DeferredRequesterMachineNoticeRuntime /> : null}
            <IosActivitySurfacesRuntimeMount />
            <NativeMemoryPressureRuntimeMount />
            <DeferredActivityLocalNotificationRuntime />
            <DeferredOnboardingShowcaseAutoShowMount />
            {props.isAuthenticated ? <DeferredPushNotificationPermissionPrimingRuntime /> : null}
            <DeferredDesktopPetOverlayRuntimeMount />
            {/*
              * The app root's one no-drag registry covers routed viewers as well as these
              * floating companions. Portaling preserves that same React context.
              */}
            {tryRenderWebPortal({
                shouldPortalWeb: Platform.OS === 'web',
                portalTargetOnWeb: 'body',
                modalPortalTarget: null,
                getBoundaryDomElement: () => null,
                content: floatingCompanions,
            }) ?? floatingCompanions}
            {props.isAuthenticated ? <DeferredReleaseNotesAutoShowMount /> : null}
            {props.isDesktopShell ? <DeferredDesktopActivityOverlayRuntime /> : null}
        </>
    );
}
