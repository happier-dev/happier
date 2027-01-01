import * as React from 'react';
import { Platform } from 'react-native';

import { tryRenderWebPortal } from '@/components/ui/popover/portal';
import { useActiveServerSnapshot } from '@/hooks/server/useActiveServerSnapshot';
import { resolveVerifiedLocalBrowserRecordingCaptureMachineId } from '@/sync/domains/browser/recording/localReverseCaptureOwnership';
import { useStorage, useServerScopedMachine } from '@/sync/domains/state/storage';
import { isMachineVisibleForSelection } from '@/sync/domains/machines/identity/filterVisibleMachines';
import type { Machine } from '@/sync/domains/state/storageTypes';
import type { StorageSubscriptionScope } from '@/sync/domains/state/storageSubscriptions';
import type { StorageState } from '@/sync/store/types';
import { CurrentSessionPresentationRuntime } from '@/components/sessions/presentation/CurrentSessionPresentationRuntime';
import { ActionOperationRuntime } from '@/sync/domains/actionOperations/actionOperationRuntime';
import { resolveDesktopWindowContext } from '@/desktop/window/isDesktopAuxiliaryWindowContext';
import { useDesktopHomeResponder } from '@/desktop/window/appWindowRuntime';
import { createDeferredMount } from '@/boot/createDeferredMount';
import { getVoiceSessionAttemptId, subscribeToVoiceSessionSnapshot } from '@/voice/session/voiceSessionStore';
import { readNativeVoiceShortcut, subscribeToNativeVoiceShortcut, type VoiceShortcutRequest } from '@/voice/session/nativeVoiceShortcut';

const IosActivitySurfacesRuntimeMount = createDeferredMount(
    () => import('@/activity/adapters/ios/runtime/ActivitySurfacesRuntime').then((module) => module.ActivitySurfacesRuntime),
    { isEnabled: () => Platform.OS === 'ios' },
);

const NativeMemoryPressureRuntimeMount = createDeferredMount(
    () => import('./NativeMemoryPressureRuntime').then((module) => module.NativeMemoryPressureRuntime),
    { isEnabled: () => Platform.OS !== 'web' },
);

const DeferredActivityBadgeRuntime = createDeferredMount(
    () => import('@/activity/badges/ActivityBadgeRuntime').then((module) => module.ActivityBadgeRuntime),
);

const DeferredSessionAttentionReminderRuntime = createDeferredMount(
    () => import('@/activity/attention/runtime/SessionAttentionReminderRuntime').then((module) => module.SessionAttentionReminderRuntime),
);

const DeferredActivityLocalNotificationRuntime = createDeferredMount(
    () => import('@/activity/notifications/runtime/ActivityLocalNotificationRuntime').then((module) => module.ActivityLocalNotificationRuntime),
);

const DeferredPushNotificationPermissionPrimingRuntime = createDeferredMount(
    () => import('@/activity/notifications/permission/PushNotificationPermissionPrimingRuntime').then((module) => module.PushNotificationPermissionPrimingRuntime),
);

const DeferredDesktopActivityOverlayRuntime = createDeferredMount(
    () => import('@/activity/adapters/desktop/runtime/DesktopActivityOverlayRuntime').then((module) => module.DesktopActivityOverlayRuntime),
);

const DeferredDesktopPetOverlayRuntimeMount = createDeferredMount(
    () => import('@/components/pets/runtime/DesktopPetOverlayRuntimeMount').then((module) => module.DesktopPetOverlayRuntimeMount),
);

const DeferredPetAppShellCompanionMount = createDeferredMount(
    () => import('@/components/pets/runtime/PetAppShellCompanionMount').then((module) => module.PetAppShellCompanionMount),
);

const DeferredVoiceKeyboardRuntime = createDeferredMount(
    () => import('@/components/voice/attempt/VoiceKeyboardRuntime').then((module) => module.VoiceKeyboardRuntime),
);

const DeferredNativeVoiceShortcutRuntime = createDeferredMount<Readonly<{ isAuthenticated: boolean; request: VoiceShortcutRequest }>>(
    () => import('@/components/voice/attempt/NativeVoiceShortcutRuntime').then((module) => module.NativeVoiceShortcutRuntime),
);

const noVoiceShortcut = () => null;
function NativeVoiceShortcutMount({ isAuthenticated }: Readonly<{ isAuthenticated: boolean }>) {
    const request = React.useSyncExternalStore(subscribeToNativeVoiceShortcut, readNativeVoiceShortcut, noVoiceShortcut);
    return request ? <DeferredNativeVoiceShortcutRuntime isAuthenticated={isAuthenticated} request={request} /> : null;
}

const DeferredComputerWatchRuntime = createDeferredMount<Readonly<{ attemptId: string }>>(
    () => import('@/components/computer/ComputerWatchRuntime').then(module => module.ComputerWatchRuntime),
);

function VoiceComputerWatchRuntime(): React.ReactElement | null {
    const attemptId = React.useSyncExternalStore(subscribeToVoiceSessionSnapshot, getVoiceSessionAttemptId, getVoiceSessionAttemptId);
    return attemptId ? <DeferredComputerWatchRuntime key={attemptId} attemptId={attemptId} /> : null;
}

const DeferredRequesterMachineNoticeRuntime = createDeferredMount(
    () => import('@/components/machines/managed/RequesterMachineNoticeRuntime').then((module) => module.RequesterMachineNoticeRuntime),
);

const DeferredOwnDevicePauseObservationRuntime = createDeferredMount(
    () => import('@/components/machines/managed/OwnDevicePauseObservationRuntime').then((module) => module.OwnDevicePauseObservationRuntime),
);

const DeferredEntityDragRealmPreview = createDeferredMount(
    () => import('./EntityDragRealmPreview').then((module) => module.EntityDragRealmPreview),
);

const DeferredClientActionReverseRuntime = createDeferredMount<Readonly<{ sideChatOnly?: boolean }>>(
    () => import('./ClientActionReverseRuntime').then((module) => module.ClientActionReverseRuntime),
);

const DeferredReleaseNotesAutoShowMount = createDeferredMount(
    () => import('@/changelog/releaseNotes').then((module) => module.ReleaseNotesAutoShowMount),
);

type DesktopBrowserRecordingLoadedDeps = Readonly<{
    useLocalDaemonControl: typeof import('@/components/settings/machines/localControl/useLocalDaemonControl')['useLocalDaemonControl'];
    DesktopBrowserRecordingReverseCaptureRuntime: typeof import('@/sync/domains/browser/recording/DesktopBrowserRecordingReverseCaptureRuntime')['DesktopBrowserRecordingReverseCaptureRuntime'];
}>;

const DeferredDesktopBrowserRecordingForAccount = createDeferredMount<Readonly<{ uiAccountId: string }>>(async () => {
    const [localDaemonMod, captureMod] = await Promise.all([
        import('@/components/settings/machines/localControl/useLocalDaemonControl'),
        import('@/sync/domains/browser/recording/DesktopBrowserRecordingReverseCaptureRuntime'),
    ]);
    const deps: DesktopBrowserRecordingLoadedDeps = {
        useLocalDaemonControl: localDaemonMod.useLocalDaemonControl,
        DesktopBrowserRecordingReverseCaptureRuntime: captureMod.DesktopBrowserRecordingReverseCaptureRuntime,
    };
    return function DesktopBrowserRecordingForAccountLoaded(props: Readonly<{ uiAccountId: string }>): React.ReactElement {
        return <DesktopBrowserRecordingForAccount uiAccountId={props.uiAccountId} deps={deps} />;
    };
});

const PROFILE_ID_SCOPE: StorageSubscriptionScope = Object.freeze({
    profile: Object.freeze(['id']),
});
const selectTrimmedProfileId = (state: StorageState) => state.profile?.id?.trim() || null;

function DesktopBrowserRecordingReverseCaptureRuntimeMount(): React.ReactElement | null {
    const uiAccountId = useStorage(selectTrimmedProfileId, PROFILE_ID_SCOPE);
    return uiAccountId ? <DeferredDesktopBrowserRecordingForAccount uiAccountId={uiAccountId} /> : null;
}

function selectIsVisibleActiveMachine(machine: Machine | null): boolean {
    return Boolean(machine && isMachineVisibleForSelection(machine));
}

function DesktopBrowserRecordingForAccount({ uiAccountId, deps }: Readonly<{
    uiAccountId: string;
    deps: DesktopBrowserRecordingLoadedDeps;
}>): React.ReactElement {
    const localDaemonControl = deps.useLocalDaemonControl();
    const activeServerSnapshot = useActiveServerSnapshot();
    const daemonMachineId = localDaemonControl.status?.machineId?.trim() ?? '';
    // One key-scoped boolean from the active Home: other Machines' publications never wake this always-mounted owner.
    const isMachineVisibleOnActiveServer = useServerScopedMachine(undefined, daemonMachineId, selectIsVisibleActiveMachine);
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
        {props.isAuthenticated ? <VoiceComputerWatchRuntime /> : null}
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
            {props.isAuthenticated ? <DeferredOwnDevicePauseObservationRuntime /> : null}
            <IosActivitySurfacesRuntimeMount />
            {Platform.OS === 'ios' ? <NativeVoiceShortcutMount isAuthenticated={props.isAuthenticated} /> : null}
            <NativeMemoryPressureRuntimeMount />
            <DeferredActivityLocalNotificationRuntime />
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
