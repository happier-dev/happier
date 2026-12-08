import * as React from 'react';
import {
    getDesktopWindowChromePolicy,
    getDesktopWindowChromePolicySnapshot,
    subscribeDesktopWindowChromePolicy,
} from '@/utils/platform/desktopWindowBridge';

const getDisabledPolicy = () => getDesktopWindowChromePolicySnapshot(false);
const subscribeDisabled = () => () => {};

/** Observes the native owner; this is a projection, never a persisted UI preference. */
export function useDesktopWindowChromePolicy(enabled = true): ReturnType<typeof getDesktopWindowChromePolicySnapshot> {
    const policy = React.useSyncExternalStore(
        enabled ? subscribeDesktopWindowChromePolicy : subscribeDisabled,
        enabled ? getDesktopWindowChromePolicySnapshot : getDisabledPolicy,
        getDisabledPolicy,
    );
    React.useEffect(() => {
        if (enabled) void getDesktopWindowChromePolicy();
    }, [enabled]);
    return policy;
}
