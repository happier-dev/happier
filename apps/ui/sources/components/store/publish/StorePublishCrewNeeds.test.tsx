import * as React from 'react';
import { act } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AccountProfileSchema } from '@happier-dev/protocol/account/profile';
import { projectPortableCrewV1, type PortableCrewV1 } from '@happier-dev/protocol/artifacts/portableCrewV1';
import { PluginProjectionV2Schema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { DOCKER_ENGINE_RECIPE_REF_V1 } from '@happier-dev/protocol/machines/setup/machineRecipeReferenceV1';
import { LaunchProfileV2Schema, SESSION_PRESET_BODY_VERSION } from '@happier-dev/protocol/profiles/v2/schema';
import { BUILT_IN_ROLES_V1 } from '@happier-dev/protocol/prompts/roles/builtInRolesV1';
import type { SessionSetupBodyV1 } from '@happier-dev/protocol/sessions/creation/sessionSetupBodyV1';
import type { SetupNeedsV1 } from '@happier-dev/protocol/sessions/creation/setupNeedsV1';
import { useDaemonMergedProjectionInputs } from '@/agents/backendCatalog/useDaemonMergedProjectionInputs';
import { clearDaemonMergedProjectionCacheForTests } from '@/agents/backendCatalog/loadDaemonMergedProjectionInputs';
import { AppShellPluginUiProjectionValueProvider, type AppShellPluginUiProjectionValue } from '@/components/appShell/plugins/AppShellPluginUiProjection';
import { installSessionPaneRuntimeTestHarness } from '@/components/sessions/panes/sessionPaneRuntimeTestHarness';
import { PortableCrewContents } from '@/components/settings/crews/PortableCrewContents';
import { t } from '@/text';
import { ListPresentationProvider } from '@/components/ui/lists/listPresentation';
import { renderHook, renderScreen } from '@/dev/testkit';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { CONNECTED_ACCOUNT_PROJECTION_SECTIONS } from '@/sync/domains/plugins/ui/projectionSections';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { storage } from '@/sync/domains/state/storageStore';
import { applyConnectedAccountCatalogSnapshot, resetConnectedAccountCatalogSnapshotsForTests } from '@/sync/store/settings/connectedAccountCatalogSnapshot';
import { installConnectedServicesCommonModuleMocks } from '@/components/settings/connectedServices/connectedServicesTestHelpers';
import type { StorePublication } from './storePublication';
import { StorePublishCrewNeeds } from './StorePublishCrewNeeds';

installConnectedServicesCommonModuleMocks();
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('socket.io-client', async (importOriginal) => (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
// Machine RPC is a genuine boundary; the Agent declarations it answers with go through the real cache.
const machineRpc = vi.hoisted(() => vi.fn());
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', () => ({ machineRpcWithServerScope: machineRpc }));

const consumer = { pluginId: 'happier.agent.codex', localId: 'codex' } as const;
const service = { pluginId: 'happier.agent.codex', localId: 'openai-codex' } as const;
const keyService = { pluginId: 'happier.connected-account.openai', localId: 'openai' } as const;
const historyService = { pluginId: 'happier.test.history', localId: 'history' } as const;
const serviceId = 'happier.agent.codex/openai-codex';
const proposalOf = (id: string) => `bot-template-need-proposal:${id}`;
const proposal = proposalOf(serviceId);
const OWN = [{ purpose: { consumer, purpose: 'primary' }, choice: { account: 'own' as const } }];
const runtime = installSessionPaneRuntimeTestHarness({
    accountCurrentness: () => createPlainAccountEncryptionCurrentnessFixture({ settingsVersion: 7 }),
});

beforeEach(() => {
    clearDaemonMergedProjectionCacheForTests();
    resetConnectedAccountCatalogSnapshotsForTests();
    machineRpc.mockReset();
    machineRpc.mockImplementation(async ({ method }: { method: string }) => method.includes('contributionRegistryProjection.describe')
        ? { protocolVersion: 1, projection: PluginProjectionV2Schema.parse({ v: 2, generation: 1, agentsById: { codex: {
            id: 'codex', identity: consumer, isBuiltIn: true, title: 'Codex', connectedAccounts: [
                { purpose: 'primary', service, exclusiveGroup: 'model' },
                { purpose: 'openai-api-key', service: keyService, exclusiveGroup: 'model' },
                { purpose: 'history', service: historyService },
            ],
        } } }) } : { error: 'RPC method not found', errorCode: 'METHOD_NOT_FOUND' });
});

/** A Crew whose setup names Codex's sign-in, opened while the App already holds what Codex declares. */
async function openNeeds(connectedAccounts: SetupNeedsV1['connectedAccounts'], setup: Pick<SessionSetupBodyV1, 'connectedAccounts'> = { connectedAccounts: OWN },
    portableCopy?: PortableCrewV1) {
    const scope = { serverId: runtime.serverId, accountId: 'account-a' };
    storage.setState({ profileScope: scope, settingsScope: scope, profile: AccountProfileSchema.parse({ id: scope.accountId }) });
    storage.getState().applyMachines([createMachineFixture({ id: 'm1', activeAt: Date.now() })], true, { sourceServerId: scope.serverId });
    const accountLifetime = captureActiveServerAccountScopeLifetime();
    const value: AppShellPluginUiProjectionValue = { pluginUiProjection: null, pluginBrowserProjection: null,
        phase: 'unavailable', interactionEnabled: false, machineId: 'm1', serverId: scope.serverId, platform: 'web',
        accountLifetime, reloadConnectedAccountProjection() {}, clientExecutableActivation: { status: 'ready' }, reloadClientExecutables() {} };
    const wrapper = ({ children }: React.PropsWithChildren) => <runtime.Wrapper>
        <AppShellPluginUiProjectionValueProvider value={value}>
            <ListPresentationProvider value="page">{children}</ListPresentationProvider>
        </AppShellPluginUiProjectionValueProvider>
    </runtime.Wrapper>;
    const held = await renderHook(() => useDaemonMergedProjectionInputs({ machineId: 'm1', serverId: scope.serverId, enabled: true,
        sections: ['agentsById', ...CONNECTED_ACCOUNT_PROJECTION_SECTIONS] }), { wrapper });
    await vi.waitFor(() => expect(held.getCurrent().phase).toBe('ready'));
    machineRpc.mockClear();
    const crew = { crewId: 'crew-1', authoredNeeds: { software: [], mcpServers: [], connectedAccounts },
        copy: portableCopy ?? { v: 1, roles: [], presets: [], crew: { members: [{ rowId: 'row-1', as: 'subagent', label: 'Reviewer', job: 'review',
            setup: { kind: 'custom', setup: { preferredAgentTargetKey: buildBackendTargetKeyV2({ kind: 'backend', backendId: 'codex' }),
                ...setup } } }] } },
        mcpServerIds: ['own-mcp-server'], omissions: [] } as
        unknown as NonNullable<StorePublication['crew']>;
    const onSettled = vi.fn();
    const screen = await renderScreen(<StorePublishCrewNeeds scope={scope} crew={crew} onRevised={() => {}} onSettled={onSettled} />, { wrapper });
    return { screen, onSettled, scope };
}

describe('what a published Crew works best with', () => {
    it('shows the member whose Role is missing in the author preview and omits it from the portable copy', async () => {
        const { copy, omittedRoleRows } = await projectPortableCrewV1({ name: 'Release crew', members: [
            { rowId: 'builder', as: 'session', label: 'Builder', job: 'Build' },
            { rowId: 'inspector', as: 'session', roleId: 'deleted-role', job: 'Inspect' },
            { rowId: 'reviewer', as: 'session', label: 'Reviewer', job: 'Review' },
        ] }, { role: async () => null, preset: async () => null, crew: async () => null });
        const screen = await renderScreen(
            <ListPresentationProvider value="page">
                <PortableCrewContents copy={copy} omittedRoleRows={omittedRoleRows} scope={null} hints={false} testID="publish-crew" />
            </ListPresentationProvider>,
        );
        expect(screen.getTextContent()).toContain(t('roles.rail.unavailableRole'));
        expect(screen.getTextContent()).toContain('Builder');
        expect(screen.getTextContent()).toContain('Reviewer');
        expect(copy.crew.members.map(row => row.label)).toEqual(['Builder', 'Reviewer']);
        await screen.unmount();
    });

    it('offers software and only the public tool name from a preset used by the Crew', async () => {
        const preset = LaunchProfileV2Schema.parse({ v: SESSION_PRESET_BODY_VERSION, id: 'release', name: 'Release',
            createdAt: 1, updatedAt: 1, needs: {
                connectedAccounts: [],
                software: [{ key: 'docker', name: 'Docker Engine', recipe: DOCKER_ENGINE_RECIPE_REF_V1,
                    requirement: 'required', purpose: '', skipConsequence: '' }],
                mcpServers: [{ key: 'private-tool-id', name: 'Release documentation', requirement: 'required', purpose: '',
                    skipConsequence: '', definition: { name: 'private-tool-id', transport: 'stdio',
                        stdio: { command: { kind: 'literal', value: '/home/author/private-tool' }, args: [] }, env: {}, inputs: [] } }],
            } });
        const { copy } = await projectPortableCrewV1({ name: 'Release crew', members: [
            { rowId: 'release', as: 'session', label: 'Reviewer', job: 'Review the release',
                setup: { kind: 'preset', presetId: 'release', presetName: 'Release' } },
        ] }, { role: async () => null, preset: async () => ({ preset, hasSecretBindings: false }), crew: async () => null });
        const { screen, onSettled } = await openNeeds([], {}, copy);
        expect(screen.getTextContent()).toContain('Docker Engine');
        expect(screen.getTextContent()).toContain('Release documentation');
        expect(screen.getTextContent()).not.toContain('/home/author/private-tool');
        expect(screen.getTextContent()).not.toContain('private-tool-id');
        expect(onSettled).not.toHaveBeenCalled();

        await screen.pressByTestIdAsync('bot-template-need-proposal:mcp:Release documentation');
        expect(screen.findByTestId('bot-template-need-field:new:name')?.props.value).toBe('Release documentation');
        expect(screen.findByTestId('bot-template-mcp-endpoint')?.props.value).toBe('');
        expect(onSettled).not.toHaveBeenCalled();

        await screen.pressByTestIdAsync('bot-template-need-proposal:software:Docker Engine');
        expect(screen.findByTestId('bot-template-need:software:docker')).not.toBeNull();
        expect(screen.findByTestId('bot-template-need-proposal:software:Docker Engine')).toBeNull();
        expect(onSettled).toHaveBeenCalledWith(false);
    });

    it('proposes an account used by the Agent that a member names through its Role', async () => {
        const role = { ...BUILT_IN_ROLES_V1.builder, engine: { agentTargetKey: buildBackendTargetKeyV2({ kind: 'agent', identity: consumer }) } };
        const { copy } = await projectPortableCrewV1({ name: 'Release crew', members: [
            { rowId: 'reviewer', as: 'session', roleId: 'release-reviewer', job: 'Review the release' },
        ] }, { role: async () => role, preset: async () => null, crew: async () => null });
        const { screen } = await openNeeds([], {}, copy);
        await act(async () => { storage.setState({ profile: { ...storage.getState().profile,
            connectedAccountsV4: [{ ref: { service, accountId: 'work' }, revisionSemantics: 'revisioned', credentialRevision: 'revision-1',
                status: 'connected', kind: 'token', authenticationModeId: 'api-key', configurationReady: true, configurationRevision: null,
                displayName: 'Work account', scopes: [] }] } }); });
        await vi.waitFor(() => expect(screen.findByTestId(proposal)).not.toBeNull());
    });

    it('proposes the account its setups use, and lists it only once the author adds it', async () => {
        const { screen, onSettled } = await openNeeds([]);
        await vi.waitFor(() => expect(screen.findByTestId(proposal)).not.toBeNull());
        expect(screen.findAll(node => node.props.testID?.startsWith?.('bot-template-need:'))).toEqual([]);
        // Nothing is added by itself, so nothing holds publishing back; nothing was asked of a Machine either.
        expect(onSettled).not.toHaveBeenCalled();
        expect(machineRpc).not.toHaveBeenCalled();
        // The id of the author's own MCP server says nothing to anyone else.
        expect(screen.getTextContent()).not.toContain('own-mcp-server');
        expect(screen.getTextContent()).toContain('crews.noMoreSoftwareOrTools');

        await screen.pressByTestIdAsync(`${proposal}:add`);
        expect(screen.findByTestId(proposal)).toBeNull();
        expect(onSettled).toHaveBeenCalledWith(false);
        const row = screen.find(node => node.props.testID?.startsWith?.('bot-template-need:connectedAccounts:'));
        const key = row.props.testID.split(':').at(-1);
        await screen.pressByTestIdAsync(row.props.testID);
        expect(screen.findAll(node => node.props.subtitle === serviceId)).not.toEqual([]);
        await act(async () => { screen.changeTextByTestId(`bot-template-need-field:${key}:name`, 'ChatGPT plan'); });
        expect(screen.find(node => node.props.testID === row.props.testID && 'title' in node.props).props.title).toBe('ChatGPT plan');
    });

    // The setup shows "Each person's own account" ticked for every service until somebody chooses otherwise: that names
    // a service only once the author has an account for it, their own or a Team's they use.
    it('proposes an untouched account once the App holds one the author uses, and a chosen one always', async () => {
        const purposeOf = (purpose: string) => ({ consumer, purpose });
        const shown = (screen: Awaited<ReturnType<typeof openNeeds>>['screen']) => [serviceId, 'happier.connected-account.openai/openai',
            'happier.test.history/history'].map(id => screen.findByTestId(proposalOf(id)) !== null);
        const { screen, scope } = await openNeeds([], {});
        expect(shown(screen)).toEqual([false, false, false]);
        const connect = () => act(async () => { storage.setState({ profile: { ...storage.getState().profile,
            connectedAccountsV4: [{ ref: { service: keyService, accountId: 'work' }, revisionSemantics: 'revisioned', credentialRevision: 'revision-1',
                status: 'connected', kind: 'token', authenticationModeId: 'api-key', configurationReady: true, configurationRevision: null,
                displayName: 'Work key', scopes: [] }] } }); });
        await connect();
        expect(shown(screen)).toEqual([false, true, false]);
        await act(async () => { applyConnectedAccountCatalogSnapshot(scope, 'purposes', { status: 'ready', revision: 1, record: { key: 'purposes', value: {
            v: 1, bindings: [], teamResourceSelections: [{ purpose: purposeOf('history'), teamId: 'team-a', selection: {
                source: 'team_resource', resourceId: 'team-history', deliveryMode: 'brokered' } }],
        } } }, true); });
        expect(shown(screen)).toEqual([false, true, true]);
        expect(machineRpc).not.toHaveBeenCalled();

        // Codex signs in with one of its two model accounts at a time: the chosen one stands for both.
        const chosen = await openNeeds([]);
        await connect();
        expect(shown(chosen.screen)).toEqual([true, false, true]);
        const none = await openNeeds([], { connectedAccounts: null });
        await connect();
        expect(shown(none.screen)).toEqual([false, false, false]);
    });

    it('proposes nothing that is already listed, also under the older name of the service', async () => {
        const { screen } = await openNeeds([{ key: 'codex', name: 'OpenAI', serviceId: 'openai-codex',
            requirement: 'required', purpose: '', skipConsequence: '' }]);
        expect(screen.findByTestId('bot-template-need:connectedAccounts:codex')).not.toBeNull();
        expect(screen.findByTestId(proposal)).toBeNull();
        await screen.pressByTestIdAsync('bot-template-need:connectedAccounts:codex');
        await screen.pressByTestIdAsync('bot-template-need-remove:codex');
        expect(screen.findByTestId(proposal)).not.toBeNull();
    });
});
