import type { KeyboardCommand, KeyboardCommandId, KeyboardCommandSettingsTitleKey, KeybindingRule } from './types';
import { canonicalKeyboardCommandId } from './commandAliases';
import { resolveActionTitleKey } from '../text/translations/actionTitleKeys';
import { DERIVED_KEYBOARD_COMMAND_METADATA, readCatalogActionKeyboardCommandMetadata, readSavedWorkflowKeyboardCommandId } from '@happier-dev/protocol/actions/settings/keyboardCommandMetadata';
import { PANE_FOCUS_KEYBOARD_COMMAND_METADATA } from '@happier-dev/protocol/actions/settings/paneFocusKeyboardCommandMetadata';
import { DATABASE_STATEMENT_RUN_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIdsDatabaseV1';
import { formatQualifiedPluginActionId, parseQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { defaultAppDestinationKeyboardCommands, readAppDestinationKeyboardCommand } from './appDestinationCommands';
import { RIGHT_SIDEBAR_DESTINATION_METADATA } from '@happier-dev/protocol/actions/settings/rightSidebarDestinationMetadata';

/** Session panel commands share their destination and title across Settings, palette and tab controls. */
export const sessionPanelKeyboardCommands = RIGHT_SIDEBAR_DESTINATION_METADATA.map(tab => ({
    id: `session.panel.${tab.id}.open` as const,
    tabId: tab.id,
    settingsTitleKey: tab.titleKey,
}));

/** A catalog Action's command reads the Action's own translated title; the spec title is only for an Action without one. */
function readCatalogActionCommandTitle(command: Readonly<{ id: string; titleKey: 'settingsKeyboard.groupApp'; title: string }>): Pick<KeyboardCommand, 'settingsTitleKey' | 'settingsTitle'> {
    const key = resolveActionTitleKey(command.id.slice('action:'.length));
    return key ? { settingsTitleKey: key } : { settingsTitleKey: command.titleKey, settingsTitle: command.title };
}

/** Focus-owned triage commands share discovery between Keyboard settings and Search. */
export const triageKeyboardCommands: readonly KeyboardCommand[] = [
    // The Session list registers its handlers only while it holds the focus, so its row comes before the open Inbox item.
    ...([
        ['settle', 'inbox.work.rows.settle', 'e'],
        ['snooze', 'sessionsList.reminders.title', 'h'],
        ['toggleRead', 'inbox.work.rows.toggleRead', 'u'],
        ['archive', 'sessionInfo.archiveSession', '#'],
        ['open', 'common.open', 'Enter'],
        // Lab side-chats-anywhere switcher:rowmenu: ⌥↵ beside Open's ↵. The code editor's Alt+Enter quick fix is an
        // editable target, which this list never is.
        ['openInSideChat', 'sideChat.openInSideChat', 'Alt+Enter'],
    ] as const).map(([verb, settingsTitleKey, binding]): KeyboardCommand => ({
        id: `sessions.triage.${verb}`, settingsTitleKey,
        defaultBindings: (binding === '#' ? [binding, 'Shift+#'] : [binding]).map(binding => ({ binding, platforms: ['web'], conflictScope: 'sessionListSelection' })),
        when: context => !context.isEditableTarget,
    })),
    ...([
        ['settle', 'inbox.work.rows.settle', 'e'],
        ['snooze', 'sessionsList.reminders.later', 'h'],
        ['read.toggle', 'inbox.work.rows.toggleRead', 'u'],
        ['archive', 'sessionInfo.archiveSession', '#'],
    ] as const).map(([verb, settingsTitleKey, binding]): KeyboardCommand => ({
        id: `inbox.item.${verb}`, settingsTitleKey,
        defaultBindings: (binding === '#' ? [binding, 'Shift+#'] : [binding]).map(binding => ({ binding, conflictScope: 'inbox' })),
        when: context => !context.isEditableTarget && !context.ownsMoveKeys,
    })),
];

export const defaultKeyboardCommands: readonly KeyboardCommand[] = [
    ...PANE_FOCUS_KEYBOARD_COMMAND_METADATA.map(({ id, titleKey }): KeyboardCommand => ({
        id,
        settingsTitleKey: titleKey,
        allowInEditable: true,
        nativeConsumable: true,
    })),
    { id: 'project.script.pick', settingsTitleKey: 'settingsKeyboard.runScript', allowInEditable: true, nativeConsumable: true },
    { id: 'project.script.runLast', settingsTitleKey: 'settingsKeyboard.runLastScript', allowInEditable: true, nativeConsumable: true },
    ...triageKeyboardCommands,
    ...DERIVED_KEYBOARD_COMMAND_METADATA.filter(command => canonicalKeyboardCommandId(command.id) === command.id).map((command): KeyboardCommand => ({
        id: command.id, nativeConsumable: true, allowInEditable: true,
        ...('title' in command ? readCatalogActionCommandTitle(command) : { settingsTitleKey: command.titleKey }),
    })),
    ...sessionPanelKeyboardCommands.map(({ id, settingsTitleKey }): KeyboardCommand => ({ id, settingsTitleKey })),
    { id: 'sessionList.source.toggle', settingsTitleKey: 'settingsKeyboard.commands.sessionListSourceToggle' },
    {
        id: 'sessionList.filter.open',
        settingsTitleKey: 'settingsKeyboard.commands.sessionListFilterOpen',
        defaultBinding: { binding: 'Alt+F', platforms: ['web'], webHost: 'desktop' },
        when: context => !context.isEditableTarget,
    },
    ...([1, 2, 3, 4, 5, 6, 7, 8, 9] as const).map((ordinal): KeyboardCommand => ({
        id: `sessionList.space.select${ordinal}`,
        settingsTitleKey: `settingsKeyboard.commands.sessionListSpaceSelect${ordinal}`,
        defaultBindings: [
            { binding: `Ctrl+${ordinal}`, platforms: ['macos'] },
            { binding: `Alt+${ordinal}`, platforms: ['windows', 'linux'], blockedSurfaces: ['native'], webHost: 'desktop' },
        ],
        when: context => !context.isEditableTarget,
    })),
    {
        id: 'code.goToDefinition',
        settingsTitleKey: 'actionPresentation.titles.code_definition_get',
        defaultBindings: [
            { binding: 'F12', blockedSurfaces: ['web'], allowInEditable: true, nativeConsumable: true },
            { binding: 'F12', platforms: ['web'], webHost: 'desktop', allowInEditable: true, nativeConsumable: true },
            { binding: 'Mod+Alt+Shift+D', platforms: ['web'], webHost: 'browser', allowInEditable: true },
        ],
    },
    {
        id: 'code.findReferences',
        settingsTitleKey: 'actionPresentation.titles.code_references_list',
        defaultBinding: { binding: 'Shift+F12', allowInEditable: true, nativeConsumable: true },
    },
    { id: 'code.showInfo', settingsTitleKey: 'actionPresentation.titles.code_hover_get', allowInEditable: true },
    ...([
        ['code.goToTypeDefinition', 'goToTypeDefinition', 'Mod+F12'],
        ['code.goToImplementation', 'goToImplementation', 'Mod+Shift+F12'],
        ['code.peekReferences', 'peekReferences', 'Alt+F12'],
        ['code.suggest', 'suggest', 'Mod+Space'],
        ['code.signatureHelp', 'signatureHelp', 'Mod+Shift+Space'],
        ['code.format', 'formatDocument', 'Alt+Shift+F'],
        ['code.expandSelection', 'expandSelection', 'Alt+Shift+ArrowRight'],
        ['code.shrinkSelection', 'shrinkSelection', 'Alt+Shift+ArrowLeft'],
    ] as const).map(([id, title, binding]): KeyboardCommand => ({ id, settingsTitleKey: `files.pane.menu.${title}`,
        defaultBinding: { binding, allowInEditable: true, nativeConsumable: true } })),
    { id: 'code.formatSelection', settingsTitleKey: 'files.pane.menu.formatSelection' },
    { id: 'code.organizeImports', settingsTitleKey: 'files.pane.menu.organizeImports' },
    {
        id: 'code.problem.next',
        settingsTitleKey: 'settingsKeyboard.commands.codeProblemNext',
        defaultBinding: { binding: 'F8', allowInEditable: true, nativeConsumable: true },
    },
    {
        id: 'code.problem.previous',
        settingsTitleKey: 'settingsKeyboard.commands.codeProblemPrevious',
        defaultBinding: { binding: 'Shift+F8', allowInEditable: true, nativeConsumable: true },
    },
    {
        id: 'code.showProblems',
        settingsTitleKey: 'actionPresentation.titles.code_diagnostics_list',
        defaultBindings: [
            { binding: 'Mod+Shift+M', blockedSurfaces: ['web'], allowInEditable: true, nativeConsumable: true },
            { binding: 'Mod+Shift+M', platforms: ['web'], webHost: 'desktop', allowInEditable: true, nativeConsumable: true },
            { binding: 'Mod+Alt+Shift+M', platforms: ['web'], webHost: 'browser', allowInEditable: true },
        ],
    },
    { id: 'code.checkProjectProblems', settingsTitleKey: 'files.pane.intelligence.checkWholeProject' },
    { id: 'code.restart', settingsTitleKey: 'actionPresentation.titles.code_restart' },
    {
        id: 'code.rename',
        settingsTitleKey: 'files.pane.menu.renameSymbol',
        defaultBinding: { binding: 'F2', allowInEditable: true, nativeConsumable: true },
    },
    {
        id: 'code.quickFix',
        settingsTitleKey: 'files.pane.menu.quickFix',
        defaultBinding: { binding: 'Alt+Enter', allowInEditable: true, nativeConsumable: true },
    },
    ...([
        ['media.previous', 'mediaPrevious', 'ArrowLeft'],
        ['media.next', 'mediaNext', 'ArrowRight'],
        // The numeric keypad's + and − zoom too.
        ['media.zoomIn', 'mediaZoomIn', 'Shift+=', 'NumpadAdd'],
        ['media.zoomOut', 'mediaZoomOut', '-', 'NumpadSubtract'],
        ['media.fit', 'mediaFit', '0'],
        ['media.actualSize', 'mediaActualSize', '1'],
        ['media.playPause', 'mediaPlayPause', 'Space'],
        ['media.annotate', 'mediaAnnotate', 'e'],
    ] as const).map(([id, title, ...bindings]): KeyboardCommand => ({
        id, settingsTitleKey: `settingsKeyboard.commands.${title}`,
        ...(id === 'media.annotate' ? { singleKeyScope: 'focused' as const } : {}),
        defaultBindings: bindings
            .map(binding => ({ binding, conflictScope: 'mediaStage', nativeConsumable: true })),
        when: context => !context.isEditableTarget,
    })),
    {
        id: 'screenCapture.chooseSession',
        singleKeyScope: 'focused',
        settingsTitleKey: 'screenCapture.window.chooseSession',
        // The Capture window lives only in the desktop app, where no browser owns ⌘K (MIS §2), so the default is the desktop host's.
        defaultBinding: { binding: 'Mod+K', webHost: 'desktop', allowInEditable: true, conflictScope: 'captureWindow', nativeConsumable: true },
    },
    {
        id: 'screenCapture.recording.playPause',
        singleKeyScope: 'focused',
        settingsTitleKey: 'settingsKeyboard.commands.mediaPlayPause',
        defaultBinding: { binding: 'Space', nativeConsumable: true },
        when: context => !context.isEditableTarget,
    },
    {
        id: 'screenCapture.copy',
        singleKeyScope: 'focused',
        settingsTitleKey: 'screenCapture.window.copy',
        defaultBinding: { binding: 'Mod+C', nativeConsumable: true },
        when: context => !context.isEditableTarget,
    },
    ...([
        ['annotation.select', 'annotationSelect', 'v'],
        ['annotation.arrow', 'annotationArrow', 'a'],
        ['annotation.rectangle', 'annotationRectangle', 'r'],
        ['annotation.ellipse', 'annotationEllipse', 'o'],
        ['annotation.freehand', 'annotationFreehand', 'd'],
        ['annotation.highlighter', 'annotationHighlighter', 'h'],
        ['annotation.step', 'annotationStep', 'n'],
        ['annotation.element', 'annotationElement', 'p'],
        ['annotation.crop', 'annotationCrop', 'c'],
        ['annotation.cropApply', 'annotationCrop', 'Enter'],
        ['annotation.text', 'annotationText', 't'],
        ['annotation.blur', 'annotationBlur', 'b'],
        ['annotation.undo', 'annotationUndo', 'Mod+z'],
        ['annotation.redo', 'annotationRedo', 'Mod+Shift+z'],
        ['annotation.delete', 'annotationDelete', 'Delete'],
        ['annotation.duplicate', 'annotationDuplicate', 'Mod+d'],
        ['annotation.nextMark', 'annotationNextMark', 'Tab'],
        ['annotation.previousMark', 'annotationPreviousMark', 'Shift+Tab'],
        ['annotation.nudgeLeft', 'annotationNudge', 'ArrowLeft'],
        ['annotation.nudgeRight', 'annotationNudge', 'ArrowRight'],
        ['annotation.nudgeUp', 'annotationNudge', 'ArrowUp'],
        ['annotation.nudgeDown', 'annotationNudge', 'ArrowDown'],
        ['annotation.nudgeLeftLarge', 'annotationNudge', 'Shift+ArrowLeft'],
        ['annotation.nudgeRightLarge', 'annotationNudge', 'Shift+ArrowRight'],
        ['annotation.nudgeUpLarge', 'annotationNudge', 'Shift+ArrowUp'],
        ['annotation.nudgeDownLarge', 'annotationNudge', 'Shift+ArrowDown'],
    ] as const).map(([id, title, binding]): KeyboardCommand => ({
        id, settingsTitleKey: `settingsKeyboard.commands.${title}`,
        singleKeyScope: 'focused',
        defaultBindings: (id === 'annotation.delete' ? [binding, 'Backspace'] : [binding])
            .flatMap((binding): KeybindingRule[] => id === 'annotation.duplicate' ? [
                { binding, blockedSurfaces: ['web'], conflictScope: 'imageAnnotator', nativeConsumable: true },
                { binding, platforms: ['web'], webHost: 'desktop', conflictScope: 'imageAnnotator', nativeConsumable: true },
                { binding: 'Mod+Alt+d', platforms: ['web'], webHost: 'browser', conflictScope: 'imageAnnotator' },
            ] : [{ binding, conflictScope: 'imageAnnotator', nativeConsumable: true }]),
        when: context => !context.isEditableTarget,
    })),
    { id: 'shell.column.toggle', settingsTitleKey: 'settingsKeyboard.commands.shellColumnToggle', defaultBindings: [
        { binding: 'Mod+B', blockedSurfaces: ['web'], nativeConsumable: true },
        { binding: 'Mod+B', platforms: ['web'], webHost: 'desktop', nativeConsumable: true },
        { binding: 'Alt+B', platforms: ['web'], webHost: 'browser' },
    ], when: context => !context.isEditableTarget },
    { id: 'panes.main.toggle', settingsTitleKey: 'settingsKeyboard.commands.panesMainToggle', defaultBindings: [
        { binding: 'Mod+Alt+B', blockedSurfaces: ['web'], nativeConsumable: true },
        { binding: 'Mod+Alt+B', platforms: ['web'], webHost: 'desktop', nativeConsumable: true },
        { binding: 'Alt+Shift+B', platforms: ['web'], webHost: 'browser' },
    ], when: context => !context.isEditableTarget },
    { id: 'panes.side.toggle', settingsTitleKey: 'settingsKeyboard.commands.panesSideToggle', defaultBindings: [
        { binding: 'Mod+Shift+E', blockedSurfaces: ['web'], nativeConsumable: true },
        { binding: 'Mod+Shift+E', platforms: ['web'], webHost: 'desktop', nativeConsumable: true },
        { binding: 'Alt+Shift+E', platforms: ['web'], webHost: 'browser' },
    ], when: context => !context.isEditableTarget },
    { id: 'panes.arrangement.toggle', settingsTitleKey: 'settingsKeyboard.commands.panesArrangementToggle', defaultBindings: [
        { binding: 'Mod+Alt+E', blockedSurfaces: ['web'], nativeConsumable: true },
        { binding: 'Mod+Alt+E', platforms: ['web'], webHost: 'desktop', nativeConsumable: true },
        { binding: 'Alt+Shift+L', platforms: ['web'], webHost: 'browser' },
    ], when: context => !context.isEditableTarget },
    { id: 'panes.region.next', settingsTitleKey: 'settingsKeyboard.commands.panesRegionNext', defaultBindings: [
        { binding: 'F6', blockedSurfaces: ['web'], nativeConsumable: true },
        { binding: 'Ctrl+F6', platforms: ['windows', 'linux'], blockedSurfaces: ['web'], nativeConsumable: true },
        { binding: 'F6', platforms: ['web'], webHost: 'desktop', nativeConsumable: true },
        { binding: 'Mod+Alt+Shift+F', platforms: ['web'], webHost: 'browser' },
    ], when: context => !context.isEditableTarget },
    { id: 'panes.region.previous', settingsTitleKey: 'settingsKeyboard.commands.panesRegionPrevious', defaultBindings: [
        { binding: 'Shift+F6', blockedSurfaces: ['web'], nativeConsumable: true },
        { binding: 'Ctrl+Shift+F6', platforms: ['windows', 'linux'], blockedSurfaces: ['web'], nativeConsumable: true },
        { binding: 'Shift+F6', platforms: ['web'], webHost: 'desktop', nativeConsumable: true },
        { binding: 'Mod+Alt+Shift+Z', platforms: ['web'], webHost: 'browser' },
    ], when: context => !context.isEditableTarget },
    { id: 'review.change.next', settingsTitleKey: 'settingsKeyboard.commands.reviewChangeNext',
        defaultBinding: { binding: 'j', conflictScope: 'review', nativeConsumable: true }, when: context => !context.isEditableTarget },
    { id: 'review.change.previous', settingsTitleKey: 'settingsKeyboard.commands.reviewChangePrevious',
        defaultBinding: { binding: 'k', conflictScope: 'review', nativeConsumable: true }, when: context => !context.isEditableTarget },
    { id: 'review.change.keep', settingsTitleKey: 'settingsKeyboard.commands.reviewChangeKeep',
        defaultBinding: { binding: 'r', conflictScope: 'review', nativeConsumable: true }, when: context => !context.isEditableTarget },
    { id: 'review.change.discard', settingsTitleKey: 'settingsKeyboard.commands.reviewChangeDiscard',
        defaultBinding: { binding: 'd', conflictScope: 'review', nativeConsumable: true }, when: context => !context.isEditableTarget },
    { id: 'review.change.ask', settingsTitleKey: 'settingsKeyboard.commands.reviewChangeAsk',
        defaultBinding: { binding: '/', conflictScope: 'review', nativeConsumable: true }, when: context => !context.isEditableTarget },
    { id: 'review.file.next', settingsTitleKey: 'settingsKeyboard.commands.reviewFileNext',
        defaultBinding: { binding: 'Shift+j', conflictScope: 'review', nativeConsumable: true }, when: context => !context.isEditableTarget },
    { id: 'review.file.previous', settingsTitleKey: 'settingsKeyboard.commands.reviewFilePrevious',
        defaultBinding: { binding: 'Shift+k', conflictScope: 'review', nativeConsumable: true }, when: context => !context.isEditableTarget },
    { id: 'review.undo', settingsTitleKey: 'settingsKeyboard.commands.reviewUndo',
        defaultBinding: { binding: 'Mod+z', conflictScope: 'review', nativeConsumable: true }, when: context => !context.isEditableTarget },
    // Handler presence gives a selection priority over the composer chord.
    { id: 'editor.selection.ask', settingsTitleKey: 'settingsKeyboard.commands.editorSelectionAsk', defaultBindings: [
        { binding: 'Alt+i', platforms: ['web'], webHost: 'browser', allowInEditable: true, conflictScope: 'editorSelection' },
        { binding: 'Mod+i', platforms: ['web'], webHost: 'desktop', allowInEditable: true, conflictScope: 'editorSelection' },
        { binding: 'Mod+i', blockedSurfaces: ['web'], allowInEditable: true, nativeConsumable: true, conflictScope: 'editorSelection' },
    ] },
    { id: 'files.track.toggle', settingsTitleKey: 'settingsKeyboard.commands.filesTrackToggle' },
    { id: 'file.blame.toggle', settingsTitleKey: 'settingsKeyboard.commands.fileBlameToggle' },
    { id: 'inbox.item.next', settingsTitleKey: 'common.next', defaultBindings: [{ binding: 'ArrowDown', conflictScope: 'inbox' }, { binding: 'j', conflictScope: 'inbox' }],
        when: context => !context.isEditableTarget && !context.ownsMoveKeys },
    { id: 'inbox.item.previous', settingsTitleKey: 'common.previous', defaultBindings: [{ binding: 'ArrowUp', conflictScope: 'inbox' }, { binding: 'k', conflictScope: 'inbox' }],
        when: context => !context.isEditableTarget && !context.ownsMoveKeys },
    { id: 'inbox.item.open', settingsTitleKey: 'common.open', defaultBinding: { binding: 'Enter', conflictScope: 'inbox' },
        when: context => !context.isEditableTarget && !context.isInteractiveTarget },
    { id: 'inbox.item.close', settingsTitleKey: 'common.close', defaultBinding: { binding: 'Escape', conflictScope: 'inbox' },
        when: context => !context.isEditableTarget },
    {
        id: 'appearance.theme.toggle',
        settingsTitleKey: 'settingsAppearance.glassControls.themeCommand',
        // Safari reserves Cmd+Shift+L for its sidebar; desktop webviews keep the normal chord.
        get defaultBindings(): readonly KeybindingRule[] {
            const ua = typeof navigator === 'undefined' ? '' : navigator.userAgent;
            const safari = /Safari\//.test(ua) && !/(Chrome|Chromium|CriOS|Edg|OPR|FxiOS)\//.test(ua);
            return [
                { binding: 'Mod+Shift+L', platforms: ['web'], webHost: 'desktop', nativeConsumable: true },
                { binding: safari ? 'Mod+Alt+L' : 'Mod+Shift+L', platforms: ['web'], webHost: 'browser' },
                { binding: 'Mod+Shift+L', blockedSurfaces: ['web'], nativeConsumable: true },
            ];
        },
        when: context => !context.isEditableTarget,
    },
    // Browser chrome (UB-6). Embedded engines receive only the active browser command signatures
    // from the keyboard owner and return matching chords to this same dispatcher. Address and
    // navigation commands also work from a guest field; unrelated page keys stay with the guest.
    //
    // On the `web` surface (which includes the Tauri desktop app, whose bundle is the web bundle)
    // Mod+L / Mod+R / Mod+[ / Mod+] belong to the HOST browser and are listed in
    // `browserShortcutConflicts`, so the web bindings use Alt like the other web-surface commands.
    {
        id: 'browser.address.focus',
        settingsTitleKey: 'settingsKeyboard.commands.browserAddressFocus',
        defaultBindings: [
            { binding: 'Mod+L', platforms: ['web'], webHost: 'desktop', allowInEditable: true, nativeConsumable: true },
            { binding: 'Alt+L', platforms: ['web'], webHost: 'browser', allowInEditable: true, nativeConsumable: true },
            { binding: 'Mod+L', blockedSurfaces: ['web'], allowInEditable: true, nativeConsumable: true },
        ],
        allowInEditable: true,
    },
    {
        id: 'browser.back',
        allowInEditable: true,
        settingsTitleKey: 'settingsKeyboard.commands.browserBack',
        defaultBindings: [
            { binding: 'Alt+[', platforms: ['web'], nativeConsumable: true },
            { binding: 'Mod+[', blockedSurfaces: ['web'], nativeConsumable: true },
        ],
    },
    {
        id: 'browser.forward',
        allowInEditable: true,
        settingsTitleKey: 'settingsKeyboard.commands.browserForward',
        defaultBindings: [
            { binding: 'Alt+]', platforms: ['web'], nativeConsumable: true },
            { binding: 'Mod+]', blockedSurfaces: ['web'], nativeConsumable: true },
        ],
    },
    {
        id: 'browser.reload',
        allowInEditable: true,
        settingsTitleKey: 'settingsKeyboard.commands.browserReload',
        defaultBindings: [
            { binding: 'Alt+R', platforms: ['web'], nativeConsumable: true },
            { binding: 'Mod+R', blockedSurfaces: ['web'], nativeConsumable: true },
        ],
    },
    {
        id: 'composer.abortConfirm',
        settingsTitleKey: 'settingsKeyboard.commands.composerAbortConfirm',
        defaultBindings: [
            { binding: 'Mod+.', allowInEditable: true, platforms: ['web'] },
            { binding: 'Shift+Escape', allowInEditable: true, nativeConsumable: true, blockedSurfaces: ['web'] },
        ],
    },
    {
        id: 'composer.focus',
        settingsTitleKey: 'settingsKeyboard.commands.composerFocus',
        defaultBinding: { binding: 'Mod+I' },
        when: (context) => !context.isEditableTarget,
    },
    {
        id: 'composer.prompts.open',
        settingsTitleKey: 'settingsKeyboard.commands.composerPromptsOpen',
        defaultBindings: [
            { binding: 'Ctrl+R', platforms: ['macos'], webHost: 'browser', allowInEditable: true, nativeConsumable: true },
            { binding: 'Ctrl+R', webHost: 'desktop', allowInEditable: true, nativeConsumable: true },
        ],
    },
    {
        id: 'voice.toggle',
        settingsTitleKey: 'settingsKeyboard.commands.voiceToggle',
        defaultBinding: { binding: 'Mod+Alt+V', allowInEditable: true, nativeConsumable: true },
    },
    {
        id: 'composer.sendImmediate',
        settingsTitleKey: 'settingsKeyboard.commands.composerSendImmediate',
        defaultBinding: { binding: 'Mod+Enter', allowInEditable: true, nativeConsumable: true },
    },
    {
        id: 'composer.sendPending',
        allowInEditable: true,
        settingsTitleKey: 'settingsKeyboard.commands.composerSendPending',
    },
    {
        id: 'composer.sendInterrupt',
        settingsTitleKey: 'settingsKeyboard.commands.composerSendInterrupt',
        defaultBinding: { binding: 'Mod+Shift+Enter', allowInEditable: true, nativeConsumable: true },
    },
    {
        // New-session composer only: sends the other way round from the "After sending" setting. It
        // shares its default key with composer.sendInterrupt, which only a Session composer handles.
        id: 'composer.sendAlternateAfterSend',
        settingsTitleKey: 'settingsKeyboard.commands.composerSendAlternateAfterSend',
        defaultBinding: { binding: 'Mod+Shift+Enter', allowInEditable: true, nativeConsumable: true, conflictScope: 'newSessionComposer' },
    },
    {
        id: 'commandPalette.open',
        settingsTitleKey: 'settingsKeyboard.commands.commandPaletteOpen',
        // Cmd/Ctrl+K everywhere: browsers let a page take it (only their search-field focus yields). Alt+K stays on the web.
        defaultBindings: [
            { binding: 'Mod+K', nativeConsumable: true, allowInEditable: true },
            { binding: 'Mod+Shift+P', nativeConsumable: true, allowInEditable: true },
            { binding: 'Alt+K', platforms: ['web'], allowInEditable: false },
        ],
    },
    {
        id: 'mode.cycle',
        settingsTitleKey: 'settingsKeyboard.commands.modeCycle',
        when: context => context.isComposerTarget === true,
        defaultBindings: [
            { binding: 'Shift+Tab', allowInEditable: true, nativeConsumable: true, conflictScope: 'composer' },
            { binding: 'Alt+Shift+M', allowInEditable: true, nativeConsumable: true, conflictScope: 'composer' },
        ],
    },
    {
        id: 'session.model.choose',
        settingsTitleKey: 'settingsKeyboard.commands.sessionModelChoose',
        defaultBinding: { binding: 'Mod+Alt+/', allowInEditable: true, nativeConsumable: true, conflictScope: 'composer' },
    },
    {
        id: 'permission.open',
        settingsTitleKey: 'settingsKeyboard.commands.permissionOpen',
        defaultBinding: { binding: 'Mod+Alt+A', allowInEditable: true, nativeConsumable: true, conflictScope: 'composer' },
    },
    {
        id: 'composer.attachFile',
        settingsTitleKey: 'settingsKeyboard.commands.composerAttachFile',
        defaultBinding: { binding: 'Mod+Shift+U', allowInEditable: true, nativeConsumable: true, conflictScope: 'composer' },
    },
    {
        id: 'search.textInFiles',
        settingsTitleKey: 'settingsKeyboard.commands.searchTextInFiles',
        defaultBinding: { binding: 'Mod+Shift+F', allowInEditable: true, nativeConsumable: true },
    },
    {
        // Text in files with the Replace field shown. Browsers keep ⌘⇧H / Ctrl+Shift+H (home, history).
        id: 'search.replaceInFiles',
        settingsTitleKey: 'settingsKeyboard.commands.searchReplaceInFiles',
        defaultBindings: [
            { binding: 'Mod+Shift+H', platforms: ['web'], webHost: 'desktop', allowInEditable: true, nativeConsumable: true },
            { binding: 'Alt+Shift+H', platforms: ['web'], webHost: 'browser', allowInEditable: true },
            { binding: 'Mod+Shift+H', blockedSurfaces: ['web'], allowInEditable: true, nativeConsumable: true },
        ],
    },
    {
        // Replace in N files while the Text in files list is the review (its handler is mounted only then).
        id: 'search.replace.apply',
        settingsTitleKey: 'settingsKeyboard.commands.searchReplaceApply',
        defaultBinding: { binding: 'Mod+Alt+Enter', allowInEditable: true, nativeConsumable: true },
    },
    {
        id: 'search.files',
        settingsTitleKey: 'settingsKeyboard.commands.searchFiles',
        get defaultBindings(): readonly KeybindingRule[] {
            const ua = typeof navigator === 'undefined' ? '' : navigator.userAgent;
            const safari = /Safari\//.test(ua) && !/(Chrome|Chromium|CriOS|Edg|OPR|FxiOS)\//.test(ua);
            return [
                { binding: 'Mod+P', platforms: ['web'], webHost: 'desktop', allowInEditable: true, nativeConsumable: true },
                { binding: safari ? 'Mod+Alt+P' : 'Mod+P', platforms: ['web'], webHost: 'browser', allowInEditable: true },
                { binding: 'Mod+P', blockedSurfaces: ['web'], allowInEditable: true, nativeConsumable: true },
            ];
        },
    },
    {
        id: 'search.symbols',
        settingsTitleKey: 'settingsKeyboard.commands.searchSymbols',
        defaultBindings: [
            { binding: 'Mod+Shift+O', blockedSurfaces: ['web'], allowInEditable: true, nativeConsumable: true },
            { binding: 'Mod+Shift+O', platforms: ['web'], webHost: 'desktop', allowInEditable: true, nativeConsumable: true },
            { binding: 'Mod+Alt+Shift+O', platforms: ['web'], webHost: 'browser', allowInEditable: true },
        ],
    },
    {
        id: 'find.open', settingsTitleKey: 'settingsKeyboard.commands.findOpen',
        defaultBinding: { binding: 'Mod+F', allowInEditable: true, nativeConsumable: true },
    },
    {
        id: 'find.next', settingsTitleKey: 'settingsKeyboard.commands.findNext',
        defaultBindings: [
            { binding: 'Mod+G', allowInEditable: true, nativeConsumable: true },
            { binding: 'F3', allowInEditable: true, nativeConsumable: true },
            { binding: 'Enter', allowInEditable: true, nativeConsumable: true, conflictScope: 'findInput' },
        ],
    },
    {
        id: 'find.previous', settingsTitleKey: 'settingsKeyboard.commands.findPrevious',
        defaultBindings: [
            { binding: 'Mod+Shift+G', allowInEditable: true, nativeConsumable: true },
            { binding: 'Shift+F3', allowInEditable: true, nativeConsumable: true },
            { binding: 'Shift+Enter', allowInEditable: true, nativeConsumable: true, conflictScope: 'findInput' },
        ],
    },
    {
        id: 'permission.cycle',
        settingsTitleKey: 'settingsKeyboard.commands.permissionCycle',
    },
    {
        id: 'shortcutsHelp.open',
        settingsTitleKey: 'settingsKeyboard.commands.shortcutsHelpOpen',
        defaultBinding: { binding: '?' },
        when: (context) => !context.isEditableTarget,
    },
    {
        id: 'session.new',
        settingsTitleKey: 'settingsKeyboard.commands.sessionNew',
        defaultBindings: [
            // Alt+letter types a character on many layouts, so only the Mod chord works while typing.
            { binding: 'Alt+N', platforms: ['web'], allowInEditable: false },
            { binding: 'Mod+Shift+N', blockedSurfaces: ['web'], allowInEditable: true, nativeConsumable: true },
        ],
    },
    { id: 'workspace.recent.open', settingsTitleKey: 'settingsKeyboard.commands.recentPlacesOpen', allowInEditable: true },
    { id: 'workspace.recent.next', settingsTitleKey: 'settingsKeyboard.commands.recentPlacesNext',
        defaultBindings: [
            { binding: 'Alt+PageDown', platforms: ['web'], webHost: 'browser', allowInEditable: true },
            { binding: 'Ctrl+Tab', platforms: ['web'], webHost: 'desktop', allowInEditable: true },
        ] },
    { id: 'workspace.recent.previous', settingsTitleKey: 'settingsKeyboard.commands.recentPlacesPrevious',
        defaultBindings: [
            { binding: 'Alt+PageUp', platforms: ['web'], webHost: 'browser', allowInEditable: true },
            { binding: 'Alt+Shift+PageDown', platforms: ['web'], webHost: 'browser', allowInEditable: true },
            { binding: 'Ctrl+Shift+Tab', platforms: ['web'], webHost: 'desktop', allowInEditable: true },
        ] },
    {
        id: 'session.mru.next',
        settingsTitleKey: 'settingsKeyboard.commands.sessionMruNext',
        allowRepeat: true,
        defaultBindings: [
            { binding: 'Ctrl+Tab', blockedSurfaces: ['web'], allowInEditable: true },
        ],
    },
    {
        id: 'session.pending.next',
        settingsTitleKey: 'settingsKeyboard.commands.sessionPendingNext',
        defaultBindings: [
            { binding: 'Alt+Shift+J', platforms: ['web'], webHost: 'browser', allowInEditable: true },
            { binding: 'Mod+Shift+J', webHost: 'desktop', allowInEditable: true, nativeConsumable: true },
        ],
    },
    {
        id: 'session.mru.previous',
        settingsTitleKey: 'settingsKeyboard.commands.sessionMruPrevious',
        allowRepeat: true,
        defaultBindings: [
            { binding: 'Ctrl+Shift+Tab', blockedSurfaces: ['web'], allowInEditable: true },
        ],
    },
    {
        id: 'sessions.row.moveUp',
        settingsTitleKey: 'settingsKeyboard.commands.sessionsRowMoveUp',
        defaultBinding: { binding: 'Alt+Shift+ArrowUp' },
        when: (context) => !context.isEditableTarget,
    },
    {
        id: 'sessions.row.moveDown',
        settingsTitleKey: 'settingsKeyboard.commands.sessionsRowMoveDown',
        defaultBinding: { binding: 'Alt+Shift+ArrowDown' },
        when: (context) => !context.isEditableTarget,
    },
    {
        id: 'sessions.row.moveToFolder',
        settingsTitleKey: 'settingsKeyboard.commands.sessionsRowMoveToFolder',
        defaultBinding: { binding: 'Alt+Shift+G' },
        when: (context) => !context.isEditableTarget,
    },
    {
        id: 'sessions.row.moveToWorkspaceRoot',
        settingsTitleKey: 'settingsKeyboard.commands.sessionsRowMoveToWorkspaceRoot',
        defaultBinding: { binding: 'Alt+Shift+R' },
        when: (context) => !context.isEditableTarget,
    },
    {
        id: 'sessions.selection.toggleFocused',
        settingsTitleKey: 'settingsKeyboard.commands.sessionsSelectionToggleFocused',
        defaultBinding: { binding: 'x', platforms: ['web'], conflictScope: 'sessionListSelection' },
        when: (context) => !context.isEditableTarget,
    },
    {
        id: 'sessions.selection.extendUp',
        settingsTitleKey: 'settingsKeyboard.commands.sessionsSelectionExtendUp',
        defaultBinding: { binding: 'Shift+ArrowUp', platforms: ['web'], conflictScope: 'sessionListSelection' },
        when: (context) => !context.isEditableTarget,
    },
    {
        id: 'sessions.selection.extendDown',
        settingsTitleKey: 'settingsKeyboard.commands.sessionsSelectionExtendDown',
        defaultBinding: { binding: 'Shift+ArrowDown', platforms: ['web'], conflictScope: 'sessionListSelection' },
        when: (context) => !context.isEditableTarget,
    },
    {
        id: 'sessions.selection.selectAll',
        settingsTitleKey: 'settingsKeyboard.commands.sessionsSelectionSelectAll',
        defaultBinding: { binding: 'Mod+A', platforms: ['web'], conflictScope: 'sessionListSelection' },
        when: (context) => !context.isEditableTarget,
    },
    {
        id: 'sessions.selection.clear',
        settingsTitleKey: 'settingsKeyboard.commands.sessionsSelectionClear',
        defaultBinding: { binding: 'Escape', platforms: ['web'], conflictScope: 'sessionListSelection' },
        when: (context) => !context.isEditableTarget,
    },
    {
        id: 'workspace.closePane',
        settingsTitleKey: 'settingsKeyboard.commands.splitCanvasCloseLeaf',
        defaultBinding: { binding: 'Alt+Backspace' },
        when: (context) => !context.isEditableTarget,
    },
    {
        id: 'workspace.history.back',
        settingsTitleKey: 'settingsKeyboard.commands.workspaceHistoryBack',
        defaultBindings: [
            { binding: 'Ctrl+-', platforms: ['web'], webHost: 'desktop', allowInEditable: true, nativeConsumable: true },
            { binding: 'Alt+Shift+[', platforms: ['web'], webHost: 'browser', allowInEditable: true, nativeConsumable: true },
        ],
    },
    {
        id: 'workspace.history.forward',
        settingsTitleKey: 'settingsKeyboard.commands.workspaceHistoryForward',
        defaultBindings: [
            { binding: 'Ctrl+Shift+-', platforms: ['web'], webHost: 'desktop', allowInEditable: true, nativeConsumable: true },
            { binding: 'Alt+Shift+]', platforms: ['web'], webHost: 'browser', allowInEditable: true, nativeConsumable: true },
        ],
    },
    {
        id: 'workspace.tab.next',
        settingsTitleKey: 'settingsKeyboard.commands.workspaceTabNext',
        defaultBindings: [
            { binding: 'Ctrl+PageDown', platforms: ['web'], webHost: 'desktop', allowInEditable: true, nativeConsumable: true },
            { binding: 'Mod+Alt+PageDown', platforms: ['web'], webHost: 'browser', allowInEditable: true, nativeConsumable: true },
        ],
    },
    {
        id: 'workspace.tab.previous',
        settingsTitleKey: 'settingsKeyboard.commands.workspaceTabPrevious',
        defaultBindings: [
            { binding: 'Ctrl+PageUp', platforms: ['web'], webHost: 'desktop', allowInEditable: true, nativeConsumable: true },
            { binding: 'Mod+Alt+PageUp', platforms: ['web'], webHost: 'browser', allowInEditable: true, nativeConsumable: true },
        ],
    },
    // These tab commands also work while editing. Browser-reserved chords remain visible in the
    // shared conflict diagnostics; dispatch can only act on events the host delivers to the app.
    {
        id: 'workspace.tab.new',
        settingsTitleKey: 'settingsKeyboard.commands.workspaceTabNew',
        defaultBindings: [
            { binding: 'Mod+T', blockedSurfaces: ['web'], allowInEditable: true, nativeConsumable: true },
            { binding: 'Mod+T', platforms: ['web'], webHost: 'desktop', allowInEditable: true, nativeConsumable: true },
            { binding: 'Mod+Alt+Y', platforms: ['web'], webHost: 'browser', allowInEditable: true },
        ],
    },
    {
        id: 'workspace.tab.close',
        settingsTitleKey: 'settingsKeyboard.commands.workspaceTabClose',
        defaultBindings: [
            { binding: 'Mod+W', blockedSurfaces: ['web'], allowInEditable: true, nativeConsumable: true },
            { binding: 'Mod+W', platforms: ['web'], webHost: 'desktop', allowInEditable: true, nativeConsumable: true },
            { binding: 'Mod+Alt+W', platforms: ['web'], webHost: 'browser', allowInEditable: true },
        ],
    },
    {
        id: 'workspace.tab.closeAll',
        settingsTitleKey: 'settingsKeyboard.commands.workspaceTabCloseAll',
        defaultBindings: [
            { binding: 'Mod+Shift+W', blockedSurfaces: ['web'], allowInEditable: true, nativeConsumable: true },
            { binding: 'Mod+Shift+W', platforms: ['web'], webHost: 'desktop', allowInEditable: true, nativeConsumable: true },
            { binding: 'Mod+Alt+Shift+W', platforms: ['web'], webHost: 'browser', allowInEditable: true },
        ],
    },
    {
        id: 'workspace.tab.reopen',
        settingsTitleKey: 'settingsKeyboard.commands.workspaceTabReopen',
        defaultBindings: [
            { binding: 'Mod+Shift+T', blockedSurfaces: ['web'], allowInEditable: true, nativeConsumable: true },
            { binding: 'Mod+Shift+T', platforms: ['web'], webHost: 'desktop', allowInEditable: true, nativeConsumable: true },
            { binding: 'Mod+Alt+Shift+Y', platforms: ['web'], webHost: 'browser', allowInEditable: true },
        ],
    },
    {
        id: 'workspace.tab.select1',
        settingsTitleKey: 'settingsKeyboard.commands.workspaceTabSelect1',
        defaultBindings: [
            { binding: 'Mod+1', blockedSurfaces: ['web'], allowInEditable: true, nativeConsumable: true },
            { binding: 'Mod+1', platforms: ['web'], webHost: 'desktop', allowInEditable: true, nativeConsumable: true },
            { binding: 'Mod+Alt+1', platforms: ['web'], webHost: 'browser', allowInEditable: true },
        ],
    },
    {
        id: 'workspace.tab.select2',
        settingsTitleKey: 'settingsKeyboard.commands.workspaceTabSelect2',
        defaultBindings: [
            { binding: 'Mod+2', blockedSurfaces: ['web'], allowInEditable: true, nativeConsumable: true },
            { binding: 'Mod+2', platforms: ['web'], webHost: 'desktop', allowInEditable: true, nativeConsumable: true },
            { binding: 'Mod+Alt+2', platforms: ['web'], webHost: 'browser', allowInEditable: true },
        ],
    },
    {
        id: 'workspace.tab.select3',
        settingsTitleKey: 'settingsKeyboard.commands.workspaceTabSelect3',
        defaultBindings: [
            { binding: 'Mod+3', blockedSurfaces: ['web'], allowInEditable: true, nativeConsumable: true },
            { binding: 'Mod+3', platforms: ['web'], webHost: 'desktop', allowInEditable: true, nativeConsumable: true },
            { binding: 'Mod+Alt+3', platforms: ['web'], webHost: 'browser', allowInEditable: true },
        ],
    },
    {
        id: 'workspace.tab.select4',
        settingsTitleKey: 'settingsKeyboard.commands.workspaceTabSelect4',
        defaultBindings: [
            { binding: 'Mod+4', blockedSurfaces: ['web'], allowInEditable: true, nativeConsumable: true },
            { binding: 'Mod+4', platforms: ['web'], webHost: 'desktop', allowInEditable: true, nativeConsumable: true },
            { binding: 'Mod+Alt+4', platforms: ['web'], webHost: 'browser', allowInEditable: true },
        ],
    },
    {
        id: 'workspace.tab.select5',
        settingsTitleKey: 'settingsKeyboard.commands.workspaceTabSelect5',
        defaultBindings: [
            { binding: 'Mod+5', blockedSurfaces: ['web'], allowInEditable: true, nativeConsumable: true },
            { binding: 'Mod+5', platforms: ['web'], webHost: 'desktop', allowInEditable: true, nativeConsumable: true },
            { binding: 'Mod+Alt+5', platforms: ['web'], webHost: 'browser', allowInEditable: true },
        ],
    },
    {
        id: 'workspace.tab.select6',
        settingsTitleKey: 'settingsKeyboard.commands.workspaceTabSelect6',
        defaultBindings: [
            { binding: 'Mod+6', blockedSurfaces: ['web'], allowInEditable: true, nativeConsumable: true },
            { binding: 'Mod+6', platforms: ['web'], webHost: 'desktop', allowInEditable: true, nativeConsumable: true },
            { binding: 'Mod+Alt+6', platforms: ['web'], webHost: 'browser', allowInEditable: true },
        ],
    },
    {
        id: 'workspace.tab.select7',
        settingsTitleKey: 'settingsKeyboard.commands.workspaceTabSelect7',
        defaultBindings: [
            { binding: 'Mod+7', blockedSurfaces: ['web'], allowInEditable: true, nativeConsumable: true },
            { binding: 'Mod+7', platforms: ['web'], webHost: 'desktop', allowInEditable: true, nativeConsumable: true },
            { binding: 'Mod+Alt+7', platforms: ['web'], webHost: 'browser', allowInEditable: true },
        ],
    },
    {
        id: 'workspace.tab.select8',
        settingsTitleKey: 'settingsKeyboard.commands.workspaceTabSelect8',
        defaultBindings: [
            { binding: 'Mod+8', blockedSurfaces: ['web'], allowInEditable: true, nativeConsumable: true },
            { binding: 'Mod+8', platforms: ['web'], webHost: 'desktop', allowInEditable: true, nativeConsumable: true },
            { binding: 'Mod+Alt+8', platforms: ['web'], webHost: 'browser', allowInEditable: true },
        ],
    },
    {
        id: 'workspace.tab.select9',
        settingsTitleKey: 'settingsKeyboard.commands.workspaceTabSelect9',
        defaultBindings: [
            { binding: 'Mod+9', blockedSurfaces: ['web'], allowInEditable: true, nativeConsumable: true },
            { binding: 'Mod+9', platforms: ['web'], webHost: 'desktop', allowInEditable: true, nativeConsumable: true },
            { binding: 'Mod+Alt+9', platforms: ['web'], webHost: 'browser', allowInEditable: true },
        ],
    },
    {
        id: 'sideChat.switcher.open',
        settingsTitleKey: 'sideChat.openSwitcher',
        defaultBinding: { binding: 'Mod+Shift+Y', allowInEditable: true, nativeConsumable: true },
    },
    // Dock ⇄ float the front Side Chat window (lab ⌥⌘J). A browser keeps ⌥⌘J for its developer console, so the
    // browser host has no default and the header control and Keyboard settings remain its entries.
    {
        id: 'sideChat.window.togglePlacement',
        settingsTitleKey: 'sideChat.togglePlacement',
        defaultBindings: [
            { binding: 'Mod+Alt+J', blockedSurfaces: ['web'], allowInEditable: true, nativeConsumable: true },
            { binding: 'Mod+Alt+J', platforms: ['web'], webHost: 'desktop', allowInEditable: true, nativeConsumable: true },
        ],
    },
    // Jump to a terminal (terminal lab B4): the command palette in its Terminals scope. Like the
    // palette itself, the web surface (which includes the desktop app) uses Alt because the host
    // browser keeps Mod+J for its downloads view.
    {
        id: 'terminal.jump',
        settingsTitleKey: 'settingsKeyboard.commands.terminalJump',
        defaultBindings: [
            { binding: 'Alt+J', platforms: ['web'] },
            { binding: 'Mod+J', nativeConsumable: true, blockedSurfaces: ['web'] },
        ],
        when: (context) => !context.isEditableTarget,
    },
    {
        id: 'terminal.toggle',
        settingsTitleKey: 'settingsKeyboard.commands.terminalToggle',
        defaultBinding: { binding: 'Ctrl+`', allowInEditable: true, nativeConsumable: true },
    },
    {
        id: 'terminal.newShell',
        settingsTitleKey: 'settingsKeyboard.commands.terminalNewShell',
        defaultBinding: { binding: 'Ctrl+Shift+`', allowInEditable: true, nativeConsumable: true },
    },
    {
        id: 'terminal.split',
        settingsTitleKey: 'settingsKeyboard.commands.terminalSplit',
        defaultBinding: { binding: 'Mod+\\', allowInEditable: true, nativeConsumable: true },
    },
    {
        id: 'workspace.focusDown',
        settingsTitleKey: 'settingsKeyboard.commands.splitCanvasFocusDown',
        defaultBindings: [
            { binding: 'Ctrl+Alt+ArrowDown', platforms: ['macos', 'windows'], webHost: 'desktop', blockedSurfaces: ['native'], conflictScope: 'workspace' },
            { binding: 'Mod+Alt+Shift+J', platforms: ['linux'], webHost: 'desktop', conflictScope: 'workspace' },
            { binding: 'Mod+Alt+Shift+J', platforms: ['web'], webHost: 'browser', conflictScope: 'workspace' },
            { binding: 'Mod+Alt+ArrowDown', platforms: ['macos', 'windows', 'ios', 'android'], blockedSurfaces: ['web'], conflictScope: 'workspace' },
        ],
        when: (context) => !context.isEditableTarget,
    },
    {
        id: 'workspace.focusLeft',
        settingsTitleKey: 'settingsKeyboard.commands.splitCanvasFocusLeft',
        defaultBindings: [
            { binding: 'Ctrl+Alt+ArrowLeft', platforms: ['macos', 'windows'], webHost: 'desktop', blockedSurfaces: ['native'], conflictScope: 'workspace' },
            { binding: 'Mod+Alt+Shift+H', platforms: ['linux'], webHost: 'desktop', conflictScope: 'workspace' },
            { binding: 'Mod+Alt+Shift+H', platforms: ['web'], webHost: 'browser', conflictScope: 'workspace' },
            { binding: 'Mod+Alt+ArrowLeft', platforms: ['macos', 'windows', 'ios', 'android'], blockedSurfaces: ['web'], conflictScope: 'workspace' },
        ],
        when: (context) => !context.isEditableTarget,
    },
    {
        id: 'workspace.focusRight',
        settingsTitleKey: 'settingsKeyboard.commands.splitCanvasFocusRight',
        defaultBindings: [
            { binding: 'Ctrl+Alt+ArrowRight', platforms: ['macos', 'windows'], webHost: 'desktop', blockedSurfaces: ['native'], conflictScope: 'workspace' },
            { binding: 'Mod+Alt+Shift+L', platforms: ['linux'], webHost: 'desktop', conflictScope: 'workspace' },
            { binding: 'Mod+Alt+Shift+L', platforms: ['web'], webHost: 'browser', conflictScope: 'workspace' },
            { binding: 'Mod+Alt+ArrowRight', platforms: ['macos', 'windows', 'ios', 'android'], blockedSurfaces: ['web'], conflictScope: 'workspace' },
        ],
        when: (context) => !context.isEditableTarget,
    },
    {
        id: 'workspace.focusUp',
        settingsTitleKey: 'settingsKeyboard.commands.splitCanvasFocusUp',
        defaultBindings: [
            { binding: 'Ctrl+Alt+ArrowUp', platforms: ['macos', 'windows'], webHost: 'desktop', blockedSurfaces: ['native'], conflictScope: 'workspace' },
            { binding: 'Mod+Alt+Shift+K', platforms: ['linux'], webHost: 'desktop', conflictScope: 'workspace' },
            { binding: 'Mod+Alt+Shift+K', platforms: ['web'], webHost: 'browser', conflictScope: 'workspace' },
            { binding: 'Mod+Alt+ArrowUp', platforms: ['macos', 'windows', 'ios', 'android'], blockedSurfaces: ['web'], conflictScope: 'workspace' },
        ],
        when: (context) => !context.isEditableTarget,
    },
    {
        id: 'workspace.restoreMaximize',
        settingsTitleKey: 'settingsKeyboard.commands.splitCanvasRestoreMaximize',
        defaultBinding: { binding: 'Escape', conflictScope: 'workspace' },
        when: (context) => !context.isEditableTarget,
    },
    {
        id: 'workspace.splitDown',
        settingsTitleKey: 'settingsKeyboard.commands.splitCanvasSplitDown',
        defaultBindings: [
            { binding: 'Alt+Shift+Backslash', platforms: ['web'], conflictScope: 'workspace' },
            { binding: 'Mod+Shift+Backslash', blockedSurfaces: ['web'], conflictScope: 'workspace' },
        ],
        when: (context) => !context.isEditableTarget,
    },
    {
        id: 'workspace.splitRight',
        settingsTitleKey: 'settingsKeyboard.commands.splitCanvasSplitRight',
        defaultBindings: [
            { binding: 'Alt+Backslash', platforms: ['web'], conflictScope: 'workspace' },
            { binding: 'Mod+Backslash', blockedSurfaces: ['web'], conflictScope: 'workspace' },
        ],
        when: (context) => !context.isEditableTarget,
    },
    {
        id: 'workspace.toggleMaximize',
        settingsTitleKey: 'settingsKeyboard.commands.splitCanvasToggleMaximize',
        defaultBinding: { binding: 'Alt+M', conflictScope: 'workspace' },
        when: (context) => !context.isEditableTarget,
    },
    {
        id: 'session.visible.next',
        settingsTitleKey: 'settingsKeyboard.commands.sessionVisibleNext',
        allowRepeat: true,
        defaultBindings: [
            // Option+arrows retain native paragraph movement; keep saved Alt-arrow bindings non-editable too.
            { binding: 'Alt+ArrowDown', platforms: ['macos', 'ios', 'android'], allowInEditable: false, conflictScope: 'sessionNavigation' },
            { binding: 'Alt+ArrowDown', platforms: ['windows', 'linux'], allowInEditable: true, conflictScope: 'sessionNavigation' },
            { binding: 'Ctrl+Alt+PageDown', platforms: ['macos'], allowInEditable: true, conflictScope: 'sessionNavigation' },
        ],
    },
    {
        id: 'session.visible.previous',
        settingsTitleKey: 'settingsKeyboard.commands.sessionVisiblePrevious',
        allowRepeat: true,
        defaultBindings: [
            { binding: 'Alt+ArrowUp', platforms: ['macos', 'ios', 'android'], allowInEditable: false, conflictScope: 'sessionNavigation' },
            { binding: 'Alt+ArrowUp', platforms: ['windows', 'linux'], allowInEditable: true, conflictScope: 'sessionNavigation' },
            { binding: 'Ctrl+Alt+PageUp', platforms: ['macos'], allowInEditable: true, conflictScope: 'sessionNavigation' },
        ],
    },
    {
        id: 'settings.open',
        settingsTitleKey: 'settingsKeyboard.commands.settingsOpen',
        // The platform's preferences shortcut; a browser keeps it for its own preferences.
        defaultBindings: [{ binding: 'Mod+,', blockedSurfaces: ['web'] }],
    },
    {
        id: 'transcript.selection.cancel',
        settingsTitleKey: 'settingsKeyboard.commands.transcriptSelectionCancel',
        defaultBinding: { binding: 'Escape' },
        when: (context) => !context.isEditableTarget,
    },
    {
        id: 'transcript.selection.copy',
        settingsTitleKey: 'settingsKeyboard.commands.transcriptSelectionCopy',
        defaultBinding: { binding: 'Alt+Shift+C' },
        when: (context) => !context.isEditableTarget,
    },
    {
        id: 'transcript.selection.selectAll',
        settingsTitleKey: 'settingsKeyboard.commands.transcriptSelectionSelectAll',
        defaultBinding: { binding: 'Alt+Shift+A' },
        when: (context) => !context.isEditableTarget,
    },
    {
        id: 'transcript.selection.sendToSession',
        settingsTitleKey: 'settingsKeyboard.commands.transcriptSelectionSendToSession',
        defaultBinding: { binding: 'Alt+Shift+S' },
        when: (context) => !context.isEditableTarget,
    },
    {
        id: 'transcript.scroll.bottom',
        settingsTitleKey: 'settingsKeyboard.commands.transcriptScrollBottom',
        defaultBinding: { binding: 'End' },
        when: (context) => !context.isEditableTarget,
    },
    {
        id: 'transcript.scroll.pageDown',
        settingsTitleKey: 'settingsKeyboard.commands.transcriptScrollPageDown',
        defaultBinding: { binding: 'PageDown' },
        when: (context) => !context.isEditableTarget,
    },
    {
        id: 'transcript.scroll.pageUp',
        settingsTitleKey: 'settingsKeyboard.commands.transcriptScrollPageUp',
        defaultBinding: { binding: 'PageUp' },
        when: (context) => !context.isEditableTarget,
    },
    {
        id: 'transcript.scroll.top',
        settingsTitleKey: 'settingsKeyboard.commands.transcriptScrollTop',
        defaultBinding: { binding: 'Home' },
        when: (context) => !context.isEditableTarget,
    },
    // The transcript message cursor (#1031). Mod+Up enters it from the composer; the rest are registered only
    // while a message holds the cursor, so plain arrows, Escape and letters stay with whatever else has focus.
    {
        id: 'transcript.message.focusLast',
        settingsTitleKey: 'settingsKeyboard.commands.transcriptMessageFocusLast',
        defaultBinding: { binding: 'Mod+ArrowUp', allowInEditable: true, nativeConsumable: true },
    },
    ...([
        ['transcript.message.previous', 'transcriptMessagePrevious', ['ArrowUp']],
        ['transcript.message.next', 'transcriptMessageNext', ['ArrowDown']],
        ['transcript.message.exit', 'transcriptMessageExit', ['Escape', 'Mod+ArrowDown']],
        ['transcript.message.copy', 'transcriptMessageCopy', ['c']],
        ['transcript.message.pin', 'transcriptMessagePin', ['p']],
        ['transcript.message.select', 'transcriptMessageSelect', ['x']],
        ['transcript.message.fork', 'transcriptMessageFork', ['f']],
        ['transcript.message.readAloud', 'transcriptMessageReadAloud', ['s']],
        // Unbound by default: rollback has no confirmation, and the rest are rarer. Each is bindable.
        ['transcript.message.rollback', 'transcriptMessageRollback', []],
        ['transcript.message.savePrompt', 'transcriptMessageSavePrompt', []],
        ['transcript.message.saveDecision', 'transcriptMessageSaveDecision', []],
        ['transcript.message.discuss', 'transcriptMessageDiscuss', []],
        ['transcript.message.secondOpinion', 'transcriptMessageSecondOpinion', []],
        ['transcript.message.makeRepeatable', 'transcriptMessageMakeRepeatable', []],
    ] as const).map(([id, titleKey, bindings]): KeyboardCommand => ({
        id, settingsTitleKey: `settingsKeyboard.commands.${titleKey}`,
        // The focused message owns its letters, as a focused editor does, whatever the single-key preference.
        singleKeyScope: 'focused',
        defaultBindings: (bindings as readonly string[]).map(binding => ({ binding, conflictScope: 'messageCursor', nativeConsumable: true })),
        when: context => !context.isEditableTarget,
    })),
    {
        id: 'files.editor.change.next',
        settingsTitleKey: 'settingsKeyboard.commands.reviewChangeNext',
        defaultBinding: { binding: 'Alt+F5', allowInEditable: true, nativeConsumable: true },
    },
    {
        id: 'files.editor.change.previous',
        settingsTitleKey: 'settingsKeyboard.commands.reviewChangePrevious',
        defaultBinding: { binding: 'Alt+Shift+F5', allowInEditable: true, nativeConsumable: true },
    },
    { id: 'workflow.new', settingsTitleKey: 'workflows.newWorkflow' },
    // Workflow authoring. Both commands fire while the caret is inside the workflow editor's own
    // fields, so they are `allowInEditable`; save/run are exactly the actions an author reaches for
    // mid-edit and there is no competing text-field meaning for either chord.
    //
    // Mod+S is Save Page on the `web` surface (which includes the Tauri desktop app, whose bundle is
    // the web bundle), so save follows the same per-surface split as `browser.*` and `session.new`
    // and binds Alt+S there instead.
    {
        id: 'workflow.save',
        settingsTitleKey: 'settingsKeyboard.commands.workflowSave',
        defaultBindings: [
            { binding: 'Alt+S', allowInEditable: true, platforms: ['web'] },
            { binding: 'Mod+S', allowInEditable: true, nativeConsumable: true, blockedSurfaces: ['web'] },
        ],
    },
    {
        id: 'files.editor.save',
        settingsTitleKey: 'settingsKeyboard.commands.filesEditorSave',
        // File and Workflow authoring register only for their focused editor surface.
        defaultBindings: [
            { binding: 'Alt+S', platforms: ['web'], webHost: 'browser', allowInEditable: true, conflictScope: 'fileEditor' },
            { binding: 'Mod+S', platforms: ['web'], webHost: 'desktop', allowInEditable: true, nativeConsumable: true, conflictScope: 'fileEditor' },
            { binding: 'Mod+S', blockedSurfaces: ['web'], allowInEditable: true, nativeConsumable: true, conflictScope: 'fileEditor' },
        ],
    },
    // Mod+Enter is also `composer.sendImmediate`'s default. The two are never reachable together —
    // the workflow authoring composer has no send action and the Session composer is not on the
    // workflow page — so this sits in its own conflict scope. Scopes are namespaces in
    // `buildDuplicateBindingConflicts`: a distinct scope keeps the settings duplicate report honest
    // (compare `splitCanvas` vs `sessionNavigation`, which share Alt+ArrowUp/Down the same way).
    {
        id: 'workflow.run',
        settingsTitleKey: 'settingsKeyboard.commands.workflowRun',
        defaultBinding: {
            binding: 'Mod+Enter',
            allowInEditable: true,
            nativeConsumable: true,
            conflictScope: 'workflowEditor',
        },
    },
    // Run in the Database Console. The Console's Run control registers it while mounted and its editor forwards it, so
    // it fires with the caret in the statement. Like `workflow.run`, it has its own conflict scope: the Session composer's
    // Mod+Enter is not reachable from the Console page.
    {
        id: 'database.console.run',
        settingsTitleKey: 'settingsKeyboard.commands.databaseConsoleRun',
        defaultBinding: {
            binding: 'Mod+Enter',
            allowInEditable: true,
            nativeConsumable: true,
            conflictScope: 'databaseConsole',
        },
    },
];

/** The keyboard command that presses a mounted plugin Action control; only the Console's Run has one. */
export function readActionControlKeyboardCommandId(qualifiedActionId: string): 'database.console.run' | undefined {
    return qualifiedActionId === DATABASE_STATEMENT_RUN_ACTION_ID_V1 ? 'database.console.run' : undefined;
}

const keyboardCommandsById: ReadonlyMap<string, KeyboardCommand> = new Map(defaultKeyboardCommands.map(command => [command.id, command]));

/** A contributed plugin Action's shortcut id is `action:` + its qualified `<pluginId>/actions/<localId>` id. */
function readPluginActionKeyboardCommandIdentity(commandId: string) {
    return commandId.startsWith('action:') ? parseQualifiedPluginActionId(commandId.slice('action:'.length)) : null;
}

/** Plugins whose Actions have saved bindings, including declarations that have not loaded yet. */
export function readBoundPluginActionKeyboardPluginIds(overrides: Readonly<Record<string, readonly KeybindingRule[]>>): readonly string[] {
    const pluginIds = new Set<string>();
    for (const [commandId, rules] of Object.entries(overrides)) {
        if (rules.length === 0) continue;
        const identity = readPluginActionKeyboardCommandIdentity(commandId);
        if (identity) pluginIds.add(identity.pluginId);
    }
    return [...pluginIds];
}

/** Configured plugin commands use the same durable identity grammar as other Action preferences. */
export function getKeyboardCommand(commandId: string): KeyboardCommand | undefined {
    commandId = canonicalKeyboardCommandId(commandId);
    const command = keyboardCommandsById.get(commandId);
    if (command) return command;
    const destinationCommand = readAppDestinationKeyboardCommand(commandId);
    if (destinationCommand) return destinationCommand;
    const catalogAction = readCatalogActionKeyboardCommandMetadata(commandId);
    if (catalogAction) return { id: catalogAction.id, ...readCatalogActionCommandTitle(catalogAction),
        nativeConsumable: true, allowInEditable: true };
    const definitionId = readSavedWorkflowKeyboardCommandId(commandId);
    if (definitionId !== null) return { id: `workflow:${encodeURIComponent(definitionId)}`, settingsTitleKey: 'workflows.start.workflow',
        settingsTitle: definitionId, nativeConsumable: true, allowInEditable: true };
    const identity = readPluginActionKeyboardCommandIdentity(commandId);
    if (!identity) return undefined;
    const qualifiedId = formatQualifiedPluginActionId(identity);
    return { id: `action:${qualifiedId}`, settingsTitleKey: 'settingsKeyboard.groupApp', settingsTitle: qualifiedId,
        nativeConsumable: true, allowInEditable: true };
}

/** Saved plugin preferences remain configurable even while their contribution is unavailable. */
export function resolveKeyboardCommands(
    overrides: Readonly<Record<string, readonly KeybindingRule[]>> = {},
    contributions: readonly KeyboardCommand[] = [],
): readonly KeyboardCommand[] {
    const commands: Map<string, KeyboardCommand> = new Map([...defaultKeyboardCommands, ...defaultAppDestinationKeyboardCommands].map(command => [command.id, command]));
    for (const id of Object.keys(overrides)) {
        if (commands.has(id)) continue;
        const command = getKeyboardCommand(id);
        if (command) commands.set(command.id, command);
    }
    for (const command of contributions) commands.set(command.id, { ...commands.get(command.id), ...command });
    return Array.from(commands.values());
}

export function getDefaultKeybinding(commandId: KeyboardCommandId): KeybindingRule | undefined {
    const command = getKeyboardCommand(commandId);
    return command?.defaultBindings?.[0] ?? command?.defaultBinding;
}

export function getKeyboardCommandSettingsTitleKey(commandId: KeyboardCommandId): KeyboardCommandSettingsTitleKey {
    const titleKey = getKeyboardCommand(commandId)?.settingsTitleKey;
    if (!titleKey) {
        throw new Error(`Keyboard command ${commandId} is missing settings title metadata.`);
    }
    return titleKey;
}
