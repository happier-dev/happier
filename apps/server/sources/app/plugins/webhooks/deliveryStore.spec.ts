import { beforeEach, describe, expect, it, vi } from "vitest";
import { createAccountCursorRawQueryTransactionModel, createPrismaTransactionBoundary } from "@/app/api/testkit/txHarness";
import { inTxPostgresControlStatementMock } from "@/app/api/testkit/dbMocks";

import {
    serializeStoredPluginWebhookDeliveryContentV1,
    type PluginWebhookDeliveryContentV1,
} from "@happier-dev/protocol";

const mocks = vi.hoisted(() => {
    const delivery = {
        findUnique: vi.fn(),
        findMany: vi.fn(),
        count: vi.fn(),
        create: vi.fn(),
        updateMany: vi.fn(),
    };
    // The persisted Account row the admission fence re-reads to confirm the stored envelope's recipient.
    const account = { update: vi.fn(async () => ({ seq: 123 })), findUnique: vi.fn(async () => ({
        publicKey: null, encryptionMode: "plain", contentPublicKey: null, contentPublicKeySig: null,
        accountScopedWriteV2At: null, pqRecoveryRotationProofV1: null,
    })) };
    const accountChange = { upsert: vi.fn(async () => ({})) };
    const tx = {
        account, accountChange,
        automationTrigger: { findFirst: vi.fn(async () => null), updateMany: vi.fn(async () => ({ count: 0 })) },
        pluginWebhookEndpoint: { findFirst: vi.fn(), updateMany: vi.fn() },
        pluginWebhookDelivery: delivery,
    };
    return {
        tx,
        delivery,
        acquireFence: vi.fn(),
        resolveTarget: vi.fn(),

    };
});

vi.mock("@/storage/db", () => ({
    getDbProviderFromEnv: () => "postgres",
    db: { pluginWebhookDelivery: mocks.delivery,
        $transaction: createPrismaTransactionBoundary(() => ({
            ...inTxPostgresControlStatementMock, ...mocks.tx,
            $queryRawUnsafe: (query: string, ...values: unknown[]) => query.includes('FROM "ManagedMachine"')
                ? Promise.resolve([])
                // A Home without saved settings keeps its defaults.
                : query.includes('"HomeSettings"') ? Promise.resolve([{ revision: null, policyRevision: null }])
                : createAccountCursorRawQueryTransactionModel(mocks.tx)(query, ...values),
            $queryRaw: async (query: TemplateStringsArray | { sql: string }, ...values: unknown[]) => {
                if ("raw" in query) return inTxPostgresControlStatementMock.$queryRaw(query, ...values);
                if (!query.sql.includes("AS endpoint_quota")) throw new Error("Unexpected webhook fixture SQL");
                return [{ endpoint_rows: 0, account_rows: 0, endpoint_bytes: 0n, account_bytes: 0n, terminal_rows: 0 }];
            },
        })) },
    isPrismaErrorCode: (error: unknown, code: string) => (
        typeof error === "object"
        && error !== null
        && "code" in error
        && error.code === code
    ),
}));
vi.mock("@/app/encryption/accountEncryptionTransition", () => ({
    acquireAccountEncryptionTransitionFenceInTx: mocks.acquireFence,
}));
vi.mock("@/app/encryption/accountRecipientEnvelopeReadiness", async importOriginal => ({
    ...await importOriginal<typeof import("@/app/encryption/accountRecipientEnvelopeReadiness")>(),
    readAccountSealRecipientInTx: async () => ({ kind: "plain" }),
}));
vi.mock("@/app/plugins/availability/claimableMaterializations", () => ({
    resolveCurrentClaimablePluginMachineMaterializationTx: mocks.resolveTarget,
}));
vi.mock("@/app/serverIdentity/serverIdentity", () => ({
    getOrCreateServerIdentityId: async () => "server-1",
    readCurrentServerIdentityId: async () => "server-1",
}));


import { admitPluginWebhookDeliveryV1, movePendingPluginWebhookDeliveriesV1 } from "./deliveryStore";
import { createPluginWebhookStoredEnvelopeV1 } from "./storedEnvelope";

const content: PluginWebhookDeliveryContentV1 = {
    v: 1,
    receivedAtMs: 1,
    contentType: "application/json",
    headers: [{ name: "x-github-event", value: "issues" }],
    rawBodyBytes: 2,
    rawBodyBase64: "e30=",
    verified: {
        verifier: "github_hmac_sha256_v1",
        providerDeliveryId: "provider-delivery-1",
        eventType: "issues",
        credentialVersionId: "credential-1",
    },
};

async function plainStoredEnvelope() {
    const stored = await createPluginWebhookStoredEnvelopeV1({
        recipient: { kind: "plain" },
        content,
    });
    if (!stored.ok) throw new Error("Expected a plain stored webhook envelope");
    return stored;
}

describe("plugin webhook delivery store exact-target admission", () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.delivery.findUnique.mockResolvedValue(null);
        mocks.tx.pluginWebhookEndpoint.findFirst.mockResolvedValue({
            id: "endpoint-1",
            accountId: "account-1",
            pluginId: "acme.github",
            routeId: "route-1",
            revision: 2,
            providerConfirmedAt: null,
            providerRepositoryHookId: null,
            targetMachineId: "machine-1",
            targetMachineInstallationId: "installation-1",
            targetMaterializationId: "materialization-1",
            targetPluginVersion: "1.0.0",
            webhookContributionId: "github-events",
            handlerActionId: "handle-webhook",
            sourceInstanceId: "source-1",
            route: { privateBrokerCredential: null, previousCredential: null, currentCredential: { credentialVersionId: "credential-1" } },
        });
        mocks.acquireFence.mockResolvedValue({
            status: "ready",
            account: {
                currentness: {
                    encryptionMode: "plain",
                    contentPublicKeyFingerprint: null,
                },
            },
        });
        mocks.resolveTarget.mockResolvedValue({ kind: "current", materialization: {} });
        mocks.delivery.count.mockResolvedValue(0);
        mocks.delivery.create.mockResolvedValue({ id: "delivery-1" });
        mocks.tx.pluginWebhookEndpoint.updateMany.mockResolvedValue({ count: 1 });
    });

    it("uses the authenticated server origin and freezes only the server-scoped materialization tuple", async () => {
        const wake = vi.fn();
        const stored = await plainStoredEnvelope();
        const encodedEnvelope = new TextDecoder().decode(serializeStoredPluginWebhookDeliveryContentV1(stored.envelope));
        const parse = vi.spyOn(JSON, "parse");
        let envelopeParseCount: number;
        try {
            await expect(admitPluginWebhookDeliveryV1({
                endpointId: "endpoint-1",
                expectedEndpointRevision: 2,
                routeId: "route-1",
                verifierKind: "github_hmac_sha256_v1",
                credentialVersionId: "credential-1",
                deliveryIdentityDigest: "a".repeat(64),
                stored,
                now: new Date("2026-08-10T00:00:00.000Z"),
                onCommittedWake: wake,
            })).resolves.toEqual({ kind: "admitted", deliveryId: "delivery-1" });
            envelopeParseCount = parse.mock.calls.filter(([input]) => input === encodedEnvelope).length;
        } finally {
            parse.mockRestore();
        }
        expect(envelopeParseCount).toBe(0);

        expect(mocks.resolveTarget).toHaveBeenCalledWith(expect.objectContaining({
            accountId: "account-1",
            serverIdentityId: "server-1",
            machineId: "machine-1",
            machineInstallationId: "installation-1",
            materializationId: "materialization-1",
            pluginId: "acme.github",
            version: "1.0.0",
        }));
        expect(mocks.delivery.create).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({
                targetMachineId: "machine-1",
                targetMachineInstallationId: "installation-1",
                targetMaterializationId: "materialization-1",
                targetPluginId: "acme.github",
                targetPluginVersion: "1.0.0",
                endpointRevision: 2,
                endpointWebhookContributionId: "github-events",
                endpointHandlerActionId: "handle-webhook",
                endpointSourceInstanceId: "source-1",
                payload: stored.envelope,
                payloadBytes: BigInt(Buffer.byteLength(encodedEnvelope)),
                metadataDeleteAt: new Date("2026-08-17T00:00:00.000Z"),
            }),
        }));
        expect(mocks.delivery.create.mock.calls[0]?.[0]?.data).not.toHaveProperty("targetServerIdentityId");
        expect(mocks.tx.accountChange.upsert).toHaveBeenCalledWith(expect.objectContaining({
            create: expect.objectContaining({ accountId: "account-1", cursor: 123, kind: "pluginDomain" }),
        }));
        expect(wake).toHaveBeenCalledWith({
            accountId: "account-1",
            targetMachineId: "machine-1",
            accountChangeCursor: 123,
        });
    });

    it("stamps the provider-confirmation fact exactly once, in the same transaction as the admitted row", async () => {
        await expect(admitPluginWebhookDeliveryV1({
            endpointId: "endpoint-1",
            expectedEndpointRevision: 2,
            routeId: "route-1",
            verifierKind: "github_hmac_sha256_v1",
            credentialVersionId: "credential-1",
            deliveryIdentityDigest: "a".repeat(64),
            stored: await plainStoredEnvelope(),
            now: new Date("2026-08-10T00:00:00.000Z"),
        })).resolves.toEqual({ kind: "admitted", deliveryId: "delivery-1" });

        // Readiness projections read this column; without the write an enabled
        // endpoint the provider really is delivering to stays unconfirmed.
        expect(mocks.tx.pluginWebhookEndpoint.updateMany).toHaveBeenCalledWith({
            where: { id: "endpoint-1", providerConfirmedAt: null, providerRepositoryHookId: null },
            data: { providerConfirmedAt: new Date("2026-08-10T00:00:00.000Z") },
        });

        // An endpoint already confirmed keeps its original instant.
        vi.clearAllMocks();
        mocks.delivery.findUnique.mockResolvedValue(null);
        mocks.tx.pluginWebhookEndpoint.findFirst.mockResolvedValue({
            id: "endpoint-1",
            accountId: "account-1",
            pluginId: "acme.github",
            routeId: "route-1",
            revision: 2,
            providerConfirmedAt: new Date("2026-08-01T00:00:00.000Z"),
            targetMachineId: "machine-1",
            targetMachineInstallationId: "installation-1",
            targetMaterializationId: "materialization-1",
            targetPluginVersion: "1.0.0",
            webhookContributionId: "github-events",
            handlerActionId: "handle-webhook",
            sourceInstanceId: "source-1",
            route: { privateBrokerCredential: null, previousCredential: null, currentCredential: { credentialVersionId: "credential-1" } },
        });
        mocks.acquireFence.mockResolvedValue({
            status: "ready",
            account: { currentness: { encryptionMode: "plain", contentPublicKeyFingerprint: null } },
        });
        mocks.resolveTarget.mockResolvedValue({ kind: "current", materialization: {} });
        mocks.delivery.count.mockResolvedValue(0);
        mocks.delivery.create.mockResolvedValue({ id: "delivery-2" });

        await expect(admitPluginWebhookDeliveryV1({
            endpointId: "endpoint-1",
            expectedEndpointRevision: 2,
            routeId: "route-1",
            verifierKind: "github_hmac_sha256_v1",
            credentialVersionId: "credential-1",
            deliveryIdentityDigest: "b".repeat(64),
            stored: await plainStoredEnvelope(),
            now: new Date("2026-08-11T00:00:00.000Z"),
        })).resolves.toEqual({ kind: "admitted", deliveryId: "delivery-2" });
        expect(mocks.tx.pluginWebhookEndpoint.updateMany).not.toHaveBeenCalled();
    });

    it("keeps a duplicate insert race inside the original ingress deadline", async () => {
        let releaseRead!: (row: null) => void;
        let reportSecondAttempt!: () => void;
        const pendingRead = new Promise<null>(resolve => { releaseRead = resolve; });
        const secondAttemptEntered = new Promise<void>(resolve => { reportSecondAttempt = resolve; });
        mocks.delivery.create.mockImplementationOnce(async () => {
            mocks.tx.pluginWebhookEndpoint.findFirst.mockImplementationOnce(() => {
                reportSecondAttempt();
                return pendingRead;
            });
            throw { code: "P2002" };
        });
        const result = admitPluginWebhookDeliveryV1({
            endpointId: "endpoint-1",
            expectedEndpointRevision: 2,
            routeId: "route-1",
            verifierKind: "github_hmac_sha256_v1",
            credentialVersionId: "credential-1",
            deliveryIdentityDigest: "a".repeat(64),
            stored: await plainStoredEnvelope(),
            deadlineAtMs: Date.now() + 2_000,
        }).then(value => ({ value }), error => ({ error }));
        try {
            await Promise.race([secondAttemptEntered, result.then(resolved => {
                throw new Error("Delivery did not reach duplicate recovery", { cause: resolved });
            })]);
            await expect.poll(() => Promise.race([result, Promise.resolve("pending")]), { timeout: 1_600 })
                .toMatchObject({ error: { name: "TransactionDeadlineExceededError" } });
        } finally {
            releaseRead(null);
            await result;
        }
    });

    it("restores provider confirmation from an authenticated duplicate after credential rotation", async () => {
        mocks.delivery.findUnique.mockResolvedValue({ id: "delivery-existing" });

        await expect(admitPluginWebhookDeliveryV1({
            endpointId: "endpoint-1",
            expectedEndpointRevision: 2,
            routeId: "route-1",
            verifierKind: "github_hmac_sha256_v1",
            credentialVersionId: "credential-1",
            deliveryIdentityDigest: "a".repeat(64),
            stored: await plainStoredEnvelope(),
            now: new Date("2026-08-10T00:00:00.000Z"),
        })).resolves.toEqual({ kind: "duplicate", deliveryId: "delivery-existing" });

        expect(mocks.tx.pluginWebhookEndpoint.updateMany).toHaveBeenCalledWith({
            where: { id: "endpoint-1", providerConfirmedAt: null, providerRepositoryHookId: null },
            data: { providerConfirmedAt: new Date("2026-08-10T00:00:00.000Z") },
        });
        expect(mocks.delivery.create).not.toHaveBeenCalled();
    });

    it("confirms only a delivery verified under the route's current credential", async () => {
        // A rotation cleared the confirmation and the provider has not been
        // reconfigured yet, so this delivery still carries the superseded
        // secret. It verifies during the overlap window, but it proves nothing
        // about the credential every later delivery will have to use.
        mocks.tx.pluginWebhookEndpoint.findFirst.mockResolvedValue({
            id: "endpoint-1",
            accountId: "account-1",
            pluginId: "acme.github",
            routeId: "route-1",
            revision: 2,
            providerConfirmedAt: null,
            providerRepositoryHookId: null,
            targetMachineId: "machine-1",
            targetMachineInstallationId: "installation-1",
            targetMaterializationId: "materialization-1",
            targetPluginVersion: "1.0.0",
            webhookContributionId: "github-events",
            handlerActionId: "handle-webhook",
            sourceInstanceId: "source-1",
            route: {
                privateBrokerCredential: null,
                currentCredential: { credentialVersionId: "credential-2" },
                previousCredential: {
                    credentialVersionId: "credential-1",
                    state: "previous",
                    acceptUntil: new Date("2026-08-12T00:00:00.000Z"),
                },
            },
        });

        await expect(admitPluginWebhookDeliveryV1({
            endpointId: "endpoint-1",
            expectedEndpointRevision: 2,
            routeId: "route-1",
            verifierKind: "github_hmac_sha256_v1",
            credentialVersionId: "credential-1",
            deliveryIdentityDigest: "c".repeat(64),
            stored: await plainStoredEnvelope(),
            now: new Date("2026-08-11T00:00:00.000Z"),
        })).resolves.toEqual({ kind: "admitted", deliveryId: "delivery-1" });
        expect(mocks.tx.pluginWebhookEndpoint.updateMany).not.toHaveBeenCalled();

        // Positive twin: the identical delivery under the current credential
        // does confirm, so the refusal above is the credential version and not
        // a broken confirmation write.
        await expect(admitPluginWebhookDeliveryV1({
            endpointId: "endpoint-1",
            expectedEndpointRevision: 2,
            routeId: "route-1",
            verifierKind: "github_hmac_sha256_v1",
            credentialVersionId: "credential-2",
            deliveryIdentityDigest: "d".repeat(64),
            stored: await plainStoredEnvelope(),
            now: new Date("2026-08-11T00:00:00.000Z"),
        })).resolves.toEqual({ kind: "admitted", deliveryId: "delivery-1" });
        expect(mocks.tx.pluginWebhookEndpoint.updateMany).toHaveBeenCalledWith({
            where: { id: "endpoint-1", providerConfirmedAt: null, providerRepositoryHookId: null },
            data: { providerConfirmedAt: new Date("2026-08-11T00:00:00.000Z") },
        });
    });

    it("rejects a credential that was retired after signature verification and before durable admission", async () => {
        // Signature streaming happens before this transaction. A superseded
        // credential must be checked again here so Finish, expiry, and a later
        // rotation cannot race a request that was already in flight.
        mocks.tx.pluginWebhookEndpoint.findFirst.mockResolvedValue({
            id: "endpoint-1",
            accountId: "account-1",
            pluginId: "acme.github",
            routeId: "route-1",
            revision: 2,
            providerConfirmedAt: null,
            providerRepositoryHookId: null,
            targetMachineId: "machine-1",
            targetMachineInstallationId: "installation-1",
            targetMaterializationId: "materialization-1",
            targetPluginVersion: "1.0.0",
            webhookContributionId: "github-events",
            handlerActionId: "handle-webhook",
            sourceInstanceId: "source-1",
            route: {
                privateBrokerCredential: null,
                currentCredential: { credentialVersionId: "credential-2" },
                previousCredential: null,
            },
        });

        await expect(admitPluginWebhookDeliveryV1({
            endpointId: "endpoint-1",
            expectedEndpointRevision: 2,
            routeId: "route-1",
            verifierKind: "github_hmac_sha256_v1",
            credentialVersionId: "credential-1",
            deliveryIdentityDigest: "e".repeat(64),
            stored: await plainStoredEnvelope(),
            now: new Date("2026-08-11T00:00:00.000Z"),
        })).resolves.toEqual({ kind: "endpointUnavailable" });
        expect(mocks.delivery.create).not.toHaveBeenCalled();
    });
});

describe("plugin webhook delivery pending-target movement", () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.tx.pluginWebhookEndpoint.findFirst.mockResolvedValue({
            id: "endpoint-1",
            accountId: "account-1",
            pluginId: "acme.github",
            revision: 3,
            enabled: true,
            revokedAt: null,
            targetMachineId: "machine-2",
            targetMachineInstallationId: "installation-2",
            targetMaterializationId: "materialization-2",
            targetPluginVersion: "1.0.0",
        });
        mocks.resolveTarget.mockResolvedValue({ kind: "current", materialization: {} });
        mocks.delivery.findMany.mockResolvedValue([
            { id: "delivery-1", state: "queued", revision: 1 },
            { id: "delivery-2", state: "claimed", revision: 2 },
            { id: "delivery-3", state: "dead_letter", revision: 3 },
        ]);
        mocks.delivery.updateMany.mockImplementation(async ({ where }) => ({ count: where.id.in.length }));
    });

    it("moves eligible rows monotonically while excluding an active claim", async () => {
        await expect(movePendingPluginWebhookDeliveriesV1({
            accountId: "account-1",
            webhookEndpointId: "wh_ep_AAECAwQFBgcICQoLDA0ODw",
            endpointRevision: 3,
            targetMaterialization: {
                machineId: "machine-2",
                materializationId: "materialization-2",
                pluginId: "acme.github",
            },
            pageSize: 3,
        })).resolves.toEqual({
            moved: 2,
            skippedClaimed: 1,
            nextCursor: null,
            done: true,
        });
        expect(mocks.delivery.updateMany).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
            where: expect.objectContaining({ id: { in: ["delivery-1", "delivery-3"] } }),
        }));
    });

    it("selects and moves by difference from the current target rather than a named predecessor", async () => {
        const currentTarget = {
            targetMachineId: "machine-2",
            targetMachineInstallationId: "installation-2",
            targetMaterializationId: "materialization-2",
            targetPluginId: "acme.github",
            targetPluginVersion: "1.0.0",
        };

        await movePendingPluginWebhookDeliveriesV1({
            accountId: "account-1",
            webhookEndpointId: "wh_ep_AAECAwQFBgcICQoLDA0ODw",
            endpointRevision: 3,
            targetMaterialization: {
                machineId: "machine-2",
                materializationId: "materialization-2",
                pluginId: "acme.github",
            },
            pageSize: 3,
        });

        expect(mocks.delivery.findMany).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({
                endpointId: "endpoint-1",
                state: { in: ["queued", "claimed", "dead_letter"] },
                payloadBytes: { gt: 0n },
                NOT: currentTarget,
            }),
        }));
        for (const call of mocks.delivery.updateMany.mock.calls) {
            expect(call[0].where).toMatchObject({ NOT: currentTarget });
            expect(call[0].data).toMatchObject(currentTarget);
        }
    });
});
