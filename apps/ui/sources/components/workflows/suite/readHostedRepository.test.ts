import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';

const rpc = vi.hoisted(() => vi.fn());
// The computer's answer lies outside the App; the Home, the Action and the choice of the computer stay real.
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', () => ({ machineRpcWithServerScope: rpc }));
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);

const { publishMachineActivities } = await import('@/sync/domains/machines/machineActivity');
const { storage } = await import('@/sync/domains/state/storage');
const { createWorkflowPullRequestPreviewSource } = await import('./workflowPullRequestPreviewSource');

beforeEach(async () => { await homes.reset(); rpc.mockReset(); });
afterEach(() => standardCleanup());

async function readAudience(machines: readonly string[]) {
    const serverId = await homes.addHome({ name: 'Shop', serverUrl: 'https://shop.test', accountId: 'account-a', currentAccount: true });
    const listed = machines.map((id) => createMachineFixture({ id, activeAt: Date.now() }));
    publishMachineActivities(listed.map((machine) => ({ machine, activity: machine, projections: [] })));
    storage.setState({ machineListByServerId: { [serverId]: listed }, machineListStatusByServerId: { [serverId]: 'idle' } });
    return createWorkflowPullRequestPreviewSource({ runId: 'run', lifetime: { scope: { serverId, accountId: 'account-a' }, isCurrent: () => true, onRetire: () => ({ dispose() {} }) } })
        .readAudience('acme/shop', new AbortController().signal);
}

it.each([
    ['private', { success: true, kind: 'private' }],
    ['public', { success: true, kind: 'public', repository: { label: 'acme/shop', url: 'https://github.com/acme/shop' } }],
    ['unknown', { success: false, kind: 'failed', code: 'repository_unavailable' }],
] as const)('asks source control on a computer of that Home who can open a repository (%s)', async (audience, answer) => {
    rpc.mockResolvedValue(answer);
    expect(await readAudience(['laptop'])).toBe(audience);
    expect(rpc).toHaveBeenCalledWith(expect.objectContaining({ machineId: 'laptop', method: 'scm.hostingRepository.get',
        payload: expect.objectContaining({ selector: expect.objectContaining({ repository: { nameWithOwner: 'acme/shop' } }) }) }));
});

it('says unknown where no computer can look', async () => {
    expect(await readAudience([])).toBe('unknown');
    expect(rpc).not.toHaveBeenCalled();
});
