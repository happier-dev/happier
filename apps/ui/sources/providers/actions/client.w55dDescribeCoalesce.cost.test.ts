import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDeferred } from '@/dev/testkit';
import {
    createProviderConnectionsDescribeFixture,
    createProviderConnectionViewFixture,
} from '@/dev/testkit/harness/providerSettingsHarness';

const executeSpy = vi.hoisted(() => vi.fn());
vi.mock('@/sync/ops/actions/lazyDefaultActionExecutor', () => ({
    createLazyDefaultActionExecutor: (options?: { onProviderRpcDispatched?: () => void }) => ({
        execute: async (actionId: string, input: unknown, context: unknown) => {
            options?.onProviderRpcDispatched?.();
            return executeSpy(actionId, input, context);
        },
        executeConfirmed: async (actionId: string, input: unknown, context: unknown) => {
            options?.onProviderRpcDispatched?.();
            return executeSpy(actionId, input, context);
        },
    }),
}));

import { describeProviderConnections } from './client';

type ProjectedTombstone = Readonly<{
    connectionId: string;
    contributionKey: string | null;
    lastDisplayName: string;
    deletedAt: number;
}>;

function describeSuccess(
    connectionIds: readonly string[],
    deletedConnection?: ProjectedTombstone | null,
) {
    const base = createProviderConnectionsDescribeFixture({
        connections: connectionIds.map(connectionId => createProviderConnectionViewFixture({
            connectionId,
            displayName: connectionId,
            providerName: 'OpenRouter',
        })),
    });
    return {
        ok: true as const,
        result: deletedConnection !== undefined ? { ...base, deletedConnection } : base,
    };
}

function approvalFor(serverId: string, accountId: string, signal: AbortSignal) {
    return {
        scope: { serverId, accountId },
        signal,
        onApprovalPending: vi.fn(),
    };
}

afterEach(() => {
    executeSpy.mockReset();
});

describe('W55-D describeProviderConnections in-flight coalescing cost contract', () => {
    it('coalesces identical concurrent describeProviderConnections reads onto one execution call', async () => {
        const gate = createDeferred<ReturnType<typeof describeSuccess>>();
        executeSpy.mockImplementation(() => gate.promise);
        const abortA = new AbortController();
        const abortB = new AbortController();

        const first = describeProviderConnections(
            { machineId: 'm1', serverId: 'home-1', connectionId: 'conn-openrouter' },
            approvalFor('home-1', 'acct-1', abortA.signal),
        );
        const second = describeProviderConnections(
            { machineId: 'm1', serverId: 'home-1', connectionId: 'conn-openrouter' },
            approvalFor('home-1', 'acct-1', abortB.signal),
        );

        gate.resolve(describeSuccess(['conn-openrouter'], null));
        const [r1, r2] = await Promise.all([first, second]);

        expect(r1.status).toBe('success');
        expect(r2.status).toBe('success');
        expect(executeSpy).toHaveBeenCalledTimes(1);

        // Zero TTL cache: a subsequent Refresh starts a new live call.
        executeSpy.mockResolvedValueOnce(describeSuccess(['conn-openrouter'], null));
        await describeProviderConnections(
            { machineId: 'm1', serverId: 'home-1', connectionId: 'conn-openrouter' },
            approvalFor('home-1', 'acct-1', abortA.signal),
        );
        expect(executeSpy).toHaveBeenCalledTimes(2);
    });

    it('coalesces a detail describe onto an in-flight rail collection describe for the same Account and Machine', async () => {
        const gate = createDeferred<ReturnType<typeof describeSuccess>>();
        executeSpy.mockImplementation(() => gate.promise);
        const abortRail = new AbortController();
        const abortDetail = new AbortController();

        const railPromise = describeProviderConnections(
            { machineId: 'm1', serverId: 'home-1' },
            approvalFor('home-1', 'acct-1', abortRail.signal),
        );
        const detailPromise = describeProviderConnections(
            { machineId: 'm1', serverId: 'home-1', connectionId: 'conn-openrouter' },
            approvalFor('home-1', 'acct-1', abortDetail.signal),
        );

        gate.resolve(describeSuccess(['conn-openrouter', 'conn-other']));
        const [rail, detail] = await Promise.all([railPromise, detailPromise]);

        expect(executeSpy).toHaveBeenCalledTimes(1);
        expect(rail.status).toBe('success');
        expect(detail.status).toBe('success');
        if (rail.status === 'success' && detail.status === 'success') {
            expect(rail.connections.map(c => c.connectionId)).toEqual(['conn-openrouter', 'conn-other']);
            expect(detail.connections.map(c => c.connectionId)).toEqual(['conn-openrouter']);
            expect(detail.deletedConnection).toBeNull();
        }
    });

    it('falls back to exact detail describe when connectionId is absent from shared collection (preserves deletedConnection tombstone)', async () => {
        const tombstone: ProjectedTombstone = {
            connectionId: 'conn-deleted',
            contributionKey: null,
            lastDisplayName: 'Removed',
            deletedAt: 1234,
        };
        executeSpy
            .mockResolvedValueOnce(describeSuccess(['conn-other']))
            .mockResolvedValueOnce(describeSuccess([], tombstone));
        const abort = new AbortController();

        const [rail, detail] = await Promise.all([
            describeProviderConnections({ machineId: 'm1', serverId: 'home-1' }, approvalFor('home-1', 'acct-1', abort.signal)),
            describeProviderConnections({ machineId: 'm1', serverId: 'home-1', connectionId: 'conn-deleted' }, approvalFor('home-1', 'acct-1', abort.signal)),
        ]);

        expect(executeSpy).toHaveBeenCalledTimes(2);
        expect(rail.status).toBe('success');
        expect(detail.status).toBe('success');
        if (detail.status === 'success') {
            expect(detail.connections).toEqual([]);
            expect(detail.deletedConnection).toEqual(tombstone);
        }
    });

    it('never shares in-flight describe reads across distinct Accounts or Homes and preserves per-borrower abort isolation', async () => {
        const gateA = createDeferred<ReturnType<typeof describeSuccess>>();
        const gateB = createDeferred<ReturnType<typeof describeSuccess>>();
        let physicalSignalA: AbortSignal | undefined;
        executeSpy
            .mockImplementationOnce((_id, _input, ctx: { signal?: AbortSignal }) => { physicalSignalA = ctx.signal; return gateA.promise; })
            .mockImplementationOnce(() => gateB.promise);

        const abortA1 = new AbortController();
        const abortA2 = new AbortController();
        const abortB = new AbortController();

        const a1 = describeProviderConnections(
            { machineId: 'm1', serverId: 'home-1', connectionId: 'conn-openrouter' },
            approvalFor('home-1', 'acct-A', abortA1.signal),
        ).catch(err => ({ aborted: true, err }));
        const a2 = describeProviderConnections(
            { machineId: 'm1', serverId: 'home-1', connectionId: 'conn-openrouter' },
            approvalFor('home-1', 'acct-A', abortA2.signal),
        );
        const b = describeProviderConnections(
            { machineId: 'm1', serverId: 'home-1', connectionId: 'conn-openrouter' },
            approvalFor('home-1', 'acct-B', abortB.signal),
        );

        await vi.waitFor(() => expect(executeSpy).toHaveBeenCalledTimes(2));
        abortA1.abort();
        await expect(a1).resolves.toMatchObject({ aborted: true });
        expect(physicalSignalA?.aborted).toBe(false);

        gateA.resolve(describeSuccess(['conn-openrouter'], null));
        gateB.resolve(describeSuccess(['conn-openrouter'], null));
        const [resA2, resB] = await Promise.all([a2, b]);
        expect(resA2.status).toBe('success');
        expect(resB.status).toBe('success');
    });
});
