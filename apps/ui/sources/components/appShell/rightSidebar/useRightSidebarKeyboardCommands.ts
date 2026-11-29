import * as React from 'react';
import { useDestinationFocusSignal } from '@/components/appShell/workspace/destinationInstanceContext';
import { sessionPanelKeyboardCommands } from '@/keyboard/commands';
import { useKeyboardShortcutHandlers } from '@/keyboard/KeyboardShortcutProvider';
import type { KeyboardShortcutHandlers } from '@/keyboard/runtime';

/** Admitted destinations lend keyboard entry points to their existing selection owner. */
export function useRightSidebarKeyboardCommands(
    tabs: readonly Readonly<{ id: string; disabledReason?: string | null }>[],
    select: (id: string) => unknown,
    enabled = true,
): void {
    const focus = useDestinationFocusSignal();
    useKeyboardShortcutHandlers(React.useMemo<KeyboardShortcutHandlers>(() => enabled ? Object.fromEntries(
        sessionPanelKeyboardCommands
            .filter(command => tabs.some(tab => tab.id === command.tabId && !tab.disabledReason))
            .map(command => [command.id, () => { void select(command.tabId); }]),
    ) : {}, [tabs, select, enabled]), focus);
}
