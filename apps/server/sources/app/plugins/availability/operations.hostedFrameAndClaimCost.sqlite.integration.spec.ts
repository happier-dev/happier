import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
    ARTIFACT_PLAIN_DATA_KEY_MARKER,
    encodePlainArtifactStoredContent,
    PluginManifestV2Schema,
} from "@happier-dev/protocol";
import {
    computePluginUiArtifactFileSetSha256DigestV1,
    computePluginUiArtifactSha256DigestV1,
    createPluginUiArtifactArchiveV1,
    encodePluginUiArtifactArchiveBodyV1,
} from "@happier-dev/protocol/plugins/ui";
import { eventRouter } from "@/app/events/connectionEventRouter";
import { createLightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { db } from "@/storage/db";
import * as prismaStorage from "@/storage/prisma";
import * as inTxModule from "@/storage/inTx";
import { captureSqlTelemetry } from "@/utils/sqlTelemetry";
import { createPluginAvailabilityOperations } from "./operations";

const PLUGIN_ID = "com.acme.hosted-perf";
const RELEASE = { pluginId: PLUGIN_ID, version: "1.0.0" } as const;

function createMultiAssetBrowserArchive(assetCount: number) {
    const entryBytes = new TextEncoder().encode('<script type="module" src="./assets/chunk-01.js"></script>');
    const files: Array<{ relativePath: string; bytes: Uint8Array }> = [
        { relativePath: "hosted-web/hosted/index.html", bytes: entryBytes },
    ];
    for (let i = 1; i < assetCount; i += 1) {
        const name = `chunk-${String(i).padStart(2, "0")}.js`;
        files.push({
            relativePath: `hosted-web/hosted/assets/${name}`,
            bytes: new TextEncoder().encode(`export const chunk = ${i};`),
        });
    }
    const graph = {
        artifactId: "hosted",
        tier: "hostedWeb" as const,
        entry: "hosted-web/hosted/index.html",
        files: files.map((file) => ({
            relativePath: file.relativePath,
            digest: computePluginUiArtifactSha256DigestV1(file.bytes),
            byteSize: file.bytes.byteLength,
        })),
        digest: computePluginUiArtifactFileSetSha256DigestV1(files),
        builtWith: { staging: "staticDirectory" as const },
        hostUiApiRange: "^1.0.0",
    };
    const archive = createPluginUiArtifactArchiveV1({
        pluginId: PLUGIN_ID,
        artifactGraph: graph,
        files,
    });
    if (!archive) throw new Error("Expected fixture browser Artifact archive");
    return { graph, archive, files };
}

function makeCollection(id: string, schemaVersion: number, extraOptionalField?: string) {
    const properties: Record<string, unknown> = {
        id: { type: "string", maxLength: 256 },
        status: { type: "string", enum: ["open", "closed"] },
    };
    if (extraOptionalField) {
        properties[extraOptionalField] = { type: "string", maxLength: 128 };
    }
    return {
        id,
        schemaVersion,
        rowIdField: "id",
        schema: {
            type: "object",
            properties,
            required: ["id", "status"],
            additionalProperties: false,
        },
        serverReadable: ["status"],
        indexes: [],
        relations: [],
    };
}

describe("W8-LOCAL-3 & W8-LOCAL-7: hosted frame serving and collection writer claim cost contracts", () => {
    let harness: Awaited<ReturnType<typeof createLightSqliteHarness>>;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-w8-hosted-claim-cost-",
            initAuth: false,
            initEncrypt: true,
            initFiles: false,
            env: { HAPPIER_SQL_TELEMETRY: "1" },
        });
    }, 180_000);

    beforeEach(() => {
        harness.resetEnv({
            HAPPIER_PLUGIN_UI_ARTIFACT_BROWSER_ORIGIN: "https://artifacts.happier.test",
            HAPPIER_WEBAPP_URL: "https://app.happier.test/base",
        });
    });

    afterAll(async () => {
        await harness?.close();
    });

    it("W8-LOCAL-3: serves F=15 static assets with 1 metadata-only snapshot per request, 1 BLOB fetch + unpack total, and instant revocation", async () => {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const ASSET_COUNT = 15;
        const { graph, archive, files } = createMultiAssetBrowserArchive(ASSET_COUNT);
        const manifest = PluginManifestV2Schema.parse({
            schemaVersion: 2,
            id: PLUGIN_ID,
            version: RELEASE.version,
            displayName: "Hosted Perf Plugin",
            engines: { happier: "^1.0.0" },
            runtime: { apiVersion: 1 },
            contributes: {},
        });
        const slot = {
            contributionId: "hosted",
            artifactId: "hosted",
            tier: "hostedWeb" as const,
            platform: "web" as const,
            artifactDigest: graph.digest,
            hostUiApiRange: "^1.0.0",
        };
        const releaseFacts = {
            ref: RELEASE,
            archiveDigestSha256: `sha256:${"a".repeat(64)}`,
            normalizedManifest: manifest,
            collectionContracts: [],
            uiSlots: [slot],
            packageAssetArchive: {
                archiveDigestSha256: `sha256:${"c".repeat(64)}`,
                resources: [],
            },
        };

        const setupOps = createPluginAvailabilityOperations({
            resolveHostingCapability: () => ({
                enabled: true,
                maxArtifactBytes: 10 * 1024 * 1024,
                maxAccountBytes: 50 * 1024 * 1024,
            }),
        });
        await setupOps.publishRelease({
            accountId: account.id,
            input: { facts: releaseFacts, sourceClass: "registryPackage" },
        });
        await db.accountPluginIntent.create({
            data: {
                accountId: account.id,
                pluginId: PLUGIN_ID,
                desiredVersion: RELEASE.version,
                enabled: true,
                offlineUiHosting: "enabled",
                writableCollections: [],
                revision: BigInt(1),
            },
        });
        await setupOps.publishUiArtifact({
            accountId: account.id,
            input: {
                release: RELEASE,
                slot,
                accountArtifactId: "00000000-0000-4000-8000-000000000015",
                artifact: {
                    header: encodePlainArtifactStoredContent(archive.header),
                    body: encodePlainArtifactStoredContent({
                        body: encodePluginUiArtifactArchiveBodyV1(archive.body),
                    }),
                    dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
                },
            },
        });
        const issued = await setupOps.issueBrowserArtifactFrame({
            accountId: account.id,
            input: {
                release: RELEASE,
                contributionId: slot.contributionId,
                artifactId: slot.artifactId,
                tier: slot.tier,
                platform: slot.platform,
                expectedArtifactDigest: graph.digest,
            },
        });
        const capability = new URL(issued.url).pathname.split("/").filter(Boolean).pop()!;

        // Use a fresh operations instance so the LRU starts cold for the F=15 burst.
        const readerOps = createPluginAvailabilityOperations({
            resolveHostingCapability: () => ({
                enabled: true,
                maxArtifactBytes: 10 * 1024 * 1024,
                maxAccountBytes: 50 * 1024 * 1024,
            }),
        });

        let totalDbQueries = 0;
        let blobFetches = 0;
        const originalSnapshot = prismaStorage.withSqliteReadSnapshot;
        const snapshotSpy = vi.spyOn(prismaStorage, "withSqliteReadSnapshot").mockImplementation((read, options) => (
            originalSnapshot(async (tx) => {
                const counted = new Proxy(tx, {
                    get(target, key) {
                        const value = Reflect.get(target, key, target);
                        if (key === "$queryRaw") {
                            return (...args: unknown[]) => {
                                totalDbQueries += 1;
                                return Reflect.apply(value, target, args);
                            };
                        }
                        if (
                            key === "account"
                            || key === "accountPluginRelease"
                            || key === "accountPluginIntent"
                            || key === "accountPluginUiArtifact"
                            || key === "artifact"
                        ) {
                            return new Proxy(value, {
                                get(model, method) {
                                    const query = Reflect.get(model, method, model);
                                    return typeof query === "function"
                                        ? (...args: unknown[]) => {
                                            totalDbQueries += 1;
                                            if (key === "artifact") blobFetches += 1;
                                            return Reflect.apply(query, model, args);
                                        }
                                        : query;
                                },
                            });
                        }
                        return value;
                    },
                });
                return await read(counted);
            }, options)
        ));
        // Count direct db.* queries outside inReadSnapshot (old path ran these on db directly).
        const rawAccountFind = db.account.findUnique.bind(db.account);
        const rawReleaseFind = db.accountPluginRelease.findUnique.bind(db.accountPluginRelease);
        const rawUiLinkFind = db.accountPluginUiArtifact.findUnique.bind(db.accountPluginUiArtifact);
        const rawArtifactFind = db.artifact.findUnique.bind(db.artifact);
        const directAccountSpy = vi.spyOn(db.account, "findUnique").mockImplementation(((...args: Parameters<typeof rawAccountFind>) => {
            totalDbQueries += 1;
            return rawAccountFind(...args);
        }) as typeof db.account.findUnique);
        const directReleaseSpy = vi.spyOn(db.accountPluginRelease, "findUnique").mockImplementation(((...args: Parameters<typeof rawReleaseFind>) => {
            totalDbQueries += 1;
            return rawReleaseFind(...args);
        }) as typeof db.accountPluginRelease.findUnique);
        const directUiLinkSpy = vi.spyOn(db.accountPluginUiArtifact, "findUnique").mockImplementation(((...args: Parameters<typeof rawUiLinkFind>) => {
            totalDbQueries += 1;
            blobFetches += 1;
            return rawUiLinkFind(...args);
        }) as typeof db.accountPluginUiArtifact.findUnique);
        const directArtifactSpy = vi.spyOn(db.artifact, "findUnique").mockImplementation(((...args: Parameters<typeof rawArtifactFind>) => {
            totalDbQueries += 1;
            blobFetches += 1;
            return rawArtifactFind(...args);
        }) as typeof db.artifact.findUnique);

        // Count archive header plain-envelope parses (2 per unpack: openArtifactStoredContentPair + decodePlainArtifactStoredContent).
        const rawJsonParse = JSON.parse;
        let archiveHeaderParses = 0;
        const jsonParseSpy = vi.spyOn(JSON, "parse").mockImplementation((text, reviver) => {
            if (typeof text === "string" && text.startsWith('{"t":"plain"') && text.includes('"artifactGraph"')) {
                archiveHeaderParses += 1;
            }
            return rawJsonParse(text, reviver);
        });

        try {
            const requestPaths = files.map((file) => file.relativePath.replace(/^hosted-web\/hosted\//u, ""));
            for (let i = 0; i < requestPaths.length; i += 1) {
                const served = await readerOps.readBrowserArtifactFrame({
                    capability,
                    requestPath: requestPaths[i]!,
                    request: { protocol: "https", host: "artifacts.happier.test" },
                });
                expect(new TextDecoder().decode(served.bytes)).toBe(new TextDecoder().decode(files[i]!.bytes));
            }

            // Before W8-LOCAL-3: 60 DB queries, 15 BLOB fetches, 15 full archive unpacks (30 header parses).
            // After W8-LOCAL-3: 15 metadata-only inReadSnapshot checks + 1 BLOB fetch & unpack (2 header parses).
            expect(blobFetches).toBe(1);
            expect(archiveHeaderParses).toBe(2);
            expect(totalDbQueries).toBe(ASSET_COUNT + 1);

            // Instant revocation check 1: disabling offlineUiHosting while LRU is warm must refuse immediately.
            await db.accountPluginIntent.update({
                where: { accountId_pluginId: { accountId: account.id, pluginId: PLUGIN_ID } },
                data: { offlineUiHosting: "disabled" },
            });
            await expect(readerOps.readBrowserArtifactFrame({
                capability,
                requestPath: "index.html",
                request: { protocol: "https", host: "artifacts.happier.test" },
            })).rejects.toMatchObject({ code: "plugin_ui_artifact_hosting_not_opted_in" });

            // Re-enable hosting: warm LRU still serves without another BLOB fetch.
            await db.accountPluginIntent.update({
                where: { accountId_pluginId: { accountId: account.id, pluginId: PLUGIN_ID } },
                data: { offlineUiHosting: "enabled" },
            });
            const reEnabled = await readerOps.readBrowserArtifactFrame({
                capability,
                requestPath: "index.html",
                request: { protocol: "https", host: "artifacts.happier.test" },
            });
            expect(new TextDecoder().decode(reEnabled.bytes)).toBe(new TextDecoder().decode(files[0]!.bytes));
            expect(blobFetches).toBe(1);
            expect(archiveHeaderParses).toBe(2);

            // Instant revocation check 2: removing UI artifact while LRU is warm must refuse immediately.
            await setupOps.removeUiArtifact({
                accountId: account.id,
                input: {
                    release: RELEASE,
                    contributionId: slot.contributionId,
                    artifactId: slot.artifactId,
                    tier: slot.tier,
                    platform: slot.platform,
                },
            });
            await expect(readerOps.readBrowserArtifactFrame({
                capability,
                requestPath: "assets/chunk-01.js",
                request: { protocol: "https", host: "artifacts.happier.test" },
            })).rejects.toMatchObject({ code: "plugin_ui_artifact_not_found" });
        } finally {
            snapshotSpy.mockRestore();
            directAccountSpy.mockRestore();
            directReleaseSpy.mockRestore();
            directUiLinkSpy.mockRestore();
            directArtifactSpy.mockRestore();
            jsonParseSpy.mockRestore();
        }
    });

    it("commits independent startup publications in one SQLite write transaction", async () => {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const ops = createPluginAvailabilityOperations({ resolveHostingCapability: () => ({ enabled: false }) });
        const claims = Array.from({ length: 8 }, (_, index) => ({
            manifest: PluginManifestV2Schema.parse({
                schemaVersion: 2,
                id: `com.acme.startup-${index}`,
                version: "1.0.0",
                displayName: "Startup",
                engines: { happier: "^1.0.0" },
                runtime: { apiVersion: 1 },
                contributes: { accountCollections: [makeCollection("items", 1)] },
            }),
        }));
        const pluginIds = claims.map(({ manifest }) => manifest.id);
        const calls = {
            declarationInserts: 0, accountReads: 0, accountFences: 0,
            archiveReads: 0, candidateDeletes: 0,
        };
        const inTx = inTxModule.inTx;
        const transactions = vi.spyOn(inTxModule, "inTx").mockImplementation((run, options) => inTx(tx => run(new Proxy(tx, {
            get(target, key) {
                if (key === "$executeRaw") {
                    return (query: { sql: string }) => {
                        if (query.sql.includes('INSERT INTO "AccountPluginDeclarationBody"')) calls.declarationInserts += 1;
                        return Reflect.apply(target.$executeRaw, target, [query]);
                    };
                }
                if (key === "$executeRawUnsafe") {
                    return (query: string, ...args: unknown[]) => {
                        if (query.includes('SET "settingsVersion" = "settingsVersion"')) calls.accountFences += 1;
                        return Reflect.apply(target.$executeRawUnsafe, target, [query, ...args]);
                    };
                }
                const delegate = Reflect.get(target, key, target);
                if (key !== "account" && key !== "accountPluginRelease" && key !== "pluginCollectionCandidatePreparationStage") {
                    return delegate;
                }
                return new Proxy(delegate, {
                    get(model, method) {
                        const fn = Reflect.get(model, method, model);
                        if (typeof fn !== "function") return fn;
                        return (...args: unknown[]) => {
                            if (key === "account" && method === "findUnique") calls.accountReads += 1;
                            if (key === "accountPluginRelease" && method === "findMany") calls.archiveReads += 1;
                            if (key === "pluginCollectionCandidatePreparationStage" && method === "deleteMany") calls.candidateDeletes += 1;
                            return Reflect.apply(fn, model, args);
                        };
                    },
                });
            },
        })), options));
        const wakes = vi.spyOn(eventRouter, "emitUpdate");
        const accountWakes = () => wakes.mock.calls.filter(([update]) => update.userId === account.id);
        try {
            const captured = await captureSqlTelemetry(() => ops.claimCollectionWritersBatch({
                accountId: account.id,
                input: { claims },
            }));
            expect(captured.result).toEqual({ results: pluginIds.map((pluginId) => ({ pluginId })) });
            expect(captured.summary?.sqlCount).toBe(59);
            expect(transactions).toHaveBeenCalledTimes(1);

            const readPublished = () => db.accountPluginIntent.findMany({
                where: { accountId: account.id },
                orderBy: { pluginId: "asc" },
                select: { pluginId: true, revision: true, writableCollections: true },
            });
            const published = await readPublished();
            expect(published.map((row) => row.pluginId)).toEqual(pluginIds);
            expect(published.every((row) => Array.isArray(row.writableCollections) && row.writableCollections.length === 1)).toBe(true);
            const declarationBodies = await db.accountPluginDeclarationBody.findMany({
                where: { accountId: account.id }, orderBy: { pluginId: "asc" }, select: { pluginId: true },
            });
            expect(declarationBodies.map(row => row.pluginId)).toEqual(pluginIds);
            const feed = await db.accountChange.findMany({
                where: { accountId: account.id, kind: "pluginDomain" },
                orderBy: { cursor: "asc" },
                select: { hint: true, cursor: true },
            });
            expect(feed).toEqual(pluginIds.map((pluginId, index) => ({
                cursor: account.seq + index + 1,
                hint: { pluginDomain: "availability", pluginId },
            })));
            const expectedCalls = {
                declarationInserts: 1, accountReads: 1, accountFences: 1,
                archiveReads: 1, candidateDeletes: 0,
            };
            expect(calls).toEqual(expectedCalls);
            expect(accountWakes()).toHaveLength(1);
            expect(accountWakes()[0]?.[0]).toMatchObject({
                accountChangeFromCursor: account.seq + 1,
                accountChangeRows: feed.map(row => ({ kind: "pluginDomain", ...row })),
            });
            expect(await ops.claimCollectionWritersBatch({ accountId: account.id, input: { claims } }))
                .toEqual({ results: pluginIds.map((pluginId) => ({ pluginId })) });
            expect(await readPublished()).toEqual(published);
            expect(calls).toEqual(expectedCalls);
            expect(accountWakes()).toHaveLength(1);
        } finally {
            wakes.mockRestore();
            transactions.mockRestore();
        }
    });

    it("keeps successful publications when another plugin has no admitted declaration", async () => {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const ops = createPluginAvailabilityOperations({ resolveHostingCapability: () => ({ enabled: false }) });
        const claims = ["com.acme.first", "com.acme.last"].map((id) => ({
            manifest: PluginManifestV2Schema.parse({
                schemaVersion: 2,
                id,
                version: "1.0.0",
                displayName: id,
                engines: { happier: "^1.0.0" },
                runtime: { apiVersion: 1 },
                contributes: { accountCollections: [makeCollection("items", 1)] },
            }),
        }));
        const missing = { pluginId: "com.acme.missing", manifestDigestSha256: `sha256:${"1".repeat(64)}` };

        expect(await ops.claimCollectionWritersBatch({
            accountId: account.id,
            input: { claims: [claims[0], missing, claims[1]] },
        })).toEqual({ results: [
            { pluginId: claims[0].manifest.id },
            { pluginId: missing.pluginId, error: "plugin_declaration_not_found" },
            { pluginId: claims[1].manifest.id },
        ] });
        expect(await db.accountPluginIntent.count({ where: { accountId: account.id } })).toBe(2);
    });

    it("W8-LOCAL-7: batches pluginCollectionContract reads across K=5 collections during widening and preparation", async () => {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const ops = createPluginAvailabilityOperations({ resolveHostingCapability: () => ({ enabled: false }) });
        const claimPluginId = "com.acme.claim-batch";
        const collectionIds = ["col-1", "col-2", "col-3", "col-4", "col-5"];

        const makeManifest = (version: string, schemaVersion: number, extraField?: string) => PluginManifestV2Schema.parse({
            schemaVersion: 2,
            id: claimPluginId,
            version,
            displayName: "Claim Batch",
            engines: { happier: "^1.0.0" },
            runtime: { apiVersion: 1 },
            contributes: {
                accountCollections: collectionIds.map((id) => makeCollection(id, schemaVersion, extraField)),
            },
        });

        // Initial claim at v1.
        await ops.claimCollectionWriters({
            accountId: account.id,
            input: { manifest: makeManifest("1.0.0", 1) },
        });

        // Wrap inTx to count tx.pluginCollectionContract.findMany and findFirst queries.
        let wideningFindManyQueries = 0;
        let prepareSourceQueries = 0;
        const originalInTx = inTxModule.inTx;
        const inTxSpy = vi.spyOn(inTxModule, "inTx").mockImplementation((fn, options) => (
            originalInTx(async (tx) => {
                const counted = new Proxy(tx, {
                    get(target, key) {
                        const value = Reflect.get(target, key, target);
                        if (key === "pluginCollectionContract") {
                            return new Proxy(value, {
                                get(model, method) {
                                    const query = Reflect.get(model, method, model);
                                    if (typeof query === "function" && (method === "findMany" || method === "findFirst")) {
                                        return (...args: unknown[]) => {
                                            const where = (args[0] as { where?: Record<string, unknown> } | undefined)?.where;
                                            if (method === "findMany" && where && "contractDigest" in where) {
                                                wideningFindManyQueries += 1;
                                            }
                                            if (
                                                (method === "findFirst" && where && "schemaVersion" in where && where.schemaVersion === 1)
                                                || (method === "findMany" && where && "collectionId" in where)
                                            ) {
                                                prepareSourceQueries += 1;
                                            }
                                            return Reflect.apply(query, model, args);
                                        };
                                    }
                                    return query;
                                },
                            });
                        }
                        return value;
                    },
                });
                return await fn(counted);
            }, options)
        ));

        try {
            // 1. Same-version schema widening across K=5 collections.
            wideningFindManyQueries = 0;
            const widened = await ops.claimCollectionWriters({
                accountId: account.id,
                input: { manifest: makeManifest("1.0.1", 1, "note") },
            });
            expect(widened.intent.writableCollections).toHaveLength(5);
            // Before W8-LOCAL-7: 5 serial findMany calls per resolveClaim pass (= 10 total).
            // After W8-LOCAL-7: 1 batched findMany per resolveClaim pass (<= 2 total).
            expect(wideningFindManyQueries).toBeLessThanOrEqual(2);

            // 2. Candidate preparation (prepare: true) upgrading K=5 collections from v1 -> v2 under write lock.
            prepareSourceQueries = 0;
            const prepared = await ops.claimCollectionWriters({
                accountId: account.id,
                input: { manifest: makeManifest("2.0.0", 2), prepare: true },
            });
            expect(prepared.preparation).toHaveLength(5);
            expect(prepared.preparation!.map((item) => item.binding.target.collectionId)).toEqual(collectionIds);
            // Before W8-LOCAL-7: 5 serial findFirst queries under Account publication lock.
            // After W8-LOCAL-7: 1 batched findMany query under Account publication lock.
            expect(prepareSourceQueries).toBe(1);
        } finally {
            inTxSpy.mockRestore();
        }
    });
});
