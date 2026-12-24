import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RPC_ERROR_CODES } from '@happier-dev/protocol/rpc';
import { RpcError } from '@happier-dev/protocol/rpcErrors';

import { renderHook, standardCleanup, teamSummaryFixture } from '@/dev/testkit';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';

// Only the Machine network boundary is replaced; the projection cache and its failure classes stay real.
const transport = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', () => ({ machineRpcWithServerScope: transport.rpc }));
const home = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(home);
const { useHomeTeamCredentialModelCatalog } = await import('./useHomeTeamCredentialModelCatalog');
const { resetTeamsDirectoryEngineForTests } = await import('@/sync/engine/teams/teamsDirectoryEngine');
const { resetTeamsSnapshotsForTests } = await import('@/sync/store/teams/teamsSnapshots');
const { resetTeamActionClientForTests } = await import('@/sync/ops/teams/teamActionClient');
const { clearDaemonMergedProjectionCacheForTests } = await import('@/agents/backendCatalog/loadDaemonMergedProjectionInputs');

const reset = async () => {
    resetTeamsDirectoryEngineForTests();
    resetTeamsSnapshotsForTests();
    resetTeamActionClientForTests();
    clearDaemonMergedProjectionCacheForTests();
    transport.rpc.mockReset();
    await home.reset();
};
beforeEach(reset);
afterEach(async () => { standardCleanup(); await reset(); });

const agentTargetKey = 'agent:happier.agent.opencode/opencode';

async function openCatalog(placement: Readonly<{ machineId?: string; managedPresetCatalogControllerId?: string }>) {
    const serverId = await home.addHome({ name: 'Preset Home', serverUrl: 'https://preset-controller.example.test',
        accountId: 'member', currentAccount: true, teamsEnabled: true, credentialResourcesEnabled: true });
    home.answer(serverId, '/v1/teams/list', { body: { items: [teamSummaryFixture({ id: 'team-1' })], nextCursor: null } });
    home.answer(serverId, '/v1/teams/credential-resources/entitled/list', { body: { resources: [], nextCursor: null } });
    home.answer(serverId, '/v1/teams/credential-resources/entitled/discover', { select: input => {
        const applications = typeof input === 'object' && input !== null && 'applications' in input
            && Array.isArray(input.applications) ? input.applications : [];
        const page = { resources: [], nextCursor: null };
        return { body: { ...page, failures: [], ...(applications.length > 0 ? { applicationPages: applications.map(() => page) } : {}) } };
    } });
    // The person may start with the Preset, but its managing computer isn't shared with them.
    transport.rpc.mockRejectedValue(new RpcError('refused', RPC_ERROR_CODES.FORBIDDEN));
    return renderHook(() => useHomeTeamCredentialModelCatalog({ serverId, enabled: true, agentTargetKey, ...placement }));
}

describe('Team model catalog for a Preset that makes a new computer', () => {
    it('settles without a refusal when the managing computer is not shared with the person', async () => {
        const catalog = await openCatalog({ managedPresetCatalogControllerId: 'preset-controller' });
        await waitForHomeGovernance(() => expect(transport.rpc).toHaveBeenCalled());
        await waitForHomeGovernance(() => expect(catalog.getCurrent().current).toBe(true));
        expect(catalog.getCurrent().condition).toBeNull();
        expect(catalog.getCurrent().probe).toMatchObject({ phase: 'idle', failed: false });
        expect(catalog.getCurrent().declarationContext.kind).toBe('account');
    });

    it('still says so when the computer the work runs on refuses the person', async () => {
        const catalog = await openCatalog({ machineId: 'machine-a' });
        await waitForHomeGovernance(() => expect(catalog.getCurrent().condition?.reason).toBe('denied'));
        expect(catalog.getCurrent().probe).toMatchObject({ failed: true });
    });
});
