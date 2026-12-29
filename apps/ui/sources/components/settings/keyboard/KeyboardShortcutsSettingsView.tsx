import * as React from 'react';
import { useSavedWorkflowKeyboardCommands } from '@/components/workflows/run/useSavedWorkflowCommands';
import { useWorkflowsAvailability } from '@/components/workflows/gating/workflowsAvailability';
import { Platform, View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Switch } from '@/components/ui/forms/Switch';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { KeyCombinationHint } from '@/components/ui/keyboard/KeyHint';
import { CollectionRowBadge } from '@/components/ui/lists/collection/CollectionRowContent';
import { ExpandableItem } from '@/components/ui/lists/ExpandableItem';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemList } from '@/components/ui/lists/ItemList';
import { usePageRowMetrics } from '@/components/ui/lists/useResolvedItemDensity';
import { useReducedMotionPreference } from '@/hooks/ui/useReducedMotionPreference';
import { isActionKeyboardCommand, resolveKeyboardPlatform, resolveKeyboardWebHost } from '@/keyboard/runtime';
import { keybindingRulesAreSemanticallyEqual } from '@/keyboard/bindings';
import { useKeyboardKeyInspection } from '@/keyboard/KeyboardShortcutProvider';
import type { KeyboardCommandId } from '@/keyboard/types';
import { resolveKeyboardCommands } from '@/keyboard/commands';
import { usePluginKeyboardCommands } from '@/keyboard/usePluginKeyboardCommands';
import { readAppDestinationKeyboardCommands, useCompactAppDestinations } from '@/components/appShell/destinations/compactAppDestinationCatalog';
import { useSettingsSelector } from '@/sync/domains/state/storage';
import { t } from '@/text';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';

import { SETTING_ANCHOR_QUERY_PARAM, type SettingRef } from '@/components/settings/catalog/settingDeclarations';
import { SettingsPageHeader } from '@/components/settings/shell/SettingsPageHeader';
import { SettingAnchor, SettingRow, useRequestedSettingAnchor } from '@/components/settings/shell/SettingRow';
import { NearViewportWindow } from '@/components/widgets/NearViewportWindow';

import {
    buildKeyboardShortcutSettingsModel,
    type KeyboardShortcutSettingsCommandRow,
    type KeyboardShortcutSettingsConflict,
} from './keyboardShortcutsSettingsModel';
import { KEYBOARD_COMMAND_GROUP_TITLE_KEYS, KEYBOARD_SETTINGS, getPluginKeyboardSettingsDeclarations } from './keyboardSettings';
import { useKeyboardShortcutAssignment } from './useKeyboardShortcutAssignment';

export const KeyboardShortcutsSettingsView = React.memo(function KeyboardShortcutsSettingsView() {
    const { theme } = useUnistyles();
    const settings = useSettingsSelector((settings) => ({
        keyboardSingleKeyShortcutsEnabled: settings.keyboardSingleKeyShortcutsEnabled,
        keyboardShortcutDisabledCommandIdsV1: settings.keyboardShortcutDisabledCommandIdsV1,
        keyboardShortcutOverridesV1: settings.keyboardShortcutOverridesV1,
    }), ["keyboardSingleKeyShortcutsEnabled","keyboardShortcutDisabledCommandIdsV1","keyboardShortcutOverridesV1"]);
    const { setSetting, captureShortcut, assignShortcut } = useKeyboardShortcutAssignment();
    const reducedMotion = useReducedMotionPreference();
    const platform = React.useMemo(() => resolveKeyboardPlatform(), []);
    const surface = Platform.OS === 'web' ? 'web' : 'native';
    const webHost = resolveKeyboardWebHost();
    const inspectKey = useKeyboardKeyInspection();
    const pluginCommands = usePluginKeyboardCommands();
    const destinations = useCompactAppDestinations();
    const destinationCommands = React.useMemo(() => readAppDestinationKeyboardCommands(destinations), [destinations]);
    const { available: workflowsEnabled } = useWorkflowsAvailability();
    const savedWorkflows = useSavedWorkflowKeyboardCommands(workflowsEnabled);
    const commands = React.useMemo(() => resolveKeyboardCommands(settings.keyboardShortcutOverridesV1, [...pluginCommands, ...savedWorkflows.commands, ...destinationCommands]),
        [settings.keyboardShortcutOverridesV1, pluginCommands, savedWorkflows.commands, destinationCommands]);
    const commandSettings: Readonly<Record<string, SettingRef>> = React.useMemo(() => Object.assign({}, KEYBOARD_SETTINGS.settings,
        ...getPluginKeyboardSettingsDeclarations(commands).map(declaration => declaration.settings)), [commands]);
    const model = React.useMemo(() => buildKeyboardShortcutSettingsModel({
        commands,
        settings: settings,
        platform,
        surface,
        webHost,
    }), [settings, platform, surface, webHost, commands]);
    const [searchBinding, setSearchBinding] = React.useState<string | null>(null);
    const commandGroups = React.useMemo(() => searchBinding === null ? model.commandGroups : model.commandGroups
        .map(group => ({ ...group, rows: group.rows.filter(row => row.bindings.some(binding =>
            keybindingRulesAreSemanticallyEqual(binding.rule, { binding: searchBinding }, platform))) }))
        .filter(group => group.rows.length > 0), [model.commandGroups, searchBinding, platform]);
    const [expandedCommandId, setExpandedCommandId] = React.useState<KeyboardCommandId | null>(null);
    const requestedAnchor = useRequestedSettingAnchor();
    // Each command group's place before it is measured: its rows at the compact list row's minimum height.
    const rowMinHeight = usePageRowMetrics('list').minHeightPx;
    const groupLowerBounds = React.useMemo(() => {
        let top = 0;
        return commandGroups.map((group) => {
            const bound = { top, height: group.rows.length * rowMinHeight };
            top += bound.height;
            return bound;
        });
    }, [commandGroups, rowMinHeight]);

    const commandTitleById = React.useMemo(() => new Map(
        model.commandRows.map((row) => [row.commandId, row.title ?? t(row.titleKey)] as const),
    ), [model.commandRows]);

    const setCommandEnabled = React.useCallback((commandId: KeyboardCommandId, enabled: boolean) => {
        const setting = commandSettings[commandId];
        if (setting) void setSetting(setting, { enabled });
    }, [setSetting, commandSettings]);

    const resetCommand = React.useCallback((commandId: KeyboardCommandId) => {
        const setting = commandSettings[commandId];
        if (setting) void setSetting(setting, { enabled: true, binding: null });
    }, [setSetting, commandSettings]);

    const searchByKey = React.useCallback(async () => {
        const binding = await captureShortcut(t('settingsKeyboard.searchByKey'), t('settingsKeyboard.searchByKeyMessage'), searchBinding ?? '');
        if (binding !== null) setSearchBinding(binding);
    }, [captureShortcut, searchBinding]);

    const setCommandShortcut = React.useCallback(async (row: KeyboardShortcutSettingsCommandRow, index: number | null) => {
        await assignShortcut(row.commandId, row.title ?? t(row.titleKey), index);
    }, [assignShortcut]);

    const removeCommandShortcut = React.useCallback((row: KeyboardShortcutSettingsCommandRow, index: number) => {
        const setting = commandSettings[row.commandId];
        if (!setting) return;
        const bindings = (settings.keyboardShortcutOverridesV1[row.commandId] ?? row.rules)
            .filter((_, bindingIndex) => bindingIndex !== index);
        if (bindings.length > 0) {
            void setSetting(setting, { enabled: !row.disabled, bindings });
            return;
        }
        void setSetting(setting, { enabled: !row.disabled, binding: null });
    }, [commandSettings, setSetting, settings.keyboardShortcutOverridesV1]);

    const setCommandTargetMode = React.useCallback((row: KeyboardShortcutSettingsCommandRow, index: number, targetMode: 'current' | 'ask') => {
        const setting = commandSettings[row.commandId];
        if (!setting) return;
        const bindings = (settings.keyboardShortcutOverridesV1[row.commandId] ?? row.rules)
            .map((binding, bindingIndex) => bindingIndex === index ? { ...binding, targetMode } : binding);
        void setSetting(setting, { enabled: !row.disabled, bindings });
    }, [commandSettings, setSetting, settings.keyboardShortcutOverridesV1]);

    // A conflict opens the command it names: the row expands and its search anchor scrolls it into
    // view and pulses it (the same reveal search uses), so the row is never left off screen.
    const router = useRouter();
    const revealCommand = React.useCallback((commandId: KeyboardCommandId | null) => {
        if (commandId && searchBinding !== null && !commandGroups.some(group => group.rows.some(row => row.commandId === commandId))) {
            setSearchBinding(null);
        }
        setExpandedCommandId(commandId);
        const setting = commandId ? commandSettings[commandId] : undefined;
        if (setting) router.setParams({ [SETTING_ANCHOR_QUERY_PARAM]: setting.anchor });
    }, [router, commandSettings, commandGroups, searchBinding]);

    const conflictTitle = React.useCallback((conflict: KeyboardShortcutSettingsConflict) => (
        conflict.commandIds.map((commandId) => commandTitleById.get(commandId) ?? commandId).join(' · ')
    ), [commandTitleById]);

    return (
        <ItemList testID="settings-keyboard-shortcuts-screen" style={{ paddingTop: 0 }}>
            <SettingsPageHeader description={t('settingsKeyboard.entrySubtitle')} />
            <ItemGroup>
                <Item testID="settings-keyboard-search-by-key" title={t('settingsKeyboard.searchByKey')}
                    rightElement={searchBinding ? <KeyCombinationHint label={searchBinding} /> : undefined}
                    onPress={() => { void searchByKey(); }} keepChevronWithRightElement />
                {searchBinding !== null ? <Item title={t('common.clearSearch')} testID="settings-keyboard-search-clear" onPress={() => setSearchBinding(null)} showChevron={false} /> : null}
                {inspectKey ? <Item title={t('settingsKeyboard.inspectKeyTitle')} testID="settings-keyboard-inspect-key" onPress={inspectKey} /> : null}
            </ItemGroup>
            <ItemGroup
                title={t('settingsKeyboard.generalGroupTitle')}
                description={t('settingsKeyboard.generalGroupFooter')}
            >
                <SettingRow
                    testID="settings-keyboard-shortcuts-single-key-enabled-row"
                    setting={KEYBOARD_SETTINGS.settings.singleKey}
                    rightElement={(
                        <Switch
                            testID="settings-keyboard-shortcuts-single-key-enabled"
                            value={model.singleKeyShortcutsEnabled}
                            onValueChange={(value) => { void setSetting(KEYBOARD_SETTINGS.settings.singleKey, value); }}
                        />
                    )}
                    showChevron={false}
                />
            </ItemGroup>

            {/* Conflicts block shortcuts, so they come before the commands, each naming what clashes. */}
            {model.conflicts.length > 0 ? (
                <ItemGroup
                    title={t('settingsKeyboard.conflictsGroupTitle')}
                    description={t('settingsKeyboard.conflictsSubtitle', { count: model.conflicts.length })}
                >
                    {model.conflicts.map((conflict) => (
                        <Item
                            key={conflict.id}
                            testID={`settings-keyboard-shortcuts-conflict-${conflict.id}`}
                            title={conflictTitle(conflict)}
                            subtitle={conflict.kind === 'browser-reserved'
                                ? t('settingsKeyboard.conflictBrowserReserved')
                                : t('settingsKeyboard.conflictDuplicate')}
                            subtitleLines={0}
                            icon={<Icon name="warning" size={ICON_SIZE.md} color={theme.colors.state.warning.foreground} />}
                            onPress={() => revealCommand(conflict.commandIds[0] ?? null)}
                        />
                    ))}
                </ItemGroup>
            ) : null}

            {searchBinding !== null && commandGroups.length === 0 ? <ItemGroup><Item title={t('settingsKeyboard.searchNoResults')} showChevron={false} /></ItemGroup> : null}
            {commandGroups.map((group, index) => (
                <NearViewportWindow
                    key={group.id}
                    id={group.id}
                    testID={`settings-keyboard-group-window-${group.id}`}
                    estimatedTop={groupLowerBounds[index]!.top}
                    estimatedHeight={groupLowerBounds[index]!.height}
                    pinned={group.rows.some((row) => row.commandId === expandedCommandId
                        || (requestedAnchor !== null && commandSettings[row.commandId]?.anchor === requestedAnchor))}
                >
                    <ItemGroup title={t(KEYBOARD_COMMAND_GROUP_TITLE_KEYS[group.id])} density="compact">
                        {group.rows.map((row) => (
                            <KeyboardShortcutCommandRow
                                key={row.commandId}
                                row={row}
                                setting={commandSettings[row.commandId]}
                                expanded={expandedCommandId === row.commandId}
                                reducedMotion={reducedMotion}
                                onExpandedChange={(next) => setExpandedCommandId(next ? row.commandId : null)}
                                onEnabledChange={setCommandEnabled}
                                onReset={resetCommand}
                                onChangeShortcut={setCommandShortcut}
                                onRemoveShortcut={removeCommandShortcut}
                                onTargetModeChange={setCommandTargetMode}
                            />
                        ))}
                    </ItemGroup>
                </NearViewportWindow>
            ))}
        </ItemList>
    );
});

/**
 * A command shows every alternative. Expanding it exposes context, editing and removal,
 * its enabled state, and the way back to the registry defaults.
 */
const KeyboardShortcutCommandRow = React.memo(function KeyboardShortcutCommandRow(props: Readonly<{
    setting: SettingRef | undefined;
    row: KeyboardShortcutSettingsCommandRow;
    expanded: boolean;
    reducedMotion: boolean;
    showDivider?: boolean;
    onExpandedChange: (next: boolean) => void;
    onEnabledChange: (commandId: KeyboardCommandId, enabled: boolean) => void;
    onReset: (commandId: KeyboardCommandId) => void;
    onChangeShortcut: (row: KeyboardShortcutSettingsCommandRow, index: number | null) => Promise<void>;
    onRemoveShortcut: (row: KeyboardShortcutSettingsCommandRow, index: number) => void;
    onTargetModeChange: (row: KeyboardShortcutSettingsCommandRow, index: number, targetMode: 'current' | 'ask') => void;
}>) {
    const { theme } = useUnistyles();
    const { row } = props;
    const title = row.title ?? t(row.titleKey);
    const setting = props.setting;
    // Closed, the row says what the command does now: its keys, Off, or that it has none.
    const keys = !row.disabled && row.bindings.length > 0
        // Alternatives stand apart (a word's space), keys of one combination together, so "Alt PageDown" and "Ctrl Tab"
        // never read as one four-key chord.
        ? <View style={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: theme.space.s12, rowGap: theme.space.s4 }}>{row.bindings.map((binding, index) => <KeyCombinationHint key={index} label={binding.label} testID={`settings-keyboard-shortcut-keys-${row.commandId}-${index}`} />)}</View>
        : undefined;
    const summaryText = row.available === false ? t('settingsKeyboard.contextUnavailable') : row.disabled
        ? t('settingsKeyboard.commandOff')
        : row.defaultLabel ? undefined : t('settingsKeyboard.noShortcut');

    const disclosure = (
        <ExpandableItem
            expanded={props.expanded}
            onExpandedChange={props.onExpandedChange}
            reducedMotion={props.reducedMotion}
            showDivider={props.showDivider}
            header={({ headerProps }) => (
                <Item
                    {...headerProps}
                    testID={`settings-keyboard-shortcut-row-${row.commandId}`}
                    title={title}
                    // The source speaks only where a key is not the app's own: a "Default" on every row says nothing.
                    titleAccessory={row.source === 'default' ? undefined : <CollectionRowBadge testID={`settings-keyboard-shortcut-source-${row.commandId}`} label={t(row.source === 'custom' ? 'settingsKeyboard.sourceCustom' : 'settingsKeyboard.sourcePlugin')} />}
                    rightElement={keys}
                    detail={summaryText}
                    keepChevronWithRightElement
                    // The keys are trailing facts like "No shortcut": they keep the row's line unless they cannot fit it.
                    accessoryLayout="adaptive"
                    accessoryMaxWidth="row"
                />
            )}
        >
            {row.bindings.map((binding, index) => <React.Fragment key={index}><Item
                testID={index === 0 ? `settings-keyboard-shortcut-set-${row.commandId}` : `settings-keyboard-shortcut-binding-${row.commandId}-${index}`}
                title={binding.label}
                subtitle={[
                    ...(binding.context.singleKeyScope === 'focused' ? [t('settingsKeyboard.contextFocused')] : []),
                    t(binding.context.allowInEditable ? 'settingsKeyboard.contextTyping' : 'settingsKeyboard.contextNotTyping'),
                    ...(binding.context.webHost ? [t(binding.context.webHost === 'browser' ? 'settingsKeyboard.contextBrowser' : 'settingsKeyboard.contextDesktop')] : []),
                    ...(!binding.available ? [t('settingsKeyboard.contextUnavailable')] : []),
                ].join(' · ')}
                subtitleLines={0}
                onPress={() => { void props.onChangeShortcut(row, binding.ruleIndex); }}
                accessibilityLabel={t('settingsKeyboard.setCommandAccessibility', { command: title })}
                rightElement={row.hasOverride || row.rules.length > 1 ? <RoundButton testID={`settings-keyboard-shortcut-remove-${row.commandId}-${index}`} size="small" display="secondary" title={t('settingsKeyboard.removeShortcut')} onPress={() => props.onRemoveShortcut(row, binding.ruleIndex)} /> : undefined}
                showChevron={false}
                accessoryLayout="adaptive"
            />
                {isActionKeyboardCommand(row.commandId) ? <Item
                    title={t('settingsKeyboard.targetTitle')}
                    subtitle={t(binding.rule.targetMode === 'ask' ? 'settingsKeyboard.targetAskDescription' : 'settingsKeyboard.targetCurrentDescription')}
                    rightElement={<SegmentedTabBar
                        testIDPrefix={`settings-keyboard-shortcut-target-${row.commandId}-${index}`}
                        role="radiogroup"
                        accessibilityLabel={t('settingsKeyboard.targetTitle')}
                        tabs={[{ id: 'current', label: t('settingsKeyboard.targetCurrent') }, { id: 'ask', label: t('settingsKeyboard.targetAsk') }]}
                        activeTabId={binding.rule.targetMode ?? 'current'}
                        segmentSizing="content"
                        onSelectTab={(targetMode: 'current' | 'ask') => props.onTargetModeChange(row, binding.ruleIndex, targetMode)}
                    />}
                    accessoryLayout="adaptive"
                    showChevron={false}
                /> : null}
            </React.Fragment>)}
            <Item
                title={t('settingsKeyboard.commandEnabledTitle')}
                rightElement={(
                    <Switch
                        testID={`settings-keyboard-shortcut-enabled-${row.commandId}`}
                        value={!row.disabled}
                        onValueChange={(enabled) => props.onEnabledChange(row.commandId, enabled)}
                    />
                )}
                showChevron={false}
            />
            <Item title={t('settingsKeyboard.addShortcut')} rightElement={<RoundButton testID={`settings-keyboard-shortcut-add-${row.commandId}`} size="small" display="secondary" title={t('common.add')} onPress={() => { void props.onChangeShortcut(row, null); }} />} showChevron={false} />
            {row.hasOverride || row.disabled ? (
                <Item
                    testID={`settings-keyboard-shortcut-reset-${row.commandId}`}
                    title={t('settingsKeyboard.resetToDefaultTitle')}
                    subtitle={row.registryDefaultLabel ?? t('settingsKeyboard.noDefaultShortcut')}
                    accessibilityLabel={t('settingsKeyboard.resetCommandAccessibility', { command: title })}
                    accessibilityRole="button"
                    onPress={() => props.onReset(row.commandId)}
                    showChevron={false}
                />
            ) : null}
        </ExpandableItem>
    );

    return setting ? <SettingAnchor setting={setting} showDivider={props.showDivider}>{disclosure}</SettingAnchor> : disclosure;
});
