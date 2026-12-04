import { expect, it, vi } from 'vitest';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { definePlugin, type PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { seoChecksProtocol } from '@happier-dev/plugins-seo/checks';
import { activate, activateAccount, PLUGIN_MANIFEST as manifest } from './manifest.js';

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

it('exposes and runs four safe credential-selected research Actions', async () => {
    const { services, request } = boundaries([
        keywordItems, keywordItems,
        [{ items: [{ type: 'organic', rank_group: 1, url: 'https://example.test/', title: 'Result' }] }],
        [{ referring_domains: 3, backlinks: 0 }],
    ]);
    const host = await createPluginTestkit({ manifest, module: { activate, activateAccount }, services });
    try {
        expect(manifest.contributes.actions!.filter(action => action.surfaces.includes('ui')).map(action => action.id).sort()).toEqual([
            'backlinks/summary', 'keywords/ideas', 'keywords/metrics', 'serp/top',
        ]);
        for (const action of manifest.contributes.actions!.filter(action => action.surfaces.includes('ui'))) {
            expect(action).toMatchObject({
                dangerLevel: 'safe', readOnly: true, surfaces: ['ui', 'agent', 'mcp', 'cli'], execution: { target: 'account' },
                connectedAccountPurposeBindings: [{ path: 'credentialRef', purpose: 'dataforseo-read' }],
            });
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

it.each([
    { selected: [], optedIn: false },
    { selected: ['dataforseo-read'], optedIn: false },
    { selected: ['dataforseo-audit'], optedIn: true },
])('uses the SEO v1 operation and bills only with audit opt-in ($selected)', async ({ selected, optedIn }) => {
    const result = [{
        items: ['one', 'one', 'two'].map(page => ({
            keyword_data: { keyword: 'research', location_code: 2840, language_code: 'en', keyword_info: { search_volume: 40 } },
            ranked_serp_element: { serp_item: { type: 'organic', url: `https://example.test/${page}` } },
        })),
    }];
    const { services, request, materialize } = boundaries([result], selected);
    const contributor = await createPluginTestkit({ manifest, module: { activate, activateAccount }, services });
    const target = definePlugin({
        id: 'happier.seo', version: '0.0.0', entrypoints: { daemon: './daemon.js' },
        contributionPoints: { checks: seoChecksProtocol.point() },
        actions: { audit: {
            title: 'Audit', dangerLevel: 'safe', surfaces: ['cli'],
            async run(_input, context) {
                const operation = host.issueAdmittedTargetedOperation({
                    point: target.contributionPoints.checks, contributor: { testkit: contributor, contributionId: 'keyword-enrichment' }, role: 'audit',
                });
                return context.services.actions.executeAdmittedTargetedOperation(operation,
                    { siteId: 'site', crawlId: 'crawl', baseUrl: 'https://example.test/' }, { signal: context.signal });
            },
        } },
    });
    const host = await createPluginTestkit({ manifest: target.manifest, module: target, targetedContributionContributors: [contributor] });
    try {
        const value = await host.invokeAction('audit', {});
        if (optedIn) {
            expect(value).toEqual({ findings: [
                { code: 'dataforseo_keyword_cannibalization', kind: 'review', severity: 'Warning',
                    message: 'Multiple pages rank for “research” (en, location 2840). Reported monthly search volume: 40.',
                    urls: ['https://example.test/one', 'https://example.test/two'] },
            ] });
            expect(request).toHaveBeenCalledOnce();
            expect(materialize).toHaveBeenCalledWith('dataforseo-audit', expect.anything(), expect.objectContaining({ expectedAccount: credentialRef }));
        } else {
            expect(value).toEqual({ findings: [] });
            expect(request).not.toHaveBeenCalled();
            expect(materialize).not.toHaveBeenCalled();
        }
    } finally {
        await host.dispose();
        await contributor.dispose();
    }
});
