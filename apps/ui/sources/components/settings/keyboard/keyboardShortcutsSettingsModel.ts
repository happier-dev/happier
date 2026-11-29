import { resolveKeyboardCommands } from '@/keyboard/commands';
import { browserShortcutConflicts, formatKeybindingLabel, keybindingRulesAreSemanticallyEqual, parseKeybindingRule } from '@/keyboard/bindings';
import { getEffectiveKeyboardBindings, isKeybindingRuleAvailable, resolveKeyboardWebHost } from '@/keyboard/runtime';
import type {
    KeyboardCommandId,
    KeyboardCommand,
    KeyboardCommandSettingsTitleKey,
    KeyboardPlatform,
    KeyboardSurface,
    KeyboardWebHost,
    KeybindingRule,
} from '@/keyboard/types';
import type { Settings } from '@/sync/domains/settings/settings';
import { parseQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';

export type KeyboardShortcutSettingsConflict = Readonly<{
    id: string;
    kind: 'browser-reserved' | 'duplicate';
    commandIds: readonly KeyboardCommandId[];
}>;

export type KeyboardShortcutBindingSource = 'default' | 'custom' | 'plugin';

export type KeyboardShortcutSettingsBinding = Readonly<{
    rule: KeybindingRule;
    label: string;
    source: KeyboardShortcutBindingSource;
    available: boolean;
    context: Readonly<{
        /** Diagnostic collision scope, not an executable focus predicate. */
        scope: string | null;
        allowInEditable: boolean;
        platforms: readonly KeyboardPlatform[] | null;
        blockedSurfaces: readonly KeyboardSurface[] | null;
        webHost: KeyboardWebHost | null;
        singleKeyScope: 'focused' | null;
    }>;
}>;

export type KeyboardShortcutSettingsCommandRow = Readonly<{
    commandId: KeyboardCommandId;
    available?: boolean;
    bindings: readonly KeyboardShortcutSettingsBinding[];
    source: KeyboardShortcutBindingSource;
    titleKey: KeyboardCommandSettingsTitleKey;
    title?: string;
    bindingValue: string | null;
    /** The shortcut that runs the command now (a custom one when set, else the registry default). */
    defaultLabel: string | null;
    /** The registry default, which reset restores. */
    registryDefaultLabel: string | null;
    disabled: boolean;
    hasOverride: boolean;
}>;

/** The part of the app a command acts on; settings list commands under these headings. */
export type KeyboardShortcutCommandGroupId = 'general' | 'panes' | 'sessions' | 'composer' | 'transcript' | 'splitView' | 'browser' | 'review' | 'terminal' | 'search' | 'files' | 'code' | 'annotate';

export type KeyboardShortcutSettingsCommandGroup = Readonly<{
    id: KeyboardShortcutCommandGroupId;
    rows: readonly KeyboardShortcutSettingsCommandRow[];
}>;

export const KEYBOARD_SHORTCUT_COMMAND_GROUP_ORDER: readonly KeyboardShortcutCommandGroupId[] = [
    'general', 'panes', 'sessions', 'composer', 'transcript', 'review', 'splitView', 'browser', 'terminal', 'search', 'files', 'code', 'annotate',
];

/** Commands are grouped by their id's area; anything new and unrecognised lands under General. */
export function resolveKeyboardShortcutCommandGroupId(commandId: KeyboardCommandId): KeyboardShortcutCommandGroupId {
    if (commandId === 'session.model.choose') return 'composer';
    if (commandId.startsWith('session.action:')) return 'sessions';
    if (commandId.startsWith('annotation.') || commandId === 'media.annotate') return 'annotate';
    if (commandId.startsWith('review.') || commandId === 'editor.selection.ask' || commandId === 'files.track.toggle' || commandId === 'file.blame.toggle') return 'review';
    const area = commandId.split('.')[0];
    switch (area) {
        case 'shell':
        case 'panes':
            return 'panes';
        case 'terminal':
            return 'terminal';
        case 'find':
        case 'search':
            return 'search';
        case 'files':
        case 'media':
            return 'files';
        case 'code':
            return 'code';
        case 'session':
        case 'sessions':
        case 'sessionList':
            return 'sessions';
        case 'composer':
        case 'mode':
        case 'permission':
            return 'composer';
        case 'transcript':
            return 'transcript';
        case 'workspace':
            return 'splitView';
        case 'browser':
            return 'browser';
        default:
            return 'general';
    }
}

export type KeyboardShortcutSettingsModel = Readonly<{
    singleKeyShortcutsEnabled: boolean;
    commandRows: readonly KeyboardShortcutSettingsCommandRow[];
    commandGroups: readonly KeyboardShortcutSettingsCommandGroup[];
    conflicts: readonly KeyboardShortcutSettingsConflict[];
}>;

type ShortcutSettingsSubset = Pick<
    Settings,
    | 'keyboardSingleKeyShortcutsEnabled'
    | 'keyboardShortcutDisabledCommandIdsV1'
    | 'keyboardShortcutOverridesV1'
>;


function commandIdSort(left: KeyboardCommandId, right: KeyboardCommandId): number {
    return left.localeCompare(right);
}

function getActiveEffectiveBindings(params: Readonly<{
    commandId: KeyboardCommandId;
    overrides: Readonly<Record<string, readonly KeybindingRule[]>>;
    platform: KeyboardPlatform;
    surface: KeyboardSurface;
    webHost?: KeyboardWebHost;
    singleKeyShortcutsEnabled: boolean;
}>): readonly KeybindingRule[] {
    return getEffectiveKeyboardBindings(params.commandId, params.overrides)
        .filter((binding) => isKeybindingRuleAvailable(binding, {
            commandId: params.commandId,
            platform: params.platform,
            surface: params.surface,
            webHost: params.webHost,
            singleKeyShortcutsEnabled: params.singleKeyShortcutsEnabled,
        }));
}


function buildBrowserReservedConflicts(params: Readonly<{
    commands: readonly KeyboardCommand[];
    surface: KeyboardSurface;
    webHost?: KeyboardWebHost;
    platform: KeyboardPlatform;
    disabledIds: ReadonlySet<string>;
    overrides: Readonly<Record<string, readonly KeybindingRule[]>>;
    singleKeyShortcutsEnabled: boolean;
}>): readonly KeyboardShortcutSettingsConflict[] {
    if (params.surface !== 'web' || (params.webHost ?? resolveKeyboardWebHost()) !== 'browser') return [];

    return params.commands.flatMap((command) => {
        if (params.disabledIds.has(command.id)) return [];
        const activeBindings = getActiveEffectiveBindings({
            commandId: command.id,
            overrides: params.overrides,
            platform: params.platform,
            surface: params.surface,
            webHost: params.webHost,
            singleKeyShortcutsEnabled: params.singleKeyShortcutsEnabled,
        });
        const hasConflict = activeBindings.some((binding) => browserShortcutConflicts.some((entry) => (
            entry.platforms.includes('web')
            && (!entry.hostPlatforms || entry.hostPlatforms.includes(params.platform))
            && (!entry.userAgentPattern || entry.userAgentPattern.test(typeof navigator === 'undefined' ? '' : navigator.userAgent))
            && (!entry.excludedUserAgentPattern || !entry.excludedUserAgentPattern.test(typeof navigator === 'undefined' ? '' : navigator.userAgent))
            && keybindingRulesAreSemanticallyEqual(binding, entry.binding, params.platform)
        )));
        return hasConflict
            ? [{ id: `browser-reserved:${command.id}`, kind: 'browser-reserved' as const, commandIds: [command.id] }]
            : [];
    });
}

function buildDuplicateBindingConflicts(params: Readonly<{
    commands: readonly KeyboardCommand[];
    platform: KeyboardPlatform;
    surface: KeyboardSurface;
    webHost?: KeyboardWebHost;
    disabledIds: ReadonlySet<string>;
    overrides: Readonly<Record<string, readonly KeybindingRule[]>>;
    singleKeyShortcutsEnabled: boolean;
}>): readonly KeyboardShortcutSettingsConflict[] {
    const commandIdsByLabel = new Map<string, KeyboardCommandId[]>();

    for (const command of params.commands) {
        if (params.disabledIds.has(command.id)) continue;
        for (const binding of getActiveEffectiveBindings({
            commandId: command.id,
            overrides: params.overrides,
            platform: params.platform,
            surface: params.surface,
            webHost: params.webHost,
            singleKeyShortcutsEnabled: params.singleKeyShortcutsEnabled,
        })) {
            const conflictScope = binding.conflictScope ?? 'global';
            const label = `${conflictScope}:${formatKeybindingLabel(parseKeybindingRule(binding), params.platform)}`;
            const current = commandIdsByLabel.get(label) ?? [];
            if (!current.includes(command.id)) current.push(command.id);
            commandIdsByLabel.set(label, current);
        }
    }

    return Array.from(commandIdsByLabel.values())
        .map((commandIds) => [...commandIds].sort(commandIdSort))
        .filter((commandIds) => commandIds.length > 1)
        .map((commandIds) => ({
            id: `duplicate:${commandIds.join(':')}`,
            kind: 'duplicate' as const,
            commandIds,
        }));
}

export function buildKeyboardShortcutSettingsModel(params: Readonly<{
    commands?: readonly KeyboardCommand[];
    settings: ShortcutSettingsSubset;
    platform: KeyboardPlatform;
    surface: KeyboardSurface;
    webHost?: KeyboardWebHost;
}>): KeyboardShortcutSettingsModel {
    const disabledIds = new Set(params.settings.keyboardShortcutDisabledCommandIdsV1);
    const overrides = params.settings.keyboardShortcutOverridesV1;
    const commands = params.commands ?? resolveKeyboardCommands(overrides);
    const singleKeyShortcutsEnabled = params.settings.keyboardSingleKeyShortcutsEnabled === true;
    const commandRows = commands.map((command): KeyboardShortcutSettingsCommandRow => {
        const hasOverride = Boolean(overrides[command.id]?.length);
        const source: KeyboardShortcutBindingSource = hasOverride ? 'custom'
            : command.id.startsWith('action:') && parseQualifiedPluginActionId(command.id.slice('action:'.length)) ? 'plugin' : 'default';
        const bindings = getEffectiveKeyboardBindings(command.id, overrides).map((rule): KeyboardShortcutSettingsBinding => ({
            rule,
            label: formatKeybindingLabel(rule, params.platform),
            source,
            available: isKeybindingRuleAvailable(rule, { ...params, commandId: command.id, singleKeyShortcutsEnabled }),
            context: {
                scope: rule.conflictScope ?? null,
                allowInEditable: rule.allowInEditable === true,
                platforms: rule.platforms ?? null,
                blockedSurfaces: rule.blockedSurfaces ?? null,
                webHost: rule.webHost ?? null,
                singleKeyScope: command.singleKeyScope ?? null,
            },
        }));
        const effectiveBinding = bindings.find(binding => binding.available)?.rule ?? bindings[0]?.rule ?? null;
        const defaultLabel = effectiveBinding
            ? formatKeybindingLabel(effectiveBinding, params.platform)
            : null;
        const registryBinding = getActiveEffectiveBindings({
            commandId: command.id,
            overrides: {},
            platform: params.platform,
            surface: params.surface,
            webHost: params.webHost,
            singleKeyShortcutsEnabled,
        })[0] ?? getEffectiveKeyboardBindings(command.id, {})[0] ?? null;
        return {
            commandId: command.id,
            bindings,
            source,
            titleKey: command.settingsTitleKey,
            ...(command.available === undefined ? {} : { available: command.available }),
            ...(command.settingsTitle ? { title: command.settingsTitle } : {}),
            bindingValue: effectiveBinding?.binding ?? null,
            defaultLabel,
            registryDefaultLabel: registryBinding ? formatKeybindingLabel(registryBinding, params.platform) : null,
            disabled: disabledIds.has(command.id),
            hasOverride,
        };
    });

    return {
        singleKeyShortcutsEnabled,
        commandRows,
        commandGroups: KEYBOARD_SHORTCUT_COMMAND_GROUP_ORDER
            .map((id) => ({ id, rows: commandRows.filter((row) => resolveKeyboardShortcutCommandGroupId(row.commandId) === id) }))
            .filter((group) => group.rows.length > 0),
        conflicts: [
            ...buildBrowserReservedConflicts({
                commands,
                surface: params.surface,
                webHost: params.webHost,
                platform: params.platform,
                disabledIds,
                overrides,
                singleKeyShortcutsEnabled,
            }),
            ...buildDuplicateBindingConflicts({
                commands,
                platform: params.platform,
                surface: params.surface,
                webHost: params.webHost,
                disabledIds,
                overrides,
                singleKeyShortcutsEnabled,
            }),
        ],
    };
}

export { buildKeyboardShortcutToggleDelta, buildKeyboardShortcutResetDelta, buildKeyboardShortcutSetDelta } from '@happier-dev/protocol/actions/settings/keyboardPreferenceMutations';
