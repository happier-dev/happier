import * as React from 'react';
import { useKeyboardShortcutHandlers } from '@/keyboard/KeyboardShortcutProvider';

const NO_HANDLERS = Object.freeze({});

export function useSideChatSwitcherShortcut(toggleSwitcher?: () => void): void {
    const handlers = React.useMemo(
        () => (toggleSwitcher ? { 'sideChat.switcher.open': toggleSwitcher } : NO_HANDLERS),
        [toggleSwitcher],
    );
    useKeyboardShortcutHandlers(handlers);
}
