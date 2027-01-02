// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { installAgentInputCommonModuleMocks } from '@/components/sessions/agentInput/agentInputTestHelpers';

const platformBoundary = vi.hoisted(() => ({ os: 'web' }));

installAgentInputCommonModuleMocks({
    reactNative: async () => {
        const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
        const mock = await createReactNativeWebMock();
        Object.defineProperty(mock.Platform, 'OS', { configurable: true, get: () => platformBoundary.os });
        return mock;
    },
    text: async () => {
        const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
        return createTextModuleMock({ translate: (key, params) => key === 'machineDetailPage.projectFiles.copies'
            ? `copies(${params?.folder})`
            : key === 'newSession.folder.a11y.folder' ? `${key}(${params?.path})` : key });
    },
});

// The SDK installs its browser modality listener at import time, after this boundary is configured.
const { renderScreen } = await import('@/dev/testkit/render/renderScreen');
const { AgentInputFolderChip, formatProjectFolderChipLabel } = await import('./AgentInputFolderChip');

type ChipProps = React.ComponentProps<(typeof import('./AgentInputFolderChip'))['AgentInputFolderChip']>;

async function renderChip(overrides: Partial<ChipProps>) {
    const onPress = vi.fn();
    const onRemove = vi.fn();
    const props: ChipProps = {
        state: { kind: 'folder', path: '~/code/happier' },
        tint: '#767676',
        chipStyle: () => ({}),
        textStyle: {},
        onPress,
        onRemove,
        ...overrides,
    };
    const screen = await renderScreen(<AgentInputFolderChip {...props} />);
    return { screen, onPress, onRemove };
}

function flattenStyle(style: unknown): Record<string, unknown> {
    if (typeof style === 'function') return flattenStyle(style({ pressed: false }));
    if (Array.isArray(style)) return Object.assign({}, ...style.filter(Boolean).map(flattenStyle));
    return style && typeof style === 'object' ? { ...style } as Record<string, unknown> : {};
}

let keyboardFocusTarget: HTMLButtonElement | null = null;
function establishKeyboardFocus() {
    keyboardFocusTarget = document.createElement('button');
    document.body.appendChild(keyboardFocusTarget);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
    keyboardFocusTarget.focus();
}

function textsOf(node: { findAll: (predicate: (node: { type?: unknown }) => boolean) => Array<{ props: unknown }> }): unknown[] {
    return node
        .findAll((candidate) => candidate?.type === 'Text')
        .map((candidate) => (candidate.props as { children?: unknown }).children);
}

describe('AgentInputFolderChip', () => {
    it('labels a Project folder with the canonical path chip text', () => {
        expect(formatProjectFolderChipLabel({ kind: 'project_folder', path: '/work/.devcontainer' }))
            .toBe('newSession.folder.containerProjectFolder · /work/.devcontainer');
    });

    it('says by name which folder is copied, and by path to assistive tech', async () => {
        const { screen, onRemove } = await renderChip({ state: { kind: 'folder', path: '/home/source/tomato', copied: true } });
        expect(screen.getTextContent()).toContain('copies(tomato)');
        expect(screen.getTextContent()).not.toContain('/home/source');
        expect(screen.findByTestId('agent-input-path-chip')?.props.accessibilityLabel).toContain('copies(/home/source/tomato)');
        await act(async () => {
            screen.findByTestId('agent-input-path-chip')?.props.onAccessibilityAction({ nativeEvent: { actionName: 'remove' } });
        });
        expect(onRemove).toHaveBeenCalledOnce();
        await screen.unmount();
    });

    it('shows a cloud repository as Code and keeps the picker accessible', async () => {
        const { screen, onPress } = await renderChip({ state: { kind: 'code', repository: 'acme/web' } });
        expect(screen.getTextContent()).toContain('acme/web');
        expect(screen.findByTestId('agent-input-path-chip')?.props.accessibilityLabel).toContain('acme/web');
        expect(screen.findByTestId('agent-input-path-chip-remove')).toBeFalsy();
        await screen.pressByTestIdAsync('agent-input-path-chip');
        expect(onPress).toHaveBeenCalledOnce();
        await screen.unmount();
    });
    it.each([
        { kind: 'folder', path: '~' },
        { kind: 'resolving', lastKnownPath: '~' },
        { kind: 'machine_unavailable', label: { kind: 'folder', path: '~' }, reason: 'offline' },
    ] as const satisfies readonly ChipProps['state'][])('names the retained home folder while $kind', async state => {
        const { screen } = await renderChip({ state });
        expect(screen.getTextContent()).toContain('workspacePresentation.homeFolder');
        await screen.unmount();
    });
    afterEach(() => {
        platformBoundary.os = 'web';
        keyboardFocusTarget?.remove();
        keyboardFocusTarget = null;
        document.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
    });

    it('shows × on keyboard focus even with a touch primary pointer (plan 03 §4.1)', async () => {
        platformBoundary.os = 'ios';
        const { screen, onPress, onRemove } = await renderChip({});
        expect(screen.findByTestId('agent-input-path-chip-remove')).toBeFalsy();
        const chip = screen.findByTestId('agent-input-path-chip')!;
        await act(async () => { chip.props.onFocus({}); });
        const remove = screen.findByTestId('agent-input-path-chip-remove');
        expect(remove).toBeTruthy();
        expect(remove!.props.disabled).toBe(false);
        await screen.pressByTestIdAsync('agent-input-path-chip-remove');
        expect(onRemove).toHaveBeenCalledOnce();
        expect(onPress).not.toHaveBeenCalled();
        await act(async () => { chip.props.onAccessibilityAction({ nativeEvent: { actionName: 'remove' } }); });
        expect(onRemove).toHaveBeenCalledTimes(2);
    });

    it('lays × over the folder glyph, taking no room in the row before or while it shows', async () => {
        const { screen } = await renderChip({});
        establishKeyboardFocus();
        const chip = screen.findByTestId('agent-input-path-chip')!;
        await act(async () => { chip.props.onFocus({}); });
        expect(flattenStyle(screen.findByTestId('agent-input-path-chip')!.props.style).paddingRight).toBeUndefined();
        expect(flattenStyle(screen.findByTestId('agent-input-path-chip-remove-slot')!.props.style).position).toBe('absolute');
    });

    it('paints the canonical focus ring on the chip and on × for keyboard focus', async () => {
        const { screen } = await renderChip({});
        establishKeyboardFocus();
        const chip = screen.findByTestId('agent-input-path-chip')!;
        expect(flattenStyle(chip.props.style).outlineStyle).not.toBe('solid');
        await act(async () => { chip.props.onFocus({}); });
        expect(flattenStyle(screen.findByTestId('agent-input-path-chip')!.props.style)).toMatchObject({ outlineStyle: 'solid', outlineWidth: 2 });

        const remove = screen.findByTestId('agent-input-path-chip-remove')!;
        await act(async () => { remove.props.onFocus({}); });
        expect(flattenStyle(screen.findByTestId('agent-input-path-chip-remove')!.props.style)).toMatchObject({ outlineStyle: 'solid', outlineWidth: 2 });
    });
    it('keeps × enabled while keyboard focus moves from the chip onto it, then hides it once focus has gone elsewhere', async () => {
        const { screen } = await renderChip({});
        establishKeyboardFocus();
        await act(async () => { screen.findByTestId('agent-input-path-chip')!.props.onFocus({}); });
        expect(screen.findByTestId('agent-input-path-chip-remove')!.props.disabled).toBe(false);
        // Tab: the chip blurs before × is focused. A × disabled in between drops focus to <body>.
        act(() => { screen.findByTestId('agent-input-path-chip')!.props.onBlur({}); });
        expect(screen.findByTestId('agent-input-path-chip-remove')!.props.disabled).toBe(false);
        await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
        expect(screen.findByTestId('agent-input-path-chip-remove')!.props.disabled).toBe(true);
    });

    it('opens the picker from the chip and removes the folder only from ×, never both', async () => {
        const { screen, onPress, onRemove } = await renderChip({});
        const chip = screen.findByTestId('agent-input-path-chip');
        expect(chip).toBeTruthy();
        expect(textsOf(chip!)).toContain('~/code/happier');
        expect(screen.findByTestId('agent-input-path-chip-remove')!.props.disabled).toBe(true);

        await act(async () => { (chip!.props as { onPress: () => void }).onPress(); });
        expect(onPress).toHaveBeenCalledTimes(1);
        expect(onRemove).not.toHaveBeenCalled();

        // One hover region covers the chip and ×, so moving onto × never hides it.
        await act(async () => { screen.findByTestId('agent-input-path-chip-region')!.props.onPointerEnter(); });
        const remove = screen.findByTestId('agent-input-path-chip-remove');
        expect(remove).toBeTruthy();
        expect(remove!.props.disabled).toBe(false);
        await act(async () => { (remove!.props as { onPress: () => void }).onPress(); });
        expect(onRemove).toHaveBeenCalledTimes(1);
        expect(onPress).toHaveBeenCalledTimes(1);
    });

    it('removes the folder from the keyboard and from the screen-reader action through the same handler', async () => {
        const { screen, onRemove } = await renderChip({});
        const chip = screen.findByTestId('agent-input-path-chip')!;
        const props = chip.props as {
            onAccessibilityAction?: (event: { nativeEvent: { actionName: string } }) => void;
            accessibilityActions?: ReadonlyArray<{ name: string; label?: string }>;
        };
        expect(props.accessibilityActions?.map((action) => action.name)).toContain('remove');
        // Keys reach the chip through the shared pressable's key hook; a handled key is consumed.
        const pressable = screen.root.findAll((node) => typeof node.type !== 'string'
            && node.props.testID === 'agent-input-path-chip' && typeof node.props.onKeyDown === 'function')[0]!;
        const onKeyDown = pressable.props.onKeyDown as (key: string, event: unknown) => boolean;

        let consumed: boolean[] = [];
        await act(async () => { consumed = [onKeyDown('Delete', {}), onKeyDown('Backspace', {}), onKeyDown('a', {})]; });
        expect(consumed).toEqual([true, true, false]);
        await act(async () => { props.onAccessibilityAction?.({ nativeEvent: { actionName: 'remove' } }); });
        expect(onRemove).toHaveBeenCalledTimes(3);
    });

    it('reads “Add folder” with no folder, and offers no × to remove what is not there', async () => {
        const { screen, onPress, onRemove } = await renderChip({ state: { kind: 'none' } });
        const chip = screen.findByTestId('agent-input-path-chip')!;
        expect(textsOf(chip)).toContain('newSession.folder.addFolder');
        expect(screen.findByTestId('agent-input-path-chip-remove')).toBeFalsy();
        await act(async () => { (chip.props as { onPress: () => void }).onPress(); });
        expect(onPress).toHaveBeenCalledTimes(1);
        const pressable = screen.root.findAll((node) => typeof node.type !== 'string'
            && node.props.testID === 'agent-input-path-chip' && typeof node.props.onKeyDown === 'function')[0]!;
        let consumed = true;
        await act(async () => { consumed = (pressable.props.onKeyDown as (key: string, event: unknown) => boolean)('Delete', {}); });
        expect(consumed).toBe(false);
        expect(onRemove).not.toHaveBeenCalled();
    });

    it('settles a failed folder read, exposes its reason and still opens folder choices', async () => {
        const { screen, onPress } = await renderChip({ state: { kind: 'failed', reason: 'Could not check your folders' } });
        const chip = screen.findByTestId('agent-input-path-chip')!;
        expect(textsOf(chip)).toContain('newSession.folder.addFolder');
        expect(chip.props.accessibilityLabel).toBe('Could not check your folders');
        expect(screen.findByTestId('agent-input-path-chip-remove')).toBeFalsy();
        await screen.pressByTestIdAsync('agent-input-path-chip');
        expect(onPress).toHaveBeenCalledOnce();
        await screen.unmount();
    });

    it('never offers “Add folder” or × while the folder is loading', async () => {
        const { screen } = await renderChip({ state: { kind: 'resolving', lastKnownPath: '~/code/website' } });
        const chip = screen.findByTestId('agent-input-path-chip')!;
        expect(textsOf(chip)).toContain('~/code/website');
        expect(textsOf(chip)).not.toContain('newSession.folder.addFolder');
        expect(screen.findByTestId('agent-input-path-chip-remove')).toBeFalsy();
        expect((chip.props as { accessibilityLabel?: string }).accessibilityLabel).toBe('newSession.folder.a11y.loading');
    });

    it('is disabled with the machine’s reason while the machine is unavailable, and keeps its value', async () => {
        const { screen, onPress } = await renderChip({
            state: { kind: 'machine_unavailable', label: { kind: 'folder', path: '~/code/happier' }, reason: 'MacBook Pro is offline' },
        });
        const chip = screen.findByTestId('agent-input-path-chip')!;
        const props = chip.props as {
            disabled?: boolean;
            accessibilityState?: { disabled?: boolean };
            accessibilityHint?: string;
            onPress?: () => void;
        };
        expect(textsOf(chip)).toContain('~/code/happier');
        expect(textsOf(chip)).not.toContain('newSession.folder.addFolder');
        expect(props.disabled).toBe(true);
        expect(props.accessibilityState?.disabled).toBe(true);
        expect(props.accessibilityHint).toBe('MacBook Pro is offline');
        expect(screen.findByTestId('agent-input-path-chip-remove')).toBeFalsy();
        expect(onPress).not.toHaveBeenCalled();
    });
});
