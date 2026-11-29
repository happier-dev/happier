/** Shared focus destinations for shortcut discovery, preference declarations and dispatch. */
export const PANE_FOCUS_KEYBOARD_COMMAND_METADATA = [
    { id: 'panes.focus.rail', region: 'rail', titleKey: 'settingsKeyboard.commands.panesFocusRail', title: 'Focus left rail' },
    { id: 'panes.focus.navigation', region: 'sessionList', titleKey: 'settingsKeyboard.commands.panesFocusNavigation', title: 'Focus session list' },
    { id: 'panes.focus.right', region: 'rightTabs', titleKey: 'settingsKeyboard.commands.panesFocusRight', title: 'Focus right panel tabs' },
    { id: 'panes.focus.main', region: 'main', titleKey: 'settingsKeyboard.commands.panesFocusMain', title: 'Focus main content' },
] as const;
