import { afterEach, describe, expect, it, vi } from 'vitest';
import { normalizePluginAccountCollectionContractsV1 } from '@happier-dev/protocol/plugins/data/collectionsV1';
import { computePluginManifestDigestV2 } from '@happier-dev/protocol/plugins/manifest/digest';
import { attachPrecomputedDeclarationFields } from '@happier-dev/protocol/plugins/contributions/deferredDeclarationFields';
import { PluginPortableReleaseManifestV1Schema, PluginAvailabilityActionHttpPathsV1 } from '@happier-dev/protocol/plugins/availability';
import { createPluginAccountAvailabilityReaderStore } from '@/sync/domains/plugins/availability/reader';
import { createActivePluginAccountAvailabilityProjectionHydrator } from './pluginAvailabilityProjection';
import { createPluginAccountCollectionContractBootstrap } from './ensureActivePluginAccountCollectionContract';

const admissionSpy = vi.hoisted(() => ({ calls: 0 }));

vi.mock('@happier-dev/cli-common/plugins/registration', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@happier-dev/cli-common/plugins/registration')>();
    return {
        ...actual,
        resolveManifestTargetedContributions: (...args: Parameters<typeof actual.resolveManifestTargetedContributions>) => {
            admissionSpy.calls += 1;
            return actual.resolveManifestTargetedContributions(...args);
        },
    };
});

const { resolveCachedManifestTargetedContributions } = await import('@/components/plugins/surfaces/accountTargetedContributionSnapshot');

function createClaimHarness(manifest: ReturnType<typeof PluginPortableReleaseManifestV1Schema.parse>) {
    const scope = { serverId: 'srv-w51c', accountId: 'acct-w51c' };
    const accountLifetime = { scope, isCurrent: () => true, onRetire: () => ({ dispose: () => {} }) };
    const contracts = normalizePluginAccountCollectionContractsV1({
        pluginId: manifest.id,
        contributions: manifest.contributes.accountCollections,
    });
    const { pluginId, collectionId, schemaVersion, contractDigest } = contracts[0]!;
    const ref = { pluginId, collectionId, schemaVersion, contractDigest };
    const store = createPluginAccountAvailabilityReaderStore({
        hostBundledUi: [{
            pluginId: manifest.id,
            pluginVersion: manifest.version,
            packageName: `@happier-dev/plugins-${manifest.id}`,
            displayName: typeof manifest.displayName === 'string' ? manifest.displayName : 'W51C Notes',
            normalizedManifest: manifest,
            artifactGraphs: [],
            entriesById: {},
            collectionContracts: [ref],
        }],
    });
    let claimed = false;
    let cursor = 1;
    const seenDigests: string[] = [];
    const response = (value: unknown) => new Response(JSON.stringify(value), { headers: { 'Content-Type': 'application/json' } });
    const request = async (path: string, init?: RequestInit) => {
        if (path === PluginAvailabilityActionHttpPathsV1['account.plugins.availability.collectionWriters.claim']) {
            const parsed = JSON.parse(String(init?.body ?? '{}')) as { pluginId: string; manifestDigestSha256: string };
            seenDigests.push(parsed.manifestDigestSha256);
            claimed = true;
            cursor += 1;
            return response({
                intent: {
                    pluginId: manifest.id,
                    desiredVersion: null,
                    enabled: true,
                    offlineUiHosting: 'disabled',
                    writableCollections: [ref],
                    revision: String(cursor),
                },
            });
        }
        const route = path.split('?', 1)[0];
        if (route === PluginAvailabilityActionHttpPathsV1['account.plugins.availability.materializations.read']) {
            return response({ availabilityCursor: cursor, snapshots: [], inventoryComplete: true, releases: [] });
        }
        if (route === PluginAvailabilityActionHttpPathsV1['account.plugins.availability.intents.list']) {
            const intentRead = {
                availabilityCursor: cursor,
                hostingCapability: { enabled: false },
                intent: {
                    pluginId: manifest.id,
                    desiredVersion: null,
                    enabled: true,
                    offlineUiHosting: 'disabled',
                    writableCollections: [ref],
                    revision: String(cursor),
                },
                release: null,
                uiArtifacts: [],
                packageAssets: [],
            };
            const named = (JSON.parse(String(init?.body ?? '{}')) as { pluginIds?: string[] }).pluginIds;
            if (named) {
                return response({
                    availabilityCursor: cursor,
                    pluginIds: [manifest.id],
                    failedPluginIds: [],
                    intentReads: named.map(id => ({ pluginId: id, response: intentRead })),
                });
            }
            return response({
                availabilityCursor: cursor,
                pluginIds: claimed ? [manifest.id] : [],
                failedPluginIds: [],
                intentReads: claimed ? [{ pluginId: manifest.id, response: intentRead }] : [],
            });
        }
        throw new Error(`Unexpected path: ${path}`);
    };
    const hydrator = createActivePluginAccountAvailabilityProjectionHydrator({
        captureLifetime: () => accountLifetime,
        getServerSnapshot: () => ({ serverId: scope.serverId, generation: 1 }),
        captureRequestAuthority: async () => ({ request }),
    });
    const ensure = createPluginAccountCollectionContractBootstrap({
        captureRequestAuthority: async () => ({ request }),
        refreshAvailability: async (namedPluginId?: string) => {
            if (namedPluginId) hydrator.requestPlugins([namedPluginId]);
            else hydrator.requireFullRefresh();
            const refreshed = await hydrator.refresh({ canMergePlugins: () => store.getSnapshot()?.intentCensusIncomplete !== true });
            if (refreshed) store.replace(refreshed);
        },
    });
    return {
        scope,
        accountLifetime,
        ref,
        store,
        hydrator,
        ensure,
        seenDigests,
        resetUnclaimed: async () => {
            claimed = false;
            cursor += 1;
            store.clear();
            hydrator.requireFullRefresh();
            const firstLoad = await hydrator.refresh();
            if (firstLoad) store.replace(firstLoad);
        },
    };
}

describe('W51-C J2a plugin manifest digest & targeted contribution admission cost contracts', () => {
    afterEach(() => {
        vi.restoreAllMocks();
        admissionSpy.calls = 0;
    });

    it('uses off-main-thread WebCrypto SHA-256 with WeakMap dedup and exact computePluginManifestDigestV2 parity', async () => {
        const subtle = globalThis.crypto?.subtle;
        expect(typeof subtle?.digest).toBe('function');
        const digestSpy = vi.spyOn(subtle!, 'digest');

        const manifest = PluginPortableReleaseManifestV1Schema.parse({
            schemaVersion: 2,
            id: 'acme.w51c.notes',
            version: '1.0.0',
            displayName: 'W51C Notes',
            runtime: { apiVersion: 1 },
            description: 'Large manifest fixture. '.repeat(256).trim(),
            contributes: {
                accountCollections: [{
                    id: 'notes',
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
        const expectedDigest = computePluginManifestDigestV2(manifest);
        const harness = createClaimHarness(manifest);
        await harness.resetUnclaimed();

        expect(await harness.ensure({
            pluginId: manifest.id,
            ref: harness.ref,
            accountLifetime: harness.accountLifetime,
            readAvailability: () => harness.store.bind(harness.scope),
        })).toBe(true);
        expect(harness.seenDigests).toEqual([expectedDigest]);
        // Cost contract: first hash must use native async WebCrypto subtle.digest once, never sync JS SHA-256!
        expect(digestSpy).toHaveBeenCalledTimes(1);

        // Second claim cycle on the same manifest reference must reuse cached digest body (0 extra subtle.digest calls).
        await harness.resetUnclaimed();
        expect(await harness.ensure({
            pluginId: manifest.id,
            ref: harness.ref,
            accountLifetime: harness.accountLifetime,
            readAvailability: () => harness.store.bind(harness.scope),
        })).toBe(true);
        expect(harness.seenDigests).toEqual([expectedDigest, expectedDigest]);
        expect(digestSpy).toHaveBeenCalledTimes(1);

        // Precomputed canonicalDeclarationDigest fast-path must execute 0 subtle.digest calls.
        const precomputedManifest = PluginPortableReleaseManifestV1Schema.parse({
            ...manifest,
            id: 'acme.w51c.precomputed',
        });
        const precomputedDigest = computePluginManifestDigestV2(precomputedManifest);
        attachPrecomputedDeclarationFields(precomputedManifest, { canonicalDeclarationDigest: precomputedDigest });
        const preHarness = createClaimHarness(precomputedManifest);
        await preHarness.resetUnclaimed();
        expect(await preHarness.ensure({
            pluginId: precomputedManifest.id,
            ref: preHarness.ref,
            accountLifetime: preHarness.accountLifetime,
            readAvailability: () => preHarness.store.bind(preHarness.scope),
        })).toBe(true);
        expect(preHarness.seenDigests).toEqual([precomputedDigest]);
        expect(digestSpy).toHaveBeenCalledTimes(1);
    });

    it('memoizes resolveManifestTargetedContributions across N identical declaration snapshots and invalidates on any real change', () => {
        const manifestA = PluginPortableReleaseManifestV1Schema.parse({
            schemaVersion: 2,
            id: 'acme.target',
            version: '1.0.0',
            displayName: 'Target',
            runtime: { apiVersion: 1 },
            contributes: {},
        });
        const sourceCustody = Object.freeze({
            kind: 'bundled_first_party' as const,
            packagedRuntime: { kind: 'source_declaration' as const, packageName: '@happier-dev/plugins-target' },
        });
        const makeDeclarations = (occurrenceId = 'occ-1', manifest = manifestA) => [{
            manifest,
            occurrenceId,
            sourceCustody,
        }];

        admissionSpy.calls = 0;
        const first = resolveCachedManifestTargetedContributions(makeDeclarations('occ-1'), undefined);
        for (let i = 0; i < 5; i += 1) {
            const repeated = resolveCachedManifestTargetedContributions(makeDeclarations('occ-1'), undefined);
            expect(repeated).toBe(first);
        }
        // Cost contract: 6 calls with freshly allocated arrays of identical declaration facts -> 1 admission!
        expect(admissionSpy.calls).toBe(1);

        // Changing occurrenceId MUST invalidate and re-admit.
        const changedOccurrence = resolveCachedManifestTargetedContributions(makeDeclarations('occ-2'), undefined);
        expect(changedOccurrence).not.toBe(first);
        expect(admissionSpy.calls).toBe(2);

        // Changing unavailablePlugins MUST invalidate and re-admit.
        const withUnavailable = resolveCachedManifestTargetedContributions(makeDeclarations('occ-2'), [{
            pluginId: 'acme.missing',
            code: 'plugin_manifest_unavailable',
        }]);
        expect(withUnavailable).not.toBe(changedOccurrence);
        expect(admissionSpy.calls).toBe(3);
    });
});
