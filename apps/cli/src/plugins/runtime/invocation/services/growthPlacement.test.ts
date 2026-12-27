import { describe, expect, it, vi } from 'vitest';
import axios from '@/api/client/credentialAxios';
import type { PluginInvocationServicesSeed } from './types';
import { createPluginActionCallerMaterializationFixture } from './actionCaller.testkit';
import { createPluginInvocationServiceBinding, createPluginInvocationServicesFactory } from './factory';

describe('Home placement host binding', () => {
    it('reads with the admitted requester Account, including when the Machine has another custodian', async () => {
        const get = vi.spyOn(axios, 'get').mockResolvedValue({ status: 200,
            data: { placement: { revision: 3, placement: { kind: 'cloud' } } } });
        const post = vi.spyOn(axios, 'post').mockResolvedValue({ status: 200,
            data: { ok: true, revision: 4, placement: { kind: 'moving', from: { kind: 'cloud' },
                to: { kind: 'machine', machineId: 'target-machine' }, imported: false } } });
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

            const accountHome = { credentials: { token: 'account-token', encryption: null },
                serverHttpBaseUrl: 'https://account-home.example', isCurrent: async () => true };
            const account = createServices({ ...seedWithoutRequester, growthPlacementAccount: accountHome }, binding);
            await expect(account.growthPlacement?.read('site-one')).resolves.toEqual({
                revision: 3, placement: { kind: 'cloud' },
            });
            expect(get).toHaveBeenLastCalledWith('https://account-home.example/v1/growth/sites/site-one/placement',
                expect.objectContaining({ headers: { authorization: 'Bearer account-token' }, signal }));

            const available = createServices({ ...seedWithoutRequester, growthPlacementAccount: accountHome, requesterAccount }, binding);
            expect(available.availability('growthPlacement')).toEqual({ status: 'available' });
            await expect(available.growthPlacement?.read('site-one')).resolves.toEqual({
                revision: 3, placement: { kind: 'cloud' },
            });
            expect(get).toHaveBeenCalledWith('https://requester-home.example/v1/growth/sites/site-one/placement',
                expect.objectContaining({ headers: { authorization: 'Bearer requester-token' }, signal }));
            const row = { kind: 'gscDay', id: 'sc-domain:example.com:2026-12-05', value: {
                property: 'sc-domain:example.com', date: '2026-12-05', clicks: 4, impressions: 50, ctr: 0.08, position: 11 } };
            get.mockResolvedValueOnce({ status: 200, data: { rows: [row] } });
            await expect(available.growthPlacement?.listSiteRows('site-one', 'gscDay', { take: 100 }, { signal }))
                .resolves.toEqual([row]);
            expect(get).toHaveBeenLastCalledWith('https://requester-home.example/v1/growth/sites/site-one/rows?kind=gscDay&take=100',
                expect.objectContaining({ headers: { authorization: 'Bearer requester-token' }, signal }));
            get.mockResolvedValueOnce({ status: 409, data: { ok: false, error: 'placement_conflict' } });
            await expect(available.growthPlacement?.listSiteRows('site-one', 'gscDay', { take: 100 }, { signal }))
                .rejects.toMatchObject({ code: 'placement_conflict' });
            await expect(available.growthPlacement?.move('site-one', 3,
                { kind: 'machine', machineId: 'target-machine' }, undefined, { signal }))
                .resolves.toMatchObject({ ok: true, revision: 4, placement: { kind: 'moving' } });
            expect(post).toHaveBeenLastCalledWith('https://requester-home.example/v1/growth/sites/site-one/placement',
                { revision: 3, destination: { kind: 'machine', machineId: 'target-machine' } },
                expect.objectContaining({ headers: { authorization: 'Bearer requester-token' }, signal }));
            post.mockResolvedValueOnce({ status: 409, data: { ok: false, error: 'placement_conflict' } });
            await expect(available.growthPlacement?.importCloudPage('site-one', 4, [], { signal }))
                .resolves.toEqual({ ok: false, error: 'placement_conflict' });
            expect(post).toHaveBeenLastCalledWith('https://requester-home.example/v1/growth/sites/site-one/placement/cloud-import-page',
                { revision: 4, rows: [] }, expect.objectContaining({ headers: { authorization: 'Bearer requester-token' }, signal }));
            const observation = { property: 'https://example.test/', daily: [], dimensions: [] };
            post.mockResolvedValueOnce({ status: 200, data: { ok: true } });
            await expect(available.growthPlacement?.writeBingObservation?.('site-one', 3, observation, { signal }))
                .resolves.toEqual({ ok: true });
            expect(post).toHaveBeenLastCalledWith('https://requester-home.example/v1/growth/sites/site-one/placement/bing-observation',
                { revision: 3, observation }, expect.objectContaining({ headers: { authorization: 'Bearer requester-token' }, signal }));
            post.mockResolvedValueOnce({ status: 403, data: { ok: false, error: 'terms_acceptance_required' } });
            await expect(available.growthPlacement?.move('site-one', 3, { kind: 'cloud' }, undefined, { signal }))
                .rejects.toMatchObject({ code: 'terms_acceptance_required' });
            post.mockResolvedValueOnce({ status: 404, data: { ok: false, error: 'machine_not_found' } });
            await expect(available.growthPlacement?.create('site-one', { kind: 'machine', machineId: 'target-machine' }, { signal }))
                .rejects.toMatchObject({ code: 'machine_not_found' });
            get.mockRejectedValueOnce(new Error('Home unavailable'));
            await expect(available.growthPlacement?.read('site-one', { signal }))
                .rejects.toMatchObject({ code: 'growth_placement_unavailable' });
        } finally { get.mockRestore(); post.mockRestore(); }
    });
});
