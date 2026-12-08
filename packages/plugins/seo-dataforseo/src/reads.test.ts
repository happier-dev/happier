import { describe, expect, it, vi } from 'vitest';
import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { createDataForSeoClient, readBacklinks, readIdeas, readKeywordMetrics, readSerp } from './reads.js';
import { DATAFORSEO_MANUAL_MODE, dataForSeoAccountRuntime } from './account.js';
import { PLUGIN_MANIFEST } from './manifest.js';

const origin = 'https://api.dataforseo.com';
const authorization = 'Basic Zml4dHVyZTpwYXNz';
const locale = { locationCode: 2840, languageCode: 'en' };
const signal = new AbortController().signal;
const task = (result: unknown[], statusCode = 20000) => ({
    status_code: 20000,
    tasks: [{ status_code: statusCode, result }],
});

type Services = PluginInvocationContext['services'];
type Request = Parameters<Services['http']['request']>[0];

function setup(responses: readonly [status: number, body: unknown][]) {
    const queue = [...responses];
    const request = vi.fn(async (_input: Request) => {
        const [status, body] = queue.shift()!;
        return { status, headers: {}, body: new TextEncoder().encode(JSON.stringify(body)) };
    });
    const credentials = { get: async (key: string) => key === 'apiLogin' ? 'fixture' : 'pass' };
    const context = { credentials } as Parameters<NonNullable<typeof dataForSeoAccountRuntime.materialize>>[1];
    const materialize = vi.fn<Services['connectedAccounts']['materialize']>((_purpose, input) =>
        dataForSeoAccountRuntime.materialize!(input, context));
    return { request, materialize, client: createDataForSeoClient({ services: { http: { request }, connectedAccounts: { materialize } }, signal }) };
}

describe('DataForSEO live reads', () => {
    it('sends one keyword overview task with exact locale and keeps zero and null metrics distinct', async () => {
        const { client, materialize, request } = setup([[200, task([{ items: [
            { keyword: 'sample', keyword_info: { search_volume: 40, cpc: 0, competition: null }, keyword_properties: { keyword_difficulty: 9 } },
        ] }])]]);
        await expect(readKeywordMetrics({ keywords: ['sample'], ...locale }, client)).resolves.toEqual({
            keywords: [{ keyword: 'sample', searchVolume: 40, cpc: 0, competition: null, difficulty: 9 }],
        });
        expect(materialize).toHaveBeenCalledOnce();
        expect(request).toHaveBeenCalledWith(expect.objectContaining({
            url: origin + '/v3/dataforseo_labs/google/keyword_overview/live', method: 'POST',
            redirect: 'error', headers: expect.objectContaining({ authorization }),
        }), { signal });
        expect(JSON.parse(new TextDecoder().decode(request.mock.calls[0]![0].body))).toEqual([
            { keywords: ['sample'], location_code: 2840, language_code: 'en' },
        ]);
    });

    it('uses the seed and domain endpoints and keeps only organic results in rank order', async () => {
        const { client, request } = setup([
            [200, task([{ items: [{ keyword: 'seed idea' }] }])],
            [200, task([{ items: [{ keyword: 'domain idea' }] }])],
            [200, task([{ items: [
                { type: 'paid', rank_group: 1, url: 'https://example.test/paid' },
                { type: 'organic', rank_group: 2, url: 'https://example.test/two', title: 'Two' },
                { type: 'organic', rank_group: 1, url: 'https://example.test/one', title: 'One' },
            ] }])],
        ]);
        await expect(readIdeas({ seed: 'seed', limit: 3, ...locale }, client)).resolves.toMatchObject({ keywords: [{ keyword: 'seed idea' }] });
        await expect(readIdeas({ domain: 'example.test', limit: 3, ...locale }, client)).resolves.toMatchObject({ keywords: [{ keyword: 'domain idea' }] });
        await expect(readSerp({ keyword: 'seed', limit: 1, ...locale }, client)).resolves.toEqual({
            results: [{ rank: 1, url: 'https://example.test/one', title: 'One' }],
        });
        expect(request.mock.calls.map(([input]) => new URL(input.url).pathname)).toEqual([
            '/v3/dataforseo_labs/google/keyword_ideas/live',
            '/v3/dataforseo_labs/google/keywords_for_site/live',
            '/v3/serp/google/organic/live/advanced',
        ]);
    });

    it('combines referring-domain totals with ranked links using one credential materialization', async () => {
        const { client, materialize } = setup([
            [200, task([{ referring_domains: 3, backlinks: 9 }])],
            [200, task([{ items: [{ url_from: 'https://example.test/ref', url_to: 'https://site.test/', rank: 6 }] }])],
        ]);
        await expect(readBacklinks({ target: 'site.test', limit: 5 }, client)).resolves.toEqual({
            referringDomains: 3, backlinks: 9,
            topBacklinks: [{ sourceUrl: 'https://example.test/ref', targetUrl: 'https://site.test/', rank: 6 }],
        });
        expect(materialize).toHaveBeenCalledOnce();
    });

    it.each([
        [401, null, 'reconnect_required'],
        [402, null, 'insufficient_balance'],
        [429, null, 'rate_limited'],
        [200, task([], 40200), 'insufficient_balance'],
        [200, { status_code: 40100 }, 'reconnect_required'],
        [200, task([], 40101), 'provider_unavailable'],
    ])('reports provider HTTP %s and task failures without retry', async (status, body, code) => {
        const { client, request } = setup([[status, body]]);
        await expect(readKeywordMetrics({ keywords: ['sample'], ...locale }, client)).rejects.toMatchObject({ code });
        expect(request).toHaveBeenCalledOnce();
    });

    it('declares both Basic credential inputs as secrets and saves only credentials the provider accepts', async () => {
        expect(PLUGIN_MANIFEST.contributes.connectedAccountDescriptors).toMatchObject([{
            id: 'dataforseo', authentication: { modes: [{ fields: [
                { id: 'apiLogin', secret: true }, { id: 'apiPassword', secret: true },
            ] }] },
        }]);
        const { request } = setup([[401, null], [200, task([{ login: 'fixture' }])]]);
        const set = vi.fn(async (_key: string, _value: string) => undefined);
        const manual = dataForSeoAccountRuntime.authentication?.modes[DATAFORSEO_MANUAL_MODE];
        if (manual?.kind !== 'manual') throw new Error('Expected the manual connection');
        const context = { services: { http: { request } }, signal, attemptCredentials: { set } } as Parameters<typeof manual.complete>[1];
        const input = { fields: { apiLogin: 'fixture', apiPassword: 'pass' } };
        await expect(manual.complete(input, context)).resolves.toMatchObject({ status: 'rejected' });
        expect(set).not.toHaveBeenCalled();
        await expect(manual.complete(input, context)).resolves.toMatchObject({ status: 'connected' });
        expect(set.mock.calls).toEqual([['apiLogin', 'fixture', undefined], ['apiPassword', 'pass', undefined]]);
        expect(request).toHaveBeenLastCalledWith(expect.objectContaining({
            url: `${origin}/v3/appendix/user_data`, method: 'GET', redirect: 'error', headers: expect.objectContaining({ authorization }),
        }), { signal });
    });

    it('materializes Basic credentials only for the fixed origin', async () => {
        const get = vi.fn(async (key: string) => key === 'apiLogin' ? 'fixture' : 'pass');
        const context = { credentials: { get } } as Parameters<NonNullable<typeof dataForSeoAccountRuntime.materialize>>[1];
        const request = { kind: 'httpHeaders', headerNames: ['Authorization'] } as const;
        await expect(dataForSeoAccountRuntime.materialize!({ ...request, origin: 'https://elsewhere.test' }, context)).rejects.toThrow();
        expect(get).not.toHaveBeenCalled();
        await expect(dataForSeoAccountRuntime.materialize!({ ...request, origin }, context)).resolves.toEqual({
            kind: 'httpHeaders', headers: { authorization },
        });
    });
});
