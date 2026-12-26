import { describe, expect, it } from 'vitest';

import type { KeybindingRule } from '@/keyboard/types';
import type { Settings } from '@/sync/domains/settings/settings';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import { SESSION_ACTION_MARK_UNREAD_ID } from '@happier-dev/protocol/sessions/actions/sessionActionIds';

import {
    buildKeyboardShortcutResetDelta,
    buildKeyboardShortcutSetDelta,
    buildKeyboardShortcutSettingsModel,
    buildKeyboardShortcutToggleDelta,
} from './keyboardShortcutsSettingsModel';

const baseSettings = {
    keyboardSingleKeyShortcutsEnabled: false,
    keyboardShortcutDisabledCommandIdsV1: [],
    keyboardShortcutOverridesV1: {},
} as Pick<
    Settings,
    | 'keyboardSingleKeyShortcutsEnabled'
    | 'keyboardShortcutDisabledCommandIdsV1'
    | 'keyboardShortcutOverridesV1'
>;

// These cases exercise user overrides, not collisions between unrelated
// registry defaults (the browser and composer both declare a Ctrl+R variant).
const isolatedOverrideSettings = {
    ...baseSettings,
    keyboardShortcutDisabledCommandIdsV1: ['browser.reload', 'composer.prompts.open'],
};

describe('keyboardShortcutsSettingsModel', () => {
    it('warns about Linux workspace and window-manager overrides while keeping destination defaults clear', () => {
        for (const binding of ['Alt+F6', 'Ctrl+Alt+ArrowLeft', 'Ctrl+F1']) {
            const model = buildKeyboardShortcutSettingsModel({ settings: { ...baseSettings,
                keyboardShortcutOverridesV1: { 'settings.open': [{ binding }] } },
                platform: 'linux', surface: 'web', webHost: 'browser' });
            expect(model.conflicts.some(conflict => conflict.commandIds.includes('settings.open'))).toBe(true);
        }
        const defaults = buildKeyboardShortcutSettingsModel({ settings: baseSettings, platform: 'linux', surface: 'web', webHost: 'browser' });
        expect(defaults.conflicts.filter(conflict => conflict.commandIds.some(id => id.startsWith('app.destination:')))).toEqual([]);
    });

    it('projects every effective alternative with its source and actual context metadata', () => {
        const model = buildKeyboardShortcutSettingsModel({
            settings: { ...baseSettings, keyboardShortcutOverridesV1: { 'action:review.start': [{ binding: 'Mod+9' }, { binding: 'Alt+9', webHost: 'desktop' }] } },
            platform: 'macos', surface: 'web', webHost: 'browser',
        });
        expect(model.commandRows.find(row => row.commandId === 'action:review.start')).toMatchObject({ source: 'custom', bindings: [
            { rule: { binding: 'Mod+9', allowInEditable: true, nativeConsumable: true }, label: 'Cmd+9', available: true, context: { allowInEditable: true } },
            { rule: { binding: 'Alt+9', webHost: 'desktop' }, label: 'Option+9', available: false, context: { webHost: 'desktop', allowInEditable: false } },
        ] });
    });

    it('keeps browser-reserved warnings out of desktop webviews and honors focused single keys', () => {
        const model = buildKeyboardShortcutSettingsModel({
            settings: { ...baseSettings, keyboardShortcutOverridesV1: { 'settings.open': [{ binding: 'Mod+N' }] } },
            platform: 'macos', surface: 'web', webHost: 'desktop',
        });
        expect(model.conflicts.filter(conflict => conflict.kind === 'browser-reserved')).toEqual([]);
        expect(model.commandRows.find(row => row.commandId === 'media.annotate')?.bindings[0]?.available).toBe(true);
    });
    it('keeps the Session action title when a shortcut has custom keys', () => {
        const commandId = `session.action:${SESSION_ACTION_MARK_UNREAD_ID}`;
        const model = buildKeyboardShortcutSettingsModel({
            settings: { ...baseSettings, keyboardShortcutOverridesV1: { [commandId]: [{ binding: 'Mod+Shift+U' }] } },
            platform: 'macos', surface: 'web',
        });
        expect(model.commandRows.find(row => row.commandId === commandId)).toMatchObject({
            titleKey: 'sessionInfo.markSessionUnread', hasOverride: true,
        });
    });
    it('keeps predecessor override rules readable when a catalog shortcut is added', () => {
        // 0.2 4df6e9e1: registry/keyboardShortcutSettingSchemas.ts accepts this persisted rule shape.
        const overrides = { 'settings.open': [{ binding: 'Mod+,', platforms: ['macos'] as const, blockedSurfaces: ['native'] as const, allowInEditable: true }] };
        const delta = buildKeyboardShortcutSetDelta({ commandId: 'action:review.start', binding: 'Mod+Shift+9', disabledCommandIds: [], overrides });
        expect(accountSettingsParse(delta).keyboardShortcutOverridesV1).toEqual({ ...overrides, 'action:review.start': [{ binding: 'Mod+Shift+9' }] });
    });
    it('lists catalog Actions without defaults and persists their ordinary shortcut overrides', () => {
        const commandId = 'action:review.start';
        const initial = buildKeyboardShortcutSettingsModel({ settings: baseSettings, platform: 'macos', surface: 'web' });
        expect(initial.commandRows.find(row => row.commandId === commandId)).toMatchObject({ bindingValue: null, registryDefaultLabel: null });
        const delta = buildKeyboardShortcutSetDelta({ commandId, binding: 'Mod+Shift+9', disabledCommandIds: [], overrides: {} });
        const configured = buildKeyboardShortcutSettingsModel({ settings: { ...baseSettings, ...delta }, platform: 'macos', surface: 'web' });
        expect(configured.commandRows.find(row => row.commandId === commandId)).toMatchObject({ bindingValue: 'Mod+Shift+9', hasOverride: true });
    });
    it('does not report a command’s host-specific alternative defaults as a conflict with itself', () => {
        const model = buildKeyboardShortcutSettingsModel({
            settings: baseSettings,
            platform: 'macos',
            surface: 'native',
        });

        expect(model.conflicts.filter((conflict) => conflict.commandIds.every(
            (commandId) => commandId === 'composer.prompts.open',
        ))).toEqual([]);
    });

    it('builds command rows from explicit keyboard registry metadata', () => {
        const model = buildKeyboardShortcutSettingsModel({
            settings: baseSettings,
            platform: 'macos',
            surface: 'native',
        });

        expect(model.commandRows.map((row) => row.commandId)).toEqual(expect.arrayContaining([
            'commandPalette.open',
            'composer.sendPending',
            'composer.sendInterrupt',
            'shortcutsHelp.open',
            'session.new',
            'settings.open',
        ]));
        // Queue-send is user-assignable; Mod+Shift+Enter belongs to Interrupt and send.
        expect(model.commandRows.find((row) => row.commandId === 'composer.sendPending')?.defaultLabel).toBeNull();
        expect(model.commandRows.find((row) => row.commandId === 'composer.sendInterrupt')?.defaultLabel).toBe('Cmd+Shift+Enter');
        expect(model.commandRows.find((row) => row.commandId === 'commandPalette.open')?.defaultLabel).toBe('Cmd+K');
        expect(model.commandRows.find((row) => row.commandId === 'settings.open')?.defaultLabel).toBe('Cmd+,');
    });

    it('groups every command once, by the part of the app it acts on, in reading order', () => {
        const model = buildKeyboardShortcutSettingsModel({
            settings: { ...baseSettings, keyboardSingleKeyShortcutsEnabled: true },
            platform: 'macos',
            surface: 'native',
        });

        expect(model.commandGroups.map((group) => group.id).slice(0, 10)).toEqual([
            'general', 'panes', 'sessions', 'composer', 'transcript', 'review', 'splitView', 'browser', 'terminal', 'search',
        ]);
        const groupOf = (commandId: string) => model.commandGroups
            .find((group) => group.rows.some((row) => row.commandId === commandId))?.id;
        expect(groupOf('commandPalette.open')).toBe('general');
        expect(groupOf('workflow.run')).toBe('general');
        expect(groupOf('session.new')).toBe('sessions');
        expect(groupOf('sessions.selection.clear')).toBe('sessions');
        expect(groupOf('permission.cycle')).toBe('composer');
        expect(groupOf('transcript.scroll.top')).toBe('transcript');
        expect(groupOf('workspace.splitRight')).toBe('splitView');
        expect(groupOf('browser.reload')).toBe('browser');
        expect(groupOf('find.open')).toBe('search');
        expect(groupOf('terminal.jump')).toBe('terminal');
        expect(groupOf('panes.main.toggle')).toBe('panes');
        const grouped = model.commandGroups.flatMap((group) => group.rows.map((row) => row.commandId));
        expect([...grouped].sort()).toEqual(model.commandRows.map((row) => row.commandId).sort());
    });

    it('keeps the registry default beside a custom shortcut so the row can say what reset restores', () => {
        const model = buildKeyboardShortcutSettingsModel({
            settings: {
                ...baseSettings,
                keyboardShortcutOverridesV1: { 'commandPalette.open': [{ binding: 'Alt+P' }] },
            },
            platform: 'macos',
            surface: 'native',
        });

        const row = model.commandRows.find((entry) => entry.commandId === 'commandPalette.open');
        expect(row?.defaultLabel).toBe('Option+P');
        expect(row?.registryDefaultLabel).toBe('Cmd+K');
        expect(row?.hasOverride).toBe(true);
    });

    it('shows registry defaults even when single-key shortcuts are currently inactive', () => {
        const model = buildKeyboardShortcutSettingsModel({
            settings: {
                ...baseSettings,
                keyboardSingleKeyShortcutsEnabled: false,
            },
            platform: 'macos',
            surface: 'web',
        });

        expect(model.commandRows.find((row) => row.commandId === 'shortcutsHelp.open')?.defaultLabel).toBe('?');
    });

    it('draws only the shortcuts that apply on this host, each chord once', () => {
        // Toggle light and dark carries a desktop rule, a browser rule and a native rule, all Mod+Shift+L.
        const model = (platform: 'macos' | 'windows' | 'linux', surface: 'web' | 'native', webHost?: 'browser' | 'desktop') =>
            buildKeyboardShortcutSettingsModel({ settings: baseSettings, platform, surface, webHost });
        const toggle = (m: ReturnType<typeof model>) => m.commandRows.find((row) => row.commandId === 'appearance.theme.toggle')!;
        expect(toggle(model('linux', 'web', 'desktop')).bindings.map((b) => b.label)).toEqual(['Ctrl+Shift+L']);
        expect(toggle(model('macos', 'web', 'desktop')).bindings.map((b) => b.label)).toEqual(['Cmd+Shift+L']);
        expect(toggle(model('windows', 'native')).bindings.map((b) => b.label)).toEqual(['Ctrl+Shift+L']);
        // The full rule list stays addressable: an edit of the shown chord writes every effective rule back.
        expect(toggle(model('linux', 'web', 'desktop')).rules.length).toBe(3);
        expect(toggle(model('linux', 'web', 'desktop')).bindings[0]!.ruleIndex).toBe(0);
    });

    it('hides the other hosts’ default chords after the person edits or removes the one shown here', () => {
        const row = (rules?: readonly KeybindingRule[]) => buildKeyboardShortcutSettingsModel({
            settings: {
                ...baseSettings,
                ...(rules ? { keyboardShortcutOverridesV1: { 'appearance.theme.toggle': rules.map(({ platforms, blockedSurfaces, ...rule }) => ({
                    ...rule,
                    ...(platforms ? { platforms: [...platforms] } : {}),
                    ...(blockedSurfaces ? { blockedSurfaces: [...blockedSurfaces] } : {}),
                })) } } : {}),
            },
            platform: 'linux', surface: 'web', webHost: 'desktop',
        }).commandRows.find((entry) => entry.commandId === 'appearance.theme.toggle')!;
        const shown = row();
        const index = shown.bindings[0]!.ruleIndex;
        // An edit or a removal writes the command's other rules back into the override.
        const edited = row(shown.rules.map((rule, at) => at === index ? { ...rule, binding: 'Mod+Alt+Y' } : rule));
        expect(edited.bindings.map((b) => b.label)).toEqual(['Ctrl+Alt+Y']);
        expect(row(shown.rules.filter((_, at) => at !== index)).bindings).toEqual([]);
        // A rule the person wrote for another host stays listed, so it can still be removed.
        expect(row([{ binding: 'Mod+Alt+Y', platforms: ['web'], webHost: 'browser' }]).bindings.map((b) => b.available)).toEqual([false]);
    });

    it('never lists one chord twice for any command on any platform', () => {
        for (const platform of ['macos', 'windows', 'linux'] as const) {
            for (const [surface, webHost] of [['web', 'browser'], ['web', 'desktop'], ['native', undefined]] as const) {
                const model = buildKeyboardShortcutSettingsModel({
                    settings: { ...baseSettings, keyboardSingleKeyShortcutsEnabled: true }, platform, surface, webHost,
                });
                for (const row of model.commandRows) {
                    const labels = row.bindings.map((binding) => binding.label);
                    expect(new Set(labels).size, `${row.commandId} on ${platform}/${surface}/${webHost}`).toBe(labels.length);
                }
            }
        }
    });

    it('lists a single-key command only while the single-key toggle is on', () => {
        const listed = (keyboardSingleKeyShortcutsEnabled: boolean) => buildKeyboardShortcutSettingsModel({
            settings: { ...baseSettings, keyboardSingleKeyShortcutsEnabled },
            platform: 'macos',
            surface: 'web',
        }).commandGroups.flatMap(group => group.rows).map(row => row.commandId);

        expect(listed(false)).not.toContain('shortcutsHelp.open');
        expect(listed(false)).toContain('commandPalette.open');
        expect(listed(true)).toContain('shortcutsHelp.open');
    });

    it('keeps browser defaults usable without workspace tab conflicts', () => {
        const model = buildKeyboardShortcutSettingsModel({
            settings: {
                ...baseSettings,
                keyboardSingleKeyShortcutsEnabled: true,
            },
            platform: 'macos',
            surface: 'web', webHost: 'browser',
        });

        expect(model.commandRows.find((row) => row.commandId === 'commandPalette.open')?.defaultLabel).toBe('Cmd+K');
        expect(model.commandRows.find((row) => row.commandId === 'session.new')?.defaultLabel).toBe('Option+N');
        expect(model.commandRows.find((row) => row.commandId === 'workspace.recent.next')?.defaultLabel).toBe('Option+PageDown');
        expect(model.commandRows.find((row) => row.commandId === 'mode.cycle')?.defaultLabel).toBe('Shift+Tab');
        expect(model.commandRows.find((row) => row.commandId === 'composer.abortConfirm')?.defaultLabel).toBe('Cmd+.');
        expect(model.commandRows.find((row) => row.commandId === 'workspace.tab.new')?.defaultLabel).toBe('Cmd+Option+Y');
        expect(model.commandRows.find((row) => row.commandId === 'workspace.tab.close')?.defaultLabel).toBe('Cmd+Option+W');
        expect(model.conflicts.filter(conflict => conflict.commandIds.some(id => id.startsWith('workspace.tab.')))).toEqual([]);
    });

    it('uses the disabled-command preference for the command palette shortcut enable state', () => {
        const model = buildKeyboardShortcutSettingsModel({
            settings: {
                ...baseSettings,
                keyboardShortcutDisabledCommandIdsV1: ['commandPalette.open'],
            },
            platform: 'macos',
            surface: 'native',
        });

        expect(model.commandRows.find((row) => row.commandId === 'commandPalette.open')?.disabled).toBe(true);
        expect(model.conflicts.some((conflict) => conflict.commandIds.includes('commandPalette.open'))).toBe(false);
    });

    it('detects duplicate override bindings without exposing raw binding values', () => {
        const model = buildKeyboardShortcutSettingsModel({
            settings: {
                ...isolatedOverrideSettings,
                keyboardShortcutOverridesV1: {
                    'commandPalette.open': [{ binding: 'Mod+K' }],
                    'session.new': [{ binding: 'Mod+K' }],
                },
            },
            platform: 'windows',
            surface: 'native',
        });

        expect(model.conflicts).toEqual([
            {
                id: 'duplicate:commandPalette.open:session.new',
                kind: 'duplicate',
                commandIds: ['commandPalette.open', 'session.new'],
            },
        ]);
    });

    it('does not report duplicates for bindings isolated to different shortcut scopes', () => {
        const model = buildKeyboardShortcutSettingsModel({
            settings: {
                ...isolatedOverrideSettings,
                keyboardShortcutOverridesV1: {
                    'session.visible.next': [{ binding: 'Alt+ArrowDown', conflictScope: 'sessionNavigation' }],
                    'workspace.focusDown': [{ binding: 'Alt+ArrowDown', conflictScope: 'workspace' }],
                },
            },
            platform: 'macos',
            surface: 'native',
        });

        expect(model.conflicts).toEqual([]);
    });

    it('still reports duplicates within the same shortcut scope', () => {
        const model = buildKeyboardShortcutSettingsModel({
            settings: {
                ...isolatedOverrideSettings,
                keyboardShortcutOverridesV1: {
                    'workspace.focusDown': [{ binding: 'Alt+ArrowDown', conflictScope: 'workspace' }],
                    'workspace.focusUp': [{ binding: 'Alt+ArrowDown', conflictScope: 'workspace' }],
                },
            },
            platform: 'macos',
            surface: 'native',
        });

        expect(model.conflicts).toEqual([
            {
                id: 'duplicate:workspace.focusDown:workspace.focusUp',
                kind: 'duplicate',
                commandIds: ['workspace.focusDown', 'workspace.focusUp'],
            },
        ]);
    });

    it('detects browser-reserved conflicts by semantic binding equivalence', () => {
        const model = buildKeyboardShortcutSettingsModel({
            settings: {
                ...baseSettings,
                keyboardShortcutOverridesV1: {
                    // Browsers let a page take Cmd+K (Search's default); Cmd+S stays the browser's.
                    'commandPalette.open': [{ binding: 'Command+S' }],
                    'session.new': [{ binding: 'Command+Shift+N' }],
                },
            },
            platform: 'macos',
            surface: 'web',
        });

        expect(model.conflicts).toEqual([
            {
                id: 'browser-reserved:commandPalette.open',
                kind: 'browser-reserved',
                commandIds: ['commandPalette.open'],
            },
            {
                id: 'browser-reserved:session.new',
                kind: 'browser-reserved',
                commandIds: ['session.new'],
            },
        ]);
    });

    it('builds disable and reset deltas without touching unrelated commands', () => {
        expect(buildKeyboardShortcutToggleDelta(['commandPalette.open'], 'session.new', true)).toEqual({
            keyboardShortcutDisabledCommandIdsV1: ['commandPalette.open', 'session.new'],
        });
        expect(buildKeyboardShortcutToggleDelta(['commandPalette.open', 'session.new'], 'commandPalette.open', false)).toEqual({
            keyboardShortcutDisabledCommandIdsV1: ['session.new'],
        });

        expect(buildKeyboardShortcutResetDelta({
            disabledCommandIds: ['commandPalette.open', 'session.new'],
            overrides: {
                'commandPalette.open': [{ binding: 'Mod+K' }],
                'session.new': [{ binding: 'Mod+Shift+N' }],
            },
            commandId: 'commandPalette.open',
        })).toEqual({
            keyboardShortcutDisabledCommandIdsV1: ['session.new'],
            keyboardShortcutOverridesV1: {
                'session.new': [{ binding: 'Mod+Shift+N' }],
            },
        });
    });

    it('builds set deltas that store a validated override and re-enable the command', () => {
        expect(buildKeyboardShortcutSetDelta({
            disabledCommandIds: ['commandPalette.open', 'session.new'],
            overrides: {
                'session.new': [{ binding: 'Mod+Shift+N' }],
            },
            commandId: 'session.new',
            binding: ' Alt+S ',
        })).toEqual({
            keyboardShortcutDisabledCommandIdsV1: ['commandPalette.open'],
            keyboardShortcutOverridesV1: {
                'session.new': [{ binding: 'Alt+S' }],
            },
        });

        expect(buildKeyboardShortcutSetDelta({
            disabledCommandIds: ['commandPalette.open'],
            overrides: {},
            commandId: 'commandPalette.open',
            binding: 'Mod+',
        })).toBeNull();
    });
});
