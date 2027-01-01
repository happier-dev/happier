import type { DirectSessionsCandidatesListResponse } from '@happier-dev/protocol';
import { act } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';

import { renderHook } from '@/dev/testkit';

import { useDirectBrowseCandidates } from './useDirectBrowseCandidates';

const machineRpc = vi.hoisted(() => vi.fn<() => Promise<DirectSessionsCandidatesListResponse>>());
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', () => ({
    machineRpcWithServerScope: machineRpc,
}));

const source = { kind: 'piAgentDir' } as const;

function browse(searchTerm?: string) {
    return renderHook(() => useDirectBrowseCandidates({ machineId: 'machine', providerId: 'pi', source, searchTerm }));
}

describe('Direct browse pagination', () => {
    it('enriches a fast directory match when it returns on the last full search page', async () => {
        const oldest = { remoteSessionId: 's0', updatedAtMs: 1, details: { sessionDirName: 'needle' } };
        const newer = Array.from({ length: 50 }, (_, i) => ({
            remoteSessionId: `s${50 - i}`, updatedAtMs: 51 - i, title: 'needle',
        }));
        machineRpc.mockReset()
            .mockResolvedValueOnce({ ok: true, candidates: [oldest], searchIncomplete: true })
            .mockResolvedValueOnce({ ok: true, candidates: newer, nextCursor: 'page-2' })
            .mockResolvedValueOnce({
                ok: true, nextCursor: null,
                candidates: [{ ...oldest, title: 'Original', details: { cwd: '/project' } }],
            });

        const hook = await browse('needle');
        expect(hook.getCurrent().candidates).toEqual([...newer, oldest]);
        expect(hook.getCurrent().nextCursor).toBe('page-2');
        await act(async () => { await hook.getCurrent().loadMore(); });

        const { candidates, nextCursor } = hook.getCurrent();
        expect({ rows: candidates.length, ids: new Set(candidates.map(c => c.remoteSessionId)).size })
            .toEqual({ rows: 51, ids: 51 });
        expect(candidates.at(-1)).toEqual({ ...oldest, title: 'Original', details: { sessionDirName: 'needle', cwd: '/project' } });
        expect(nextCursor).toBeNull();
    });

    it('preserves provider order and existing fields across ordinary pages and repeated results', async () => {
        const first = { remoteSessionId: 'z', updatedAtMs: 2, title: 'Same', details: { cwd: '/first' } };
        const second = { remoteSessionId: 'a', updatedAtMs: 2, title: 'Same' };
        machineRpc.mockReset()
            .mockResolvedValueOnce({ ok: true, candidates: [first], nextCursor: 'next' })
            .mockResolvedValueOnce({ ok: true, candidates: [second], nextCursor: 'repeat' })
            .mockResolvedValueOnce({ ok: true, candidates: [second, { remoteSessionId: 'z', updatedAtMs: 1 }] });

        const hook = await browse();
        await act(async () => { await hook.getCurrent().loadMore(); });
        expect(hook.getCurrent().candidates).toEqual([first, second]);
        await act(async () => { await hook.getCurrent().loadMore(); });
        expect(hook.getCurrent().candidates).toEqual([first, second]);
        expect(hook.getCurrent().nextCursor).toBeNull();
    });
});
