import * as React from 'react';

import { useCurrentUiContextMountedCommand } from '@/components/appShell/currentUiContext/CurrentUiContextCommands';
import { useCurrentUiContextMountEligibility } from '@/components/appShell/currentUiContext/CurrentUiContextProvider';
import type { CurrentUiContextRevealTarget } from '@/components/appShell/currentUiContext/currentUiContextModel';
import { RevealOverlay, useSettingReveal } from '@/components/settings/shell/SettingRow';
import { t, usePreferredLanguage } from '@/text';
import { redactVoicePathLikeString } from '@/voice/shared/redactVoicePathLikeData';

/**
 * The open terminal as a reveal target of the current screen: Voice and agents read which terminal is on
 * screen and can point at it. Pointing marks the terminal; it never focuses its input or types into it.
 */
export function useSessionTerminalReveal(input: Readonly<{ title: string; focused?: boolean }>) {
    usePreferredLanguage();
    const eligible = useCurrentUiContextMountEligibility();
    const [revealCount, setRevealCount] = React.useState(0);
    const { hostRef, highlight } = useSettingReveal(false, 0, revealCount);
    const target = React.useMemo<CurrentUiContextRevealTarget>(() => ({
        kind: 'hostReveal',
        reveal: () => setRevealCount(count => count + 1),
    }), []);
    const kind = t('settings.terminal');
    // A shell names its tab after its folder or command; paths stay on this device.
    const name = redactVoicePathLikeString(input.title);
    useCurrentUiContextMountedCommand(eligible && input.focused !== false ? target : null,
        name === kind ? kind : `${kind} · ${name}`);
    return {
        revealHostRef: hostRef,
        revealMark: revealCount > 0 ? <RevealOverlay highlight={highlight} testID="session-terminal-reveal" /> : null,
    };
}
