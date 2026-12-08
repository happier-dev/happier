import { afterEach, describe, expect, it, vi } from 'vitest';
import * as protocolAccountSettings from '@happier-dev/protocol/account/settings/accountSettings';
import * as collectionsV1 from '@happier-dev/protocol/plugins/data/collectionsV1';
import { PluginPortableReleaseManifestV1Schema, PluginAvailabilityActionHttpPathsV1 } from '@happier-dev/protocol/plugins/availability';
import { createPluginAccountAvailabilityReaderStore } from '@/sync/domains/plugins/availability/reader';
import { createPluginAccountCollectionContractBootstrap } from '@/sync/api/plugins/availability/ensureActivePluginAccountCollectionContract';
import { decodeBundledDeclarationJson, encodeBundledDeclarationJson } from '@/sync/domains/plugins/availability/bundledDeclarationJsonCodec.mjs';
import { settingsDefaults, settingsParse } from './settings';
import { loadStartupAccountPrivacyChoices } from '@/sync/domains/state/startupAccountSettings';
import { saveAccountSettings, saveActiveAccountSettingsScope } from '@/sync/domains/state/accountSettingsPersistence';

afterEach(() => {
    vi.restoreAllMocks();
    saveActiveAccountSettingsScope(null);
});

describe('W19-A cold-boot settings, collection claim, and bundled declaration cost contracts', () => {
    it('fast-paths empty settingsParse inputs and startup privacy reads with 0 full protocol Zod parses', () => {
        const parseSpy = vi.spyOn(protocolAccountSettings, 'accountSettingsParse');
        try {
            expect(settingsParse({})).toBe(settingsDefaults);
            expect(settingsParse(null)).toBe(settingsDefaults);
            expect(settingsParse(undefined)).toBe(settingsDefaults);
            expect(parseSpy).toHaveBeenCalledTimes(0);

            // Parity check: settingsDefaults matches full settingsParse on a non-empty input with no known overrides.
            const parsedWithUnknownKey = settingsParse({ __w19aParityProbe__: true }) as Record<string, unknown>;
            const { __w19aParityProbe__: _probe, ...rest } = parsedWithUnknownKey;
            expect(rest).toEqual(settingsDefaults);

            const scope = { serverId: 'srv-cold-boot', accountId: 'acc-cold-boot' };
            saveAccountSettings(scope, { ...settingsDefaults, analyticsOptOut: true, crashReportsOptOut: false }, 3);
            saveActiveAccountSettingsScope(scope);
            parseSpy.mockClear();

            expect(loadStartupAccountPrivacyChoices()).toEqual({
                analyticsOptOut: true,
                crashReportsOptOut: false,
            });
            expect(parseSpy).toHaveBeenCalledTimes(0);
        } finally {
            parseSpy.mockRestore();
        }
    });

    it('memoizes bundled manifest contract normalization and claim JSON serialization across repeated claims', async () => {
        const manifest = PluginPortableReleaseManifestV1Schema.parse({
            schemaVersion: 2,
            id: 'acme.cost',
            version: '1.0.0',
            displayName: 'Cost',
            runtime: { apiVersion: 1 },
            contributes: {
                accountCollections: [{
                    id: 'items',
                    schemaVersion: 1,
                    schema: { type: 'object', properties: { id: { type: 'string', maxLength: 128 } }, required: ['id'], additionalProperties: false },
                    rowIdField: 'id',
                    indexes: [],
                    uiQueries: [],
                    relations: [],
                    serverReadable: ['id'],
                    readableSchemaVersions: [1],
                }],
            },
        });
        const contracts = collectionsV1.normalizePluginAccountCollectionContractsV1({
            pluginId: manifest.id,
            contributions: manifest.contributes.accountCollections,
        });
        const ref = contracts[0]!;
        const scope = { serverId: 'srv-claim-cost', accountId: 'acc-claim-cost' };
        const accountLifetime = { scope, isCurrent: () => true, onRetire: () => ({ dispose: () => {} }) };
        const store = createPluginAccountAvailabilityReaderStore({
            hostBundledUi: [{
                pluginId: manifest.id,
                pluginVersion: manifest.version,
                packageName: '@happier-dev/plugins-cost',
                displayName: 'Cost',
                normalizedManifest: manifest,
                artifactGraphs: [],
                entriesById: {},
                collectionContracts: [ref],
            }],
        });
        store.replace({ scope, snapshot: { availabilityCursor: 0, intentReads: [], materializations: [], snapshots: [] } });

        const normalizeSpy = vi.spyOn(collectionsV1, 'normalizePluginAccountCollectionContractsV1');
        const stringifySpy = vi.spyOn(JSON, 'stringify');
        const request = vi.fn(async (path: string) => {
            if (path === PluginAvailabilityActionHttpPathsV1['account.plugins.availability.collectionWriters.claim']) {
                return new Response(JSON.stringify({
                    intent: {
                        pluginId: manifest.id,
                        desiredVersion: null,
                        enabled: true,
                        offlineUiHosting: 'disabled',
                        writableCollections: [ref],
                        revision: '1',
                    },
                }), { headers: { 'Content-Type': 'application/json' } });
            }
            return new Response('{}', { status: 404 });
        });
        const ensure = createPluginAccountCollectionContractBootstrap({
            captureRequestAuthority: async () => ({ request }),
            refreshAvailability: async () => {},
        });

        try {
            // Two sequential claims against the same immutable bundled manifest (e.g. before refresh settles)
            // must normalize contracts once and serialize the manifest payload once.
            await ensure({ pluginId: manifest.id, ref, accountLifetime, readAvailability: () => store.bind(scope) });
            const normalizeAfterFirst = normalizeSpy.mock.calls.length;
            const manifestStringifyAfterFirst = stringifySpy.mock.calls.filter(
                ([value]) => typeof value === 'object' && value !== null && 'manifest' in value,
            ).length;

            await ensure({ pluginId: manifest.id, ref, accountLifetime, readAvailability: () => store.bind(scope) });
            const manifestStringifyAfterSecond = stringifySpy.mock.calls.filter(
                ([value]) => typeof value === 'object' && value !== null && 'manifest' in value,
            ).length;

            expect(normalizeAfterFirst).toBe(1);
            expect(normalizeSpy.mock.calls.length).toBe(1);
            expect(manifestStringifyAfterFirst).toBe(1);
            expect(manifestStringifyAfterSecond).toBe(1);
        } finally {
            normalizeSpy.mockRestore();
            stringifySpy.mockRestore();
        }
    });

    it('hydrates pooled bundled declarations without Object.keys array allocations on ordinary schema nodes', () => {
        const shared = {
            type: 'object',
            properties: {
                alpha: { type: 'string', minLength: 1, maxLength: 64 },
                beta: { type: 'number', minimum: 0, maximum: 100 },
            },
            required: ['alpha'],
            additionalProperties: false,
        };
        const declaration = {
            pluginId: 'acme.codec',
            actions: Array.from({ length: 10 }, (_, index) => ({
                id: `action-${index}`,
                inputSchema: structuredClone(shared),
                outputSchema: structuredClone(shared),
            })),
        };
        const encoded = JSON.parse(JSON.stringify(encodeBundledDeclarationJson(declaration)));
        const keysSpy = vi.spyOn(Object, 'keys');
        try {
            const decoded = decodeBundledDeclarationJson(encoded);
            expect(decoded).toEqual(declaration);
            expect(keysSpy).toHaveBeenCalledTimes(0);
        } finally {
            keysSpy.mockRestore();
        }
    });
});
