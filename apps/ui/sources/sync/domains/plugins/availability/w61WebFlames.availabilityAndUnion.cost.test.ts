import { afterEach, describe, expect, it, vi } from "vitest";
import { PluginPortableReleaseManifestV1Schema, PluginAvailabilityActionHttpPathsV1 } from "@happier-dev/protocol/plugins/availability";
import * as collectionsV1 from "@happier-dev/protocol/plugins/data/collectionsV1";
import { computePluginManifestDigestV2 } from "@happier-dev/protocol/plugins/manifest/digest";
import {
    attachPrecomputedDeclarationFields,
    defineDeferredDeclarationField,
} from "@happier-dev/protocol/plugins/contributions/deferredDeclarationFields";
import { defineProtocolLiteral, defineProtocolObject, defineProtocolString } from "@happier-dev/plugin-sdk/protocol";
import * as uiProjection from "@/sync/domains/plugins/ui/projection";
import { prepareProjectionPluginIndex } from "@/sync/domains/plugins/ui/projectionUnionIndex";
import { createPluginAccountAvailabilityReaderStore, type PluginHostBundledUiDeclaration } from "./reader";
import { createPluginAccountCollectionContractBootstrap } from "@/sync/api/plugins/availability/ensureActivePluginAccountCollectionContract";
import { createActivePluginAccountAvailabilityProjectionHydrator } from "@/sync/api/plugins/availability/pluginAvailabilityProjection";

function makeFrozenProjectionModel(pluginCount: number, mutatedPluginId?: string, mutatedVersion = "2.0.0"): uiProjection.PluginUiProjectionModel {
    const actionsById: Record<string, any> = {};
    const installedPackagesById: Record<string, any> = {};
    for (let i = 0; i < pluginCount; i += 1) {
        const pluginId = `acme.plugin${i}`;
        const version = pluginId === mutatedPluginId ? mutatedVersion : "1.0.0";
        actionsById[`${pluginId}/run`] = Object.freeze({
            id: "run",
            pluginId,
            pluginVersion: version,
            occurrenceId: `occ:${pluginId}:${version}`,
            title: `Run ${pluginId}`,
            scopes: Object.freeze(["global"]),
            surfaces: Object.freeze(["ui"]),
            execution: Object.freeze({ target: "daemon" }),
            placementBindings: Object.freeze([]),
            dangerLevel: "safe",
            available: true,
        });
        installedPackagesById[pluginId] = Object.freeze({
            id: pluginId,
            displayName: pluginId,
            version,
            enabled: true,
            source: Object.freeze({ kind: "bundled", locator: `@happier-dev/${pluginId}` }),
        });
    }
    return Object.freeze({
        ...uiProjection.EMPTY_PLUGIN_UI_PROJECTION,
        actionsById: Object.freeze(actionsById),
        installedPackagesById: Object.freeze(installedPackagesById),
    }) as uiProjection.PluginUiProjectionModel;
}

function makeBundledDeclaration(pluginId: string, options?: {
    withContributionPoint?: boolean;
    withDeferredActionSchema?: { onRead: () => void };
    lazyLoad?: boolean;
    collectionsCount?: number;
}): PluginHostBundledUiDeclaration {
    const accountCollections = Array.from({ length: options?.collectionsCount ?? 0 }, (_, idx) => ({
        id: `col-${idx}`,
        schemaVersion: 1,
        schema: {
            type: "object" as const,
            properties: { id: { type: "string" as const, maxLength: 128 } },
            required: ["id"],
            additionalProperties: false,
        },
        rowIdField: "id",
        indexes: [],
        uiQueries: [],
        relations: [],
        serverReadable: ["id"],
        readableSchemaVersions: [1],
    }));

    const manifestInput: any = {
        schemaVersion: 2,
        id: pluginId,
        version: "1.0.0",
        displayName: pluginId,
        runtime: { apiVersion: 1 },
        contributes: {
            accountCollections,
            actions: [{
                id: "ping",
                title: `Ping ${pluginId}`,
                scopes: ["global"],
                surfaces: ["ui"],
                dangerLevel: "safe",
                placementBindings: [],
                execution: { target: "account", account: { artifactId: "main", exportName: "ping" } },
                inputSchema: { type: "object" },
                resultSchema: { type: "object" },
            }],
            ...(options?.withContributionPoint ? {
                pluginContributionPoints: [{
                    id: "point-a",
                    protocols: [{
                        id: `${pluginId}/point-a`,
                        version: 1,
                        descriptor: defineProtocolObject({ label: defineProtocolString({ minLength: 1 }) }, { policy: "closed" }).jsonSchema,
                        operations: {
                            run: {
                                required: true,
                                input: { kind: "contributorDefined" },
                                resultSchema: defineProtocolObject({ ok: defineProtocolLiteral(true) }, { policy: "closed" }).jsonSchema,
                                action: { surfaces: ["plugin", "ui"], dangerLevel: "safe" },
                            },
                        },
                    }],
                }],
            } : {}),
        },
    };
    const manifest = PluginPortableReleaseManifestV1Schema.parse(manifestInput);
    if (options?.withDeferredActionSchema) {
        const action = manifest.contributes.actions[0]!;
        defineDeferredDeclarationField(action, "inputSchema", () => {
            options.withDeferredActionSchema!.onRead();
            return { type: "object" };
        }, { jsonObject: true });
    }
    const base: PluginHostBundledUiDeclaration = {
        pluginId,
        pluginVersion: "1.0.0",
        packageName: `@happier-dev/${pluginId}`,
        displayName: pluginId,
        entriesById: {
            [`${pluginId}:view`]: {
                contributionKind: "surfacePlacement",
                id: `${pluginId}:view`,
                pluginId,
                contributionId: "view",
                surface: "session.header",
                renderer: { kind: "declarative", document: { kind: "text", text: pluginId } },
            } as any,
        },
        artifactGraphs: [],
        normalizedManifest: manifest,
    };
    if (!options?.lazyLoad) return base;
    return {
        pluginId,
        pluginVersion: "1.0.0",
        packageName: `@happier-dev/${pluginId}`,
        displayName: pluginId,
        entriesById: base.entriesById,
        artifactGraphs: [],
        presentationManifest: manifest,
        loadDeclaration: async () => base,
    };
}

describe("W61-WEB-FLAMES P0-W60-1 availability, projection union, and collection contract cost contracts", () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it("T1: caches prepareProjectionPluginIndex by frozen model identity and reuses frozen per-family plugin maps across session switches", () => {
        const modelA = makeFrozenProjectionModel(40);
        const first = prepareProjectionPluginIndex(modelA);
        for (let i = 0; i < 5; i += 1) {
            expect(prepareProjectionPluginIndex(modelA)).toBe(first);
        }

        // Fresh wrapper reusing the exact same frozen actionsById map while changing installedPackagesById for 1 plugin:
        const nextInstalled = Object.freeze({
            ...modelA.installedPackagesById,
            "acme.plugin0": Object.freeze({ ...modelA.installedPackagesById["acme.plugin0"]!, version: "2.0.0" }),
        });
        const modelB = Object.freeze({
            ...modelA,
            installedPackagesById: nextInstalled,
        }) as uiProjection.PluginUiProjectionModel;

        const coldIndexB = prepareProjectionPluginIndex(modelB);
        expect(coldIndexB.slices["acme.plugin0"]!.model.installedPackagesById["acme.plugin0"]!.version).toBe("2.0.0");
        // Untouched plugins must share the exact same frozen actionsById sub-map object from the per-family WeakMap cache!
        expect(coldIndexB.slices["acme.plugin1"]!.model.actionsById).toBe(first.slices["acme.plugin1"]!.model.actionsById);
        expect(coldIndexB.slices["acme.plugin39"]!.model.actionsById).toBe(first.slices["acme.plugin39"]!.model.actionsById);
    });

    it("T2: avoids full 40-plugin Account UI projection rebuild on single-plugin replace after publishDeclarations", async () => {
        const scope = { serverId: "srv-w61", accountId: "acct-w61" };
        const bundles: PluginHostBundledUiDeclaration[] = [];
        for (let i = 0; i < 40; i += 1) {
            const id = `acme.p${String(i).padStart(2, "0")}`;
            bundles.push(makeBundledDeclaration(id, { lazyLoad: i === 10 }));
        }
        const store = createPluginAccountAvailabilityReaderStore({ hostBundledUi: bundles });
        const makeIntent = (pluginId: string, cursor: number, enabled = true) => ({
            pluginId,
            response: {
                availabilityCursor: cursor,
                hostingCapability: { enabled: false as const },
                intent: {
                    pluginId,
                    desiredVersion: null,
                    enabled,
                    offlineUiHosting: "disabled" as const,
                    writableCollections: [],
                    revision: String(cursor),
                },
                release: null,
                uiArtifacts: [],
                packageAssets: [],
            },
        });
        store.replace({
            scope,
            snapshot: {
                availabilityCursor: 1,
                inventoryComplete: true,
                snapshots: [],
                materializations: [],
                releases: [],
                intentReads: bundles.map(b => makeIntent(b.pluginId, 1)),
            },
        });

        // Trigger publishDeclarations for a middle plugin (p10), which previously appended out of order!
        await store.bind(scope).ensureCurrentAccountExecution("acme.p10");
        const modelAfterDecl = store.bind(scope).readUiProjectionInputs()?.accountUiProjection;
        expect(modelAfterDecl).not.toBeNull();

        const normalizeSpy = vi.spyOn(uiProjection, "normalizePluginInstalledUiDeclarations");

        // Case A: Cursor-only / same-fact single-plugin replace (e.g. collection writer claim refresh) -> 0 full rebuilds!
        store.replace({
            scope,
            pluginIds: ["acme.p10"],
            snapshot: {
                availabilityCursor: 2,
                inventoryComplete: true,
                snapshots: [],
                materializations: [],
                releases: [],
                intentReads: [makeIntent("acme.p10", 2)],
            },
        });
        const entriesPassedOnNoop = normalizeSpy.mock.calls.reduce((sum, [entries]) => sum + Object.keys(entries ?? {}).length, 0);
        expect(entriesPassedOnNoop).toBe(0);
        expect(store.bind(scope).readUiProjectionInputs()?.accountUiProjection).toBe(modelAfterDecl);

        normalizeSpy.mockClear();

        // Case B: Genuine 1-plugin state flip (disable acme.p05) -> must only normalize <= 2 entries, never all 40 plugins!
        store.replace({
            scope,
            pluginIds: ["acme.p05"],
            snapshot: {
                availabilityCursor: 3,
                inventoryComplete: true,
                snapshots: [],
                materializations: [],
                releases: [],
                intentReads: [makeIntent("acme.p05", 3, false)],
            },
        });
        const entriesPassedOnSingleFlip = normalizeSpy.mock.calls.reduce((sum, [entries]) => sum + Object.keys(entries ?? {}).length, 0);
        expect(entriesPassedOnSingleFlip).toBeLessThanOrEqual(4);
        const modelAfterDisable = store.bind(scope).readUiProjectionInputs()?.accountUiProjection;
        expect(modelAfterDisable?.actionsById["acme.p05/ping"]).toBeUndefined();
        expect(modelAfterDisable?.actionsById["acme.p10/ping"]).toBe(modelAfterDecl?.actionsById["acme.p10/ping"]);
    });

    it("T3: preserves deferred declaration fields during freezeDeepDeclaration and preserves precomputed canonicalDeclarationDigest across contribution point prep", async () => {
        let deferredReads = 0;
        const bundle = makeBundledDeclaration("acme.with-points", {
            withContributionPoint: true,
            withDeferredActionSchema: { onRead: () => { deferredReads += 1; } },
            collectionsCount: 1,
        });
        const expectedDigest = computePluginManifestDigestV2(bundle.normalizedManifest!);
        attachPrecomputedDeclarationFields(bundle.normalizedManifest!, { canonicalDeclarationDigest: expectedDigest });
        deferredReads = 0;

        const scope = { serverId: "srv-t3", accountId: "acct-t3" };
        const accountLifetime = { scope, isCurrent: () => true, onRetire: () => ({ dispose: () => {} }) };
        const contracts = collectionsV1.normalizePluginAccountCollectionContractsV1({
            pluginId: bundle.pluginId,
            contributions: bundle.normalizedManifest!.contributes.accountCollections,
        });
        const ref = {
            pluginId: contracts[0]!.pluginId,
            collectionId: contracts[0]!.collectionId,
            schemaVersion: contracts[0]!.schemaVersion,
            contractDigest: contracts[0]!.contractDigest,
        };
        const store = createPluginAccountAvailabilityReaderStore({
            hostBundledUi: [{ ...bundle, collectionContracts: [ref] }],
        });
        // Cost contract: freezeDeepDeclaration must NOT invoke deferred schema getters!
        expect(deferredReads).toBe(0);

        store.replace({
            scope,
            snapshot: {
                availabilityCursor: 1,
                inventoryComplete: true,
                snapshots: [],
                materializations: [],
                releases: [],
                intentReads: [],
            },
        });

        const subtle = globalThis.crypto!.subtle;
        const digestSpy = vi.spyOn(subtle, "digest");
        const seenDigests: string[] = [];
        const request = async (path: string, init?: RequestInit) => {
            if (path === PluginAvailabilityActionHttpPathsV1["account.plugins.availability.collectionWriters.claim"]) {
                const parsed = JSON.parse(String(init?.body ?? "{}")) as { manifestDigestSha256: string };
                seenDigests.push(parsed.manifestDigestSha256);
                return new Response(JSON.stringify({
                    intent: {
                        pluginId: bundle.pluginId,
                        desiredVersion: null,
                        enabled: true,
                        offlineUiHosting: "disabled",
                        writableCollections: [ref],
                        revision: "2",
                    },
                }), { headers: { "Content-Type": "application/json" } });
            }
            return new Response(JSON.stringify({
                availabilityCursor: 2,
                snapshots: [],
                inventoryComplete: true,
                releases: [],
                pluginIds: [bundle.pluginId],
                failedPluginIds: [],
                intentReads: [{
                    pluginId: bundle.pluginId,
                    response: {
                        availabilityCursor: 2,
                        hostingCapability: { enabled: false as const },
                        intent: {
                            pluginId: bundle.pluginId,
                            desiredVersion: null,
                            enabled: true,
                            offlineUiHosting: "disabled",
                            writableCollections: [ref],
                            revision: "2",
                        },
                        release: null,
                        uiArtifacts: [],
                        packageAssets: [],
                    },
                }],
            }), { headers: { "Content-Type": "application/json" } });
        };
        const ensure = createPluginAccountCollectionContractBootstrap({
            captureRequestAuthority: async () => ({ request }),
            refreshAvailability: async () => {
                store.replace({
                    scope,
                    pluginIds: [bundle.pluginId],
                    snapshot: {
                        availabilityCursor: 2,
                        snapshots: [],
                        inventoryComplete: true,
                        materializations: [],
                        releases: [],
                        intentReads: [{
                            pluginId: bundle.pluginId,
                            response: {
                                availabilityCursor: 2,
                                hostingCapability: { enabled: false as const },
                                intent: {
                                    pluginId: bundle.pluginId,
                                    desiredVersion: null,
                                    enabled: true,
                                    offlineUiHosting: "disabled",
                                    writableCollections: [ref],
                                    revision: "2",
                                },
                                release: null,
                                uiArtifacts: [],
                                packageAssets: [],
                            },
                        }],
                    },
                });
            },
        });

        expect(await ensure({
            pluginId: bundle.pluginId,
            ref,
            accountLifetime,
            readAvailability: () => store.bind(scope),
        })).toBe(true);
        expect(seenDigests).toEqual([expectedDigest]);
        // Cost contract: precomputed canonicalDeclarationDigest must survive prepareBundledUiDeclarations -> 0 subtle.digest calls!
        expect(digestSpy).toHaveBeenCalledTimes(0);
    });

    it("T4: skips hashing unrelated collections when ensuring a single collectionId or ref", async () => {
        const bundle = makeBundledDeclaration("acme.multi-col", { collectionsCount: 8 });
        const expectedDigest = computePluginManifestDigestV2(bundle.normalizedManifest!);
        attachPrecomputedDeclarationFields(bundle.normalizedManifest!, { canonicalDeclarationDigest: expectedDigest });
        const allContracts = collectionsV1.normalizePluginAccountCollectionContractsV1({
            pluginId: bundle.pluginId,
            contributions: bundle.normalizedManifest!.contributes.accountCollections,
        });
        const targetRef = {
            pluginId: allContracts[0]!.pluginId,
            collectionId: allContracts[0]!.collectionId,
            schemaVersion: allContracts[0]!.schemaVersion,
            contractDigest: allContracts[0]!.contractDigest,
        };
        const scope = { serverId: "srv-t4", accountId: "acct-t4" };
        const accountLifetime = { scope, isCurrent: () => true, onRetire: () => ({ dispose: () => {} }) };
        const store = createPluginAccountAvailabilityReaderStore({
            hostBundledUi: [{ ...bundle, collectionContracts: [targetRef] }],
        });
        store.replace({
            scope,
            snapshot: { availabilityCursor: 1, inventoryComplete: true, snapshots: [], materializations: [], releases: [], intentReads: [] },
        });
        const allSpy = vi.spyOn(collectionsV1, "normalizePluginAccountCollectionContractsV1");
        const singleSpy = vi.spyOn(collectionsV1, "normalizePluginAccountCollectionContractV1");

        const ensure = createPluginAccountCollectionContractBootstrap({
            captureRequestAuthority: async () => ({
                request: async () => new Response(JSON.stringify({
                    intent: {
                        pluginId: bundle.pluginId, desiredVersion: null, enabled: true, offlineUiHosting: "disabled",
                        writableCollections: [targetRef], revision: "2",
                    },
                }), { headers: { "Content-Type": "application/json" } }),
            }),
            refreshAvailability: async () => {
                store.replace({
                    scope,
                    pluginIds: [bundle.pluginId],
                    snapshot: {
                        availabilityCursor: 2, inventoryComplete: true, snapshots: [], materializations: [], releases: [],
                        intentReads: [{
                            pluginId: bundle.pluginId,
                            response: {
                                availabilityCursor: 2, hostingCapability: { enabled: false },
                                intent: {
                                    pluginId: bundle.pluginId, desiredVersion: null, enabled: true, offlineUiHosting: "disabled",
                                    writableCollections: [targetRef], revision: "2",
                                },
                                release: null, uiArtifacts: [], packageAssets: [],
                            },
                        }],
                    },
                });
            },
        });

        // CollectionId-only check must NOT normalize all 8 collections!
        expect(await ensure({
            pluginId: bundle.pluginId,
            collectionId: "col-0",
            accountLifetime,
            readAvailability: () => store.bind(scope),
        })).toBe(true);
        expect(allSpy).toHaveBeenCalledTimes(0);
        expect(singleSpy).toHaveBeenCalledTimes(0);

        // Reset unclaimed and test ref-based check: must normalize ONLY the 1 matching collection, never all 8!
        store.clear();
        store.replace({
            scope,
            snapshot: { availabilityCursor: 3, inventoryComplete: true, snapshots: [], materializations: [], releases: [], intentReads: [] },
        });
        expect(await ensure({
            pluginId: bundle.pluginId,
            ref: targetRef,
            accountLifetime,
            readAvailability: () => store.bind(scope),
        })).toBe(true);
        expect(allSpy).toHaveBeenCalledTimes(0);
        expect(singleSpy).toHaveBeenCalledTimes(1);
    });
});
