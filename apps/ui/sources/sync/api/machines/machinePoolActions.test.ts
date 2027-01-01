import { describe, expect, it, vi } from 'vitest';

import type { ServerFetch } from '@/sync/http/client';
import { createMachinePoolActionClient, MachinePoolActionError } from './machinePoolActions';
import { MachinePoolPrivateLabelStoredV1Schema, MachinePoolPrivateViewV1Schema } from '@happier-dev/protocol/machines/pools/v1';

const POOL_ID = '00000000-0000-4000-8000-000000000001';

describe('machinePoolActions', () => {
    it('uses the canonical family endpoint and validates the response', async () => {
        const request = vi.fn(async () => new Response(JSON.stringify({ pools: [] }), { status: 200 }));
        const client = createMachinePoolActionClient({ request });

        await expect(client.execute('machines.pools.list', {}, { serverId: 'home-a' })).resolves.toEqual({ pools: [] });
        expect(request).toHaveBeenCalledWith('/v1/machines/pools/list', expect.objectContaining({
            method: 'POST',
            body: '{}',
        }), { includeAuth: true, recoveryRead: 'unbounded' });
    });

    it('opts into load limits without changing the legacy Home request body', async () => {
        const request = vi.fn<ServerFetch>().mockResolvedValueOnce(Response.json({ pools: [] }))
            .mockResolvedValueOnce(Response.json({ pools: [], loadLimitsSupported: true, future: true,
                memberEligibility: [{ machineId: 'machine', eligible: true, future: true }] }));
        const client = createMachinePoolActionClient({ request });
        await expect(client.execute('machines.pools.list', {}, { serverId: 'old-home' })).resolves.toEqual({ pools: [] });
        await expect(client.execute('machines.pools.list', {}, { serverId: 'new-home' }))
            .resolves.toEqual({ pools: [], loadLimitsSupported: true, memberEligibility: [{ machineId: 'machine', eligible: true }] });
        for (const [, init] of request.mock.calls) {
            expect(new Headers(init?.headers).get('accept')).toBe('application/json; happier-pool-load-limits=1');
            expect(init?.body).toBe('{}');
        }
    });

    it('preserves the eligibility refusal after one scoped request', async () => {
        const request = vi.fn<ServerFetch>()
            .mockResolvedValueOnce(Response.json({ code: 'invalid_request', message: 'Invalid Machine Pool request.' }, { status: 400 }))
            .mockResolvedValueOnce(Response.json({ pools: [], memberEligibility: [{ machineId: 'machine', eligible: true }] }));
        const client = createMachinePoolActionClient({ request });
        await expect(client.execute('machines.pools.list', { memberMachineIds: ['machine'], projection: 'eligibility' },
            { serverId: 'home-a' })).rejects.toMatchObject({ status: 400, detail: { code: 'invalid_request' } });
        expect(request.mock.calls.map(([, init]) => typeof init?.body === 'string' ? JSON.parse(init.body) : undefined)).toEqual([
            { memberMachineIds: ['machine'], projection: 'eligibility' },
        ]);
    });

    it('preserves the structured conflict result for editor recovery', async () => {
        const current = MachinePoolPrivateViewV1Schema.parse({
            pool: { id: POOL_ID, name: { kind: 'available', label: { content: { t: 'plain', v: 'Current' }, recipientEnvelope: null } }, description: null, revision: 2, createdAt: 1, updatedAt: 2, members: [] },
            availability: { state: 'known', connectedCount: 0, enabledCount: 0 },
        });
        const request = vi.fn(async () => new Response(JSON.stringify({ code: 'pool_changed', current }), { status: 409 }));
        const client = createMachinePoolActionClient({ request });

        const failure = await client.execute('machines.pools.update', {
            poolId: POOL_ID,
            expectedRevision: 1,
            name: MachinePoolPrivateLabelStoredV1Schema.parse({ content: { t: 'plain', v: 'Local' }, recipients: [] }),
            members: [],
        }, { serverId: 'home-a' }).catch((error) => error);

        expect(failure).toBeInstanceOf(MachinePoolActionError);
        expect(failure).toMatchObject({ status: 409, detail: { code: 'pool_changed', current } });
    });
});
