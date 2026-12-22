import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderSettingsView, standardCleanup } from '@/dev/testkit';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());
const routerPush = vi.fn();
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({
    router: { push: routerPush, replace: vi.fn(), back: vi.fn(), setParams: vi.fn() },
}).module);
afterEach(standardCleanup);
const { PluginReadOnlySnapshotNotice } = await import('./PluginReadOnlySnapshotNotice');

describe('PluginReadOnlySnapshotNotice', () => {
    it('asks for a Machine without claiming an outage or offering a failed-read retry', async () => {
        const screen = await renderSettingsView(<PluginReadOnlySnapshotNotice testID="notice" reason="noTarget" onRetry={vi.fn()} />);
        expect(screen.getTextContent()).toContain('settingsPlugins.targetSelection.chooseMachine');
        expect(screen.getTextContent()).toContain('settingsPlugins.surfaces.chooseMachineInstalled');
        expect(screen.findByTestId('notice-retry')).toBeNull();
    });

    it('leads to adding a Machine when the Home has none to choose', async () => {
        const screen = await renderSettingsView(<PluginReadOnlySnapshotNotice testID="notice" reason="noTarget"
            noTargetDescription="settingsPlugins.surfaces.chooseMachineDetail"
            targetSelection={{ state: { kind: 'unselected', candidates: [] }, candidates: [], inventoryStatus: 'idle' }} />);
        expect(screen.getTextContent()).not.toContain('settingsPlugins.surfaces.chooseMachineDetail');
        expect(screen.findByTestId('notice.action')).not.toBeNull();
        screen.pressByTestId('notice.action');
        expect(routerPush).toHaveBeenCalledWith('/settings/machines/add');
    });

    it('keeps asking to choose while the Machine list is still loading', async () => {
        const screen = await renderSettingsView(<PluginReadOnlySnapshotNotice testID="notice" reason="noTarget"
            targetSelection={{ state: { kind: 'unselected', candidates: [] }, candidates: [], inventoryStatus: 'loading' }} />);
        expect(screen.getTextContent()).toContain('settingsPlugins.targetSelection.chooseMachine');
        expect(screen.findByTestId('notice.action')).toBeNull();
    });

    it('keeps retained content quiet during routine refresh', async () => {
        const screen = await renderSettingsView(<PluginReadOnlySnapshotNotice testID="notice" reason="refreshing" />);
        expect(screen.findAll((node) => typeof node.type === 'string' && node.props.testID === 'notice')).toHaveLength(0);
    });
    it('keeps a failed read actionable', async () => {
        const retry = vi.fn();
        const screen = await renderSettingsView(<PluginReadOnlySnapshotNotice testID="notice" reason="projectionUnavailable" onRetry={retry} />);
        expect(screen.findAll((node) => typeof node.type === 'string' && node.props.testID === 'notice').length).toBeGreaterThan(0);
        screen.pressByTestId('notice-retry');
        expect(retry).toHaveBeenCalled();
    });
});
