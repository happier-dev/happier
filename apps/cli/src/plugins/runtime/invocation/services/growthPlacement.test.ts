import { describe, expect, it, vi } from 'vitest';
import axios from '@/api/client/credentialAxios';
import type { PluginInvocationServicesSeed } from './types';
import { createPluginActionCallerMaterializationFixture } from './actionCaller.testkit';
import { createPluginInvocationServiceBinding, createPluginInvocationServicesFactory } from './factory';

describe('Home placement host binding', () => {
    it('reads with the admitted requester Account, including when the Machine has another custodian', async () => {
        const get = vi.spyOn(axios, 'get').mockResolvedValue({ status: 200,
            data: { placement: { revision: 3, placement: { kind: 'cloud' } } } });
        try {
            const signal = new AbortController().signal;
            const plugin = { id: 'acme.alpha', version: '1.0.0' };
            const seed = {
                plugin,
                contribution: { id: 'run', qualifiedId: 'acme.alpha/actions/run' },
                occurrenceId: 'growth-placement',
                correlationId: 'growth-placement',
                surface: 'cli',
                resolveCurrentPluginMaterializationRef:
                    createPluginActionCallerMaterializationFixture(plugin.id).resolveCurrentPluginMaterializationRef,
                isOccurrenceCurrent: () => true,
                signal,
                requesterAccount: { credentials: { token: 'requester-token' },
                serverHttpBaseUrl: 'https://requester-home.example', isCurrent: async () => true },
            } as unknown as PluginInvocationServicesSeed;
            const createServices = createPluginInvocationServicesFactory({ loggerSink: { write() {} } });
            const binding = createPluginInvocationServiceBinding(seed.occurrenceId, 'binding');
            const { requesterAccount, ...seedWithoutRequester } = seed;
            const unavailable = createServices(seedWithoutRequester, binding);
            expect(unavailable.availability('growthPlacement')).toEqual({
                status: 'unavailable', code: 'plugin_service_unavailable',
            });
            expect(unavailable.growthPlacement).toBeUndefined();

            const available = createServices({ ...seedWithoutRequester, requesterAccount }, binding);
            expect(available.availability('growthPlacement')).toEqual({ status: 'available' });
            await expect(available.growthPlacement?.read('site-one')).resolves.toEqual({
                revision: 3, placement: { kind: 'cloud' },
            });
            expect(get).toHaveBeenCalledWith('https://requester-home.example/v1/growth/sites/site-one/placement',
                expect.objectContaining({ headers: { authorization: 'Bearer requester-token' }, signal }));
        } finally { get.mockRestore(); }
    });
});
