import { HAPPIER_FOCUS_LIVE_ACTIVITY_NAME } from '@happier-dev/protocol/activity/live/remoteUpdates';
import { requireOptionalNativeModule } from 'expo-modules-core';

import { parseActivitySurfaceSessionTarget } from '@/activity/actions/activitySurfaceTargets';

import { buildHappierFocusLiveActivityIdentity, buildLiveActivityInstanceKey } from '../liveActivities/liveActivityIdentity';

function readNativeLiveActivitySessionTarget(): string | null {
    const bridge = requireOptionalNativeModule<{
        readLiveActivitySessionTarget?: (activityName: string) => string | null;
    }>('HappierLiveActivityAuthorization');
    return bridge?.readLiveActivitySessionTarget?.(HAPPIER_FOCUS_LIVE_ACTIVITY_NAME) ?? null;
}

export function readLiveActivityBackgroundWakeActivityKey(
    readNativeSessionTarget = readNativeLiveActivitySessionTarget,
): string | null {
    const target = readNativeSessionTarget();
    const session = target ? parseActivitySurfaceSessionTarget(target) : null;
    return session && buildLiveActivityInstanceKey(buildHappierFocusLiveActivityIdentity(session));
}
