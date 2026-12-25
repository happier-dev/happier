import axios from 'axios';
import { readFile } from 'node:fs/promises';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createRegistryHostV1, REGISTRY_ACTION_OUTPUT_SCHEMAS_V1, type RegistrySourceDescriptorV1 } from '@happier-dev/protocol/registries';
import { accountSettingsParse } from '@happier-dev/protocol';
import { PromptLibraryCatalogKeyV1Schema, PromptLibraryRowsListResponseV1Schema } from '@happier-dev/protocol/prompts/library/promptLibraryRowsV1';
import { createSavedSecretsCliHttpFixture } from '@/cli/actions/adapters/savedSecretsCliHttpFixture';
import { createInvocationSavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import {
    materializePreviewTemplateBindingsForHost,
    preparePreviewCompanionTemplateCreationForHost,
    type PreviewTemplateCreationPlanForHost,
} from './previewCreate';

afterEach(() => vi.restoreAllMocks());

describe('W30-B Preview Environment template creation Pass 3 cost contracts', () => {
    it('shares one registry host, deduplicates repeated template reads, and creates independent generated secrets concurrently', async () => {
        const fixture = await createSavedSecretsCliHttpFixture();
        try {
            const credentials = await fixture.deps.readCredentialsFn?.();
            if (!credentials) throw new Error('Missing credentials');
            const rawCatalog = JSON.parse(
                await readFile(new URL('../../../../../packages/plugins/deployment-templates/resources/registry/apps.json', import.meta.url), 'utf8'),
            ) as { schemaVersion: number; apps: Array<{ itemId: string; app: Record<string, unknown> }> };
            const pgEntry = rawCatalog.apps.find(entry => entry.itemId === 'postgresql')!;
            // Build 4 distinct catalog entries so we verify BOTH duplicate-ref dedup AND concurrent reads across distinct entries.
            const apps = ['postgresql', 'pg-analytics', 'pg-events', 'pg-billing'].map(itemId => ({
                itemId,
                app: structuredClone(pgEntry.app),
            }));
            const catalog = { schemaVersion: rawCatalog.schemaVersion, apps };

            const source: RegistrySourceDescriptorV1 = {
                id: 'apps',
                title: 'Apps',
                format: 'happier-catalog',
                kinds: ['app'],
                url: 'https://apps.test/catalog.json',
                enabled: true,
                addedAt: 1,
                origin: { kind: 'user' },
                removable: true,
            };

            const registry = createRegistryHostV1({
                host: 'node',
                readSources: async () => [source],
                http: {
                    getJson: async () => ({ ok: true, value: catalog, fetchedAt: 1 }),
                    getText: async () => { throw new Error('Unexpected text'); },
                    getBytes: async () => { throw new Error('Unexpected bytes'); },
                },
            });

            const templateRefs = await Promise.all(apps.map(async ({ itemId }) => {
                const item = REGISTRY_ACTION_OUTPUT_SCHEMAS_V1['registries.items.read'].parse(
                    await registry.execute('registries.items.read', { sourceId: 'apps', kind: 'app', itemId }),
                ).item;
                if (item.payload.kind !== 'app' || item.payload.state !== 'ready') throw new Error(`Expected ready ${itemId}`);
                return { sourceId: 'apps', itemId, version: item.summary.version!, ref: item.payload.ref };
            }));

            const { origin: _origin, removable: _removable, ...sourceRow } = source;
            let promptLibraryGets = 0;
            let catalogFetches = 0;
            const originalGet = axios.get.bind(axios);
            vi.spyOn(globalThis, 'fetch').mockImplementation(async url => {
                if (new URL(url instanceof Request ? url.url : String(url)).pathname.startsWith('/v1/features')) {
                    return Response.json({ features: {}, capabilities: {} });
                }
                catalogFetches += 1;
                return Response.json(catalog);
            });
            vi.spyOn(axios, 'get').mockImplementation(async (url, config) => {
                if (url.endsWith('/v1/account/profile')) return { status: 200, data: { id: 'account-cli-fixture' } };
                if (url.endsWith('/v1/account/entity-rows/prompt-library')) {
                    promptLibraryGets += 1;
                    return {
                        status: 200,
                        data: PromptLibraryRowsListResponseV1Schema.parse({
                            status: 'listed',
                            rows: PromptLibraryCatalogKeyV1Schema.options.map(key => ({
                                key,
                                revision: 1,
                                content: key === 'registry-sources'
                                    ? { t: 'plain', v: { key, value: { v: 2, sources: [sourceRow], disabledSourceIds: [] } } }
                                    : null,
                            })),
                        }),
                    };
                }
                return originalGet(url, config);
            });

            let activeSecretCreates = 0;
            let peakSecretCreates = 0;
            const originalRequest = axios.request.bind(axios);
            vi.spyOn(axios, 'request').mockImplementation(async request => {
                if (request.url?.endsWith('/v1/account/saved-secrets/resources') && request.method?.toUpperCase() === 'POST') {
                    activeSecretCreates += 1;
                    peakSecretCreates = Math.max(peakSecretCreates, activeSecretCreates);
                    await new Promise(resolve => setTimeout(resolve, 25));
                    try {
                        return await originalRequest(request);
                    } finally {
                        activeSecretCreates -= 1;
                    }
                }
                return originalRequest(request);
            });

            const scopeKey = fixture.inHome(() => resolveAccountSettingsScopeKey(credentials));
            const savedSecretOperationContext = createInvocationSavedSecretOperationContextV1({
                credentials,
                serverHttpBaseUrl: fixture.origin,
                snapshot: {
                    source: 'network',
                    settings: accountSettingsParse({}),
                    settingsVersion: 1,
                    loadedAtMs: 1,
                    scopeKey,
                    settingsSecretsReadKeys: [],
                },
                isCurrent: async () => true,
            });
            const host = { credentials, serverHttpBaseUrl: fixture.origin, savedSecretOperationContext };

            // 6 selections (4 distinct templates + 2 repeats of postgresql)
            const selections = [
                templateRefs[0]!,
                templateRefs[0]!,
                templateRefs[1]!,
                templateRefs[2]!,
                templateRefs[3]!,
                templateRefs[1]!,
            ].map(templateRef => ({
                kind: 'template' as const,
                templateRef,
                dataExportNames: ['DATABASE_URL', 'DIRECT_URL'],
                connectTo: { service: 'app' },
            }));

            const plan: PreviewTemplateCreationPlanForHost = await fixture.inHome(() =>
                preparePreviewCompanionTemplateCreationForHost({
                    name: 'pr-w30b-data',
                    existingTemplate: undefined,
                    selections,
                    context: {},
                }, host),
            );

            expect(plan.preparations).toHaveLength(6);
            // Sharing one CLI registry host reduces prompt-library reads from 6 -> 1 (6x fewer HTTP round-trips).
            expect(promptLibraryGets).toBe(1);
            expect(catalogFetches).toBe(1);

            const bindings = await fixture.inHome(() => materializePreviewTemplateBindingsForHost(plan, {}, host));
            expect(bindings.length).toBeGreaterThan(0);
            // 6 independent preparations creating Saved Secrets must run concurrently (peak >= 3), not serially (peak === 1).
            expect(peakSecretCreates).toBeGreaterThanOrEqual(3);
        } finally {
            await fixture.close();
        }
    });
});
