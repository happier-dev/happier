import * as React from 'react';
import { Platform } from 'react-native';

import { bindWizardBrowserBack } from '@/components/appShell/workspace/workspaceBrowserHistory';

import type { WizardStepId } from '../state/wizardTypes';

/** The native entry invokes the same Back as the wizard chrome, without a second step history. */
export function useWizardBrowserBack(
    enabled: boolean,
    step: WizardStepId,
    onBack: (() => void | Promise<void>) | undefined,
): void {
    const entry = React.useRef<ReturnType<typeof bindWizardBrowserBack> | null>(null);
    const visitedWelcome = React.useRef(false);
    const back = React.useRef(onBack);
    const active = enabled && Platform.OS === 'web' && typeof window !== 'undefined'
        && window.history != null && typeof window.addEventListener === 'function';

    React.useLayoutEffect(() => { back.current = onBack; }, [onBack]);
    React.useLayoutEffect(() => {
        if (!active) return;
        const binding = bindWizardBrowserBack(() => { void back.current?.(); });
        entry.current = binding;
        return () => {
            entry.current = null;
            binding.release();
        };
    }, [active]);
    React.useLayoutEffect(() => {
        if (!active) return;
        if (step === 'welcome') {
            visitedWelcome.current = true;
            entry.current?.close();
        } else if (onBack && visitedWelcome.current) {
            entry.current?.arm();
        }
    }, [active, onBack, step]);
}
