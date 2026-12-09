import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import fastify from "fastify";
import { serializerCompiler, validatorCompiler } from "fastify-type-provider-zod";

import {
    normalizePluginReleaseFactsV1,
    type StoredPluginWebhookDeliveryContentV1,
} from "@happier-dev/protocol";
import {
    PluginWebhookClaimResultV1Schema,
    PluginWebhookRenewResultV1Schema,
    PluginWebhookSettleResultV1Schema,
} from "@happier-dev/protocol/plugins/webhooks/deliveryV1";
import * as sessionDeliveryMuteProtocol from "@happier-dev/protocol/sessions/follow/sessionDeliveryMuteV1";

import { registerPluginWebhookIngressRoute } from "@/app/api/routes/plugins/webhooks/registerPluginWebhookIngressRoute";
import {
    changeDeliveryMute,
    readAccountDeliveryMutedForRecipientsInTx,
} from "@/app/session/follow/sessionDeliveryMuteService";
import { createPresentUserSessionAccessAuthentication } from "@/app/session/access/sessionAccessAuthentication.testkit";
import {
    sendFriendRequestNotification,
    sendFriendshipEstablishedNotification,
} from "@/app/social/friendNotification";
import { db } from "@/storage/db";
import { inReadSnapshot, inTx } from "@/storage/inTx";
import { RelationshipStatus } from "@/storage/prisma";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { captureSqlTelemetry } from "@/utils/sqlTelemetry";

import {
    claimPluginWebhookDeliveryV1,
    completePluginWebhookDeliveryV1,
    failPluginWebhookDeliveryV1,
    recoverExpiredPluginWebhookClaimsV1,
    renewPluginWebhookDeliveryV1,
} from "./claimStore";
import { extractVerifiedGitHubInstallationIdV1 } from "./githubInstallationRouting";

const SERVER_IDENTITY_ID = "srv_w34gWebhookCost1";
const NOW = new Date("2026-08-10T00:00:00.000Z");
const TARGET = {
    materialization: {
        machineId: "machine-w34g",
        materializationId: "materialization-w34g",
        pluginId: "acme.github",
    },
    machineInstallationId: "installation-w34g",
} as const;
const MACHINE_CLAIM = {
    machineId: TARGET.materialization.machineId,
    machineInstallationId: TARGET.machineInstallationId,
} as const;
const ENVELOPE: StoredPluginWebhookDeliveryContentV1 = {
    t: "plain",
    v: {
        v: 1,
        receivedAtMs: NOW.getTime(),
        contentType: "application/json",
        headers: [{ name: "x-github-event", value: "issues" }],
        rawBodyBytes: 2,
        rawBodyBase64: "e30=",
        verified: {
            verifier: "github_hmac_sha256_v1",
            providerDeliveryId: "provider-w34g-1",
            eventType: "issues",
            credentialVersionId: "credential-w34g-1",
        },
    },
};
const RELEASE_FACTS = normalizePluginReleaseFactsV1({
    ref: { pluginId: TARGET.materialization.pluginId, version: "1.0.0" },
    archiveDigestSha256: `sha256:${"a".repeat(64)}`,
    normalizedManifest: {
        schemaVersion: 2,
        id: TARGET.materialization.pluginId,
        version: "1.0.0",
        displayName: "GitHub",
        engines: { happier: "^1.0.0" },
        runtime: { apiVersion: 1 },
        entrypoints: { daemon: "./dist/index.js" },
        contributes: {
            actions: [{
                id: "handle-webhook",
                title: "Handle webhook",
                scopes: ["global"],
                surfaces: ["plugin"],
                dangerLevel: "safe",
                execution: { target: "daemon" },
            }],
            webhooks: [{
                id: "github-events",
                title: "GitHub events",
                verifier: { kind: "github_hmac_sha256_v1", routing: "accountEndpoint" },
                handlerAction: { localId: "handle-webhook" },
            }],
        },
    },
    collectionContracts: [],
    uiSlots: [],
    packageAssetArchive: {
        archiveDigestSha256: `sha256:${"d".repeat(64)}`,
        resources: [],
    },
});

async function seedWebhookFixture(accountId: string) {
    await db.accountPluginIntent.create({
        data: {
            accountId,
            pluginId: TARGET.materialization.pluginId,
            desiredVersion: "1.0.0",
            enabled: true,
            writableCollections: [],
        },
    });
    await db.accountPluginRelease.create({
        data: {
            accountId,
            pluginId: TARGET.materialization.pluginId,
            version: "1.0.0",
            archiveDigestSha256: RELEASE_FACTS.archiveDigestSha256,
            normalizedManifest: RELEASE_FACTS.normalizedManifest,
            collectionContracts: RELEASE_FACTS.collectionContracts,
            uiSlots: RELEASE_FACTS.uiSlots,
            packageAssetArchive: RELEASE_FACTS.packageAssetArchive,
        },
    });
    await db.machine.create({
        data: {
            id: TARGET.materialization.machineId,
            accountId,
            metadata: "{}",
            installationId: TARGET.machineInstallationId,
            pluginMaterializationRevision: 1n,
            operationProtocolCapabilities: {
                pluginWebhookClaim: { protocolVersions: [1] },
            },
            operationProtocolCapabilitiesRevision: 1,
        },
    });
    await db.pluginMachineMaterialization.create({
        data: {
            accountId,
            serverIdentityId: SERVER_IDENTITY_ID,
            machineId: TARGET.materialization.machineId,
            materializationId: TARGET.materialization.materializationId,
            pluginId: TARGET.materialization.pluginId,
            version: "1.0.0",
            sourceClass: "registryPackage",
            portableRelease: true,
            archiveDigestSha256: RELEASE_FACTS.archiveDigestSha256,
            uiArtifacts: [],
            enabled: true,
            trustState: "trusted",
            observedAt: NOW,
        },
    });
    const route = await db.pluginWebhookRoute.create({
        data: {
            opaqueRouteId: `wh_route_${randomUUID()}`,
            routingKind: "accountEndpoint",
            verifierKind: "github_hmac_sha256_v1",
            policyVersion: 1,
            enabled: true,
        },
    });
    const endpoint = await db.pluginWebhookEndpoint.create({
        data: {
            id: `wh_ep_w34g_${randomUUID().replace(/-/g, "").slice(0, 16)}`,
            accountId,
            routeId: route.id,
            routingKind: "accountEndpoint",
            pluginId: TARGET.materialization.pluginId,
            webhookContributionId: "github-events",
            handlerActionId: "handle-webhook",
            sourceInstanceId: "github:repo:1",
            setupKind: "accountEndpointV1",
            ensureIdempotencyKey: `ensure-${randomUUID()}`,
            ensureRequestFingerprint: "a".repeat(64),
            enabled: true,
            targetMachineId: TARGET.materialization.machineId,
            targetMachineInstallationId: TARGET.machineInstallationId,
            targetMaterializationId: TARGET.materialization.materializationId,
            targetPluginVersion: "1.0.0",
        },
    });
    await db.pluginWebhookRoute.update({
        where: { id: route.id },
        data: { accountEndpointId: endpoint.id },
    });
    return { route, endpoint };
}

describe("W34-G channels, webhooks, alerts & notifications server cost contracts (SQLite)", () => {
    let harness: LightSqliteHarness;
    const authentication = createPresentUserSessionAccessAuthentication();

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-w34g-server-cost-",
            initAuth: false,
            initEncrypt: false,
            env: {
                HAPPIER_SQL_TELEMETRY: "1",
                HAPPIER_SQL_TELEMETRY_FINGERPRINTS: "1",
                HAPPIER_SERVER_IDENTITY_ID: SERVER_IDENTITY_ID,
                HAPPIER_FEATURE_PLUGINS_WEBHOOKS__ENABLED: "1",
            },
        });
    }, 180_000);

    afterAll(async () => {
        await harness?.close();
    });

    afterEach(async () => {
        vi.restoreAllMocks();
        await harness.resetDbTables([
            () => db.pluginWebhookDelivery.deleteMany(),
            () => db.pluginWebhookEndpoint.deleteMany(),
            () => db.pluginWebhookRoute.deleteMany(),
            () => db.pluginMachineMaterialization.deleteMany(),
            () => db.accountPluginIntent.deleteMany(),
            () => db.accountPluginRelease.deleteMany(),
            () => db.userFeedItem.deleteMany(),
            () => db.userRelationship.deleteMany(),
            () => db.accountChange.deleteMany(),
            () => db.machine.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    it("claimStore: skips pre-update SELECT on explicit deadLetter fail, avoids return-literal Zod re-parses, and eliminates per-row JSON.stringify in recovery", async () => {
        const account = await db.account.create({
            data: {
                publicKey: null,
                encryptionMode: "plain",
            },
        });
        const { route, endpoint } = await seedWebhookFixture(account.id);

        const delivery = await db.pluginWebhookDelivery.create({
            data: {
                id: `wh_del_w34g_${randomUUID().replace(/-/g, "").slice(0, 16)}`,
                accountId: account.id,
                endpointId: endpoint.id,
                routeId: route.id,
                endpointRevision: endpoint.revision,
                endpointWebhookContributionId: "github-events",
                endpointHandlerActionId: "handle-webhook",
                endpointSourceInstanceId: "github:repo:1",
                verifierKind: "github_hmac_sha256_v1",
                deliveryIdentityDigest: "1".repeat(64),
                payloadKind: "plain",
                wireVersion: 1,
                payloadVersion: 1,
                state: "claimed",
                leaseId: "wh_lease_deadletter_1",
                claimedByMachineId: TARGET.materialization.machineId,
                claimedByMachineInstallationId: TARGET.machineInstallationId,
                firstClaimAt: NOW,
                executionStartedAt: NOW,
                leaseExpiresAt: new Date(NOW.getTime() + 60_000),
                attemptCount: 1,
                revision: 2,
                payload: ENVELOPE,
                payloadBytes: 64n,
                receivedAt: NOW,
                nextAttemptAt: NOW,
                metadataDeleteAt: new Date(NOW.getTime() + 86_400_000),
                targetMachineId: TARGET.materialization.machineId,
                targetMachineInstallationId: TARGET.machineInstallationId,
                targetMaterializationId: TARGET.materialization.materializationId,
                targetPluginId: TARGET.materialization.pluginId,
                targetPluginVersion: "1.0.0",
            },
        });

        const claimParseSpy = vi.spyOn(PluginWebhookClaimResultV1Schema, "parse");
        const renewParseSpy = vi.spyOn(PluginWebhookRenewResultV1Schema, "parse");
        const settleParseSpy = vi.spyOn(PluginWebhookSettleResultV1Schema, "parse");

        // 1. Explicit deadLetter failure must NOT issue a SELECT on PluginWebhookDelivery before UPDATE.
        const { result: failRes, summary: failSummary } = await captureSqlTelemetry(() =>
            failPluginWebhookDeliveryV1({
                accountId: account.id,
                deliveryId: delivery.id,
                target: TARGET,
                lease: { leaseId: "wh_lease_deadletter_1", revision: 2 },
                result: { kind: "deadLetter", code: "content_unavailable" },
                now: NOW,
            }),
        );
        expect(failRes).toEqual({ kind: "settled", state: "dead_letter" });
        const deliverySelectCount = (failSummary?.sqlFingerprints ?? [])
            .filter((fp) => fp.verb === "SELECT" && fp.table === "PluginWebhookDelivery")
            .reduce((sum, fp) => sum + fp.count, 0);
        expect(deliverySelectCount).toBe(0);
        const persisted = await db.pluginWebhookDelivery.findUniqueOrThrow({
            where: { id: delivery.id },
            select: { state: true, lastErrorCode: true },
        });
        expect(persisted).toEqual({ state: "dead_letter", lastErrorCode: "content_unavailable" });

        // 2. Idle claim / renew / complete must not re-parse server-constructed literals through Zod.
        const noneRes = await claimPluginWebhookDeliveryV1({
            accountId: account.id,
            machine: MACHINE_CLAIM,
            now: NOW,
        });
        expect(noneRes).toEqual({ kind: "none", retryAfterMs: null });
        const lostRenew = await renewPluginWebhookDeliveryV1({
            accountId: account.id,
            deliveryId: delivery.id,
            target: TARGET,
            lease: { leaseId: "wh_lease_missing", revision: 1 },
            transition: "renew",
            now: NOW,
        });
        expect(lostRenew).toEqual({ kind: "leaseLost" });
        const lostComplete = await completePluginWebhookDeliveryV1({
            accountId: account.id,
            deliveryId: delivery.id,
            target: TARGET,
            lease: { leaseId: "wh_lease_missing", revision: 1 },
            disposition: "accepted",
            now: NOW,
        });
        expect(lostComplete).toEqual({ kind: "leaseLost" });
        expect(claimParseSpy).toHaveBeenCalledTimes(0);
        expect(renewParseSpy).toHaveBeenCalledTimes(0);
        expect(settleParseSpy).toHaveBeenCalledTimes(0);

        // 3. Recovery across 16 expired claimed deliveries must not call JSON.stringify per row.
        const expiredAt = new Date(NOW.getTime() - 10_000);
        await db.pluginWebhookDelivery.createMany({
            data: Array.from({ length: 16 }, (_, index) => ({
                id: `wh_del_w34g_exp_${index}_${randomUUID().replace(/-/g, "").slice(0, 8)}`,
                accountId: account.id,
                endpointId: endpoint.id,
                routeId: route.id,
                endpointRevision: endpoint.revision,
                endpointWebhookContributionId: "github-events",
                endpointHandlerActionId: "handle-webhook",
                endpointSourceInstanceId: "github:repo:1",
                verifierKind: "github_hmac_sha256_v1",
                deliveryIdentityDigest: `${index.toString(16).padStart(2, "0")}${"2".repeat(62)}`,
                payloadKind: "plain",
                wireVersion: 1,
                payloadVersion: 1,
                state: "claimed",
                leaseId: `wh_lease_exp_${index}`,
                claimedByMachineId: TARGET.materialization.machineId,
                claimedByMachineInstallationId: TARGET.machineInstallationId,
                firstClaimAt: expiredAt,
                executionStartedAt: null,
                leaseExpiresAt: expiredAt,
                attemptCount: 0,
                revision: 1,
                payload: ENVELOPE,
                payloadBytes: 64n,
                receivedAt: expiredAt,
                nextAttemptAt: expiredAt,
                metadataDeleteAt: new Date(NOW.getTime() + 86_400_000),
                targetMachineId: TARGET.materialization.machineId,
                targetMachineInstallationId: TARGET.machineInstallationId,
                targetMaterializationId: TARGET.materialization.materializationId,
                targetPluginId: TARGET.materialization.pluginId,
                targetPluginVersion: "1.0.0",
            })),
        });
        const stringifySpy = vi.spyOn(JSON, "stringify");
        const recovered = await recoverExpiredPluginWebhookClaimsV1({ now: NOW, accountId: account.id });
        expect(recovered).toEqual({ requeued: 16, deadLettered: 0 });
        const targetTupleStringifies = stringifySpy.mock.calls.filter(
            ([arg]) => Array.isArray(arg) && arg.length === 2 && arg[0] === account.id && arg[1] === TARGET.materialization.pluginId,
        );
        expect(targetTupleStringifies).toHaveLength(0);
    });

    it("githubInstallationRouting & webhook ingress: zero per-webhook TextDecoder / Object.keys / Object.entries allocations", async () => {
        const encoder = new TextEncoder();
        const uninstallBody = encoder.encode(JSON.stringify({
            action: "deleted",
            installation: { id: 12345678 },
            sender: { id: 99 },
            repositories: [],
        }));
        const RealTextDecoder = globalThis.TextDecoder;
        let decoderConstructs = 0;
        class CountingTextDecoder extends RealTextDecoder {
            constructor(label?: string, options?: ConstructorParameters<typeof TextDecoder>[1]) {
                decoderConstructs += 1;
                super(label, options);
            }
        }
        vi.stubGlobal("TextDecoder", CountingTextDecoder);
        const keysSpy = vi.spyOn(Object, "keys");
        try {
            for (let i = 0; i < 30; i += 1) {
                const extracted = extractVerifiedGitHubInstallationIdV1(uninstallBody);
                expect(extracted).toEqual({ ok: true, installationId: "12345678", uninstall: true });
            }
            expect(decoderConstructs).toBe(0);
            expect(keysSpy).toHaveBeenCalledTimes(0);
        } finally {
            vi.unstubAllGlobals();
            keysSpy.mockRestore();
        }

        // Ingress route header & query validation burst
        const app = fastify({ logger: false });
        app.setValidatorCompiler(validatorCompiler);
        app.setSerializerCompiler(serializerCompiler);
        registerPluginWebhookIngressRoute(app as never, {
            env: { HAPPIER_FEATURE_PLUGINS_WEBHOOKS__ENABLED: "1" },
            distributedAdmission: null,
            ingest: (async () => ({ kind: "accepted" as const, deliveryId: "del-w34g-1", duplicate: false })) as never,
        });
        await app.ready();

        const entriesSpy = vi.spyOn(Object, "entries");
        const body = JSON.stringify({ ok: true });
        const headers = {
            "content-type": "application/json",
            "content-length": String(Buffer.byteLength(body)),
            "x-github-event": "issues",
            "x-github-delivery": "delivery-1",
            "x-hub-signature-256": "sha256=deadbeef",
        };
        try {
            const warm = await app.inject({ method: "POST", url: "/v1/plugins/webhooks/route_w34g", headers, payload: body });
            expect(warm.statusCode).toBe(202);
            entriesSpy.mockClear();
            for (let i = 0; i < 20; i += 1) {
                const res = await app.inject({ method: "POST", url: "/v1/plugins/webhooks/route_w34g", headers, payload: body });
                expect(res.statusCode).toBe(202);
            }
            // Before fix: 20 Object.entries calls in readHeaderBoundsV1. After fix: 0.
            expect(entriesSpy).toHaveBeenCalledTimes(0);
        } finally {
            await app.close();
        }
    });

    it("sessionDeliveryMuteService: 0 SQL on empty recipients, deduplicates duplicate recipient parses, and O(N) scope key derivation", async () => {
        // 1. Empty recipient batch must execute 0 Account SQL/ORM queries.
        const { result: emptyResult, summary: emptySummary } = await captureSqlTelemetry(() =>
            inReadSnapshot((tx) =>
                readAccountDeliveryMutedForRecipientsInTx(tx, {
                    accountIds: [],
                    candidate: { senderSessionId: "sess-1" },
                }),
            ),
        );
        expect(emptyResult.size).toBe(0);
        const emptyAccountSelects = (emptySummary?.sqlFingerprints ?? [])
            .filter((fp) => fp.table === "Account")
            .reduce((sum, fp) => sum + fp.count, 0);
        expect(emptySummary?.ormCount).toBe(0);
        expect(emptyAccountSelects).toBe(0);

        // 2. Duplicate recipients must parse mute JSON once per unique account (5 instead of 20).
        const accounts = await Promise.all(
            Array.from({ length: 5 }, (_, i) =>
                db.account.create({
                    data: {
                        publicKey: `pk-mute-${i}-${randomUUID()}`,
                        encryptionMode: "plain",
                        deliveryMutes: JSON.stringify([{ kind: "sender_session", sessionId: i === 0 ? "sess-muted" : `sess-other-${i}` }]),
                    },
                }),
            ),
        );
        const duplicatedIds = Array.from({ length: 20 }, (_, i) => accounts[i % 5]!.id);
        const parseSpy = vi.spyOn(sessionDeliveryMuteProtocol, "readPersistedFollowDeliveryMutesV1");
        const mutedByAccount = await inReadSnapshot((tx) =>
            readAccountDeliveryMutedForRecipientsInTx(tx, {
                accountIds: duplicatedIds,
                candidate: { senderSessionId: "sess-muted" },
            }),
        );
        expect(mutedByAccount.get(accounts[0]!.id)).toBe(true);
        expect(mutedByAccount.get(accounts[1]!.id)).toBe(false);
        expect(parseSpy).toHaveBeenCalledTimes(5);
        parseSpy.mockRestore();

        // 3. changeDeliveryMute with 30 existing scopes must derive scope keys O(N) (<= 32) instead of O(N log N).
        const existingScopes = Array.from({ length: 30 }, (_, i) => ({
            kind: "sender_session" as const,
            sessionId: `sess-${String(i).padStart(3, "0")}`,
        }));
        await db.account.update({
            where: { id: accounts[0]!.id },
            data: { deliveryMutes: JSON.stringify(existingScopes) },
        });
        const keySpy = vi.spyOn(sessionDeliveryMuteProtocol, "followDeliveryMuteScopeKeyV1");
        const added = await changeDeliveryMute({
            accountId: accounts[0]!.id,
            receiver: { kind: "account" },
            scope: { kind: "sender_session", sessionId: "sess-999" },
            operation: "set",
            authentication,
        });
        expect(added).toEqual({ ok: true, value: { changed: true, disposition: "muted" } });
        expect(keySpy.mock.calls.length).toBeLessThanOrEqual(32);
    });

    it("friendNotification: batches friendship-established reads & updates into <=2 UserRelationship SQL statements", async () => {
        const user1 = await db.account.create({ data: { publicKey: `pk-u1-${randomUUID()}`, encryptionMode: "plain" } });
        const user2 = await db.account.create({ data: { publicKey: `pk-u2-${randomUUID()}`, encryptionMode: "plain" } });
        await db.userRelationship.createMany({
            data: [
                { fromUserId: user1.id, toUserId: user2.id, status: RelationshipStatus.friend, lastNotifiedAt: null },
                { fromUserId: user2.id, toUserId: user1.id, status: RelationshipStatus.friend, lastNotifiedAt: null },
            ],
        });

        const { summary } = await captureSqlTelemetry(() =>
            inTx(async (tx) => {
                await sendFriendshipEstablishedNotification(tx, user1.id, user2.id);
            }),
        );
        const relFingerprints = (summary?.sqlFingerprints ?? []).filter((fp) => fp.table === "UserRelationship");
        const relTotal = relFingerprints.reduce((sum, fp) => sum + fp.count, 0);
        const relSelects = relFingerprints
            .filter((fp) => fp.verb === "SELECT")
            .reduce((sum, fp) => sum + fp.count, 0);
        const relUpdates = relFingerprints
            .filter((fp) => fp.verb === "UPDATE")
            .reduce((sum, fp) => sum + fp.count, 0);
        // Before fix: 2 SELECT + 2 UPDATE = 4 UserRelationship queries.
        // After fix: 1 batched SELECT + 1 batched UPDATE = 2 UserRelationship queries.
        expect(relTotal).toBeLessThanOrEqual(2);
        expect(relSelects).toBe(1);
        expect(relUpdates).toBe(1);

        // Verify both rows actually had lastNotifiedAt updated and feed items posted.
        const updatedRels = await db.userRelationship.findMany({
            where: { fromUserId: { in: [user1.id, user2.id] } },
            select: { fromUserId: true, lastNotifiedAt: true },
        });
        expect(updatedRels.every((r) => r.lastNotifiedAt !== null)).toBe(true);
        const feedCount = await db.userFeedItem.count({ where: { userId: { in: [user1.id, user2.id] } } });
        expect(feedCount).toBe(2);

        // Real-change control: sendFriendRequestNotification still updates lastNotifiedAt & creates feed item.
        const user3 = await db.account.create({ data: { publicKey: `pk-u3-${randomUUID()}`, encryptionMode: "plain" } });
        await db.userRelationship.create({
            data: { fromUserId: user3.id, toUserId: user1.id, status: RelationshipStatus.pending, lastNotifiedAt: null },
        });
        await inTx(async (tx) => {
            await sendFriendRequestNotification(tx, user3.id, user1.id);
        });
        const reqRel = await db.userRelationship.findUniqueOrThrow({
            where: { fromUserId_toUserId: { fromUserId: user3.id, toUserId: user1.id } },
            select: { lastNotifiedAt: true },
        });
        expect(reqRel.lastNotifiedAt).not.toBeNull();
    });
});
