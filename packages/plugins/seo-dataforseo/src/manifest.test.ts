import { expect, it, vi } from 'vitest';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { definePlugin, PluginError, type PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { dataForSeoAiVisibilityResult, seoRedirectSuggestionsRef } from '@happier-dev/seo-protocol/v1';
import { pluginActionRequiresPresentUserIntent } from '../../../protocol/src/plugins/actions/invocation.js';
import { PluginActionContributionV2Schema } from '../../../protocol/src/plugins/actions/v2.js';
import { activate, activateAccount, PLUGIN_MANIFEST as manifest } from './manifest.js';

it('exposes the named manifest and activation required by the artifact publisher', async () => {
    await expect(import('./index.js')).resolves.toMatchObject({
        manifest: { id: 'happier.seo.dataforseo' },
        activate: expect.any(Function),
    });
});

const credentialRef = { service: { pluginId: manifest.id, localId: 'dataforseo' }, accountId: 'research-account' };
const locale = { locationCode: 2840, languageCode: 'en' };
const metric = { keyword: 'research', searchVolume: 40, cpc: null, competition: null, difficulty: null };
const keywordItems = [{ items: [{ keyword: 'research', keyword_info: { search_volume: 40 } }] }];
const task = (result: unknown[]) => ({
    status: 200, headers: {},
    body: new TextEncoder().encode(JSON.stringify({ status_code: 20000, tasks: [{ status_code: 20000, result }] })),
});
type Services = PluginInvocationContext['services'];

function boundaries(results: unknown[][], selected: readonly string[] = []) {
    const getBinding = vi.fn<Services['connectedAccounts']['getBinding']>(async purpose => selected.includes(purpose)
        ? { purpose, service: credentialRef.service, account: credentialRef, target: { kind: 'account', displayName: 'Research account' } }
        : null);
    const materialize = vi.fn<Services['connectedAccounts']['materialize']>(async () => ({
        kind: 'httpHeaders', headers: { authorization: 'Basic Zml4dHVyZTpwYXNz' },
    }));
    const request = vi.fn<Services['http']['request']>(async () => task(results.shift() ?? []));
    return {
        services: { http: { request }, connectedAccounts: { getBinding, materialize } } as Pick<Services, 'http' | 'connectedAccounts'>,
        request, materialize,
    };
}

it('requires confirmation for credential-selected billable research', async () => {
    const { services, request } = boundaries([
        keywordItems, keywordItems,
        [{ items: [{ type: 'organic', rank_group: 1, url: 'https://example.test/', title: 'Result' }] }],
        [{ referring_domains: 3, backlinks: 0 }],
    ]);
    const host = await createPluginTestkit({ manifest, module: { activate, activateAccount }, services });
    try {
        const actions = manifest.contributes.actions!.filter(action => action.surfaces.includes('ui')
            && ['backlinks/summary', 'keywords/ideas', 'keywords/metrics', 'serp/top'].includes(action.id));
        expect(actions.map(action => action.id).sort()).toEqual([
            'backlinks/summary', 'keywords/ideas', 'keywords/metrics', 'serp/top',
        ]);
        for (const action of actions) {
            expect(action).toMatchObject({
                dangerLevel: 'externalSideEffect', confirmation: expect.any(Object),
                surfaces: ['ui', 'agent', 'mcp', 'cli', 'plugin'], execution: { target: 'account' },
                connectedAccountPurposeBindings: [{ path: 'credentialRef', purpose: 'dataforseo-read' }],
            });
            expect(action.readOnly).not.toBe(true);
            const declaration = PluginActionContributionV2Schema.parse(action);
            for (const surface of declaration.surfaces.filter(surface => surface !== 'plugin')) {
                expect(pluginActionRequiresPresentUserIntent(declaration, surface)).toBe(true);
            }
        }
        await expect(host.invokeAction('keywords/metrics', { credentialRef, keywords: ['research'], ...locale }))
            .resolves.toEqual({ keywords: [metric] });
        await expect(host.invokeAction('keywords/ideas', { credentialRef, seed: 'research', ...locale }))
            .resolves.toEqual({ keywords: [metric] });
        await expect(host.invokeAction('serp/top', { credentialRef, keyword: 'research', limit: 1, ...locale }))
            .resolves.toEqual({ results: [{ rank: 1, url: 'https://example.test/', title: 'Result' }] });
        await expect(host.invokeAction('backlinks/summary', { credentialRef, target: 'example.test' }))
            .resolves.toEqual({ referringDomains: 3, backlinks: 0, topBacklinks: [] });
        expect(request).toHaveBeenCalledTimes(4);
    } finally { await host.dispose(); }
});

it('requires paid approval and returns gap, broken destinations and independently sampled mentions', async () => {
    const { services, request } = boundaries([
        [{ items: [{ keyword_data: { keyword: 'unserved intent', keyword_info: { search_volume: 40 } } }] }],
        [{ items: [
            { url_from: 'https://ref.test/dead', url_to: 'https://example.test/ok', url_to_status_code: 200, rank: 1 },
            { url_from: 'https://ref.test/live', url_to: 'https://example.test/dead', url_to_status_code: 404, rank: 3 },
        ] }],
        [{ total_count: 0 }], [{ total_count: 2 }],
    ]);
    const readSuggestions = vi.fn((input: unknown) => {
        expect(input).toEqual({ siteId: 'site', urls: ['https://example.test/dead'] });
        return { suggestions: [{ source: 'https://example.test/dead', destination: 'https://example.test/current' }] };
    });
    const target = definePlugin({
        id: seoRedirectSuggestionsRef.pluginId, version: '0.0.0', entrypoints: { daemon: './daemon.js' },
        actions: { [seoRedirectSuggestionsRef.localId]: {
            title: 'Find live redirect destinations', dangerLevel: 'safe', surfaces: ['plugin'],
            run: readSuggestions,
        } },
    });
    const seo = await createPluginTestkit({ manifest: target.manifest, module: target });
    const host = await createPluginTestkit({ manifest, module: { activate, activateAccount }, services, actionTargets: [seo] });
    try {
        expect(request).not.toHaveBeenCalled();
        for (const id of ['keywords/gap', 'backlinks/broken', 'ai/visibility']) {
            const action = manifest.contributes.actions!.find(action => action.id === id);
            expect(action).toMatchObject({
                dangerLevel: 'externalSideEffect', confirmation: expect.any(Object),
                surfaces: expect.arrayContaining(['agent', 'plugin']),
            });
            expect(pluginActionRequiresPresentUserIntent(PluginActionContributionV2Schema.parse(action), 'agent')).toBe(true);
        }
        await expect(host.invokeAction('keywords/gap', { credentialRef, ...locale, domain: 'example.test', comparisonDomain: 'other.test' }))
            .resolves.toMatchObject({ keywords: [{ keyword: 'unserved intent', searchVolume: 40 }] });
        await expect(host.invokeAction('backlinks/broken', { credentialRef, target: 'example.test', siteId: 'site' }))
            .resolves.toMatchObject({ redirects: [{ source: 'https://example.test/dead', destination: 'https://example.test/current',
                referringUrls: ['https://ref.test/live'] }] });
        expect(readSuggestions).toHaveBeenCalledOnce();
        await expect(host.invokeAction('ai/visibility', { credentialRef, ...locale, domain: 'example.test', queries: ['one', 'two'], platform: 'google' }))
            .resolves.toMatchObject({ successfulRuns: 2, mentionRate: 0.5, range: { min: 0, max: 2 } });
        expect(request).toHaveBeenCalledTimes(4);
        expect(JSON.parse(new TextDecoder().decode(request.mock.calls[0][0].body))).toEqual([
            expect.objectContaining({ target1: 'other.test', target2: 'example.test', intersections: false }),
        ]);
    } finally {
        await host.dispose();
        await seo.dispose();
    }
});

it('measures one AI mention question with one billable request', async () => {
    const { services, request } = boundaries([[{ total_count: 2 }]]);
    const host = await createPluginTestkit({ manifest, module: { activate, activateAccount }, services });
    try {
        const input = { credentialRef, ...locale, domain: 'example.test', platform: 'google' };
        await expect(host.invokeAction('ai/visibility', { ...input, queries: [] })).rejects.toThrow();
        expect(request).not.toHaveBeenCalled();
        await expect(host.invokeAction('ai/visibility', { ...input, queries: ['best tool'] })).resolves.toMatchObject({
            successfulRuns: 1, mentionRate: 1, range: { min: 2, max: 2 },
        });
        expect(request).toHaveBeenCalledOnce();
    } finally { await host.dispose(); }
});

it.each(['saved', 'refused'] as const)('keeps paid AI mentions as an Artifact and in the answer when saving is %s', async (saving) => {
    const { services, request } = boundaries([[{ total_count: 0 }], [{ total_count: 2 }], []]);
    const documents: unknown[] = [];
    const execute = vi.fn(async (action: unknown, input: unknown) => {
        expect(action).toBe('artifact.create');
        if (saving === 'refused') throw new PluginError({ code: 'artifact_unavailable' });
        documents.push(input);
        return { artifactId: 'ai-mentions' };
    });
    const host = await createPluginTestkit({ manifest, module: { activate, activateAccount },
        services: { ...services, actions: { execute } as never } });
    try {
        const answer = await host.invokeAction('ai/visibility', { credentialRef, ...locale, domain: 'example.test',
            queries: ['best tool', 'which tool', 'any tool'], platform: 'google' });
        expect(answer).toMatchObject({
            successfulRuns: 2, mentionRate: 0.5,
            saved: saving === 'saved' ? { artifactId: 'ai-mentions' } : { error: 'artifact_unavailable' },
        });
        expect(dataForSeoAiVisibilityResult.safeParse(answer).success).toBe(true);
        expect(request).toHaveBeenCalledTimes(3);
        if (saving === 'refused') return;
        expect(documents).toEqual([{ header: { kind: 'markdown', title: 'AI mentions · example.test' }, body: expect.any(String) }]);
        const { body } = documents[0] as { body: string };
        expect(body).toContain('1 of 2 measured questions (50%)');
        expect(body).toContain('Period covered: point-in-time snapshot at ');
        expect(body).toContain('Source: DataForSEO AI Optimization LLM Mentions Search Mentions.');
        expect(body).toContain('- best tool: 0 mentions');
        expect(body).toContain('- which tool: 2 mentions');
        expect(body).toContain('- any tool: not measured: DataForSEO sent an answer that could not be read');
    } finally { await host.dispose(); }
});

it('keeps the paid answers when the credit runs out in the middle and asks nothing more', async () => {
    const { services, request } = boundaries([]);
    let creditAfter = 5;
    request.mockImplementation(async () => {
        if (creditAfter-- === 0) return { status: 402, headers: {}, body: new Uint8Array() };
        // The answers already on their way arrive after the refusal.
        await new Promise(resolve => setTimeout(resolve, 20));
        return task([{ total_count: 2 }]);
    });
    const save = vi.fn(async () => ({ artifactId: 'ai-mentions' }));
    const host = await createPluginTestkit({ manifest, module: { activate, activateAccount },
        services: { ...services, actions: { execute: save } as never } });
    const queries = Array.from({ length: 9 }, (_, index) => 'question ' + index);
    const input = { credentialRef, ...locale, domain: 'example.test', queries, platform: 'google' };
    try {
        const answer = dataForSeoAiVisibilityResult.parse(await host.invokeAction('ai/visibility', input));
        expect(answer).toMatchObject({ successfulRuns: 5, saved: { artifactId: 'ai-mentions' } });
        expect(answer.runs).toEqual(queries.map((query, index) => index < 5 ? { query, mentions: 2, status: 'measured' }
            : { query, status: 'failed', code: 'insufficient_balance' }));
        expect(request).toHaveBeenCalledTimes(6);

        creditAfter = 0;
        await expect(host.invokeAction('ai/visibility', { ...input, queries: ['question'] })).rejects.toMatchObject({ code: 'insufficient_balance' });
        expect(save).toHaveBeenCalledOnce();
    } finally { await host.dispose(); }
});

it('records live Google Overview citations, absence and failure through the paid Action', async () => {
    // Relevant fields from DataForSEO's Google Organic Live Advanced response example.
    const reference = { type: 'ai_overview_reference', source: 'lindasbakery.com', domain: 'www.lindasbakery.com',
        url: 'https://www.lindasbakery.com/', title: "Linda's Bakery", text: null };
    const overview = { type: 'ai_overview', asynchronous_ai_overview: false,
        items: [{ type: 'ai_overview_element', references: [reference] }], references: [reference] };
    const organic = { type: 'organic', domain: reference.domain, url: reference.url };
    const { services, materialize, request } = boundaries([
        [{ items: [organic, overview] }],
        [{ items: [organic] }],
        [{ items: [{ ...overview, references: null, items: [{ type: 'ai_overview_element', references: [{
            ...reference, domain: 'notlindasbakery.com', url: 'https://notlindasbakery.com/',
        }] }] }] }],
        [{ items: [{ ...overview, asynchronous_ai_overview: true, items: null, references: null }] }],
    ]);
    const save = vi.fn(async (_action: unknown, _input: unknown) => ({ artifactId: 'live-overview' }));
    const host = await createPluginTestkit({ manifest, module: { activate, activateAccount },
        services: { ...services, actions: { execute: save } as never } });
    try {
        const actionId = 'ai/google-overviews';
        const queries = ['bakery', 'cakes', 'bread', 'pastry'];
        const result = await host.invokeAction(actionId, { credentialRef, ...locale, domain: 'lindasbakery.com', queries });
        expect(result).toMatchObject({
            provider: 'dataforseo', surface: 'google_ai_overview', ...locale, domain: 'lindasbakery.com',
            cited: 1, successful: 3, total: 4, saved: { artifactId: 'live-overview' },
            observations: [
                { query: 'bakery', status: 'shown', citedPages: [reference.url] },
                { query: 'cakes', status: 'not_shown' },
                { query: 'bread', status: 'shown', citedPages: [] },
                { query: 'pastry', status: 'failed', code: 'invalid_provider_response' },
            ],
        });
        const contribution = PluginActionContributionV2Schema.parse(manifest.contributes.actions!.find(action => action.id === actionId));
        expect(contribution).toMatchObject({
            confirmation: { body: { fallback: expect.stringContaining('$0.006') } },
            surfaces: expect.arrayContaining(['ui', 'agent']),
        });
        expect(pluginActionRequiresPresentUserIntent(contribution, 'agent')).toBe(true);
        expect(pluginActionRequiresPresentUserIntent(contribution, 'ui')).toBe(true);
        expect(materialize).toHaveBeenCalledOnce();
        expect(request.mock.calls.map(([call]) => [new URL(call.url).pathname, JSON.parse(new TextDecoder().decode(call.body))]))
            .toEqual(queries.map(keyword => ['/v3/serp/google/organic/live/advanced', [{
                keyword, location_code: 2840, language_code: 'en', depth: 10, load_async_ai_overview: true,
            }]]));
        expect(save).toHaveBeenCalledExactlyOnceWith('artifact.create', {
            header: expect.objectContaining({ kind: 'seo.ai-overview.v1', aiOverview: expect.objectContaining({
                ...locale, domain: 'lindasbakery.com', cited: 1, successful: 3, total: 4,
            }) }),
            body: expect.stringContaining(`(<${reference.url}>)`),
        }, { signal: expect.any(AbortSignal) });
        const { body } = save.mock.calls[0]![1] as { body: string };
        expect(body).toContain('United States · English');
        expect(body).toContain('Cited for 1 of 3 measured queries. 1 query could not be measured.');
        expect(body).toContain('- pastry: not measured: DataForSEO sent an answer that could not be read');
        expect(body).not.toMatch(/invalid_provider_response|2840|T\d{2}:\d{2}:/);
    } finally { await host.dispose(); }
});
