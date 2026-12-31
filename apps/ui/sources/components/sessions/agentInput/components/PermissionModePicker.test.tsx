import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { renderScreen } from '@/dev/testkit';
import type { PermissionMode } from '@/sync/domains/permissions/permissionTypes';
import { PermissionModePicker } from './PermissionModePicker';
import type { EffectivePermissionModeDescription } from '@/sync/domains/permissions/describeEffectivePermissionMode';
import { describeEffectivePermissionMode } from '@/sync/domains/permissions/describeEffectivePermissionMode';
import { t } from '@/text';
import { useSessionAuthoringControls } from '@/components/sessions/authoring/controls/useSessionAuthoringControls';
import type { SessionAuthoringControlsInput } from '@/components/sessions/authoring/controls/useSessionAuthoringControls';
import { getPermissionModeBadgeLabelForAgentType, getPermissionModeLabelForAgentType } from '@/sync/domains/permissions/permissionModeOptions';


(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

function buildStyles(overrides?: Partial<{
    overlaySection: object;
    overlaySectionTitle: object;
    overlayOptionRow: object;
    overlayOptionRowPressed: object;
    overlayOptionLabel: object;
    overlayOptionLabelSelected: object;
    overlayOptionLabelUnselected: object;
    overlayOptionDescription: object;
}>) {
    return {
        overlaySection: {},
        overlaySectionTitle: {},
        overlayOptionRow: {},
        overlayOptionRowPressed: {},
        overlayOptionLabel: {},
        overlayOptionLabelSelected: {},
        overlayOptionLabelUnselected: {},
        overlayOptionDescription: {},
        ...overrides,
    };
}

async function renderPicker(params: {
    selected: PermissionMode | null;
    onSelect?: ReturnType<typeof vi.fn<(mode: PermissionMode) => void>>;
    styles?: ReturnType<typeof buildStyles>;
    effectivePermissionPolicy?: EffectivePermissionModeDescription;
    effectivePermissionLabel?: string;
    options?: ReadonlyArray<{ value: PermissionMode; label: string; description: string; icon: string }>;
}) {
    const onSelect = params.onSelect ?? vi.fn<(mode: PermissionMode) => void>();
    const effectivePermissionPolicy: EffectivePermissionModeDescription =
        params.effectivePermissionPolicy ?? { effectiveMode: params.selected ?? 'default', reasons: [], notes: [] };
    const effectivePermissionLabel = params.effectivePermissionLabel ?? 'Effective';
    return {
        screen: await renderScreen(
            <PermissionModePicker
                title="PERMISSIONS"
                options={params.options ?? [
                    { value: 'default', label: 'Default', description: 'Ask each time', icon: 'shield' },
                    { value: 'yolo', label: 'YOLO', description: 'Skip prompts', icon: 'lightning' },
                ]}
                selected={params.selected}
                onSelect={onSelect}
                styles={params.styles ?? buildStyles()}
                effectivePermissionLabel={effectivePermissionLabel}
                effectivePermissionPolicy={effectivePermissionPolicy}
            />,
        ),
        onSelect,
    };
}

describe('PermissionModePicker', () => {
    it('selects a staged permission while showing the effective live permission', async () => {
        let chipLabel = '';
        function StagedPermissionPicker() {
            const input = {
                agentId: 'claude', permissionMode: 'read-only', livePermissionMode: 'default',
                canChangeModel: false, canChangeSessionMode: false, canChangeConfigOption: false,
            } as const satisfies SessionAuthoringControlsInput;
            const controls = useSessionAuthoringControls(input);
            chipLabel = controls.permissionChipLabel;
            return <PermissionModePicker title="Permissions" options={controls.permissionModeOptions}
                selected={controls.permissionModeSelection}
                onSelect={() => {}} styles={buildStyles()} effectivePermissionLabel={controls.effectivePermissionLabel}
                effectivePermissionPolicy={controls.effectivePermissionPolicy} />;
        }

        const screen = await renderScreen(<StagedPermissionPicker />);
        expect(screen.findHostByTestId('permission-mode-read-only')?.props.accessibilityState?.checked).toBe(true);
        expect(screen.findHostByTestId('permission-mode-default')?.props.accessibilityState?.checked).toBe(false);
        expect(screen.getTextContent()).toContain(t('agentInput.permissionMode.effectiveLabel', {
            label: getPermissionModeLabelForAgentType('claude', 'default'),
        }));
        expect(screen.getTextContent()).toContain(t('agentInput.permissionMode.fromNextMessage', {
            mode: getPermissionModeLabelForAgentType('claude', 'read-only'),
        }));
        expect(chipLabel).toBe(getPermissionModeBadgeLabelForAgentType('claude', 'read-only'));
        await screen.unmount();
    });

    it.each([
        { livePermissionMode: undefined },
        { livePermissionMode: 'safe-yolo' as const },
    ])('shows the effective permissions in explicit Ask first (live permission: $livePermissionMode)', async ({ livePermissionMode }) => {
        function AskFirstPermissionPicker() {
            const controls = useSessionAuthoringControls({
                agentId: 'claude', permissionMode: 'yolo', livePermissionMode,
                metadata: {
                    path: '/drafts', host: 'dev', homeDir: '/home/dev', flavor: 'claude',
                    permissionMode: 'yolo', permissionModeUpdatedAt: 1,
                    sessionModeOverrideV1: { v: 1, modeId: 'ask-first', updatedAt: 2 },
                },
                canChangeModel: false, canChangeSessionMode: false, canChangeConfigOption: false,
            });
            return <PermissionModePicker title="Permissions" options={controls.permissionModeOptions}
                selected={controls.permissionModeSelection}
                onSelect={() => {}} styles={buildStyles()} effectivePermissionLabel={controls.effectivePermissionLabel}
                effectivePermissionPolicy={controls.effectivePermissionPolicy} />;
        }

        const screen = await renderScreen(<AskFirstPermissionPicker />);
        expect(screen.getTextContent()).toContain(t('agentInput.permissionMode.effectiveLabel', {
            label: getPermissionModeLabelForAgentType('claude', 'default'),
        }));
        expect(screen.getTextContent()).toContain(t('agentInput.permissionMode.nativeModeOverrides', {
            mode: t('settingsActions.modes.askFirst'),
        }));
        expect(screen.findHostByTestId('permission-mode-yolo')?.props.accessibilityState?.checked).toBe(false);
        expect(screen.findHostByTestId('permission-mode-default')?.props.accessibilityState?.checked).toBe(true);
        await screen.unmount();
    });

    it('shows the resolved unavailable sandbox reason while retaining the selected approval option', async () => {
        const { screen } = await renderPicker({
            selected: 'default',
            effectivePermissionPolicy: describeEffectivePermissionMode({
                agentType: 'codex', selectedMode: 'default', metadata: null, applyTiming: 'immediate',
                nativeSandbox: { value: 'on', source: 'machine', availability: {
                    status: 'unavailable', reason: 'not_available_in_sandbox_type',
                } },
            }),
        });
        expect(screen.getTextContent()).toContain(t('agentInput.permissionMode.nativeSandboxUnavailable'));
        expect(screen.findHostByTestId('permission-mode-default')?.props.accessibilityState?.checked).toBe(true);
    });
    it('chooses no row while several targets differ (Mixed) and still applies a choice', async () => {
        const { screen, onSelect } = await renderPicker({ selected: null, effectivePermissionLabel: 'Mixed' });
        expect(screen.findHostByTestId('permission-mode-default')?.props.accessibilityState?.checked).toBe(false);
        expect(screen.findHostByTestId('permission-mode-yolo')?.props.accessibilityState?.checked).toBe(false);
        screen.pressByTestId('permission-mode-yolo');
        expect(onSelect).toHaveBeenCalledWith('yolo');
    });
    it('renders option descriptions', async () => {
        const { screen } = await renderPicker({ selected: 'default' });
        expect(screen.getTextContent()).toContain('Ask each time');
        expect(screen.getTextContent()).toContain('Skip prompts');
    });

    it('omits the description line of an option that has none', async () => {
        const descriptionStyle = { marker: 'description' };
        const { screen } = await renderPicker({
            selected: 'default',
            styles: buildStyles({ overlayOptionDescription: descriptionStyle }),
            options: [
                { value: 'default', label: 'Default', description: '', icon: 'shield' },
                { value: 'yolo', label: 'YOLO', description: 'Skip prompts', icon: 'lightning' },
            ],
        });

        // The effective-mode line plus the one described option; the empty one renders no line.
        expect(screen.findAll((node) => node.props?.style === descriptionStyle)).toHaveLength(2);
    });

    it('calls onSelect with the chosen mode', async () => {
        const onSelect = vi.fn<(mode: PermissionMode) => void>();
        const { screen } = await renderPicker({ selected: 'default', onSelect });

        const selected = screen.findHostByTestId('permission-mode-default');
        const unselected = screen.findHostByTestId('permission-mode-yolo');
        expect(selected).toBeTruthy();
        expect(unselected).toBeTruthy();
        expect(selected?.props.accessibilityRole).toBe('radio');
        // The limit is part of the choice, so it is read with the name (approved read-only notice, 2026-12-14).
        expect(selected?.props.accessibilityLabel).toBe('Default, Ask each time');
        expect(selected?.props.accessibilityState?.checked).toBe(true);
        expect(unselected?.props.accessibilityState?.checked).toBe(false);

        screen.pressByTestId('permission-mode-yolo');

        expect(onSelect).toHaveBeenCalledWith('yolo');
    });

    it('marks no row when the stored choice is not one of the options', async () => {
        const { screen } = await renderPicker({ selected: 'plan' as unknown as PermissionMode });

        // An unsupported choice must not read as the first one (approved read-only notice, 2026-12-14).
        const checked = ['default', 'yolo'].map((mode) => screen.findHostByTestId(`permission-mode-${mode}`)?.props.accessibilityState?.checked);
        expect(checked).toEqual([false, false]);
    });
});
