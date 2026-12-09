import * as React from 'react';
import { afterEach, expect, it, onTestFinished, vi } from 'vitest';
import { PluginProjectionV2Schema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { QualifiedConnectedAccountProfileV4Schema } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import { MCP_OAUTH_CALLBACK_URL_V1, MCP_SIGN_IN_CONNECTED_SERVICE_REF_V1 } from '@happier-dev/protocol/mcp/oauth/mcpOAuthClientIdentityV1';
import { mcpPluginServerProjectionKeyV1 } from '@happier-dev/protocol/mcp/servers/pluginItemsV1';
import { mcpPluginItemIdV1 } from '@happier-dev/protocol/mcp/servers/settingsV1';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { installRealActionExecutorModuleLoader } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { observeMachinePresenceForTest } from '@/dev/testkit/harness/machinePresence';
import { PluginSurfaceFocusEligibilityProvider } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { mcpServerRoute } from '@/components/settings/mcpServers/collection/mcpServerCollectionModel';
import { storeProjectRouteParams } from '../model/pluginsSurfaceRoutes';

const boundary = vi.hoisted(() => ({ rpc: vi.fn(), push: vi.fn() }));
vi.mock('expo-router', async () =>
    (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({ router: { push: boundary.push } }).module);
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', async () =>
    (await import('@/dev/testkit/mocks/serverScopedRpc')).createServerScopedMachineRpcBoundaryMock(boundary.rpc));

const home = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(home);
const { PluginSetupSection } = await import('./PluginSetupSection');

const item = { pluginId: 'example.setup', localId: 'remote' };
const itemId = mcpPluginItemIdV1(item);
const ref = { service: MCP_SIGN_IN_CONNECTED_SERVICE_REF_V1, accountId: itemId };
const grant = QualifiedConnectedAccountProfileV4Schema.parse({ ref, status: 'connected', authenticationModeId: 'oauth',
    configurationReady: true, configurationRevision: 'configuration-1', revisionSemantics: 'revisioned',
    credentialRevision: 'csr_aaaaaaaaaaaaaaaaaaaaaa', scopes: ['read'] });
const resource = 'https://mcp.example.test/mcp';
const configuration = {
    status: 'configuration', target: { kind: 'account', account: ref, modeId: 'oauth' },
    occurrenceId: 'host-mcp', sourceCustody: { kind: 'host' },
    mode: { id: 'oauth', kind: 'oauthAuthorizationCode', callbackUrl: MCP_OAUTH_CALLBACK_URL_V1,
        pkce: 'required', outcomeReconciliation: 'none' },
    configuration: { status: 'ready', revision: grant.configurationRevision,
        values: { serverId: itemId, resource, grantedScopes: grant.scopes, stepUpScopes: [] },
        configuredSecretFieldIds: [], missingFieldIds: [] },
};

function projection(url: string) {
    return PluginProjectionV2Schema.parse({
        v: 2, generation: 1, agentsById: {}, familiesById: { mcp: { family: 'mcp', entriesById: {
            [mcpPluginServerProjectionKeyV1(item)]: {
                id: item.localId, ...item, contributionKind: 'server', title: 'Remote tools',
                kind: 'static', transport: { kind: 'http', url, auth: { kind: 'oauth' } },
            },
        } } },
    });
}

afterEach(async () => { await standardCleanup(); await home.reset(); });

it('opens installed listing setup at the chosen Settings field in its Project', async () => {
    boundary.push.mockClear();
    const { getStorage } = await import('@/sync/domains/state/storageStore');
    const { resolveServerProfileScopeIdForIdentifier } = await import('@/sync/domains/server/serverProfiles');
    const serverId = await home.addHome({ name: 'Plugin Home', serverUrl: 'https://plugin-setup-target.test',
        serverIdentityId: 'srv_plugin_setup_target', accountId: 'owner', currentAccount: true, accountEncryptionMode: 'plain' });
    const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
    const { publishAppliedActiveServerSnapshot, publishAppliedActiveServerRuntimeAvailability } =
        await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
    getStorage().setState({ profileScope: { serverId: resolveServerProfileScopeIdForIdentifier(serverId), accountId: 'owner' } });
    publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
    onTestFinished(() => { publishAppliedActiveServerRuntimeAvailability(false); });
    const project = { serverId, projectKey: 'captured-project' };
    const setting = { key: 'endpoint', required: true, secretCustody: null, title: 'Endpoint' } as const;
    const secret = { key: 'apiKey', required: true, secretCustody: 'account', title: 'API key' } as const;
    const screen = await renderScreen(<PluginSetupSection pluginId={item.pluginId} title="Example setup" host="app"
        projection={null} machineId={null} serverId={serverId} project={project}
        settings={[{ field: setting, status: 'missing' }, { field: secret, status: 'missing' }]} testID="installed-setup" />);
    await screen.pressByTestIdAsync(`installed-setup.${JSON.stringify(['setting', setting.key, null, null])}.action`);
    await screen.pressByTestIdAsync(`installed-setup.${JSON.stringify(['secret', secret.key, 'account', null])}.action`);
    for (const setting of ['endpoint', 'apiKey']) {
        expect.soft(boundary.push).toHaveBeenCalledWith(expect.objectContaining({
            params: { pluginId: item.pluginId, ...storeProjectRouteParams(project), setting },
        }));
    }
});

it('reopens the installed Setup step when the plugin changes its MCP address', async () => {
    onTestFinished(await installRealActionExecutorModuleLoader());
    const { getStorage } = await import('@/sync/domains/state/storageStore');
    const { resolveServerProfileScopeIdForIdentifier } = await import('@/sync/domains/server/serverProfiles');
    const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
    const { publishAppliedActiveServerSnapshot, publishAppliedActiveServerRuntimeAvailability } =
        await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
    const serverId = await home.addHome({ name: 'Plugin Home', serverUrl: 'https://plugin-setup.test',
        serverIdentityId: 'srv_plugin_setup', accountId: 'owner', currentAccount: true, accountEncryptionMode: 'plain' });
    const scope = { serverId: resolveServerProfileScopeIdForIdentifier(serverId), accountId: 'owner' };
    const machine = createMachineFixture({ id: 'setup-machine', activeAt: Date.now(),
        access: { custodian: { accountId: scope.accountId, displayName: 'Owner' }, role: 'manage', resourceMode: 'plain', accessState: 'ready' } });
    const storage = getStorage();
    storage.setState({ settingsScope: scope, profileScope: scope, isDataReady: true,
        profile: { ...storage.getState().profile, id: scope.accountId, connectedAccountsV4: [grant,
            { ...grant, ref: { ...ref, accountId: 'another-mcp' } }] } });
    storage.getState().applyMachines([machine], true, { sourceServerId: scope.serverId, sourceAccountId: scope.accountId });
    observeMachinePresenceForTest(scope, [machine.id]);
    publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
    onTestFinished(() => { publishAppliedActiveServerRuntimeAvailability(false); });
    const configurationReads: string[] = [];
    boundary.rpc.mockImplementation(async request => {
        const command = request.payload.command;
        if (command.operation !== 'readConfiguration') throw new Error(`Unexpected operation ${command.operation}`);
        configurationReads.push(command.target.account.accountId);
        return configuration;
    });

    const setup = (declaredUrl: string, active: boolean) => <PluginSurfaceFocusEligibilityProvider active={active}>
        <PluginSetupSection pluginId={item.pluginId} title="Example setup" host="app" projection={projection(declaredUrl)}
            machineId={machine.id} serverId={serverId} settings={[]} testID="installed-setup" />
    </PluginSurfaceFocusEligibilityProvider>;
    const screen = await renderScreen(setup(resource, false));
    expect(configurationReads).toEqual([]);
    await screen.update(setup(resource, true));
    await waitForHomeGovernance(() => expect(screen.findByTestId('installed-setup.complete')).not.toBeNull());
    await screen.update(setup('https://mcp.example.test/replacement', true));

    const actionId = `installed-setup.${JSON.stringify(['mcpSignIn', itemId])}.action`;
    expect(screen.findByTestId('installed-setup.complete')).toBeNull();
    await screen.pressByTestIdAsync(actionId);
    expect(boundary.push).toHaveBeenCalledWith(mcpServerRoute(itemId));
    expect(configurationReads).toEqual([itemId]);
});
