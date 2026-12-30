import { describe, expect, it, vi } from 'vitest';

import type { ServerFetch } from '@/sync/http/client';

import { createUiTeamDirectMaterialClient } from './teamDirectMaterial';

describe('createUiTeamDirectMaterialClient', () => {
    it('opens an Account-owned direct share through the Account material route', async () => {
        const request = vi.fn<ServerFetch>().mockResolvedValue(
            new Response(JSON.stringify({ status: 'unavailable', reason: 'preparing' })),
        );
        const headers = { 'x-happier-restricted-spawn-publication-proof': 'signed-model-change' };
        const client = createUiTeamDirectMaterialClient({
            request,
            accountMode: 'plain',
            headers,
            readOwnerMaterial: async () => { throw new Error('Unavailable material does not need Account keys'); },
        });
        const body = {
            resourceId: 'shared-model',
            slot: { kind: 'provider_model' },
            consumer: { kind: 'session', sessionId: 'session-1' },
        } satisfies Omit<Parameters<typeof client.open>[0], 'teamId' | 'signal'>;
        expect(await client.open({ teamId: null, ...body })).toEqual({ ok: false, reason: 'preparing' });
        expect(request).toHaveBeenCalledWith(
            '/v2/credential-resources/shared-model/direct-material',
            expect.objectContaining({ method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) }),
            { includeAuth: true, retry: 'none' },
        );
    });
});
