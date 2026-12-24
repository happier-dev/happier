import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';

// Native rendering and navigation are boundaries; catalog/store/count logic stays real.
vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});
vi.mock('@expo/vector-icons', async () => {
    const { createExpoVectorIconsMock } = await import('@/dev/testkit/mocks/icons');
    return createExpoVectorIconsMock();
});
vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock({ pathname: '/settings/prompts' }).module;
});
installDisconnectedServerSocketBoundary();
const { storage } = await import('@/sync/domains/state/storageStore');
const { Item } = await import('@/components/ui/lists/Item');
const { applyPromptLibraryCatalogSnapshot, beginPromptLibraryCatalogLoad, resetPromptLibraryCatalogSnapshotsForTests }
    = await import('@/sync/store/settings/promptLibraryCatalogSnapshot');
const { resetPromptLibraryCatalogEngineForTests } = await import('@/sync/engine/settings/promptLibraryCatalogEngine');
const { t } = await import('@/text');
const scope = { serverId: 'counts-server', accountId: 'counts-account' };
const rowIds = ['settings-prompts-library-prompts',
    'settings-prompts-templates', 'settings-prompts-stacks', 'settings-prompts-folders'];
let previousState = storage.getState();

beforeEach(async () => {
    installDisconnectedServerSocketBoundary();
    await loadSyncSingletonForTests();
    previousState = storage.getState();
    storage.setState({ settingsScope: null, artifacts: {}, artifactsLoaded: false, isDataReady: false });
});

afterEach(async () => {
    await standardCleanup();
    resetPromptLibraryCatalogEngineForTests();
    resetPromptLibraryCatalogSnapshotsForTests();
    storage.setState(previousState);
});

describe('PromptsSettingsHome catalog counts', () => {
    it('withholds unknown counts, then shows real empty/nonempty answers and preserves known refresh data', async () => {
        const { PromptsSettingsHome } = await import('./PromptsSettingsHome');
        const screen = await renderScreen(<PromptsSettingsHome />);
        const detail = (id: string) => {
            const row = screen.findAllByType(Item).find(row => row.props.testID === id);
            expect(row, id).toBeTruthy();
            return row!.props.detail;
        };
        for (const id of rowIds) expect(detail(id), id).toBeUndefined();

        await act(async () => {
            // Publication uses the canonical readers. Ready absent rows project valid empty records.
            applyPromptLibraryCatalogSnapshot(scope, {
                catalog: { status: 'ready', rows: [], tombstones: [], diagnostics: [] },
                rawSettings: { promptFoldersV1: { v: 1, folders: [{ id: 'existing-folder', name: 'Existing' }] } },
                sourceSettingsVersion: 1,
            }, true);
            storage.setState({ settingsScope: scope, artifactsLoaded: true, isDataReady: true });
        });
        const count = (value: number) => t('promptLibrary.surface.itemCount', { count: value });
        for (const id of rowIds.slice(0, 3)) expect(detail(id), id).toBe(count(0));
        expect(detail('settings-prompts-folders')).toBe(count(1));
        expect(screen.getTextContent()).toContain(count(1));

        await act(async () => {
            for (const [id, kind] of [['doc', 'prompt_doc.v2'], ['skill', 'prompt_bundle.v2']]) {
                storage.getState().updateArtifact({ id, title: id, header: { kind, title: id },
                    headerVersion: 1, createdAt: 1, updatedAt: 1, seq: 1, isDecrypted: true });
            }
        });
        expect(detail('settings-prompts-library-prompts')).toBe(count(1));
        expect(detail('settings-prompts-templates')).toBe(count(0));

        await act(async () => {
            applyPromptLibraryCatalogSnapshot(scope, {
                catalog: { status: 'ready', rows: [], tombstones: [], diagnostics: [] },
                rawSettings: {
                    promptFoldersV1: { v: 1, folders: [{ id: 'existing-folder', name: 'Existing' }] },
                    promptStacksV1: { v: 1, surfaces: { coding: [
                        { id: 'coding-entry', ref: { kind: 'doc', artifactId: 'doc' }, enabled: true, placement: 'system_append' },
                    ], voice: [], profilesById: {} } },
                },
                sourceSettingsVersion: 2,
            }, true);
        });
        expect(detail('settings-prompts-stacks')).toBe(count(1));

        await act(async () => { beginPromptLibraryCatalogLoad(scope); });
        expect(detail('settings-prompts-folders')).toBe(count(1));
        expect(detail('settings-prompts-stacks')).toBe(count(1));
        await act(async () => {
            applyPromptLibraryCatalogSnapshot(scope, {
                catalog: { status: 'unavailable', reason: 'unauthorized' }, rawSettings: {}, sourceSettingsVersion: 2,
            }, true);
        });
        for (const id of rowIds.slice(1)) expect(detail(id), id).toBeUndefined();
    });
});
