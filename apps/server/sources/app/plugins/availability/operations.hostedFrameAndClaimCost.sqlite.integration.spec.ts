import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
    ARTIFACT_PLAIN_DATA_KEY_MARKER,
    AccountEncryptionCurrentnessResponseSchema,
    encodePlainArtifactStoredContent,
    normalizePluginAccountCollectionContractV1,
    PLUGIN_COLLECTION_MUTATION_HTTP_PATH_V1,
    PluginAvailabilityCollectionWritersClaimActionOutputV1Schema,
    PluginAvailabilityActionHttpPathsV1,
    PluginManifestV2Schema,
} from "@happier-dev/protocol";
import type { JsonValue } from "@happier-dev/plugin-sdk";
import {
    computePluginUiArtifactFileSetSha256DigestV1,
    computePluginUiArtifactSha256DigestV1,
    createPluginUiArtifactArchiveV1,
    encodePluginUiArtifactArchiveBodyV1,
} from "@happier-dev/protocol/plugins/ui";
import { eventRouter } from "@/app/events/connectionEventRouter";
import { registerAccountEncryptionRoutes } from "@/app/api/routes/account/registerAccountEncryptionRoutes";
import { pluginDataRoutes } from "@/app/api/routes/plugins/data/pluginDataRoutes";
import { withAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { retirePluginCollectionCandidatePreparation, stagePluginCollectionCandidatePreparation } from "@/app/plugins/data/collections/candidatePreparation";
import { measurePluginCollectionStoredRowEncodedBytes } from "@/app/plugins/data/collections/storedRowUsage";
import { backfillPluginCollectionUsageTotalsInTx } from "@/app/plugins/data/collections/usageTotals";
import { createLightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { observeSqliteRequests } from "@/testkit/observeSqliteRequests";
import { db } from "@/storage/db";
import * as prismaStorage from "@/storage/prisma";
import * as inTxModule from "@/storage/inTx";
import { captureSqlTelemetry } from "@/utils/sqlTelemetry";
import { createPluginAvailabilityOperations } from "./operations";
import { registerPluginAvailabilityRoutes } from "./routes";

// The CLI keeps its own compiler alias program; only this structural port crosses it.
const cliCollectionHostPath = "../../../../../cli/src/plugins/runtime/context/accountPluginDataStorage";
type CliCollectionHostModule = Readonly<{
    createAccountPluginDataStorageHost(params: Readonly<{
        contracts: readonly ReturnType<typeof normalizePluginAccountCollectionContractV1>[];
        readCredentials: () => Promise<Readonly<{ token: string; encryption: null }>>;
        isCurrentAccount: () => boolean;
        resolveAccountScopeKey: () => string;
        resolveBaseUrl: () => string;
        resolveReleaseLessDeclaration: () => ReturnType<typeof claimManifest>;
        resolveReleaseLessCollectionMigrations: () => Promise<Readonly<Record<string, readonly CliCollectionMigration[]>>>;
        resolveAccountEncryptionCurrentness: () => Promise<ReturnType<typeof AccountEncryptionCurrentnessResponseSchema.parse>>;
        http: Readonly<{
            get: () => Promise<never>;
            post: (url: string, body: Readonly<Record<string, unknown>>, config: Readonly<{ headers?: unknown }>) =>
                Promise<Readonly<{ status: number; data: unknown }>>;
        }>;
    }>): Readonly<{
        bind(input: Readonly<{
            pluginId: string; occurrenceId: string; signal: AbortSignal; isOccurrenceCurrent: () => boolean;
        }>): Readonly<{ collection(definition: Readonly<{ migrations: readonly CliCollectionMigration[] }>): Readonly<{
            get(rowId: string): Promise<unknown>;
            put(value: Readonly<Record<string, JsonValue>>, options: Readonly<{ expectedRevision: number }>): Promise<unknown>;
            delete(rowId: string, options: Readonly<{ expectedRevision: number }>): Promise<unknown>;
        }> }> | null;
    }>;
}>;
type CliCollectionMigration = Readonly<{ migrate: (value: Readonly<Record<string, JsonValue>>) => Readonly<Record<string, JsonValue>> }>;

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

function claimManifest(pluginId: string, collection = makeCollection("items", 1), version = "1.0.0") {
    return PluginManifestV2Schema.parse({
        schemaVersion: 2,
        id: pluginId,
        version,
        displayName: "Startup",
        engines: { happier: "^1.0.0" },
        runtime: { apiVersion: 1 },
        contributes: { accountCollections: [collection] },
    });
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
        }) as unknown as typeof db.account.findUnique);
        const directReleaseSpy = vi.spyOn(db.accountPluginRelease, "findUnique").mockImplementation(((...args: Parameters<typeof rawReleaseFind>) => {
            totalDbQueries += 1;
            return rawReleaseFind(...args);
        }) as unknown as typeof db.accountPluginRelease.findUnique);
        const directUiLinkSpy = vi.spyOn(db.accountPluginUiArtifact, "findUnique").mockImplementation(((...args: Parameters<typeof rawUiLinkFind>) => {
            totalDbQueries += 1;
            blobFetches += 1;
            return rawUiLinkFind(...args);
        }) as unknown as typeof db.accountPluginUiArtifact.findUnique);
        const directArtifactSpy = vi.spyOn(db.artifact, "findUnique").mockImplementation(((...args: Parameters<typeof rawArtifactFind>) => {
            totalDbQueries += 1;
            blobFetches += 1;
            return rawArtifactFind(...args);
        }) as unknown as typeof db.artifact.findUnique);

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
            expect(captured.summary?.sqlCount).toBe(38);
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

    it("keeps the cold SQLite statement slope at two per claim plus missing contract inserts", async () => {
        const ops = createPluginAvailabilityOperations({ resolveHostingCapability: () => ({ enabled: false }) });
        const captures = [];
        for (const size of [1, 8, 50]) {
            const account = await db.account.create({ data: { encryptionMode: "plain" } });
            const claims = Array.from({ length: size }, (_, index) => ({
                manifest: claimManifest(`com.acme.scale-${size}-${index}`),
            }));
            const run = async () => {
                const groups: Record<string, number> = {};
                const stop = observeSqliteRequests({ before: ({ model, action, args }) => {
                    const where = (args as { where?: Record<string, unknown> } | undefined)?.where;
                    const readinessRead = model === "PluginCollectionContract" && action === "findMany"
                        && where && !("pluginId" in where);
                    const quotaCensus = model === "PluginCollectionRow" && action === "findMany"
                        && where && "accountId" in where && where.deletedAt === null;
                    const group = readinessRead ? "readinessContractRead"
                        : quotaCensus ? "quotaCensus" : model ? `${model}.${action}` : action;
                    groups[group] = (groups[group] ?? 0) + 1;
                } });
                try {
                    const capture = await captureSqlTelemetry(() => ops.claimCollectionWritersBatch({
                        accountId: account.id, input: { claims },
                    }));
                    expect(capture.result).toEqual({ results: claims.map(({ manifest }) => ({ pluginId: manifest.id })) });
                    return { sql: capture.summary!.sqlCount, groups };
                } finally {
                    stop();
                }
            };
            const fresh = await run();
            const replay = await run();
            captures.push({ size, fresh, replay });
        }
        console.info("claim statement groups", JSON.stringify(captures));
        const [single, small, large] = captures;
        // A one-item request uses the scalar transaction. The 8 and 50
        // requests share the grouped path and each needs one insert per contract.
        expect([single, small, large].map(({ fresh }) => fresh.groups.quotaCensus)).toEqual([1, 1, 1]);
        expect([single, small, large].map(({ fresh }) => fresh.groups.readinessContractRead ?? 0)).toEqual([0, 0, 0]);
        expect(large.fresh.sql - small.fresh.sql).toBe((50 - 8) * (2 + 1));
        expect([single, small, large].map(({ replay }) => replay.sql)).toEqual([5, 12, 54]);
        expect([single, small, large].map(({ replay }) => replay.groups.quotaCensus ?? 0)).toEqual([0, 0, 0]);
    });

    it.each(["com.acme", "happier"])("batches retirement of replaced %s declarations", async namespace => {
        const ops = createPluginAvailabilityOperations({ resolveHostingCapability: () => ({ enabled: false }) });
        harness.resetEnv({ HAPPIER_SQL_TELEMETRY_FINGERPRINTS: "1" });
        const update = async (size: number) => {
            const { id: accountId } = await db.account.create({ data: { encryptionMode: "plain" } });
            const claims = (version: string) => Array.from({ length: size }, (_, index) => ({
                manifest: claimManifest(`${namespace}.update-${size}-${index}`, undefined, version),
            }));
            await ops.claimCollectionWritersBatch({ accountId, input: { claims: claims("1.0.0") } });
            const { result, summary } = await captureSqlTelemetry(() => ops.claimCollectionWritersBatch({
                accountId, input: { claims: claims("2.0.0") },
            }));
            expect(result.results.filter(entry => "error" in entry)).toEqual([]);
            const bodies = await db.accountPluginDeclarationBody.findMany({ where: { accountId }, select: { manifest: true } });
            const reserved = namespace === "happier";
            expect(bodies).toHaveLength(size);
            if (reserved) {
                expect(bodies.map(({ manifest }) => manifest)).toEqual(Array(size).fill({}));
                const ids = claims("2.0.0").map(({ manifest }) => manifest.id);
                const shared = await db.sharedPluginDeclarationBody.findMany({ where: { pluginId: { in: ids } } });
                expect(shared.map(({ manifest }) => (manifest as { version: string }).version)).toEqual(Array(size).fill("2.0.0"));
            } else {
                expect(bodies.map(({ manifest }) => (manifest as { version: string }).version)).toEqual(Array(size).fill("2.0.0"));
            }
            const statementCount = (verb: string, table: string) => (summary!.sqlFingerprints ?? [])
                .filter(entry => entry.verb === verb && entry.table === table)
                .reduce((total, { count }) => total + count, 0);
            return {
                usageRetirements: statementCount("DELETE", "AccountPluginDeclarationBody"),
                sharedInsertions: statementCount("INSERT", "SharedPluginDeclarationBody"),
                sharedRetirements: statementCount("DELETE", "SharedPluginDeclarationBody"),
            };
        };
        const expected = { usageRetirements: 1, sharedInsertions: namespace === "happier" ? 1 : 0,
            sharedRetirements: namespace === "happier" ? 1 : 0 };
        expect([await update(2), await update(20)]).toEqual([expected, expected]);
    });

    it.each(["within quota", "maxAccountRows", "maxAccountBytes"] as const)("preserves grouped promotion outcomes for %s", async quotaCase => {
        const { id: accountId } = await db.account.create({ data: { encryptionMode: "plain" } });
        const ops = createPluginAvailabilityOperations({ resolveHostingCapability: () => ({ enabled: false }) });
        const expansions = [];
        const rowId = "quota-row";
        const content = { t: "plain", v: {} } as const;
        const title = "x".repeat(90);
        const sourceProjections = [{ fieldId: "status", typedEncodedValue: JSON.stringify("open") }];
        const targetProjections = [...sourceProjections, { fieldId: "title", typedEncodedValue: JSON.stringify(title) }];
        for (const pluginId of ["com.acme.quota-first", "com.acme.quota-second"]) {
            const { intent } = await ops.claimCollectionWriters({ accountId, input: { manifest: claimManifest(pluginId) } });
            const [source] = intent.writableCollections;
            const { id: contractId } = await db.pluginCollectionContract.findFirstOrThrow({ where: source, select: { id: true } });
            const row = await db.pluginCollectionRow.create({
                data: { ...source, accountId, rowId, contractId, revision: 1, contentEnvelope: content },
            });
            await db.pluginCollectionProjection.createMany({
                data: sourceProjections.map(projection => ({
                    ...projection, rowDbId: row.id, accountId, pluginId, collectionId: source.collectionId, rowId, rowRevision: 1,
                })),
            });
            const target = {
                ...makeCollection("items", 2, "title"),
                readableSchemaVersions: [1, 2],
                migrations: [{ id: "items-v1-to-v2", fromSchemaVersion: 1, toSchemaVersion: 2 }],
                serverReadable: ["status", "title"],
            };
            expansions.push({ manifest: claimManifest(pluginId, target, "2.0.0"), row });
        }
        await inTxModule.inTx(tx => backfillPluginCollectionUsageTotalsInTx({ tx, accountId }));
        for (const { manifest } of expansions) {
            const prepared = await ops.claimCollectionWriters({ accountId, input: { manifest, prepare: true } });
            await expect(stagePluginCollectionCandidatePreparation({
                accountId,
                request: { binding: prepared.preparation![0].binding, items: [{
                    source: { rowId, revision: 1 },
                    target: { content, projection: { status: "open", title } },
                }] },
            })).resolves.toEqual({ results: [{ status: "staged" }] });
        }
        const sourceBytes = measurePluginCollectionStoredRowEncodedBytes({ rowId, contentEnvelope: content, projections: sourceProjections });
        const targetBytes = measurePluginCollectionStoredRowEncodedBytes({ rowId, contentEnvelope: content, projections: targetProjections });
        const quota = quotaCase === "maxAccountRows" ? 1 : sourceBytes + targetBytes;
        harness.resetEnv({
            HAPPIER_COLLECTION_MAX_ROW_ENCODED_BYTES: String(targetBytes),
            HAPPIER_COLLECTION_MAX_BATCH_BYTES: String(targetBytes),
            HAPPIER_COLLECTION_MAX_BATCH_ROWS: quotaCase === "maxAccountRows" ? "1" : undefined,
            HAPPIER_COLLECTION_MAX_ACCOUNT_ROWS: quotaCase === "maxAccountRows" ? String(quota) : undefined,
            HAPPIER_COLLECTION_MAX_ACCOUNT_BYTES: quotaCase === "maxAccountBytes" ? String(quota) : undefined,
        });
        const before = claimManifest("com.acme.quota-before");
        const after = claimManifest("com.acme.quota-after");
        const [first, second] = expansions;
        const allRefused = quotaCase === "maxAccountRows";
        const manifests = allRefused ? [first.manifest, before, second.manifest, after]
            : [before, first.manifest, second.manifest, after];
        const claims = manifests.map(manifest => ({ manifest }));
        let censusReads = 0;
        const stop = observeSqliteRequests({ before: ({ model, action, args }) => {
            const query = args as { where?: Record<string, unknown>; orderBy?: Array<Record<string, string>> } | undefined;
            if (model === "PluginCollectionRow" && action === "findMany" && query?.where?.accountId === accountId
                && query.where.deletedAt === null && !("id" in query.where)
                && query.orderBy?.[0]?.accountId === "asc" && query.orderBy[1]?.deletedAt === "asc"
                && query.orderBy[2]?.id === "asc") censusReads += 1;
        } });
        const captured = await captureSqlTelemetry(() => ops.claimCollectionWritersBatch({ accountId, input: { claims } }))
            .finally(stop);
        const refused = allRefused ? manifests : quotaCase === "maxAccountBytes" ? [second.manifest] : [];
        expect(captured.result).toEqual({ results: manifests.map(manifest => ({
            pluginId: manifest.id,
            ...(refused.includes(manifest) ? { error: "collection_quota_incompatible" } : {}),
        })) });
        await expect(db.pluginCollectionRow.findUniqueOrThrow({ where: { id: first.row.id } }))
            .resolves.toMatchObject(allRefused ? { schemaVersion: 1, revision: 1 } : { schemaVersion: 2, revision: 2 });
        await expect(db.pluginCollectionRow.findUniqueOrThrow({ where: { id: second.row.id } }))
            .resolves.toMatchObject(quotaCase === "within quota" ? { schemaVersion: 2, revision: 2 } : second.row);
        if (quotaCase !== "within quota") {
            await expect(ops.claimCollectionWriters({ accountId, input: { manifest: second.manifest } })).rejects.toMatchObject({
                code: "collection_quota_incompatible", dimension: quotaCase, effectiveMaximum: quota,
            });
        }
        if (quotaCase === "maxAccountBytes") {
            const pluginId = second.manifest.id;
            const declaration = second.manifest.contributes.accountCollections[0]!;
            const contract = normalizePluginAccountCollectionContractV1({ pluginId, contribution: declaration });
            // Room for one small save, but not for the CLI's staging request.
            harness.resetEnv({
                HAPPIER_COLLECTION_MAX_ROW_ENCODED_BYTES: String(targetBytes),
                HAPPIER_COLLECTION_MAX_BATCH_BYTES: String(quota),
                HAPPIER_COLLECTION_MAX_ACCOUNT_BYTES: String(quota),
            });
            // Give the CLI the original retained row, so its real migration must stage it again.
            const prepared = await ops.claimCollectionWriters({ accountId, input: { manifest: second.manifest, prepare: true } });
            await retirePluginCollectionCandidatePreparation({ accountId, request: { binding: prepared.preparation![0]!.binding } });
            await withAuthenticatedTestApp(app => {
                registerPluginAvailabilityRoutes(app, { operations: ops });
                registerAccountEncryptionRoutes(app);
                pluginDataRoutes(app);
            }, async app => {
                const claimPath = PluginAvailabilityActionHttpPathsV1["account.plugins.availability.collectionWriters.claim"];
                let preparations = 0;
                let mutationReply: unknown;
                const migration = { ...declaration.migrations[0]!, migrate: (value: Readonly<Record<string, JsonValue>>) => ({ ...value, title }) };
                const { createAccountPluginDataStorageHost } = await import(cliCollectionHostPath) as CliCollectionHostModule;
                const host = createAccountPluginDataStorageHost({
                    contracts: [contract], readCredentials: async () => ({ token: "fixture-account-token", encryption: null }),
                    isCurrentAccount: () => true, resolveAccountScopeKey: () => accountId,
                    resolveBaseUrl: () => "http://collection.test",
                    resolveReleaseLessDeclaration: () => second.manifest,
                    resolveReleaseLessCollectionMigrations: async () => ({ [contract.collectionId]: [migration] }),
                    resolveAccountEncryptionCurrentness: async () => {
                        const response = await app.inject({ method: "GET", url: "/v1/account/encryption/currentness",
                            headers: { "x-test-user-id": accountId } });
                        expect(response.statusCode).toBe(200);
                        return AccountEncryptionCurrentnessResponseSchema.parse(response.json());
                    },
                    http: {
                        get: async () => { throw new Error("Unexpected Collection GET"); },
                        post: async (url, body, config) => {
                            const path = new URL(url).pathname;
                            const supplied = config.headers;
                            const headers = { "x-test-user-id": accountId,
                                ...(supplied !== null && typeof supplied === "object"
                                    ? Object.fromEntries(Object.entries(supplied).filter((entry): entry is [string, string] => typeof entry[1] === "string"))
                                    : {}) };
                            const response = await app.inject({ method: "POST", url: path, headers, payload: body });
                            const data: unknown = response.json();
                            if (path === claimPath && response.statusCode === 200
                                && PluginAvailabilityCollectionWritersClaimActionOutputV1Schema.parse(data).preparation) preparations += 1;
                            if (path === PLUGIN_COLLECTION_MUTATION_HTTP_PATH_V1) mutationReply = data;
                            return { status: response.statusCode, data };
                        },
                    },
                });
                const account = host.bind({ pluginId, occurrenceId: "refused-v2", signal: new AbortController().signal,
                    isOccurrenceCurrent: () => true });
                if (!account) throw new Error("Expected CLI Collection binding");
                const collection = account.collection({ ...declaration, migrations: [migration] });
                for (let read = 0; read < 10; read += 1) {
                    await expect(collection.get(rowId)).resolves.toMatchObject({ rowId, revision: 1, value: { id: rowId, status: "open" } });
                }
                expect.soft(preparations).toBe(1);
                // The CLI's fresh staging request exceeds the batch limit before it can promote.
                await expect(collection.put({ id: rowId, status: "open", title: "x" }, { expectedRevision: 1 })).rejects.toMatchObject({
                    code: "collection_quota_incompatible", details: { dimension: "maxBatchBytes", effectiveMaximum: quota },
                });
                expect(mutationReply).toEqual({ error: "collection_writer_contract_unavailable" });
                await expect(collection.delete(rowId, { expectedRevision: 1 })).resolves.toEqual({ rowId, revision: 2, deleted: true });
                await expect(collection.get(rowId)).resolves.toBeNull();
            });
        }
        console.info("claim promotion statement groups", JSON.stringify({ quotaCase, sql: captured.summary?.sqlCount, censusReads }));
        if (quotaCase === "within quota") expect(censusReads).toBe(3);
    });

    it.each(["missing", "corrupt"] as const)("preserves the typed claim refusal for a %s carried contract", async state => {
        const { id: accountId } = await db.account.create({ data: { encryptionMode: "plain" } });
        const ops = createPluginAvailabilityOperations({ resolveHostingCapability: () => ({ enabled: false }) });
        const pluginId = `com.acme.carried-${state}`;
        const { intent } = await ops.claimCollectionWriters({
            accountId, input: { manifest: claimManifest(pluginId, makeCollection("retained", 1)) },
        });
        const { id } = await db.pluginCollectionContract.findFirstOrThrow({
            where: intent.writableCollections[0], select: { id: true },
        });
        if (state === "missing") await db.pluginCollectionContract.delete({ where: { id } });
        else await db.pluginCollectionContract.update({ where: { id }, data: { privacyProjection: {} } });

        const companion = claimManifest(`com.acme.companion-${state}`);
        const result = await ops.claimCollectionWritersBatch({
            accountId, input: { claims: [{ manifest: claimManifest(pluginId, makeCollection("items", 1), "2.0.0") },
                { manifest: companion }] },
        });
        expect(JSON.stringify(result)).toBe(JSON.stringify({ results: [
            { pluginId, error: "plugin_intent_writable_collections_not_ready" },
            { pluginId: companion.id },
        ] }));
        expect((await ops.readIntent({ accountId, input: { pluginId } })).intent).toEqual(intent);
    });

    it("answers cold declaration digest misses from one SQLite intent read without publishing", async () => {
        const { id: accountId } = await db.account.create({ data: { encryptionMode: "plain" } });
        const ops = createPluginAvailabilityOperations();
        const probe = async (size: number) => {
            const claims = Array.from({ length: size }, (_, index) => ({
                pluginId: `com.acme.cold-${index}`, manifestDigestSha256: `sha256:${"1".repeat(64)}`,
            }));
            const { result, summary } = await captureSqlTelemetry(() =>
                ops.claimCollectionWritersBatch({ accountId, input: { claims } }));
            expect(result.results).toEqual(claims.map(({ pluginId }) => ({ pluginId, error: "plugin_declaration_not_found" })));
            return { sql: summary?.sqlCount, orm: summary?.ormCount, tx: summary?.txCount };
        };
        const single = await probe(1);
        const batch = await probe(57);
        console.info("Cold declaration digest reads", JSON.stringify({ single, batch }));
        expect(await db.accountPluginIntent.count({ where: { accountId } })).toBe(0);
        expect(await db.accountChange.count({ where: { accountId } })).toBe(0);
        expect(batch.tx).toBe(1);
        expect(batch.sql).toBe(single.sql);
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

        const { result, summary } = await captureSqlTelemetry(() => ops.claimCollectionWritersBatch({
            accountId: account.id,
            input: { claims: [claims[0], missing, claims[1]] },
        }));
        expect(result).toEqual({ results: [
            { pluginId: claims[0].manifest.id },
            { pluginId: missing.pluginId, error: "plugin_declaration_not_found" },
            { pluginId: claims[1].manifest.id },
        ] });
        expect(await db.accountPluginIntent.count({ where: { accountId: account.id } })).toBe(2);
        console.info("Mixed declaration claims", JSON.stringify({ sql: summary?.sqlCount, orm: summary?.ormCount, tx: summary?.txCount }));
        expect(summary?.txCount).toBe(1);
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

            const carriedReadSizes: number[] = [];
            const stop = observeSqliteRequests({ before: ({ model, action, args }) => {
                if (model !== "PluginCollectionContract" || action !== "findMany") return;
                const where = (args as { where?: Record<string, unknown> } | undefined)?.where;
                if (where && !("pluginId" in where) && Array.isArray(where.OR)) carriedReadSizes.push(where.OR.length);
            } });
            try {
                const updated = await ops.claimCollectionWritersBatch({
                    accountId: account.id,
                    input: { claims: [{ manifest: claimManifest(claimPluginId, makeCollection(collectionIds[0], 2), "2.0.0") },
                        { manifest: claimManifest("com.acme.claim-batch-companion") }] },
                });
                expect(updated.results).toEqual([{ pluginId: claimPluginId }, { pluginId: "com.acme.claim-batch-companion" }]);
                expect(carriedReadSizes).toEqual([4]);
                await expect(ops.readIntent({ accountId: account.id, input: { pluginId: claimPluginId } })).resolves.toMatchObject({
                    intent: { writableCollections: collectionIds.map((collectionId, index) => ({
                        collectionId, schemaVersion: index === 0 ? 2 : 1,
                    })) },
                });
            } finally {
                stop();
            }
        } finally {
            inTxSpy.mockRestore();
        }
    });
});
