import * as React from 'react';
import { Platform } from 'react-native';

import { bindWizardBrowserBack } from '@/components/appShell/workspace/workspaceBrowserHistory';

/** The native entry invokes the same Back as the wizard chrome, without a second step history. */
export function useWizardBrowserBack(
    enabled: boolean,
    step: string,
    isWelcome: boolean,
    onBack: (() => 'step' | 'parent') | undefined,
    locked: boolean,
): void {
    const entry = React.useRef<ReturnType<typeof bindWizardBrowserBack> | null>(null);
    const visitedWelcome = React.useRef(false);
    const back = React.useRef({ onBack, locked });
    const active = enabled && Platform.OS === 'web' && typeof window !== 'undefined'
        && window.history != null && typeof window.addEventListener === 'function';

    React.useLayoutEffect(() => { back.current = { onBack, locked }; }, [onBack, locked]);
    React.useLayoutEffect(() => {
        if (!active) return;
        const binding = bindWizardBrowserBack(() => {
            const { onBack, locked } = back.current;
            if (locked || onBack?.() === 'step') binding.arm();
        });
        entry.current = binding;
        return () => {
            entry.current = null;
            binding.release();
        };
    }, [active]);
    React.useLayoutEffect(() => {
        if (!active) return;
        if (isWelcome) {
            visitedWelcome.current = true;
            entry.current?.close();
        } else if (locked || (onBack && visitedWelcome.current)) {
            entry.current?.arm();
        }
    }, [active, step, isWelcome, onBack, locked]);
}
