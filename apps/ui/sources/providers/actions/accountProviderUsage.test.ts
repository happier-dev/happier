import { afterEach, describe, expect, it } from 'vitest';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';

import { createProviderSettingsAccountHarness } from '@/dev/testkit/harness/providerSettingsHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { pushRuntimeFetchOverlay } from '@/utils/system/runtimeFetch';

import { createUiAccountProviderUsage } from './accountProviderUsage';

const account = createProviderSettingsAccountHarness();
await loadSyncSingletonForTests();
afterEach(() => account.reset());

describe('Account Provider catalogs', () => {
    it.each([
        { status: 503, body: { error: { code: 503 } } },
        { status: 200, body: {} },
    ])('keeps the models when a supplemental catalog fails with $status', async ({ status, body }) => {
        const { serverId } = await account.restore({ machines: [] });
        const context = await captureLazyActionAccountContext(serverId);
        const origin = 'https://provider.example.com';
        const restoreFetch = pushRuntimeFetchOverlay(next => async (input, init) => {
            const url = new URL(input instanceof Request ? input.url : input);
            if (url.origin !== origin) return next(input, init);
            if (url.pathname === '/models') return Response.json({ data: [{ id: 'model-a' }] });
            if (url.pathname === '/presets') return Response.json(body, { status });
            throw new Error(`Unexpected Provider request: ${url.pathname}`);
        });
        try {
            await expect(createUiAccountProviderUsage(context).probe({
                connectionId: 'pc_catalog',
                contributionKey: null,
                endpointUrl: origin,
                publicHeaders: {},
                credentials: [],
                primary: { path: '/models', parser: 'openai-models' },
                supplements: [{ path: '/presets', parser: 'openai-models' }],
            })).resolves.toEqual({ status: 'success', models: [{ id: 'model-a' }] });
        } finally {
            restoreFetch();
            context.dispose();
        }
    });
});

describe('Account Provider Saved Secret materialization', () => {
    it('carries Home scope refusal through Account Provider Test', async () => {
        const { serverId } = await account.restore({
            machines: [],
            httpAnswers: {
                'GET /v1/account/saved-secrets/resources/materials': {
                    status: 403,
                    body: { error: 'credential_scope_denied' },
                },
            },
        });
        const context = await captureLazyActionAccountContext(serverId);
        try {
            await expect(createUiAccountProviderUsage(context).probe({
                connectionId: 'pc_scope',
                contributionKey: null,
                endpointUrl: 'https://example.com/v1',
                publicHeaders: {},
                credentials: [{
                    savedSecretId: formatSharedSavedSecretRefV1('scope-test'),
                    destination: { kind: 'httpHeader', name: 'authorization', format: 'bearer' },
                }],
                primary: { path: '/models', parser: 'openai-models' },
                supplements: [],
            })).resolves.toMatchObject({
                status: 'error',
                error: { code: 'provider_secret_unavailable',
                    failureCause: { errorCode: 'credential_scope_denied', httpStatus: 403 } },
            });
        } finally {
            context.dispose();
        }
    });
});

describe('portable Account usage for bundled Providers', () => {
    it.each([
        ['happier.provider.zai/zai', false],
        ['happier.provider.ollama/ollama-cloud', true],
    ] as const)('publishes the Account parser and browser placement for %s', async (key, requiresMachineInBrowser) => {
        const { BUNDLED_ACCOUNT_PROVIDER_DECLARATIONS } = await import('@/agents/registry/generatedBundledPluginEntries');
        const definition = BUNDLED_ACCOUNT_PROVIDER_DECLARATIONS[key]?.definition;
        expect(definition?.accountParsers).toEqual({ artifactId: 'provider-parsers', exportName: 'activate' });
        expect(definition?.usageSources?.map(source => source.requiresMachineInBrowser === true)).toEqual([requiresMachineInBrowser]);
    });
});
