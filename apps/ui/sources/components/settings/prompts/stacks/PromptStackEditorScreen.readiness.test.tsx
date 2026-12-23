import * as React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';
import { renderScreen } from '@/dev/testkit';
import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import { storage } from '@/sync/domains/state/storageStore';
import { settingsDefaults } from '@/sync/domains/settings/settings';
import { publishAppliedActiveServerSnapshot } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import { applyPromptLibraryCatalogSnapshot, beginPromptLibraryCatalogLoad, resetPromptLibraryCatalogSnapshotsForTests } from '@/sync/store/settings/promptLibraryCatalogSnapshot';
import { resetPromptLibraryCatalogEngineForTests } from '@/sync/engine/settings/promptLibraryCatalogEngine';
import { PromptStackEditorScreen } from './PromptStackEditorScreen';

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({ View: 'View', ScrollView: 'ScrollView', Switch: 'Switch' });
});
vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock().module;
});
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});
vi.mock('@expo/vector-icons', () => ({ Ionicons: 'Ionicons' }));

const scope = { serverId: 'stack-readiness-home', accountId: 'stack-readiness-account' };

describe('Prompt stack authoritative readiness', () => {
    beforeEach(() => {
        resetPromptLibraryCatalogEngineForTests();
        resetPromptLibraryCatalogSnapshotsForTests();
        storage.setState({ settings: settingsDefaults, settingsVersion: 7, settingsScope: scope,
            profileScope: scope, isDataReady: true, artifactsLoaded: true, artifacts: {} });
        publishAppliedActiveServerSnapshot({ serverId: scope.serverId, serverUrl: 'https://stack-readiness.invalid', generation: 1 });
    });

    it.each(['coding', 'voice'] as const)('does not turn an unknown %s stack into an empty one, but admits a genuinely empty ready stack', async (surface) => {
        const screen = await renderScreen(<InjectedAuthProvider credentials={null}>
            <PromptStackEditorScreen surface={surface} title="Context" />
        </InjectedAuthProvider>);
        expect(screen.findByTestId('promptStack.empty')).toBeNull();
        expect(screen.findByTestId('promptStack.readState-loading-spinner')).not.toBeNull();

        await act(async () => {
            applyPromptLibraryCatalogSnapshot(scope, { catalog: { status: 'ready', rows: [{ revision: 4,
                record: { key: surface, value: { v: 1, scope: { kind: surface }, entries: [] } } }],
                tombstones: [], diagnostics: [] }, rawSettings: {}, sourceSettingsVersion: 7 }, true);
        });
        expect(screen.findByTestId('promptStack.empty')).not.toBeNull();
        expect(screen.findByTestId('promptStack.readState-loading-spinner')).toBeNull();

        await act(async () => { beginPromptLibraryCatalogLoad(scope); });
        expect(screen.findByTestId('promptStack.empty')).not.toBeNull();
        expect(screen.findByTestId('promptStack.freshness')).toBeNull();
        await act(async () => {
            applyPromptLibraryCatalogSnapshot(scope, { catalog: { status: 'unavailable', reason: 'forbidden' },
                rawSettings: {}, sourceSettingsVersion: 7 }, true);
        });
        expect(screen.findByTestId('promptStack.empty')).toBeNull();
        expect(screen.findByTestId('promptStack.readState')).not.toBeNull();
    });
});
