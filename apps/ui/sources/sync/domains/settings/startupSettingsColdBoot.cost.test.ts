import { afterEach, describe, expect, it, vi } from 'vitest';
import * as protocolAccountSettings from '@happier-dev/protocol/account/settings/accountSettings';
import * as collectionsV1 from '@happier-dev/protocol/plugins/data/collectionsV1';
import { PluginPortableReleaseManifestV1Schema, PluginAvailabilityActionHttpPathsV1, PluginAvailabilityCollectionWritersClaimActionInputV1Schema } from '@happier-dev/protocol/plugins/availability';
import { createPluginAccountAvailabilityReaderStore } from '@/sync/domains/plugins/availability/reader';
import { createPluginAccountCollectionContractBootstrap } from '@/sync/api/plugins/availability/ensureActivePluginAccountCollectionContract';
import { createActivePluginAccountAvailabilityProjectionHydrator } from '@/sync/api/plugins/availability/pluginAvailabilityProjection';
import { decodeBundledDeclarationJson, encodeBundledDeclarationJson } from '@/sync/domains/plugins/availability/bundledDeclarationJsonCodec.mjs';
import { settingsDefaults, settingsParse } from './settings';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverProfiles';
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

            const scope = { serverId: getActiveServerSnapshot().serverId, accountId: 'acc-cold-boot' };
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
        const { pluginId, collectionId, schemaVersion, contractDigest } = contracts[0]!;
        const ref = { pluginId, collectionId, schemaVersion, contractDigest };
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
        const publishUnclaimed = () => store.replace({
            scope,
            snapshot: { availabilityCursor: 0, intentReads: [], materializations: [], snapshots: [] },
        });
        publishUnclaimed();

        const normalizeSpy = vi.spyOn(collectionsV1, 'normalizePluginAccountCollectionContractV1');
        const stringifySpy = vi.spyOn(JSON, 'stringify');
        const claimBodies: string[] = [];
        const intent = {
            pluginId: manifest.id,
            desiredVersion: null,
            enabled: true,
            offlineUiHosting: 'disabled',
            writableCollections: [ref],
            revision: '1',
        };
        const request = async (path: string, init?: RequestInit) => {
            const route = path.split('?', 1)[0];
            if (route === PluginAvailabilityActionHttpPathsV1['account.plugins.availability.collectionWriters.claim']) {
                claimBodies.push(String(init?.body));
                return Response.json({ intent });
            }
            if (route === PluginAvailabilityActionHttpPathsV1['account.plugins.availability.materializations.read']) {
                return Response.json({ availabilityCursor: 1, snapshots: [], inventoryComplete: true, releases: [] });
            }
            if (route === PluginAvailabilityActionHttpPathsV1['account.plugins.availability.intents.list']) {
                return Response.json({
                    availabilityCursor: 1,
                    pluginIds: [pluginId],
                    failedPluginIds: [],
                    intentReads: [{ pluginId, response: {
                        availabilityCursor: 1, hostingCapability: { enabled: false }, intent,
                        release: null, uiArtifacts: [], packageAssets: [],
                    } }],
                });
            }
            throw new Error(`Unexpected Availability request: ${path}`);
        };
        const captureRequestAuthority = async () => ({ request });
        const hydrator = createActivePluginAccountAvailabilityProjectionHydrator({
            captureLifetime: () => accountLifetime,
            getServerSnapshot: () => ({ serverId: scope.serverId, generation: 1 }),
            captureRequestAuthority,
        });
        const ensure = createPluginAccountCollectionContractBootstrap({
            captureRequestAuthority,
            async refreshAvailability(pluginId) {
                hydrator.requestPlugins([pluginId]);
                const refreshed = await hydrator.refresh({ canMergePlugins: () => store.getSnapshot()?.intentCensusIncomplete !== true });
                if (refreshed) store.replace(refreshed);
            },
        });

        try {
            const countClaimSerializations = () => stringifySpy.mock.calls.filter(
                ([value]) => typeof value === 'object' && value !== null && 'manifestDigestSha256' in value,
            ).length;
            // A fresh Availability observation can require the same bundled declaration again.
            const claim = () => ensure({ pluginId: manifest.id, ref, accountLifetime, readAvailability: () => store.bind(scope) });
            expect(await claim()).toBe(true);
            expect(normalizeSpy).toHaveBeenCalledTimes(1);
            expect(countClaimSerializations()).toBe(1);

            store.clear();
            publishUnclaimed();
            expect(await claim()).toBe(true);
            expect(normalizeSpy).toHaveBeenCalledTimes(1);
            expect(countClaimSerializations()).toBe(1);
            expect(claimBodies).toHaveLength(2);
            expect(claimBodies[1]).toBe(claimBodies[0]);
            expect(PluginAvailabilityCollectionWritersClaimActionInputV1Schema.parse(JSON.parse(claimBodies[0]!)))
                .toEqual({ pluginId: manifest.id, manifestDigestSha256: expect.any(String) });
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
