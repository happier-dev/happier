import type { DirectSessionsCandidatesListResponse } from '@happier-dev/protocol';
import { act } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';

import { createDeferred, renderHook } from '@/dev/testkit';

import { useDirectBrowseCandidates } from './useDirectBrowseCandidates';

const machineRpc = vi.hoisted(() => vi.fn());
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', () => ({
    machineRpcWithServerScope: machineRpc,
}));

const source = { kind: 'piAgentDir' } as const;
const sessions = Array.from({ length: 52 }, (_, i) => ({ remoteSessionId: `s${51 - i}`, updatedAtMs: 51 - i }));
const firstPage = sessions.slice(0, 50);
const lastPage = { ok: true, candidates: sessions.slice(50), nextCursor: null } satisfies DirectSessionsCandidatesListResponse;

async function changeSearchWhilePaging() {
    const oldPage = createDeferred<DirectSessionsCandidatesListResponse>();
    machineRpc.mockReset()
        .mockResolvedValueOnce({ ok: true, candidates: firstPage, nextCursor: 'old' })
        .mockReturnValueOnce(oldPage.promise)
        .mockResolvedValueOnce({ ok: true, candidates: sessions.slice(-1), searchIncomplete: true })
        .mockResolvedValueOnce({ ok: true, candidates: firstPage, nextCursor: 'p2' });

    const hook = await renderHook((searchTerm: string) => useDirectBrowseCandidates({
        machineId: 'machine-1', providerId: 'pi', source, searchTerm,
    }), { initialProps: '' });
    let oldLoad!: Promise<void>;
    await act(async () => { oldLoad = hook.getCurrent().loadMore(); });
    expect(hook.getCurrent().loadingMore).toBe(true);

    await hook.rerender('needle');
    expect(hook.getCurrent().nextCursor).toBe('p2');
    expect(hook.getCurrent().candidates).toHaveLength(51);
    expect(hook.getCurrent().candidates.at(-1)?.remoteSessionId).toBe('s0');
    return { getCurrent: hook.getCurrent, oldPage, oldLoad };
}

describe('useDirectBrowseCandidates pagination across searches', () => {
    it('can reach every matching session after the previous page settles', async () => {
        const { getCurrent, oldPage, oldLoad } = await changeSearchWhilePaging();
        await act(async () => {
            oldPage.resolve(lastPage);
            await oldLoad;
        });
        expect(getCurrent().nextCursor).toBe('p2');
        machineRpc.mockResolvedValueOnce(lastPage);
        await act(async () => { await getCurrent().loadMore(); });

        expect(new Set(getCurrent().candidates.map((item) => item.remoteSessionId)).size).toBe(52);
        expect(machineRpc).toHaveBeenLastCalledWith(expect.objectContaining({
            payload: expect.objectContaining({ searchTerm: 'needle', cursor: 'p2', limit: 50 }),
        }));
        expect(getCurrent().nextCursor).toBeNull();
        expect(getCurrent().loadingMore).toBe(false);
    });

    it.each(['resolves', 'rejects'])('keeps the new page pending when the old page %s', async (outcome) => {
        const { getCurrent, oldPage, oldLoad } = await changeSearchWhilePaging();
        const currentPage = createDeferred<DirectSessionsCandidatesListResponse>();
        machineRpc.mockReturnValueOnce(currentPage.promise);
        const searchResults = getCurrent().candidates;
        expect(getCurrent().loadingMore).toBe(false);
        let currentLoad!: Promise<void>;
        await act(async () => { currentLoad = getCurrent().loadMore(); });
        expect(getCurrent().loadingMore).toBe(true);

        await act(async () => {
            if (outcome === 'resolves') oldPage.resolve(lastPage);
            else oldPage.reject(new Error('stale page failed'));
            await oldLoad;
        });
        expect(getCurrent().loadingMore).toBe(true);
        await act(async () => { await getCurrent().loadMore(); });
        expect(getCurrent().candidates).toEqual(searchResults);
        expect(getCurrent().nextCursor).toBe('p2');
        expect(getCurrent().error).toBeNull();

        await act(async () => {
            currentPage.resolve(lastPage);
            await currentLoad;
        });
        expect(getCurrent().loadingMore).toBe(false);
        expect(getCurrent().nextCursor).toBeNull();
        expect(getCurrent().candidates.some((item) => item.remoteSessionId === 's1')).toBe(true);
    });
});
