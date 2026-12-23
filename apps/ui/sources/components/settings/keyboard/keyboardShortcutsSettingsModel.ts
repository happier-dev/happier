import { resolveKeyboardCommands } from '@/keyboard/commands';
import { browserShortcutConflicts, formatKeybindingLabel, keybindingRulesAreSemanticallyEqual, parseKeybindingRule } from '@/keyboard/bindings';
import { getEffectiveKeyboardBindings, getKeybindingAvailabilityFailure, isKeybindingRuleAvailable, resolveKeyboardWebHost } from '@/keyboard/runtime';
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
import {
    KEYBOARD_SHORTCUT_COMMAND_GROUP_ORDER,
    resolveKeyboardShortcutCommandGroupId,
    type KeyboardShortcutCommandGroupId,
} from '@/keyboard/commandGroups';

export type KeyboardShortcutSettingsConflict = Readonly<{
    id: string;
    kind: 'browser-reserved' | 'duplicate';
    commandIds: readonly KeyboardCommandId[];
}>;

export type KeyboardShortcutBindingSource = 'default' | 'custom' | 'plugin';

export type KeyboardShortcutSettingsBinding = Readonly<{
    rule: KeybindingRule;
    /** Where the rule sits in the command's full effective list, which edits and removals address. */
    ruleIndex: number;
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
    /** The shortcuts that apply on this platform and host, each label once. */
    bindings: readonly KeyboardShortcutSettingsBinding[];
    /** Every effective rule, other platforms' included: an edit writes them all back. */
    rules: readonly KeybindingRule[];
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

export {
    KEYBOARD_SHORTCUT_COMMAND_GROUP_ORDER,
    resolveKeyboardShortcutCommandGroupId,
    type KeyboardShortcutCommandGroupId,
} from '@/keyboard/commandGroups';

export type KeyboardShortcutSettingsCommandGroup = Readonly<{
    id: KeyboardShortcutCommandGroupId;
    rows: readonly KeyboardShortcutSettingsCommandRow[];
}>;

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


function resolveApplicableBrowserShortcutConflicts(params: Readonly<{
    surface: KeyboardSurface;
    webHost?: KeyboardWebHost;
    platform: KeyboardPlatform;
}>) {
    if (params.surface !== 'web' || (params.webHost ?? resolveKeyboardWebHost()) !== 'browser') return null;
    const userAgent = typeof navigator === 'undefined' ? '' : navigator.userAgent;
    const applicable = browserShortcutConflicts.filter((entry) => (
        entry.platforms.includes('web')
        && (!entry.hostPlatforms || entry.hostPlatforms.includes(params.platform))
        && (!entry.userAgentPattern || entry.userAgentPattern.test(userAgent))
        && (!entry.excludedUserAgentPattern || !entry.excludedUserAgentPattern.test(userAgent))
    ));
    return applicable.length > 0 ? applicable : null;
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
    const applicableBrowserConflicts = resolveApplicableBrowserShortcutConflicts({
        surface: params.surface,
        webHost: params.webHost,
        platform: params.platform,
    });
    const browserConflicts: KeyboardShortcutSettingsConflict[] = [];
    const commandIdsByLabel = new Map<string, Set<KeyboardCommandId>>();
    const rowsByGroupId = new Map<KeyboardShortcutCommandGroupId, KeyboardShortcutSettingsCommandRow[]>();
    const commandRows: KeyboardShortcutSettingsCommandRow[] = new Array(commands.length);

    for (let i = 0; i < commands.length; i += 1) {
        const command = commands[i]!;
        const disabled = disabledIds.has(command.id);
        const hasOverride = Boolean(overrides[command.id]?.length);
        const source: KeyboardShortcutBindingSource = hasOverride ? 'custom'
            : command.id.startsWith('action:') && parseQualifiedPluginActionId(command.id.slice('action:'.length)) ? 'plugin' : 'default';
        const effectiveRules = getEffectiveKeyboardBindings(command.id, overrides);
        const registryRules = hasOverride ? getEffectiveKeyboardBindings(command.id, {}) : effectiveRules;
        const bindings: KeyboardShortcutSettingsBinding[] = [];
        const shownLabels = new Set<string>();
        let firstAvailableRule: KeybindingRule | null = null;
        let hasBrowserConflict = false;
        let heldBySingleKeyToggle = 0;

        for (let b = 0; b < effectiveRules.length; b += 1) {
            const rule = effectiveRules[b]!;
            const failure = getKeybindingAvailabilityFailure(rule, {
                commandId: command.id,
                platform: params.platform,
                surface: params.surface,
                webHost: params.webHost,
                singleKeyShortcutsEnabled,
            });
            const available = failure === null;
            const label = formatKeybindingLabel(rule, params.platform);
            // The registry's rules for another platform or host are not shortcuts here, and a default chord shows once.
            // An edit writes the command's other registry rules back into the override, so they are recognised there too.
            // A rule the person wrote stays listed, with its "not available here" note, so it can still be removed.
            if (!hasOverride || registryRules.some(({ binding, webHost }) => binding === rule.binding && webHost === rule.webHost)) {
                if (failure === 'platform' || failure === 'host' || shownLabels.has(label)) continue;
                shownLabels.add(label);
            }
            if (failure === 'single-key') heldBySingleKeyToggle += 1;
            bindings.push({
                rule,
                ruleIndex: b,
                label,
                source,
                available,
                context: {
                    scope: rule.conflictScope ?? null,
                    allowInEditable: rule.allowInEditable === true,
                    platforms: rule.platforms ?? null,
                    blockedSurfaces: rule.blockedSurfaces ?? null,
                    webHost: rule.webHost ?? null,
                    singleKeyScope: command.singleKeyScope ?? null,
                },
            });
            if (available) {
                if (firstAvailableRule === null) firstAvailableRule = rule;
                if (!disabled) {
                    if (applicableBrowserConflicts && !hasBrowserConflict) {
                        for (let c = 0; c < applicableBrowserConflicts.length; c += 1) {
                            if (keybindingRulesAreSemanticallyEqual(rule, applicableBrowserConflicts[c]!.binding, params.platform)) {
                                hasBrowserConflict = true;
                                break;
                            }
                        }
                    }
                    const conflictScope = rule.conflictScope ?? 'global';
                    const dupKey = `${conflictScope}:${formatKeybindingLabel(parseKeybindingRule(rule), params.platform)}`;
                    let seenIds = commandIdsByLabel.get(dupKey);
                    if (seenIds === undefined) {
                        seenIds = new Set<KeyboardCommandId>();
                        commandIdsByLabel.set(dupKey, seenIds);
                    }
                    seenIds.add(command.id);
                }
            }
        }

        if (hasBrowserConflict) {
            browserConflicts.push({
                id: `browser-reserved:${command.id}`,
                kind: 'browser-reserved',
                commandIds: [command.id],
            });
        }

        const effectiveBinding = firstAvailableRule ?? bindings[0]?.rule ?? null;
        const defaultLabel = firstAvailableRule !== null
            ? bindings.find((b) => b.rule === firstAvailableRule)!.label
            : bindings[0]?.label ?? null;

        let registryDefaultLabel: string | null;
        if (!hasOverride) {
            registryDefaultLabel = defaultLabel;
        } else {
            let registryBinding: KeybindingRule | null = null;
            for (let r = 0; r < registryRules.length; r += 1) {
                const candidate = registryRules[r]!;
                if (isKeybindingRuleAvailable(candidate, {
                    commandId: command.id,
                    platform: params.platform,
                    surface: params.surface,
                    webHost: params.webHost,
                    singleKeyShortcutsEnabled,
                })) {
                    registryBinding = candidate;
                    break;
                }
            }
            registryBinding ??= registryRules[0] ?? null;
            registryDefaultLabel = registryBinding ? formatKeybindingLabel(registryBinding, params.platform) : null;
        }

        const row: KeyboardShortcutSettingsCommandRow = {
            commandId: command.id,
            bindings,
            rules: effectiveRules,
            source,
            titleKey: command.settingsTitleKey,
            ...(command.available === undefined ? {} : { available: command.available }),
            ...(command.settingsTitle ? { title: command.settingsTitle } : {}),
            bindingValue: effectiveBinding?.binding ?? null,
            defaultLabel,
            registryDefaultLabel,
            disabled,
            hasOverride,
        };
        commandRows[i] = row;
        // While the single-key toggle is Off these keys do nothing: the toggle above is the one place that speaks of them.
        if (bindings.length > 0 && heldBySingleKeyToggle === bindings.length) continue;

        const groupId = resolveKeyboardShortcutCommandGroupId(command.id);
        let groupRows = rowsByGroupId.get(groupId);
        if (groupRows === undefined) {
            groupRows = [];
            rowsByGroupId.set(groupId, groupRows);
        }
        groupRows.push(row);
    }

    const commandGroups: KeyboardShortcutSettingsCommandGroup[] = [];
    for (let i = 0; i < KEYBOARD_SHORTCUT_COMMAND_GROUP_ORDER.length; i += 1) {
        const id = KEYBOARD_SHORTCUT_COMMAND_GROUP_ORDER[i]!;
        const rows = rowsByGroupId.get(id);
        if (rows && rows.length > 0) {
            commandGroups.push({ id, rows });
        }
    }

    const duplicateConflicts: KeyboardShortcutSettingsConflict[] = [];
    for (const idSet of commandIdsByLabel.values()) {
        if (idSet.size > 1) {
            const sortedIds = [...idSet].sort(commandIdSort);
            duplicateConflicts.push({
                id: `duplicate:${sortedIds.join(':')}`,
                kind: 'duplicate',
                commandIds: sortedIds,
            });
        }
    }

    return {
        singleKeyShortcutsEnabled,
        commandRows,
        commandGroups,
        conflicts: [...browserConflicts, ...duplicateConflicts],
    };
}

export { buildKeyboardShortcutToggleDelta, buildKeyboardShortcutResetDelta, buildKeyboardShortcutSetDelta } from '@happier-dev/protocol/actions/settings/keyboardPreferenceMutations';
