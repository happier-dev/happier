import type { KeyboardCommand, KeyboardCommandId, KeybindingRule } from './types';

export const defaultKeyboardCommands: readonly KeyboardCommand[] = [
    {
        id: 'composer.abortConfirm',
        defaultBindings: [
            { binding: 'Mod+.', allowInEditable: true, platforms: ['web'] },
            { binding: 'Shift+Escape', allowInEditable: true, blockedSurfaces: ['web'] },
        ],
        settingsTitleKey: 'settingsKeyboard.commands.composerAbortConfirm',
    },
    {
        id: 'composer.focus',
        defaultBinding: { binding: 'Mod+I' },
        settingsTitleKey: 'settingsKeyboard.commands.composerFocus',
        when: (context) => !context.isEditableTarget,
    },
    {
        id: 'composer.sendImmediate',
        defaultBinding: { binding: 'Mod+Enter', allowInEditable: true },
        // Preserve the persisted command id and custom bindings for alternate send.
        settingsTitleKey: 'settingsKeyboard.commands.composerSendImmediate',
    },
    {
        id: 'composer.sendPending',
        allowInEditable: true,
        settingsTitleKey: 'settingsKeyboard.commands.composerSendPending',
    },
    {
        id: 'composer.sendInterrupt',
        defaultBinding: { binding: 'Mod+Shift+Enter', allowInEditable: true },
        settingsTitleKey: 'settingsKeyboard.commands.composerSendInterrupt',
    },
    {
        // New-session composer only: sends the other way round from the "After sending" setting. It
        // shares its default key with composer.sendInterrupt, which only a Session composer handles.
        id: 'composer.sendAlternateAfterSend',
        defaultBinding: { binding: 'Mod+Shift+Enter', allowInEditable: true, conflictScope: 'newSessionComposer' },
        settingsTitleKey: 'settingsKeyboard.commands.composerSendAlternateAfterSend',
    },
    {
        id: 'commandPalette.open',
        // Cmd/Ctrl+K works everywhere, including while typing: browsers let a page take it.
        // Alt+K stays on the web but not in text fields, where Option+K types "˚" on macOS.
        defaultBindings: [
            { binding: 'Mod+K', allowInEditable: true },
            { binding: 'Alt+K', platforms: ['web'], allowInEditable: false },
        ],
        settingsTitleKey: 'settingsKeyboard.commands.commandPaletteOpen',
    },
    {
        id: 'mode.cycle',
        defaultBinding: { binding: 'Alt+Shift+M', allowInEditable: true },
        settingsTitleKey: 'settingsKeyboard.commands.modeCycle',
    },
    {
        id: 'permission.cycle',
    },
    {
        id: 'shortcutsHelp.open',
        defaultBinding: { binding: '?' },
        settingsTitleKey: 'settingsKeyboard.commands.shortcutsHelpOpen',
        when: (context) => !context.isEditableTarget,
    },
    {
        id: 'session.new',
        defaultBindings: [
            // Alt+letter types a character on many layouts, so only the Mod chord works while typing.
            { binding: 'Alt+N', platforms: ['web'], allowInEditable: false },
            { binding: 'Mod+Shift+N', blockedSurfaces: ['web'], allowInEditable: true },
        ],
        settingsTitleKey: 'settingsKeyboard.commands.sessionNew',
    },
    {
        id: 'session.mru.next',
        defaultBindings: [
            { binding: 'Alt+PageDown', platforms: ['web'], allowInEditable: true },
            { binding: 'Ctrl+Tab', blockedSurfaces: ['web'], allowInEditable: true },
        ],
        settingsTitleKey: 'settingsKeyboard.commands.sessionMruNext',
    },
    {
        id: 'session.mru.previous',
        defaultBindings: [
            { binding: 'Alt+PageUp', platforms: ['web'], allowInEditable: true },
            { binding: 'Ctrl+Shift+Tab', blockedSurfaces: ['web'], allowInEditable: true },
        ],
        settingsTitleKey: 'settingsKeyboard.commands.sessionMruPrevious',
    },
    {
        id: 'sessions.row.moveUp',
        defaultBinding: { binding: 'Alt+Shift+ArrowUp' },
        settingsTitleKey: 'settingsKeyboard.commands.sessionsRowMoveUp',
        when: (context) => !context.isEditableTarget,
    },
    {
        id: 'sessions.row.moveDown',
        defaultBinding: { binding: 'Alt+Shift+ArrowDown' },
        settingsTitleKey: 'settingsKeyboard.commands.sessionsRowMoveDown',
        when: (context) => !context.isEditableTarget,
    },
    {
        id: 'sessions.row.moveToFolder',
        defaultBinding: { binding: 'Alt+Shift+F' },
        settingsTitleKey: 'settingsKeyboard.commands.sessionsRowMoveToFolder',
        when: (context) => !context.isEditableTarget,
    },
    {
        id: 'sessions.row.moveToWorkspaceRoot',
        defaultBinding: { binding: 'Alt+Shift+R' },
        settingsTitleKey: 'settingsKeyboard.commands.sessionsRowMoveToWorkspaceRoot',
        when: (context) => !context.isEditableTarget,
    },
    {
        id: 'sessions.selection.toggleFocused',
        defaultBinding: { binding: 'Space', platforms: ['web'] },
        settingsTitleKey: 'settingsKeyboard.commands.sessionsSelectionToggleFocused',
        when: (context) => !context.isEditableTarget,
    },
    {
        id: 'sessions.selection.extendUp',
        defaultBinding: { binding: 'Shift+ArrowUp', platforms: ['web'] },
        settingsTitleKey: 'settingsKeyboard.commands.sessionsSelectionExtendUp',
        when: (context) => !context.isEditableTarget,
    },
    {
        id: 'sessions.selection.extendDown',
        defaultBinding: { binding: 'Shift+ArrowDown', platforms: ['web'] },
        settingsTitleKey: 'settingsKeyboard.commands.sessionsSelectionExtendDown',
        when: (context) => !context.isEditableTarget,
    },
    {
        id: 'sessions.selection.selectAll',
        defaultBinding: { binding: 'Mod+A', platforms: ['web'] },
        settingsTitleKey: 'settingsKeyboard.commands.sessionsSelectionSelectAll',
        when: (context) => !context.isEditableTarget,
    },
    {
        id: 'sessions.selection.clear',
        defaultBinding: { binding: 'Escape', platforms: ['web'] },
        settingsTitleKey: 'settingsKeyboard.commands.sessionsSelectionClear',
        when: (context) => !context.isEditableTarget,
    },
    {
        id: 'session.visible.next',
        // Option+ArrowDown moves the caret by paragraph in macOS text fields, so it stays a list-only key there.
        defaultBindings: [
            { binding: 'Alt+ArrowDown', platforms: ['windows', 'linux', 'android'], allowInEditable: true },
            { binding: 'Alt+ArrowDown', platforms: ['macos', 'ios'], allowInEditable: false },
        ],
        settingsTitleKey: 'settingsKeyboard.commands.sessionVisibleNext',
    },
    {
        id: 'session.visible.previous',
        // Option+ArrowUp moves the caret by paragraph in macOS text fields, so it stays a list-only key there.
        defaultBindings: [
            { binding: 'Alt+ArrowUp', platforms: ['windows', 'linux', 'android'], allowInEditable: true },
            { binding: 'Alt+ArrowUp', platforms: ['macos', 'ios'], allowInEditable: false },
        ],
        settingsTitleKey: 'settingsKeyboard.commands.sessionVisiblePrevious',
    },
    {
        id: 'settings.open',
        settingsTitleKey: 'settingsKeyboard.commands.settingsOpen',
    },
    {
        id: 'transcript.message.next',
    },
    {
        id: 'transcript.message.previous',
    },
    {
        id: 'transcript.selection.cancel',
        defaultBinding: { binding: 'Escape' },
        when: (context) => !context.isEditableTarget,
    },
    {
        id: 'transcript.selection.copy',
        defaultBinding: { binding: 'Alt+Shift+C' },
        when: (context) => !context.isEditableTarget,
    },
    {
        id: 'transcript.selection.selectAll',
        defaultBinding: { binding: 'Alt+Shift+A' },
        when: (context) => !context.isEditableTarget,
    },
    {
        id: 'transcript.selection.sendToSession',
        defaultBinding: { binding: 'Alt+Shift+S' },
        when: (context) => !context.isEditableTarget,
    },
    {
        id: 'transcript.scroll.bottom',
        defaultBinding: { binding: 'End' },
        settingsTitleKey: 'settingsKeyboard.commands.transcriptScrollBottom',
        when: (context) => !context.isEditableTarget,
    },
    {
        id: 'transcript.scroll.pageDown',
        defaultBinding: { binding: 'PageDown' },
        settingsTitleKey: 'settingsKeyboard.commands.transcriptScrollPageDown',
        when: (context) => !context.isEditableTarget,
    },
    {
        id: 'transcript.scroll.pageUp',
        defaultBinding: { binding: 'PageUp' },
        settingsTitleKey: 'settingsKeyboard.commands.transcriptScrollPageUp',
        when: (context) => !context.isEditableTarget,
    },
    {
        id: 'transcript.scroll.top',
        defaultBinding: { binding: 'Home' },
        settingsTitleKey: 'settingsKeyboard.commands.transcriptScrollTop',
        when: (context) => !context.isEditableTarget,
    },
];

export function getDefaultKeybinding(commandId: KeyboardCommandId): KeybindingRule | undefined {
    const command = defaultKeyboardCommands.find((entry) => entry.id === commandId);
    return command?.defaultBindings?.[0] ?? command?.defaultBinding;
}
