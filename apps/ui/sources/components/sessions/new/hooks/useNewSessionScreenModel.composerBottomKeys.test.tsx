import * as React from 'react';
import 'fake-indexeddb/auto';
import { act } from 'react-test-renderer';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDeferred, createMachineFixture, createPlainProjectAccountRowListFixture, renderHook, renderScreen, standardCleanup, teamSummaryFixture, teamPolicyFixture, teamCapabilitiesFixture } from '@/dev/testkit';
import { installSessionOpsNetworkBoundary } from '@/dev/testkit/harness/sessionOpsNetworkBoundary';
import { createAccountSettingsHttpBoundary } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { createArtifactStoreBoundary, createPlainArtifactHttpFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { installNewSessionScreenModelCommonModuleMocks } from './newSessionScreenModelTestHelpers';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import type { SessionAccessEditorProps } from '@/components/sessions/access/sessionAccessEditorTypes';
import type { NewSessionMachineSelectionContentProps } from '../components/NewSessionMachineSelectionContent';

// This model never renders Markdown; only the external rendering dependency is replaced.
vi.mock('react-native-enriched-markdown/lib/module/web/streamingReveal.js', () => ({ splitStreamingRevealTextParts: () => [] }));
const viewport = vi.hoisted(() => ({ width: 1440 }));
installNewSessionScreenModelCommonModuleMocks({
    routerConfig: { pathname: '/', params: {} },
    reactNative: async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock({
        useWindowDimensions: () => ({ width: viewport.width, height: 900, scale: 1, fontScale: 1 }),
    }),
});
const network = await installSessionOpsNetworkBoundary();
await loadSyncSingletonForTests();
const { storage } = await import('@/sync/domains/state/storage');
const { settingsDefaults } = await import('@/sync/domains/settings/settings');
const { upsertAndActivateServer } = await import('@/sync/domains/server/serverRuntime');
const { restoreConnectionToActiveServer, disconnectActiveServerConnection } = await import('@/sync/runtime/orchestration/connectionManager');
const { router } = await import('expo-router');
const { useSessionAccessTeamNames } = await import('@/components/sessions/access/useSessionAccessTeamNames');
const { useTeamBinding } = await import('@/hooks/teams/useTeamBinding');
const { useNewSessionScreenModel } = await import('./useNewSessionScreenModel');
const { NewSessionMachineSelectionContent } = await import('../components/NewSessionMachineSelectionContent');
const { prepareSessionDraftPersistenceStorage } = await import('@/sync/ops/sessionDrafts/sessionDraftPersistenceStorage');
const { applyTeamProjection, resetTeamsSnapshotsForTests } = await import('@/sync/store/teams/teamsSnapshots');
const { readNewSessionDraftFromRepository } = await import('@/components/sessions/composer/newSessionDraftRepositoryAdapter');
const { resetTeamsDirectoryEngineForTests } = await import('@/sync/engine/teams/teamsDirectoryEngine');

beforeEach(async () => { viewport.width = 1440; network.resetRequests(); storage.setState(storage.getInitialState(), true); resetTeamsSnapshotsForTests(); await prepareSessionDraftPersistenceStorage(); });
afterEach(async () => { standardCleanup(); resetTeamsDirectoryEngineForTests(); resetTeamsSnapshotsForTests(); await disconnectActiveServerConnection(); });
afterAll(() => network.dispose());

describe('composer bottom content keys', () => {
    it('renders the same-folder hint and the saved action defaults as distinct siblings', async () => {
        const home = await network.addHome('https://composer-bottom-keys.test', 'member');
        const scope = { serverId: home.id, accountId: 'member' };
        const settings = { ...settingsDefaults, useEnhancedSessionWizard: false };
        const accountSettings = createAccountSettingsHttpBoundary({ serverUrl: home.serverUrl,
            initialAccounts: [{ accountId: scope.accountId, snapshot: { content: { t: 'plain', v: settings }, version: 1 } }] });
        network.setHttpResponder(async (input, init) => accountSettings.handle(input, init) ?? null);
        await upsertAndActivateServer({ serverUrl: home.serverUrl });
        await restoreConnectionToActiveServer({ token: home.token });
        await vi.waitFor(() => expect(storage.getState().profileScope).toEqual(scope));
        storage.getState().applySettingsLocal(settings);
        storage.getState().applyMachines([createMachineFixture({ id: 'machine-1', active: true, storageMode: 'plain' })], false,
            { sourceServerId: home.id });
        const { seedAndOpenNewSession } = await import('../newSessionSeedComposer');
        // A Triage "Start a Session" seeds a draft that carries the configured action's saved defaults and a stable folder.
        const opened = seedAndOpenNewSession({ scope, isCurrent: () => true,
            seed: { actionDefault: { pluginId: 'happier.triage', configuredActionId: 'triage-start', label: 'Start', launchMode: 'start' },
                placement: { kind: 'exactTarget', serverId: home.id, machineId: 'machine-1', directory: '/repo' } },
            navigateToNewSession: ({ draftId }) => router.setParams({ draftId }),
        });
        if (opened.kind !== 'opened') throw new Error(`Expected a seeded draft, got ${opened.kind}`);
        const model = await renderHook(() => useNewSessionScreenModel({ draftId: opened.draftId }));
        const errors: string[] = [];
        const consoleError = vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => { errors.push(args.map(String).join(' ')); });
        try {
            const current = model.getCurrent();
            if (current.variant !== 'simple') throw new Error('Expected simple composer');
            const children = React.Children.toArray((current.simpleProps.composerBottomContent as React.ReactElement<{ children?: React.ReactNode }>).props.children);
            // Both siblings are present, so a shared key would be reachable.
            expect(children.length).toBeGreaterThanOrEqual(2);
            const screen = await renderScreen(<>{current.simpleProps.composerBottomContent}</>);
            await screen.unmount();
            expect(errors.filter(message => message.includes('two children with the same key'))).toEqual([]);
        } finally {
            consoleError.mockRestore();
            await model.unmount();
        }
    });
});
