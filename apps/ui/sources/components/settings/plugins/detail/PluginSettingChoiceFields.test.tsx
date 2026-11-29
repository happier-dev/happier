import * as React from 'react';
import { Pressable } from 'react-native';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type {
    ResolvedPluginProjectionEditableSettingField as PluginProjectionEditableSettingField,
    ResolvedPluginProjectionEditableSettingsGroup as PluginProjectionEditableSettingsGroup,
} from '@/agents/backendCatalog/daemonContributionRegistryProjectionAdapters';
import { pressTestInstance, renderScreen } from '@/dev/testkit';

import { installSettingsViewCommonModuleMocks } from '../../settingsViewTestHelpers';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

installSettingsViewCommonModuleMocks();

// The field intentionally exercises the real shared Dropdown/Item path. Load
// that graph once after its boundary mocks are installed so transform work is
// collection time rather than an unrelated per-test timeout.
const { PluginSettingMultiSelectField, PluginSettingSelectField, PluginSettingSwitchField } = await import('./PluginSettingChoiceFields');
const { Switch } = await import('@/components/ui/forms/Switch');
const { Item } = await import('@/components/ui/lists/Item');
const { DropdownMenu } = await import('@/components/ui/forms/dropdown/DropdownMenu');
const { SegmentedChoiceItem } = await import('@/components/ui/lists/SegmentedChoiceItem');
const { SegmentedTabBar } = await import('@/components/ui/navigation/SegmentedTabBar');

afterEach(() => {
    vi.unstubAllGlobals();
});

const GROUP: PluginProjectionEditableSettingsGroup = {
    id: 'acme.settings',
    pluginId: 'acme.plugin',
    version: 1,
    title: 'Acme settings',
    scope: { kind: 'daemon' },
    presentation: { sections: [], subagentSections: [] },
    target: { kind: 'plugin' },
    fields: [],
};

const SELECT_FIELD: PluginProjectionEditableSettingField = {
    key: 'mode',
    control: 'select',
    secretCustody: null,
    valueType: 'string',
    valueSchema: { type: 'string' },
    title: 'Execution mode',
    subtitle: 'Choose how this plugin runs.',
    redaction: 'none',
    clearWhenEmpty: 'persist',
    defaultValue: 'safe',
    presentation: {
        options: [
            { value: 'safe', title: 'Safe', description: 'Use conservative defaults.' },
            { value: 'fast', title: 'Fast', description: 'Prioritize speed.' },
        ],
    },
};

// More than four options stay a field select (the dropdown path).
const EXTRA_OPTIONS = [
    { value: 'balanced', title: 'Balanced', description: 'Trade speed for care.' },
    { value: 'thorough', title: 'Thorough', description: 'Check everything twice.' },
    { value: 'custom', title: 'Custom', description: 'Use the plugin’s own profile.' },
];
const DROPDOWN_FIELD: PluginProjectionEditableSettingField = {
    ...SELECT_FIELD,
    presentation: { options: [...(SELECT_FIELD.presentation?.options ?? []), ...EXTRA_OPTIONS] },
};

const DISABLED_REASON = 'Enable this capability in the plugin manifest.';

describe('PluginSettingSwitchField', () => {
    it('preserves the ordinary field presentation snapshot across shared-renderer extraction', async () => {
        const screen = await renderScreen(
            <>
                <PluginSettingSwitchField pluginId="acme.plugin" group={GROUP}
                    field={{ ...SELECT_FIELD, control: 'switch', valueType: 'boolean', defaultValue: false }}
                    value={true} disabled={false} onChangeValue={() => {}} />
                <PluginSettingSelectField pluginId="acme.plugin" group={GROUP} field={DROPDOWN_FIELD}
                    value="safe" disabled={false} onChangeValue={() => {}} />
                <PluginSettingMultiSelectField pluginId="acme.plugin" group={GROUP}
                    field={{ ...SELECT_FIELD, control: 'multiSelect' }}
                    value={['safe']} disabled={false} onChangeValue={() => {}} />
            </>,
        );
        const dropdown = screen.findAllByType(DropdownMenu)[0];
        expect({
            rows: screen.findAllByType(Item).map((node) => ({
                title: node.props.title,
                subtitle: node.props.subtitle,
                showChevron: node.props.showChevron,
                rightElementOutsidePressable: node.props.rightElementOutsidePressable,
            })),
            switches: screen.findAllByType(Switch).map((node) => ({
                value: node.props.value,
                disabled: node.props.disabled,
                accessibilityLabel: node.props.accessibilityLabel,
            })),
            select: {
                selectedId: dropdown?.props.selectedId,
                items: dropdown?.props.items,
                variant: dropdown?.props.variant,
                rowKind: dropdown?.props.rowKind,
                showSelectedSubtitle: dropdown?.props.itemTrigger.showSelectedSubtitle,
            },
        }).toMatchInlineSnapshot(`
          {
            "rows": [
              {
                "rightElementOutsidePressable": true,
                "showChevron": false,
                "subtitle": "Choose how this plugin runs.",
                "title": "Execution mode",
              },
              {
                "rightElementOutsidePressable": undefined,
                "showChevron": false,
                "subtitle": "Safe",
                "title": "Execution mode",
              },
              {
                "rightElementOutsidePressable": true,
                "showChevron": false,
                "subtitle": "Use conservative defaults.",
                "title": "Safe",
              },
              {
                "rightElementOutsidePressable": true,
                "showChevron": false,
                "subtitle": "Prioritize speed.",
                "title": "Fast",
              },
            ],
            "select": {
              "items": [
                {
                  "accessibilityLabel": "Safe. Use conservative defaults.",
                  "id": ""safe"",
                  "subtitle": "Use conservative defaults.",
                  "title": "Safe",
                },
                {
                  "accessibilityLabel": "Fast. Prioritize speed.",
                  "id": ""fast"",
                  "subtitle": "Prioritize speed.",
                  "title": "Fast",
                },
                {
                  "accessibilityLabel": "Balanced. Trade speed for care.",
                  "id": ""balanced"",
                  "subtitle": "Trade speed for care.",
                  "title": "Balanced",
                },
                {
                  "accessibilityLabel": "Thorough. Check everything twice.",
                  "id": ""thorough"",
                  "subtitle": "Check everything twice.",
                  "title": "Thorough",
                },
                {
                  "accessibilityLabel": "Custom. Use the plugin’s own profile.",
                  "id": ""custom"",
                  "subtitle": "Use the plugin’s own profile.",
                  "title": "Custom",
                },
              ],
              "rowKind": "item",
              "selectedId": ""safe"",
              "showSelectedSubtitle": false,
              "variant": "selectable",
            },
            "switches": [
              {
                "accessibilityLabel": "Execution mode",
                "disabled": false,
                "value": true,
              },
              {
                "accessibilityLabel": "Safe. Use conservative defaults.",
                "disabled": false,
                "value": true,
              },
              {
                "accessibilityLabel": "Fast. Prioritize speed.",
                "disabled": false,
                "value": false,
              },
            ],
          }
        `);
    });

    it('exposes an author-declared disabled reason visibly and as an accessibility hint', async () => {
        const screen = await renderScreen(
            <PluginSettingSwitchField
                pluginId="acme.plugin"
                group={GROUP}
                field={{ ...SELECT_FIELD, control: 'switch', valueType: 'boolean', defaultValue: false }}
                value={false}
                disabled
                disabledReason={DISABLED_REASON}
                onChangeValue={() => {}}
            />,
        );

        expect(screen.getTextContent()).toContain(DISABLED_REASON);
        expect(screen.findAllByType(Switch)[0]?.props.accessibilityHint).toBe(DISABLED_REASON);
    });
});

const NULLABLE_SELECT_FIELD: PluginProjectionEditableSettingField = {
    ...SELECT_FIELD,
    valueSchema: { anyOf: [{ type: 'string' }, { type: 'null' }] },
    presentation: {
        options: [
            { value: null, title: 'Inherit', description: 'Follow the workspace choice.' },
            { value: 'safe', title: 'Safe', description: 'Use conservative defaults.' },
            { value: 'fast', title: 'Fast', description: 'Prioritize speed.' },
        ],
    },
};

const NULLABLE_DROPDOWN_FIELD: PluginProjectionEditableSettingField = {
    ...NULLABLE_SELECT_FIELD,
    presentation: { options: [...(NULLABLE_SELECT_FIELD.presentation?.options ?? []), ...EXTRA_OPTIONS] },
};

function findDisabledSelectTrigger(screen: Awaited<ReturnType<typeof renderScreen>>) {
    return screen.findAllByType(Pressable).find((node) => (
        node.props.disabled === true
        && node.props['aria-label'] === 'Execution mode. Safe'
    )) ?? null;
}

describe('PluginSettingSelectField · two to four options (segmented row)', () => {
    const segmentedBar = (screen: Awaited<ReturnType<typeof renderScreen>>) => screen.findAllByType(SegmentedTabBar)[0];

    it('reuses the segmented options for unrelated renders and applies a new selection', async () => {
        const change = vi.fn();
        const render = (value: string) => (
            <PluginSettingSelectField pluginId="acme.plugin" group={GROUP} field={SELECT_FIELD}
                value={value} disabled={false} onChangeValue={change} />
        );
        const screen = await renderScreen(render('safe'));
        const initial = segmentedBar(screen)?.props.tabs;
        const identities = new Set([initial]);

        for (let index = 0; index < 3; index += 1) {
            await screen.update(render('safe'));
            identities.add(segmentedBar(screen)?.props.tabs);
        }

        expect(initial).toHaveLength(2);
        expect(identities.size).toBe(1);
        await screen.update(render('fast'));
        expect(segmentedBar(screen)?.props.activeTabId).toBe('"fast"');
    });

    it('draws one segmented row, never a dropdown, with the field description under its title', async () => {
        const onChangeValue = vi.fn();
        const screen = await renderScreen(
            <PluginSettingSelectField pluginId="acme.plugin" group={GROUP} field={SELECT_FIELD}
                value="fast" disabled={false} onChangeValue={onChangeValue} />,
        );
        expect(screen.findAllByType(DropdownMenu)).toHaveLength(0);
        expect(screen.findAllByType(SegmentedChoiceItem)).toHaveLength(1);
        expect(segmentedBar(screen)?.props.activeTabId).toBe('"fast"');
        expect(segmentedBar(screen)?.props.tabs.map((tab: { label: string }) => tab.label)).toEqual(['Safe', 'Fast']);
        // The chosen option's own description is what the row says.
        expect(screen.getTextContent()).toContain('Prioritize speed.');

        await act(async () => { segmentedBar(screen)?.props.onSelectTab('"safe"'); });
        expect(onChangeValue).toHaveBeenCalledWith('safe');
    });

    it('keeps the field description when options carry none', async () => {
        const field: PluginProjectionEditableSettingField = { ...SELECT_FIELD, presentation: { options: [
            { value: 'default', title: 'Default' }, { value: 'on', title: 'On' }, { value: 'off', title: 'Off' },
        ] }, defaultValue: 'default' };
        const screen = await renderScreen(
            <PluginSettingSelectField pluginId="acme.plugin" group={GROUP} field={field}
                value={undefined} disabled={false} onChangeValue={() => {}} />,
        );
        expect(segmentedBar(screen)?.props.activeTabId).toBe('"default"');
        expect(screen.getTextContent()).toContain('Choose how this plugin runs.');
    });

    it('shows a persisted null choice and takes the default only for an absent value', async () => {
        const persisted = await renderScreen(
            <PluginSettingSelectField pluginId="acme.plugin" group={GROUP} field={NULLABLE_SELECT_FIELD}
                value={null} disabled={false} onChangeValue={() => {}} />,
        );
        expect(segmentedBar(persisted)?.props.activeTabId).toBe('null');
        const absent = await renderScreen(
            <PluginSettingSelectField pluginId="acme.plugin" group={GROUP} field={NULLABLE_SELECT_FIELD}
                value={undefined} disabled={false} onChangeValue={() => {}} />,
        );
        expect(segmentedBar(absent)?.props.activeTabId).toBe('"safe"');
    });

    it('keeps an author-declared disabled reason visible, as a hint, and refuses changes', async () => {
        const onChangeValue = vi.fn();
        const screen = await renderScreen(
            <PluginSettingSelectField pluginId="acme.plugin" group={GROUP} field={SELECT_FIELD}
                value="safe" disabled disabledReason={DISABLED_REASON} onChangeValue={onChangeValue} />,
        );
        expect(screen.getTextContent()).toContain(DISABLED_REASON);
        expect(screen.findAllByType(Item).some((node) => node.props.accessibilityHint === DISABLED_REASON)).toBe(true);
        expect(segmentedBar(screen)?.props.disabled).toBe(true);
        await act(async () => { segmentedBar(screen)?.props.onSelectTab('"fast"'); });
        expect(onChangeValue).not.toHaveBeenCalled();
    });
});

describe('PluginSettingSelectField · more than four options (field select)', () => {
    it('exposes an author-declared disabled reason visibly and as an accessibility hint', async () => {
        const screen = await renderScreen(
            <PluginSettingSelectField
                pluginId="acme.plugin"
                group={GROUP}
                field={DROPDOWN_FIELD}
                value="safe"
                disabled
                disabledReason={DISABLED_REASON}
                onChangeValue={() => {}}
            />,
        );

        expect(screen.getTextContent()).toContain(DISABLED_REASON);
        expect(screen.findAllByType(DropdownMenu)[0]?.props.itemTrigger.itemProps.accessibilityHint)
            .toBe(DISABLED_REASON);
    });

    it('keeps a disabled choice trigger semantically disabled and closed', async () => {
        const onChangeValue = () => {};
        const screen = await renderScreen(
            <PluginSettingSelectField
                pluginId="acme.plugin"
                group={GROUP}
                field={DROPDOWN_FIELD}
                value="safe"
                disabled
                onChangeValue={onChangeValue}
            />,
        );

        const trigger = findDisabledSelectTrigger(screen);
        expect(trigger).not.toBeNull();
        expect(trigger?.props.accessibilityState).toMatchObject({ disabled: true, expanded: false });
        expect(trigger?.props['aria-disabled']).toBe(true);
        expect(trigger?.props['aria-expanded']).toBe(false);
        expect(screen.getTextContent()).not.toContain('Fast');

        await act(async () => {
            pressTestInstance(trigger, 'disabled plugin setting choice trigger');
            await new Promise<void>((resolve) => setTimeout(resolve, 0));
        });

        expect(screen.getTextContent()).not.toContain('Fast');
        expect(findDisabledSelectTrigger(screen)?.props['aria-expanded']).toBe(false);
    });

    it('closes an open choice menu when the field becomes disabled and keeps it closed when re-enabled', async () => {
        vi.stubGlobal('window', {
            addEventListener() {},
            removeEventListener() {},
            clearTimeout,
            setTimeout,
        });
        const renderSelectField = (disabled: boolean) => (
            <PluginSettingSelectField
                pluginId="acme.plugin"
                group={GROUP}
                field={DROPDOWN_FIELD}
                value="safe"
                disabled={disabled}
                onChangeValue={() => {}}
            />
        );
        const screen = await renderScreen(renderSelectField(false));
        const enabledTrigger = screen.findAllByType(Pressable).find((node) => (
            node.props['aria-label'] === 'Execution mode. Safe'
        )) ?? null;

        expect(enabledTrigger).not.toBeNull();
        expect(enabledTrigger?.props.disabled).not.toBe(true);
        await act(async () => {
            pressTestInstance(enabledTrigger, 'enabled plugin setting choice trigger');
            await new Promise<void>((resolve) => setTimeout(resolve, 0));
        });
        expect(screen.getTextContent()).toContain('Fast');
        expect(screen.findAllByType(Pressable).find((node) => (
            node.props['aria-label'] === 'Execution mode. Safe'
        ))?.props['aria-expanded']).toBe(true);

        await act(async () => {
            screen.tree.update(renderSelectField(true));
        });
        expect(screen.getTextContent()).not.toContain('Fast');
        expect(findDisabledSelectTrigger(screen)?.props['aria-expanded']).toBe(false);

        await act(async () => {
            screen.tree.update(renderSelectField(false));
        });
        expect(screen.getTextContent()).not.toContain('Fast');
        expect(screen.findAllByType(Pressable).find((node) => (
            node.props['aria-label'] === 'Execution mode. Safe'
        ))?.props['aria-expanded']).toBe(false);
    });
    // A persisted `null` is a real stored choice: the projection owner already
    // returns it verbatim and only substitutes the declared default for
    // `undefined`. Re-applying the default in the leaf silently showed the user
    // a value they never selected.
    it('renders a persisted null choice instead of re-applying the declared default', async () => {
        const screen = await renderScreen(
            <PluginSettingSelectField
                pluginId="acme.plugin"
                group={GROUP}
                field={NULLABLE_DROPDOWN_FIELD}
                value={null}
                disabled={false}
                onChangeValue={() => {}}
            />,
        );

        const trigger = screen.findAllByType(Pressable).find((node) => (
            typeof node.props['aria-label'] === 'string'
            && node.props['aria-label'].startsWith('Execution mode.')
        )) ?? null;

        expect(trigger).not.toBeNull();
        expect(trigger?.props['aria-label']).toBe('Execution mode. Inherit');
    });

    // An absent value (no persisted setting at all) still resolves to the
    // declared default; only `undefined` may take that path.
    it('falls back to the declared default only when no value is resolved', async () => {
        const screen = await renderScreen(
            <PluginSettingSelectField
                pluginId="acme.plugin"
                group={GROUP}
                field={NULLABLE_DROPDOWN_FIELD}
                value={undefined}
                disabled={false}
                onChangeValue={() => {}}
            />,
        );

        const trigger = screen.findAllByType(Pressable).find((node) => (
            typeof node.props['aria-label'] === 'string'
            && node.props['aria-label'].startsWith('Execution mode.')
        )) ?? null;

        expect(trigger?.props['aria-label']).toBe('Execution mode. Safe');
    });

    // The option description is part of what the choice means. It must reach the
    // accessible name on every platform, not only the web row label that Item
    // happens to synthesize from a rendered subtitle.
    it('carries each option description into the option accessible name', async () => {
        vi.stubGlobal('window', {
            addEventListener() {},
            removeEventListener() {},
            clearTimeout,
            setTimeout,
        });
        const screen = await renderScreen(
            <PluginSettingSelectField
                pluginId="acme.plugin"
                group={GROUP}
                field={DROPDOWN_FIELD}
                value="safe"
                disabled={false}
                onChangeValue={() => {}}
            />,
        );
        const trigger = screen.findAllByType(Pressable).find((node) => (
            node.props['aria-label'] === 'Execution mode. Safe'
        )) ?? null;
        await act(async () => {
            pressTestInstance(trigger, 'enabled plugin setting choice trigger');
            await new Promise<void>((resolve) => setTimeout(resolve, 0));
        });

        // Assert the EXPLICIT row label, not the web `aria-label`: `Item`
        // synthesizes that one from the visible subtitle, so it would stay green
        // on web while iOS and Android heard only the option title.
        const optionLabels = screen.findAllByType((Item as unknown as { type: unknown }).type)
            .map((node) => node.props.accessibilityLabel)
            .filter((label): label is string => typeof label === 'string');

        expect(optionLabels).toContain('Safe. Use conservative defaults.');
        expect(optionLabels).toContain('Fast. Prioritize speed.');
        // The trigger keeps naming the selected option, not its description.
        const triggerLabels = screen.findAllByType(Pressable)
            .map((node) => node.props['aria-label'])
            .filter((label): label is string => typeof label === 'string');
        expect(triggerLabels).toContain('Execution mode. Safe');
    });
});

describe('PluginSettingMultiSelectField', () => {
    const MULTI_FIELD: PluginProjectionEditableSettingField = {
        ...SELECT_FIELD,
        key: 'modes',
        control: 'multiSelect',
        valueType: 'array',
        valueSchema: { type: 'array', items: { type: 'string' } },
    };

    it('exposes an author-declared disabled reason on every independently focusable choice', async () => {
        const screen = await renderScreen(
            <PluginSettingMultiSelectField
                pluginId="acme.plugin"
                group={GROUP}
                field={MULTI_FIELD}
                value={['safe']}
                disabled
                disabledReason={DISABLED_REASON}
                onChangeValue={() => {}}
            />,
        );

        expect(screen.getTextContent()).toContain(DISABLED_REASON);
        expect(screen.findAllByType(Switch).map((node) => node.props.accessibilityHint)).toEqual([
            DISABLED_REASON,
            DISABLED_REASON,
        ]);
    });

    it('carries each option description into the option and toggle accessible names', async () => {
        const screen = await renderScreen(
            <PluginSettingMultiSelectField
                pluginId="acme.plugin"
                group={GROUP}
                field={MULTI_FIELD}
                value={['safe']}
                disabled={false}
                onChangeValue={() => {}}
            />,
        );

        // The toggle is a separate focusable control from the row, so its own
        // accessible name must carry the description too. Assert the explicit
        // prop rather than the web `aria-label`, which `Item` would synthesize
        // from the visible subtitle even on a platform that never receives it.
        const toggleLabels = screen.findAllByType(Switch)
            .map((node) => node.props.accessibilityLabel)
            .filter((label): label is string => typeof label === 'string');
        expect(toggleLabels).toEqual([
            'Safe. Use conservative defaults.',
            'Fast. Prioritize speed.',
        ]);

        const rowLabels = screen.findAllByType(Pressable)
            .map((node) => node.props['aria-label'])
            .filter((label): label is string => typeof label === 'string');
        expect(rowLabels).toContain('Safe. Use conservative defaults.');
        expect(rowLabels).toContain('Fast. Prioritize speed.');
    });
});
