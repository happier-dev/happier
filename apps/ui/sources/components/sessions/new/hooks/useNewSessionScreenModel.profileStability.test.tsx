import * as React from 'react';
import 'fake-indexeddb/auto';
import { act } from 'react-test-renderer';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SESSION_PRESET_BODY_VERSION } from '@happier-dev/protocol/profiles/v2/schema';
import { createMachineFixture, renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import { createMachineMetadataFixture, createPlainMachineReadHttpResponseFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { installSessionOpsNetworkBoundary } from '@/dev/testkit/harness/sessionOpsNetworkBoundary';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { installNewSessionScreenModelCommonModuleMocks } from './newSessionScreenModelTestHelpers';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { PROFILE_ROWS_ROUTE_V1, ProfileRecordV1Schema } from '@happier-dev/protocol/profiles/profileRecordV1';
import { PluginSurfaceFocusEligibilityProvider } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { newProfileFromComposerRoute } from '@/components/settings/profiles/profileCollectionRoutes';

// The hook does not render Markdown; this patched native package is an external rendering boundary.
vi.mock('react-native-enriched-markdown/lib/module/web/streamingReveal.js', () => ({
    splitStreamingRevealTextParts: () => [],
}));
const explicitTargetKey = 'agent:happier.agent.claude/claude';
const navigation = vi.hoisted(() => ({ push: vi.fn() }));
installNewSessionScreenModelCommonModuleMocks({ routerConfig: {
    pathname: '/', params: { machineId: 'studio', backendTargetKey: explicitTargetKey }, router: navigation,
} });
const network = await installSessionOpsNetworkBoundary();
await loadSyncSingletonForTests();
const { storage } = await import('@/sync/domains/state/storage');
const { settingsDefaults } = await import('@/sync/domains/settings/settings');
const { upsertAndActivateServer } = await import('@/sync/domains/server/serverRuntime');
const { restoreConnectionToActiveServer, disconnectActiveServerConnection } = await import('@/sync/runtime/orchestration/connectionManager');
const { applyAcpCatalogSnapshot } = await import('@/sync/store/settings/acpCatalogSnapshot');
const { useDaemonMergedProjectionInputs } = await import('@/agents/backendCatalog/useDaemonMergedProjectionInputs');
const { clearDaemonMergedProjectionCacheForTests } = await import('@/agents/backendCatalog/loadDaemonMergedProjectionInputs');
const { NewSessionEmbeddedHostProvider } = await import('../navigation/newSessionHost');
const { seedAndOpenNewSession } = await import('../newSessionSeedComposer');
const { buildNewSessionConfigurationDraft } = await import('@/components/sessions/authoring/draft/sessionConfigurationSeed');
const { readNewSessionDraftFromRepository } = await import('@/components/sessions/composer/newSessionDraftRepositoryAdapter');
const { applyProfileCatalogSnapshot, beginProfileCatalogLoad, getProfileCatalogSnapshot } = await import('@/sync/store/settings/profileCatalogSnapshot');
const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
const { useNewSessionScreenModel } = await import('./useNewSessionScreenModel');
const { prepareSessionDraftPersistenceStorage } = await import('@/sync/ops/sessionDrafts/sessionDraftPersistenceStorage');
const { rememberLastNewSessionAgentPickerView, rememberLastUsedBackendSelection } = await import('@/sync/domains/state/newSessionTargetUiState');

beforeEach(async () => { network.resetRequests(); storage.setState(storage.getInitialState(), true); await prepareSessionDraftPersistenceStorage(); });
afterEach(async () => { standardCleanup(); clearDaemonMergedProjectionCacheForTests(); await disconnectActiveServerConnection(); });
afterAll(() => network.dispose());

describe('remembered launch profile through real New Session state', () => {
    it('requests Profiles only while a presented composer needs them', async () => {
        const home = await network.addHome('https://composer-profile-demand.test', 'owner');
        network.setHttpResponder(async input => {
            const path = new URL(String(input)).pathname;
            return path === PROFILE_ROWS_ROUTE_V1 ? Response.json({ error: 'not_found' }, { status: 404 }) : null;
        });
        await upsertAndActivateServer({ serverUrl: home.serverUrl });
        await restoreConnectionToActiveServer({ token: home.token });
        const scope = { serverId: home.id, accountId: 'owner' };
        await vi.waitFor(() => expect(storage.getState().settingsScope).toEqual(scope));

        const reads = () => network.httpRequests.filter(({ url, method }) =>
            method === 'GET' && new URL(url).pathname === PROFILE_ROWS_ROUTE_V1).length;
        const { AgentInput } = await import('@/components/sessions/agentInput/AgentInput');
        const input = await renderScreen(<AgentInput value="" placeholder="Message" onChangeText={() => {}}
            onSend={() => {}} autocompleteKinds={[]} autocompleteSuggestions={async () => []} voiceAffordance="none" />);
        expect(reads()).toBe(0);

        let presented = false;
        const model = await renderHook(() => useNewSessionScreenModel({ draftId: 'profile-demand' }), {
            wrapper: ({ children }) => (
                <PluginSurfaceFocusEligibilityProvider active={presented}>{children}</PluginSurfaceFocusEligibilityProvider>
            ),
        });
        expect(reads()).toBe(0);
        expect(getProfileCatalogSnapshot(scope)).toBeNull();

        presented = true;
        await model.rerender();
        await vi.waitFor(() => expect(getProfileCatalogSnapshot(scope)?.catalog).toMatchObject({
            status: 'unavailable', reason: 'unsupported',
        }));
        expect(reads()).toBe(1);

        presented = false;
        await model.rerender();
        await act(async () => publishHomeAccountChange(home.id, undefined, { profileCatalogAffects: true }));
        expect(getProfileCatalogSnapshot(scope)?.catalog.status).toBe('loading');
        expect(reads()).toBe(1);

        presented = true;
        await model.rerender();
        await vi.waitFor(() => expect(reads()).toBe(2));
        await model.unmount();
        await input.unmount();
    });

    it('keeps the mounted issue draft’s seeded profile while its Home profile catalog loads', async () => {
        const savedHome = await network.addHome('https://mounted-profile-seed.test', 'owner');
        network.setHttpResponder(async input => new URL(String(input)).pathname === '/v1/account/encryption'
            ? Response.json({ mode: 'plain', updatedAt: 1 }) : null);
        network.setRpcResponder(async request => request.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE
            ? { protocolVersion: 1, projection: { v: 2, generation: 1, familiesById: {}, agentsById: {
                claude: { id: 'claude', identity: { pluginId: 'happier.agent.claude', localId: 'claude' }, isBuiltIn: true,
                    title: 'Claude', capabilities: { sessions: { open: ['create'], delivery: ['newTurn'], cancel: true } } },
            } } } : {});
        await upsertAndActivateServer({ serverUrl: savedHome.serverUrl });
        await restoreConnectionToActiveServer({ token: savedHome.token });
        const scope = { serverId: savedHome.id, accountId: 'owner' };
        await vi.waitFor(() => expect(storage.getState().settingsScope).toEqual(scope));
        storage.getState().applySettingsLocal({ useEnhancedSessionWizard: false });
        const machine = createMachineFixture({ id: 'studio', active: true, activeAt: Date.now(), storageMode: 'plain' });
        storage.getState().applyMachines([machine], false, { sourceServerId: savedHome.id });
        const projection = await renderHook(() => useDaemonMergedProjectionInputs({ sections: 'complete', machineId: 'studio', serverId: savedHome.id }));
        await act(async () => { await vi.waitFor(() => expect(projection.getCurrent().phase).toBe('ready')); });
        applyAcpCatalogSnapshot(scope, { status: 'ready', revision: 1, record: { v: 1, definitions: [] } }, true);
        beginProfileCatalogLoad(scope);

        const profileId = '2a78c879-4ecf-5323-9769-1007beb25305';
        const host = { params: { machineId: 'studio' }, targetServerId: savedHome.id,
            setParams: () => {}, openDraft: () => {}, onHandedOff: () => {}, demanded: false,
            extraActionChips: [{ key: 'about-this-page', render: () => null }] };
        const outcome = seedAndOpenNewSession({
            seed: { profileId, directoryIntent: { kind: 'path', path: '/home/owner' }, attachments: [{
                attachmentLocalId: 'entry', value: { key: 'entry:56', value: { v: 1 }, presentation: { label: 'Issue #56' } },
            }] }, pluginId: 'happier.triage', scope, isCurrent: () => true, navigateToNewSession: () => {},
        });
        if (outcome.kind !== 'opened') throw new Error(`Expected the seeded draft to open, got ${outcome.kind}`);
        expect(readNewSessionDraftFromRepository({ scope, draftId: outcome.draftId })).toMatchObject({
            selectedProfileId: profileId, selectedPath: '/home/owner', composerAttachmentSeeds: [expect.any(Object)],
        });
        const model = await renderHook(() => useNewSessionScreenModel({ draftId: outcome.draftId }), {
            wrapper: ({ children }: React.PropsWithChildren) => <NewSessionEmbeddedHostProvider host={host}>{children}</NewSessionEmbeddedHostProvider>,
        });
        const launcher = () => {
            const current = model.getCurrent();
            if (current.variant !== 'simple') throw new Error('Expected simple New Session surface');
            return current.simpleProps;
        };
        expect(launcher().selectedProfileId).toBe(profileId);
        expect(launcher().agentInputExtraActionChips?.map((chip) => chip.key)).toContain('about-this-page');

        const record = ProfileRecordV1Schema.parse({ v: 1, id: profileId, enabled: true, promptStack: [], secretBindings: {},
            definition: { kind: 'inline', profile: { v: SESSION_PRESET_BODY_VERSION, id: profileId, name: 'Issue review', preferredAgentTargetKey: explicitTargetKey, createdAt: 1, updatedAt: 1 } } });
        await act(async () => applyProfileCatalogSnapshot(scope, { status: 'ready', source: 'destination',
            records: [{ record, revision: 1 }], diagnostics: [], referenceGuardRevision: 'absent', authority: 'inactive',
            control: null, controlRevision: 'absent',
        }, true));
        expect(launcher().selectedProfileId).toBe(profileId);
        const beforeEdit = await renderScreen(<>{launcher().composerBottomContent}</>);
        expect(Boolean(beforeEdit.findByTestId('new-session-save-as-preset'))).toBe(false);
        await beforeEdit.unmount();

        // A permission belongs to the Agent on screen, also when nobody chose that Agent.
        await act(async () => launcher().handlePermissionModeChange?.('acceptEdits'));
        const permitted = await renderScreen(<>{launcher().composerBottomContent}</>);
        expect(Boolean(permitted.findByTestId('new-session-save-as-preset'))).toBe(true);
        await permitted.unmount();

        await act(async () => launcher().setAcpConfigOptionOverride?.('reasoning_effort', 'minimal'));
        await vi.waitFor(() => {
            expect(launcher().acpConfigOptionOverrides?.overrides.reasoning_effort?.value).toBe('minimal');
        });
        expect(launcher().selectedProfileId).toBe(profileId);
        const configured = await renderScreen(<>{launcher().composerBottomContent}</>);
        expect(configured.findByTestId('new-session-save-as-preset')).not.toBeNull();
        navigation.push.mockClear();
        await configured.pressByTestIdAsync('new-session-save-as-preset');
        expect(navigation.push).toHaveBeenCalledWith(newProfileFromComposerRoute(outcome.draftId, scope));
        expect(readNewSessionDraftFromRepository({ scope, draftId: outcome.draftId })?.sessionConfigOptionOverrides
            ?.overrides.reasoning_effort?.value).toBe('minimal');
        await configured.unmount();

        const homeCalls = network.httpRequests.length;
        const daemonCalls = network.requests.length;
        await act(async () => launcher().handlePermissionModeChange?.('read-only'));
        expect(launcher().permissionMode).toBe('read-only');
        expect(launcher().selectedProfileId).toBe(profileId);
        const edited = await renderScreen(<>{launcher().composerBottomContent}</>);
        expect(Boolean(edited.findByTestId('new-session-save-as-preset'))).toBe(true);
        await edited.unmount();
        expect(network.httpRequests).toHaveLength(homeCalls);
        expect(network.requests).toHaveLength(daemonCalls);

        await model.unmount();
        expect(readNewSessionDraftFromRepository({ scope, draftId: outcome.draftId })?.selectedProfileId).toBe(profileId);

        // Nothing written yet: the editor still receives the setup it was asked to save.
        const empty = await renderHook(() => useNewSessionScreenModel({ draftId: 'nothing-written' }), {
            wrapper: ({ children }: React.PropsWithChildren) => <NewSessionEmbeddedHostProvider
                host={{ ...host, params: { ...host.params, profileId } }}>{children}</NewSessionEmbeddedHostProvider>,
        });
        const emptyLauncher = () => {
            const current = empty.getCurrent();
            if (current.variant !== 'simple') throw new Error('Expected simple New Session surface');
            return current.simpleProps;
        };
        await act(async () => emptyLauncher().handlePermissionModeChange?.('read-only'));
        const unsaved = await renderScreen(<>{emptyLauncher().composerBottomContent}</>);
        await unsaved.pressByTestIdAsync('new-session-save-as-preset');
        expect(readNewSessionDraftFromRepository({ scope, draftId: 'nothing-written' }))
            .toMatchObject({ selectedProfileId: profileId, permissionMode: 'read-only' });
        await unsaved.unmount();
        await empty.unmount();

        // Opened from a Project: its Machine and folder came with the entry, so the built-in Work Preset is unedited.
        const project = await renderHook(() => useNewSessionScreenModel({ draftId: 'from-a-project' }), {
            wrapper: ({ children }: React.PropsWithChildren) => <NewSessionEmbeddedHostProvider
                host={{ ...host, params: { machineId: 'studio', path: '/home/owner/web', profileId: 'builtin:work' } }}>{children}</NewSessionEmbeddedHostProvider>,
        });
        const projectLauncher = () => {
            const current = project.getCurrent();
            if (current.variant !== 'simple') throw new Error('Expected simple New Session surface');
            return current.simpleProps;
        };
        expect(projectLauncher()).toMatchObject({ selectedProfileId: 'builtin:work', selectedPath: '/home/owner/web' });
        const opened = await renderScreen(<>{projectLauncher().composerBottomContent}</>);
        expect(Boolean(opened.findByTestId('new-session-save-as-preset'))).toBe(false);
        await opened.unmount();
        const changePermissionMode = projectLauncher().handlePermissionModeChange;
        if (!changePermissionMode) throw new Error('Expected the Project launcher permission picker');
        await act(async () => changePermissionMode('read-only'));
        const changed = await renderScreen(<>{projectLauncher().composerBottomContent}</>);
        expect(Boolean(changed.findByTestId('new-session-save-as-preset'))).toBe(true);
        await changed.unmount();
        await project.unmount();

        // The sidebar's "+" copies the Project's latest Session: its Agent and place came along, nobody edited Work.
        const copied = seedAndOpenNewSession({
            seed: { profileId: 'builtin:work', placement: { kind: 'exactTarget', serverId: savedHome.id, machineId: 'studio', directory: '/home/owner/web' } },
            configurationDraft: buildNewSessionConfigurationDraft({ prompt: '', machineId: 'studio', directory: '/home/owner/web',
                agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } }),
            scope, isCurrent: () => true, navigateToNewSession: () => {},
        });
        if (copied.kind !== 'opened') throw new Error(`Expected the copied setup to open, got ${copied.kind}`);
        const openCopy = () => renderHook(() => useNewSessionScreenModel({ draftId: copied.draftId }), {
            wrapper: ({ children }: React.PropsWithChildren) => <NewSessionEmbeddedHostProvider host={{ ...host, params: {} }}>{children}</NewSessionEmbeddedHostProvider>,
        });
        const offersToSave = async (hook: Awaited<ReturnType<typeof openCopy>>) => {
            const current = hook.getCurrent();
            if (current.variant !== 'simple') throw new Error('Expected simple New Session surface');
            const line = await renderScreen(<>{current.simpleProps.composerBottomContent}</>);
            const offered = Boolean(line.findByTestId('new-session-save-as-preset'));
            await line.unmount();
            return offered;
        };
        const copy = await openCopy();
        expect(copy.getCurrent()).toMatchObject({ simpleProps: { selectedProfileId: 'builtin:work' } });
        expect(await offersToSave(copy)).toBe(false);
        await act(async () => {
            const current = copy.getCurrent();
            if (current.variant === 'simple') current.simpleProps.handlePermissionModeChange?.('read-only');
        });
        expect(await offersToSave(copy)).toBe(true);
        await copy.unmount();
        const reopened = await openCopy();
        expect(await offersToSave(reopened)).toBe(true);
        await reopened.unmount();
        await projection.unmount();
    });

    it('reports the enabled native sandbox preference from a pushed isolated Machine policy', async () => {
        const savedHome = await network.addHome('https://native-sandbox-policy.test', 'owner');
        const policy = { configuredSandboxes: {}, workKinds: {
            sessions: { kind: 'directly' }, botsChannels: { kind: 'directly' }, automationsWorkflows: { kind: 'directly' },
        }, agentNativeSandboxEnabled: false } as const;
        let machine = createMachineFixture({ id: 'studio', active: true, activeAt: Date.now(), storageMode: 'plain',
            metadata: createMachineMetadataFixture({ isolationV1: { environment: 'managed-guest', provisionerId: 'example.machine/guest' }, isolationPolicyV1: policy }) });
        network.setHttpResponder(async (input, init) => {
            const path = new URL(String(input)).pathname;
            if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 1 });
            if (path === '/v1/machines') return Response.json([createPlainMachineRowFixture({ id: machine.id, accountId: 'owner', machine })]);
            return createPlainMachineReadHttpResponseFixture(path, init, 'owner', machine);
        });
        network.setRpcResponder(async request => request.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE
            ? { protocolVersion: 1, projection: { v: 2, generation: 1, familiesById: {}, agentsById: {
                claude: { id: 'claude', title: 'Claude', capabilities: { nativeSandbox: { off: true },
                    sessions: { open: ['create'], delivery: ['newTurn'], cancel: true } } },
            } } } : {});
        await upsertAndActivateServer({ serverUrl: savedHome.serverUrl });
        await restoreConnectionToActiveServer({ token: savedHome.token });
        const scope = { serverId: savedHome.id, accountId: 'owner' };
        await vi.waitFor(() => {
            expect(storage.getState().isDataReady).toBe(true);
            expect(storage.getState().settingsScope).toEqual(scope);
        });
        storage.setState({ profileScope: scope, settingsScope: scope,
            settings: { ...settingsDefaults, useEnhancedSessionWizard: false } });
        storage.getState().applyMachines([machine], false, { sourceServerId: savedHome.id });
        const projection = await renderHook(() => useDaemonMergedProjectionInputs({ sections: 'complete', machineId: 'studio', serverId: savedHome.id }));
        await act(async () => { await vi.waitFor(() => expect(projection.getCurrent().phase, projection.getCurrent().failureReason).toBe('ready')); });
        const model = await renderHook(() => useNewSessionScreenModel({ draftId: 'native-sandbox-policy' }));
        const simple = () => {
            const current = model.getCurrent();
            if (current.variant !== 'simple') throw new Error('Expected simple New Session surface');
            return current.simpleProps;
        };
        expect(projection.getCurrent().inputs?.pluginProjectionV2?.agentsById?.claude?.capabilities?.nativeSandbox).toEqual({ off: true });
        expect(simple().selectedMachineId).toBe('studio');
        expect(simple().agentPickerSelectedOptionId).toBe(explicitTargetKey);
        await act(async () => { await vi.waitFor(() => expect(simple().nativeSandbox?.value).toBe('off')); });
        const permissionMode = simple().permissionMode;
        machine = { ...machine, metadataVersion: machine.metadataVersion + 1,
            metadata: { ...machine.metadata!, isolationPolicyV1: { ...policy, agentNativeSandboxEnabled: true } } };
        await act(async () => storage.getState().applyMachines([machine], false, { sourceServerId: savedHome.id }));
        expect(simple().nativeSandbox).toMatchObject({ value: 'on', source: 'machine',
            availability: { status: 'unavailable', reason: 'not_available_in_sandbox_type' } });
        expect(simple().permissionMode).toBe(permissionMode);
        await model.unmount();
        await projection.unmount();
    });

    it('says which sign-in another person\'s computer gets from a new Session', async () => {
        const savedHome = await network.addHome('https://requester-sign-in.test', 'guest');
        network.setHttpResponder(async input => new URL(String(input)).pathname === '/v1/account/encryption'
            ? Response.json({ mode: 'plain', updatedAt: 1 }) : null);
        await upsertAndActivateServer({ serverUrl: savedHome.serverUrl });
        await restoreConnectionToActiveServer({ token: savedHome.token });
        const scope = { serverId: savedHome.id, accountId: 'guest' };
        await vi.waitFor(() => {
            expect(storage.getState().isDataReady).toBe(true);
            expect(storage.getState().settingsScope).toEqual(scope);
        });
        storage.getState().applySettingsLocal({ useEnhancedSessionWizard: false });
        const share = (accessClass: 'full' | 'restricted' | undefined) => storage.getState().applyMachines([createMachineFixture({
            id: 'studio', active: true, activeAt: Date.now(), storageMode: 'plain', accessClass,
            access: { custodian: { accountId: 'ada', displayName: 'Ada' }, role: 'use', resourceMode: 'plain', accessState: 'ready' },
        })], false, { sourceServerId: savedHome.id });
        share('full');
        const model = await renderHook(() => useNewSessionScreenModel({ draftId: 'requester-sign-in' }));
        const readBadge = async () => {
            const current = model.getCurrent();
            if (current.variant !== 'simple') throw new Error('Expected simple New Session surface');
            const badge = current.simpleProps.statusBadges?.find(item => item.key === 'machine-requester-disclosure');
            const popover = await renderScreen(<>{badge?.renderPopover?.({ open: true, anchorRef: React.createRef<unknown>(), onRequestClose: () => undefined })}</>);
            const shown = popover.getTextContent();
            await popover.unmount();
            return ['fullSignIn', 'scopedSignIn'].filter(key => shown.includes(`machineRequester.${key}(`));
        };
        expect(await readBadge()).toEqual(['fullSignIn']);
        await act(async () => share('restricted'));
        expect(await readBadge()).toEqual(['scopedSignIn']);
        // A Home that doesn't say the access gets the careful sentence.
        await act(async () => share(undefined));
        expect(await readBadge()).toEqual(['fullSignIn']);
        await model.unmount();
    });

    it.each(['route', 'cold-home'] as const)('settles a draft whose Preset was deleted on %s', async surface => {
        const savedHome = await network.addHome(`https://profile-stability-${surface}.test`, 'owner');
        network.setHttpResponder(async input => new URL(String(input)).pathname === '/v1/account/encryption'
            ? Response.json({ mode: 'plain', updatedAt: 1 }) : null);
        network.setRpcResponder(async request => request.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE
            ? { protocolVersion: 1, projection: { v: 2, generation: 1, familiesById: {} } } : {});
        await upsertAndActivateServer({ serverUrl: savedHome.serverUrl });
        await restoreConnectionToActiveServer({ token: savedHome.token });
        const scope = { serverId: savedHome.id, accountId: 'owner' };
        await vi.waitFor(() => {
            expect(storage.getState().isDataReady).toBe(true);
            expect(storage.getState().settingsScope).toEqual(scope);
        });
        const machine = createMachineFixture({ id: 'studio', active: true, activeAt: Date.now(), storageMode: 'plain' });
        storage.setState({ profileScope: scope, settingsScope: scope,
            settings: { ...settingsDefaults, useEnhancedSessionWizard: false } });
        storage.getState().applyMachines([machine], false, { sourceServerId: savedHome.id });
        // A cold Home can reuse this current projection without demanding any new Machine work.
        const projection = await renderHook(() => useDaemonMergedProjectionInputs({ sections: 'complete', machineId: 'studio', serverId: savedHome.id }));
        await act(async () => { await vi.waitFor(() => expect(projection.getCurrent().phase, projection.getCurrent().failureReason).toBe('ready')); });
        const host = { params: { machineId: 'studio', backendTargetKey: explicitTargetKey }, targetServerId: savedHome.id,
            setParams: () => {}, openDraft: () => {}, onHandedOff: () => {}, demanded: false };
        const wrapper = surface === 'cold-home' ? ({ children }: React.PropsWithChildren) =>
            <NewSessionEmbeddedHostProvider host={host}>{children}</NewSessionEmbeddedHostProvider> : undefined;
        const seeded = seedAndOpenNewSession({ seed: { profileId: 'deleted-profile',
            directoryIntent: { kind: 'path', path: '/home/owner' } }, pluginId: 'happier.triage', scope,
            isCurrent: () => true, navigateToNewSession: () => {} });
        if (seeded.kind !== 'opened') throw new Error(`Expected the seeded draft to open, got ${seeded.kind}`);
        let renders = 0;
        const model = await renderHook(() => {
            if (++renders > 64) throw new Error('A deleted Preset does not settle');
            return useNewSessionScreenModel({ draftId: seeded.draftId });
        }, { wrapper });
        const selectedProfileId = () => {
            const current = model.getCurrent();
            expect(current.variant).toBe('simple');
            if (current.variant !== 'simple') throw new Error('Expected simple New Session surface');
            return current.simpleProps.selectedProfileId;
        };
        // Pending catalogs cannot establish that the Preset has disappeared.
        expect(selectedProfileId()).toBe('deleted-profile');
        await model.rerender();
        expect(selectedProfileId()).toBe('deleted-profile');
        await act(async () => {
            beginProfileCatalogLoad(scope);
            applyAcpCatalogSnapshot(scope, { status: 'ready', revision: 1, record: { v: 1, definitions: [] } }, true);
        });
        expect(selectedProfileId()).toBe('deleted-profile');
        // A complete Profile catalog can establish that the remembered selection is missing.
        await act(async () => applyProfileCatalogSnapshot(scope, { status: 'ready', source: 'destination',
            records: [], diagnostics: [], referenceGuardRevision: 'absent', authority: 'inactive',
            control: null, controlRevision: 'absent',
        }, true));
        await model.rerender();
        expect(selectedProfileId()).toBeNull();
        await act(async () => { await Promise.resolve(); });
        await act(async () => { await vi.waitFor(() => expect(
            readNewSessionDraftFromRepository({ scope, draftId: seeded.draftId })?.selectedProfileId ?? null).toBeNull()); });
        const settledRenders = renders;
        const previousThinkingDisplay = storage.getState().settings.sessionThinkingDisplayMode;
        await act(async () => {
            storage.getState().applySettingsLocal({ sessionThinkingDisplayMode: previousThinkingDisplay === 'inline' ? 'hidden' : 'inline' });
        });
        expect(storage.getState().settings.sessionThinkingDisplayMode).not.toBe(previousThinkingDisplay);
        expect(renders - settledRenders).toBe(0);
        await act(async () => {
            storage.getState().applySettingsLocal({ newSessionWizardColumnsEnabled: true });
        });
        expect(renders - settledRenders).toBe(0);
        await act(async () => {
            storage.getState().applySettingsLocal({ newSessionWizardSectionPresentationV1: { machines: 'dropdown' } });
        });
        expect(renders - settledRenders).toBe(0);
        for (const backendId of ['codex', 'claude', 'codex']) {
            await act(async () => {
                rememberLastUsedBackendSelection(scope, { lastUsedBackendTarget: { kind: 'backend', backendId } });
                rememberLastNewSessionAgentPickerView(scope, { kind: 'backend', backendTargetKey: `agent:happier.agent.${backendId}/${backendId}` });
            });
        }
        expect(renders - settledRenders).toBe(0);
        // Locality must not freeze real New Session inputs at mount.
        await act(async () => {
            storage.getState().applySettingsLocal({ useEnhancedSessionWizard: true });
        });
        expect(model.getCurrent().variant).toBe(surface === 'route' ? 'wizard' : 'simple');
        if (surface === 'cold-home') expect(renders - settledRenders).toBe(0);
        if (surface === 'route') {
            expect(renders).toBeGreaterThan(settledRenders);
            const wizard = model.getCurrent();
            expect(wizard.variant === 'wizard' && wizard.wizardProps.useColumnLayout).toBe(true);
            expect(wizard.variant === 'wizard' && wizard.wizardProps.sectionPresentation?.machines).toBe('dropdown');
            const beforeLayoutChange = renders;
            await act(async () => storage.getState().applySettingsLocal({
                newSessionWizardColumnsEnabled: false,
                newSessionWizardSectionPresentationV1: { machines: 'list' },
            }));
            const updated = model.getCurrent();
            expect(updated.variant === 'wizard' && updated.wizardProps.useColumnLayout).toBe(false);
            expect(updated.variant === 'wizard' && updated.wizardProps.sectionPresentation?.machines).toBe('list');
            expect(renders).toBeGreaterThan(beforeLayoutChange);
        }
        await model.unmount();
        await projection.unmount();
    });
});
