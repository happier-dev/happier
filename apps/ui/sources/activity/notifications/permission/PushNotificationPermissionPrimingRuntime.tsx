import * as React from 'react';
import { TextInput } from 'react-native';

import { isExpoPushNotificationChannelEnabled } from '@happier-dev/protocol/account/settings/accountSettings';

import { useStepOpenOverApp } from '@/components/appShell/runtime/useStepOpenOverApp';
import { useCurrentRoutePathnameSelector } from '@/components/appShell/workspace/currentRouteLocation';
import { isHomePathname } from '@/components/appShell/workspace/workspaceRoutes';
import { useKeyboardOpen } from '@/hooks/ui/useKeyboardHeight';
import { useIsDataReady, useSettingsSelector } from '@/sync/domains/state/storage';
import { useStorage } from '@/sync/domains/state/storageStore';
import { sync } from '@/sync/sync';
import { fireAndForget } from '@/utils/system/fireAndForget';

import { isPushNotificationRuntimeSupported } from './pushNotificationAccess';
import { runPushNotificationPermissionPriming } from './pushNotificationPermissionPriming';

/**
 * Asks once, with in-app framing, for notification permission.
 *
 * Push-token registration deliberately never prompts, so without this an install whose OS
 * permission was never requested would silently never receive notifications. The priming decision
 * itself is gated (account setting, OS state, and a device-local record of an earlier decline), so
 * a supported host observes Account readiness only until that startup decision is made.
 *
 * It asks only while the person stands on Home or the Session list with nothing open over it and no field in use. A
 * page opened from a link, a pairing or a half-written message keeps the screen; without such a moment in this run,
 * the next start asks.
 */
export function PushNotificationPermissionPrimingRuntime(): React.ReactElement | null {
    const [completed, setCompleted] = React.useState(false);
    if (completed || !isPushNotificationRuntimeSupported()) return null;
    return <PushPermissionReadinessObserver setCompleted={setCompleted} />;
}

function PushPermissionReadinessObserver({ setCompleted }: Readonly<{ setCompleted: (value: boolean) => void }>): null {
    const pushEnabled = useSettingsSelector(isExpoPushNotificationChannelEnabled, [
        'attentionDeliveryPolicyV1', 'notificationsSettingsV1',
    ]);
    const isDataReady = useIsDataReady();
    const hasSettingsSnapshot = useStorage((state) => state.settingsVersion !== null);
    const onHome = useCurrentRoutePathnameSelector(isHomePathname);
    const stepOpen = useStepOpenOverApp();
    const keyboardOpen = useKeyboardOpen();
    const hasRunRef = React.useRef(false);

    React.useEffect(() => {
        if (hasRunRef.current) return;
        // Shell readiness can follow a failed Settings attempt; wait for the Account's known
        // snapshot too. Consume this startup attempt even when push is off: a later Enable owns
        // its explicit permission Action and must not also trigger this automatic prompt.
        if (!isDataReady || !hasSettingsSnapshot) return;
        if (pushEnabled && (!onHome || stepOpen || keyboardOpen || TextInput.State?.currentlyFocusedInput?.())) return;
        hasRunRef.current = true;
        setCompleted(true);
        if (!pushEnabled) return;

        fireAndForget(
            runPushNotificationPermissionPriming({
                pushEnabled: true,
                trigger: 'automatic',
                onGranted: () => sync.onPushPermissionGranted(),
            }),
            { tag: 'PushNotificationPermissionPrimingRuntime.run' },
        );
    }, [hasSettingsSnapshot, isDataReady, keyboardOpen, onHome, pushEnabled, setCompleted, stepOpen]);

    return null;
}
