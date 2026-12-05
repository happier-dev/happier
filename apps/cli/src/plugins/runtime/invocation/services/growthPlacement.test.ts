import { describe, expect, it, vi } from 'vitest';
import axios from '@/api/client/credentialAxios';
import type { PluginInvocationServicesSeed } from './types';
import { bindGrowthPlacement } from './growthPlacement';

describe('Home placement host binding', () => {
    it('reads with the admitted requester Account, including when the Machine has another custodian', async () => {
        const get = vi.spyOn(axios, 'get').mockResolvedValue({ status: 200,
            data: { placement: { revision: 3, placement: { kind: 'cloud' } } } });
        try {
            const signal = new AbortController().signal;
            const seed = { signal, requesterAccount: { credentials: { token: 'requester-token' },
                serverHttpBaseUrl: 'https://requester-home.example', isCurrent: async () => true },
            } as unknown as PluginInvocationServicesSeed;
            await expect(bindGrowthPlacement(seed)?.read('site-one')).resolves.toEqual({
                revision: 3, placement: { kind: 'cloud' },
            });
            expect(get).toHaveBeenCalledWith('https://requester-home.example/v1/growth/sites/site-one/placement',
                expect.objectContaining({ headers: { authorization: 'Bearer requester-token' }, signal }));
        } finally { get.mockRestore(); }
    });
});
