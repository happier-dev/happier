import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { MachineWorkspaceRefV1 } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import type { StorageState } from '@/sync/store/types';
import { registerStorageStateReader } from '@/sync/domains/state/storageStateReaderBridge';
import { createAnsweredMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { loadFlagCodeLines } from './loadFlagCodeLines';

const { rpc, execute } = vi.hoisted(() => ({ rpc: vi.fn(), execute: vi.fn() }));
vi.mock('@/sync/ops/actions/frontDoorRuntimeActionExecutor', () => ({ createFrontDoorActionExecute: () => execute }));
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', () => ({ machineRpcWithServerScope: rpc }));

const scope = { serverId: 'home', accountId: 'account' };
const lifetime = { scope, isCurrent: () => true, onRetire: () => ({ dispose() {} }) };
const checkout = (machineId: string, lastOpenedAtMs: number, sourceId = 'project'): MachineWorkspaceRefV1 =>
    ({ id: machineId, machineId, serverId: 'home', rootPath: '/project', createdAtMs: 0,
        lastOpenedAtMs, source: { sourceId, revision: 1 } });

function useCheckouts(workspaceRefs: readonly MachineWorkspaceRefV1[], reachable: readonly string[] = []) {
    const rows: NonNullable<StorageState['projectAccountRows']> = {
        scope, status: 'ready', coverage: 'complete', workspaceRefs, relationships: [], organizations: [], revisionsByPhysicalKey: {},
    };
    const machines = reachable.map(id => createAnsweredMachineFixture({ id, active: true, activeAt: Date.now() }));
    registerStorageStateReader(() => ({ profileScope: scope, projectAccountRows: rows,
        machines: Object.fromEntries(machines.map(machine => [machine.id, machine])), machineListByServerId: { home: machines },
    }) as Partial<StorageState> as StorageState);
}

describe('flag code references', () => {
    beforeEach(() => rpc.mockReset());

    it('uses the same project on a reachable computer and returns each literal match once', async () => {
        useCheckouts([checkout('other-project', 4, 'other'), checkout('offline', 3), checkout('online', 2)], ['other-project', 'offline', 'online']);
        const match = { line: 12, column16: 7, length16: 7, text: 'flag("buy.now"); flag("buy.now")', before: [], after: [] };
        rpc.mockResolvedValueOnce({ ok: false, code: 'root_not_found' }).mockResolvedValueOnce({
            ok: true, files: [{ path: 'src/shop.ts', matches: [match, { ...match, column16: 23 }] }],
            hasMore: false, coverage: 'complete',
        });
        expect(await loadFlagCodeLines(lifetime, { projectSourceId: 'project', keys: ['buy.now', 'buy*now'] })).toEqual({
            'buy.now': [{ path: 'src/shop.ts', line: 12, text: match.text }], 'buy*now': [],
        });
        expect(rpc.mock.calls.map(([call]) => call.machineId)).toEqual(['offline', 'online']);
        expect(rpc.mock.calls[1][0].payload).toMatchObject({ query: 'buy\\.now|buy\\*now', regex: true, rootPath: '/project' });
    });

    it('returns null when no checkout is reachable and does not search for a different Account', async () => {
        useCheckouts([checkout('offline', 3)], ['offline']);
        rpc.mockResolvedValue({ ok: false, code: 'root_not_found' });
        const input = { projectSourceId: 'project', keys: ['buy'] };
        expect(await loadFlagCodeLines(lifetime, input)).toBeNull();
        expect(await loadFlagCodeLines({ ...lifetime, scope: { ...scope, accountId: 'another' } }, input)).toBeNull();
        expect(rpc).toHaveBeenCalledTimes(1);
    });

    it('opens the newest reachable Project checkout with the instrumenting prompt and refuses when both computers are away', async () => {
        const { openFlagAgentSession } = await import('./openFlagAgentSession');
        const refs = [checkout('older', 1), { ...checkout('newest', 2), rootPath: '/newest' }];
        useCheckouts(refs, ['older', 'newest']);
        execute.mockResolvedValue({ ok: true, result: { kind: 'opened', draftId: 'draft', destination: 'newSession' } });
        const input = { projectSourceId: 'project', prompt: 'Investigate price', sendsEvent: true };
        expect(await openFlagAgentSession(lifetime, input)).toEqual({ status: 'opened' });
        expect(execute.mock.calls[0]?.[1]).toMatchObject({ seed: {
            placement: { kind: 'exactTarget', serverId: 'home', machineId: 'newest', directory: '/newest' },
            prompt: expect.stringContaining(input.prompt),
        } });
        const prompt: string = execute.mock.calls[0]?.[1].seed.prompt;
        expect(prompt.match(/window\.happierAnalytics\.capture/g)).toHaveLength(1);
        expect(prompt).toContain('readVersionContext');
        expect(prompt).toContain('createServerDeploymentVersions');
        expect(prompt).toContain('allocationRevision');
        expect(prompt).not.toMatch(/`\{\w+\}`/);
        // Taking flags out of the code has nothing to do with events.
        await openFlagAgentSession(lifetime, { projectSourceId: 'project', prompt: 'Remove it' });
        expect(execute.mock.calls[1]?.[1].seed.prompt).toBe('Remove it');
        useCheckouts(refs);
        expect(await openFlagAgentSession(lifetime, input)).toEqual({ status: 'refused', code: 'workspace_unavailable' });
        expect(execute).toHaveBeenCalledTimes(2);
    });

});
