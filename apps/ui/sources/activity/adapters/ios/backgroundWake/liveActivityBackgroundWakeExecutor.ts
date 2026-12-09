import { HAPPIER_FOCUS_LIVE_ACTIVITY_NAME } from '@happier-dev/protocol/activity/live/remoteUpdates';
import { requireOptionalNativeModule } from 'expo-modules-core';

import { parseActivitySurfaceSessionTarget } from '@/activity/actions/activitySurfaceTargets';

import type { LiveActivitySnapshot } from '../liveActivities/buildLiveActivitySnapshots';
import { buildHappierFocusLiveActivityIdentity, buildLiveActivityInstanceKey } from '../liveActivities/liveActivityIdentity';
import {
    resolveLiveActivityBackgroundWakePayloadActivityInstanceKey,
    resolveLiveActivityBackgroundWakePayloadApplication,
} from './applyLiveActivityBackgroundWakePayload';
import type {
    LiveActivityBackgroundWakeStateStore,
    LiveActivityBackgroundWakeTaskApplicationResult,
    LiveActivityFactory,
} from './defineLiveActivityBackgroundWakeTask';

function readTaskPayload(raw: unknown): unknown {
    if (!raw || typeof raw !== 'object') return raw;
    const record = raw as Readonly<Record<string, unknown>>;
    if (typeof record.dataString === 'string') {
        try {
            return JSON.parse(record.dataString);
        } catch {
            return null;
        }
    }
    if (record.type === 'happier.liveActivityRemoteUpdate.v1') return record;
    const nestedData = record.data;
    if (nestedData && typeof nestedData === 'object') {
        return readTaskPayload(nestedData);
    }
    return raw;
}

function readNativeLiveActivitySessionTarget(): string | null {
    const bridge = requireOptionalNativeModule<{
        readLiveActivitySessionTarget?: (activityName: string) => string | null;
    }>('HappierLiveActivityAuthorization');
    return bridge?.readLiveActivitySessionTarget?.(HAPPIER_FOCUS_LIVE_ACTIVITY_NAME) ?? null;
}

export async function executeLiveActivityBackgroundWakeTaskPayload(params: Readonly<{
    payload: unknown;
    stateStore: LiveActivityBackgroundWakeStateStore;
    liveActivityFactory?: LiveActivityFactory;
    readNativeSessionTarget?: () => string | null;
}>): Promise<LiveActivityBackgroundWakeTaskApplicationResult> {
    const payload = readTaskPayload(params.payload);
    const stateStore = params.stateStore;
    const activityInstanceKey = resolveLiveActivityBackgroundWakePayloadActivityInstanceKey(payload);
    const current = activityInstanceKey ? stateStore.read(activityInstanceKey) : null;
    if (activityInstanceKey && !current) {
        return { action: 'ignore', reason: 'activity_state_not_found' };
    }
    const result = resolveLiveActivityBackgroundWakePayloadApplication({ payload, current });
    if (result.action === 'ignore') return result;

    const liveActivityFactory = params.liveActivityFactory
        ?? (await import('../runtime/iosActivityWidgetModules')).HappierFocusLiveActivity;
    const instances = liveActivityFactory.getInstances();
    if (instances.length === 0) {
        return { action: 'ignore', reason: 'activity_not_found' };
    }
    if (instances.length > 1) {
        return { action: 'ignore', reason: 'ambiguous_activity_instances' };
    }
    const instance = instances[0];
    const nativeTarget = (params.readNativeSessionTarget ?? readNativeLiveActivitySessionTarget)();
    const nativeSession = nativeTarget ? parseActivitySurfaceSessionTarget(nativeTarget) : null;
    const nativeKey = nativeSession && buildLiveActivityInstanceKey(buildHappierFocusLiveActivityIdentity(nativeSession));
    if (nativeKey !== activityInstanceKey) return { action: 'ignore', reason: 'activity_mismatch' };

    if (result.action === 'apply_end') {
        await instance.end('immediate', undefined, new Date());
        stateStore.forget(result.activityInstanceKey);
        return result;
    }

    await instance.update(result.snapshot as LiveActivitySnapshot, new Date(result.snapshot.staleAt));
    stateStore.rememberSnapshot(result.snapshot as LiveActivitySnapshot, result.snapshotFingerprint);
    return result;
}
