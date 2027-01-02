import { installationKeyPairFixture } from '../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import axios from "axios";
import tweetnacl from "tweetnacl";
import { PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1 } from '@happier-dev/protocol/plugins/installations/manifests';
import { PLUGIN_AVAILABILITY_COLLECTION_WRITERS_CLAIM_BATCH_HTTP_PATH_V1 } from '@happier-dev/protocol/plugins/availability/actions';
import { createSignedPluginInstallationPublisherHeader } from '@/testkit/pluginInstallationPublisherTestkit';
import { projectPluginAccountCollectionDeclaration } from "@happier-dev/plugin-sdk/collections";
import { CORPUS_ACCOUNT_COLLECTIONS } from "../../../../../../packages/plugins/triage/src/corpus/collections/definitions.js";
import historicalUiGraphPublication from "./historicalUiGraphPublication.fixture.json";
import historicalTriageCollections from "./historicalTriageCollections.fixture.json";
import { createReleaseLessDeclarationV1, readStoredPluginManifestV2 } from "./currentDeclaration";
import * as manifestDigest from "@happier-dev/protocol/plugins/manifest/digest";
import * as availabilityProtocol from "@happier-dev/protocol/plugins/availability/v1";
import { SERVER_HTTP_REQUEST_MAX_BODY_UTF8_BYTES_V1 } from "@happier-dev/protocol/server/http/requestBodyBoundsV1";
import { unpackCollectionWriterClaimBodyV1 } from "@happier-dev/protocol/plugins/availability/collectionWriterClaimWire";
import { sealOwnResourceDataKeyEnvelopeV1 } from "@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1";
import { deriveAccountContentRootV2 } from "@happier-dev/protocol/crypto/keyDerivation";
import { requireOwnAccountSealRecipientV1, sealAccountRecipientDataKey } from "@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1";

import {
    ARTIFACT_PLAIN_DATA_KEY_MARKER,
    encodePlainArtifactStoredContent,
    PluginAvailabilityActionHttpPathsV1,
    PluginAvailabilityIntentReadActionOutputV1Schema,
    PluginAvailabilityIntentSetActionOutputV1Schema,
    PluginAvailabilityIntentsListActionOutputV1Schema,
    PluginAvailabilityCollectionWritersClaimActionOutputV1Schema,
    PluginAvailabilityCollectionWritersClaimActionInputV1Schema,
    PluginAccountCollectionContributionV1Schema,
    PluginAvailabilityReleaseReadActionOutputV1Schema,
    PluginAvailabilityMaterializationsReportActionInputV1Schema,
    PluginAvailabilityMaterializationsReadActionOutputV1Schema,
    PluginMachineMaterializationSnapshotV1Schema,
    PluginMachineMaterializationV1Schema,
    PluginReleaseFactsV1Schema,
    type PluginAvailabilityMaterializationsReportActionOutputV1,
    normalizePluginAccountCollectionContractsV1,
    ACCOUNT_STORED_CONTENT_PLUGIN_DATA_PROTOCOL_VERSION,
} from "@happier-dev/protocol";
import {
    createPackageAssetArchiveV1,
    encodePackageAssetArchiveBodyV1,
    PLUGIN_ACCOUNT_AVAILABILITY_INTENT_PAGE_SIZE,
} from "@happier-dev/protocol/plugins/availability";
import {
    computePluginUiArtifactFileSetSha256DigestV1,
    computePluginUiArtifactSha256DigestV1,
    createPluginUiArtifactArchiveV1,
    encodePluginUiArtifactArchiveBodyV1,
} from "@happier-dev/protocol/plugins/ui";
import { createPluginEventAutomationSetupResultV1JsonSchema } from "@happier-dev/protocol/automations/event-setup-result";
import { db } from "@/storage/db";
import * as prismaStorage from "@/storage/prisma";
import { inTx, TransactionReplayRequiredError, type Tx } from "@/storage/inTx";
import { createSignedAccountContentBinding, enrollE2eeFixtureAccount } from "@/testkit/accountEncryption";
import { sealEnrolledRecipientKey } from "@/app/deployments/deploymentAccountRecipient.testkit";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { withAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { enableMonitoring } from "@/app/api/utils/enableMonitoring";
import { observeSqliteRequests } from "@/testkit/observeSqliteRequests";
import { materializePluginCollectionContractsFromManifestTx } from "@/app/plugins/data/collections/contracts";
import { readWebLatencyRequestId } from "@/utils/webLatencyTrace";
import {
    retirePluginCollectionCandidatePreparation,
    pagePluginCollectionCandidatePreparationSource,
    stagePluginCollectionCandidatePreparation,
} from "@/app/plugins/data/collections/candidatePreparation";
import { readCurrentPluginCollectionContract } from "@/app/plugins/data/collections/uiQuery";
import { getPluginCollection } from "@/app/plugins/data/collections/uiQuery";
import { mutatePluginCollection } from "@/app/plugins/data/collections/mutation";
import { createPresentUserSessionAccessAuthentication } from "@/app/session/access/sessionAccessAuthentication.testkit";
import { decodePluginCollectionLogicalRowV1 } from "@happier-dev/protocol/plugins/data/collectionLogicalCodecV1";
import { createPluginJsonSchemaZodValueAdapter } from "@happier-dev/protocol/plugins/actions/json-schema-validation";
import { createStoredReadSchema } from "@happier-dev/protocol/json/storedReadSchema";
import { createAccountPluginDataStorageHost } from "../../../../../cli/src/plugins/runtime/context/accountPluginDataStorage";
import { ingestBundledPluginManifest, readBundledPluginManifest } from "../../../../../cli/src/plugins/projection/registry/builtIn/manifestFile";
import { pluginDataRoutes } from "@/app/api/routes/plugins/data/pluginDataRoutes";
import { registerAccountEncryptionRoutes } from "@/app/api/routes/account/registerAccountEncryptionRoutes";
import { changesRoutes } from "@/app/api/routes/changes/changesRoutes";
import { featuresRoutes } from "@/app/api/routes/features/featuresRoutes";
import { ACTION_INVOKE_ACTION_ID_V1 } from "@happier-dev/protocol/actions/actionIds";
import { createActionExecutor } from "@happier-dev/protocol/actions/actionExecutor";
import { AccountEncryptionCurrentnessResponseSchema, PluginManifestV2Schema } from "@happier-dev/protocol";
import {
    resolveCurrentPluginWebhookClaimAuthoritiesTxV1,
    resolveCurrentPluginWebhookContributionTxV1,
} from "@/app/plugins/webhooks/currentContribution";
import {
    assertCurrentAutomationEventCallerMaterializationTx,
    resolveCurrentAutomationEventContributionTx,
} from "@/app/automations/automationEventCurrentness";

import { createPluginAvailabilityOperations } from "./operations";
import { resolveCurrentClaimablePluginMachineMaterializationTx } from "./claimableMaterializations";
import { registerPluginAvailabilityRoutes } from "./routes";
import { artifactsRoutes } from "@/app/api/routes/artifacts/artifactsRoutes";
import { getOrCreateServerIdentityId } from "@/app/serverIdentity/serverIdentity";

const ACCOUNT_ID = "account-plugin-availability";
const MACHINE_ID = "machine-plugin-availability";
const SERVER_IDENTITY_ID = "srv_availabilityIntegration";
const PLUGIN_ID = "com.acme.fixture";
const RELEASE = { pluginId: PLUGIN_ID, version: "1.2.3" } as const;
const DISABLED_PLUGIN_ID = "com.acme.disabled";
const DISABLED_RELEASE = { pluginId: DISABLED_PLUGIN_ID, version: "1.2.3" } as const;

/** Exact reads carry declaration digests; a consumer requests the current body by its digest. */
async function readCurrentDeclarationBody(service: ReturnType<typeof createPluginAvailabilityOperations>, pluginId: string) {
    const read = await service.readIntent({ accountId: ACCOUNT_ID, input: { pluginId } });
    const digest = read.currentDeclaration?.declarationDigestSha256;
    if (!digest) return { read, declaration: null };
    const withBody = await service.readIntent({ accountId: ACCOUNT_ID, input: { pluginId, declarationDigests: [digest] } });
    return { read, declaration: withBody.declarationBodies?.[0] ?? null };
}

function releaseFacts(overrides: Record<string, unknown> = {}) {
    return {
        ref: RELEASE,
        archiveDigestSha256: `sha256:${"a".repeat(64)}`,
        normalizedManifest: {
            schemaVersion: 2,
            id: PLUGIN_ID,
            version: RELEASE.version,
            displayName: "Availability fixture",
            engines: { happier: "^1.0.0" },
            runtime: { apiVersion: 1 },
            contributes: {},
        },
        collectionContracts: [],
        uiSlots: [{
            contributionId: "hosted",
            artifactId: "hosted",
            tier: "hostedWeb",
            platform: "web",
            artifactDigest: `sha256:${"b".repeat(64)}`,
            hostUiApiRange: "^1.0.0",
        }],
        packageAssetArchive: {
            archiveDigestSha256: `sha256:${"c".repeat(64)}`,
            resources: [],
        },
        ...overrides,
    };
}

function createBrowserArtifactArchive() {
    const entryBytes = new TextEncoder().encode("<script type=\"module\" src=\"./assets/app.js\"></script>");
    const moduleBytes = new TextEncoder().encode("export const panel = true;");
    const files = [
        { relativePath: "hosted-web/hosted/index.html", bytes: entryBytes },
        { relativePath: "hosted-web/hosted/assets/app.js", bytes: moduleBytes },
    ];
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
    return { graph, archive, moduleBytes };
}

const RETENTION_COLLECTION = {
    id: "tasks",
    schemaVersion: 1,
    rowIdField: "id",
    schema: {
        type: "object",
        properties: {
            id: { type: "string", maxLength: 256 },
            status: { type: "string", enum: ["closed", "open"] },
        },
        required: ["id", "status"],
        additionalProperties: false,
    },
    serverReadable: ["status"],
    indexes: [],
    relations: [],
} as const;

function createHostedReleaseFixture(input: Readonly<{
    version: string;
    ordinal: number;
    includeCollection?: boolean;
}>) {
    const ref = { pluginId: PLUGIN_ID, version: input.version } as const;
    const { graph, archive: uiArchive } = createBrowserArtifactArchive();
    const normalizedManifest = {
        ...releaseFacts().normalizedManifest,
        version: input.version,
        contributes: {
            ...(input.includeCollection
                ? { accountCollections: [RETENTION_COLLECTION] }
                : {}),
            resources: [{
                id: "brand-icon",
                kind: "asset",
                path: "assets/brand.png",
                contentType: "image/png",
            }],
        },
    };
    const packageAssetArchive = createPackageAssetArchiveV1({
        manifest: normalizedManifest,
        files: [{
            path: "assets/brand.png",
            bytes: new Uint8Array([137, 80, 78, input.ordinal]),
        }],
    });
    if (!packageAssetArchive) {
        throw new Error("Expected retention package Asset archive fixture");
    }
    const collectionContracts = input.includeCollection
        ? normalizePluginAccountCollectionContractsV1({
            pluginId: PLUGIN_ID,
            contributions: [
                PluginAccountCollectionContributionV1Schema.parse(RETENTION_COLLECTION),
            ],
        }).map(({ pluginId, collectionId, schemaVersion, contractDigest }) => ({
            pluginId,
            collectionId,
            schemaVersion,
            contractDigest,
        }))
        : [];
    const slot = {
        ...releaseFacts().uiSlots[0]!,
        artifactDigest: graph.digest,
    };
    return {
        ref,
        facts: releaseFacts({
            ref,
            archiveDigestSha256: `sha256:${String(input.ordinal).repeat(64)}`,
            normalizedManifest,
            collectionContracts,
            uiSlots: [slot],
            packageAssetArchive: packageAssetArchive.descriptor,
        }),
        collectionContracts,
        slot,
        uiArtifactId: `00000000-0000-4000-8000-${String(input.ordinal * 2 + 10).padStart(12, "0")}`,
        uiArtifact: {
            header: encodePlainArtifactStoredContent(uiArchive.header),
            body: encodePlainArtifactStoredContent({
                body: encodePluginUiArtifactArchiveBodyV1(uiArchive.body),
            }),
            dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
        },
        packageArtifactId: `00000000-0000-4000-8000-${String(input.ordinal * 2 + 11).padStart(12, "0")}`,
        packageArtifact: {
            header: encodePlainArtifactStoredContent(packageAssetArchive.header),
            body: encodePlainArtifactStoredContent({
                body: encodePackageAssetArchiveBodyV1(packageAssetArchive.body),
            }),
            dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
        },
    };
}

describe("plugin Availability operations", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-plugin-availability-",
            // The database client counts its statements only when this is set as it opens.
            env: { HAPPIER_WEB_LATENCY_TRACE: "1", HAPPIER_SQL_TELEMETRY: "1" },
            initAuth: false,
            initEncrypt: true,
            initFiles: false,
        });
    }, 120_000);

    afterAll(async () => {
        await harness.close();
    });

    afterEach(async () => {
        harness.resetEnv();
        await harness.resetDbTables([
            () => db.accountChange.deleteMany(),
            () => db.automationEventSourceCatalogStatus.deleteMany(),
            () => db.automationEventSourceStatus.deleteMany(),
            () => db.automationTrigger.deleteMany(),
            () => db.automation.deleteMany(),
            () => db.automationEventCatalogState.deleteMany(),
            () => db.pluginCollectionCandidatePreparationStage.deleteMany(),
            () => db.pluginCollectionIndexEntry.deleteMany(),
            () => db.pluginCollectionProjection.deleteMany(),
            () => db.pluginCollectionRelation.deleteMany(),
            () => db.pluginCollectionRow.deleteMany(),
            () => db.pluginCollectionIndexState.deleteMany(),
            () => db.pluginMachineMaterialization.deleteMany(),
            () => db.accountPluginUiArtifact.deleteMany(),
            () => db.accountPluginRelease.deleteMany(),
            () => db.accountPluginIntent.deleteMany(),
            () => db.artifact.deleteMany(),
            () => db.pluginCollectionContract.deleteMany(),
            () => db.managedMachine.deleteMany(),
            () => db.machine.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    async function seedAccountAndMachine(options: Readonly<{
        accountId?: string;
        encryptionMode?: "plain" | "e2ee";
        contentPublicKey?: Uint8Array;
    }> = {}) {
        const accountId = options.accountId ?? ACCOUNT_ID;
        const encryptionMode = options.encryptionMode ?? "plain";
        await db.account.create({
            data: {
                id: accountId,
                ...(encryptionMode === "e2ee"
                    ? createSignedAccountContentBinding(options.contentPublicKey)
                    : { publicKey: null }),
                encryptionMode,
            },
        });
        if (encryptionMode === "e2ee" && !options.contentPublicKey) {
            const recoverySecret = tweetnacl.randomBytes(32);
            await db.account.update({ where: { id: accountId },
                data: createSignedAccountContentBinding(undefined, tweetnacl.sign.keyPair.fromSeed(recoverySecret)) });
            await enrollE2eeFixtureAccount(accountId, recoverySecret);
        }
        await db.machine.create({
            data: {
                id: MACHINE_ID,
                accountId,
                metadata: "{}",
                installationId: "machine-installation-availability",
            },
        });
    }

    /** An archive the encrypted Account's device sealed for itself, and the key it names on publishing. */
    async function sealedArchive(header = [1, 2, 3], body = [4, 5, 6]) {
        const key = await sealEnrolledRecipientKey(ACCOUNT_ID, tweetnacl.randomBytes(32), "artifact");
        const artifact = {
            header: Buffer.from(header).toString("base64"),
            body: Buffer.from(body).toString("base64"),
            dataEncryptionKey: key.encryptedDataKey,
        };
        return { artifact, published: { ...artifact, expectedOwnerContentPublicKeyFingerprint: key.recipientContentPublicKeyFingerprint } };
    }

    function operations() {
        return createPluginAvailabilityOperations({
            resolveHostingCapability: () => ({
                enabled: true,
                maxArtifactBytes: 1024 * 1024,
                maxAccountBytes: 4 * 1024 * 1024,
            }),
            resolveServerIdentityId: async () => SERVER_IDENTITY_ID,
        });
    }

    it.each(["plain", "e2ee"] as const)("publishes the reviewed install's Account executable on a %s Account without a client lease", async encryptionMode => {
        const accountId = `${ACCOUNT_ID}-${encryptionMode}`;
        const keys = encryptionMode === "e2ee" ? tweetnacl.box.keyPair() : null;
        const recoverySecret = tweetnacl.randomBytes(32);
        await seedAccountAndMachine({ accountId, encryptionMode, contentPublicKey: keys?.publicKey });
        if (keys) {
            await db.account.update({ where: { id: accountId },
                data: createSignedAccountContentBinding(keys.publicKey, tweetnacl.sign.keyPair.fromSeed(recoverySecret)) });
            await enrollE2eeFixtureAccount(accountId, recoverySecret);
        }
        const service = operations();
        const publisher = { machineId: MACHINE_ID, installationId: "machine-installation-availability", keyPair: installationKeyPairFixture() };
        await db.machine.update({
            where: { id: MACHINE_ID },
            data: { installationMlDsa65PublicKey: new Uint8Array(publisher.keyPair.publicKey) },
        });
        const { packLocalPlugin } = await import("../../../../../cli/src/plugins/packaging/pack");
        const { createPluginReloadController } = await import("../../../../../cli/src/plugins/runtime/reload/controller");
        const { createDaemonPluginRegistryRuntimeLifecycle } = await import("../../../../../cli/src/plugins/runtime/reload/registryRuntimeLifecycle");
        const { createDaemonArchivePluginChangePreparer } = await import("../../../../../cli/src/plugins/daemon/archiveChangePreparer");
        const { createDaemonPluginChangeService } = await import("../../../../../cli/src/plugins/daemon/changeService");
        const { createPluginRegistryStateStore } = await import("../../../../../cli/src/plugins/store/registry/currentState");
        const { createDaemonPluginAvailabilityReporter } = await import("../../../../../cli/src/plugins/availability/daemonReporter");
        const { createDaemonPluginRuntimeOwner } = await import("../../../../../cli/src/plugins/daemon/runtimeOwner");
        const { runWithServerHttpBaseUrl } = await import("../../../../../cli/src/api/client/serverHttpBaseUrl");
        const { buildCurrentAccountStoredContentCompatibilityHttpHeaders } = await import("../../../../../cli/src/api/clientCompatibility/cliClientCompatibility");
        const { resolveAccountSettingsScopeKey } = await import("../../../../../cli/src/settings/accountSettings/accountSettingsScopeKey");
        const { publishPluginAccountAvailabilityChanges } = await import("../../../../../cli/src/plugins/runtime/context/pluginAccountSettingsChangeBroker");
        const { resolveExecutablePluginRuntimeRegistry } = await import("../../../../../cli/src/plugins/runtime/resolveExecutablePluginRuntimeRegistry");
        const { createCommittedContributedActionInvoker } = await import("../../../../../cli/src/plugins/runtime/invocation/actions/createCommittedContributedActionDeps");
        const { createUnavailableActionTransportDeps } = await import("../../../../../cli/src/testkit/actionTransportDeps");
        const { getResolvedContributionRegistry } = await import("../../../../../cli/src/plugins/projection/registry/builtIn/snapshot");
        const manifest = PluginManifestV2Schema.parse({
            schemaVersion: 2, id: PLUGIN_ID, version: RELEASE.version, displayName: "Portable Note",
            entrypoints: { daemon: "./daemon.mjs" }, engines: { happier: "^0.3.0" }, runtime: { apiVersion: 1 },
            contributes: { actions: [{
                id: "note", title: "Note", scopes: ["global"], surfaces: ["cli"], dangerLevel: "safe",
                execution: { target: "account", account: { artifactId: "account-runtime", exportName: "activate" } },
            }] },
        });
        const relativePath = "react-native/account-runtime/entry.cjs.bundle";
        const bytes = Buffer.from('exports.activate = api => api.actions.register("note", () => "portable-note");\n');
        const digest = computePluginUiArtifactFileSetSha256DigestV1([{ relativePath, bytes }]);
        const graph = {
            artifactId: "account-runtime", tier: "reactNative", entry: relativePath, digest,
            files: [{ relativePath, byteSize: bytes.byteLength, digest: computePluginUiArtifactSha256DigestV1(bytes) }],
            hostUiApiRange: "^1.0.0", executable: { exports: ["activate"] }, builtWith: { bundler: "esbuild", version: "0.27.2" },
        };
        const root = await mkdtemp(join(tmpdir(), "happier-publication-install-"));
        const project = join(root, "plugin");
        const machineHome = join(root, "machine");
        const accountHome = join(root, "account");
        const archivePath = join(root, "portable-note.tgz");
        const reloadController = createPluginReloadController({ happyHomeDir: machineHome });
        try {
            const generated = join(project, "dist", "happier-plugin-ui");
            await mkdir(join(project, ".happier-plugin"), { recursive: true });
            await mkdir(join(generated, "react-native", "account-runtime"), { recursive: true });
            await writeFile(join(project, "package.json"), JSON.stringify({
                name: "@acme/portable-note", version: RELEASE.version, keywords: ["happier-plugin"],
                happier: { manifest: ".happier-plugin/plugin.json" }, files: [".happier-plugin", "daemon.mjs", "dist"],
            }));
            await writeFile(join(project, ".happier-plugin", "plugin.json"), JSON.stringify(manifest));
            await writeFile(join(project, "daemon.mjs"), "export function activate() {}\n");
            await writeFile(join(generated, "ui-artifacts.json"), JSON.stringify({ version: 2, entries: [graph] }));
            await writeFile(join(generated, relativePath), bytes);
            const packed = await packLocalPlugin({ locator: join(project, ".happier-plugin", "plugin.json"), outPath: archivePath });
            expect(packed, JSON.stringify(packed)).toMatchObject({ ok: true });
            const runtimeLifecycle = createDaemonPluginRegistryRuntimeLifecycle({ happyHomeDir: machineHome, reloadController });
            const stateStore = createPluginRegistryStateStore({ happyHomeDir: machineHome, runtimeLifecycle });
            await stateStore.initialize();
            const initial = await reloadController.acquireRuntimeRegistry({
                resolveRuntimeRegistry: () => resolveExecutablePluginRuntimeRegistry({
                    happyHomeDir: machineHome, generation: reloadController.getState().generation + 1,
                }),
            });
            await initial.release();
            const changes = createDaemonPluginChangeService({
                prepare: createDaemonArchivePluginChangePreparer({ happyHomeDir: machineHome, runtimeLifecycle }),
            });
            const review = await changes.requestPluginChange({ kind: "installArchive", locator: archivePath });
            expect(review, JSON.stringify(review)).toMatchObject({ kind: "reviewRequired" });
            if (review.kind !== "reviewRequired") throw new Error("Expected archived installation review");
            const committed = await changes.decidePluginChange({ pendingChangeId: review.pendingChangeId, decision: "installAndTrust" });
            expect(committed, JSON.stringify(committed)).toMatchObject({ kind: "committed", pluginId: PLUGIN_ID });
            const inventory = await stateStore.readAvailabilityInventory();
            expect(inventory.releasePublications[0]?.facts.uiSlots).toEqual(expect.arrayContaining([
                expect.objectContaining({ tier: "reactNative", platform: "web", artifactDigest: digest }),
            ]));
            const credentials = {
                token: `e30.${Buffer.from(JSON.stringify({ sub: accountId })).toString("base64url")}.signature`,
                encryption: keys ? { type: "dataKey" as const, publicKey: keys.publicKey, machineKey: keys.secretKey,
                    contentRoot: deriveAccountContentRootV2(recoverySecret) } : null,
            };
            const reporter = createDaemonPluginAvailabilityReporter({
                credentials, getMachineId: () => MACHINE_ID,
                getHomeServerIdentityId: () => SERVER_IDENTITY_ID,
            });
            const post = PluginAvailabilityActionHttpPathsV1;
            const writes: Readonly<{ status: number; code?: string }>[] = [];
            const accountModeReads: number[] = [];
            await withAuthenticatedTestApp(app => {
                registerPluginAvailabilityRoutes(app, { operations: service });
                registerAccountEncryptionRoutes(app);
                changesRoutes(app);
                featuresRoutes(app);
            }, async app => {
                // The computer asks the Home for its id before it seals an archive.
                const homeFetch = vi.spyOn(globalThis, "fetch").mockImplementation(async (target, init) => {
                    const { pathname, search } = new URL(target instanceof Request ? target.url : target);
                    const response = await app.inject({ method: "GET", url: pathname + search,
                        headers: { ...Object.fromEntries(new Headers(init?.headers)), "x-test-user-id": accountId } });
                    return new Response(response.body, { status: response.statusCode, headers: { "content-type": "application/json" } });
                });
                const originalAdapter = axios.defaults.adapter;
                axios.defaults.adapter = async config => {
                    const { pathname: path, search } = new URL(config.url!);
                    const body = typeof config.data === "string" ? JSON.parse(config.data) : config.data;
                    const signed = path === post["account.plugins.availability.release.publish"]
                        || path === post["account.plugins.availability.materializations.report"];
                    const response = await app.inject({
                        method: config.method?.toUpperCase(), url: path + search, payload: body,
                        headers: {
                            ...config.headers.toJSON(), "x-test-user-id": accountId,
                            ...(signed ? { [PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1]:
                                createSignedPluginInstallationPublisherHeader({ ...publisher, path, body }) } : {}),
                        },
                    });
                    const result = { data: response.json(), status: response.statusCode, statusText: "", headers: {}, config };
                    if (path === "/v1/account/encryption" || path === "/v1/account/encryption/currentness") accountModeReads.push(result.status);
                    if (path === post["account.plugins.availability.uiArtifact.publish"]) {
                        writes.push({ status: result.status, ...(result.status >= 400 ? { code: result.data.error } : {}) });
                    }
                    if (config.validateStatus && !config.validateStatus(result.status)) {
                        throw new axios.AxiosError(`Fixture HTTP ${result.status}`, undefined, config, undefined, result);
                    }
                    return result;
                };
                try {
                    const origin = `http://${encryptionMode}-account-artifact-publication.test`;
                    await runWithServerHttpBaseUrl(origin, async () => {
                        const sources = inventory.accountExecutableSources ?? [];
                        expect(sources).toHaveLength(1);
                        await reloadController.shutdown();
                        const machineController = createPluginReloadController({ happyHomeDir: machineHome });
                        const abort = new AbortController();
                        const scopeKey = resolveAccountSettingsScopeKey(credentials);
                        const unexpectedCredentialRequest = (): never => { throw new Error("Fixture has no Connected Account"); };
                        const publications: Promise<void>[] = [];
                        const owner = createDaemonPluginRuntimeOwner({
                            happyHomeDir: machineHome, staleCandidateCleanup: "disabled", reloadController: machineController,
                            startupMode: "pluginRecovery", signal: abort.signal,
                            accountStorageDependencies: { readCredentials: async () => credentials,
                                isCurrentAccount: () => true, resolveAccountScopeKey: () => scopeKey, resolveBaseUrl: () => origin },
                            connectedAccounts: { getBinding: unexpectedCredentialRequest, requestSelection: unexpectedCredentialRequest,
                                materialize: unexpectedCredentialRequest, listAccounts: unexpectedCredentialRequest,
                                materializeListedAccount: unexpectedCredentialRequest, watch: unexpectedCredentialRequest },
                            availabilityReporter: { ...reporter, publishAccountExecutables: current => {
                                const publication = reporter.publishAccountExecutables!(current);
                                publications.push(publication);
                                return publication;
                            } },
                        });
                        try {
                            await owner.initialize();
                            // The report no longer holds up the start.
                            await vi.waitFor(() => expect(publications.length).toBeGreaterThan(0));
                            await Promise.all(publications);
                            expect(writes).toEqual([]);
                            const requestHeaders = { ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(), "x-test-user-id": accountId };
                            const cursor = await app.inject({ method: "GET", url: "/v2/cursor", headers: requestHeaders });
                            expect(cursor.statusCode, cursor.body).toBe(200);
                            const enabled = await app.inject({
                                method: "POST", url: post["account.plugins.availability.intent.set"],
                                headers: requestHeaders,
                                payload: { pluginId: PLUGIN_ID, enabled: true, desiredVersion: RELEASE.version,
                                    offlineUiHosting: "enabled", writableCollections: [], expectedRevision: null },
                            });
                            expect(enabled.statusCode, enabled.body).toBe(200);
                            const source = sources[0]!;
                            const slot = source.artifacts[0]!.slots.find(candidate => candidate.platform === "web")!;
                            const tampered = Buffer.from(bytes);
                            tampered[0] ^= 1;
                            if (encryptionMode === "plain") {
                                const archive = createPluginUiArtifactArchiveV1({ pluginId: PLUGIN_ID, artifactGraph: graph, files: [{ relativePath, bytes }] })!;
                                const invalid = await app.inject({
                                    method: "POST", url: post["account.plugins.availability.uiArtifact.publish"],
                                    headers: { "x-test-user-id": accountId },
                                    payload: { release: source.release.ref, slot, accountArtifactId: randomUUID(), artifact: {
                                        dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
                                        header: encodePlainArtifactStoredContent(archive.header),
                                        body: encodePlainArtifactStoredContent({ body: encodePluginUiArtifactArchiveBodyV1({
                                            v: 1, files: [{ relativePath, bytesBase64: tampered.toString("base64") }],
                                        }) }),
                                    } },
                                });
                                expect(invalid.statusCode, invalid.body).toBe(400);
                                expect(invalid.json()).toEqual({ error: "plugin_ui_artifact_invalid_content" });
                            }
                            const installedFile = join(source.installedRoot, "dist", "happier-plugin-ui", relativePath);
                            await writeFile(installedFile, tampered);
                            await reporter.publishAccountExecutables?.(await stateStore.readAccountExecutableSources([PLUGIN_ID]));
                            expect(writes).toEqual([]);
                            await writeFile(installedFile, bytes);
                            const page = await app.inject({ method: "GET", url: `/v2/changes?after=${cursor.json().cursor}&kinds=pluginDomain`, headers: requestHeaders });
                            expect(page.statusCode, page.body).toBe(200);
                            const changes = page.json().changes;
                            expect(changes, page.body).toEqual(expect.arrayContaining([
                                expect.objectContaining({ hint: { pluginDomain: "availability", pluginId: PLUGIN_ID } }),
                            ]));
                            const startupPublications = publications.length;
                            // Deliver the real Home change page at the socket boundary.
                            publishPluginAccountAvailabilityChanges(scopeKey, changes);
                            await vi.waitFor(() => expect(publications.length).toBeGreaterThan(startupPublications));
                            await Promise.all(publications.slice(startupPublications));
                            expect(writes, JSON.stringify({ writes, accountModeReads })).toEqual(
                                inventory.releasePublications[0]!.facts.uiSlots.map(() => ({ status: 200 })),
                            );
                            const headless = createPluginReloadController({ happyHomeDir: accountHome });
                            try {
                                const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(),
                                    invokeContributedAction: createCommittedContributedActionInvoker({
                                        acquireRuntimeRegistryLease: () => headless.acquireRuntimeRegistry({
                                            resolveRuntimeRegistry: () => resolveExecutablePluginRuntimeRegistry({
                                                happyHomeDir: accountHome, contributes: getResolvedContributionRegistry(),
                                                accountExecution: { credentials, serverUrl: origin, isCurrent: () => true },
                                            }),
                                        }),
                                    }),
                                });
                                const result = await executor.execute(ACTION_INVOKE_ACTION_ID_V1,
                                    { action: { pluginId: PLUGIN_ID, localId: "note" }, input: {} }, { surface: "cli" });
                                expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: "portable-note" });
                            } finally { await headless.shutdown(); }
                            await reporter.publishAccountExecutables?.(sources);
                            expect(writes).toHaveLength(inventory.releasePublications[0]!.facts.uiSlots.length);
                        } finally {
                            abort.abort();
                            await owner.changeService.shutdown();
                            await machineController.shutdown();
                            await Promise.allSettled(publications);
                        }
                    });
                } finally { axios.defaults.adapter = originalAdapter; homeFetch.mockRestore(); }
            });
        } finally {
            await reloadController.shutdown();
            await rm(root, { recursive: true, force: true });
        }
    });

    it("retains a release-less bundled Account disable intent and re-enables it without a release", async () => {
        await seedAccountAndMachine();
        const service = operations();
        const pluginId = "happier.language.markdown";
        const disabled = await service.setIntent({ accountId: ACCOUNT_ID, input: {
            pluginId, desiredVersion: null, enabled: false, offlineUiHosting: "disabled",
            writableCollections: [], expectedRevision: null,
        } });
        expect(disabled.intent).toMatchObject({ pluginId, enabled: false, desiredVersion: null });
        const enabled = await service.setIntent({ accountId: ACCOUNT_ID, input: {
            pluginId, desiredVersion: null, enabled: true, offlineUiHosting: "disabled",
            writableCollections: [], expectedRevision: disabled.intent.revision,
        } });
        expect(enabled.intent).toMatchObject({ pluginId, enabled: true, desiredVersion: null });
        expect(await db.accountPluginRelease.count()).toBe(0);
        expect(await db.accountPluginIntent.findUnique({ where: { accountId_pluginId: { accountId: ACCOUNT_ID, pluginId } } }))
            .toMatchObject({ enabled: true, desiredVersion: null });
    });

    it("reviews retained native resources before disabling their provisioner and permits exact manual responsibility", async () => {
        await seedAccountAndMachine();
        const service = operations();
        const enabled = { pluginId: PLUGIN_ID, desiredVersion: null, enabled: true,
            offlineUiHosting: "disabled", writableCollections: [], expectedRevision: null };
        await service.setIntent({ accountId: ACCOUNT_ID, input: enabled });
        const provider = { pluginId: PLUGIN_ID, localId: "cloud" };
        const retained = await db.managedMachine.create({ data: {
            homeId: SERVER_IDENTITY_ID, custodianAccountId: ACCOUNT_ID, controllerMachineId: MACHINE_ID,
            controllerInstallationId: "machine-installation-availability", admittedActionRequestId: "plugin-retention-request", admittedInput: {},
            launch: { provider, schemaVersion: 1, name: "Retained", choices: {} },
            allocation: "may-exist", retention: { kind: "until-delete" }, wakeOnAcceptedMessage: false,
            recovery: { reference: "native-plugin-123", reason: "unknown_acquisition" },
        } });
        const disable = { ...enabled, enabled: false, expectedRevision: "0" };
        await expect(service.readIntent({ accountId: ACCOUNT_ID, input: { pluginId: PLUGIN_ID,
            includeManagedResources: true } })).resolves.toMatchObject({
            managedResources: [{ managedId: retained.id, allocation: "may-exist", recovery: { reference: "native-plugin-123" } }],
            managedResourcesReviewed: false,
        });
        await expect(service.readIntent({ accountId: ACCOUNT_ID, input: { pluginId: PLUGIN_ID,
            includeManagedResources: true, managedResourceDispositions: [{
                managedId: retained.id, expectedIntentRevision: 0, responsibility: "manual",
                expectedAllocation: "may-exist", expectedRecovery: { reference: "native-plugin-123", reason: "unknown_acquisition" },
            }] } })).resolves.toMatchObject({ managedResourcesReviewed: true });
        expect(await service.readIntent({ accountId: ACCOUNT_ID, input: { pluginId: PLUGIN_ID } })).not.toHaveProperty("managedResources");
        await expect(service.setIntent({ accountId: ACCOUNT_ID, input: disable })).rejects.toMatchObject({
            code: "managed_resources_review_required", resources: [{ managedId: retained.id,
                allocation: "may-exist", recovery: { reference: "native-plugin-123" } }],
        });
        expect(await db.accountPluginIntent.findUniqueOrThrow({ where: { accountId_pluginId: { accountId: ACCOUNT_ID, pluginId: PLUGIN_ID } } }))
            .toMatchObject({ enabled: true });
        await expect(service.setIntent({ accountId: ACCOUNT_ID, input: { ...disable, managedResourceDispositions: [{
            managedId: retained.id, expectedIntentRevision: 0, responsibility: "manual",
            expectedAllocation: 'may-exist', expectedRecovery: { reference: 'native-plugin-123', reason: 'unknown_acquisition' },
        }] } })).resolves.toMatchObject({ intent: { enabled: false, revision: "1" } });
        expect(await db.managedMachine.findUniqueOrThrow({ where: { id: retained.id } })).toMatchObject({ allocation: "may-exist" });
    });

    it('limits local plugin removal review to its authenticated controller installation', async () => {
        await seedAccountAndMachine();
        const homeId = await getOrCreateServerIdentityId();
        const service = operations();
        const machine = await db.machine.findUniqueOrThrow({ where: { id: MACHINE_ID } });
        const provider = { pluginId: PLUGIN_ID, localId: 'cloud' };
        const current = await db.managedMachine.create({ data: {
            homeId, custodianAccountId: ACCOUNT_ID, controllerMachineId: MACHINE_ID,
            controllerInstallationId: machine.installationId!, admittedActionRequestId: 'local-controller-resource', admittedInput: {},
            launch: { provider, schemaVersion: 1, name: 'Local controller', choices: {} },
            allocation: 'may-exist', retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false,
            archivedAt: new Date(1), creationState: 'canceled',
        } });
        await db.managedMachine.create({ data: {
            homeId, custodianAccountId: ACCOUNT_ID, controllerMachineId: 'another-controller',
            controllerInstallationId: 'another-installation', admittedActionRequestId: 'other-controller-resource', admittedInput: {},
            launch: { provider, schemaVersion: 1, name: 'Other controller', choices: {} },
            allocation: 'may-exist', retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false,
        } });
        const result = await service.readIntent({ accountId: ACCOUNT_ID, input: { pluginId: PLUGIN_ID,
            includeManagedResources: true, homeId, controller: { machineId: MACHINE_ID, installationId: machine.installationId } } });
        expect(result.managedResources?.map(resource => resource.managedId)).toEqual([current.id]);
        await expect(service.readIntent({ accountId: ACCOUNT_ID, input: { pluginId: PLUGIN_ID,
            includeManagedResources: true, homeId, controller: { machineId: MACHINE_ID, installationId: 'replaced-installation' } } }))
            .rejects.toMatchObject({ code: 'plugin_availability_invalid_request' });
    });

    async function publishHostedRelease(
        service: ReturnType<typeof operations>,
        fixture: ReturnType<typeof createHostedReleaseFixture>,
    ) {
        await service.publishRelease({
            accountId: ACCOUNT_ID,
            input: { facts: fixture.facts, sourceClass: "registryPackage" },
        });
    }

    async function selectHostedRelease(
        service: ReturnType<typeof operations>,
        fixture: ReturnType<typeof createHostedReleaseFixture>,
        expectedRevision: string | null,
    ) {
        await service.setIntent({
            accountId: ACCOUNT_ID,
            input: {
                pluginId: PLUGIN_ID,
                desiredVersion: fixture.ref.version,
                enabled: true,
                offlineUiHosting: "enabled",
                writableCollections: fixture.collectionContracts,
                expectedRevision,
            },
        });
    }

    async function hostReleaseArchives(
        service: ReturnType<typeof operations>,
        fixture: ReturnType<typeof createHostedReleaseFixture>,
    ) {
        await service.publishUiArtifact({
            accountId: ACCOUNT_ID,
            input: {
                release: fixture.ref,
                slot: fixture.slot,
                accountArtifactId: fixture.uiArtifactId,
                artifact: fixture.uiArtifact,
            },
        });
        await service.publishPackageAsset({
            accountId: ACCOUNT_ID,
            input: {
                release: fixture.ref,
                artifactId: fixture.packageArtifactId,
                artifact: fixture.packageArtifact,
            },
        });
    }

    it.each(["intent", "inventory"] as const)("pairs %s facts with one committed Availability cursor during a write", async (kind) => {
        await seedAccountAndMachine();
        const service = operations();
        const previous = createHostedReleaseFixture({ version: "1.2.3", ordinal: 7 });
        const next = createHostedReleaseFixture({ version: "1.2.4", ordinal: 8 });
        await publishHostedRelease(service, previous);
        await publishHostedRelease(service, next);
        await selectHostedRelease(service, previous, null);
        await hostReleaseArchives(service, previous);
        await db.machine.update({ where: { id: MACHINE_ID }, data: { pluginMaterializationRevision: 1n } });
        const materialization = await db.pluginMachineMaterialization.create({ data: {
            accountId: ACCOUNT_ID, machineId: MACHINE_ID, serverIdentityId: SERVER_IDENTITY_ID,
            materializationId: "before-write", pluginId: PLUGIN_ID, version: previous.ref.version,
            sourceClass: "registryPackage", portableRelease: true, archiveDigestSha256: previous.facts.archiveDigestSha256,
            uiArtifacts: [], enabled: true, trustState: "trusted", observedAt: new Date(0),
        } });
        const previousAccount = await db.account.findUniqueOrThrow({ where: { id: ACCOUNT_ID }, select: { seq: true } });
        const intentInput = { accountId: ACCOUNT_ID, input: { pluginId: PLUGIN_ID } };
        const materializationsInput = { accountId: ACCOUNT_ID, input: {} };

        const read = () => kind === "intent" ? service.readIntent(intentInput) : service.readMaterializations(materializationsInput);
        const reached = Promise.withResolvers<void>();
        const resume = Promise.withResolvers<void>();
        const modelAfterCursor = kind === "intent" ? "AccountPluginRelease" : "Machine";
        const stop = observeSqliteRequests({ before: async ({ model, action }) => {
            // Pause the next read after the operation captured its cursor.
            if (model === modelAfterCursor && action === "findMany") {
                reached.resolve();
                await resume.promise;
            }
        } });
        const pending = read();
        try {
            await Promise.race([
                reached.promise,
                pending.then(() => { throw new Error("Availability returned before the concurrent commit"); }),
            ]);
            await inTx(async tx => {
                await tx.accountPluginIntent.update({
                    where: { accountId_pluginId: { accountId: ACCOUNT_ID, pluginId: PLUGIN_ID } },
                    data: { desiredVersion: next.ref.version, enabled: false, revision: { increment: 1 } },
                });
                await tx.pluginMachineMaterialization.update({ where: { id: materialization.id }, data: {
                    materializationId: "after-write", version: next.ref.version, archiveDigestSha256: next.facts.archiveDigestSha256,
                } });
                await tx.account.update({ where: { id: ACCOUNT_ID }, data: { seq: { increment: 1 } } });
            });
        } finally {
            resume.resolve();
            stop();
            await pending;
        }

        const captured = await pending;
        if (kind === "intent") {
            expect(captured).toMatchObject({
                availabilityCursor: previousAccount.seq,
                intent: { pluginId: PLUGIN_ID, enabled: true, desiredVersion: previous.ref.version, revision: "0" },
                release: { archiveDigestSha256: previous.facts.archiveDigestSha256 },
                uiArtifacts: [{ artifactId: previous.slot.artifactId, accountArtifactId: previous.uiArtifactId }],
            });
            await expect(service.readIntent(intentInput)).resolves.toMatchObject({
                availabilityCursor: previousAccount.seq + 1,
                intent: { enabled: false, desiredVersion: next.ref.version, revision: "1" },
                release: { archiveDigestSha256: next.facts.archiveDigestSha256 },
            });
        } else {
            expect(captured).toMatchObject({
                availabilityCursor: previousAccount.seq,
                inventoryComplete: true,
                snapshots: [{ machineId: MACHINE_ID, materializations: [{
                    materializationId: "before-write", archiveDigestSha256: previous.facts.archiveDigestSha256,
                }] }],
            });
            await expect(service.readMaterializations(materializationsInput)).resolves.toMatchObject({
                availabilityCursor: previousAccount.seq + 1,
                inventoryComplete: true,
                snapshots: [{ machineId: MACHINE_ID, materializations: [{
                    materializationId: "after-write", archiveDigestSha256: next.facts.archiveDigestSha256,
                }] }],
            });
        }
    });

    it('reads the Account cursor and intent page in one statement, then projects declaration identities after the snapshot', async () => {
        await seedAccountAndMachine();
        const manifest = { ...releaseFacts().normalizedManifest, description: 'availability-transaction-probe' };
        const declaration = { manifest, manifestDigestSha256: `sha256:${'a'.repeat(64)}` };
        await db.accountPluginIntent.create({ data: { accountId: ACCOUNT_ID, pluginId: PLUGIN_ID,
            desiredVersion: null, enabled: true, offlineUiHosting: 'disabled', writableCollections: [],
            releaseLessDeclaration: declaration } });
        let statements = 0;
        let insideSnapshot = false;
        const snapshot = prismaStorage.withSqliteReadSnapshot;
        // Observe the real DB adapter, including its dedicated read connection.
        const observed = vi.spyOn(prismaStorage, 'withSqliteReadSnapshot').mockImplementation((read, options) => snapshot(async tx => {
            const counted = new Proxy(tx, { get(target, key) {
                const value = Reflect.get(target, key, target);
                if (key === '$queryRaw') return (...args: unknown[]) => { statements += 1; return Reflect.apply(value, target, args); };
                if (key === 'account' || key === 'accountPluginIntent') return new Proxy(value, { get(model, method) {
                    const query = Reflect.get(model, method, model);
                    return typeof query === 'function' ? (...args: unknown[]) => { statements += 1; return Reflect.apply(query, model, args); } : query;
                } });
                return value;
            } });
            insideSnapshot = true;
            try { return await read(counted); } finally { insideSnapshot = false; }
        }, options));
        const parse = JSON.parse;
        let bodyDecodes = 0;
        let summaryDecodes = 0;
        const decoding = vi.spyOn(JSON, 'parse').mockImplementation((text, reviver) => {
            // Engine responses are parsed here too: any transferred body counts.
            if (text.includes('availability-transaction-probe')) bodyDecodes += 1;
            else if (text.startsWith('{"manifestDigestSha256":') && !insideSnapshot) summaryDecodes += 1;
            return parse(text, reviver);
        });
        try {
            const listed = await operations().listIntentIds({ accountId: ACCOUNT_ID, input: {} });
            expect(listed.intentReads[0]?.response.currentDeclaration)
                .toEqual({ declarationDigestSha256: declaration.manifestDigestSha256 });
            expect(statements).toBe(1);
            // The page reads the body-free identity summary; no manifest body is read or decoded.
            expect(summaryDecodes).toBe(1);
            expect(bodyDecodes).toBe(0);
        } finally { observed.mockRestore(); decoding.mockRestore(); }
    });

    it('orders SQLite materializations without sorting artifact bodies for row position', async () => {
        await seedAccountAndMachine();
        const service = operations();
        // SQLite BINARY sorts these in the opposite order to JavaScript's UTF-16 comparison.
        const installationIds = ['epoch-\u{10000}', 'epoch-\uE000'];
        await expect(service.reportMaterializations({ accountId: ACCOUNT_ID, publisherMachineId: MACHINE_ID,
            input: { expectedRevision: null, snapshot: { serverIdentityId: SERVER_IDENTITY_ID, machineId: MACHINE_ID,
                materializations: installationIds.map(materializationId => ({
                    serverIdentityId: SERVER_IDENTITY_ID, machineId: MACHINE_ID, materializationId, pluginId: PLUGIN_ID,
                    version: RELEASE.version, sourceClass: 'bundledFirstParty', portableRelease: false,
                    uiArtifacts: [], enabled: true, trustState: 'trusted', observedAt: 1,
                })),
            } },
        })).resolves.toMatchObject({ outcome: 'replaced' });

        const statements: string[] = [];
        const stop = observeSqliteRequests({ before: ({ rawSql }) => {
            if (rawSql?.includes('"PluginMachineMaterialization"')) statements.push(rawSql);
        } });
        try {
            const result = await service.readMaterializations({ accountId: ACCOUNT_ID, input: {} });
            expect(result.snapshots[0]?.materializations.map(row => row.materializationId))
                .toEqual([installationIds[1], installationIds[0]]);
        } finally {
            stop();
        }
        expect(statements).toHaveLength(1);
        const plan = await db.$queryRawUnsafe<{ detail: string }[]>(`EXPLAIN QUERY PLAN ${statements[0]}`,
            ACCOUNT_ID, JSON.stringify([MACHINE_ID]));
        expect(plan.map(row => row.detail).filter(detail => /TEMP B-TREE.*ORDER BY/.test(detail))).toEqual([]);
    });

    it('admits Machine reports once and serves repeated full and named reads without full-schema parses', async () => {
        await seedAccountAndMachine();
        const service = operations();
        const machineIds = [MACHINE_ID, ...Array.from({ length: 7 }, (_, index) => `machine-ui-set-${index}`)];
        for (const machineId of machineIds.slice(1)) {
            await db.machine.create({ data: { id: machineId, accountId: ACCOUNT_ID, metadata: "{}", installationId: `${machineId}-installation` } });
        }
        const marker = (index: number) => `sha256:${index.toString(16).padStart(2, '0')}${'e'.repeat(62)}`;
        const artifactsForPlugin = (offset: number) => Array.from({ length: 6 }, (_, index) => ({
            contributionId: `panel-${index}`, artifactId: `panel-${index}`,
            tier: 'reactNative' as const, platform: 'web' as const, artifactDigest: marker(offset + index), hostUiApiRange: '^1.0.0',
        }));
        const pluginIds = [PLUGIN_ID, DISABLED_PLUGIN_ID];
        const declarationMarker = 'Live installation declaration stays with its Machine';
        // Observe Zod's real execution, including when it runs these schemas as nested fields.
        const snapshotParser = vi.spyOn(PluginMachineMaterializationSnapshotV1Schema._zod, 'run');
        const rowParser = vi.spyOn(PluginMachineMaterializationV1Schema._zod, 'run');
        try {
            for (const machineId of machineIds) {
                await expect(service.reportMaterializations({ accountId: ACCOUNT_ID, publisherMachineId: machineId,
                    input: { expectedRevision: null, snapshot: { serverIdentityId: SERVER_IDENTITY_ID, machineId, materializations: pluginIds.map((pluginId, index) => ({
                        serverIdentityId: SERVER_IDENTITY_ID, machineId, materializationId: `bundled-${pluginId}`, pluginId,
                        version: RELEASE.version, sourceClass: 'bundledFirstParty', portableRelease: false, uiArtifacts: artifactsForPlugin(index * 6),
                        declaredManifest: { ...releaseFacts().normalizedManifest, id: pluginId, displayName: declarationMarker },
                        enabled: true, trustState: 'trusted', observedAt: 1,
                    })) } } })).resolves.toMatchObject({ outcome: 'replaced' });
            }
            const writeCounts = { snapshots: snapshotParser.mock.calls.length, rows: rowParser.mock.calls.length };
            snapshotParser.mockClear();
            rowParser.mockClear();
            let transferredSets: string[] = [];
            const stopObserving = observeSqliteRequests({ after: ({ model, rawSql }, result) => {
                if (model !== 'PluginMachineMaterialization' && !rawSql?.includes('"PluginMachineMaterialization"')) return;
                const encoded = JSON.stringify(result);
                for (const sentinel of [marker(0), marker(6)]) {
                    transferredSets.push(...Array<string>(encoded.split(sentinel).length - 1).fill(sentinel));
                }
            } });
            try {
                await withAuthenticatedTestApp(app => registerPluginAvailabilityRoutes(app, { operations: service }), async app => {
                    for (const payload of [{}, {}, { pluginIds: [PLUGIN_ID] }, { pluginIds: [PLUGIN_ID] }]) {
                        transferredSets = [];
                        const response = await app.inject({ method: 'POST', headers: { 'x-test-user-id': ACCOUNT_ID }, payload,
                            url: PluginAvailabilityActionHttpPathsV1['account.plugins.availability.materializations.read'] });
                        expect(response.statusCode, response.body).toBe(200);
                        const named = 'pluginIds' in payload;
                        const expectedRows = machineIds.length * (named ? 1 : 2);
                        expect(transferredSets.sort()).toEqual(named ? [marker(0)] : [marker(0), marker(6)]);
                        expect(response.body.split(marker(0)).length - 1).toBe(1);
                        expect(response.body.split(marker(6)).length - 1).toBe(named ? 0 : 1);
                        const decoded = PluginAvailabilityMaterializationsReadActionOutputV1Schema.parse(response.json());
                        expect(decoded.inventoryComplete).toBe(true);
                        expect(decoded.snapshots.map(item => item.machineId)).toEqual([...machineIds].sort());
                        const rows = decoded.snapshots.flatMap(item => item.materializations);
                        expect(rows).toHaveLength(expectedRows);
                        const lists = rows.filter(row => row.pluginId === PLUGIN_ID).map(row => row.uiArtifacts);
                        expect(lists[0]).toEqual(artifactsForPlugin(0));
                        expect(rows.every(row => row.observedAt === 1)).toBe(true);
                        for (const snapshot of decoded.snapshots) {
                            expect(snapshot.materializations.map(row => row.pluginId))
                                .toEqual(named ? [PLUGIN_ID] : [...pluginIds].sort());
                        }
                        expect(new Set(lists).size).toBe(1);
                        expect(rows.every(row => row.serverIdentityId === SERVER_IDENTITY_ID && row.declaredManifest === undefined)).toBe(true);
                        expect(response.body).not.toContain(declarationMarker);
                        // Identity bytes scale with Machine envelopes, even when an installation repeats either value.
                        expect(response.body.split(`"${SERVER_IDENTITY_ID}"`).length - 1).toBe(machineIds.length);
                        expect(response.body.split(`"${MACHINE_ID}"`).length - 1).toBe(1);
                    }
                    expect({ snapshots: snapshotParser.mock.calls.length, rows: rowParser.mock.calls.length })
                        .toEqual({ snapshots: 0, rows: 0 });
                    expect(writeCounts).toEqual({ snapshots: machineIds.length, rows: machineIds.length * pluginIds.length });
                });
            } finally {
                stopObserving();
            }
        } finally {
            snapshotParser.mockRestore();
            rowParser.mockRestore();
        }
    });

    it('correlates a cold materialization census with its server inventory trace', async () => {
        await seedAccountAndMachine();
        let inventoryRequestId: string | undefined;
        await withAuthenticatedTestApp(app => {
            enableMonitoring(app);
            app.addHook('preHandler', async () => { inventoryRequestId = readWebLatencyRequestId(); });
            registerPluginAvailabilityRoutes(app);
        }, async app => {
            const path = PluginAvailabilityActionHttpPathsV1['account.plugins.availability.materializations.read'];
            const response = await app.inject({ method: 'POST', url: `${path}?includeIntentCensus=1`, payload: {},
                headers: { 'x-test-user-id': ACCOUNT_ID } });
            expect(response.statusCode).toBe(200);
            expect(response.headers['server-timing']).toMatch(/\binventory;dur=\d+\.\d+/u);
            expect(inventoryRequestId).toMatch(/^req-[0-9a-z]+$/u);
            expect(response.headers['x-request-id']).toBe(inventoryRequestId);
        });
    });

    it('serves the canonical first intent page with the opted-in materialization census', async () => {
        await seedAccountAndMachine();
        const accountOnly = 'com.acme.account-only';
        const declarationDigest = `sha256:${'a'.repeat(64)}`;
        await db.accountPluginIntent.create({ data: { accountId: ACCOUNT_ID, pluginId: accountOnly,
            desiredVersion: null, enabled: true, offlineUiHosting: 'disabled', writableCollections: [],
            releaseLessDeclaration: { schemaVersion: 2, legacyDeclaration: null,
                machines: [{ machineId: MACHINE_ID, machineInstallationId: 'account-only-installation',
                    declaration: { manifest: { ...releaseFacts().normalizedManifest, id: accountOnly }, manifestDigestSha256: declarationDigest } }] } } });
        const reported = await operations().reportMaterializations({ accountId: ACCOUNT_ID, publisherMachineId: MACHINE_ID,
            input: { expectedRevision: null, snapshot: { serverIdentityId: SERVER_IDENTITY_ID, machineId: MACHINE_ID,
                materializations: [{ serverIdentityId: SERVER_IDENTITY_ID, machineId: MACHINE_ID,
                    materializationId: 'census-installation', pluginId: PLUGIN_ID, version: RELEASE.version,
                    sourceClass: 'bundledFirstParty', portableRelease: false, uiArtifacts: [],
                    enabled: true, trustState: 'trusted', observedAt: 1 }] } } });
        expect(reported.outcome).toBe('replaced');

        await withAuthenticatedTestApp(registerPluginAvailabilityRoutes, async app => {
            const post = (url: string, payload: unknown, accept?: string) => app.inject({ method: 'POST', url, payload,
                headers: { 'x-test-user-id': ACCOUNT_ID, ...(accept ? { accept } : {}) } });
            const path = PluginAvailabilityActionHttpPathsV1['account.plugins.availability.materializations.read'];
            const accept = 'application/vnd.happier.plugin-availability-census-v1+json';
            const bundled = await post(`${path}?includeIntentCensus=1`, {}, accept);
            const factsOnly = await post(`${path}?includeIntentCensus=1&omitIntentDeclarations=1`, {}, accept);
            const legacy = await post(path, {}, accept);
            const separatePage = await post(PluginAvailabilityActionHttpPathsV1['account.plugins.availability.intents.list'],
                { knownPluginIds: [PLUGIN_ID] });
            expect(bundled.statusCode, bundled.body).toBe(200);
            expect(factsOnly.statusCode, factsOnly.body).toBe(200);
            expect(legacy.statusCode, legacy.body).toBe(200);
            expect(separatePage.statusCode, separatePage.body).toBe(200);
            const { intentCensus, ...inventory } = PluginAvailabilityMaterializationsReadActionOutputV1Schema.parse(bundled.json());
            expect(inventory).toEqual(PluginAvailabilityMaterializationsReadActionOutputV1Schema.parse(legacy.json()));
            expect(legacy.json()).not.toHaveProperty('intentCensus');
            expect(intentCensus).toEqual(PluginAvailabilityIntentsListActionOutputV1Schema.parse(separatePage.json()));
            expect(intentCensus?.intentReads.find(entry => entry.pluginId === PLUGIN_ID)?.response.intent).toBeNull();
            expect(intentCensus?.intentReads.find(entry => entry.pluginId === accountOnly)?.response.machineDeclarations)
                .toMatchObject([{ machineId: MACHINE_ID, declaration: { declarationDigestSha256: declarationDigest } }]);
            const { intentCensus: factsCensus, ...factsInventory } = PluginAvailabilityMaterializationsReadActionOutputV1Schema.parse(factsOnly.json());
            expect(factsInventory).toEqual(inventory);
            expect(factsCensus?.intentReads).toEqual(intentCensus?.intentReads.map(({ pluginId, response }) => {
                const { currentDeclaration: _current, machineDeclarations: _machines, ...facts } = response;
                return { pluginId, response: facts };
            }));
            expect(factsOnly.body.length).toBeLessThan(bundled.body.length);
        });
    });

    it('reads a named plugin set in one exact request with the single-read projection, Account-scoped', async () => {
        await seedAccountAndMachine();
        const otherAccountId = 'account-plugin-availability-other';
        await db.account.create({ data: { id: otherAccountId, publicKey: null, encryptionMode: 'plain' } });
        const intent = (accountId: string, pluginId: string, enabled: boolean) => db.accountPluginIntent.create({ data: {
            accountId, pluginId, desiredVersion: null, enabled, offlineUiHosting: 'disabled', writableCollections: [] } });
        await intent(ACCOUNT_ID, 'com.acme.alpha', true);
        await intent(ACCOUNT_ID, 'com.acme.beta', false);
        await intent(ACCOUNT_ID, 'com.acme.unnamed', true);
        await intent(otherAccountId, 'com.acme.foreign', false);
        const named = ['com.acme.beta', 'com.acme.alpha', 'com.acme.absent', 'com.acme.foreign'];
        const listPath = PluginAvailabilityActionHttpPathsV1['account.plugins.availability.intents.list'];
        const readPath = PluginAvailabilityActionHttpPathsV1['account.plugins.availability.intent.read'];
        await withAuthenticatedTestApp(registerPluginAvailabilityRoutes, async app => {
            const post = (url: string, payload: unknown, accountId: string | null = ACCOUNT_ID) => app.inject({ method: 'POST', url, payload,
                headers: accountId ? { 'x-test-user-id': accountId } : {} });
            const response = await post(listPath, { pluginIds: named });
            expect(response.statusCode, response.body).toBe(200);
            const batch = PluginAvailabilityIntentsListActionOutputV1Schema.parse(response.json());
            // Exactly the named plugins: no census page, no continuation, no other Account's intent.
            expect(batch.pluginIds).toEqual(['com.acme.alpha', 'com.acme.beta']);
            expect(batch.failedPluginIds).toEqual([]);
            expect(batch.nextCursor ?? null).toBeNull();
            expect(batch.intentReads.map(entry => entry.pluginId)).toEqual([...named].sort());
            // Each entry is the single exact read's projection, absent intents included.
            for (const entry of batch.intentReads) {
                const single = await post(readPath, { pluginId: entry.pluginId });
                expect(single.statusCode, single.body).toBe(200);
                expect(entry.response).toEqual(single.json());
            }
            expect(batch.intentReads.find(entry => entry.pluginId === 'com.acme.foreign')?.response.intent).toBeNull();
            expect(batch.intentReads.find(entry => entry.pluginId === 'com.acme.beta')?.response.intent?.enabled).toBe(false);
            // The same authentication and request-shape boundaries as the single read.
            expect((await post(listPath, { pluginIds: named }, null)).statusCode).toBe(401);
            const tooMany = Array.from({ length: PLUGIN_ACCOUNT_AVAILABILITY_INTENT_PAGE_SIZE + 1 }, (_, index) => `com.acme.p${index}`);
            expect((await post(listPath, { pluginIds: tooMany })).statusCode).toBe(400);
            expect((await post(listPath, { pluginIds: ['com.acme.alpha'], knownPluginIds: ['com.acme.alpha'] })).statusCode).toBe(400);
        });
    });

    it('reads declaration digests only and sends each requested body once, however many Machines share it', async () => {
        await seedAccountAndMachine();
        const manifest = { ...releaseFacts().normalizedManifest, description: 'declaration-body-marker' };
        const declaration = { manifest, manifestDigestSha256: `sha256:${'a'.repeat(64)}` };
        const machineIds = Array.from({ length: 8 }, (_, index) => `machine-${index}`);
        await db.accountPluginIntent.create({ data: { accountId: ACCOUNT_ID, pluginId: PLUGIN_ID,
            desiredVersion: null, enabled: true, offlineUiHosting: 'disabled', writableCollections: [],
            releaseLessDeclaration: { schemaVersion: 2, legacyDeclaration: null,
                machines: machineIds.map(machineId => ({ machineId, machineInstallationId: `${machineId}-installation`, declaration })) } } });
        const service = operations();
        const bodies = (value: unknown) => JSON.stringify(value).split('declaration-body-marker').length - 1;
        const listed = await service.listIntentIds({ accountId: ACCOUNT_ID, input: {} });
        const exact = await service.readIntent({ accountId: ACCOUNT_ID, input: { pluginId: PLUGIN_ID } });
        // Delivery follows consumption: the census and plain exact reads carry identities only.
        expect({ list: bodies(listed), exact: bodies(exact) }).toEqual({ list: 0, exact: 0 });
        const withBodies = await service.readIntent({ accountId: ACCOUNT_ID,
            input: { pluginId: PLUGIN_ID, declarationDigests: [declaration.manifestDigestSha256] } });
        expect(bodies(withBodies)).toBe(1);
        // CLI execution selection and UI hydration consume these strict Action readers.
        // Exercise the real producer so adding a declaration cannot leave its reader behind.
        expect(PluginAvailabilityIntentReadActionOutputV1Schema.parse(exact)).toMatchObject(exact);
        expect(PluginAvailabilityIntentReadActionOutputV1Schema.parse(withBodies)).toMatchObject(withBodies);
        expect(PluginAvailabilityIntentsListActionOutputV1Schema.parse(listed)).toMatchObject(listed);
        const identities = machineIds.map(machineId => ({ machineId, machineInstallationId: `${machineId}-installation`,
            declaration: { declarationDigestSha256: declaration.manifestDigestSha256 } }));
        for (const response of [listed.intentReads[0]!.response, exact, withBodies]) {
            expect(response.currentDeclaration).toEqual({ declarationDigestSha256: declaration.manifestDigestSha256 });
            expect(response.machineDeclarations).toEqual(identities);
        }
        expect(withBodies.declarationBodies).toEqual([{ declarationDigestSha256: declaration.manifestDigestSha256, manifest }]);
        // A digest the plugin row does not hold is not resolved from another row.
        const unknown = await service.readIntent({ accountId: ACCOUNT_ID,
            input: { pluginId: PLUGIN_ID, declarationDigests: [`sha256:${'b'.repeat(64)}`] } });
        expect(unknown.declarationBodies).toEqual([]);
    });

    it('lists canonical intent projections including hosted archives, machine-only plugins and deleted known intents', async () => {
        await seedAccountAndMachine();
        const service = operations();
        const fixture = createHostedReleaseFixture({ version: RELEASE.version, ordinal: 1 });
        await publishHostedRelease(service, fixture);
        await selectHostedRelease(service, fixture, null);
        await hostReleaseArchives(service, fixture);
        const machineOnlyPluginId = 'com.acme.machine-only';
        const removedPluginId = 'com.acme.removed';
        const invalidPluginId = 'com.acme.invalid';
        // A malformed stored intent must not prevent healthy declarations from hydrating.
        await db.accountPluginIntent.create({ data: { accountId: ACCOUNT_ID, pluginId: invalidPluginId,
            desiredVersion: null, enabled: false, offlineUiHosting: 'disabled', writableCollections: {} } });
        await service.reportMaterializations({ accountId: ACCOUNT_ID, publisherMachineId: MACHINE_ID,
            input: { expectedRevision: null, snapshot: {
                serverIdentityId: SERVER_IDENTITY_ID, machineId: MACHINE_ID,
                materializations: [{
                    serverIdentityId: SERVER_IDENTITY_ID, machineId: MACHINE_ID,
                    materializationId: 'machine-only-install', pluginId: machineOnlyPluginId,
                    version: RELEASE.version, sourceClass: 'localPath', portableRelease: false,
                    uiArtifacts: [], enabled: true, trustState: 'trusted', observedAt: 1,
                }],
            } } });

        const listed = await service.listIntentIds({ accountId: ACCOUNT_ID,
            input: { knownPluginIds: [machineOnlyPluginId, removedPluginId, removedPluginId] } });
        expect(listed.pluginIds).toEqual([PLUGIN_ID, invalidPluginId].sort());
        expect(listed.failedPluginIds).toEqual([invalidPluginId]);
        expect(listed.intentReads).toEqual(await Promise.all([PLUGIN_ID, machineOnlyPluginId, removedPluginId]
            .sort().map(async pluginId => ({ pluginId,
                response: await service.readIntent({ accountId: ACCOUNT_ID, input: { pluginId } }),
            }))));
        expect(listed.intentReads.find(entry => entry.pluginId === PLUGIN_ID)?.response).toMatchObject({
            release: fixture.facts,
            uiArtifacts: [expect.objectContaining({ accountArtifactId: fixture.uiArtifactId })],
            packageAssets: [expect.objectContaining({ artifactId: fixture.packageArtifactId })],
        });
        expect(listed.intentReads.find(entry => entry.pluginId === removedPluginId)?.response.intent).toBeNull();
        const withoutDeclarations = await service.listIntentIds({ accountId: ACCOUNT_ID,
            input: { knownPluginIds: [machineOnlyPluginId, removedPluginId], omitDeclarations: true } });
        expect(withoutDeclarations.intentReads.map(entry => entry.pluginId)).toEqual(listed.intentReads.map(entry => entry.pluginId));
        for (const entry of withoutDeclarations.intentReads) {
            expect(entry.response).not.toHaveProperty('currentDeclaration');
            expect(entry.response).not.toHaveProperty('machineDeclarations');
            const { currentDeclaration: _full, machineDeclarations: _machines, ...kept } = listed.intentReads.find(other => other.pluginId === entry.pluginId)!.response;
            expect(entry.response).toEqual(kept);
            const exactWithoutDeclarations = await service.readIntent({ accountId: ACCOUNT_ID,
                input: { pluginId: entry.pluginId, omitDeclarations: true } });
            expect(exactWithoutDeclarations).toEqual(kept);
        }
        // Exercise Fastify's real route and its default operations owner, not
        // the operation stub used by the separate route admission unit tests.
        await withAuthenticatedTestApp(registerPluginAvailabilityRoutes, async app => {
            const response = await app.inject({
                method: 'POST',
                url: PluginAvailabilityActionHttpPathsV1['account.plugins.availability.intents.list'],
                headers: { 'x-test-user-id': ACCOUNT_ID },
                payload: { knownPluginIds: [machineOnlyPluginId, removedPluginId] },
            });
            expect(response.statusCode, response.body).toBe(200);
            const overHttp = PluginAvailabilityIntentsListActionOutputV1Schema.parse(response.json());
            expect(overHttp.pluginIds).toEqual(listed.pluginIds);
            expect(overHttp.failedPluginIds).toEqual(listed.failedPluginIds);
            expect(overHttp.intentReads.map(entry => entry.pluginId)).toEqual(listed.intentReads.map(entry => entry.pluginId));
            expect(overHttp.intentReads.find(entry => entry.pluginId === PLUGIN_ID)?.response).toMatchObject({
                release: fixture.facts,
                uiArtifacts: [expect.objectContaining({ accountArtifactId: fixture.uiArtifactId })],
                packageAssets: [expect.objectContaining({ artifactId: fixture.packageArtifactId })],
            });
            expect(overHttp.intentReads.find(entry => entry.pluginId === removedPluginId)?.response.intent).toBeNull();
        });
    });

    it('reads the complete Account transition inventory without exposing retained plugin archives to ordinary APIs', async () => {
        await seedAccountAndMachine();
        const service = operations();
        const fixture = createHostedReleaseFixture({ version: '1.2.3', ordinal: 1 });
        await publishHostedRelease(service, fixture);
        await selectHostedRelease(service, fixture, null);
        await hostReleaseArchives(service, fixture);
        // Account transition includes protected archives even when hosting is no longer selected.
        await db.accountPluginIntent.updateMany({ where: { accountId: ACCOUNT_ID }, data: { enabled: false } });
        await db.artifactRevision.create({ data: { artifactId: fixture.uiArtifactId, bodyVersion: 1,
            body: Buffer.from(fixture.uiArtifact.body, 'base64') } });
        const ordinary = Array.from({ length: 501 }, (_, index) => ({ id: `ordinary-${String(index).padStart(4, '0')}`,
            accountId: ACCOUNT_ID, header: Buffer.from(encodePlainArtifactStoredContent({ title: 'Document' }), 'base64'),
            body: Buffer.from(encodePlainArtifactStoredContent({ body: 'Content' }), 'base64'),
            dataEncryptionKey: Buffer.from(ARTIFACT_PLAIN_DATA_KEY_MARKER, 'base64') }));
        await db.artifact.createMany({ data: ordinary });
        await withAuthenticatedTestApp(artifactsRoutes, async app => {
            const headers = { 'x-test-user-id': ACCOUNT_ID };
            const first = await app.inject({ method: 'GET', url: '/v1/account/encryption/artifacts?limit=500', headers });
            expect(first.statusCode, first.body).toBe(200);
            const page = first.json();
            expect(page.items).toHaveLength(500);
            expect(page.items.find((row: { id: string }) => row.id === fixture.uiArtifactId))
                .toMatchObject({ ownership: { kind: 'pluginUi', pluginId: PLUGIN_ID }, dataKeyPurpose: 'plugin-archive', revisions: [{ bodyVersion: 1 }] });
            expect(page.items.find((row: { id: string }) => row.id === fixture.packageArtifactId))
                .toMatchObject({ ownership: { kind: 'packageAsset', pluginId: PLUGIN_ID }, dataKeyPurpose: 'plugin-archive' });
            const last = await app.inject({ method: 'GET', url: `/v1/account/encryption/artifacts?limit=500&afterId=${encodeURIComponent(page.nextCursor)}`, headers });
            expect(last.statusCode, last.body).toBe(200);
            expect(last.json()).toMatchObject({ nextCursor: null });
            expect(last.json().items).toHaveLength(3);
            const listed = await app.inject({ method: 'GET', url: '/v1/artifacts?limit=500', headers });
            expect(listed.statusCode).toBe(200);
            expect(listed.json().every((row: { id: string }) => row.id.startsWith('ordinary-'))).toBe(true);
            expect((await app.inject({ method: 'GET', url: `/v1/artifacts/${fixture.uiArtifactId}`, headers })).statusCode).toBe(404);
            // Corrupt qualified linkage fails the migration read before returning any content.
            await db.accountPluginUiArtifact.updateMany({ where: { artifactId: fixture.uiArtifactId }, data: { artifactDigest: `sha256:${'f'.repeat(64)}` } });
            expect((await app.inject({ method: 'GET', url: '/v1/account/encryption/artifacts', headers })).statusCode).toBe(503);
        });
    });

    async function seedCurrentPlainHostedArchives() {
        harness.resetEnv({
            HAPPIER_FEATURE_PLUGINS_UI_ARTIFACT_HOSTING__ENABLED: "1",
            HAPPIER_FEATURE_PLUGINS_UI_ARTIFACT_HOSTING__MAX_ARTIFACT_BYTES: "1048576",
            HAPPIER_FEATURE_PLUGINS_UI_ARTIFACT_HOSTING__MAX_ACCOUNT_BYTES: "4194304",
        });
        await seedAccountAndMachine();
        const service = createPluginAvailabilityOperations();
        const fixture = createHostedReleaseFixture({ version: RELEASE.version, ordinal: 1 });
        await publishHostedRelease(service, fixture);
        await selectHostedRelease(service, fixture, null);
        await hostReleaseArchives(service, fixture);
        return { service, fixture };
    }

    it.each(["ui", "packageAsset"] as const)(
        "rejoins a current plain %s archive without a stored-content declaration",
        async (kind) => {
            const { service, fixture } = await seedCurrentPlainHostedArchives();
            const artifactId = "00000000-0000-4000-8000-000000000099";
            const result = kind === "ui"
                ? await service.publishUiArtifact({
                    accountId: ACCOUNT_ID,
                    input: {
                        release: fixture.ref,
                        slot: fixture.slot,
                        accountArtifactId: artifactId,
                        artifact: fixture.uiArtifact,
                    },
                })
                : await service.publishPackageAsset({
                    accountId: ACCOUNT_ID,
                    input: {
                        release: fixture.ref,
                        artifactId,
                        artifact: fixture.packageArtifact,
                    },
                });
            expect(result).toMatchObject({
                outcome: "rejoined",
                link: kind === "ui"
                    ? { accountArtifactId: fixture.uiArtifactId }
                    : { artifactId: fixture.packageArtifactId },
            });
            await expect(db.artifact.findUnique({ where: { id: artifactId } })).resolves.toBeNull();
            await expect(db.artifact.count({ where: { accountId: ACCOUNT_ID } })).resolves.toBe(2);
        },
    );

    it.each(["ui", "packageAsset"] as const)(
        "reads a current plain %s archive without a declaration while preserving Account and mode admission",
        async (kind) => {
            const { service, fixture } = await seedCurrentPlainHostedArchives();
            const path = PluginAvailabilityActionHttpPathsV1[kind === "ui"
                ? "account.plugins.availability.uiArtifact.read"
                : "account.plugins.availability.packageAsset.read"];
            const payload = kind === "ui"
                ? {
                    release: fixture.ref,
                    contributionId: fixture.slot.contributionId,
                    artifactId: fixture.slot.artifactId,
                    tier: fixture.slot.tier,
                    platform: fixture.slot.platform,
                }
                : { release: fixture.ref };
            await withAuthenticatedTestApp(
                (app) => registerPluginAvailabilityRoutes(app, { operations: service }),
                async (app) => {
                    const read = (accountId: string) => app.inject({
                        method: "POST",
                        url: path,
                        headers: { "x-test-user-id": accountId },
                        payload,
                    });
                    const current = await read(ACCOUNT_ID);
                    expect(current.statusCode, current.body).toBe(200);
                    expect(current.json()).toMatchObject({
                        artifact: kind === "ui" ? fixture.uiArtifact : fixture.packageArtifact,
                    });
                    const foreignAccount = await db.account.create({
                        data: { encryptionMode: "plain" },
                        select: { id: true },
                    });
                    const foreign = await read(foreignAccount.id);
                    expect(foreign.statusCode).toBe(404);
                    await db.account.update({
                        where: { id: ACCOUNT_ID },
                        data: { ...createSignedAccountContentBinding(), encryptionMode: "e2ee" },
                    });
                    const wrongMode = await read(ACCOUNT_ID);
                    expect(wrongMode.statusCode).toBe(400);
                    expect(wrongMode.json()).toEqual({
                        error: kind === "ui"
                            ? "plugin_ui_artifact_invalid_content"
                            : "plugin_package_asset_invalid_content",
                    });
                },
            );
        },
    );

    it("uses the operator-owned hosting capability when no test override is supplied", async () => {
        await seedAccountAndMachine();
        const defaultOperations = createPluginAvailabilityOperations({
            resolveServerIdentityId: async () => SERVER_IDENTITY_ID,
        });

        await expect(defaultOperations.readIntent({
            accountId: ACCOUNT_ID,
            input: { pluginId: PLUGIN_ID },
        })).resolves.toMatchObject({ hostingCapability: { enabled: false } });

        harness.resetEnv({
            HAPPIER_FEATURE_PLUGINS_UI_ARTIFACT_HOSTING__ENABLED: "1",
            HAPPIER_FEATURE_PLUGINS_UI_ARTIFACT_HOSTING__MAX_ARTIFACT_BYTES: "1024",
            HAPPIER_FEATURE_PLUGINS_UI_ARTIFACT_HOSTING__MAX_ACCOUNT_BYTES: "4096",
        });
        const configuredOperations = createPluginAvailabilityOperations({
            resolveServerIdentityId: async () => SERVER_IDENTITY_ID,
        });

        await expect(configuredOperations.readIntent({
            accountId: ACCOUNT_ID,
            input: { pluginId: PLUGIN_ID },
        })).resolves.toMatchObject({
            hostingCapability: {
                enabled: true,
                maxArtifactBytes: 1024,
                maxAccountBytes: 4096,
            },
        });
    });

    it("binds one pluginId@version to immutable verified facts and rejects a same-version conflict", async () => {
        await seedAccountAndMachine();
        const service = operations();

        await expect(service.publishRelease({
            accountId: ACCOUNT_ID,
            input: { facts: releaseFacts(), sourceClass: "registryPackage" },
        })).resolves.toMatchObject({ outcome: "created", facts: { ref: RELEASE } });
        await expect(service.publishRelease({
            accountId: ACCOUNT_ID,
            input: { facts: releaseFacts(), sourceClass: "versionedArchive" },
        })).resolves.toMatchObject({ outcome: "rejoined", facts: { ref: RELEASE } });
        await expect(service.publishRelease({
            accountId: ACCOUNT_ID,
            input: {
                facts: releaseFacts({ archiveDigestSha256: `sha256:${"c".repeat(64)}` }),
                sourceClass: "registryPackage",
            },
        })).rejects.toMatchObject({
            code: "plugin_release_content_conflict",
        });
        await expect(db.accountPluginRelease.count({ where: { accountId: ACCOUNT_ID } })).resolves.toBe(1);
    });

    it("rejoins the same archive after the UI-slot producer adds its verified graph", async () => {
        await seedAccountAndMachine();
        const { historicalFacts, currentFacts, archiveBase64 } = historicalUiGraphPublication;
        const digest = computePluginUiArtifactSha256DigestV1(new Uint8Array(Buffer.from(archiveBase64, "base64")));
        expect(historicalFacts.archiveDigestSha256).toBe(digest);
        expect(currentFacts.archiveDigestSha256).toBe(digest);

        // The historical CLI's actual captured output is retained as its server
        // persisted it, before the verified graph was added by 6b7a6252.
        await db.accountPluginRelease.create({ data: {
            accountId: ACCOUNT_ID,
            pluginId: historicalFacts.ref.pluginId,
            version: historicalFacts.ref.version,
            archiveDigestSha256: historicalFacts.archiveDigestSha256,
            normalizedManifest: historicalFacts.normalizedManifest,
            collectionContracts: historicalFacts.collectionContracts,
            uiSlots: historicalFacts.uiSlots,
            packageAssetArchive: historicalFacts.packageAssetArchive,
        } });

        // A current publisher emits the canonical manifest shape; its graph is
        // what the historical publisher lacked.
        const manifest = readStoredPluginManifestV2(currentFacts.normalizedManifest, currentFacts.ref.pluginId);
        const enrichedFacts = { ...currentFacts, normalizedManifest: manifest };
        const graphs = () => db.accountPluginRelease.findFirstOrThrow({
            where: { accountId: ACCOUNT_ID, pluginId: currentFacts.ref.pluginId },
            select: { uiSlots: true },
        }).then(row => (row.uiSlots as readonly { artifactGraph?: unknown }[]).map(slot => slot.artifactGraph));
        const expectedGraphs = currentFacts.uiSlots.map(slot => slot.artifactGraph);
        expect(expectedGraphs.every(Boolean)).toBe(true);

        await expect(operations().publishRelease({
            accountId: ACCOUNT_ID,
            input: { facts: enrichedFacts, sourceClass: "versionedArchive" },
        })).resolves.toMatchObject({ outcome: "rejoined", facts: { ref: currentFacts.ref } });
        await expect(graphs()).resolves.toEqual(expectedGraphs);

        // A later publish from the older CLI rejoins and never strips the graph.
        await expect(operations().publishRelease({
            accountId: ACCOUNT_ID,
            input: { facts: { ...enrichedFacts, uiSlots: historicalFacts.uiSlots }, sourceClass: "versionedArchive" },
        })).resolves.toMatchObject({ outcome: "rejoined" });
        await expect(graphs()).resolves.toEqual(expectedGraphs);

        // A declared manifest difference on the same archive stays a conflict.
        await expect(operations().publishRelease({
            accountId: ACCOUNT_ID,
            input: { facts: { ...enrichedFacts, normalizedManifest: { ...manifest, displayName: "Other" } }, sourceClass: "versionedArchive" },
        })).rejects.toMatchObject({ code: "plugin_release_content_conflict" });

        // A contradictory graph for the same slot is a real conflict.
        await expect(operations().publishRelease({
            accountId: ACCOUNT_ID,
            input: { facts: { ...enrichedFacts, uiSlots: currentFacts.uiSlots.map(slot => ({
                ...slot, artifactGraph: { ...slot.artifactGraph, builtWith: { bundler: "esbuild", version: "0.0.1" } },
            })) }, sourceClass: "versionedArchive" },
        })).rejects.toMatchObject({ code: "plugin_release_content_conflict" });
        await expect(graphs()).resolves.toEqual(expectedGraphs);
    });

    it("reads exact immutable facts for an unselected release with the current Availability cursor", async () => {
        await seedAccountAndMachine();
        const service = operations();
        const target = { pluginId: PLUGIN_ID, version: "2.0.0" } as const;
        const facts = releaseFacts({
            ref: target,
            archiveDigestSha256: `sha256:${"d".repeat(64)}`,
            normalizedManifest: {
                ...releaseFacts().normalizedManifest,
                version: target.version,
            },
        });

        await service.publishRelease({
            accountId: ACCOUNT_ID,
            input: { facts, sourceClass: "versionedArchive" },
        });
        await expect(db.accountPluginIntent.count({ where: { accountId: ACCOUNT_ID } })).resolves.toBe(0);

        const account = await db.account.findUnique({
            where: { id: ACCOUNT_ID },
            select: { seq: true },
        });
        if (!account) throw new Error("Expected seeded Account");

        const expected = PluginAvailabilityReleaseReadActionOutputV1Schema.parse({
            availabilityCursor: account.seq,
            facts,
        });
        await expect(service.readRelease({
            accountId: ACCOUNT_ID,
            input: { release: target },
        })).resolves.toEqual(expected);
        await expect(service.readRelease({
            accountId: ACCOUNT_ID,
            input: { release: { pluginId: PLUGIN_ID, version: "9.9.9" } },
        })).rejects.toMatchObject({ code: "plugin_release_not_found" });
    });

    it("materializes immutable Data contracts from the admitted manifest before Availability stores its refs", async () => {
        await seedAccountAndMachine();
        const collection = {
            id: "tasks",
            schemaVersion: 1,
            rowIdField: "id",
            schema: {
                type: "object",
                properties: {
                    id: { type: "string", maxLength: 256 },
                    status: { type: "string", enum: ["closed", "open"] },
                },
                required: ["id", "status"],
                additionalProperties: false,
            },
            serverReadable: ["status"],
            indexes: [{ id: "by-status", fields: [{ field: "status", direction: "asc" }] }],
            uiQueries: [{
                id: "open",
                indexId: "by-status",
                parameters: {
                    status: { kind: "string", maxUtf8Bytes: 16, enum: ["closed", "open"] },
                },
                prefix: [{ kind: "parameter", parameterId: "status" }],
                order: "asc",
                pageSize: 20,
                projectedFields: ["status"],
            }],
            relations: [],
        } as const;
        const normalizedManifest = {
            ...releaseFacts().normalizedManifest,
            contributes: { accountCollections: [collection] },
        };
        const collectionContracts = normalizePluginAccountCollectionContractsV1({
            pluginId: PLUGIN_ID,
            contributions: [PluginAccountCollectionContributionV1Schema.parse(collection)],
        }).map(({ pluginId, collectionId, schemaVersion, contractDigest }) => ({
            pluginId,
            collectionId,
            schemaVersion,
            contractDigest,
        }));

        const facts = releaseFacts({ normalizedManifest, collectionContracts });
        const parse = vi.spyOn(PluginManifestV2Schema, "parse");
        let manifestReadmissions = 0;
        try {
            await expect(operations().publishRelease({
                accountId: ACCOUNT_ID,
                input: { facts, sourceClass: "registryPackage" },
            })).resolves.toMatchObject({ outcome: "created" });
            manifestReadmissions = parse.mock.calls.length;
        } finally { parse.mockRestore(); }
        await expect(db.pluginCollectionContract.findFirst({
            where: {
                pluginId: PLUGIN_ID,
                collectionId: "tasks",
                schemaVersion: 1,
                contractDigest: collectionContracts[0]!.contractDigest,
            },
            select: {
                normalizedSchema: true,
                privacyProjection: true,
            },
        })).resolves.toMatchObject({
            normalizedSchema: expect.objectContaining({ type: "object" }),
            privacyProjection: expect.objectContaining({
                rowIdField: "id",
                uiQueries: [expect.objectContaining({ id: "open" })],
            }),
        });
        expect(manifestReadmissions).toBe(0);
    });

    it("keeps an intent unset until Data confirms the selected release writer contracts, then uses its exact revision CAS", async () => {
        await seedAccountAndMachine();
        const collection = {
            id: "tasks",
            schemaVersion: 1,
            rowIdField: "id",
            schema: {
                type: "object",
                properties: {
                    id: { type: "string", maxLength: 256 },
                    status: { type: "string", enum: ["closed", "open"] },
                },
                required: ["id", "status"],
                additionalProperties: false,
            },
            serverReadable: ["status"],
            indexes: [{ id: "by-status", fields: [{ field: "status", direction: "asc" }] }],
            relations: [],
        } as const;
        const normalizedManifest = {
            ...releaseFacts().normalizedManifest,
            contributes: { accountCollections: [collection] },
        };
        const collectionContracts = normalizePluginAccountCollectionContractsV1({
            pluginId: PLUGIN_ID,
            contributions: [PluginAccountCollectionContributionV1Schema.parse(collection)],
        }).map(({ pluginId, collectionId, schemaVersion, contractDigest }) => ({
            pluginId,
            collectionId,
            schemaVersion,
            contractDigest,
        }));
        const service = operations();

        await service.publishRelease({
            accountId: ACCOUNT_ID,
            input: {
                facts: releaseFacts({ normalizedManifest, collectionContracts }),
                sourceClass: "registryPackage",
            },
        });
        const contract = await db.pluginCollectionContract.findFirstOrThrow({
            where: {
                pluginId: PLUGIN_ID,
                collectionId: "tasks",
                schemaVersion: 1,
                contractDigest: collectionContracts[0]!.contractDigest,
            },
            select: { id: true },
        });
        await db.pluginCollectionRow.create({
            data: {
                accountId: ACCOUNT_ID,
                pluginId: PLUGIN_ID,
                collectionId: "tasks",
                rowId: "existing-task",
                schemaVersion: 1,
                revision: 1,
                contractId: contract.id,
                contractDigest: collectionContracts[0]!.contractDigest,
                contentEnvelope: { t: "plain", v: {} },
            },
        });

        const input = {
            pluginId: PLUGIN_ID,
            desiredVersion: RELEASE.version,
            enabled: true,
            offlineUiHosting: "disabled" as const,
            writableCollections: collectionContracts,
            expectedRevision: null,
        };
        await expect(service.setIntent({ accountId: ACCOUNT_ID, input }))
            .rejects.toMatchObject({
                code: "plugin_intent_writable_collections_not_ready",
            });
        await expect(db.accountPluginIntent.count({
            where: { accountId: ACCOUNT_ID, pluginId: PLUGIN_ID },
        })).resolves.toBe(0);

        await db.pluginCollectionIndexState.create({
            data: {
                accountId: ACCOUNT_ID,
                pluginId: PLUGIN_ID,
                collectionId: "tasks",
                indexId: "by-status",
                contractId: contract.id,
                contractDigest: collectionContracts[0]!.contractDigest,
                buildState: "ready",
                indexedThroughRevision: 1,
            },
        });
        await expect(service.setIntent({ accountId: ACCOUNT_ID, input }))
            .resolves.toMatchObject({
                intent: {
                    pluginId: PLUGIN_ID,
                    desiredVersion: RELEASE.version,
                    writableCollections: collectionContracts,
                    revision: "0",
                },
            });
        await expect(service.setIntent({
            accountId: ACCOUNT_ID,
            input: { ...input, enabled: false },
        })).rejects.toMatchObject({ code: "plugin_intent_revision_conflict" });
        await expect(service.setIntent({
            accountId: ACCOUNT_ID,
            input: { ...input, enabled: false, expectedRevision: "0" },
        })).resolves.toMatchObject({
            intent: { enabled: false, revision: "1" },
        });

        // An identical body is a rejoin: no revision, Account.seq or change hint.
        const readSeq = async () => (await db.account.findUniqueOrThrow({
            where: { id: ACCOUNT_ID },
            select: { seq: true },
        })).seq;
        const seqBefore = await readSeq();
        const changesBefore = await db.accountChange.count({ where: { accountId: ACCOUNT_ID } });
        await expect(service.setIntent({
            accountId: ACCOUNT_ID,
            input: { ...input, enabled: false, expectedRevision: "1" },
        })).resolves.toMatchObject({
            intent: { enabled: false, revision: "1" },
        });
        await expect(readSeq()).resolves.toBe(seqBefore);
        await expect(db.accountChange.count({ where: { accountId: ACCOUNT_ID } }))
            .resolves.toBe(changesBefore);
    });

    it("refuses a partial candidate and promotes a complete one, whichever build staged its copies", async () => {
        await seedAccountAndMachine();
        const sourceCollection = {
            id: "tasks",
            schemaVersion: 1,
            rowIdField: "id",
            schema: {
                type: "object",
                properties: {
                    id: { type: "string", maxLength: 256 },
                    status: { type: "string", enum: ["closed", "open"] },
                },
                required: ["id", "status"],
                additionalProperties: false,
            },
            serverReadable: ["id", "status"],
            indexes: [{ id: "by-status", fields: [{ field: "status", direction: "asc" }] }],
            relations: [],
        } as const;
        const targetCollection = {
            ...sourceCollection,
            schemaVersion: 2,
            schema: {
                type: "object" as const,
                properties: {
                    ...sourceCollection.schema.properties,
                    title: { type: "string", maxLength: 256 },
                },
                required: ["id", "status", "title"],
                additionalProperties: false,
            },
            serverReadable: ["id", "status", "title"],
            readableSchemaVersions: [1],
            migrations: [{
                id: "upgrade-tasks-v1-to-v2",
                fromSchemaVersion: 1,
                toSchemaVersion: 2,
            }],
        } as const;
        const sourceManifest = {
            ...releaseFacts().normalizedManifest,
            version: RELEASE.version,
            contributes: { accountCollections: [sourceCollection] },
        };
        const targetRelease = { pluginId: PLUGIN_ID, version: "2.0.0" } as const;
        const targetManifest = {
            ...sourceManifest,
            version: targetRelease.version,
            contributes: { accountCollections: [targetCollection] },
        };
        const sourceContracts = normalizePluginAccountCollectionContractsV1({
            pluginId: PLUGIN_ID,
            contributions: [PluginAccountCollectionContributionV1Schema.parse(sourceCollection)],
        }).map(({ pluginId, collectionId, schemaVersion, contractDigest }) => ({
            pluginId,
            collectionId,
            schemaVersion,
            contractDigest,
        }));
        const targetContracts = normalizePluginAccountCollectionContractsV1({
            pluginId: PLUGIN_ID,
            contributions: [PluginAccountCollectionContributionV1Schema.parse(targetCollection)],
        }).map(({ pluginId, collectionId, schemaVersion, contractDigest }) => ({
            pluginId,
            collectionId,
            schemaVersion,
            contractDigest,
        }));
        const source = sourceContracts[0];
        const target = targetContracts[0];
        if (!source || !target) throw new Error("Expected source and target collection contracts.");
        const service = operations();
        await service.publishRelease({
            accountId: ACCOUNT_ID,
            input: {
                facts: releaseFacts({ normalizedManifest: sourceManifest, collectionContracts: sourceContracts }),
                sourceClass: "registryPackage",
            },
        });
        await service.publishRelease({
            accountId: ACCOUNT_ID,
            input: {
                facts: releaseFacts({
                    ref: targetRelease,
                    archiveDigestSha256: `sha256:${"b".repeat(64)}`,
                    normalizedManifest: targetManifest,
                    collectionContracts: targetContracts,
                }),
                sourceClass: "registryPackage",
            },
        });
        await service.setIntent({
            accountId: ACCOUNT_ID,
            input: {
                pluginId: PLUGIN_ID,
                desiredVersion: RELEASE.version,
                enabled: true,
                offlineUiHosting: "disabled",
                writableCollections: sourceContracts,
                expectedRevision: null,
            },
        });
        const sourceContract = await db.pluginCollectionContract.findFirstOrThrow({
            where: {
                pluginId: PLUGIN_ID,
                collectionId: "tasks",
                schemaVersion: source.schemaVersion,
                contractDigest: source.contractDigest,
            },
            select: { id: true },
        });
        const sourceRows = await Promise.all(["task-a", "task-b"].map(async (rowId) => {
            const row = await db.pluginCollectionRow.create({
                data: {
                    accountId: ACCOUNT_ID,
                    pluginId: PLUGIN_ID,
                    collectionId: "tasks",
                    rowId,
                    schemaVersion: source.schemaVersion,
                    revision: 1,
                    contractId: sourceContract.id,
                    contractDigest: source.contractDigest,
                    contentEnvelope: { t: "plain", v: {} },
                },
                select: { id: true, rowId: true },
            });
            await db.pluginCollectionProjection.createMany({
                data: [
                    { fieldId: "id", typedEncodedValue: JSON.stringify(rowId) },
                    { fieldId: "status", typedEncodedValue: JSON.stringify("open") },
                ].map((projection) => ({
                    ...projection,
                    rowDbId: row.id,
                    accountId: ACCOUNT_ID,
                    pluginId: PLUGIN_ID,
                    collectionId: "tasks",
                    rowId,
                    rowRevision: 1,
                })),
            });
            return row;
        }));
        const binding = {
            source,
            target,
            candidate: { releaseVersion: targetRelease.version, artifactDigest: `sha256:${"a".repeat(64)}` },
        } as const;
        await stagePluginCollectionCandidatePreparation({
            accountId: ACCOUNT_ID,
            request: {
                binding,
                items: [{
                    source: { rowId: sourceRows[0]!.rowId, revision: 1 },
                    target: {
                        content: { t: "plain", v: {} },
                        projection: { id: sourceRows[0]!.rowId, status: "open", title: "A" },
                    },
                }],
            },
        });

        // A stale caller must lose to Availability's currentness contract
        // before Data evaluates whether this incomplete candidate is ready.
        await expect(service.setIntent({
            accountId: ACCOUNT_ID,
            input: {
                pluginId: PLUGIN_ID,
                desiredVersion: targetRelease.version,
                enabled: true,
                offlineUiHosting: "disabled",
                writableCollections: targetContracts,
                expectedRevision: "1",
            },
        })).rejects.toMatchObject({ code: "plugin_intent_revision_conflict" });

        await expect(service.setIntent({
            accountId: ACCOUNT_ID,
            input: {
                pluginId: PLUGIN_ID,
                desiredVersion: targetRelease.version,
                enabled: true,
                offlineUiHosting: "disabled",
                writableCollections: targetContracts,
                expectedRevision: "0",
            },
        })).rejects.toMatchObject({ code: "plugin_intent_writable_collections_not_ready" });
        await expect(db.pluginCollectionRow.findMany({
            where: { accountId: ACCOUNT_ID },
            orderBy: { rowId: "asc" },
            select: { rowId: true, schemaVersion: true, revision: true, contractDigest: true },
        })).resolves.toEqual([
            { rowId: "task-a", schemaVersion: 1, revision: 1, contractDigest: source.contractDigest },
            { rowId: "task-b", schemaVersion: 1, revision: 1, contractDigest: source.contractDigest },
        ]);

        await stagePluginCollectionCandidatePreparation({
            accountId: ACCOUNT_ID,
            request: {
                binding,
                items: [{
                    source: { rowId: sourceRows[1]!.rowId, revision: 1 },
                    target: {
                        content: { t: "plain", v: {} },
                        projection: { id: sourceRows[1]!.rowId, status: "open", title: "B" },
                    },
                }],
            },
        });
        const replacedBinding = {
            ...binding,
            candidate: { ...binding.candidate, artifactDigest: `sha256:${"b".repeat(64)}` },
        } as const;
        for (const row of sourceRows) {
            await stagePluginCollectionCandidatePreparation({
                accountId: ACCOUNT_ID,
                request: {
                    binding: replacedBinding,
                    items: [{
                        source: { rowId: row.rowId, revision: 1 },
                        target: {
                            content: { t: "plain", v: {} },
                            projection: {
                                id: row.rowId,
                                status: "open",
                                title: row.rowId === "task-a" ? "A replacement" : "B replacement",
                            },
                        },
                    }],
                },
            });
        }
        // Another build of the same layout shares these copies: the first one of each row is kept.
        await expect(service.setIntent({
            accountId: ACCOUNT_ID,
            input: {
                pluginId: PLUGIN_ID,
                desiredVersion: targetRelease.version,
                enabled: true,
                offlineUiHosting: "disabled",
                writableCollections: targetContracts,
                expectedRevision: "0",
            },
        })).resolves.toMatchObject({
            intent: { desiredVersion: targetRelease.version, writableCollections: targetContracts, revision: "1" },
        });
        await expect(db.pluginCollectionRow.findMany({
            where: { accountId: ACCOUNT_ID },
            orderBy: { rowId: "asc" },
            select: { rowId: true, schemaVersion: true, revision: true, contractDigest: true, projections: {
                orderBy: { fieldId: "asc" },
                select: { fieldId: true, typedEncodedValue: true, rowRevision: true },
            } },
        })).resolves.toEqual([
            {
                rowId: "task-a",
                schemaVersion: 2,
                revision: 2,
                contractDigest: target.contractDigest,
                projections: [
                    { fieldId: "id", typedEncodedValue: "\"task-a\"", rowRevision: 2 },
                    { fieldId: "status", typedEncodedValue: "\"open\"", rowRevision: 2 },
                    { fieldId: "title", typedEncodedValue: "\"A\"", rowRevision: 2 },
                ],
            },
            {
                rowId: "task-b",
                schemaVersion: 2,
                revision: 2,
                contractDigest: target.contractDigest,
                projections: [
                    { fieldId: "id", typedEncodedValue: "\"task-b\"", rowRevision: 2 },
                    { fieldId: "status", typedEncodedValue: "\"open\"", rowRevision: 2 },
                    { fieldId: "title", typedEncodedValue: "\"B\"", rowRevision: 2 },
                ],
            },
        ]);
        await expect(db.pluginCollectionCandidatePreparationStage.count({
            where: { accountId: ACCOUNT_ID },
        })).resolves.toBe(0);
    });

    it.each(["plain", "e2ee"] as const)(
        "lists every Account intent identity, including release-less ones, in sorted order without fabricating a machine materialization for a %s Account",
        async (encryptionMode) => {
            await seedAccountAndMachine({ encryptionMode });
            const service = operations();
            await service.publishRelease({
                accountId: ACCOUNT_ID,
                input: { facts: releaseFacts(), sourceClass: "registryPackage" },
            });
            await service.publishRelease({
                accountId: ACCOUNT_ID,
                input: {
                    facts: releaseFacts({
                        ref: DISABLED_RELEASE,
                        normalizedManifest: {
                            ...releaseFacts().normalizedManifest,
                            id: DISABLED_PLUGIN_ID,
                        },
                    }),
                    sourceClass: "registryPackage",
                },
            });
            await service.setIntent({
                accountId: ACCOUNT_ID,
                input: {
                    pluginId: PLUGIN_ID,
                    desiredVersion: RELEASE.version,
                    enabled: true,
                    offlineUiHosting: "disabled",
                    writableCollections: [],
                    expectedRevision: null,
                },
            });
            await service.setIntent({
                accountId: ACCOUNT_ID,
                input: {
                    pluginId: DISABLED_PLUGIN_ID,
                    desiredVersion: DISABLED_RELEASE.version,
                    enabled: false,
                    offlineUiHosting: "disabled",
                    writableCollections: [],
                    expectedRevision: null,
                },
            });
            await service.setIntent({
                accountId: ACCOUNT_ID,
                input: {
                    pluginId: "com.acme.unselected",
                    desiredVersion: null,
                    enabled: false,
                    offlineUiHosting: "disabled",
                    writableCollections: [],
                    expectedRevision: null,
                },
            });

            const discovery = await service.listIntentIds({
                accountId: ACCOUNT_ID,
                input: {},
            });
            const materializations = await service.readMaterializations({
                accountId: ACCOUNT_ID,
                input: {},
            });
            const account = await db.account.findUniqueOrThrow({
                where: { id: ACCOUNT_ID },
                select: { seq: true },
            });

            expect(discovery).toEqual({
                availabilityCursor: account.seq,
                pluginIds: [DISABLED_PLUGIN_ID, PLUGIN_ID, "com.acme.unselected"],
                intentReads: await Promise.all([DISABLED_PLUGIN_ID, PLUGIN_ID, "com.acme.unselected"].map(async (pluginId) => ({
                    pluginId,
                    response: await service.readIntent({ accountId: ACCOUNT_ID, input: { pluginId } }),
                }))),
                failedPluginIds: [],
            });
            expect(materializations.snapshots).toEqual([]);
        },
    );

    describe("release-less Collection writer claims", () => {
        it("validates each HTTP claim once at the operation owner and still rejects malformed ingress", async () => {
            await seedAccountAndMachine();
            const parse = vi.spyOn(PluginAvailabilityCollectionWritersClaimActionInputV1Schema, "parse");
            const safeParse = vi.spyOn(PluginAvailabilityCollectionWritersClaimActionInputV1Schema, "safeParse");
            try {
                await withAuthenticatedTestApp(registerPluginAvailabilityRoutes, async app => {
                    const headers = { "x-test-user-id": ACCOUNT_ID };
                    const url = PluginAvailabilityActionHttpPathsV1["account.plugins.availability.collectionWriters.claim"];
                    for (let i = 0; i < 2; i++) {
                        parse.mockClear(); safeParse.mockClear();
                        const response = await app.inject({ method: "POST", url, headers,
                            payload: { manifest: claimManifest([]) } });
                        expect(response.statusCode, response.body).toBe(200);
                        expect(response.json()).toMatchObject({ intent: { pluginId: PLUGIN_ID, desiredVersion: null } });
                        expect(parse.mock.calls.length + safeParse.mock.calls.length).toBe(1);
                    }
                    parse.mockClear(); safeParse.mockClear();
                    const rejected = await app.inject({ method: "POST", url, headers,
                        payload: { manifest: { ...claimManifest([]), version: 7 } } });
                    expect(rejected.statusCode).toBe(400);
                    expect(rejected.json()).toEqual({ error: "plugin_availability_invalid_request" });
                    expect(parse.mock.calls.length + safeParse.mock.calls.length).toBe(1);
                });
            } finally { parse.mockRestore(); safeParse.mockRestore(); }
        });

        it("admits a signed startup batch, keeps per-plugin receipts, and refuses a changed signature", async () => {
            await seedAccountAndMachine();
            const installationId = "machine-installation-availability";
            const keyPair = installationKeyPairFixture();
            await db.machine.update({ where: { id: MACHINE_ID }, data: { installationMlDsa65PublicKey: new Uint8Array(keyPair.publicKey) } });
            const publisher = { machineId: MACHINE_ID, installationId, keyPair };
            const path = PLUGIN_AVAILABILITY_COLLECTION_WRITERS_CLAIM_BATCH_HTTP_PATH_V1;
            const manifest = PluginManifestV2Schema.parse(claimManifest([CLAIMED_TASKS_V1]));
            const missingId = 'com.acme.unpublished-writer';
            const missing = { pluginId: missingId, manifestDigestSha256: `sha256:${"f".repeat(64)}` };
            const pending = { claims: [{ manifest }, missing] };
            await withAuthenticatedTestApp(registerPluginAvailabilityRoutes, async app => {
                const send = (payload: unknown, signed = payload) => app.inject({ method: "POST", url: path, payload,
                    headers: { "x-test-user-id": ACCOUNT_ID, [PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1]:
                        createSignedPluginInstallationPublisherHeader({ ...publisher, path, body: signed }) } });
                const bad = await send({ claims: [{ manifest }] }, pending);
                expect(bad.statusCode, bad.body).toBe(403);
                const digestManifest = vi.spyOn(manifestDigest, 'computePluginManifestDigestV2');
                try {
                    const fresh = await send(pending);
                    expect(fresh.statusCode, fresh.body).toBe(200);
                    expect(fresh.json()).toEqual({ results: [{ pluginId: PLUGIN_ID }, { pluginId: missingId, error: 'plugin_declaration_not_found' }] });
                    expect(digestManifest).not.toHaveBeenCalled();
                    const normalized = await send({ claims: [{ manifest: { ...manifest, version: ` ${manifest.version} ` } }] });
                    expect(normalized.statusCode, normalized.body).toBe(200);
                    expect(digestManifest).toHaveBeenCalledTimes(1);
                } finally {
                    digestManifest.mockRestore();
                }
                const held = await operations().readIntent({ accountId: ACCOUNT_ID, input: { pluginId: PLUGIN_ID } });
                expect(held.intent?.writableCollections).toEqual([claimedRef(CLAIMED_TASKS_V1)]);
                expect(held.machineDeclarations?.[0]).toMatchObject({ machineId: MACHINE_ID, machineInstallationId: installationId });
                const digest = held.machineDeclarations?.[0]?.declaration.declarationDigestSha256;
                expect(digest).toBe(manifestDigest.computePluginManifestDigestV2(manifest));
                const rejoin = await send({ claims: [{ pluginId: PLUGIN_ID, manifestDigestSha256: digest }] });
                expect(rejoin.statusCode, rejoin.body).toBe(200);
                expect(rejoin.json()).toEqual({ results: [{ pluginId: PLUGIN_ID }] });
                const duplicate = await send({ claims: [{ manifest }, { pluginId: PLUGIN_ID, manifestDigestSha256: digest }] });
                expect(duplicate.statusCode, duplicate.body).toBe(400);
            });
        });

        it("publishes the first signed bundled declarations from a freshly enrolled daemon despite an incompatible peer", async () => {
            await seedAccountAndMachine();
            const installationId = "machine-installation-availability";
            const keyPair = installationKeyPairFixture();
            await db.machine.update({ where: { id: MACHINE_ID }, data: { installationMlDsa65PublicKey: new Uint8Array(keyPair.publicKey) } });
            const cliRoot = new URL("../../../../../cli/", import.meta.url);
            const manifests = new Map(["machine-services", "machine-vercel", "machine-railway", "triage"].map(name => {
                const locator = { manifestRelativePath: `assets/bundled-plugin-manifests/${name}.json` };
                const result = ingestBundledPluginManifest(locator, readBundledPluginManifest(locator, fileURLToPath(cliRoot)));
                if (!result.ok) throw new Error(`Bundled declaration failed admission: ${name}`);
                return [result.manifest.id, result.manifest] as const;
            }));
            const newer = { ...manifests.get("happier.machine.railway")!,
                // A newer daemon can publish a field this Home's closed manifest schema has never seen.
                newerDeclarationField: true };
            manifests.set(newer.id, newer);
            await withAuthenticatedTestApp(registerPluginAvailabilityRoutes, async app => {
                const responses: Array<{ status: number; data: unknown }> = [];
                const wireBytes: number[] = [];
                const host = createAccountPluginDataStorageHost({
                    contracts: [],
                    readCredentials: async () => ({ token: "fresh-daemon", encryption: null }),
                    isCurrentAccount: () => true,
                    resolveAccountScopeKey: () => ACCOUNT_ID,
                    resolveBaseUrl: () => "http://fresh-daemon.test",
                    resolveReleaseLessDeclaration: pluginId => manifests.get(pluginId) ?? null,
                    http: {
                        get: async () => { throw new Error("Unexpected startup GET"); },
                        post: async (url, body) => {
                            const path = new URL(url).pathname;
                            wireBytes.push(Buffer.byteLength(body));
                            const payload: unknown = JSON.parse(body);
                            const decoded = unpackCollectionWriterClaimBodyV1(payload, {
                                batch: true, bodyLimit: SERVER_HTTP_REQUEST_MAX_BODY_UTF8_BYTES_V1, utf8Bytes: Buffer.byteLength,
                            });
                            if ("error" in decoded) throw new Error(`Invalid test claim: ${decoded.error}`);
                            const signature = createSignedPluginInstallationPublisherHeader({
                                machineId: MACHINE_ID, installationId, keyPair, path, body: decoded.body,
                            });
                            const response = await app.inject({ method: "POST", url: path, payload: body,
                                headers: { "content-type": "application/json", "x-test-user-id": ACCOUNT_ID,
                                    [PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1]: signature } });
                            const result = { status: response.statusCode, data: response.json() };
                            responses.push(result);
                            return { ...result, headers: response.headers };
                        },
                    },
                });
                const bindings = [...manifests.keys()].map(pluginId => ({
                    pluginId, occurrenceId: "fresh-daemon", signal: new AbortController().signal,
                    isOccurrenceCurrent: () => true,
                }));
                await host.claimReleaseLessDeclarations(bindings);
                expect(wireBytes).toHaveLength(2);
                const [digestResponse, publicationResponse] = responses;
                expect(digestResponse).toEqual({ status: 200, data: { results: [...manifests.keys()].map(pluginId =>
                    ({ pluginId, error: "plugin_declaration_not_found" })) } });
                expect(publicationResponse).toEqual({ status: 200, data: { results: [
                    { pluginId: "happier.machine.services" },
                    { pluginId: "happier.machine.vercel" },
                    { pluginId: newer.id, error: "plugin_availability_invalid_request" },
                    { pluginId: "happier.triage" },
                ] } });
                const refused = await operations().readIntent({ accountId: ACCOUNT_ID, input: { pluginId: newer.id } });
                expect(refused.intent).toBeNull();
                for (const pluginId of [...manifests.keys()].filter(pluginId => pluginId !== newer.id)) {
                    const read = await operations().readIntent({ accountId: ACCOUNT_ID, input: { pluginId } });
                    expect(read.intent).toMatchObject({ pluginId, desiredVersion: null });
                    expect(read.machineDeclarations).toEqual([expect.objectContaining({ machineId: MACHINE_ID,
                        machineInstallationId: installationId })]);
                }
                const expandedBytes = Buffer.byteLength(JSON.stringify({ claims: [...manifests.values()].map(manifest => ({ manifest })) }));
                console.info("SIGNED_COLLECTION_WRITER_CLAIM_WIRE", JSON.stringify({ requests: wireBytes.length, wireBytes, expandedBytes }));
                expect(wireBytes[1]).toBeLessThan(expandedBytes);
            }, { bodyLimit: SERVER_HTTP_REQUEST_MAX_BODY_UTF8_BYTES_V1 });
        });

        const CLAIMED_TASKS_V1 = {
            id: "tasks",
            schemaVersion: 1,
            rowIdField: "id",
            schema: {
                type: "object",
                properties: {
                    id: { type: "string", maxLength: 256 },
                    status: { type: "string", enum: ["closed", "open"] },
                    privateNote: { type: "string", maxLength: 256 },
                },
                required: ["id", "status"],
                additionalProperties: false,
            },
            serverReadable: ["status"],
            indexes: [{ id: "by-status", fields: [{ field: "status", direction: "asc" }] }],
            relations: [],
        } as const;
        const CLAIMED_TASKS_V2 = {
            ...CLAIMED_TASKS_V1,
            schemaVersion: 2,
            readableSchemaVersions: [1, 2],
            migrations: [{ id: "tasks-v1-to-v2", fromSchemaVersion: 1, toSchemaVersion: 2 }],
            // A projected addition needs the callback/stage path, not the
            // compatible-schema identity adoption shortcut.
            serverReadable: ["status", "title"],
            schema: {
                ...CLAIMED_TASKS_V1.schema,
                properties: {
                    ...CLAIMED_TASKS_V1.schema.properties,
                    title: { type: "string", maxLength: 256 },
                },
            },
        } as const;

        function claimedRef(collection: unknown) {
            const [contract] = normalizePluginAccountCollectionContractsV1({
                pluginId: PLUGIN_ID,
                contributions: [PluginAccountCollectionContributionV1Schema.parse(collection)],
            });
            return {
                pluginId: contract!.pluginId,
                collectionId: contract!.collectionId,
                schemaVersion: contract!.schemaVersion,
                contractDigest: contract!.contractDigest,
            };
        }

        function claimManifest(accountCollections: readonly unknown[], version: string = RELEASE.version) {
            return {
                ...releaseFacts().normalizedManifest,
                version,
                contributes: { accountCollections },
            };
        }

        async function readAccountSeq(accountId = ACCOUNT_ID) {
            return (await db.account.findUniqueOrThrow({
                where: { id: accountId },
                select: { seq: true },
            })).seq;
        }

        it("creates a release-less writer pointer that Data admits and Availability discovery lists", async () => {
            await seedAccountAndMachine();
            const service = operations();

            await expect(service.claimCollectionWriters({
                accountId: ACCOUNT_ID,
                input: { manifest: claimManifest([CLAIMED_TASKS_V1]) },
            })).resolves.toEqual({
                intent: {
                    pluginId: PLUGIN_ID,
                    desiredVersion: null,
                    enabled: true,
                    offlineUiHosting: "disabled",
                    writableCollections: [claimedRef(CLAIMED_TASKS_V1)],
                    revision: "0",
                },
            });
            await expect(db.pluginCollectionIndexState.findMany({
                where: { accountId: ACCOUNT_ID, pluginId: PLUGIN_ID },
                select: { indexId: true, buildState: true },
            })).resolves.toEqual([{ indexId: "by-status", buildState: "ready" }]);
            await expect(readCurrentPluginCollectionContract({
                accountId: ACCOUNT_ID,
                request: { ref: claimedRef(CLAIMED_TASKS_V1) },
            })).resolves.toMatchObject({ access: "writable" });
            await expect(service.listIntentIds({ accountId: ACCOUNT_ID, input: {} }))
                .resolves.toMatchObject({ pluginIds: [PLUGIN_ID] });
        });

        it("enables built-in saved lists on an account with no computer", async () => {
            await db.account.create({ data: { id: ACCOUNT_ID, encryptionMode: "plain" } });
            const cliRoot = new URL("../../../../../cli/", import.meta.url);
            const locator = { manifestRelativePath: "assets/bundled-plugin-manifests/telemetry.json" };
            const declaration = ingestBundledPluginManifest(locator, readBundledPluginManifest(locator, fileURLToPath(cliRoot)));
            if (!declaration.ok) throw new Error("Bundled Telemetry declaration failed admission");
            const pluginId = declaration.manifest.id;
            const refs = normalizePluginAccountCollectionContractsV1({
                pluginId,
                contributions: declaration.manifest.contributes.accountCollections,
            }).map(({ pluginId, collectionId, schemaVersion, contractDigest }) => ({ pluginId, collectionId, schemaVersion, contractDigest }));
            const issues = refs.find(ref => ref.collectionId === "exception-issues");
            if (!issues) throw new Error("Bundled Telemetry no longer declares exception-issues");

            const secondAccountId = `${ACCOUNT_ID}-second`;
            await db.account.create({ data: { id: secondAccountId, encryptionMode: "plain" } });
            await withAuthenticatedTestApp(registerPluginAvailabilityRoutes, async app => {
                const enable = (writableCollections: typeof refs, accountId = ACCOUNT_ID, selectedPluginId = pluginId,
                    expectedRevision: string | null = null) => app.inject({
                    method: "POST",
                    url: PluginAvailabilityActionHttpPathsV1["account.plugins.availability.intent.set"],
                    headers: { "x-test-user-id": accountId },
                    payload: { pluginId: selectedPluginId, desiredVersion: null, enabled: true, offlineUiHosting: "disabled",
                        expectedRevision, writableCollections },
                });
                const forged = await enable([{ ...issues, collectionId: "another-list" }]);
                expect(forged.statusCode, forged.body).toBe(400);
                const privatePlugin = await enable([claimedRef(CLAIMED_TASKS_V1)], ACCOUNT_ID, PLUGIN_ID);
                expect(privatePlugin.statusCode, privatePlugin.body).toBe(400);
                const enabled = await enable(refs);
                expect(enabled.statusCode, enabled.body).toBe(200);
                expect(enabled.json()).toMatchObject({ intent: { pluginId, enabled: true, writableCollections: refs } });
                const homeSelected = await enable([], secondAccountId);
                expect(homeSelected.statusCode, homeSelected.body).toBe(200);
                expect(homeSelected.json()).toMatchObject({ intent: { pluginId, enabled: true, writableCollections: refs } });
                const { intent: homeIntent } = PluginAvailabilityIntentSetActionOutputV1Schema.parse(homeSelected.json());
                const replayed = await enable([], secondAccountId, pluginId, homeIntent.revision);
                expect(replayed.statusCode, replayed.body).toBe(200);
                expect(replayed.json()).toEqual(homeSelected.json());
            });
            await expect(readCurrentPluginCollectionContract({
                accountId: ACCOUNT_ID, request: { ref: issues, omitContract: true },
            })).resolves.toEqual({ access: "writable" });

            const newerCollection = declaration.manifest.contributes.accountCollections.find(collection => collection.id === issues.collectionId);
            if (!newerCollection) throw new Error("Bundled Telemetry has no exception-issues contribution");
            const newerVersion = { ...newerCollection, schemaVersion: issues.schemaVersion + 1 };
            const machineManifest = { ...declaration.manifest, version: "1.0.0",
                contributes: { ...declaration.manifest.contributes, accountCollections: [newerVersion] } };
            const publisher = { machineId: MACHINE_ID, installationId: "machine-installation-availability", keyPair: installationKeyPairFixture() };
            await db.machine.create({ data: { id: publisher.machineId, accountId: ACCOUNT_ID, metadata: "{}",
                installationId: publisher.installationId, installationMlDsa65PublicKey: new Uint8Array(publisher.keyPair.publicKey) } });
            const path = PLUGIN_AVAILABILITY_COLLECTION_WRITERS_CLAIM_BATCH_HTTP_PATH_V1;
            const body = { claims: [{ manifest: machineManifest }] };
            await withAuthenticatedTestApp(registerPluginAvailabilityRoutes, async app => {
                const claimed = await app.inject({ method: "POST", url: path, payload: body, headers: {
                    "x-test-user-id": ACCOUNT_ID, [PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1]:
                        createSignedPluginInstallationPublisherHeader({ ...publisher, path, body }),
                } });
                expect(claimed.statusCode, claimed.body).toBe(200);
                expect(claimed.json()).toEqual({ results: [{ pluginId }] });
            });
            const service = operations();
            const { intent } = await service.readIntent({ accountId: ACCOUNT_ID, input: { pluginId } });
            if (!intent) throw new Error("Availability returned no intent after the Machine claim");
            expect(intent.writableCollections).toContainEqual(expect.objectContaining({ collectionId: issues.collectionId, schemaVersion: newerVersion.schemaVersion }));
            await expect(service.setIntent({ accountId: ACCOUNT_ID, input: {
                pluginId, desiredVersion: null, enabled: true, offlineUiHosting: "disabled", expectedRevision: intent.revision,
                writableCollections: intent.writableCollections,
            } })).resolves.toEqual({ intent });
        });

        it("withdraws and restores a release-less plugin while preserving its claimed collection contracts", async () => {
            await seedAccountAndMachine();
            const service = operations();
            const { intent } = await service.claimCollectionWriters({
                accountId: ACCOUNT_ID,
                input: { manifest: claimManifest([CLAIMED_TASKS_V1]) },
            });
            expect(intent.writableCollections).toEqual([claimedRef(CLAIMED_TASKS_V1)]);
            await withAuthenticatedTestApp(app => registerPluginAvailabilityRoutes(app, { operations: service }), async app => {
                const setIntent = (enabled: boolean, expectedRevision: string, writableCollections = intent.writableCollections) =>
                    app.inject({
                        method: "POST",
                        url: PluginAvailabilityActionHttpPathsV1["account.plugins.availability.intent.set"],
                        headers: { "x-test-user-id": ACCOUNT_ID },
                        payload: { pluginId: PLUGIN_ID, desiredVersion: null, offlineUiHosting: "disabled",
                            enabled, expectedRevision, writableCollections },
                    });

                const disabled = await setIntent(false, intent.revision);
                expect(disabled.json()).toMatchObject({ intent: { ...intent, enabled: false, revision: "1" } });
                expect(disabled.statusCode).toBe(200);
                const afterDisable = await readAccountSeq();
                const repeat = await setIntent(false, "1");
                expect(repeat.json()).toEqual(disabled.json());
                expect(await readAccountSeq()).toBe(afterDisable);

                const dropped = await setIntent(true, "1", []);
                expect(dropped.statusCode).toBe(400);
                expect(dropped.json()).toEqual({ error: "plugin_release_collection_contract_mismatch" });
                expect(await readAccountSeq()).toBe(afterDisable);

                const enabled = await setIntent(true, "1");
                expect(enabled.statusCode).toBe(200);
                expect(enabled.json()).toMatchObject({ intent: { ...intent, revision: "2" } });
            });
            await expect(readCurrentPluginCollectionContract({
                accountId: ACCOUNT_ID,
                request: { ref: claimedRef(CLAIMED_TASKS_V1) },
            })).resolves.toMatchObject({ access: "writable" });
        });

        it.each([1, 32, 33])("promotes a populated release-less Collection from V%i at a lower plugin version", async (sourceVersion) => {
            await seedAccountAndMachine();
            const service = operations();
            const versionHistory = (schemaVersion: number) => ({
                schemaVersion,
                readableSchemaVersions: Array.from({ length: schemaVersion - 1 }, (_, index) => index + 1),
                migrations: Array.from({ length: schemaVersion - 1 }, (_, index) => ({
                    id: `tasks-v${index + 1}-to-v${index + 2}`,
                    fromSchemaVersion: index + 1,
                    toSchemaVersion: index + 2,
                })),
            });
            const sourceDeclaration = { ...CLAIMED_TASKS_V1, ...versionHistory(sourceVersion) };
            const targetDeclaration = { ...CLAIMED_TASKS_V2, ...versionHistory(sourceVersion + 1) };
            const targetManifest = claimManifest([targetDeclaration], "1.2.2");
            await service.claimCollectionWriters({
                accountId: ACCOUNT_ID,
                input: { manifest: claimManifest([sourceDeclaration]) },
            });
            const source = claimedRef(sourceDeclaration);
            const firstTargetAccount = "account-first-target-writer";
            await db.account.create({ data: { id: firstTargetAccount, encryptionMode: "plain" } });
            await withAuthenticatedTestApp(registerPluginAvailabilityRoutes, async app => {
                const claimTarget = (accountId: string, prepare?: true) => app.inject({
                    method: "POST",
                    url: PluginAvailabilityActionHttpPathsV1["account.plugins.availability.collectionWriters.claim"],
                    headers: { "x-test-user-id": accountId },
                    payload: { manifest: targetManifest, prepare },
                });

                // A different Account has already materialized the global target
                // while this Account still has the old writer and old rows.
                const firstTarget = await claimTarget(firstTargetAccount);
                expect(firstTarget.statusCode, firstTarget.body).toBe(200);
                const target = claimedRef(targetDeclaration);
                expect(PluginAvailabilityCollectionWritersClaimActionOutputV1Schema.parse(firstTarget.json())
                    .intent.writableCollections).toEqual([target]);
                const contract = await db.pluginCollectionContract.findFirstOrThrow({
                    where: { pluginId: PLUGIN_ID, collectionId: source.collectionId, contractDigest: source.contractDigest },
                    select: { id: true },
                });
                const retained = await db.pluginCollectionRow.create({
                    data: {
                        accountId: ACCOUNT_ID, pluginId: PLUGIN_ID, collectionId: source.collectionId,
                        rowId: "retained-task", schemaVersion: source.schemaVersion, revision: 1,
                        contractId: contract.id, contractDigest: source.contractDigest,
                        contentEnvelope: { t: "plain", v: { privateNote: "retained private bytes" } },
                    },
                });
                await db.pluginCollectionProjection.createMany({
                    data: [
                        { fieldId: "status", typedEncodedValue: JSON.stringify("open") },
                    ].map((projection) => ({
                        ...projection, rowDbId: retained.id, accountId: ACCOUNT_ID, pluginId: PLUGIN_ID,
                        collectionId: source.collectionId, rowId: retained.rowId, rowRevision: retained.revision,
                    })),
                });

                await expect(service.claimCollectionWriters({
                    accountId: ACCOUNT_ID,
                    input: { manifest: targetManifest },
                })).rejects.toMatchObject({ code: "plugin_intent_writable_collections_not_ready" });
                await expect(db.pluginCollectionRow.findUnique({ where: { id: retained.id } })).resolves.toEqual(retained);
                await expect(service.readIntent({ accountId: ACCOUNT_ID, input: { pluginId: PLUGIN_ID } }))
                    .resolves.toMatchObject({ intent: { writableCollections: [source], revision: "0" } });
                await expect(readCurrentPluginCollectionContract({ accountId: ACCOUNT_ID, request: { ref: source } }))
                    .resolves.toMatchObject({ access: "writable" });

                const prepared = await claimTarget(ACCOUNT_ID, true);
                expect(prepared.statusCode, prepared.body).toBe(200);
                const preparation = PluginAvailabilityCollectionWritersClaimActionOutputV1Schema.parse(prepared.json());
                expect(preparation.intent.writableCollections).toEqual([source]);
                const binding = preparation.preparation![0]!.binding;
                await expect(pagePluginCollectionCandidatePreparationSource({
                    accountId: ACCOUNT_ID,
                    request: { binding: { ...binding, candidate: { ...binding.candidate, artifactDigest: `sha256:${"f".repeat(64)}` } }, limit: 50 },
                })).rejects.toMatchObject({ code: "collection_candidate_preparation_contract_mismatch" });
                const page = await pagePluginCollectionCandidatePreparationSource({
                    accountId: ACCOUNT_ID, request: { binding, limit: 50 },
                });
                expect(page.rows).toHaveLength(1);
                await stagePluginCollectionCandidatePreparation({
                    accountId: ACCOUNT_ID,
                    request: {
                        binding,
                        items: [{
                            source: { rowId: retained.rowId, revision: retained.revision },
                            target: {
                                content: retained.contentEnvelope,
                                projection: { status: "open", title: null },
                            },
                        }],
                    },
                });
                await expect(readCurrentPluginCollectionContract({ accountId: ACCOUNT_ID, request: { ref: source } }))
                    .resolves.toMatchObject({ access: "writable" });
                // An old writer can still commit during preparation. Promotion must
                // refuse the obsolete stage atomically, then accept a fresh retry.
                await db.pluginCollectionRow.update({ where: { id: retained.id }, data: { revision: 2 } });
                await db.pluginCollectionProjection.updateMany({ where: { rowDbId: retained.id }, data: { rowRevision: 2 } });
                await expect(service.claimCollectionWriters({ accountId: ACCOUNT_ID, input: { manifest: targetManifest } }))
                    .rejects.toMatchObject({ code: "plugin_intent_writable_collections_not_ready" });
                await expect(service.readIntent({ accountId: ACCOUNT_ID, input: { pluginId: PLUGIN_ID } }))
                    .resolves.toMatchObject({ intent: { writableCollections: [source], revision: "0" } });
                await retirePluginCollectionCandidatePreparation({ accountId: ACCOUNT_ID, request: { binding } });
                await stagePluginCollectionCandidatePreparation({
                    accountId: ACCOUNT_ID,
                    request: { binding, items: [{ source: { rowId: retained.rowId, revision: 2 }, target: { content: retained.contentEnvelope, projection: { status: "open", title: null } } }] },
                });
                const published = await claimTarget(ACCOUNT_ID);
                expect(published.statusCode, published.body).toBe(200);
                expect(PluginAvailabilityCollectionWritersClaimActionOutputV1Schema.parse(published.json()).intent)
                    .toMatchObject({ writableCollections: [target], revision: "1" });
                const promoted = await db.pluginCollectionRow.findUniqueOrThrow({ where: { id: retained.id } });
                expect(promoted).toMatchObject({ rowId: retained.rowId, schemaVersion: target.schemaVersion,
                    contractDigest: target.contractDigest, contentEnvelope: retained.contentEnvelope });
                await expect(readCurrentPluginCollectionContract({
                    accountId: ACCOUNT_ID, request: { ref: target },
                })).resolves.toMatchObject({ access: "writable" });
                await expect(db.pluginCollectionCandidatePreparationStage.count({ where: { accountId: ACCOUNT_ID } }))
                    .resolves.toBe(0);
            });
        });

        it("returns a typed writer claim refusal for an inconsistent global Collection contract", async () => {
            await seedAccountAndMachine();
            const manifest = claimManifest([CLAIMED_TASKS_V1]);
            await withAuthenticatedTestApp(registerPluginAvailabilityRoutes, async app => {
                const claim = (accountId: string) => app.inject({
                    method: "POST",
                    url: PluginAvailabilityActionHttpPathsV1["account.plugins.availability.collectionWriters.claim"],
                    headers: { "x-test-user-id": accountId },
                    payload: { manifest },
                });
                const first = await claim(ACCOUNT_ID);
                expect(first.statusCode, first.body).toBe(200);
                const freshAccount = "account-invalid-global-contract";
                await db.account.create({ data: { id: freshAccount, encryptionMode: "plain" } });
                await db.pluginCollectionContract.updateMany({
                    where: { pluginId: PLUGIN_ID, contractDigest: claimedRef(CLAIMED_TASKS_V1).contractDigest },
                    data: { indexes: [] },
                });

                const refused = await claim(freshAccount);
                expect(refused.statusCode, refused.body).toBe(409);
                expect(refused.json()).toEqual({ error: "collection_contract_inconsistent" });
                await expect(db.accountPluginIntent.count({ where: { accountId: freshAccount } })).resolves.toBe(0);
            });
        });

        it("rejoins an identical claim, never lowers a schemaVersion, and refuses an unbumped schema change", async () => {
            await seedAccountAndMachine();
            const service = operations();
            const claim = (collection: unknown, version?: string) => service.claimCollectionWriters({
                accountId: ACCOUNT_ID,
                input: { manifest: claimManifest([collection], version) },
            });

            await claim(CLAIMED_TASKS_V1);
            await expect(claim(CLAIMED_TASKS_V2)).resolves.toMatchObject({
                intent: { writableCollections: [claimedRef(CLAIMED_TASKS_V2)], revision: "1" },
            });
            await expect(readCurrentPluginCollectionContract({
                accountId: ACCOUNT_ID, request: { ref: claimedRef(CLAIMED_TASKS_V2) },
            })).resolves.toMatchObject({ access: "writable" });
            const seqAfterClaim = await readAccountSeq();

            await expect(claim(CLAIMED_TASKS_V2)).resolves.toMatchObject({
                intent: { writableCollections: [claimedRef(CLAIMED_TASKS_V2)], revision: "1" },
            });
            // Writer schema selection stays monotonic; declaration versions do
            // not order claims. A changed declaration advances publication.
            await expect(claim(CLAIMED_TASKS_V1, "1.2.2")).resolves.toMatchObject({
                intent: { writableCollections: [claimedRef(CLAIMED_TASKS_V2)], revision: "2" },
            });
            expect(await readAccountSeq()).toBeGreaterThan(seqAfterClaim);

            await expect(claim({
                ...CLAIMED_TASKS_V2,
                relations: [],
                schema: {
                    ...CLAIMED_TASKS_V2.schema,
                    properties: {
                        ...CLAIMED_TASKS_V2.schema.properties,
                        id: { type: "string", maxLength: 128 },
                    },
                },
            })).rejects.toMatchObject({ code: "plugin_collection_contract_conflict" });
            await expect(service.readIntent({
                accountId: ACCOUNT_ID,
                input: { pluginId: PLUGIN_ID },
            })).resolves.toMatchObject({
                intent: { writableCollections: [claimedRef(CLAIMED_TASKS_V2)], revision: "2" },
            });
        });

        it("adopts a same-version widening with real rows, tolerant retained reads, and exact writer fencing", async () => {
            await seedAccountAndMachine();
            const service = operations();
            const source = { ...CLAIMED_TASKS_V1, schema: { ...CLAIMED_TASKS_V1.schema,
                properties: { ...CLAIMED_TASKS_V1.schema.properties,
                    config: { type: "object", properties: { label: { type: "string" } },
                        required: ["label"], additionalProperties: false },
                },
            } };
            const target = { ...source, schema: { ...source.schema, properties: { ...source.schema.properties,
                config: { ...source.schema.properties.config,
                    properties: { ...source.schema.properties.config.properties, color: { type: "string" } } },
                privateExtra: { type: "string" },
            } } };
            const claim = (collection: unknown) => service.claimCollectionWriters({
                accountId: ACCOUNT_ID, input: { manifest: claimManifest([collection]) },
            });
            await claim(source);
            const sourceRef = claimedRef(source);
            const targetRef = claimedRef(target);
            // The mutation wire uses the closed writer context, not the full ref.
            const writer = (ref: typeof sourceRef) => ({ schemaVersion: ref.schemaVersion, contractDigest: ref.contractDigest });
            const put = (ref: typeof sourceRef, content: unknown, expectedRevision: number | "absent") => mutatePluginCollection({
                accountId: ACCOUNT_ID, authentication: createPresentUserSessionAccessAuthentication(),
                request: { pluginId: PLUGIN_ID, collectionId: "tasks", writerContext: writer(ref),
                    operations: [{ kind: "put", rowId: "retained-task", expectedRevision,
                        ...(expectedRevision === "absent" ? { expectedAbsenceEpoch: 0 } : {}),
                        content: { t: "plain", v: content }, projection: { status: "open" } }],
                },
            });
            const oldContent = { privateNote: "retained", config: { label: "old" } };
            await put(sourceRef, oldContent, "absent");
            const retained = await db.pluginCollectionRow.findFirstOrThrow({ where: { accountId: ACCOUNT_ID, rowId: "retained-task" } });
            await expect(claim(target)).resolves.toMatchObject({ intent: { writableCollections: [targetRef], revision: "1" } });
            const adopted = await db.pluginCollectionRow.findUniqueOrThrow({ where: { id: retained.id } });
            expect(adopted)
                .toMatchObject({ revision: retained.revision, contentEnvelope: retained.contentEnvelope, contractDigest: targetRef.contractDigest });
            expect(adopted.contentEnvelope).toEqual(retained.contentEnvelope);
            const decode = async (ref: typeof sourceRef) => {
                const result = await getPluginCollection({ accountId: ACCOUNT_ID,
                    request: { pluginId: PLUGIN_ID, collectionId: "tasks", rowId: "retained-task", readerContext: ref } });
                const { contract } = await readCurrentPluginCollectionContract({ accountId: ACCOUNT_ID, request: { ref } });
                const schema = createStoredReadSchema(createPluginJsonSchemaZodValueAdapter(contract.schema));
                if (!result.row) throw new Error("Expected retained logical row");
                return decodePluginCollectionLogicalRowV1({ contract, row: result.row, encryptionMode: "plain", material: null,
                    parseStoredLogicalValue: value => {
                        const parsed = schema.safeParse(value);
                        return parsed.success && parsed.data !== null && typeof parsed.data === "object" && !Array.isArray(parsed.data)
                            ? parsed.data : null;
                    } });
            };
            expect(await decode(targetRef)).toEqual({ status: "decoded", rowId: "retained-task", revision: retained.revision,
                value: { id: "retained-task", status: "open", ...oldContent } });
            const newContent = { ...oldContent, config: { label: "new", color: "blue" }, privateExtra: "new private field" };
            await put(targetRef, newContent, retained.revision);
            expect(await decode(sourceRef)).toEqual({ status: "decoded", rowId: "retained-task", revision: retained.revision + 1,
                value: { id: "retained-task", status: "open",
                privateNote: "retained", config: { label: "new" } } });
            await withAuthenticatedTestApp(app => {
                registerPluginAvailabilityRoutes(app);
                pluginDataRoutes(app);
                registerAccountEncryptionRoutes(app);
            }, async app => {
                const requestHeaders = (config?: Readonly<Record<string, unknown>>) => {
                    const supplied = config?.headers;
                    return { "x-test-user-id": ACCOUNT_ID,
                        ...(supplied !== null && typeof supplied === "object"
                            ? Object.fromEntries(Object.entries(supplied).filter((entry): entry is [string, string] => typeof entry[1] === "string"))
                            : {}) };
                };
                const contract = normalizePluginAccountCollectionContractsV1({ pluginId: PLUGIN_ID,
                    contributions: [PluginAccountCollectionContributionV1Schema.parse(source)] })[0]!;
                const host = createAccountPluginDataStorageHost({
                    contracts: [contract], readCredentials: async () => ({ token: "fixture-account-token", encryption: null }),
                    isCurrentAccount: () => true, resolveAccountScopeKey: () => ACCOUNT_ID,
                    resolveBaseUrl: () => "http://collection.test",
                    resolveReleaseLessDeclaration: () => PluginManifestV2Schema.parse(claimManifest([source])),
                    resolveAccountEncryptionCurrentness: async () => {
                        const response = await app.inject({ method: "GET", url: "/v1/account/encryption/currentness",
                            headers: { "x-test-user-id": ACCOUNT_ID } });
                        expect(response.statusCode, response.body).toBe(200);
                        return AccountEncryptionCurrentnessResponseSchema.parse(response.json());
                    },
                    // Only the network boundary is substituted; real handlers,
                    // exact-reader admission, SQLite storage and CLI decode run.
                    http: {
                        get: async (url, config) => {
                            const response = await app.inject({ method: "GET", url: new URL(url).pathname,
                                headers: requestHeaders(config) });
                            return { status: response.statusCode, data: response.json() };
                        },
                        post: async (url, body, config) => {
                            const response = await app.inject({ method: "POST", url: new URL(url).pathname,
                                headers: requestHeaders(config), payload: body });
                            return { status: response.statusCode, data: response.json() };
                        },
                    },
                });
                const account = host.bind({ pluginId: PLUGIN_ID, occurrenceId: "retained-source",
                    signal: new AbortController().signal, isOccurrenceCurrent: () => true });
                if (!account) throw new Error("Expected real CLI Account binding");
                const collection = account.collection({ ...PluginAccountCollectionContributionV1Schema.parse(source), migrations: [] });
                await expect(collection.get("retained-task")).resolves.toEqual({ rowId: "retained-task", revision: retained.revision + 1,
                    value: { id: "retained-task", status: "open", privateNote: "retained", config: { label: "new" } } });
                await expect(collection.put({ id: "retained-task", status: "open", ...oldContent }, { expectedRevision: retained.revision + 1 }))
                    .rejects.toMatchObject({ code: "plugin_collection_contract_conflict" });
            });
            await expect(readCurrentPluginCollectionContract({ accountId: ACCOUNT_ID, request: { ref: sourceRef } }))
                .resolves.toMatchObject({ access: "readOnly" });
            const seq = await readAccountSeq();
            await expect(claim(source)).rejects.toMatchObject({ code: "plugin_collection_contract_conflict" });
            await expect(service.readIntent({ accountId: ACCOUNT_ID, input: { pluginId: PLUGIN_ID } }))
                .resolves.toMatchObject({ intent: { writableCollections: [targetRef], revision: "1" } });
            await expect(readAccountSeq()).resolves.toBe(seq);
            await expect(put(sourceRef, oldContent, retained.revision + 1))
                .rejects.toMatchObject({ code: "collection_writer_contract_unavailable" });
            await expect(claim({ ...target, schema: { ...target.schema, required: [...target.schema.required, "privateExtra"] } }))
                .rejects.toMatchObject({ code: "plugin_collection_contract_conflict" });
            expect(await decode(targetRef)).toMatchObject({ status: "decoded", value: newContent });
        });

        async function measureCollectionPost<T extends Readonly<{ headers: Readonly<Record<string, unknown>> }>>(post: () => PromiseLike<T>) {
            const reads = new Map<string, number>();
            const stop = observeSqliteRequests({ before: ({ model, action }) => {
                if (model && /^(find|count|groupBy|aggregate)/.test(action)) {
                    reads.set(model, (reads.get(model) ?? 0) + 1);
                }
            } });
            try {
                const response = await post();
                const statements = Number(/(?:^|;)sql=(\d+)/.exec(String(response.headers["x-happier-sql-stats"]))?.[1]);
                expect(statements, "real SQLite statements recorded for the HTTP POST").toBeGreaterThan(0);
                return { response, statements, reads: (model: string) => reads.get(model) ?? 0 };
            } finally {
                stop();
            }
        }

        function statusIndexes(count: number) {
            return Array.from({ length: count }, (_, index) => ({
                ...CLAIMED_TASKS_V1.indexes[0],
                id: `by-status-${index}`,
            }));
        }

        it.each([[1, 1], [4, 4]])("bounds readiness reads for a claim with %i collections and %i indexes each", async (collections, indexes) => {
            await seedAccountAndMachine();
            const contributions = Array.from({ length: collections }, (_, index) => ({
                ...CLAIMED_TASKS_V1,
                id: `tasks-${index}`,
                indexes: statusIndexes(indexes),
            }));
            await withAuthenticatedTestApp(app => {
                enableMonitoring(app);
                registerPluginAvailabilityRoutes(app);
            }, async app => {
                const url = PluginAvailabilityActionHttpPathsV1["account.plugins.availability.collectionWriters.claim"];
                const { response, statements, reads } = await measureCollectionPost(() => app.inject({
                    method: "POST", url, headers: { "x-test-user-id": ACCOUNT_ID },
                    payload: { manifest: claimManifest(contributions) },
                }));
                expect(response.statusCode, response.body).toBe(200);
                expect(PluginAvailabilityCollectionWritersClaimActionOutputV1Schema.parse(response.json()).intent.writableCollections)
                    .toEqual(contributions.map(claimedRef));
                expect(await db.pluginCollectionIndexState.count({
                    where: { accountId: ACCOUNT_ID, buildState: "ready", indexedThroughRevision: 0 },
                })).toBe(collections * indexes);
                expect.soft(reads("PluginCollectionContract"), "readiness reuses the materialized contract set").toBe(1);
                expect.soft(reads("PluginCollectionRow"), "the claim uses its row censuses for readiness").toBeLessThanOrEqual(2);
                // Fixed request work plus one insert per new contract and index state.
                expect.soft(statements).toBeLessThanOrEqual(19 + collections + collections * indexes);
                expect.soft(reads("PluginCollectionIndexState"), "readiness reads the index-state set once").toBe(1);
            });
        });

        it.each([1, 4])("re-admits a same-version reference layout with %i indexes through the HTTP claim", async (indexes) => {
            await seedAccountAndMachine();
            const source = { ...CLAIMED_TASKS_V1, indexes: statusIndexes(indexes), schema: { ...CLAIMED_TASKS_V1.schema,
                properties: { ...CLAIMED_TASKS_V1.schema.properties,
                    config: { type: "object", properties: { label: { type: "string" } },
                        required: ["label"], additionalProperties: false },
                },
            } };
            const target = { ...source, schema: { ...source.schema,
                properties: { ...source.schema.properties, config: { $ref: "#/$defs/config" } },
                $defs: { config: source.schema.properties.config },
            } };
            const sourceRef = claimedRef(source);
            const targetRef = claimedRef(target);
            const content = { privateNote: "retained", config: { label: "unchanged" } };
            const put = (ref: typeof sourceRef, expectedRevision: number | "absent") => mutatePluginCollection({
                accountId: ACCOUNT_ID, authentication: createPresentUserSessionAccessAuthentication(),
                request: { pluginId: PLUGIN_ID, collectionId: "tasks",
                    writerContext: { schemaVersion: ref.schemaVersion, contractDigest: ref.contractDigest },
                    operations: [{ kind: "put", rowId: "layout-task", expectedRevision,
                        ...(expectedRevision === "absent" ? { expectedAbsenceEpoch: 0 } : {}),
                        content: { t: "plain", v: content }, projection: { status: "open" } }],
                },
            });
            await withAuthenticatedTestApp(app => {
                enableMonitoring(app);
                registerPluginAvailabilityRoutes(app);
                pluginDataRoutes(app);
            }, async app => {
                const claim = (collection: unknown) => app.inject({ method: "POST",
                    url: PluginAvailabilityActionHttpPathsV1["account.plugins.availability.collectionWriters.claim"],
                    headers: { "x-test-user-id": ACCOUNT_ID }, payload: { manifest: claimManifest([collection]) },
                });
                expect((await claim(source)).statusCode).toBe(200);
                await inTx(tx => materializePluginCollectionContractsFromManifestTx({ tx, manifest: claimManifest([target]) }));
                const materializedTarget = await db.pluginCollectionContract.findFirstOrThrow({ where: targetRef, select: { id: true } });
                await db.pluginCollectionIndexState.createMany({ data: target.indexes.map(index => ({
                    accountId: ACCOUNT_ID, pluginId: PLUGIN_ID, collectionId: targetRef.collectionId, indexId: index.id,
                    contractId: materializedTarget.id, contractDigest: targetRef.contractDigest, buildState: "ready", indexedThroughRevision: 0,
                })) });
                await put(sourceRef, "absent");
                const retained = await db.pluginCollectionRow.findFirstOrThrow({ where: { accountId: ACCOUNT_ID, rowId: "layout-task" } });
                const claimPath = PluginAvailabilityActionHttpPathsV1["account.plugins.availability.collectionWriters.claim"];
                const { response: adopted, statements, reads } = await measureCollectionPost(() => claim(target));
                expect(adopted.statusCode, adopted.body).toBe(200);
                expect(PluginAvailabilityCollectionWritersClaimActionOutputV1Schema.parse(adopted.json()).intent)
                    .toMatchObject({ writableCollections: [targetRef], revision: "1" });
                expect(await db.pluginCollectionRow.findUniqueOrThrow({ where: { id: retained.id } }))
                    .toMatchObject({ revision: retained.revision, contentEnvelope: retained.contentEnvelope, contractDigest: targetRef.contractDigest });
                for (const [ref, access] of [[sourceRef, "readOnly"], [targetRef, "writable"]] as const) {
                    const url = "/v1/plugins/data/contract";
                    const { response, statements } = await measureCollectionPost(() => app.inject({ method: "POST", url,
                        headers: { "x-test-user-id": ACCOUNT_ID,
                            "x-happier-account-stored-content-protocol": String(ACCOUNT_STORED_CONTENT_PLUGIN_DATA_PROTOCOL_VERSION) },
                        payload: { ref } }));
                    expect(response.statusCode, response.body).toBe(200);
                    expect(response.json()).toMatchObject({ access });
                    expect(statements).toBeLessThanOrEqual(6);
                }
                await expect(getPluginCollection({ accountId: ACCOUNT_ID, request: {
                    pluginId: PLUGIN_ID, collectionId: "tasks", rowId: "layout-task", readerContext: targetRef,
                } })).resolves.toMatchObject({ row: { rowId: "layout-task", revision: retained.revision } });
                await expect(put(sourceRef, retained.revision)).rejects.toMatchObject({ code: "collection_writer_contract_unavailable" });
                await expect(put(targetRef, retained.revision)).resolves.toBeDefined();
                const narrowed = await claim({ ...target, schema: { ...target.schema,
                    $defs: { config: { ...source.schema.properties.config, properties: { label: { type: "string", maxLength: 1 } } } },
                } });
                expect(narrowed.statusCode).toBe(409);
                expect(narrowed.json()).toMatchObject({ error: "plugin_collection_contract_conflict" });
                expect.soft(reads("PluginCollectionIndexState"), "source, target, verification and readiness each read one set").toBe(4);
                expect.soft(reads("PluginCollectionIndexEntry"), "target index emptiness is checked as a set").toBe(1);
                // Fixed request work plus one target retirement and source adoption per index.
                expect.soft(statements).toBeLessThanOrEqual(38 + 2 * indexes);
            });
        });

        it("claims the real Triage declaration after its embedded Connected Account schema widens", async () => {
            await seedAccountAndMachine();
            const pluginId = "happier.triage";
            const current = CORPUS_ACCOUNT_COLLECTIONS.map(definition =>
                PluginAccountCollectionContributionV1Schema.parse(projectPluginAccountCollectionDeclaration(definition.id, definition)));
            // Development regression vector from ea442f386c5dd3168c955c24c13113a49ff90d02:
            // packages/plugins/triage/.happier-plugin/plugin.json contributes.accountCollections.
            // These exact v2 declarations match the original golden reconstruction;
            // later schema widenings must not rewrite the incumbent under its pinned digests.
            // This fixture establishes no released-version support obligation.
            const incumbent = historicalTriageCollections.map(collection =>
                PluginAccountCollectionContributionV1Schema.parse(collection));
            const contracts = normalizePluginAccountCollectionContractsV1({ pluginId, contributions: incumbent });
            expect(Object.fromEntries(contracts.map(contract => [contract.collectionId, contract.contractDigest]))).toEqual({
                "source-instances": "fnxQ5XZRR8KaIcNU0L-qljTn1OP9KGakoTJhglng13Q",
                "session-links": "7OxVGO5f3OdmHC6exY-u1nCQY30dPe98CVIogKgcgWI",
                "user-marks": "jiFKXbm8Du4B_p0TMOwv6kehlyNZN0PyZwuwzF1jVmM",
            });
            const manifest = (accountCollections: typeof current) => ({
                ...claimManifest(accountCollections), id: pluginId,
            });
            await withAuthenticatedTestApp(registerPluginAvailabilityRoutes, async app => {
                const claim = (accountCollections: typeof current) => app.inject({
                    method: "POST",
                    url: PluginAvailabilityActionHttpPathsV1["account.plugins.availability.collectionWriters.claim"],
                    headers: { "x-test-user-id": ACCOUNT_ID },
                    payload: { manifest: manifest(accountCollections) },
                });
                const original = await claim(incumbent);
                expect(original.statusCode, original.body).toBe(200);
                const unbumped = current.map(collection => collection.id === "source-instances"
                    ? { ...collection, schemaVersion: 2, readableSchemaVersions: [1, 2], migrations: incumbent[0]!.migrations }
                    : collection);
                const widened = await claim(unbumped);
                expect(widened.statusCode, widened.body).toBe(200);
                expect(PluginAvailabilityCollectionWritersClaimActionOutputV1Schema.parse(widened.json())
                    .intent?.writableCollections.find(ref => ref.collectionId === "source-instances"))
                    .toMatchObject({ schemaVersion: 2 });
                const lagging = await claim(incumbent);
                expect(lagging.statusCode, lagging.body).toBe(409);
                expect(lagging.json()).toMatchObject({ error: "plugin_collection_contract_conflict" });
                const published = await claim(current);
                expect(published.statusCode, published.body).toBe(200);
                const parsed = PluginAvailabilityCollectionWritersClaimActionOutputV1Schema.parse(published.json());
                const currentRefs = normalizePluginAccountCollectionContractsV1({ pluginId, contributions: current })
                    .map(({ pluginId, collectionId, schemaVersion, contractDigest }) => ({ pluginId, collectionId, schemaVersion, contractDigest }));
                expect(parsed.intent?.writableCollections).toEqual(currentRefs);
                const exactRead = await app.inject({
                    method: "POST",
                    url: PluginAvailabilityActionHttpPathsV1["account.plugins.availability.intents.list"],
                    headers: { "x-test-user-id": ACCOUNT_ID },
                    payload: { pluginIds: [pluginId] },
                });
                expect(exactRead.statusCode, exactRead.body).toBe(200);
                const listed = PluginAvailabilityIntentsListActionOutputV1Schema.parse(exactRead.json());
                expect(listed.failedPluginIds).toEqual([]);
                expect(listed.intentReads).toMatchObject([{ pluginId, response: {
                    intent: parsed.intent,
                    release: null,
                    currentDeclaration: { declarationDigestSha256: expect.any(String) },
                } }]);
                const repeated = await claim(current);
                expect(repeated.statusCode, repeated.body).toBe(200);
                expect(PluginAvailabilityCollectionWritersClaimActionOutputV1Schema.parse(repeated.json()).intent).toEqual(parsed.intent);
            });
        });

        it("never overrides a present-user release selection, while the user can select a release over a claim", async () => {
            await seedAccountAndMachine();
            const service = operations();
            const normalizedManifest = {
                ...releaseFacts().normalizedManifest,
                contributes: { accountCollections: [CLAIMED_TASKS_V1] },
            };
            await service.publishRelease({
                accountId: ACCOUNT_ID,
                input: {
                    facts: releaseFacts({
                        normalizedManifest,
                        collectionContracts: [claimedRef(CLAIMED_TASKS_V1)],
                    }),
                    sourceClass: "registryPackage",
                },
            });

            await service.claimCollectionWriters({
                accountId: ACCOUNT_ID,
                input: { manifest: claimManifest([CLAIMED_TASKS_V1]) },
            });
            await expect(service.setIntent({
                accountId: ACCOUNT_ID,
                input: {
                    pluginId: PLUGIN_ID,
                    desiredVersion: RELEASE.version,
                    enabled: true,
                    offlineUiHosting: "disabled",
                    writableCollections: [claimedRef(CLAIMED_TASKS_V1)],
                    expectedRevision: "0",
                },
            })).resolves.toMatchObject({
                intent: { desiredVersion: RELEASE.version, revision: "1" },
            });

            await expect(service.claimCollectionWriters({
                accountId: ACCOUNT_ID,
                input: { manifest: claimManifest([CLAIMED_TASKS_V2]) },
            })).rejects.toMatchObject({ code: "plugin_intent_release_selected" });
            await expect(service.readIntent({
                accountId: ACCOUNT_ID,
                input: { pluginId: PLUGIN_ID },
            })).resolves.toMatchObject({
                intent: {
                    desiredVersion: RELEASE.version,
                    writableCollections: [claimedRef(CLAIMED_TASKS_V1)],
                    revision: "1",
                },
            });
        });

        it("keeps another Account's release from squatting a plugin's Collection identity", async () => {
            await seedAccountAndMachine();
            const squatterAccountId = "account-plugin-availability-squatter";
            await db.account.create({
                data: { id: squatterAccountId, publicKey: null, encryptionMode: "plain" },
            });
            const service = operations();
            const squattingCollection = {
                ...CLAIMED_TASKS_V1,
                schema: {
                    ...CLAIMED_TASKS_V1.schema,
                    properties: {
                        ...CLAIMED_TASKS_V1.schema.properties,
                        id: { type: "string", maxLength: 64 },
                    },
                },
            };
            await service.publishRelease({
                accountId: squatterAccountId,
                input: {
                    facts: releaseFacts({
                        normalizedManifest: {
                            ...releaseFacts().normalizedManifest,
                            contributes: { accountCollections: [squattingCollection] },
                        },
                        collectionContracts: [claimedRef(squattingCollection)],
                    }),
                    sourceClass: "registryPackage",
                },
            });

            await expect(service.claimCollectionWriters({
                accountId: ACCOUNT_ID,
                input: { manifest: claimManifest([CLAIMED_TASKS_V1]) },
            })).resolves.toMatchObject({
                intent: { writableCollections: [claimedRef(CLAIMED_TASKS_V1)] },
            });
        });
    });

    describe("release-less declarations for webhooks and automation Events", () => {
        const DECLARED_VERSION = "2.0.0";
        const MATERIALIZATION_ID = "daemon-selected-materialization";
        const WEBHOOK_LOCAL_ID = "repository-events";
        const EVENT_LOCAL_ID = "repository-event";
        const SOURCE_CONFIG_SCHEMA = { type: "object", additionalProperties: false } as const;
        const BUNDLED_CUSTODY = {
            kind: "bundled_first_party",
            packagedRuntime: { kind: "cli_version_root", versionRootId: "cli-2.0.0" },
        } as const;

        function declaredManifest(version = DECLARED_VERSION, eventTitle = "Repository event") {
            return {
                ...releaseFacts().normalizedManifest,
                version,
                entrypoints: { daemon: "./dist/index.js" },
                contributes: {
                    actions: [{
                        id: "receive-repository-events",
                        title: "Receive repository events",
                        scopes: ["global"],
                        surfaces: ["plugin"],
                        dangerLevel: "safe",
                        execution: { target: "daemon" },
                    }, {
                        id: "setup-repository-source",
                        title: "Set up repository source",
                        scopes: ["global"],
                        surfaces: ["plugin"],
                        dangerLevel: "safe",
                        execution: { target: "daemon" },
                        inputSchema: SOURCE_CONFIG_SCHEMA,
                        resultSchema: createPluginEventAutomationSetupResultV1JsonSchema(1, SOURCE_CONFIG_SCHEMA),
                    }],
                    webhooks: [{
                        id: WEBHOOK_LOCAL_ID,
                        title: "Repository events",
                        verifier: { kind: "github_hmac_sha256_v1", routing: "accountEndpoint" },
                        handlerAction: { localId: "receive-repository-events" },
                    }],
                    events: [{
                        id: EVENT_LOCAL_ID,
                        kind: "event",
                        title: eventTitle,
                        payloadSchema: { type: "object", additionalProperties: false },
                        automation: {
                            v: 1,
                            eligible: true,
                            source: {
                                sourceContractVersion: 1,
                                supportedObservationTransports: ["checkpointedPull"],
                                sourceConfigSchema: SOURCE_CONFIG_SCHEMA,
                                setupActionRef: { pluginId: PLUGIN_ID, localId: "setup-repository-source" },
                            },
                        },
                    }],
                },
            };
        }

        async function seedWebhookCapableMachine() {
            await seedAccountAndMachine();
            await db.machine.update({
                where: { accountId_id: { accountId: ACCOUNT_ID, id: MACHINE_ID } },
                data: {
                    operationProtocolCapabilities: { pluginWebhookClaim: { protocolVersions: [1] } },
                    operationProtocolCapabilitiesRevision: 1,
                },
            });
        }

        async function reportMaterialization(
            service: ReturnType<typeof operations>,
            materialization: Readonly<{
                sourceClass: "bundledFirstParty" | "localPath" | "registryPackage";
                version: string;
                archiveDigestSha256?: string;
            }>,
        ) {
            const portableRelease = materialization.sourceClass === "registryPackage";
            const { pluginMaterializationRevision } = await db.machine.findUniqueOrThrow({
                where: { accountId_id: { accountId: ACCOUNT_ID, id: MACHINE_ID } },
                select: { pluginMaterializationRevision: true },
            });
            await service.reportMaterializations({
                accountId: ACCOUNT_ID,
                publisherMachineId: MACHINE_ID,
                input: {
                    expectedRevision: pluginMaterializationRevision === null
                        ? null
                        : Number(pluginMaterializationRevision),
                    snapshot: {
                        serverIdentityId: SERVER_IDENTITY_ID,
                        machineId: MACHINE_ID,
                        materializations: [{
                            serverIdentityId: SERVER_IDENTITY_ID,
                            machineId: MACHINE_ID,
                            materializationId: MATERIALIZATION_ID,
                            pluginId: PLUGIN_ID,
                            version: materialization.version,
                            sourceClass: materialization.sourceClass,
                            portableRelease,
                            ...(materialization.archiveDigestSha256
                                ? { archiveDigestSha256: materialization.archiveDigestSha256 }
                                : {}),
                            uiArtifacts: [],
                            enabled: true,
                            trustState: "trusted" as const,
                            observedAt: 1_700_000_000_000,
                        }],
                    },
                },
            });
        }

        const TARGET = {
            materialization: { machineId: MACHINE_ID, materializationId: MATERIALIZATION_ID, pluginId: PLUGIN_ID },
            machineInstallationId: "machine-installation-availability",
        } as const;
        const CALLER = {
            pluginId: PLUGIN_ID,
            machineId: MACHINE_ID,
            machineInstallationId: "machine-installation-availability",
            materializationId: MATERIALIZATION_ID,
            sourceCustody: BUNDLED_CUSTODY,
        } as const;

        async function readCurrentness(version: string) {
            return await inTx(async (tx) => {
                const materialization = await resolveCurrentClaimablePluginMachineMaterializationTx({
                    tx,
                    accountId: ACCOUNT_ID,
                    serverIdentityId: SERVER_IDENTITY_ID,
                    machineId: MACHINE_ID,
                    machineInstallationId: TARGET.machineInstallationId,
                    materializationId: MATERIALIZATION_ID,
                    pluginId: PLUGIN_ID,
                    version,
                    requiredMachineOperationCapability: "pluginWebhookClaim",
                });
                const webhook = await resolveCurrentPluginWebhookContributionTxV1({
                    tx,
                    accountId: ACCOUNT_ID,
                    contribution: { pluginId: PLUGIN_ID, localId: WEBHOOK_LOCAL_ID },
                    target: { ...TARGET, pluginVersion: version },
                });
                const claimAuthorities = await resolveCurrentPluginWebhookClaimAuthoritiesTxV1({
                    tx,
                    accountId: ACCOUNT_ID,
                    targets: [{ materializationId: MATERIALIZATION_ID, pluginId: PLUGIN_ID, version,
                        machineId: MACHINE_ID, machineInstallationId: TARGET.machineInstallationId }],
                });
                return { materialization, webhook, claimAuthorities };
            });
        }

        async function readEventCurrentness() {
            return await inTx(async (tx) => {
                const caller = await assertCurrentAutomationEventCallerMaterializationTx({
                    tx,
                    accountId: ACCOUNT_ID,
                    serverIdentityId: SERVER_IDENTITY_ID,
                    caller: CALLER,
                });
                const event = await resolveCurrentAutomationEventContributionTx({
                    tx,
                    accountId: ACCOUNT_ID,
                    pluginId: PLUGIN_ID,
                    version: caller.version,
                    eventLocalId: EVENT_LOCAL_ID,
                    sourceContractVersion: 1,
                    machineId: MACHINE_ID,
                    machineInstallationId: CALLER.machineInstallationId,
                });
                return { caller, event };
            });
        }

        it('uses the verified custodian materialization for an admitted requester Event without moving its physical watcher', async () => {
            await seedWebhookCapableMachine();
            const service = operations();
            await service.claimCollectionWriters({ accountId: ACCOUNT_ID, input: { manifest: declaredManifest() } });
            await reportMaterialization(service, { sourceClass: 'bundledFirstParty', version: DECLARED_VERSION });
            const requesterAccountId = 'requester-event-account';
            await db.account.create({ data: { id: requesterAccountId, publicKey: null, encryptionMode: 'plain' } });
            const read = (caller: typeof CALLER & { materializationAccountId?: string }) => inTx(tx =>
                assertCurrentAutomationEventCallerMaterializationTx({ tx, accountId: requesterAccountId,
                    serverIdentityId: SERVER_IDENTITY_ID, caller }));
            await expect(read({ ...CALLER, materializationAccountId: ACCOUNT_ID })).resolves.toMatchObject({ version: DECLARED_VERSION });
            await expect(read(CALLER)).rejects.toMatchObject({ code: 'caller_materialization_not_current' });
            await expect(read({ ...CALLER, materializationAccountId: requesterAccountId })).rejects.toMatchObject({ code: 'caller_materialization_not_current' });
        });

        it("rejoins digest-only declarations without manifest bytes and requests the full declaration only on a miss", async () => {
            await seedWebhookCapableMachine();
            const publisher = { machineId: MACHINE_ID, installationId: CALLER.machineInstallationId };
            const keyPair = installationKeyPairFixture();
            await db.machine.update({ where: { id: MACHINE_ID }, data: { installationMlDsa65PublicKey: new Uint8Array(keyPair.publicKey) } });
            const full = PluginManifestV2Schema.parse(declaredManifest());
            const digest = createReleaseLessDeclarationV1(full).manifestDigestSha256;
            await withAuthenticatedTestApp(registerPluginAvailabilityRoutes, async app => {
                const path = PluginAvailabilityActionHttpPathsV1['account.plugins.availability.collectionWriters.claim'];
                const claim = (body: unknown, accountId = ACCOUNT_ID) => app.inject({ method: 'POST', url: path, payload: body,
                    headers: { 'x-test-user-id': accountId, [PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1]:
                        createSignedPluginInstallationPublisherHeader({ ...publisher, keyPair, path, body }) } });
                const identity = { pluginId: PLUGIN_ID, manifestDigestSha256: digest };
                const missing = await claim(identity);
                expect(missing.statusCode, missing.body).toBe(404);
                expect(missing.json()).toEqual({ error: 'plugin_declaration_not_found' });
                const validateManifest = vi.spyOn(PluginManifestV2Schema._zod, 'run');
                const originalTransaction = db.$transaction;
                let replayRequested = false;
                // Simulate a rolled-back first write at the database adapter.
                // The real transaction owner and claim admission run both attempts.
                db.$transaction = new Proxy(originalTransaction, { apply(target, receiver, args: unknown[]) {
                    const callback = args[0];
                    if (replayRequested || typeof callback !== 'function') return Reflect.apply(target, receiver, args);
                    return Reflect.apply(target, receiver, [async (tx: Tx) => {
                        await callback(tx);
                        replayRequested = true;
                        throw new TransactionReplayRequiredError('plugin-intent-changed');
                    }, args[1]]);
                } });
                try {
                    const admitted = await claim({ manifest: full });
                    expect(admitted.statusCode, admitted.body).toBe(200);
                    expect(replayRequested).toBe(true);
                    expect(validateManifest).toHaveBeenCalledTimes(1);
                    const revision = admitted.json().intent.revision;
                    for (let restart = 0; restart < 3; restart++) {
                        const response = await claim(identity);
                        expect(response.statusCode, response.body).toBe(200);
                        expect(response.json().intent.revision).toBe(revision);
                    }
                    expect(validateManifest).toHaveBeenCalledTimes(1);
                } finally {
                    db.$transaction = originalTransaction;
                    validateManifest.mockRestore();
                }
                const changed = PluginManifestV2Schema.parse({ ...full, displayName: 'Same-version declaration edit' });
                const changedIdentity = { pluginId: PLUGIN_ID, manifestDigestSha256: createReleaseLessDeclarationV1(changed).manifestDigestSha256 };
                expect((await claim(changedIdentity)).statusCode).toBe(404);
                expect((await claim({ manifest: changed })).statusCode).toBe(200);
                expect((await claim(changedIdentity)).statusCode).toBe(200);
                // Another Account cannot resolve this Account's declaration or borrow its publisher.
                expect((await claim(identity, 'another-declaration-account')).statusCode).toBe(403);
                const unrelated = await operations().claimCollectionWriters({ accountId: 'another-declaration-account', input: identity })
                    .then(() => null, (error: unknown) => error);
                expect(unrelated).toMatchObject({ code: 'plugin_declaration_not_found' });
                const { declaration } = await readCurrentDeclarationBody(operations(), PLUGIN_ID);
                expect(declaration?.manifest.displayName).toBe('Same-version declaration edit');
            });
        });

        it("keeps equal-version declarations isolated by Machine and updates a same-Machine localPath edit", async () => {
            await seedWebhookCapableMachine();
            const service = operations();
            const publisher = { machineId: MACHINE_ID, installationId: CALLER.machineInstallationId };
            const sibling = { machineId: "machine-declaration-sibling", installationId: "installation-declaration-sibling" };
            const keyPair = installationKeyPairFixture();
            await db.machine.update({ where: { id: MACHINE_ID }, data: { installationMlDsa65PublicKey: new Uint8Array(keyPair.publicKey) } });
            await db.machine.create({ data: { id: sibling.machineId, accountId: ACCOUNT_ID,
                metadata: "{}", installationId: sibling.installationId, installationMlDsa65PublicKey: new Uint8Array(keyPair.publicKey) } });
            const claim = (manifest: ReturnType<typeof declaredManifest>, identity = publisher) => withAuthenticatedTestApp(registerPluginAvailabilityRoutes, async app => {
                const path = PluginAvailabilityActionHttpPathsV1['account.plugins.availability.collectionWriters.claim'];
                const body = { manifest };
                const response = await app.inject({ method: 'POST', url: path, payload: body,
                    headers: { 'x-test-user-id': ACCOUNT_ID, [PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1]:
                        createSignedPluginInstallationPublisherHeader({ ...identity, keyPair, path, body }) } });
                expect(response.statusCode, response.body).toBe(200);
            });
            await claim(declaredManifest());
            await reportMaterialization(service, { sourceClass: "localPath", version: DECLARED_VERSION });
            const full = declaredManifest();
            await claim({ ...full, contributes: { ...full.contributes, events: [], webhooks: [] } }, sibling);
            const read = () => inTx(tx => resolveCurrentAutomationEventContributionTx({ tx, accountId: ACCOUNT_ID,
                pluginId: PLUGIN_ID, version: DECLARED_VERSION, eventLocalId: EVENT_LOCAL_ID,
                ...{ machineId: MACHINE_ID, machineInstallationId: publisher.installationId } }));
            expect((await read()).title).toBe("Repository event");
            expect((await readCurrentness(DECLARED_VERSION)).materialization.kind).toBe("current");
            const before = await service.readIntent({ accountId: ACCOUNT_ID, input: { pluginId: PLUGIN_ID } });
            for (let repetition = 0; repetition < 3; repetition++) await claim(full);
            expect((await service.readIntent({ accountId: ACCOUNT_ID, input: { pluginId: PLUGIN_ID } })).intent?.revision)
                .toBe(before.intent?.revision);
            await claim(declaredManifest(DECLARED_VERSION, "Same Machine edit"));
            expect((await read()).title).toBe("Same Machine edit");
            const current = (await service.readIntent({ accountId: ACCOUNT_ID, input: { pluginId: PLUGIN_ID } })).intent!;
            const { revision, ...intent } = current;
            const disabled = await service.setIntent({ accountId: ACCOUNT_ID,
                input: { ...intent, enabled: false, expectedRevision: revision } });
            await service.setIntent({ accountId: ACCOUNT_ID,
                input: { ...intent, expectedRevision: disabled.intent.revision } });
            expect((await read()).title).toBe("Same Machine edit");
            // Historical unsigned daemons remain unable to displace attributed declarations.
            await service.claimCollectionWriters({ accountId: ACCOUNT_ID,
                input: { manifest: { ...full, contributes: { ...full.contributes, events: [], webhooks: [] } } } });
            expect((await read()).title).toBe("Same Machine edit");
        });

        it.each([
            ["bundled first-party", "bundledFirstParty"],
            ["development", "localPath"],
        ] as const)("admits a %s plugin's webhook and automation Event through its release-less claim", async (_label, sourceClass) => {
            await seedWebhookCapableMachine();
            const service = operations();
            await service.claimCollectionWriters({
                accountId: ACCOUNT_ID,
                input: { manifest: declaredManifest() },
            });
            await reportMaterialization(service, { sourceClass, version: DECLARED_VERSION });

            const current = await readCurrentness(DECLARED_VERSION);
            expect(current.materialization).toMatchObject({
                kind: "current",
                materialization: { materializationId: MATERIALIZATION_ID, sourceClass },
            });
            expect(current.webhook).toMatchObject({ pluginId: PLUGIN_ID, localId: WEBHOOK_LOCAL_ID });
            expect(current.claimAuthorities).toMatchObject([{
                materializationId: MATERIALIZATION_ID,
                contribution: { localId: WEBHOOK_LOCAL_ID },
            }]);
            const first = await readEventCurrentness();
            expect(first.caller.eventDeclarationRelease).toEqual({
                release: { pluginId: PLUGIN_ID, version: DECLARED_VERSION },
                archiveDigestSha256: expect.stringMatching(/^sha256:[0-9a-f]{64}$/),
            });
            expect(first.event).toMatchObject({ id: EVENT_LOCAL_ID, kind: "event" });
            const firstRead = await readCurrentDeclarationBody(service, PLUGIN_ID);
            expect(firstRead.read).toMatchObject({ release: null, currentDeclaration: {
                declarationDigestSha256: first.caller.eventDeclarationRelease.archiveDigestSha256,
            } });
            expect(firstRead.declaration).toMatchObject({
                manifest: { id: PLUGIN_ID, version: DECLARED_VERSION,
                    contributes: { events: [expect.objectContaining({ id: EVENT_LOCAL_ID, title: "Repository event" })] } },
                declarationDigestSha256: first.caller.eventDeclarationRelease.archiveDigestSha256,
            });

            // A development edit that keeps its version re-claims in place, and
            // the Event declaration identity follows the new declaration.
            await service.claimCollectionWriters({
                accountId: ACCOUNT_ID,
                input: { manifest: declaredManifest(DECLARED_VERSION, "Edited repository event") },
            });
            const edited = await readEventCurrentness();
            expect(edited.event).toMatchObject({ title: "Edited repository event" });
            expect(edited.caller.eventDeclarationRelease.archiveDigestSha256)
                .not.toBe(first.caller.eventDeclarationRelease.archiveDigestSha256);
            expect((await readCurrentDeclarationBody(service, PLUGIN_ID)).declaration)
                .toMatchObject({ manifest: { contributes: { events: [
                    expect.objectContaining({ id: EVENT_LOCAL_ID, title: "Edited repository event" }),
                ] } }, declarationDigestSha256: edited.caller.eventDeclarationRelease.archiveDigestSha256 });
        });

        it("reads an externally authored admitted declaration without reparsing its body and keeps fresh authority checks", async () => {
            await seedWebhookCapableMachine();
            const service = operations();
            await withAuthenticatedTestApp(registerPluginAvailabilityRoutes, async app => {
                const headers = { "x-test-user-id": ACCOUNT_ID };
                const url = PluginAvailabilityActionHttpPathsV1["account.plugins.availability.collectionWriters.claim"];
                const claim = await app.inject({ method: "POST", url, headers,
                    payload: { manifest: declaredManifest() } });
                expect(claim.statusCode, claim.body).toBe(200);
                const malformed = declaredManifest();
                const rejected = await app.inject({ method: "POST", url, headers,
                    payload: { manifest: { ...malformed, contributes: {
                        ...malformed.contributes, webhooks: [{ ...malformed.contributes.webhooks[0], verifier: { kind: "unknown" } }],
                    } } } });
                expect(rejected.statusCode).toBe(400);
                expect(rejected.json()).toEqual({ error: "plugin_availability_invalid_request" });
            });
            const portableFacts = (await service.publishRelease({ accountId: ACCOUNT_ID,
                input: { facts: releaseFacts(), sourceClass: "versionedArchive" } })).facts;
            await expect(service.publishRelease({ accountId: ACCOUNT_ID, input: {
                facts: { ...portableFacts, normalizedManifest: { ...portableFacts.normalizedManifest, schemaVersion: 1 } },
                sourceClass: "versionedArchive",
            } })).rejects.toMatchObject({ code: "plugin_availability_invalid_request" });
            await reportMaterialization(service, { sourceClass: "localPath", version: DECLARED_VERSION });
            const where = { accountId_pluginId: { accountId: ACCOUNT_ID, pluginId: PLUGIN_ID } };
            const parse = vi.spyOn(PluginManifestV2Schema, "safeParse");
            const manifestAdmissions = { list: 0, release: 0 };
            try {
                for (let index = 0; index < 5; index++) {
                    expect((await readCurrentness(DECLARED_VERSION)).materialization.kind).toBe("current");
                    expect((await readEventCurrentness()).event.title).toBe("Repository event");
                    expect(parse).not.toHaveBeenCalled();
                    const listed = await service.listIntentIds({ accountId: ACCOUNT_ID, input: {} });
                    expect(listed.failedPluginIds).toEqual([]);
                    expect(listed.intentReads.find(entry => entry.pluginId === PLUGIN_ID)?.response.currentDeclaration)
                        .toEqual({ declarationDigestSha256: expect.stringMatching(/^sha256:[0-9a-f]{64}$/) });
                    manifestAdmissions.list += parse.mock.calls.length;
                    parse.mockClear();
                    expect((await service.readRelease({ accountId: ACCOUNT_ID, input: { release: portableFacts.ref } })).facts)
                        .toEqual(portableFacts);
                    manifestAdmissions.release += parse.mock.calls.length;
                    parse.mockClear();
                }
                expect(parse).not.toHaveBeenCalled();
                await service.claimCollectionWriters({ accountId: ACCOUNT_ID,
                    input: { manifest: declaredManifest(DECLARED_VERSION, "Updated external declaration") } });
                parse.mockClear();
                expect((await readEventCurrentness()).event.title).toBe("Updated external declaration");
                const intent = await db.accountPluginIntent.findUniqueOrThrow({ where });
                await service.setIntent({ accountId: ACCOUNT_ID, input: {
                    pluginId: PLUGIN_ID, desiredVersion: null, enabled: false, offlineUiHosting: "disabled",
                    writableCollections: [], expectedRevision: intent.revision.toString(),
                } });
                expect(await readCurrentness(DECLARED_VERSION)).toMatchObject({ webhook: null, claimAuthorities: [] });
                await expect(readEventCurrentness()).rejects.toMatchObject({ code: "event_contribution_not_current" });
                expect(await service.readIntent({ accountId: ACCOUNT_ID, input: { pluginId: PLUGIN_ID } }))
                    .toHaveProperty("currentDeclaration", null);
                await db.machine.update({ where: { accountId_id: { accountId: ACCOUNT_ID, id: MACHINE_ID } },
                    data: { revokedAt: new Date() } });
                expect((await readCurrentness(DECLARED_VERSION)).materialization.kind).toBe("notCurrent");
                await expect(readEventCurrentness()).rejects.toMatchObject({ code: "caller_materialization_not_current" });
                expect(parse).not.toHaveBeenCalled();
                expect(manifestAdmissions).toEqual({ list: 0, release: 0 });
            } finally { parse.mockRestore(); }
        });

        it("refuses a daemon-selected materialization whose version differs from the claimed declaration", async () => {
            await seedWebhookCapableMachine();
            const service = operations();
            await service.claimCollectionWriters({
                accountId: ACCOUNT_ID,
                input: { manifest: declaredManifest() },
            });
            await reportMaterialization(service, { sourceClass: "bundledFirstParty", version: "2.0.1" });

            await expect(readCurrentness("2.0.1")).resolves.toEqual({
                materialization: { kind: "notCurrent" },
                webhook: null,
                claimAuthorities: [],
            });
            await expect(readEventCurrentness()).rejects.toMatchObject({
                code: "caller_materialization_not_current",
            });

            // A same-publisher re-declaration replaces its previous version.
            await reportMaterialization(service, { sourceClass: "bundledFirstParty", version: DECLARED_VERSION });
            await service.claimCollectionWriters({
                accountId: ACCOUNT_ID,
                input: { manifest: declaredManifest("1.9.0") },
            });
            await expect(readCurrentness(DECLARED_VERSION)).resolves.toMatchObject({
                materialization: { kind: "notCurrent" },
            });
        });

        it("lets a user-selected release win over the release-less claim", async () => {
            await seedWebhookCapableMachine();
            const service = operations();
            await service.claimCollectionWriters({
                accountId: ACCOUNT_ID,
                input: { manifest: declaredManifest() },
            });
            await reportMaterialization(service, { sourceClass: "bundledFirstParty", version: DECLARED_VERSION });
            const facts = releaseFacts({
                normalizedManifest: declaredManifest(RELEASE.version),
                uiSlots: [],
            });
            await service.publishRelease({
                accountId: ACCOUNT_ID,
                input: { facts, sourceClass: "registryPackage" },
            });
            await service.setIntent({
                accountId: ACCOUNT_ID,
                input: {
                    pluginId: PLUGIN_ID,
                    desiredVersion: RELEASE.version,
                    enabled: true,
                    offlineUiHosting: "disabled",
                    writableCollections: [],
                    expectedRevision: "0",
                },
            });

            await expect(readCurrentness(DECLARED_VERSION)).resolves.toEqual({
                materialization: { kind: "notCurrent" },
                webhook: null,
                claimAuthorities: [],
            });
            await expect(service.claimCollectionWriters({
                accountId: ACCOUNT_ID,
                input: { manifest: declaredManifest() },
            })).rejects.toMatchObject({ code: "plugin_intent_release_selected" });
            expect(await service.readIntent({ accountId: ACCOUNT_ID, input: { pluginId: PLUGIN_ID } }))
                .toMatchObject({ release: { normalizedManifest: { id: PLUGIN_ID, version: RELEASE.version } },
                    currentDeclaration: { declarationDigestSha256: facts.archiveDigestSha256 } });

            await reportMaterialization(service, {
                sourceClass: "registryPackage",
                version: RELEASE.version,
                archiveDigestSha256: facts.archiveDigestSha256,
            });
            await expect(readCurrentness(RELEASE.version)).resolves.toMatchObject({
                materialization: { kind: "current" },
                webhook: { localId: WEBHOOK_LOCAL_ID },
            });
            await expect(readEventCurrentness()).resolves.toMatchObject({
                caller: {
                    eventDeclarationRelease: {
                        release: RELEASE,
                        archiveDigestSha256: facts.archiveDigestSha256,
                    },
                },
            });
        });
    });

    it("pages every Account intent and caller-known deletion beyond the former total and byte limits", async () => {
        await seedAccountAndMachine();
        const ids = Array.from({ length: 401 }, (_, index) =>
            `com.acme.${'x'.repeat(170)}-${String(index).padStart(3, '0')}`);
        await db.accountPluginIntent.createMany({
            data: ids.map(pluginId => ({
                accountId: ACCOUNT_ID,
                pluginId,
                desiredVersion: null,
                enabled: false,
                offlineUiHosting: "disabled",
                writableCollections: [],
            })),
        });

        const service = operations();
        const deletedIds = ['com.acme.aa-deleted', `${ids[200]}-deleted`, 'com.acme.zz-deleted'];
        const reads: string[] = [];
        let cursor: string | null = null;
        do {
            const page = await service.listIntentIds({ accountId: ACCOUNT_ID,
                input: { knownPluginIds: [...deletedIds, ids[200]!], ...(cursor ? { cursor } : {}) } });
            expect(page.failedPluginIds).toEqual([]);
            reads.push(...page.intentReads.map(entry => entry.pluginId));
            cursor = page.nextCursor ?? null;
        } while (cursor);
        expect(reads).toEqual([...ids, ...deletedIds].sort());
    });

    it("replaces only a newer complete machine inventory and retains the high-watermark for an accepted empty snapshot", async () => {
        await seedAccountAndMachine();
        const service = operations();
        const materialization = {
            serverIdentityId: SERVER_IDENTITY_ID,
            machineId: MACHINE_ID,
            materializationId: "install-epoch-1",
            pluginId: PLUGIN_ID,
            version: RELEASE.version,
            sourceClass: "registryPackage" as const,
            portableRelease: true,
            uiArtifacts: [],
            enabled: true,
            trustState: "trusted" as const,
            observedAt: 1_700_000_000_000,
        };
        const first = {
            serverIdentityId: SERVER_IDENTITY_ID,
            machineId: MACHINE_ID,
            materializations: [materialization],
        };

        await expect(service.reportMaterializations({
            accountId: ACCOUNT_ID,
            publisherMachineId: MACHINE_ID,
            input: { expectedRevision: null, snapshot: first },
        })).resolves.toMatchObject({ outcome: "replaced" });
        await expect(service.reportMaterializations({
            accountId: ACCOUNT_ID,
            publisherMachineId: MACHINE_ID,
            input: { expectedRevision: 1, snapshot: first },
        })).resolves.toMatchObject({ outcome: "rejoined" });
        await expect(service.reportMaterializations({
            accountId: ACCOUNT_ID,
            publisherMachineId: MACHINE_ID,
            input: {
                expectedRevision: 0,
                snapshot: {
                    ...first,
                    materializations: [{ ...materialization, version: "1.2.4" }],
                },
            },
        })).resolves.toMatchObject({ outcome: "conflict", revision: 1 });
        await expect(service.reportMaterializations({
            accountId: ACCOUNT_ID,
            publisherMachineId: MACHINE_ID,
            input: {
                expectedRevision: 1,
                snapshot: {
                    serverIdentityId: SERVER_IDENTITY_ID,
                    machineId: MACHINE_ID,
                    materializations: [],
                },
            },
        })).resolves.toMatchObject({ outcome: "replaced" });

        await expect(db.machine.findUnique({
            where: { id: MACHINE_ID },
            select: { pluginMaterializationRevision: true },
        })).resolves.toEqual({ pluginMaterializationRevision: BigInt(2) });
        await expect(db.pluginMachineMaterialization.count({ where: { accountId: ACCOUNT_ID } })).resolves.toBe(0);
    });

    it("replaces the old Home inventory when the same installation reports through its new Home", async () => {
        await seedAccountAndMachine();
        const oldHome = "srv_availabilityRetiredHome";
        let currentHome = oldHome;
        const service = createPluginAvailabilityOperations({ resolveServerIdentityId: async () => currentHome });
        const keyPair = installationKeyPairFixture();
        const publisher = { machineId: MACHINE_ID, installationId: "machine-installation-availability", keyPair };
        await db.machine.update({
            where: { id: MACHINE_ID },
            data: { installationMlDsa65PublicKey: new Uint8Array(keyPair.publicKey) },
        });

        const reportPath = PluginAvailabilityActionHttpPathsV1["account.plugins.availability.materializations.report"];
        const readPath = PluginAvailabilityActionHttpPathsV1["account.plugins.availability.materializations.read"];
        const headers = { "x-test-user-id": ACCOUNT_ID };
        await withAuthenticatedTestApp(app => registerPluginAvailabilityRoutes(app, { operations: service }), async app => {
            const report = async (serverIdentityId: string, expectedRevision: number | null) => {
                const body = { expectedRevision, snapshot: { serverIdentityId, machineId: MACHINE_ID, materializations: [{
                    serverIdentityId, machineId: MACHINE_ID, materializationId: "bundled-starters",
                    pluginId: "happier.deployment.templates", version: "1.0.0", sourceClass: "bundledFirstParty",
                    portableRelease: false, uiArtifacts: [], enabled: true, trustState: "trusted", observedAt: 1,
                }] } };
                return await app.inject({ method: "POST", url: reportPath, payload: body, headers: {
                    ...headers,
                    [PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1]:
                        createSignedPluginInstallationPublisherHeader({ ...publisher, path: reportPath, body }),
                } });
            };
            const read = async () => {
                const response = await app.inject({ method: "POST", url: readPath, headers, payload: {} });
                expect(response.statusCode, response.body).toBe(200);
                return PluginAvailabilityMaterializationsReadActionOutputV1Schema.parse(response.json());
            };

            expect((await report(oldHome, null)).json()).toEqual({ outcome: "replaced", revision: 1 });
            currentHome = SERVER_IDENTITY_ID;
            // A read alone cannot attribute the installed plugin to a different Home.
            const before = await read();
            expect(before.snapshots[0]?.serverIdentityId).toBe(oldHome);
            const unrelatedReport = await report(oldHome, 1);
            expect(unrelatedReport.json()).toMatchObject({ error: "plugin_materialization_server_identity_mismatch" });

            const conflict = await report(currentHome, null);
            expect(conflict.statusCode, conflict.body).toBe(200);
            expect(conflict.json()).toEqual({ outcome: "conflict", revision: 1 });
            expect((await read()).snapshots[0]?.serverIdentityId).toBe(oldHome);

            expect((await report(currentHome, 1)).json()).toEqual({ outcome: "replaced", revision: 2 });
            const rebound = await read();
            expect(rebound.availabilityCursor).toBe(before.availabilityCursor + 1);
            expect(rebound.snapshots).toMatchObject([{
                serverIdentityId: currentHome, machineId: MACHINE_ID,
                materializations: [{ serverIdentityId: currentHome, materializationId: "bundled-starters" }],
            }]);
            expect((await report(currentHome, null)).json()).toEqual({ outcome: "rejoined", revision: 2 });
            expect((await read()).availabilityCursor).toBe(rebound.availabilityCursor);
        });
    });

    it("rejoins descriptor-bearing reports from fresh reporter lifetimes without revising installation facts", async () => {
        await seedAccountAndMachine();
        // The canonical Vitest test Home is established before CLI imports.
        // Reporter CAS state belongs to each instance, not a later Home override.
        // Each lifetime starts without an acknowledged CAS token. Descriptors
        // remain live daemon facts and never round-trip through server storage.
        const freshReport = (enabled = true) => ({
            serverIdentityId: SERVER_IDENTITY_ID,
            machineId: MACHINE_ID,
            materializations: [{
                serverIdentityId: SERVER_IDENTITY_ID,
                machineId: MACHINE_ID,
                materializationId: "daemon-selected:fixture",
                pluginId: PLUGIN_ID,
                version: RELEASE.version,
                sourceClass: "localPath" as const,
                portableRelease: false,
                declaredManifest: releaseFacts().normalizedManifest,
                declaredUiEntries: {},
                uiArtifacts: [],
                enabled,
                trustState: "trusted" as const,
                observedAt: 1_700_000_000_000,
            }],
        });
        const report = (expectedRevision: number | null, enabled = true) => operations().reportMaterializations({
            accountId: ACCOUNT_ID,
            publisherMachineId: MACHINE_ID,
            input: { expectedRevision, snapshot: freshReport(enabled) },
        });
        const outcomes: PluginAvailabilityMaterializationsReportActionOutputV1[] = [];
        const originalAdapter = axios.defaults.adapter;
        const inventory = (enabled = true) => ({ revision: 1, releasePublications: [], materializations: freshReport(enabled).materializations });
        // Nearest-project Vitest resolution loads the real CLI source. This
        // test-only exercised boundary avoids applying Server TS aliases to CLI.
        const { createDaemonPluginAvailabilityReporter } = await vi.importActual<
            typeof import("../../../../../cli/src/plugins/availability/daemonReporter")
        >("../../../../../cli/src/plugins/availability/daemonReporter");
        const freshReporter = () => createDaemonPluginAvailabilityReporter({
            credentials: { token: "disposable-test-account", encryption: null },
            getHomeServerIdentityId: () => SERVER_IDENTITY_ID,
            getMachineId: () => MACHINE_ID,
        });
        // Only HTTP is substituted: real CLI reporter/publisher, Protocol
        // admission, server reconciliation and disposable SQLite remain live.
        axios.defaults.adapter = async (config) => {
            expect(config.url).toContain(PluginAvailabilityActionHttpPathsV1["account.plugins.availability.materializations.report"]);
            const input = PluginAvailabilityMaterializationsReportActionInputV1Schema.parse(JSON.parse(config.data));
            const result = await operations().reportMaterializations({ accountId: ACCOUNT_ID, publisherMachineId: MACHINE_ID, input });
            outcomes.push(result);
            return { data: result, status: 200, statusText: "OK", headers: {}, config };
        };
        try {
            await freshReporter().report(inventory());
            expect(outcomes).toEqual([{ outcome: "replaced", revision: 1 }]);
            const before = await db.accountChange.findMany({ where: { accountId: ACCOUNT_ID } });
            await freshReporter().report(inventory());
            expect(outcomes).toEqual([{ outcome: "replaced", revision: 1 }, { outcome: "rejoined", revision: 1 }]);
            await expect(db.accountChange.findMany({ where: { accountId: ACCOUNT_ID } })).resolves.toEqual(before);
            await freshReporter().report(inventory(false));
            expect(outcomes.slice(2)).toEqual([{ outcome: "conflict", revision: 1 }, { outcome: "replaced", revision: 2 }]);
        } finally {
            axios.defaults.adapter = originalAdapter;
        }
        // Descriptor-bearing input from an earlier reporter remains accepted,
        // and is compared only against facts the server actually persists.
        await expect(report(null, false)).resolves.toEqual({ outcome: "rejoined", revision: 2 });
        await expect(db.machine.findUnique({ where: { id: MACHINE_ID }, select: { pluginMaterializationRevision: true } }))
            .resolves.toEqual({ pluginMaterializationRevision: BigInt(2) });
        const read = await operations().readMaterializations({ accountId: ACCOUNT_ID, input: {} });
        expect(read.snapshots[0]?.materializations[0]).not.toHaveProperty("declaredManifest");
        expect(read.snapshots[0]?.materializations[0]).not.toHaveProperty("declaredUiEntries");
        await expect(db.pluginMachineMaterialization.findFirst({
            where: { accountId: ACCOUNT_ID, machineId: MACHINE_ID }, select: { enabled: true },
        })).resolves.toEqual({ enabled: false });
        await expect(db.accountChange.findMany({ where: { accountId: ACCOUNT_ID }, select: { cursor: true } }))
            .resolves.toEqual([{ cursor: 2 }]);
    });

    it("lets a current full-body report replace an unreadable refreshable projection without weakening CAS", async () => {
        await seedAccountAndMachine();
        await db.machine.update({
            where: { id: MACHINE_ID },
            data: { pluginMaterializationRevision: BigInt(1) },
        });
        await db.pluginMachineMaterialization.create({
            data: {
                accountId: ACCOUNT_ID,
                serverIdentityId: SERVER_IDENTITY_ID,
                machineId: MACHINE_ID,
                materializationId: "install-epoch-1",
                pluginId: PLUGIN_ID,
                version: RELEASE.version,
                sourceClass: "bundledFirstParty",
                portableRelease: false,
                uiArtifacts: [{
                    contributionId: "hosted",
                    tier: "hostedWeb",
                    platform: "web",
                    artifactDigest: `sha256:${"b".repeat(64)}`,
                }],
                enabled: true,
                trustState: "trusted",
                observedAt: new Date(1_700_000_000_000),
            },
        });
        const service = operations();
        await expect(service.readMaterializations({ accountId: ACCOUNT_ID, input: {} }))
            .resolves.toMatchObject({ inventoryComplete: false, snapshots: [] });
        const currentSnapshot = {
            serverIdentityId: SERVER_IDENTITY_ID,
            machineId: MACHINE_ID,
            materializations: [{
                serverIdentityId: SERVER_IDENTITY_ID,
                machineId: MACHINE_ID,
                materializationId: "install-epoch-1",
                pluginId: PLUGIN_ID,
                version: RELEASE.version,
                sourceClass: "registryPackage" as const,
                portableRelease: true,
                archiveDigestSha256: `sha256:${"a".repeat(64)}`,
                uiArtifacts: [{
                    contributionId: "hosted",
                    artifactId: "hosted",
                    tier: "hostedWeb" as const,
                    platform: "web" as const,
                    artifactDigest: `sha256:${"b".repeat(64)}`,
                    hostUiApiRange: "^1.0.0",
                }],
                enabled: true,
                trustState: "trusted" as const,
                observedAt: 1_700_000_001_000,
            }],
        };

        await expect(service.reportMaterializations({
            accountId: ACCOUNT_ID,
            publisherMachineId: MACHINE_ID,
            input: { expectedRevision: null, snapshot: currentSnapshot },
        })).resolves.toEqual({ outcome: "conflict", revision: 1 });
        await expect(db.pluginMachineMaterialization.findFirstOrThrow({
            where: { accountId: ACCOUNT_ID, machineId: MACHINE_ID },
            select: { sourceClass: true, uiArtifacts: true },
        })).resolves.toMatchObject({ sourceClass: "bundledFirstParty" });

        await expect(service.reportMaterializations({
            accountId: ACCOUNT_ID,
            publisherMachineId: MACHINE_ID,
            input: { expectedRevision: 1, snapshot: currentSnapshot },
        })).resolves.toEqual({ outcome: "replaced", revision: 2 });
        await expect(service.readMaterializations({
            accountId: ACCOUNT_ID,
            input: {},
        })).resolves.toMatchObject({
            snapshots: [{
                machineId: MACHINE_ID,
                materializations: [{
                    materializationId: "install-epoch-1",
                    sourceClass: "registryPackage",
                    uiArtifacts: [{ artifactId: "hosted", hostUiApiRange: "^1.0.0" }],
                }],
            }],
        });
        await expect(db.accountChange.findMany({
            where: { accountId: ACCOUNT_ID, kind: "pluginDomain" },
            select: { cursor: true, hint: true },
        })).resolves.toEqual([{
            cursor: 1,
            hint: { pluginDomain: "availability", pluginId: PLUGIN_ID },
        }]);
    });

    it('loads stored release contributions before publishing the strict Availability response', async () => {
        await seedAccountAndMachine();
        const service = operations();
        const facts = releaseFacts();
        await service.publishRelease({ accountId: ACCOUNT_ID, input: { facts, sourceClass: 'registryPackage' } });
        const stored = await db.accountPluginRelease.findFirstOrThrow({ where: { accountId: ACCOUNT_ID, pluginId: PLUGIN_ID } });
        // Reproduced loaded shape: development releases persisted before the
        // contribution-family retirement still contain these two old arrays.
        const manifest = PluginReleaseFactsV1Schema.parse(facts).normalizedManifest;
        await db.accountPluginRelease.update({ where: { id: stored.id }, data: {
            normalizedManifest: { ...manifest, contributes: { ...manifest.contributes, tools: [], commands: [] } },
        } });
        await service.reportMaterializations({ accountId: ACCOUNT_ID, publisherMachineId: MACHINE_ID,
            input: { expectedRevision: null, snapshot: { serverIdentityId: SERVER_IDENTITY_ID, machineId: MACHINE_ID,
                materializations: [{ serverIdentityId: SERVER_IDENTITY_ID, machineId: MACHINE_ID,
                    materializationId: 'stored-release', pluginId: PLUGIN_ID, version: RELEASE.version,
                    sourceClass: 'registryPackage', portableRelease: true,
                    archiveDigestSha256: facts.archiveDigestSha256, uiArtifacts: facts.uiSlots,
                    enabled: true, trustState: 'trusted', observedAt: 1 }] } } });
        await withAuthenticatedTestApp(app => registerPluginAvailabilityRoutes(app, { operations: service }), async app => {
            const response = await app.inject({ method: 'POST',
                url: PluginAvailabilityActionHttpPathsV1['account.plugins.availability.materializations.read'],
                headers: { 'x-test-user-id': ACCOUNT_ID }, payload: {} });
            expect(response.statusCode, response.body).toBe(200);
            const admitted = PluginAvailabilityMaterializationsReadActionOutputV1Schema.safeParse(response.json());
            expect(admitted.success, admitted.success ? undefined : JSON.stringify(admitted.error.issues)).toBe(true);
            if (!admitted.success) throw admitted.error;
            expect(admitted.data.snapshots[0]?.materializations[0]?.pluginId).toBe(PLUGIN_ID);
            expect(admitted.data.releases?.[0]?.normalizedManifest.id).toBe(PLUGIN_ID);
            expect(admitted.data.releases?.[0]?.normalizedManifest.contributes).not.toHaveProperty('tools');
            expect(admitted.data.releases?.[0]?.normalizedManifest.contributes).not.toHaveProperty('commands');
            // Load admission must not loosen the publication/author boundary.
            await expect(service.publishRelease({ accountId: ACCOUNT_ID, input: { facts: { ...facts,
                    normalizedManifest: { ...manifest, contributes: { ...manifest.contributes, tools: [], commands: [] } } },
                    sourceClass: 'registryPackage' } })).rejects.toMatchObject({ code: 'plugin_availability_invalid_request' });
        });
        const retained = await db.accountPluginRelease.findUniqueOrThrow({ where: { id: stored.id } });
        expect(retained.normalizedManifest).toMatchObject({ contributes: { tools: [], commands: [] } });
    });

    it("keeps valid machine availability readable when an offline machine has unreadable projection rows", async () => {
        await seedAccountAndMachine();
        const service = operations();
        const validMaterialization = {
            serverIdentityId: SERVER_IDENTITY_ID,
            machineId: MACHINE_ID,
            materializationId: "install-epoch-current",
            pluginId: PLUGIN_ID,
            version: RELEASE.version,
            sourceClass: "registryPackage" as const,
            portableRelease: true,
            archiveDigestSha256: `sha256:${"a".repeat(64)}`,
            uiArtifacts: [],
            enabled: true,
            trustState: "trusted" as const,
            observedAt: 1_700_000_001_000,
        };
        await expect(service.reportMaterializations({
            accountId: ACCOUNT_ID,
            publisherMachineId: MACHINE_ID,
            input: {
                expectedRevision: null,
                snapshot: {
                    serverIdentityId: SERVER_IDENTITY_ID,
                    machineId: MACHINE_ID,
                    materializations: [validMaterialization],
                },
            },
        })).resolves.toMatchObject({ outcome: "replaced", revision: 1 });

        const offlineMachineId = "machine-plugin-availability-offline";
        await db.machine.create({
            data: {
                id: offlineMachineId,
                accountId: ACCOUNT_ID,
                metadata: "{}",
                installationId: "machine-installation-availability-offline",
                pluginMaterializationRevision: BigInt(7),
            },
        });
        await db.pluginMachineMaterialization.create({
            data: {
                accountId: ACCOUNT_ID,
                serverIdentityId: SERVER_IDENTITY_ID,
                machineId: offlineMachineId,
                materializationId: "install-epoch-offline",
                pluginId: DISABLED_PLUGIN_ID,
                version: DISABLED_RELEASE.version,
                // A machine-bound local path can never claim a portable release.
                sourceClass: "localPath",
                portableRelease: true,
                archiveDigestSha256: null,
                uiArtifacts: [],
                enabled: true,
                trustState: "trusted",
                observedAt: new Date(1_700_000_000_000),
            },
        });

        const result = await service.readMaterializations({
            accountId: ACCOUNT_ID,
            input: {},
        });
        expect(result).toHaveProperty("inventoryComplete", false);
        expect(result.snapshots.map((snapshot) => ({
            machineId: snapshot.machineId,
            pluginIds: snapshot.materializations.map((row) => row.pluginId),
        }))).toEqual([{
            machineId: MACHINE_ID,
            pluginIds: [PLUGIN_ID],
        }]);
    });

    it("omits revoked and replaced machines from Account materialization availability, matching the claim rule", async () => {
        await seedAccountAndMachine();
        const service = operations();
        await expect(service.reportMaterializations({
            accountId: ACCOUNT_ID,
            publisherMachineId: MACHINE_ID,
            input: {
                expectedRevision: null,
                snapshot: {
                    serverIdentityId: SERVER_IDENTITY_ID,
                    machineId: MACHINE_ID,
                    materializations: [{
                        serverIdentityId: SERVER_IDENTITY_ID,
                        machineId: MACHINE_ID,
                        materializationId: "install-epoch-current",
                        pluginId: PLUGIN_ID,
                        version: RELEASE.version,
                        sourceClass: "registryPackage" as const,
                        portableRelease: true,
                        archiveDigestSha256: `sha256:${"a".repeat(64)}`,
                        uiArtifacts: [],
                        enabled: true,
                        trustState: "trusted" as const,
                        observedAt: 1_700_000_001_000,
                    }],
                },
            },
        })).resolves.toMatchObject({ outcome: "replaced" });

        const retiredMachines = [
            { id: "machine-plugin-availability-revoked", data: { revokedAt: new Date(1_700_000_002_000) } },
            { id: "machine-plugin-availability-replaced", data: { replacedByMachineId: MACHINE_ID } },
        ] as const;
        for (const retired of retiredMachines) {
            await db.machine.create({
                data: {
                    id: retired.id,
                    accountId: ACCOUNT_ID,
                    metadata: "{}",
                    installationId: `${retired.id}-installation`,
                    pluginMaterializationRevision: BigInt(3),
                    ...retired.data,
                },
            });
            await db.pluginMachineMaterialization.create({
                data: {
                    accountId: ACCOUNT_ID,
                    serverIdentityId: SERVER_IDENTITY_ID,
                    machineId: retired.id,
                    materializationId: `${retired.id}-epoch`,
                    pluginId: PLUGIN_ID,
                    version: RELEASE.version,
                    sourceClass: "registryPackage",
                    portableRelease: true,
                    archiveDigestSha256: `sha256:${"a".repeat(64)}`,
                    uiArtifacts: [],
                    enabled: true,
                    trustState: "trusted",
                    observedAt: new Date(1_700_000_000_000),
                },
            });
        }

        const result = await service.readMaterializations({
            accountId: ACCOUNT_ID,
            input: {},
        });
        expect(result.snapshots.map((snapshot) => snapshot.machineId)).toEqual([MACHINE_ID]);
    });

    it("serves only the addressed plugins' materializations when a reader names them", async () => {
        await seedAccountAndMachine();
        const service = operations();
        const unrelatedPluginIds = Array.from({ length: 24 }, (_, index) => `com.acme.unrelated${index}`);
        const otherMachineId = "machine-plugin-availability-other";
        await db.machine.create({ data: { id: otherMachineId, accountId: ACCOUNT_ID, metadata: "{}",
            installationId: `${otherMachineId}-installation`, pluginMaterializationRevision: BigInt(1) } });
        await db.machine.update({ where: { id: MACHINE_ID }, data: { pluginMaterializationRevision: BigInt(1) } });
        for (const machineId of [MACHINE_ID, otherMachineId]) {
            for (const pluginId of [PLUGIN_ID, ...unrelatedPluginIds]) {
                await db.pluginMachineMaterialization.create({ data: {
                    accountId: ACCOUNT_ID, serverIdentityId: SERVER_IDENTITY_ID, machineId,
                    materializationId: `${machineId}-${pluginId}`, pluginId, version: "1.0.0",
                    sourceClass: "localPath", portableRelease: false, archiveDigestSha256: null, uiArtifacts: [],
                    enabled: true, trustState: "trusted", observedAt: new Date(1_700_000_000_000),
                } });
            }
        }
        const served = (read: Awaited<ReturnType<typeof service.readMaterializations>>) => read.snapshots
            .flatMap((snapshot) => snapshot.materializations.map((row) => `${snapshot.machineId}:${row.pluginId}`)).sort();

        const full = await service.readMaterializations({ accountId: ACCOUNT_ID, input: {} });
        expect(served(full)).toHaveLength(2 * (1 + unrelatedPluginIds.length));
        const addressed = await service.readMaterializations({ accountId: ACCOUNT_ID, input: { pluginIds: [PLUGIN_ID] } });
        expect({ rows: served(addressed), inventoryComplete: addressed.inventoryComplete,
            availabilityCursor: addressed.availabilityCursor }).toEqual({
            rows: [`${MACHINE_ID}:${PLUGIN_ID}`, `${otherMachineId}:${PLUGIN_ID}`].sort(),
            inventoryComplete: true, availabilityCursor: full.availabilityCursor });
    });

    it("hints only plugin materializations whose effective rows changed", async () => {
        await seedAccountAndMachine();
        const service = operations();
        const materialization = (input: Readonly<{
            materializationId: string;
            pluginId: string;
            version?: string;
        }>) => ({
            serverIdentityId: SERVER_IDENTITY_ID,
            machineId: MACHINE_ID,
            materializationId: input.materializationId,
            pluginId: input.pluginId,
            version: input.version ?? RELEASE.version,
            sourceClass: "registryPackage" as const,
            portableRelease: true,
            uiArtifacts: [],
            enabled: true,
            trustState: "trusted" as const,
            observedAt: 1_700_000_000_000,
        });
        const unchangedY = materialization({
            materializationId: "install-epoch-y",
            pluginId: DISABLED_PLUGIN_ID,
        });
        const x = materialization({
            materializationId: "install-epoch-x",
            pluginId: PLUGIN_ID,
        });
        const readChanges = () => db.accountChange.findMany({
            where: { accountId: ACCOUNT_ID, kind: "pluginDomain" },
            orderBy: { entityId: "asc" },
            select: { entityId: true, cursor: true, hint: true },
        });
        const expectChanges = async (expected: readonly Readonly<{
            pluginId: string;
            cursor: number;
        }>[]) => {
            await expect(readChanges()).resolves.toEqual(expected.map(({ pluginId, cursor }) => ({
                entityId: `pluginDomain/${pluginId}/availability`,
                cursor,
                hint: { pluginDomain: "availability", pluginId },
            })));
        };
        const report = async (
            expectedRevision: number | null,
            materializations: readonly ReturnType<typeof materialization>[],
        ) => await service.reportMaterializations({
            accountId: ACCOUNT_ID,
            publisherMachineId: MACHINE_ID,
            input: {
                expectedRevision,
                snapshot: {
                    serverIdentityId: SERVER_IDENTITY_ID,
                    machineId: MACHINE_ID,
                    materializations,
                },
            },
        });

        await expect(report(null, [unchangedY])).resolves.toMatchObject({ outcome: "replaced", revision: 1 });
        await expectChanges([{ pluginId: DISABLED_PLUGIN_ID, cursor: 1 }]);

        // Adding X to the newer full snapshot does not republish unchanged Y.
        await expect(report(1, [unchangedY, x])).resolves.toMatchObject({ outcome: "replaced", revision: 2 });
        await expectChanges([
            { pluginId: DISABLED_PLUGIN_ID, cursor: 1 },
            { pluginId: PLUGIN_ID, cursor: 2 },
        ]);

        // A changed X still leaves Y's prior hint untouched even when the
        // reporter changes the input ordering.
        await expect(report(2, [{ ...x, version: "1.2.4" }, unchangedY]))
            .resolves.toMatchObject({ outcome: "replaced" });
        await expectChanges([
            { pluginId: DISABLED_PLUGIN_ID, cursor: 1 },
            { pluginId: PLUGIN_ID, cursor: 3 },
        ]);

        // Omitting X from a newer full snapshot removes it and therefore
        // republishes X, without republishing the retained Y row.
        await expect(report(3, [unchangedY])).resolves.toMatchObject({ outcome: "replaced" });
        await expectChanges([
            { pluginId: DISABLED_PLUGIN_ID, cursor: 1 },
            { pluginId: PLUGIN_ID, cursor: 4 },
        ]);

        // An equal complete body rejoins without changing either server revision
        // or Account semantic availability.
        await expect(report(4, [unchangedY])).resolves.toMatchObject({ outcome: "rejoined", revision: 4 });
        await expectChanges([
            { pluginId: DISABLED_PLUGIN_ID, cursor: 1 },
            { pluginId: PLUGIN_ID, cursor: 4 },
        ]);
        await expect(db.account.findUnique({
            where: { id: ACCOUNT_ID },
            select: { seq: true },
        })).resolves.toEqual({ seq: 4 });
        await expect(db.machine.findUnique({
            where: { id: MACHINE_ID },
            select: { pluginMaterializationRevision: true },
        })).resolves.toEqual({ pluginMaterializationRevision: BigInt(4) });
    });

    it("rejoins a two-plugin snapshot when only observation timestamps advance", async () => {
        await seedAccountAndMachine();
        const service = operations();
        const observedAtT1 = 1_700_000_000_000;
        const observedAtT2 = observedAtT1 + 1_000;
        const materializations = [
            {
                serverIdentityId: SERVER_IDENTITY_ID,
                machineId: MACHINE_ID,
                materializationId: "install-epoch-x",
                pluginId: PLUGIN_ID,
                version: String(RELEASE.version),
                sourceClass: "registryPackage" as const,
                portableRelease: true,
                uiArtifacts: [],
                enabled: true,
                trustState: "trusted" as const,
                observedAt: observedAtT1,
            },
            {
                serverIdentityId: SERVER_IDENTITY_ID,
                machineId: MACHINE_ID,
                materializationId: "install-epoch-y",
                pluginId: DISABLED_PLUGIN_ID,
                version: String(DISABLED_RELEASE.version),
                sourceClass: "registryPackage" as const,
                portableRelease: true,
                uiArtifacts: [],
                enabled: true,
                trustState: "trusted" as const,
                observedAt: observedAtT1,
            },
        ];
        const snapshot = (rows: typeof materializations) => ({
            serverIdentityId: SERVER_IDENTITY_ID,
            machineId: MACHINE_ID,
            materializations: rows,
        });

        await expect(service.reportMaterializations({
            accountId: ACCOUNT_ID,
            publisherMachineId: MACHINE_ID,
            input: { expectedRevision: null, snapshot: snapshot(materializations) },
        })).resolves.toMatchObject({ outcome: "replaced", revision: 1 });
        await expect(service.reportMaterializations({
            accountId: ACCOUNT_ID,
            publisherMachineId: MACHINE_ID,
            input: {
                expectedRevision: 1,
                snapshot: snapshot(materializations.map((row) => ({ ...row, observedAt: observedAtT2 }))),
            },
        })).resolves.toMatchObject({ outcome: "rejoined", revision: 1 });

        await expect(db.machine.findUnique({
            where: { id: MACHINE_ID },
            select: { pluginMaterializationRevision: true },
        })).resolves.toEqual({ pluginMaterializationRevision: BigInt(1) });
        await expect(db.account.findUnique({
            where: { id: ACCOUNT_ID },
            select: { seq: true },
        })).resolves.toEqual({ seq: 2 });
        await expect(db.pluginMachineMaterialization.findMany({
            where: { accountId: ACCOUNT_ID, machineId: MACHINE_ID },
            orderBy: { materializationId: "asc" },
            select: { materializationId: true, observedAt: true },
        })).resolves.toEqual(materializations.map((row) => ({
            materializationId: row.materializationId,
            observedAt: new Date(observedAtT1),
        })));
    });

    it("changes only the semantic row and retains the sibling observation timestamp", async () => {
        await seedAccountAndMachine();
        const service = operations();
        const observedAtT1 = 1_700_000_000_000;
        const observedAtT2 = observedAtT1 + 1_000;
        const initial = [
            {
                serverIdentityId: SERVER_IDENTITY_ID,
                machineId: MACHINE_ID,
                materializationId: "install-epoch-x",
                pluginId: PLUGIN_ID,
                version: String(RELEASE.version),
                sourceClass: "registryPackage" as const,
                portableRelease: true,
                uiArtifacts: [],
                enabled: true,
                trustState: "trusted" as const,
                observedAt: observedAtT1,
            },
            {
                serverIdentityId: SERVER_IDENTITY_ID,
                machineId: MACHINE_ID,
                materializationId: "install-epoch-y",
                pluginId: DISABLED_PLUGIN_ID,
                version: String(DISABLED_RELEASE.version),
                sourceClass: "registryPackage" as const,
                portableRelease: true,
                uiArtifacts: [],
                enabled: true,
                trustState: "trusted" as const,
                observedAt: observedAtT1,
            },
        ];
        const report = async (
            expectedRevision: number | null,
            rows: typeof initial,
        ) => await service.reportMaterializations({
            accountId: ACCOUNT_ID,
            publisherMachineId: MACHINE_ID,
            input: {
                expectedRevision,
                snapshot: {
                    serverIdentityId: SERVER_IDENTITY_ID,
                    machineId: MACHINE_ID,
                    materializations: rows,
                },
            },
        });

        await expect(report(null, initial)).resolves.toMatchObject({ outcome: "replaced", revision: 1 });
        await expect(report(1, initial.map((row) => ({
            ...row,
            ...(row.materializationId === "install-epoch-x" ? { version: "1.2.4" } : {}),
            observedAt: observedAtT2,
        })))).resolves.toMatchObject({ outcome: "replaced", revision: 2 });

        await expect(db.pluginMachineMaterialization.findMany({
            where: { accountId: ACCOUNT_ID, machineId: MACHINE_ID },
            orderBy: { materializationId: "asc" },
            select: { materializationId: true, version: true, observedAt: true },
        })).resolves.toEqual([
            { materializationId: "install-epoch-x", version: "1.2.4", observedAt: new Date(observedAtT2) },
            { materializationId: "install-epoch-y", version: DISABLED_RELEASE.version, observedAt: new Date(observedAtT1) },
        ]);
        await expect(db.accountChange.findMany({
            where: { accountId: ACCOUNT_ID, kind: "pluginDomain" },
            orderBy: { cursor: "asc" },
            select: { cursor: true, hint: true },
        })).resolves.toEqual([
            { cursor: 1, hint: { pluginDomain: "availability", pluginId: DISABLED_PLUGIN_ID } },
            { cursor: 3, hint: { pluginDomain: "availability", pluginId: PLUGIN_ID } },
        ]);
        await expect(db.account.findUnique({
            where: { id: ACCOUNT_ID },
            select: { seq: true },
        })).resolves.toEqual({ seq: 3 });
    });

    it.each([
        { scenario: "retrying without recorded dispositions", code: "watcher_error", observedCount: 0, admittedCount: 0, skippedCount: 0 },
        { scenario: "missed events", code: "historyGap", observedCount: 0, admittedCount: 0, skippedCount: 0 },
        { scenario: "recorded dispositions", code: null, observedCount: 2, admittedCount: 1, skippedCount: 1 },
    ])("withdraws catalog status and preserves trigger history when a materialization stops reporting ($scenario)", async ({
        code, observedCount, admittedCount, skippedCount,
    }) => {
        await seedAccountAndMachine();
        const service = operations();
        const removedMaterializationId = "install-epoch-removed";
        const retainedMaterializationId = "install-epoch-retained";
        const state = code === "historyGap" ? "attention" : code === "watcher_error" ? "backingOff" : "observing";
        const nextRetryAt = state === "backingOff" ? new Date("2026-01-02T00:00:00.000Z") : null;
        const materialization = (input: Readonly<{
            materializationId: string;
            pluginId: string;
        }>) => ({
            serverIdentityId: SERVER_IDENTITY_ID,
            machineId: MACHINE_ID,
            materializationId: input.materializationId,
            pluginId: input.pluginId,
            version: RELEASE.version,
            sourceClass: "registryPackage" as const,
            portableRelease: true,
            uiArtifacts: [],
            enabled: true,
            trustState: "trusted" as const,
            observedAt: 1_700_000_000_000,
        });
        const removed = materialization({
            materializationId: removedMaterializationId,
            pluginId: PLUGIN_ID,
        });
        const retained = materialization({
            materializationId: retainedMaterializationId,
            pluginId: DISABLED_PLUGIN_ID,
        });
        await service.reportMaterializations({
            accountId: ACCOUNT_ID,
            publisherMachineId: MACHINE_ID,
            input: {
                expectedRevision: null,
                snapshot: {
                    serverIdentityId: SERVER_IDENTITY_ID,
                    machineId: MACHINE_ID,
                    materializations: [removed, retained],
                },
            },
        });

        const triggerIds = ["removed-materialization-trigger", "retained-materialization-trigger"];
        await db.automation.create({
            data: {
                id: "materialization-status-automation",
                accountId: ACCOUNT_ID,
                name: "Materialization status lifecycle",
                enabled: true,
                targetType: "new_session",
                templateCiphertext: "{}",
                templateVersion: 1,
                triggers: {
                    create: triggerIds.map((id, index) => ({
                        id,
                        kind: "pluginEvent" as const,
                        enabled: true,
                        revision: 0,
                        eventPluginId: index === 0 ? PLUGIN_ID : DISABLED_PLUGIN_ID,
                        eventLocalId: "fixture-event",
                        sourceSelectorId: `00000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`,
                        sourceContractVersion: 1,
                        observationTransport: "checkpointedPull" as const,
                        watcherMachineId: MACHINE_ID,
                        watcherMachineInstallationId: "machine-installation-availability",
                        watcherPluginId: index === 0 ? PLUGIN_ID : DISABLED_PLUGIN_ID,
                        watcherMaterializationId: index === 0
                            ? removedMaterializationId
                            : retainedMaterializationId,
                        definitionEnvelope: "{}",
                    })),
                },
            },
        });
        for (const [index, materializationId] of [
            removedMaterializationId,
            retainedMaterializationId,
        ].entries()) {
            const eventPluginId = index === 0 ? PLUGIN_ID : DISABLED_PLUGIN_ID;
            await db.automationEventSourceStatus.create({
                data: {
                    triggerId: triggerIds[index]!,
                    eventPluginId,
                    eventLocalId: "fixture-event",
                    sourceSelectorId: `00000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`,
                    triggerRevision: 0,
                    reporterMachineId: MACHINE_ID,
                    reporterMachineInstallationId: "machine-installation-availability",
                    reporterMaterializationId: materializationId,
                    reporterSourceCustody: { kind: "development", registeredRootId: `generation-${index}` },
                    state,
                    code,
                    nextRetryAt,
                    observedCount,
                    admittedCount,
                    skippedCount,
                },
            });
            await db.automationEventSourceCatalogStatus.create({
                data: {
                    accountId: ACCOUNT_ID,
                    eventPluginId,
                    reporterMachineId: MACHINE_ID,
                    reporterMachineInstallationId: "machine-installation-availability",
                    reporterMaterializationId: materializationId,
                    reporterSourceCustody: { kind: "development", registeredRootId: `generation-${index}` },
                    scopeKey: "checkpointedPull",
                    observedRevision: 1n,
                    adoptedRevision: 1n,
                    state: "current",
                    reportedAt: new Date(),
                },
            });
        }

        await expect(service.reportMaterializations({
            accountId: ACCOUNT_ID,
            publisherMachineId: MACHINE_ID,
            input: {
                expectedRevision: 1,
                snapshot: {
                    serverIdentityId: SERVER_IDENTITY_ID,
                    machineId: MACHINE_ID,
                    materializations: [retained],
                },
            },
        })).resolves.toMatchObject({ outcome: "replaced" });

        // An observer can republish the same materialization after starting up.
        // Its next status report must still have the trigger revision's counters as its base.
        await expect(db.automationEventSourceStatus.findMany({
            select: {
                reporterMaterializationId: true, state: true, code: true, nextRetryAt: true,
                observedCount: true, admittedCount: true, skippedCount: true,
            },
            orderBy: { triggerId: "asc" },
        })).resolves.toEqual([
            {
                reporterMaterializationId: removedMaterializationId, state: code === "historyGap" ? "attention" : "uninitialized",
                code: code === "historyGap" ? code : null, nextRetryAt: null, observedCount, admittedCount, skippedCount,
            },
            {
                reporterMaterializationId: retainedMaterializationId, state, code, nextRetryAt,
                observedCount, admittedCount, skippedCount,
            },
        ]);
        await expect(db.automationEventSourceCatalogStatus.findMany({
            select: { reporterMaterializationId: true },
        })).resolves.toEqual([{ reporterMaterializationId: retainedMaterializationId }]);
    });

    it("refuses a machine inventory published by another machine or under another server identity", async () => {
        await seedAccountAndMachine();
        const service = operations();
        const materialization = {
            serverIdentityId: SERVER_IDENTITY_ID,
            machineId: MACHINE_ID,
            materializationId: "install-epoch-1",
            pluginId: PLUGIN_ID,
            version: RELEASE.version,
            sourceClass: "registryPackage" as const,
            portableRelease: true,
            uiArtifacts: [],
            enabled: true,
            trustState: "trusted" as const,
            observedAt: 1_700_000_000_000,
        };
        const snapshot = {
            serverIdentityId: SERVER_IDENTITY_ID,
            machineId: MACHINE_ID,
            materializations: [materialization],
        };

        // A machine may only report its own inventory; the authenticated
        // publisher, not the body, decides whose inventory this is.
        await expect(service.reportMaterializations({
            accountId: ACCOUNT_ID,
            publisherMachineId: "machine-availability-other",
            input: { expectedRevision: null, snapshot },
        })).rejects.toMatchObject({ code: "plugin_materialization_machine_mismatch" });

        // A server alias change cannot be absorbed silently: portable identity
        // is the server's own, never the reporter's claim.
        const aliasedServerIdentityId = "srv_availabilityAlias000001";
        await expect(service.reportMaterializations({
            accountId: ACCOUNT_ID,
            publisherMachineId: MACHINE_ID,
            input: {
                expectedRevision: null,
                snapshot: {
                    ...snapshot,
                    serverIdentityId: aliasedServerIdentityId,
                    materializations: [{ ...materialization, serverIdentityId: aliasedServerIdentityId }],
                },
            },
        })).rejects.toMatchObject({ code: "plugin_materialization_server_identity_mismatch" });

        await expect(db.pluginMachineMaterialization.count()).resolves.toBe(0);
        await expect(db.machine.findUnique({
            where: { id: MACHINE_ID },
            select: { pluginMaterializationRevision: true },
        })).resolves.toEqual({ pluginMaterializationRevision: null });

        // Positive twin: the identical inventory from its own machine under the
        // server's own identity is accepted.
        await expect(service.reportMaterializations({
            accountId: ACCOUNT_ID,
            publisherMachineId: MACHINE_ID,
            input: { expectedRevision: null, snapshot },
        })).resolves.toMatchObject({ outcome: "replaced" });
        await expect(db.pluginMachineMaterialization.count()).resolves.toBe(1);
    });

    it("refuses an inventory body that names a sibling machine of the same Account", async () => {
        await seedAccountAndMachine();
        const SIBLING_MACHINE_ID = "machine-plugin-availability-sibling";
        await db.machine.create({
            data: {
                id: SIBLING_MACHINE_ID,
                accountId: ACCOUNT_ID,
                metadata: "{}",
                installationId: "machine-installation-availability-sibling",
            },
        });
        const service = operations();
        const materializationFor = (machineId: string) => ({
            serverIdentityId: SERVER_IDENTITY_ID,
            machineId,
            materializationId: `install-epoch-${machineId}`,
            pluginId: PLUGIN_ID,
            version: RELEASE.version,
            sourceClass: "registryPackage" as const,
            portableRelease: true,
            uiArtifacts: [],
            enabled: true,
            trustState: "trusted" as const,
            observedAt: 1_700_000_000_000,
        });
        const snapshotFor = (machineId: string) => ({
            serverIdentityId: SERVER_IDENTITY_ID,
            machineId,
            materializations: [materializationFor(machineId)],
        });

        // The publisher is a real machine of this Account, so the in-transaction
        // ownership lookup cannot catch this: only the body/publisher comparison
        // stops one machine from writing another machine's installation epochs.
        await expect(service.reportMaterializations({
            accountId: ACCOUNT_ID,
            publisherMachineId: MACHINE_ID,
            input: { expectedRevision: null, snapshot: snapshotFor(SIBLING_MACHINE_ID) },
        })).rejects.toMatchObject({ code: "plugin_materialization_machine_mismatch" });
        await expect(db.pluginMachineMaterialization.count()).resolves.toBe(0);
        await expect(db.machine.findUnique({
            where: { id: MACHINE_ID },
            select: { pluginMaterializationRevision: true },
        })).resolves.toEqual({ pluginMaterializationRevision: null });
        await expect(db.machine.findUnique({
            where: { id: SIBLING_MACHINE_ID },
            select: { pluginMaterializationRevision: true },
        })).resolves.toEqual({ pluginMaterializationRevision: null });

        // Positive twin: each machine may still publish its own inventory, and
        // one machine's report never disturbs the sibling's rows or watermark.
        await expect(service.reportMaterializations({
            accountId: ACCOUNT_ID,
            publisherMachineId: SIBLING_MACHINE_ID,
            input: { expectedRevision: null, snapshot: snapshotFor(SIBLING_MACHINE_ID) },
        })).resolves.toMatchObject({ outcome: "replaced" });
        await expect(service.reportMaterializations({
            accountId: ACCOUNT_ID,
            publisherMachineId: MACHINE_ID,
            input: { expectedRevision: null, snapshot: snapshotFor(MACHINE_ID) },
        })).resolves.toMatchObject({ outcome: "replaced" });
        await expect(db.pluginMachineMaterialization.count({
            where: { machineId: SIBLING_MACHINE_ID },
        })).resolves.toBe(1);
        await expect(db.pluginMachineMaterialization.count({
            where: { machineId: MACHINE_ID },
        })).resolves.toBe(1);
    });

    it("retains conflicting portable materialization evidence so currentness can reject it visibly", async () => {
        await seedAccountAndMachine();
        const service = operations();
        const facts = releaseFacts();
        await service.publishRelease({
            accountId: ACCOUNT_ID,
            input: { facts, sourceClass: "registryPackage" },
        });
        const materialization = {
            serverIdentityId: SERVER_IDENTITY_ID,
            machineId: MACHINE_ID,
            materializationId: "install-epoch-1",
            pluginId: PLUGIN_ID,
            version: RELEASE.version,
            sourceClass: "registryPackage" as const,
            portableRelease: true,
            archiveDigestSha256: facts.archiveDigestSha256,
            uiArtifacts: facts.uiSlots,
            enabled: true,
            trustState: "trusted" as const,
            observedAt: 1_700_000_000_000,
        };

        await expect(service.reportMaterializations({
            accountId: ACCOUNT_ID,
            publisherMachineId: MACHINE_ID,
            input: {
                expectedRevision: null,
                snapshot: {
                    serverIdentityId: SERVER_IDENTITY_ID,
                    machineId: MACHINE_ID,
                    materializations: [{
                        ...materialization,
                        archiveDigestSha256: `sha256:${"c".repeat(64)}`,
                    }],
                },
            },
        })).resolves.toMatchObject({ outcome: "replaced" });
        await expect(db.pluginMachineMaterialization.count({ where: { accountId: ACCOUNT_ID } })).resolves.toBe(1);
        await expect(inTx(async (tx) => (
            await resolveCurrentClaimablePluginMachineMaterializationTx({
                tx,
                accountId: ACCOUNT_ID,
                serverIdentityId: SERVER_IDENTITY_ID,
                pluginId: PLUGIN_ID,
                version: RELEASE.version,
                machineId: MACHINE_ID,
                machineInstallationId: "machine-installation-availability",
                materializationId: "install-epoch-1",
            })
        ))).resolves.toEqual({ kind: "notCurrent" });

        await expect(service.reportMaterializations({
            accountId: ACCOUNT_ID,
            publisherMachineId: MACHINE_ID,
            input: {
                expectedRevision: 1,
                snapshot: {
                    serverIdentityId: SERVER_IDENTITY_ID,
                    machineId: MACHINE_ID,
                    materializations: [materialization],
                },
            },
        })).resolves.toMatchObject({ outcome: "replaced" });
        await expect(inTx(async (tx) => (
            await resolveCurrentClaimablePluginMachineMaterializationTx({
                tx,
                accountId: ACCOUNT_ID,
                serverIdentityId: SERVER_IDENTITY_ID,
                machineId: MACHINE_ID,
                machineInstallationId: "machine-installation-availability",
                materializationId: materialization.materializationId,
                pluginId: PLUGIN_ID,
                version: RELEASE.version,
            })
        ))).resolves.toMatchObject({
            kind: "current",
            materialization: {
                materializationId: materialization.materializationId,
            },
        });
        const read = await service.readMaterializations({ accountId: ACCOUNT_ID, input: {} });
        expect(read).toMatchObject({
            releases: [expect.objectContaining({ ref: RELEASE, archiveDigestSha256: facts.archiveDigestSha256 })],
            snapshots: [expect.objectContaining({
                materializations: [expect.objectContaining({
                    materializationId: materialization.materializationId,
                })],
            })],
        });
        expect(read.snapshots[0]?.materializations[0]).not.toHaveProperty("releaseFacts");
        await expect(db.pluginMachineMaterialization.count({ where: { accountId: ACCOUNT_ID } })).resolves.toBe(1);
    });

    it("checks release correspondence only within the installed coordinate", async () => {
        await seedAccountAndMachine();
        const service = operations();
        const releases = Array.from({ length: 12 }, (_, index) => {
            const pluginId = `fixture.coordinate-${index}`;
            return PluginReleaseFactsV1Schema.parse(releaseFacts({ ref: { ...RELEASE, pluginId },
                normalizedManifest: { ...releaseFacts().normalizedManifest, id: pluginId } }));
        });
        for (const facts of releases) {
            await service.publishRelease({ accountId: ACCOUNT_ID, input: { facts, sourceClass: 'registryPackage' } });
        }
        const materializations = releases.map((facts, index) => ({
            serverIdentityId: SERVER_IDENTITY_ID, machineId: MACHINE_ID,
            materializationId: `coordinate-install-${index}`, pluginId: facts.ref.pluginId, version: facts.ref.version,
            sourceClass: 'registryPackage' as const, portableRelease: true,
            archiveDigestSha256: index === 0 ? `sha256:${'d'.repeat(64)}` : facts.archiveDigestSha256,
            uiArtifacts: facts.uiSlots, enabled: true, trustState: 'trusted' as const, observedAt: 1,
        }));
        await service.reportMaterializations({ accountId: ACCOUNT_ID, publisherMachineId: MACHINE_ID,
            input: { expectedRevision: null, snapshot: { serverIdentityId: SERVER_IDENTITY_ID, machineId: MACHINE_ID, materializations } } });

        const correspondence = vi.spyOn(availabilityProtocol, 'isExactPluginMachineMaterializationReleaseCorrespondenceV1');
        try {
            const full = await service.readMaterializations({ accountId: ACCOUNT_ID, input: {} });
            expect(full.snapshots[0]?.materializations).toHaveLength(releases.length);
            expect(full.releases?.map(release => release.ref.pluginId).sort())
                .toEqual(releases.slice(1).map(release => release.ref.pluginId).sort());
            expect(correspondence).toHaveBeenCalledTimes(releases.length);
        } finally { correspondence.mockRestore(); }
    });

    it("admits only the exact current, trusted materialization tuple through one transaction-local owner", async () => {
        await seedAccountAndMachine();
        const service = operations();
        const facts = releaseFacts();
        await expect(service.publishRelease({
            accountId: ACCOUNT_ID,
            input: { facts: { ...facts, uiSlots: [{ ...facts.uiSlots[0], artifactDigest: "invalid" }] }, sourceClass: "registryPackage" },
        })).rejects.toMatchObject({ code: "plugin_availability_invalid_request" });
        await service.publishRelease({
            accountId: ACCOUNT_ID,
            input: { facts, sourceClass: "registryPackage" },
        });
        const snapshot = {
            serverIdentityId: SERVER_IDENTITY_ID,
            machineId: MACHINE_ID,
            materializations: [{
                serverIdentityId: SERVER_IDENTITY_ID,
                machineId: MACHINE_ID,
                materializationId: "install-epoch-1",
                pluginId: PLUGIN_ID,
                version: RELEASE.version,
                sourceClass: "registryPackage" as const,
                portableRelease: true,
                archiveDigestSha256: facts.archiveDigestSha256,
                uiArtifacts: facts.uiSlots,
                enabled: true,
                trustState: "trusted" as const,
                observedAt: 1_700_000_000_000,
            }],
        };
        await service.reportMaterializations({
            accountId: ACCOUNT_ID,
            publisherMachineId: MACHINE_ID,
            input: { expectedRevision: null, snapshot },
        });

        const releaseParse = vi.spyOn(PluginReleaseFactsV1Schema, "parse");
        try {
            await expect(inTx(async (tx) => (
                await resolveCurrentClaimablePluginMachineMaterializationTx({
                    tx,
                    accountId: ACCOUNT_ID,
                    serverIdentityId: SERVER_IDENTITY_ID,
                    machineId: MACHINE_ID,
                    machineInstallationId: "machine-installation-availability",
                    materializationId: "install-epoch-1",
                    pluginId: PLUGIN_ID,
                    version: RELEASE.version,
                })
            ))).resolves.toMatchObject({
                kind: "current",
                materialization: {
                    materializationId: "install-epoch-1",
                    trustState: "trusted",
                },
            });
            expect(releaseParse).not.toHaveBeenCalled();
        } finally {
            releaseParse.mockRestore();
        }
        await expect(inTx(async (tx) => (
            await resolveCurrentClaimablePluginMachineMaterializationTx({
                tx,
                accountId: ACCOUNT_ID,
                serverIdentityId: SERVER_IDENTITY_ID,
                machineId: MACHINE_ID,
                machineInstallationId: "machine-installation-availability",
                materializationId: "install-epoch-1",
                pluginId: PLUGIN_ID,
                version: RELEASE.version,
                requiredMachineOperationCapability: "pluginWebhookClaim",
            })
        ))).resolves.toEqual({ kind: "notCurrent" });

        await db.machine.update({
            where: { accountId_id: { accountId: ACCOUNT_ID, id: MACHINE_ID } },
            data: {
                operationProtocolCapabilities: {
                    pluginWebhookClaim: { protocolVersions: [1] },
                },
                operationProtocolCapabilitiesRevision: 1,
            },
        });
        await expect(inTx(async (tx) => (
            await resolveCurrentClaimablePluginMachineMaterializationTx({
                tx,
                accountId: ACCOUNT_ID,
                serverIdentityId: SERVER_IDENTITY_ID,
                machineId: MACHINE_ID,
                machineInstallationId: "machine-installation-availability",
                materializationId: "install-epoch-1",
                pluginId: PLUGIN_ID,
                version: RELEASE.version,
                requiredMachineOperationCapability: "pluginWebhookClaim",
            })
        ))).resolves.toMatchObject({
            kind: "current",
            materialization: { materializationId: "install-epoch-1" },
        });
        await expect(inTx(async (tx) => (
            await resolveCurrentClaimablePluginMachineMaterializationTx({
                tx,
                accountId: ACCOUNT_ID,
                serverIdentityId: SERVER_IDENTITY_ID,
                machineId: MACHINE_ID,
                machineInstallationId: "machine-installation-availability",
                materializationId: "install-epoch-1",
                pluginId: PLUGIN_ID,
                version: "1.2.4",
            })
        ))).resolves.toEqual({ kind: "notCurrent" });
        await expect(inTx(async (tx) => (
            await resolveCurrentClaimablePluginMachineMaterializationTx({
                tx,
                accountId: ACCOUNT_ID,
                serverIdentityId: SERVER_IDENTITY_ID,
                machineId: MACHINE_ID,
                machineInstallationId: "stale-machine-installation",
                materializationId: "install-epoch-1",
                pluginId: PLUGIN_ID,
                version: RELEASE.version,
            })
        ))).resolves.toEqual({ kind: "notCurrent" });
        await db.machine.update({
            where: { accountId_id: { accountId: ACCOUNT_ID, id: MACHINE_ID } },
            data: { revokedAt: new Date() },
        });
        await expect(inTx(async (tx) => (
            await resolveCurrentClaimablePluginMachineMaterializationTx({
                tx,
                accountId: ACCOUNT_ID,
                serverIdentityId: SERVER_IDENTITY_ID,
                machineId: MACHINE_ID,
                machineInstallationId: "machine-installation-availability",
                materializationId: "install-epoch-1",
                pluginId: PLUGIN_ID,
                version: RELEASE.version,
            })
        ))).resolves.toEqual({ kind: "notCurrent" });
    });

    it("publishes and reads one mode-correct generic Artifact through a portable slot plus transient link compatibility", async () => {
        await seedAccountAndMachine();
        const service = operations();
        const { graph, archive } = createBrowserArtifactArchive();
        const slot = {
            ...releaseFacts().uiSlots[0]!,
            artifactDigest: graph.digest,
        };
        await service.publishRelease({
            accountId: ACCOUNT_ID,
            input: {
                facts: releaseFacts({ uiSlots: [slot] }),
                sourceClass: "registryPackage",
            },
        });
        await db.accountPluginIntent.create({
            data: {
                accountId: ACCOUNT_ID,
                pluginId: PLUGIN_ID,
                desiredVersion: RELEASE.version,
                enabled: true,
                offlineUiHosting: "enabled",
                writableCollections: [],
                revision: BigInt(1),
            },
        });
        const artifactId = "00000000-0000-4000-8000-000000000001";
        const artifact = {
            header: encodePlainArtifactStoredContent(archive.header),
            body: encodePlainArtifactStoredContent({
                body: encodePluginUiArtifactArchiveBodyV1(archive.body),
            }),
            dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
        };

        await expect(service.publishUiArtifact({
            accountId: ACCOUNT_ID,
            input: {
                release: RELEASE,
                slot,
                accountArtifactId: artifactId,
                artifact: {
                    ...artifact,
                    body: encodePlainArtifactStoredContent({ body: "malformed archive" }),
                },
            },
        })).rejects.toMatchObject({ code: "plugin_ui_artifact_invalid_content" });
        await expect(db.accountPluginUiArtifact.count()).resolves.toBe(0);
        await expect(db.artifact.count()).resolves.toBe(0);

        const published = await service.publishUiArtifact({
            accountId: ACCOUNT_ID,
            input: {
                release: RELEASE,
                slot,
                accountArtifactId: artifactId,
                artifact,
            },
        });

        expect(published).toMatchObject({
            outcome: "created",
            link: {
                release: RELEASE,
                artifactId: slot.artifactId,
                accountArtifactId: artifactId,
                hostUiApiRange: slot.hostUiApiRange,
            },
        });
        await expect(service.readUiArtifact({
            accountId: ACCOUNT_ID,
            input: {
                release: RELEASE,
                contributionId: slot.contributionId,
                artifactId: slot.artifactId,
                tier: slot.tier,
                platform: slot.platform,
            },
        })).resolves.toMatchObject({
            link: {
                artifactId: slot.artifactId,
                accountArtifactId: artifactId,
                hostUiApiRange: slot.hostUiApiRange,
            },
            artifact: {
                header: artifact.header,
                body: artifact.body,
            },
        });
        await expect(service.readIntent({
            accountId: ACCOUNT_ID,
            input: { pluginId: PLUGIN_ID },
        })).resolves.toMatchObject({
            release: { uiSlots: [slot] },
            uiArtifacts: [{
                release: RELEASE,
                artifactId: slot.artifactId,
                accountArtifactId: artifactId,
                hostUiApiRange: slot.hostUiApiRange,
            }],
        });
        await expect(db.accountPluginUiArtifact.count()).resolves.toBe(1);
        await expect(db.artifact.count()).resolves.toBe(1);
        await expect(db.accountChange.findMany({
            where: { accountId: ACCOUNT_ID },
            select: { kind: true, entityId: true },
        })).resolves.toEqual([{
            kind: "pluginDomain",
            entityId: `pluginDomain/${PLUGIN_ID}/availability`,
        }]);
        await expect(service.publishUiArtifact({
            accountId: ACCOUNT_ID,
            input: {
                release: RELEASE,
                slot,
                accountArtifactId: "00000000-0000-4000-8000-000000000003",
                artifact,
            },
        })).resolves.toMatchObject({
            outcome: "rejoined",
            link: { accountArtifactId: artifactId },
        });
        await expect(db.artifact.findUnique({
            where: { id: "00000000-0000-4000-8000-000000000003" },
        })).resolves.toBeNull();
        await expect(service.publishUiArtifact({
            accountId: ACCOUNT_ID,
            input: {
                release: RELEASE,
                slot,
                accountArtifactId: artifactId,
                artifact,
            },
        })).resolves.toMatchObject({ outcome: "rejoined", link: { accountArtifactId: artifactId } });
        await expect(service.publishUiArtifact({
            accountId: ACCOUNT_ID,
            input: {
                release: RELEASE,
                slot,
                accountArtifactId: "00000000-0000-4000-8000-000000000002",
                artifact: {
                    header: Buffer.from([1, 2, 3]).toString("base64"),
                    body: Buffer.from([4, 5, 6]).toString("base64"),
                    dataEncryptionKey: Buffer.from([7, 8, 9]).toString("base64"),
                },
            },
        })).rejects.toMatchObject({ code: "plugin_ui_artifact_conflict" });
        await expect(service.publishUiArtifact({
            accountId: ACCOUNT_ID,
            input: {
                release: RELEASE,
                slot,
                accountArtifactId: "00000000-0000-4000-8000-000000000002",
                artifact,
            },
        })).resolves.toMatchObject({ outcome: "rejoined", link: { accountArtifactId: artifactId } });
        await expect(service.publishUiArtifact({
            accountId: ACCOUNT_ID,
            input: {
                release: RELEASE,
                slot,
                accountArtifactId: artifactId,
                artifact: {
                    ...artifact,
                    // Same valid logical archive, deliberately encoded with
                    // different stored header bytes: rejoin is byte-exact.
                    header: encodePlainArtifactStoredContent({
                        artifactGraph: archive.header.artifactGraph,
                        title: archive.header.title,
                        kind: archive.header.kind,
                        v: archive.header.v,
                    }),
                },
            },
        })).rejects.toMatchObject({ code: "plugin_ui_artifact_conflict" });
        await expect(db.artifact.count()).resolves.toBe(1);

        await db.accountPluginIntent.update({
            where: {
                accountId_pluginId: {
                    accountId: ACCOUNT_ID,
                    pluginId: PLUGIN_ID,
                },
            },
            data: {
                enabled: false,
                offlineUiHosting: "disabled",
            },
        });
        const exactReadInput = {
            release: RELEASE,
            contributionId: slot.contributionId,
            artifactId: slot.artifactId,
            tier: slot.tier,
            platform: slot.platform,
        } as const;
        await expect(service.readUiArtifact({
            accountId: ACCOUNT_ID,
            input: exactReadInput,
        })).rejects.toMatchObject({ code: "plugin_ui_artifact_hosting_not_opted_in" });
        await expect(service.readUiArtifact({
            accountId: ACCOUNT_ID,
            input: {
                ...exactReadInput,
                purpose: "candidatePreparation",
                expectedArtifactDigest: slot.artifactDigest,
            },
        })).resolves.toMatchObject({
            link: {
                release: RELEASE,
                contributionId: slot.contributionId,
                artifactId: slot.artifactId,
                accountArtifactId: artifactId,
                artifactDigest: slot.artifactDigest,
            },
        });
        await expect(service.readUiArtifact({
            accountId: ACCOUNT_ID,
            input: {
                ...exactReadInput,
                purpose: "candidatePreparation",
                expectedArtifactDigest: `sha256:${"f".repeat(64)}`,
            },
        })).rejects.toMatchObject({ code: "plugin_release_content_conflict" });
    });

    it("refuses hosted publish and exact read while the operator has not enabled Artifact hosting", async () => {
        await seedAccountAndMachine();
        const hostingEnabled = operations();
        const { graph, archive } = createBrowserArtifactArchive();
        const slot = {
            ...releaseFacts().uiSlots[0]!,
            artifactDigest: graph.digest,
        };
        const hostingDisabled = createPluginAvailabilityOperations({
            resolveHostingCapability: () => ({ enabled: false }),
            resolveServerIdentityId: async () => SERVER_IDENTITY_ID,
        });
        await hostingEnabled.publishRelease({
            accountId: ACCOUNT_ID,
            input: {
                facts: releaseFacts({ uiSlots: [slot] }),
                sourceClass: "registryPackage",
            },
        });
        await db.accountPluginIntent.create({
            data: {
                accountId: ACCOUNT_ID,
                pluginId: PLUGIN_ID,
                desiredVersion: RELEASE.version,
                enabled: true,
                offlineUiHosting: "enabled",
                writableCollections: [],
                revision: BigInt(1),
            },
        });
        const artifactId = "00000000-0000-4000-8000-000000000009";
        const publishInput = {
            release: RELEASE,
            slot,
            accountArtifactId: artifactId,
            artifact: {
                header: encodePlainArtifactStoredContent(archive.header),
                body: encodePlainArtifactStoredContent({
                    body: encodePluginUiArtifactArchiveBodyV1(archive.body),
                }),
                dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
            },
        } as const;

        // Present-user hosting intent is enabled; only the operator capability is off.
        await expect(hostingDisabled.publishUiArtifact({
            accountId: ACCOUNT_ID,
            input: publishInput,
        })).rejects.toMatchObject({ code: "plugin_ui_artifact_hosting_unsupported" });
        await expect(db.artifact.count()).resolves.toBe(0);
        await expect(db.accountPluginUiArtifact.count()).resolves.toBe(0);

        // Positive twin: the identical envelope commits once the operator supports hosting.
        await expect(hostingEnabled.publishUiArtifact({
            accountId: ACCOUNT_ID,
            input: publishInput,
        })).resolves.toMatchObject({ outcome: "created", link: { accountArtifactId: artifactId } });

        const exactReadInput = {
            release: RELEASE,
            contributionId: slot.contributionId,
            artifactId: slot.artifactId,
            tier: slot.tier,
            platform: slot.platform,
        } as const;
        await expect(hostingEnabled.readUiArtifact({
            accountId: ACCOUNT_ID,
            input: exactReadInput,
        })).resolves.toMatchObject({ link: { accountArtifactId: artifactId } });
        // A committed archive stays behind the same typed unsupported result.
        await expect(hostingDisabled.readUiArtifact({
            accountId: ACCOUNT_ID,
            input: exactReadInput,
        })).rejects.toMatchObject({ code: "plugin_ui_artifact_hosting_unsupported" });
    });

    it("keeps an E2EE UI archive opaque to Availability while exact qualified read and removal use the generic Artifact owner", async () => {
        await seedAccountAndMachine({ encryptionMode: "e2ee" });
        const service = operations();
        await service.publishRelease({
            accountId: ACCOUNT_ID,
            input: { facts: releaseFacts(), sourceClass: "registryPackage" },
        });
        await db.accountPluginIntent.create({
            data: {
                accountId: ACCOUNT_ID,
                pluginId: PLUGIN_ID,
                desiredVersion: RELEASE.version,
                enabled: true,
                offlineUiHosting: "enabled",
                writableCollections: [],
                revision: BigInt(1),
            },
        });
        const slot = releaseFacts().uiSlots[0]!;
        const { artifact, published } = await sealedArchive();

        await expect(service.publishUiArtifact({
            accountId: ACCOUNT_ID,
            input: {
                release: RELEASE,
                slot,
                accountArtifactId: "00000000-0000-4000-8000-000000000003",
                artifact: published,
            },
        })).resolves.toMatchObject({ outcome: "created" });
        await expect(service.readUiArtifact({
            accountId: ACCOUNT_ID,
            input: {
                release: RELEASE,
                contributionId: slot.contributionId,
                artifactId: slot.artifactId,
                tier: slot.tier,
                platform: slot.platform,
            },
        })).resolves.toMatchObject({ artifact });
        // Same-ID replay is byte-exact. A fresh publication identity rejoins
        // the classified slot even when the client reseals equivalent bytes.
        await expect(service.publishUiArtifact({
            accountId: ACCOUNT_ID,
            input: {
                release: RELEASE,
                slot,
                accountArtifactId: "00000000-0000-4000-8000-000000000003",
                artifact,
            },
        })).resolves.toMatchObject({
            outcome: "rejoined",
            link: { accountArtifactId: "00000000-0000-4000-8000-000000000003" },
        });
        await expect(service.publishUiArtifact({
            accountId: ACCOUNT_ID,
            input: {
                release: RELEASE,
                slot,
                accountArtifactId: "00000000-0000-4000-8000-000000000004",
                artifact: (await sealedArchive([11, 12, 13], [14, 15, 16])).published,
            },
        })).resolves.toMatchObject({
            outcome: "rejoined",
            link: { accountArtifactId: "00000000-0000-4000-8000-000000000003" },
        });
        await expect(service.publishUiArtifact({
            accountId: ACCOUNT_ID,
            input: {
                release: RELEASE,
                slot,
                accountArtifactId: "00000000-0000-4000-8000-000000000003",
                artifact: {
                    ...artifact,
                    body: Buffer.from([4, 5, 7]).toString("base64"),
                },
            },
        })).rejects.toMatchObject({ code: "plugin_ui_artifact_conflict" });
        await expect(db.artifact.count()).resolves.toBe(1);
        await expect(db.accountPluginUiArtifact.count()).resolves.toBe(1);
        await expect(service.removeUiArtifact({
            accountId: ACCOUNT_ID,
            input: {
                release: RELEASE,
                contributionId: slot.contributionId,
                artifactId: slot.artifactId,
                tier: slot.tier,
                platform: slot.platform,
            },
        })).resolves.toMatchObject({ removed: true });
        await expect(db.accountPluginUiArtifact.count()).resolves.toBe(0);
        await expect(db.artifact.count()).resolves.toBe(0);
        await expect(service.readUiArtifact({
            accountId: ACCOUNT_ID,
            input: {
                release: RELEASE,
                contributionId: slot.contributionId,
                artifactId: slot.artifactId,
                tier: slot.tier,
                platform: slot.platform,
            },
        })).rejects.toMatchObject({ code: "plugin_ui_artifact_not_found" });
    });

    it.each([false, true])("rejects an Artifact id already owned outside the qualified UI slot (occupied: %s)", async (occupied) => {
        await seedAccountAndMachine();
        const service = operations();
        const { graph, archive } = createBrowserArtifactArchive();
        const slot = { ...releaseFacts().uiSlots[0]!, artifactDigest: graph.digest };
        await service.publishRelease({
            accountId: ACCOUNT_ID,
            input: { facts: releaseFacts({ uiSlots: [slot] }), sourceClass: "registryPackage" },
        });
        await db.accountPluginIntent.create({
            data: {
                accountId: ACCOUNT_ID,
                pluginId: PLUGIN_ID,
                desiredVersion: RELEASE.version,
                enabled: true,
                offlineUiHosting: "enabled",
                writableCollections: [],
                revision: BigInt(1),
            },
        });
        const artifactId = "00000000-0000-4000-8000-000000000019";
        await db.artifact.create({
            data: {
                id: artifactId,
                accountId: ACCOUNT_ID,
                header: Buffer.from([1]),
                headerVersion: 1,
                body: Buffer.from([2]),
                bodyVersion: 1,
                dataEncryptionKey: Buffer.from([3]),
                seq: 0,
            },
        });
        if (occupied) {
            await service.publishUiArtifact({
                accountId: ACCOUNT_ID,
                input: {
                    release: RELEASE,
                    slot,
                    accountArtifactId: "00000000-0000-4000-8000-000000000020",
                    artifact: {
                        header: encodePlainArtifactStoredContent(archive.header),
                        body: encodePlainArtifactStoredContent({ body: encodePluginUiArtifactArchiveBodyV1(archive.body) }),
                        dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
                    },
                },
            });
        }
        await expect(service.publishUiArtifact({
            accountId: ACCOUNT_ID,
            input: {
                release: RELEASE,
                slot,
                accountArtifactId: artifactId,
                artifact: {
                    header: encodePlainArtifactStoredContent(archive.header),
                    body: encodePlainArtifactStoredContent({
                        body: encodePluginUiArtifactArchiveBodyV1(archive.body),
                    }),
                    dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
                },
            },
        })).rejects.toMatchObject({ code: "plugin_ui_artifact_conflict" });
        await expect(db.accountPluginUiArtifact.count()).resolves.toBe(occupied ? 1 : 0);
        await expect(db.artifact.count()).resolves.toBe(occupied ? 2 : 1);
    });

    it("refreshes an older hosted UI archive once the installed computer can publish its own seal", async () => {
        const keys = tweetnacl.box.keyPair();
        await seedAccountAndMachine({ encryptionMode: "e2ee", contentPublicKey: keys.publicKey });
        const recoverySecret = tweetnacl.randomBytes(32);
        await db.account.update({ where: { id: ACCOUNT_ID },
            data: createSignedAccountContentBinding(keys.publicKey, tweetnacl.sign.keyPair.fromSeed(recoverySecret)) });
        const enrollment = await enrollE2eeFixtureAccount(ACCOUNT_ID, recoverySecret);
        const recipient = await requireOwnAccountSealRecipientV1({
            homeId: enrollment.binding.homeId, signedXWingRecipient: enrollment,
            own: { accountId: ACCOUNT_ID, xWingPublicKey: Buffer.from(enrollment.binding.xWingDraft11Pk, "base64url") },
        });
        const service = operations();
        const fixture = createHostedReleaseFixture({ version: RELEASE.version, ordinal: 1 });
        await publishHostedRelease(service, fixture);
        await selectHostedRelease(service, fixture, null);
        const envelope = (dataEncryptionKey: string) => {
            return {
                header: Buffer.from([1, 2, 3]).toString("base64"),
                body: Buffer.from([4, 5, 6]).toString("base64"),
                dataEncryptionKey,
                expectedOwnerContentPublicKeyFingerprint: recipient.recipient.bindingFingerprint,
            };
        };
        const old = envelope((await sealAccountRecipientDataKey({
            recipient, purpose: 'artifact', dataKey: tweetnacl.randomBytes(32), randomBytes: tweetnacl.randomBytes,
        })).encryptedDataKey);
        const request = { release: fixture.ref, slot: fixture.slot };
        await expect(service.publishUiArtifact({
            accountId: ACCOUNT_ID, input: { ...request, accountArtifactId: fixture.uiArtifactId, artifact: old },
        })).resolves.toMatchObject({ outcome: "created" });
        const read = { accountId: ACCOUNT_ID, input: { pluginIds: [PLUGIN_ID], omitUiArchivesWithoutOwnerSeal: true } };
        await expect(service.listIntentIds(read)).resolves.toMatchObject({ failedPluginIds: [], intentReads: [{ response: { uiArtifacts: [] } }] });
        await expect(service.readIntent({ accountId: ACCOUNT_ID, input: { pluginId: PLUGIN_ID } }))
            .resolves.toMatchObject({ uiArtifacts: [{ accountArtifactId: fixture.uiArtifactId }] });

        const authored = envelope(Buffer.from(sealOwnResourceDataKeyEnvelopeV1({
            purpose: 'artifact', dataKey: tweetnacl.randomBytes(32),
            contentRoot: deriveAccountContentRootV2(recoverySecret), randomBytes: tweetnacl.randomBytes,
        })).toString("base64"));
        const replacementId = randomUUID();
        await expect(service.publishUiArtifact({
            accountId: ACCOUNT_ID, input: { ...request, accountArtifactId: replacementId, artifact: authored },
        })).resolves.toMatchObject({ outcome: "created", link: { accountArtifactId: replacementId } });
        await expect(service.listIntentIds(read)).resolves.toMatchObject({
            failedPluginIds: [], intentReads: [{ response: { uiArtifacts: [{ accountArtifactId: replacementId }] } }],
        });
        await expect(service.publishUiArtifact({
            accountId: ACCOUNT_ID, input: { ...request, accountArtifactId: randomUUID(), artifact: old },
        })).resolves.toMatchObject({ outcome: "rejoined", link: { accountArtifactId: replacementId } });
        await expect(db.accountPluginUiArtifact.count()).resolves.toBe(1);
        await expect(db.artifact.count()).resolves.toBe(1);
    });

    it.each([false, true])("rechecks current hosting intent when recovering a slot uniqueness race (withdrawn: %s)", async (withdrawn) => {
        await seedAccountAndMachine();
        const service = operations();
        const fixture = createHostedReleaseFixture({ version: RELEASE.version, ordinal: 1 });
        await publishHostedRelease(service, fixture);
        await selectHostedRelease(service, fixture, null);
        const request = {
            accountId: ACCOUNT_ID,
            input: {
                release: fixture.ref,
                slot: fixture.slot,
                accountArtifactId: fixture.uiArtifactId,
                artifact: fixture.uiArtifact,
            },
        };
        // Inject the database's losing-writer outcome after another real
        // transaction commits the winner; internal Availability logic is real.
        const runTransaction = db.$transaction;
        const losingTransaction = vi.fn(runTransaction).mockImplementationOnce(async () => {
            await service.publishUiArtifact(request);
            if (withdrawn) {
                await db.accountPluginIntent.update({
                    where: { accountId_pluginId: { accountId: ACCOUNT_ID, pluginId: PLUGIN_ID } },
                    data: { offlineUiHosting: "disabled" },
                });
            }
            throw Object.assign(new Error("Unique slot conflict"), { code: "P2002" });
        });
        // The DB adapter's generic overloads are lost by Vitest's mock type.
        db.$transaction = losingTransaction as unknown as typeof db.$transaction;
        try {
            const retry = service.publishUiArtifact({
                ...request,
                input: { ...request.input, accountArtifactId: "00000000-0000-4000-8000-000000000099" },
            });
            if (withdrawn) {
                await expect(retry).rejects.toMatchObject({ code: "plugin_ui_artifact_hosting_not_opted_in" });
            } else {
                await expect(retry).resolves.toMatchObject({ outcome: "rejoined", link: { accountArtifactId: fixture.uiArtifactId } });
            }
            await expect(db.artifact.count()).resolves.toBe(1);
            await expect(db.accountPluginUiArtifact.count()).resolves.toBe(1);
        } finally {
            db.$transaction = runTransaction;
        }
    });

    it("publishes and rereads the exact release-declared package Asset archive built under another locale through one protected Artifact link", async ({ onTestFinished }) => {
        await seedAccountAndMachine();
        const service = operations();
        const manifest = {
            schemaVersion: 2,
            id: PLUGIN_ID,
            version: RELEASE.version,
            displayName: "Availability fixture",
            engines: { happier: "^1.0.0" },
            runtime: { apiVersion: 1 },
            contributes: {
                resources: [{
                    id: "chart",
                    kind: "asset",
                    path: "assets/chart.png",
                    contentType: "image/png",
                }, {
                    id: "css",
                    kind: "asset",
                    path: "assets/style.css",
                    contentType: "text/css",
                }],
            },
        };
        const compare = vi.spyOn(String.prototype, "localeCompare");
        onTestFinished(() => { compare.mockRestore(); });
        const builderCollation = new Intl.Collator("cs-CZ");
        compare.mockImplementation(function (this: string, right) { return builderCollation.compare(this, right); });
        const archive = createPackageAssetArchiveV1({
            manifest,
            files: [{
                path: "assets/chart.png",
                bytes: new Uint8Array([137, 80, 78, 71]),
            }, {
                path: "assets/style.css",
                bytes: new TextEncoder().encode("body {}"),
            }],
        });
        const serverCollation = new Intl.Collator("en-US");
        compare.mockImplementation(function (this: string, right) { return serverCollation.compare(this, right); });
        if (!archive) throw new Error("Expected package Asset archive fixture");
        const facts = releaseFacts({
            normalizedManifest: manifest,
            packageAssetArchive: archive.descriptor,
        });
        await service.publishRelease({
            accountId: ACCOUNT_ID,
            input: { facts, sourceClass: "registryPackage" },
        });
        await db.accountPluginIntent.create({
            data: {
                accountId: ACCOUNT_ID,
                pluginId: PLUGIN_ID,
                desiredVersion: RELEASE.version,
                enabled: true,
                offlineUiHosting: "enabled",
                writableCollections: [],
                revision: BigInt(1),
            },
        });
        const artifactId = "00000000-0000-4000-8000-000000000004";
        const artifact = {
            header: encodePlainArtifactStoredContent(archive.header),
            body: encodePlainArtifactStoredContent({
                body: encodePackageAssetArchiveBodyV1(archive.body),
            }),
            dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
        };
        await expect(service.publishPackageAsset({
            accountId: ACCOUNT_ID,
            input: { release: RELEASE, artifactId, artifact },
        })).resolves.toMatchObject({
            outcome: "created",
            link: {
                release: RELEASE,
                artifactId,
                descriptor: archive.descriptor,
            },
        });
        await expect(service.readPackageAsset({
            accountId: ACCOUNT_ID,
            input: { release: RELEASE },
        })).resolves.toMatchObject({
            link: {
                release: RELEASE,
                artifactId,
                descriptor: archive.descriptor,
            },
            artifact,
        });
        await expect(service.publishPackageAsset({
            accountId: ACCOUNT_ID,
            input: { release: RELEASE, artifactId, artifact },
        })).resolves.toMatchObject({ outcome: "rejoined" });
        // A fresh publisher rejoins the immutable release link without
        // repointing it or persisting another Artifact.
        await expect(service.publishPackageAsset({
            accountId: ACCOUNT_ID,
            input: {
                release: RELEASE,
                artifactId: "00000000-0000-4000-8000-000000000005",
                artifact,
            },
        })).resolves.toMatchObject({ outcome: "rejoined", link: { artifactId } });
        expect(await db.artifact.count({ where: { accountId: ACCOUNT_ID } })).toBe(1);
        await expect(service.readIntent({ accountId: ACCOUNT_ID, input: { pluginId: PLUGIN_ID } }))
            .resolves.toMatchObject({ packageAssets: [{ release: RELEASE, artifactId, descriptor: archive.descriptor }] });
        await expect(service.publishPackageAsset({
            accountId: ACCOUNT_ID,
            input: {
                release: RELEASE,
                artifactId: "00000000-0000-4000-8000-000000000005",
                artifact: { ...artifact, body: encodePlainArtifactStoredContent({ body: "different bytes" }) },
            },
        })).rejects.toMatchObject({ code: "plugin_package_asset_invalid_content" });
        await expect(service.publishPackageAsset({
            accountId: ACCOUNT_ID,
            input: {
                release: RELEASE,
                artifactId,
                artifact: {
                    ...artifact,
                    body: encodePlainArtifactStoredContent({ body: "different bytes" }),
                },
            },
        })).rejects.toMatchObject({ code: "plugin_package_asset_conflict" });

        await db.accountPluginIntent.update({
            where: { accountId_pluginId: { accountId: ACCOUNT_ID, pluginId: PLUGIN_ID } },
            data: { enabled: false },
        });
        await expect(service.readPackageAsset({
            accountId: ACCOUNT_ID,
            input: { release: RELEASE },
        })).rejects.toMatchObject({
            code: "plugin_package_asset_hosting_not_opted_in",
        });
        await expect(service.removePackageAsset({ accountId: "another-account", input: { release: RELEASE } }))
            .rejects.toMatchObject({ code: "plugin_package_asset_not_found" });
        await expect(service.removePackageAsset({ accountId: ACCOUNT_ID, input: { release: RELEASE } }))
            .resolves.toMatchObject({ removed: true, link: { artifactId } });
        expect(await db.artifact.count({ where: { accountId: ACCOUNT_ID } })).toBe(0);
        expect(await db.accountPluginRelease.findFirst({ where: { accountId: ACCOUNT_ID } }))
            .toMatchObject({ packageAssetArtifactId: null });
    });

    it("keeps package Asset archive bytes opaque for E2EE Accounts while currentness remains server-owned", async () => {
        await seedAccountAndMachine({ encryptionMode: "e2ee" });
        const service = operations();
        await service.publishRelease({
            accountId: ACCOUNT_ID,
            input: { facts: releaseFacts(), sourceClass: "registryPackage" },
        });
        await db.accountPluginIntent.create({
            data: {
                accountId: ACCOUNT_ID,
                pluginId: PLUGIN_ID,
                desiredVersion: RELEASE.version,
                enabled: true,
                offlineUiHosting: "enabled",
                writableCollections: [],
                revision: BigInt(1),
            },
        });
        const { artifact, published } = await sealedArchive();

        await expect(service.publishPackageAsset({
            accountId: ACCOUNT_ID,
            input: {
                release: RELEASE,
                artifactId: "00000000-0000-4000-8000-000000000005",
                artifact: published,
            },
        })).resolves.toMatchObject({ outcome: "created" });
        await expect(service.readPackageAsset({
            accountId: ACCOUNT_ID,
            input: { release: RELEASE },
        })).resolves.toMatchObject({ artifact });
        const { published: freshArtifact } = await sealedArchive([11, 12, 13], [14, 15, 16]);
        await expect(service.publishPackageAsset({
            accountId: ACCOUNT_ID,
            input: { release: RELEASE, artifactId: "00000000-0000-4000-8000-000000000006", artifact: freshArtifact },
        })).resolves.toMatchObject({ outcome: "rejoined", link: { artifactId: "00000000-0000-4000-8000-000000000005" } });
        expect(await db.artifact.count({ where: { accountId: ACCOUNT_ID } })).toBe(1);
        await expect(service.readPackageAsset({ accountId: ACCOUNT_ID, input: { release: RELEASE } }))
            .resolves.toMatchObject({ artifact });
        await expect(service.publishPackageAsset({
            accountId: ACCOUNT_ID,
            input: {
                release: RELEASE,
                artifactId: "00000000-0000-4000-8000-000000000006",
                artifact: {
                    header: encodePlainArtifactStoredContent({ title: "wrong mode" }),
                    body: encodePlainArtifactStoredContent({ body: "wrong mode" }),
                    dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
                },
            },
        })).rejects.toMatchObject({ code: "plugin_package_asset_conflict" });
    });

    it("keeps unchanged-Collection release metadata while retaining hosted archives only for selected and prior across A -> B -> C", async () => {
        await seedAccountAndMachine();
        const service = operations();
        const fixtures = ["1.0.0", "2.0.0", "3.0.0"].map((version, index) => (
            createHostedReleaseFixture({
                version,
                ordinal: index + 1,
                includeCollection: true,
            })
        ));
        for (const [index, fixture] of fixtures.entries()) {
            await publishHostedRelease(service, fixture);
            if (index === 0) {
                const contract = await db.pluginCollectionContract.findFirstOrThrow({
                    where: {
                        pluginId: PLUGIN_ID,
                        collectionId: "tasks",
                        schemaVersion: 1,
                        contractDigest: fixture.collectionContracts[0]!.contractDigest,
                    },
                    select: { id: true },
                });
                await db.pluginCollectionRow.create({
                    data: {
                        accountId: ACCOUNT_ID,
                        pluginId: PLUGIN_ID,
                        collectionId: "tasks",
                        rowId: "retained-task",
                        schemaVersion: 1,
                        revision: 1,
                        contractId: contract.id,
                        contractDigest: fixture.collectionContracts[0]!.contractDigest,
                        contentEnvelope: {
                            t: "plain",
                            v: { id: "retained-task", status: "open" },
                        },
                    },
                });
            }
            await selectHostedRelease(
                service,
                fixture,
                index === 0 ? null : String(index - 1),
            );
            await hostReleaseArchives(service, fixture);
        }

        await expect(db.accountPluginRelease.findMany({
            where: { accountId: ACCOUNT_ID, pluginId: PLUGIN_ID },
            select: {
                version: true,
                packageAssetArtifactId: true,
                uiArtifacts: { select: { artifactId: true } },
            },
            orderBy: { version: "asc" },
        })).resolves.toEqual([
            { version: "1.0.0", packageAssetArtifactId: null, uiArtifacts: [] },
            {
                version: "2.0.0",
                packageAssetArtifactId: fixtures[1]!.packageArtifactId,
                uiArtifacts: [{ artifactId: fixtures[1]!.uiArtifactId }],
            },
            {
                version: "3.0.0",
                packageAssetArtifactId: fixtures[2]!.packageArtifactId,
                uiArtifacts: [{ artifactId: fixtures[2]!.uiArtifactId }],
            },
        ]);
        await expect(db.accountPluginUiArtifact.count()).resolves.toBe(2);
        await expect(db.artifact.count({ where: { accountId: ACCOUNT_ID } })).resolves.toBe(4);
    });

    it("prunes hosted archives independently of nonmonotonic release creation order", async () => {
        await seedAccountAndMachine();
        const service = operations();
        const fixtures = new Map(
            ["2.0.0", "1.0.0", "3.0.0"].map((version, index) => {
                const fixture = createHostedReleaseFixture({
                    version,
                    ordinal: index + 4,
                });
                return [version, fixture] as const;
            }),
        );
        for (const fixture of fixtures.values()) {
            await publishHostedRelease(service, fixture);
        }
        for (const [index, version] of ["1.0.0", "2.0.0", "3.0.0"].entries()) {
            const fixture = fixtures.get(version);
            if (!fixture) throw new Error(`Missing ${version} fixture`);
            await selectHostedRelease(
                service,
                fixture,
                index === 0 ? null : String(index - 1),
            );
            await hostReleaseArchives(service, fixture);
        }

        const first = fixtures.get("1.0.0")!;
        const second = fixtures.get("2.0.0")!;
        const third = fixtures.get("3.0.0")!;
        await expect(db.accountPluginRelease.findMany({
            where: { accountId: ACCOUNT_ID, pluginId: PLUGIN_ID },
            select: {
                version: true,
                packageAssetArtifactId: true,
                uiArtifacts: { select: { artifactId: true } },
            },
            orderBy: { version: "asc" },
        })).resolves.toEqual([
            { version: "1.0.0", packageAssetArtifactId: null, uiArtifacts: [] },
            {
                version: "2.0.0",
                packageAssetArtifactId: second.packageArtifactId,
                uiArtifacts: [{ artifactId: second.uiArtifactId }],
            },
            {
                version: "3.0.0",
                packageAssetArtifactId: third.packageArtifactId,
                uiArtifacts: [{ artifactId: third.uiArtifactId }],
            },
        ]);
        await expect(db.artifact.findMany({
            where: { accountId: ACCOUNT_ID },
            select: { id: true },
            orderBy: { id: "asc" },
        })).resolves.toEqual([
            second.uiArtifactId,
            second.packageArtifactId,
            third.uiArtifactId,
            third.packageArtifactId,
        ].sort().map((id) => ({ id })));
        expect(first.uiArtifactId).not.toBe(second.uiArtifactId);
    });

    it("retains immutable release facts after archive pruning so an old coordinate can only rejoin", async () => {
        await seedAccountAndMachine();
        const service = operations();
        const fixtures = [1, 2, 3].map((ordinal) => createHostedReleaseFixture({
            version: `${ordinal}.0.0`,
            ordinal: ordinal + 3,
        }));
        for (const [index, fixture] of fixtures.entries()) {
            await publishHostedRelease(service, fixture);
            await selectHostedRelease(service, fixture, index === 0 ? null : String(index - 1));
            await hostReleaseArchives(service, fixture);
        }

        const first = fixtures[0]!;
        await expect(service.publishRelease({
            accountId: ACCOUNT_ID,
            input: { facts: first.facts, sourceClass: "registryPackage" },
        })).resolves.toMatchObject({ outcome: "rejoined" });
        const changedFirst = createHostedReleaseFixture({ version: "1.0.0", ordinal: 9 });
        await expect(service.publishRelease({
            accountId: ACCOUNT_ID,
            input: { facts: changedFirst.facts, sourceClass: "registryPackage" },
        })).rejects.toMatchObject({ code: "plugin_release_content_conflict" });
    });

    it("does not prune retained archives after the persisted Account mode stops matching their marker", async () => {
        await seedAccountAndMachine();
        const service = operations();
        const fixtures = [1, 2, 3].map((ordinal) => createHostedReleaseFixture({
            version: `${ordinal}.0.0`,
            ordinal,
        }));
        for (const [index, fixture] of fixtures.entries()) {
            await publishHostedRelease(service, fixture);
            if (index < 2) {
                await selectHostedRelease(
                    service,
                    fixture,
                    index === 0 ? null : "0",
                );
                await hostReleaseArchives(service, fixture);
            }
        }
        await db.account.update({
            where: { id: ACCOUNT_ID },
            data: {
                encryptionMode: "e2ee",
                ...createSignedAccountContentBinding(),
            },
        });

        await expect(selectHostedRelease(service, fixtures[2]!, "1"))
            .rejects.toMatchObject({
                code: "plugin_package_asset_invalid_content",
            });

        await expect(db.accountPluginIntent.findUnique({
            where: {
                accountId_pluginId: {
                    accountId: ACCOUNT_ID,
                    pluginId: PLUGIN_ID,
                },
            },
            select: { desiredVersion: true, revision: true },
        })).resolves.toMatchObject({ desiredVersion: "2.0.0", revision: BigInt(1) });
        await expect(db.artifact.count({ where: { accountId: ACCOUNT_ID } }))
            .resolves.toBe(4);
        await expect(db.accountPluginUiArtifact.count()).resolves.toBe(2);
    });

    it("rejects qualified hosted reads when stored Artifact representation disagrees with Account mode", async () => {
        await seedAccountAndMachine();
        const service = operations();
        const fixture = createHostedReleaseFixture({ version: "1.0.0", ordinal: 4 });
        await publishHostedRelease(service, fixture);
        await selectHostedRelease(service, fixture, null);
        await hostReleaseArchives(service, fixture);

        await db.artifact.updateMany({
            where: {
                accountId: ACCOUNT_ID,
                id: { in: [fixture.uiArtifactId, fixture.packageArtifactId] },
            },
            data: { dataEncryptionKey: Buffer.from([1, 2, 3]) },
        });

        const slot = fixture.facts.uiSlots[0]!;
        await expect(service.readUiArtifact({
            accountId: ACCOUNT_ID,
            input: {
                release: fixture.ref,
                contributionId: slot.contributionId,
                artifactId: slot.artifactId,
                tier: slot.tier,
                platform: slot.platform,
            },
        })).rejects.toMatchObject({ code: "plugin_ui_artifact_invalid_content" });
        await expect(service.readPackageAsset({
            accountId: ACCOUNT_ID,
            input: { release: fixture.ref },
        })).rejects.toMatchObject({ code: "plugin_package_asset_invalid_content" });
    });

    it("keeps qualified links and Artifact content when removal finds a persisted mode mismatch", async () => {
        await seedAccountAndMachine({ encryptionMode: "e2ee" });
        const service = operations();
        const facts = releaseFacts();
        const slot = facts.uiSlots[0]!;
        const uiArtifactId = "00000000-0000-4000-8000-000000000081";
        const packageArtifactId = "00000000-0000-4000-8000-000000000082";
        const { published: encryptedArtifact } = await sealedArchive();
        await service.publishRelease({
            accountId: ACCOUNT_ID,
            input: { facts, sourceClass: "registryPackage" },
        });
        await db.accountPluginIntent.create({
            data: {
                accountId: ACCOUNT_ID,
                pluginId: PLUGIN_ID,
                desiredVersion: RELEASE.version,
                enabled: true,
                offlineUiHosting: "enabled",
                writableCollections: [],
                revision: BigInt(1),
            },
        });
        await service.publishUiArtifact({
            accountId: ACCOUNT_ID,
            input: {
                release: RELEASE,
                slot,
                accountArtifactId: uiArtifactId,
                artifact: encryptedArtifact,
            },
        });
        await service.publishPackageAsset({
            accountId: ACCOUNT_ID,
            input: {
                release: RELEASE,
                artifactId: packageArtifactId,
                artifact: encryptedArtifact,
            },
        });
        await db.artifact.updateMany({
            where: { id: { in: [uiArtifactId, packageArtifactId] } },
            data: {
                dataEncryptionKey: Buffer.from(
                    ARTIFACT_PLAIN_DATA_KEY_MARKER,
                    "base64",
                ),
            },
        });

        await expect(service.removePackageAsset({
            accountId: ACCOUNT_ID,
            input: { release: RELEASE },
        })).rejects.toMatchObject({ code: "plugin_package_asset_invalid_content" });
        await expect(service.removeUiArtifact({
            accountId: ACCOUNT_ID,
            input: {
                release: RELEASE,
                contributionId: slot.contributionId,
                artifactId: slot.artifactId,
                tier: slot.tier,
                platform: slot.platform,
            },
        })).rejects.toMatchObject({ code: "plugin_ui_artifact_invalid_content" });

        const retainedArtifacts = await db.artifact.findMany({
            where: { id: { in: [uiArtifactId, packageArtifactId] } },
            select: { id: true, header: true, body: true },
            orderBy: { id: "asc" },
        });
        expect(retainedArtifacts).toHaveLength(2);
        expect(retainedArtifacts).toEqual(expect.arrayContaining([
            expect.objectContaining({
                id: uiArtifactId,
                header: new Uint8Array([1, 2, 3]),
                body: new Uint8Array([4, 5, 6]),
            }),
            expect.objectContaining({
                id: packageArtifactId,
                header: new Uint8Array([1, 2, 3]),
                body: new Uint8Array([4, 5, 6]),
            }),
        ]));
        await expect(db.accountPluginUiArtifact.count({
            where: { artifactId: uiArtifactId },
        })).resolves.toBe(1);
        await expect(db.accountPluginRelease.findFirst({
            where: { accountId: ACCOUNT_ID, pluginId: PLUGIN_ID },
            select: { packageAssetArtifactId: true },
        })).resolves.toMatchObject({
            packageAssetArtifactId: packageArtifactId,
        });
    });

    it("keeps the captured prior-version archives when a later intent mutation stays on the selected version", async () => {
        await seedAccountAndMachine();
        const service = operations();
        const first = createHostedReleaseFixture({ version: "1.0.0", ordinal: 7 });
        const second = createHostedReleaseFixture({ version: "2.0.0", ordinal: 8 });

        await publishHostedRelease(service, first);
        await selectHostedRelease(service, first, null);
        await hostReleaseArchives(service, first);
        await publishHostedRelease(service, second);
        await selectHostedRelease(service, second, "0");
        await hostReleaseArchives(service, second);

        await service.setIntent({
            accountId: ACCOUNT_ID,
            input: {
                pluginId: PLUGIN_ID,
                desiredVersion: second.ref.version,
                enabled: false,
                offlineUiHosting: "enabled",
                writableCollections: second.collectionContracts,
                expectedRevision: "1",
            },
        });

        await expect(db.accountPluginRelease.findMany({
            where: { accountId: ACCOUNT_ID, pluginId: PLUGIN_ID },
            select: {
                version: true,
                packageAssetArtifactId: true,
                uiArtifacts: { select: { artifactId: true } },
            },
            orderBy: { version: "asc" },
        })).resolves.toEqual([
            {
                version: first.ref.version,
                packageAssetArtifactId: first.packageArtifactId,
                uiArtifacts: [{ artifactId: first.uiArtifactId }],
            },
            {
                version: second.ref.version,
                packageAssetArtifactId: second.packageArtifactId,
                uiArtifacts: [{ artifactId: second.uiArtifactId }],
            },
        ]);
    });

    it("fails closed for a selected pre-feature release without an immutable package Asset descriptor", async () => {
        await seedAccountAndMachine();
        const service = operations();
        const legacyFacts = releaseFacts();
        await db.accountPluginRelease.create({
            data: {
                accountId: ACCOUNT_ID,
                pluginId: PLUGIN_ID,
                version: RELEASE.version,
                archiveDigestSha256: legacyFacts.archiveDigestSha256,
                normalizedManifest: legacyFacts.normalizedManifest,
                collectionContracts: legacyFacts.collectionContracts,
                uiSlots: legacyFacts.uiSlots,
                packageAssetArchive: null,
            },
        });
        await db.accountPluginIntent.create({
            data: {
                accountId: ACCOUNT_ID,
                pluginId: PLUGIN_ID,
                desiredVersion: RELEASE.version,
                enabled: true,
                offlineUiHosting: "enabled",
                writableCollections: [],
                revision: BigInt(1),
            },
        });

        await expect(service.readIntent({
            accountId: ACCOUNT_ID,
            input: { pluginId: PLUGIN_ID },
        })).resolves.toMatchObject({
            release: null,
            uiArtifacts: [],
        });
        await expect(service.readPackageAsset({
            accountId: ACCOUNT_ID,
            input: { release: RELEASE },
        })).rejects.toMatchObject({
            code: "plugin_package_asset_not_found",
        });
    });

    it("issues a browser frame only for the current plain exact Artifact graph", async () => {
        await seedAccountAndMachine();
        harness.resetEnv({
            HAPPIER_PLUGIN_UI_ARTIFACT_BROWSER_ORIGIN: "https://artifacts.happier.test",
            HAPPIER_WEBAPP_URL: "https://app.happier.test/base",
        });
        const service = operations();
        const { graph, archive, moduleBytes } = createBrowserArtifactArchive();
        const slot = {
            ...releaseFacts().uiSlots[0]!,
            artifactDigest: graph.digest,
        };
        await service.publishRelease({
            accountId: ACCOUNT_ID,
            input: {
                facts: releaseFacts({ uiSlots: [slot] }),
                sourceClass: "registryPackage",
            },
        });
        await db.accountPluginIntent.create({
            data: {
                accountId: ACCOUNT_ID,
                pluginId: PLUGIN_ID,
                desiredVersion: RELEASE.version,
                enabled: true,
                offlineUiHosting: "enabled",
                writableCollections: [],
                revision: BigInt(1),
            },
        });
        await service.publishUiArtifact({
            accountId: ACCOUNT_ID,
            input: {
                release: RELEASE,
                slot,
                accountArtifactId: "00000000-0000-4000-8000-000000000004",
                artifact: {
                    header: encodePlainArtifactStoredContent(archive.header),
                    body: encodePlainArtifactStoredContent({
                        body: encodePluginUiArtifactArchiveBodyV1(archive.body),
                    }),
                    dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
                },
            },
        });

        const issued = await service.issueBrowserArtifactFrame({
            accountId: ACCOUNT_ID,
            input: {
                release: RELEASE,
                contributionId: slot.contributionId,
                artifactId: slot.artifactId,
                tier: slot.tier,
                platform: slot.platform,
                expectedArtifactDigest: graph.digest,
            },
        });
        expect(issued).toMatchObject({
            url: expect.stringMatching(/^https:\/\/artifacts\.happier\.test\/v1\/plugins\/availability\/ui-artifacts\/browser\/hwb1\./u),
            expiresAt: expect.any(Number),
        });
        const capability = new URL(issued.url).pathname
            .split("/")
            .filter(Boolean)
            .pop();
        if (!capability) throw new Error("Expected browser Artifact capability path");

        const served = await service.readBrowserArtifactFrame({
            capability,
            requestPath: "assets/app.js",
            request: {
                protocol: "https",
                host: "artifacts.happier.test",
            },
        });
        expect(new TextDecoder().decode(served.bytes)).toBe(
            new TextDecoder().decode(moduleBytes),
        );
        expect(served).toMatchObject({
            contentType: "text/javascript; charset=utf-8",
            headers: expect.objectContaining({
                "Cache-Control": "no-store",
                "Referrer-Policy": "no-referrer",
                "X-Content-Type-Options": "nosniff",
            }),
        });

        const document = await service.readBrowserArtifactFrame({
            capability,
            requestPath: "index.html",
            request: { protocol: "https", host: "artifacts.happier.test" },
        });
        // Plugin UI is trusted (owner ruling 2026-10-29): the plugin's verified
        // page is served byte-for-byte, with no Artifact egress-ceiling script.
        expect(new TextDecoder().decode(document.bytes)).toBe('<script type="module" src="./assets/app.js"></script>');
        expect(document.headers["Content-Security-Policy"]).not.toMatch(/sha256-|unsafe-inline|unsafe-eval|data:/u);

        await expect(service.readBrowserArtifactFrame({
            capability,
            requestPath: "assets/app.js",
            request: {
                protocol: "https",
                host: "app.happier.test",
            },
        })).rejects.toMatchObject({
            code: "plugin_ui_artifact_not_found",
        });

        await service.removeUiArtifact({
            accountId: ACCOUNT_ID,
            input: {
                release: RELEASE,
                contributionId: slot.contributionId,
                artifactId: slot.artifactId,
                tier: slot.tier,
                platform: slot.platform,
            },
        });
        await expect(service.readBrowserArtifactFrame({
            capability,
            requestPath: "assets/app.js",
            request: {
                protocol: "https",
                host: "artifacts.happier.test",
            },
        })).rejects.toMatchObject({
            code: "plugin_ui_artifact_not_found",
        });
    });

    it("returns the exact typed browser-unavailable result for an E2EE Account before opening archive bytes", async () => {
        await seedAccountAndMachine({ encryptionMode: "e2ee" });
        const service = operations();
        const slot = releaseFacts().uiSlots[0]!;

        await expect(service.issueBrowserArtifactFrame({
            accountId: ACCOUNT_ID,
            input: {
                release: RELEASE,
                contributionId: slot.contributionId,
                artifactId: slot.artifactId,
                tier: slot.tier,
                platform: slot.platform,
                expectedArtifactDigest: slot.artifactDigest,
            },
        })).rejects.toMatchObject({
            code: "plugin_ui_artifact_browser_e2ee_unavailable",
        });
    });
});
