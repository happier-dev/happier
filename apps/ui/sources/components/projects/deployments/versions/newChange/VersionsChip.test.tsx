import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildConfiguredAcpAgentSelectionV1 } from '@happier-dev/protocol/agents/executionTargetV1';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { PluginProjectionV2Schema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import type { PluginContributionIdentityV1 } from '@happier-dev/protocol/plugins/contribution-identity';

import { act, createDeferred, renderScreen, standardCleanup } from '@/dev/testkit';
import { createMachineFixture, createReadyMachineAgentInventoryFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { t } from '@/text';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
const machineRpc = vi.hoisted(() => vi.fn());
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', () => ({
    machineRpcWithServerScope: machineRpc,
}));

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const { machineAgentInventoryStore } = await import('@/agents/machineAgents/machineAgentInventoryStore');
const { clearDaemonMergedProjectionCacheForTests } = await import('@/agents/backendCatalog/loadDaemonMergedProjectionInputs');
const { serverAccountScopedResourceKey } = await import('@/sync/domains/scope/serverAccountScope');
const { VersionsChoiceContent } = await import('./VersionsChip');

const machineId = 'drawing-machine';
const accountId = 'drawing-account';
const acp = buildConfiguredAcpAgentSelectionV1('studio');
const custom = { agentId: acp.agentId, title: 'Studio', definitionId: 'studio' };
const codex = { agentId: 'codex', title: 'Codex' };
const claude = { agentId: 'claude', title: 'Claude' };
const fixture = createReadyMachineAgentInventoryFixture([codex, claude, custom]);
const codexIdentity = { pluginId: 'happier.agent.codex', localId: 'codex' };
const claudeIdentity = { pluginId: 'happier.agent.claude', localId: 'claude' };

function describeAgents(claudeCanDraw: boolean) {
    const row = (agent: typeof codex, identity: PluginContributionIdentityV1, allowsReadOnly: boolean) => ({
        ...fixture.projection.agentsById[agent.agentId]!,
        id: identity.localId,
        identity,
        capabilities: { surfaces: [], sessions: {
            open: ['create'], delivery: ['newTurn'], cancel: true, ...(allowsReadOnly ? { workspaceWrites: 'deny' } : {}),
        } },
    });
    return { protocolVersion: 1, projection: PluginProjectionV2Schema.parse({ v: 2, generation: 1, agentsById: {
        codex: row(codex, codexIdentity, true),
        claude: row(claude, claudeIdentity, claudeCanDraw),
        // The inventory routes configured Agents by their qualified identity.
        'custom-acp': row(custom, acp.agentTarget.identity, false),
    } }) };
}

async function setup() {
    await homes.reset();
    const serverId = await homes.addHome({ name: 'Drawing Home', serverUrl: 'https://drawers.example.test', accountId, currentAccount: true });
    const scope = { serverId, accountId };
    await publishMachineInventoryForTest(scope, [createMachineFixture({ id: machineId, activeAt: Date.now() })]);
    machineAgentInventoryStore.publish(serverAccountScopedResourceKey(scope, 'machine-agents', machineId), {
        status: 'ready', lastCheckedAt: 1, items: Object.values(fixture.capabilities.results).map(result => result.data),
    });
    return serverId;
}

const optionId = (id: string) => `selection-list:visitor-change-versions:option:${id}`;
type Agent = NonNullable<React.ComponentProps<typeof VersionsChoiceContent>['agent']>;
function agent(id: string, label: string, targetKey: string): Agent & { targetKey: string } {
    return { agentId: id, label, machineId, targetKey };
}

async function show(serverId: string, composer: Agent) {
    const changed = vi.fn();
    const screen = await renderScreen(<Picker />);
    function Picker() {
        const [drawWith, setDrawWith] = React.useState<React.ComponentProps<typeof VersionsChoiceContent>['drawWith']>(null);
        return <VersionsChoiceContent serverId={serverId} agent={composer} versions={2} onVersions={() => {}}
            drawWith={drawWith} onDrawWith={value => { setDrawWith(value); changed(value); }} reach="page" onReach={() => {}} />;
    }
    const option = (id: string) => screen.findByTestId(optionId(id));
    const isDisabled = (id: string) => option(id)?.props['aria-disabled'] === true;
    return { screen, option, isDisabled, changed };
}

afterEach(async () => {
    standardCleanup();
    clearDaemonMergedProjectionCacheForTests();
    machineRpc.mockReset();
    await homes.reset();
});

describe('Who draws', () => {
    it('keeps pending choices usable and explains a selected drawer refused by the arrival of Machine facts', async () => {
        const serverId = await setup();
        const projection = createDeferred<ReturnType<typeof describeAgents>>();
        machineRpc.mockReturnValue(projection.promise);
        const { screen, option, isDisabled, changed } = await show(serverId, agent(codex.agentId, codex.title,
            buildBackendTargetKeyV2({ kind: 'agent', identity: codexIdentity })));
        await vi.waitFor(() => expect(machineRpc).toHaveBeenCalled());
        await screen.pressByTestIdAsync(optionId(claude.agentId));
        expect(changed).toHaveBeenLastCalledWith({ agentId: claude.agentId, name: claude.title });

        await act(async () => { projection.resolve(describeAgents(false)); });
        await vi.waitFor(() => expect(isDisabled(claude.agentId)).toBe(true));
        expect(option(claude.agentId)?.props.accessibilityState?.selected).toBe(true);
        expect(isDisabled(custom.agentId)).toBe(true);
        expect(screen.getTextContent(option(claude.agentId)!)).toContain(t('errors.rolePolicyUnenforceable'));
        expect(changed).toHaveBeenCalledTimes(1);

        await screen.pressByTestIdAsync(optionId(codex.agentId));
        expect(changed).toHaveBeenLastCalledWith(null);
        await screen.unmount();
    });

    it('keeps a capable second drawer selectable after the Machine answers', async () => {
        const serverId = await setup();
        machineRpc.mockResolvedValue(describeAgents(true));
        const { screen, isDisabled, changed } = await show(serverId, agent(codex.agentId, codex.title,
            buildBackendTargetKeyV2({ kind: 'agent', identity: codexIdentity })));
        await vi.waitFor(() => expect(isDisabled(custom.agentId)).toBe(true));
        await screen.pressByTestIdAsync(optionId(claude.agentId));
        expect(changed).toHaveBeenLastCalledWith({ agentId: claude.agentId, name: claude.title });
        await screen.unmount();
    });

    it('explains why the first Agent cannot draw alone or in a pair when its detached drawing Run would be refused', async () => {
        const serverId = await setup();
        machineRpc.mockResolvedValue(describeAgents(true));
        const { screen, option, isDisabled, changed } = await show(serverId, agent(custom.agentId, custom.title, buildBackendTargetKeyV2(acp.agentTarget)));
        await vi.waitFor(() => expect(isDisabled(custom.agentId)).toBe(true));
        expect(option(custom.agentId)?.props.accessibilityState?.selected).toBe(true);
        expect(isDisabled(codex.agentId)).toBe(true);
        expect(screen.getTextContent()).toContain(t('errors.rolePolicyUnenforceable'));
        expect(changed).not.toHaveBeenCalled();
        await screen.unmount();
    });

    it('can select a drawer when the Machine projection cannot be read', async () => {
        const serverId = await setup();
        const projection = createDeferred<ReturnType<typeof describeAgents>>();
        machineRpc.mockReturnValue(projection.promise);
        const { screen, changed } = await show(serverId, agent(codex.agentId, codex.title,
            buildBackendTargetKeyV2({ kind: 'agent', identity: codexIdentity })));
        await vi.waitFor(() => expect(machineRpc).toHaveBeenCalled());
        await act(async () => { projection.reject(new Error('Machine read failed')); });
        await screen.pressByTestIdAsync(optionId(custom.agentId));
        expect(changed).toHaveBeenLastCalledWith({ agentId: custom.agentId, name: custom.title });
        await screen.unmount();
    });
});
