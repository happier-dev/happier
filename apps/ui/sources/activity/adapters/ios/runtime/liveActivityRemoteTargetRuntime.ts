import Constants from 'expo-constants';
import { DEFAULT_LIVE_ACTIVITY_REMOTE_UPDATE_CAPABILITY_DIAGNOSTICS, resolveLiveActivityRemoteUpdateMode, type LiveActivityRemoteUpdateCapabilityDiagnostics, type LiveActivityRemoteUpdateMode } from '@happier-dev/protocol/activity/live/remoteUpdateCapabilities';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import type { LiveActivityRemoteTransportMode } from '@happier-dev/protocol/activity/live/remoteUpdates';

import type { ExactHomeAccountSettings } from '@/activity/delivery/useExactHomeAccountSettings';
import { markLiveActivityTargetEnded, registerLiveActivityTarget } from '@/sync/api/session/apiLiveActivityTargets';
import type { ServerFeaturesMainSelectionSnapshot } from '@/sync/domains/features/featureDecisionRuntime';
import { AttentionDeviceOverridesV1Schema } from '@/sync/domains/settings/attentionDeviceOverridesV1';
import type { LocalSettings } from '@/sync/domains/settings/localSettings';
import { loadLastRegisteredExpoPushToken } from '@/sync/domains/state/pushTokenRegistration';

import type { LiveActivitySnapshot } from '../liveActivities/buildLiveActivitySnapshots';
import {
    createLiveActivityRemoteTargetRegistry,
    registerLiveActivityBackgroundWakeTarget,
    registerLiveActivityRemoteTargetFromTokenEvent,
    type LiveActivityRemoteClientMetadata,
    type LiveActivityRemoteRegistrationPlan,
} from '../liveActivities/registerLiveActivityRemoteTarget';
import { resolveCurrentLiveActivityPushSupport } from '../liveActivities/resolveLiveActivityPushSupport';
import { resolveLiveActivityBackgroundWakeStaticConfigSupported } from '../backgroundWake/defineLiveActivityBackgroundWakeTask';

export type LiveActivityPushTokenEvent = Readonly<{
    activityId: string;
    pushToken: string;
}>;

export type LiveActivityHandleWithRemoteTargetSupport = Readonly<{
    addPushTokenListener?: (listener: (event: LiveActivityPushTokenEvent) => void) => { remove: () => void };
    getPushToken?: () => Promise<string | null>;
}>;

export type LiveActivityPushTokenSubscription = Readonly<{
    remove: () => void;
}>;

const DEFAULT_LIVE_ACTIVITY_APNS_ENVIRONMENT: LiveActivityRemoteClientMetadata['environment'] = 'sandbox';

type LiveActivityRemotePolicy = Pick<ReturnType<typeof accountSettingsParse>['attentionDeliveryPolicyV1'], 'liveActivityRemoteUpdates' | 'privacy'>;
type LiveActivityDeviceOverrides = ReturnType<typeof AttentionDeviceOverridesV1Schema.parse>['liveActivities'];

// Account and device settings revisions are immutable objects. Reuse their
// parsed Live Activity remote-update slices across reconciliations.
const liveActivityRemotePolicyByAccountSettings = new WeakMap<object, LiveActivityRemotePolicy>();
const liveActivityDeviceOverridesByRaw = new WeakMap<object, LiveActivityDeviceOverrides>();

function readLiveActivityRemotePolicy(accountSettings: ExactHomeAccountSettings): LiveActivityRemotePolicy {
    const cached = liveActivityRemotePolicyByAccountSettings.get(accountSettings);
    if (cached) return cached;
    const { liveActivityRemoteUpdates, privacy } = accountSettingsParse(accountSettings).attentionDeliveryPolicyV1;
    const parsed = { liveActivityRemoteUpdates, privacy };
    liveActivityRemotePolicyByAccountSettings.set(accountSettings, parsed);
    return parsed;
}

function readLiveActivityDeviceOverrides(rawOverrides: unknown): LiveActivityDeviceOverrides {
    if (rawOverrides && typeof rawOverrides === 'object') {
        const cached = liveActivityDeviceOverridesByRaw.get(rawOverrides);
        if (cached) return cached;
        const parsed = AttentionDeviceOverridesV1Schema.parse(rawOverrides).liveActivities;
        liveActivityDeviceOverridesByRaw.set(rawOverrides, parsed);
        return parsed;
    }
    return AttentionDeviceOverridesV1Schema.parse(rawOverrides).liveActivities;
}

function isLiveActivityRemoteTransportMode(
    mode: LiveActivityRemoteUpdateMode,
): mode is LiveActivityRemoteTransportMode {
    return mode === 'hosted_happier_relay'
        || mode === 'direct_apns'
        || mode === 'background_wake_best_effort';
}

function resolveServerRemoteUpdateDiagnostics(params: Readonly<{
    snapshot: LiveActivitySnapshot;
    serverFeaturesSnapshot: ServerFeaturesMainSelectionSnapshot;
}>): LiveActivityRemoteUpdateCapabilityDiagnostics {
    const serverSnapshot = params.snapshot.serverId
        ? params.serverFeaturesSnapshot.snapshotsByServerId[params.snapshot.serverId]
        : null;
    if (serverSnapshot?.status !== 'ready') {
        return DEFAULT_LIVE_ACTIVITY_REMOTE_UPDATE_CAPABILITY_DIAGNOSTICS;
    }
    return serverSnapshot.features.capabilities.liveActivities.remoteUpdates;
}

/**
 * Remote enrollment is planned with the Account policy of the Home the snapshot
 * belongs to. A Home whose Account settings this device cannot resolve enrolls
 * nothing rather than borrowing whichever Home happens to be active.
 */
export function resolveLiveActivityRemoteRegistrationPlan(params: Readonly<{
    snapshot: LiveActivitySnapshot;
    accountSettings: ExactHomeAccountSettings | null;
    localSettings: Pick<LocalSettings, 'attentionDeviceOverridesV1'>;
    serverFeaturesSnapshot: ServerFeaturesMainSelectionSnapshot;
}>): LiveActivityRemoteRegistrationPlan {
    if (!params.accountSettings) {
        return { mode: 'disabled', status: 'disabled', reasons: [] };
    }
    const { liveActivityRemoteUpdates: remotePolicy, privacy } = readLiveActivityRemotePolicy(params.accountSettings);
    const deviceLiveActivityOverrides = readLiveActivityDeviceOverrides(
        params.localSettings.attentionDeviceOverridesV1,
    );

    if (!remotePolicy.enabled || !deviceLiveActivityOverrides.registerRemoteUpdateTargets) {
        return { mode: 'disabled', status: 'disabled', reasons: [] };
    }
    if (deviceLiveActivityOverrides.remoteUpdateModeOverride === 'disabled') {
        return { mode: 'disabled', status: 'disabled', reasons: [] };
    }
    if (deviceLiveActivityOverrides.remoteUpdateModeOverride === 'local_only') {
        return { mode: 'local_only', status: 'local_only', reasons: [] };
    }

    const diagnostics = resolveServerRemoteUpdateDiagnostics({
        snapshot: params.snapshot,
        serverFeaturesSnapshot: params.serverFeaturesSnapshot,
    });
    const resolution = resolveLiveActivityRemoteUpdateMode({
        preferredMode: remotePolicy.preferredMode,
        diagnostics,
        encryptedContentOnly: privacy.encryptedContentOnly,
        allowFallback: remotePolicy.allowBackgroundWakeFallback
            || deviceLiveActivityOverrides.allowBackgroundWakeFallback,
    });
    if (resolution.mode === 'disabled') {
        return { mode: 'disabled', status: 'disabled', reasons: [] };
    }
    if (resolution.mode === 'local_only') {
        const unavailableReasons = isLiveActivityRemoteTransportMode(remotePolicy.preferredMode)
            ? diagnostics.modes[remotePolicy.preferredMode].reasons
            : [];
        return { mode: 'local_only', status: 'local_only', reasons: unavailableReasons };
    }

    const modeDiagnostics = diagnostics.modes[resolution.mode];
    return {
        mode: resolution.mode,
        status: modeDiagnostics.available ? 'remote_available' : 'blocked',
        reasons: modeDiagnostics.reasons,
    };
}

function resolveLiveActivityApnsEnvironment(): LiveActivityRemoteClientMetadata['environment'] {
    const extra = Constants.expoConfig?.extra as Readonly<{
        app?: Readonly<{ happierLiveActivityApnsEnvironment?: unknown }>;
        happierLiveActivityApnsEnvironment?: unknown;
    }> | undefined;
    const configured = String(
        process.env.EXPO_PUBLIC_HAPPIER_IOS_APNS_ENVIRONMENT
            ?? extra?.app?.happierLiveActivityApnsEnvironment
            ?? extra?.happierLiveActivityApnsEnvironment
            ?? '',
    ).trim().toLowerCase();
    if (configured === 'production') return 'production';
    if (configured === 'sandbox') return 'sandbox';
    return DEFAULT_LIVE_ACTIVITY_APNS_ENVIRONMENT;
}

function resolveLiveActivityRemoteClientMetadata(): LiveActivityRemoteClientMetadata {
    const constantsWithInstallation = Constants as typeof Constants & Readonly<{ installationId?: string | null }>;
    return {
        deviceId: constantsWithInstallation.installationId ?? null,
        bundleId: Constants.expoConfig?.ios?.bundleIdentifier ?? null,
        environment: resolveLiveActivityApnsEnvironment(),
    };
}

export function removeLiveActivityPushTokenSubscription(
    subscriptions: Map<string, LiveActivityPushTokenSubscription>,
    activityKey: string,
): void {
    const subscription = subscriptions.get(activityKey);
    if (!subscription) return;
    subscription.remove();
    subscriptions.delete(activityKey);
}

export async function markLiveActivityRemoteTargetEnded(params: Readonly<{
    registry: ReturnType<typeof createLiveActivityRemoteTargetRegistry>;
    activityInstanceKey: string;
    serverId: string | null | undefined;
}>): Promise<void> {
    await params.registry.markEnded({
        activityInstanceKey: params.activityInstanceKey,
        markTargetEnded: (targetId) => markLiveActivityTargetEnded(targetId, {
            serverId: params.serverId ?? undefined,
        }),
    });
}

function markLiveActivityRemoteTargetEndedBestEffort(params: Readonly<{
    registry: ReturnType<typeof createLiveActivityRemoteTargetRegistry>;
    activityInstanceKey: string;
    serverId: string | null | undefined;
}>): void {
    void markLiveActivityRemoteTargetEnded(params).catch(() => undefined);
}

function retryPendingLiveActivityRemoteTargetEndsBestEffort(params: Readonly<{
    registry: ReturnType<typeof createLiveActivityRemoteTargetRegistry>;
    activityInstanceKey: string;
}>): void {
    void params.registry.retryPendingEnds({
        activityInstanceKey: params.activityInstanceKey,
        markTargetEnded: (targetId, serverId) => markLiveActivityTargetEnded(targetId, {
            ...(serverId ? { serverId } : {}),
        }),
    }).catch(() => undefined);
}

function rememberRegisteredRemoteTarget(
    registry: ReturnType<typeof createLiveActivityRemoteTargetRegistry>,
    result: Awaited<ReturnType<typeof registerLiveActivityRemoteTargetFromTokenEvent>>,
    snapshot: LiveActivitySnapshot,
    metadata?: Readonly<{ activityId?: string; expoPushToken?: string }>,
): void {
    if (result.status !== 'registered') return;
    registry.remember({
        activityInstanceKey: result.activityInstanceKey,
        targetId: result.targetId,
        mode: result.mode,
        serverId: snapshot.serverId,
        ...metadata,
        previewCeiling: snapshot.previewCeiling,
    });
}

async function registerLiveActivityRemoteTargetEvent(params: Readonly<{
    snapshot: LiveActivitySnapshot;
    event: LiveActivityPushTokenEvent;
    plan: LiveActivityRemoteRegistrationPlan;
    pushSupport: ReturnType<typeof resolveCurrentLiveActivityPushSupport>;
    remoteTargetRegistry: ReturnType<typeof createLiveActivityRemoteTargetRegistry>;
}>): Promise<void> {
    const result = await registerLiveActivityRemoteTargetFromTokenEvent({
        snapshot: params.snapshot,
        event: params.event,
        registrationPlan: params.plan,
        pushSupport: params.pushSupport,
        clientMetadata: resolveLiveActivityRemoteClientMetadata(),
        registerTarget: registerLiveActivityTarget,
    });

    rememberRegisteredRemoteTarget(params.remoteTargetRegistry, result, params.snapshot, { activityId: params.event.activityId });
    if (result.status === 'registered') {
        retryPendingLiveActivityRemoteTargetEndsBestEffort({
            registry: params.remoteTargetRegistry,
            activityInstanceKey: params.snapshot.activityInstanceKey,
        });
    }
}

function registerCurrentLiveActivityPushToken(params: Readonly<{
    handle: LiveActivityHandleWithRemoteTargetSupport;
    snapshot: LiveActivitySnapshot;
    plan: LiveActivityRemoteRegistrationPlan;
    pushSupport: ReturnType<typeof resolveCurrentLiveActivityPushSupport>;
    remoteTargetRegistry: ReturnType<typeof createLiveActivityRemoteTargetRegistry>;
}>): void {
    if (typeof params.handle.getPushToken !== 'function') return;
    void (async () => {
        const pushToken = await params.handle.getPushToken?.();
        if (!pushToken) return;
        await registerLiveActivityRemoteTargetEvent({
            snapshot: params.snapshot,
            event: {
                activityId: params.remoteTargetRegistry.getTarget(params.snapshot.activityInstanceKey)?.activityId
                    ?? params.snapshot.activityInstanceKey,
                pushToken,
            },
            plan: params.plan,
            pushSupport: params.pushSupport,
            remoteTargetRegistry: params.remoteTargetRegistry,
        });
    })().catch(() => undefined);
}

export function reconcileLiveActivityRemoteTargetRegistration(params: Readonly<{
    handle: LiveActivityHandleWithRemoteTargetSupport;
    snapshot: LiveActivitySnapshot;
    accountSettings: ExactHomeAccountSettings | null;
    localSettings: Pick<LocalSettings, 'attentionDeviceOverridesV1'>;
    serverFeaturesSnapshot: ServerFeaturesMainSelectionSnapshot;
    pushTokenSubscriptions: Map<string, LiveActivityPushTokenSubscription>;
    remoteTargetRegistry: ReturnType<typeof createLiveActivityRemoteTargetRegistry>;
    backgroundWakeActivityKey?: string | null;
}>): void {
    const activityKey = params.snapshot.activityInstanceKey;
    // Reconciliation is the incumbent lifecycle/reconnect entry. Retired targets remain in this
    // same registry after transient end failures and are retried without disturbing the current one.
    retryPendingLiveActivityRemoteTargetEndsBestEffort({
        registry: params.remoteTargetRegistry,
        activityInstanceKey: activityKey,
    });
    const plan = resolveLiveActivityRemoteRegistrationPlan({
        snapshot: params.snapshot,
        accountSettings: params.accountSettings,
        localSettings: params.localSettings,
        serverFeaturesSnapshot: params.serverFeaturesSnapshot,
    });
    if (plan.status !== 'remote_available') {
        removeLiveActivityPushTokenSubscription(params.pushTokenSubscriptions, activityKey);
        markLiveActivityRemoteTargetEndedBestEffort({
            registry: params.remoteTargetRegistry,
            activityInstanceKey: activityKey,
            serverId: params.snapshot.serverId,
        });
        return;
    }

    const existingTarget = params.remoteTargetRegistry.getTarget(activityKey);
    if (existingTarget && existingTarget.mode !== plan.mode) {
        removeLiveActivityPushTokenSubscription(params.pushTokenSubscriptions, activityKey);
    }

    if (plan.mode === 'background_wake_best_effort') {
        removeLiveActivityPushTokenSubscription(params.pushTokenSubscriptions, activityKey);
        if (params.backgroundWakeActivityKey !== activityKey || !resolveLiveActivityBackgroundWakeStaticConfigSupported()) {
            markLiveActivityRemoteTargetEndedBestEffort({
                registry: params.remoteTargetRegistry,
                activityInstanceKey: activityKey,
                serverId: params.snapshot.serverId,
            });
            return;
        }
        const expoPushToken = loadLastRegisteredExpoPushToken();
        if (!expoPushToken || (existingTarget?.mode === 'background_wake_best_effort'
            && existingTarget.previewCeiling === params.snapshot.previewCeiling
            && existingTarget.expoPushToken === expoPushToken)) {
            return;
        }

        void (async () => {
            const result = await registerLiveActivityBackgroundWakeTarget({
                snapshot: params.snapshot,
                registrationPlan: plan,
                clientMetadata: resolveLiveActivityRemoteClientMetadata(),
                expoPushToken,
                registerTarget: registerLiveActivityTarget,
            });
            rememberRegisteredRemoteTarget(params.remoteTargetRegistry, result, params.snapshot, { expoPushToken });
            retryPendingLiveActivityRemoteTargetEndsBestEffort({
                registry: params.remoteTargetRegistry,
                activityInstanceKey: activityKey,
            });
        })().catch(() => undefined);
        return;
    }

    const tokenApisAvailable = typeof params.handle.addPushTokenListener === 'function';
    const pushSupport = resolveCurrentLiveActivityPushSupport({ tokenApisAvailable });
    if (!pushSupport.canRegisterRemoteTargets || !params.handle.addPushTokenListener) {
        removeLiveActivityPushTokenSubscription(params.pushTokenSubscriptions, activityKey);
        if (existingTarget?.mode === plan.mode) {
            return;
        }
        markLiveActivityRemoteTargetEndedBestEffort({
            registry: params.remoteTargetRegistry,
            activityInstanceKey: activityKey,
            serverId: params.snapshot.serverId,
        });
        return;
    }
    const existingSubscription = params.pushTokenSubscriptions.get(activityKey);
    if (existingSubscription) {
        if (existingTarget?.previewCeiling === params.snapshot.previewCeiling) return;
        removeLiveActivityPushTokenSubscription(params.pushTokenSubscriptions, activityKey);
    }

    let subscription: LiveActivityPushTokenSubscription;
    try {
        subscription = params.handle.addPushTokenListener((event) => {
            void registerLiveActivityRemoteTargetEvent({
                snapshot: params.snapshot,
                event,
                plan,
                pushSupport,
                remoteTargetRegistry: params.remoteTargetRegistry,
            }).catch(() => undefined);
        });
    } catch {
        return;
    }
    params.pushTokenSubscriptions.set(activityKey, subscription);
    registerCurrentLiveActivityPushToken({
        handle: params.handle,
        snapshot: params.snapshot,
        plan,
        pushSupport,
        remoteTargetRegistry: params.remoteTargetRegistry,
    });
}
