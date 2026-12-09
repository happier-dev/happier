import * as React from 'react';
import {
    getCachedDesktopWindowChromePolicy,
    getDesktopWindowChromePolicy,
    subscribeDesktopWindowChromePolicy,
    type DesktopWindowChromePolicy,
} from '@/utils/platform/desktopWindowBridge';

const DISABLED_POLICY: DesktopWindowChromePolicy = { strategy: 'none' };

/** Observes the native owner; this is a projection, never a persisted UI preference. */
export function useDesktopWindowChromePolicy(enabled = true): DesktopWindowChromePolicy {
    const [policy, setPolicy] = React.useState<DesktopWindowChromePolicy>(() => (
        enabled ? (getCachedDesktopWindowChromePolicy() ?? DISABLED_POLICY) : DISABLED_POLICY
    ));
    React.useEffect(() => {
        if (!enabled) return;
        let active = true;
        let changed = false;
        const unsubscribe = subscribeDesktopWindowChromePolicy((next) => {
            changed = true;
            setPolicy(next);
        });
        const cached = getCachedDesktopWindowChromePolicy();
        if (cached) {
            setPolicy(cached);
        } else {
            void getDesktopWindowChromePolicy().then((initial) => {
                // A slow initial read cannot replace a newer user-initiated change.
                if (active && !changed) setPolicy(initial);
            });
        }
        return () => { active = false; unsubscribe(); };
    }, [enabled]);
    return policy;
}
