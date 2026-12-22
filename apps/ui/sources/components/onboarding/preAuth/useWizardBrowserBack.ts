import * as React from 'react';
import { Platform } from 'react-native';

import { bindWizardBrowserBack } from '@/components/appShell/workspace/workspaceBrowserHistory';
import { readBrowserHistoryIndex } from '@/utils/navigation/browserHistoryNavigation';

import type { WizardStepId } from '../state/wizardTypes';

type WizardBackEntry = Readonly<{ index: number; href: string }>;

/** The native entry invokes the same Back as the wizard chrome, without a second step history. */
export function useWizardBrowserBack(
    enabled: boolean,
    step: WizardStepId,
    onBack: (() => void | Promise<void>) | undefined,
): void {
    const entry = React.useRef<WizardBackEntry | null>(null);
    const visitedWelcome = React.useRef(false);
    const back = React.useRef(onBack);
    const active = enabled && Platform.OS === 'web' && typeof window !== 'undefined'
        && window.history != null && typeof window.addEventListener === 'function';

    React.useLayoutEffect(() => { back.current = onBack; }, [onBack]);
    React.useLayoutEffect(() => {
        if (!active) return;
        return bindWizardBrowserBack((from, to) => {
            const admitted = entry.current;
            if (!admitted || from !== admitted.index + 1 || to !== admitted.index
                || window.location.href !== admitted.href) return false;
            entry.current = null;
            void back.current?.();
            return true;
        });
    }, [active]);
    React.useLayoutEffect(() => {
        if (!active) return;

        const { history, location } = window;
        const index = readBrowserHistoryIndex(history);
        if (index === undefined) return;
        const admitted = entry.current;
        const atWizardEntry = admitted && index === admitted.index + 1 && location.href === admitted.href;
        if (step === 'welcome') {
            visitedWelcome.current = true;
            if (atWizardEntry) history.back();
            else entry.current = null;
            return;
        }
        if (!onBack || !visitedWelcome.current || atWizardEntry) return;
        entry.current = { index, href: location.href };
        // Same address: Expo continues owning the route, while Back belongs to the shown workflow.
        history.pushState(history.state, '');
    }, [active, onBack, step]);
}
