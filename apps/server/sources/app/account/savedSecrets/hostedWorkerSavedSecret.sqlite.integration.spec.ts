import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { encodeSensitiveContentForAtRestStorage } from "@/app/encryption/sensitiveContentAtRestStorage";
import {
    SavedSecretResourceStoredContentV1Schema,
    type HostedWorkerSecretConsentV1,
} from "@happier-dev/protocol/account/settings/savedSecretResourceContentV1";
import * as logModule from "@/utils/logging/log";

import {
    mintManagedMachineSecretUseInTx,
    mintPluginWebhookSecretUseInTx,
    type AdmittedSecretUse,
} from "./admittedSecretUse";
import { readHostedWorkerSavedSecretInTx } from "./savedSecretResourceService";

function encodePlainV1(
    resourceId: string,
    name: string,
    value: string,
    options?: Readonly<{ hostedWorkerConsents?: readonly HostedWorkerSecretConsentV1[]; allowHostedWorkerUse?: boolean }>,
): string {
    return encodeSensitiveContentForAtRestStorage({
        contentMode: "plain",
        keyPath: ["storage", "saved_secret_resource", resourceId, "v1"],
        content: {
            t: "plain",
            v: {
                v: 1,
                name,
                kind: "token",
                value,
                ...(options?.hostedWorkerConsents ? { hostedWorkerConsents: [...options.hostedWorkerConsents] } : {}),
                ...(options?.allowHostedWorkerUse !== undefined ? { allowHostedWorkerUse: options.allowHostedWorkerUse } : {}),
            },
        },
        contentSchema: SavedSecretResourceStoredContentV1Schema,
    });
}

function encodePlainV2External(resourceId: string, name: string): string {
    return encodeSensitiveContentForAtRestStorage({
        contentMode: "plain",
        keyPath: ["storage", "saved_secret_resource", resourceId, "v1"],
        content: {
            t: "plain",
            v: {
                v: 2,
                name,
                kind: "token",
                source: {
                    kind: "external",
                    contribution: { pluginId: "dev.happier.onepassword", localId: "vault" },
                    account: "acc-1",
                    reference: "op://vault/item/token",
                },
            },
        },
        contentSchema: SavedSecretResourceStoredContentV1Schema,
    });
}

describe("readHostedWorkerSavedSecretInTx + domain-minted AdmittedSecretUse", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-hosted-worker-secret-",
            initAuth: false,
            initEncrypt: true,
            initFiles: false,
        });
    }, 120_000);

    afterAll(async () => {
        await harness.close();
    });

    it("rejects caller-constructed plain objects, enforces domain-row minting, scoped consent, expiry, Team revocation, and plaintext-free audit logging", async () => {
        const owner = await db.account.create({
            data: { publicKey: `pk-owner-${randomUUID()}`, encryptionMode: "e2ee" },
            select: { id: true },
        });
        const member = await db.account.create({
            data: { publicKey: `pk-member-${randomUUID()}`, encryptionMode: "e2ee" },
            select: { id: true },
        });
        const outsider = await db.account.create({
            data: { publicKey: `pk-outsider-${randomUUID()}`, encryptionMode: "e2ee" },
            select: { id: true },
        });
        const team = await db.team.create({
            data: { name: "Hosted Workers Team" },
            select: { id: true },
        });
        await db.teamMembership.createMany({
            data: [
                { teamId: team.id, accountId: owner.id, role: "owner", status: "active" },
                { teamId: team.id, accountId: member.id, role: "member", status: "active" },
            ],
        });

        const plainId = `sec-plain-${randomUUID().slice(0, 8)}`;
        const legacyBoolOnlyId = `sec-legacy-${randomUUID().slice(0, 8)}`;
        const e2eeId = `sec-e2ee-${randomUUID().slice(0, 8)}`;
        const externalId = `sec-ext-${randomUUID().slice(0, 8)}`;

        await db.savedSecretResource.createMany({
            data: [
                {
                    id: plainId,
                    ownerAccountId: owner.id,
                    displayName: "Bot Token",
                    kind: "token",
                    encryptionMode: "plain",
                    revision: 2,
                    storedContent: encodePlainV1(plainId, "Bot Token", "super-secret-bot-token", {
                        hostedWorkerConsents: [{ service: "always_on", purpose: "channel_status_notice" }],
                    }),
                },
                {
                    id: legacyBoolOnlyId,
                    ownerAccountId: owner.id,
                    displayName: "Legacy Broad Boolean Only",
                    kind: "token",
                    encryptionMode: "plain",
                    revision: 1,
                    storedContent: encodePlainV1(legacyBoolOnlyId, "Legacy Broad Boolean Only", "do-not-read-me", {
                        allowHostedWorkerUse: true,
                    }),
                },
                {
                    id: e2eeId,
                    ownerAccountId: owner.id,
                    displayName: "Private E2EE Token",
                    kind: "token",
                    encryptionMode: "e2ee",
                    revision: 1,
                    storedContent: JSON.stringify({ v: 1, storage: "json_v1", content: { t: "encrypted", c: "AAAA" } }),
                },
                {
                    id: externalId,
                    ownerAccountId: owner.id,
                    displayName: "1Password Link",
                    kind: "token",
                    encryptionMode: "plain",
                    revision: 1,
                    storedContent: encodePlainV2External(externalId, "1Password Link"),
                },
            ],
        });
        await db.savedSecretTeamGrant.create({
            data: { resourceId: plainId, teamId: team.id, createdByAccountId: owner.id },
        });

        // Durable domain rows: PluginWebhookRoute + PluginWebhookEndpoint (owned by owner & member)
        const route = await db.pluginWebhookRoute.create({
            data: {
                opaqueRouteId: randomUUID(),
                routingKind: "accountEndpoint",
                verifierKind: "telegram_secret_token_v1",
            },
            select: { id: true },
        });
        const endpoint = await db.pluginWebhookEndpoint.create({
            data: {
                id: `ep-${randomUUID().slice(0, 8)}`,
                accountId: owner.id,
                pluginId: "happier.channel.telegram",
                routeId: route.id,
                routingKind: "accountEndpoint",
                enabled: true,
                telegramStatusNoticeBinding: { resourceId: plainId, resourceRevision: 2, botId: "12345" },
            },
            select: { id: true },
        });
        const memberRoute = await db.pluginWebhookRoute.create({
            data: {
                opaqueRouteId: randomUUID(),
                routingKind: "accountEndpoint",
                verifierKind: "telegram_secret_token_v1",
            },
            select: { id: true },
        });
        const memberEndpoint = await db.pluginWebhookEndpoint.create({
            data: {
                id: `ep-m-${randomUUID().slice(0, 8)}`,
                accountId: member.id,
                pluginId: "happier.channel.telegram",
                routeId: memberRoute.id,
                routingKind: "accountEndpoint",
                enabled: true,
                telegramStatusNoticeBinding: { resourceId: plainId, resourceRevision: 2, botId: "12345" },
            },
            select: { id: true },
        });
        const managedMachine = await db.managedMachine.create({
            data: {
                homeId: "home-1",
                custodianAccountId: owner.id,
                admittedActionRequestId: `act-${randomUUID().slice(0, 8)}`,
                admittedInput: {},
                launch: {},
                retention: {},
                wakeOnAcceptedMessage: false,
                bootstrapCredentialRef: { resourceId: plainId, resourceRevision: 2 },
            },
            select: { id: true },
        });

        const logSpy = vi.spyOn(logModule, "log");
        const now = new Date();
        const future = new Date(now.getTime() + 60_000);

        // 1. Forged / caller-constructed plain object MUST fail closed
        const forged = {
            domainOwner: "plugin_webhook_endpoint",
            requesterAccountId: owner.id,
            resourceId: plainId,
            expectedRevision: 2,
            service: "always_on",
            purpose: "channel_status_notice",
            jobId: "job-forged",
            bindingId: endpoint.id,
            workerIdentity: "connection-worker-1",
            expiresAt: future,
        } as unknown as AdmittedSecretUse;
        const forgedRead = await inTx((tx) => readHostedWorkerSavedSecretInTx(tx, forged, { now }));
        expect(forgedRead).toEqual({ ok: false, error: "invalid_usage_context" });

        // 2. Domain-row minting succeeds for owner + scoped consent matches
        const ownerMinted = await inTx((tx) => mintPluginWebhookSecretUseInTx(tx, {
            endpointId: endpoint.id,
            requesterAccountId: owner.id,
            jobId: "job-owner-1",
            purpose: "channel_status_notice",
            workerIdentity: "connection-worker-1",
            expiresAt: future,
            now,
        }));
        expect(ownerMinted.ok).toBe(true);
        if (!ownerMinted.ok) throw new Error("expected mint ok");

        const ownerRead = await inTx((tx) => readHostedWorkerSavedSecretInTx(tx, ownerMinted.value, { now }));
        expect(ownerRead).toEqual({
            ok: true,
            value: {
                resourceId: plainId,
                ownerAccountId: owner.id,
                revision: 2,
                kind: "token",
                secretValue: "super-secret-bot-token",
            },
        });

        // 3. Expired AdmittedSecretUse fails closed
        const expiredRead = await inTx((tx) => readHostedWorkerSavedSecretInTx(tx, ownerMinted.value, {
            now: new Date(future.getTime() + 1_000),
        }));
        expect(expiredRead).toEqual({ ok: false, error: "admission_expired" });

        // 4. Scoped consent blocks cross-purpose use (secret consented for channel_status_notice ONLY, not cloud_machine_wake)
        const wakeMinted = await inTx((tx) => mintManagedMachineSecretUseInTx(tx, {
            managedMachineId: managedMachine.id,
            requesterAccountId: owner.id,
            resourceId: plainId,
            expectedRevision: 2,
            jobId: "job-wake-1",
            workerIdentity: "runtime-controller-1",
            expiresAt: future,
            now,
        }));
        expect(wakeMinted.ok).toBe(true);
        if (!wakeMinted.ok) throw new Error("expected wake mint ok");
        const crossPurposeRead = await inTx((tx) => readHostedWorkerSavedSecretInTx(tx, wakeMinted.value, { now }));
        expect(crossPurposeRead).toEqual({ ok: false, error: "hosted_worker_use_not_allowed" });

        // 5. Legacy broad boolean without scoped hostedWorkerConsents is refused
        const legacyEndpoint = await db.pluginWebhookEndpoint.create({
            data: {
                id: `ep-leg-${randomUUID().slice(0, 8)}`,
                accountId: owner.id,
                pluginId: "happier.channel.telegram",
                routeId: route.id,
                routingKind: "accountEndpoint",
                enabled: true,
                telegramStatusNoticeBinding: { resourceId: legacyBoolOnlyId, resourceRevision: 1, botId: "12345" },
            },
            select: { id: true },
        });
        const legacyMinted = await inTx((tx) => mintPluginWebhookSecretUseInTx(tx, {
            endpointId: legacyEndpoint.id,
            requesterAccountId: owner.id,
            jobId: "job-legacy",
            purpose: "channel_status_notice",
            workerIdentity: "connection-worker-1",
            expiresAt: future,
            now,
        }));
        expect(legacyMinted.ok).toBe(true);
        if (!legacyMinted.ok) throw new Error("expected legacy mint ok");
        expect(await inTx((tx) => readHostedWorkerSavedSecretInTx(tx, legacyMinted.value, { now }))).toEqual({
            ok: false,
            error: "hosted_worker_use_not_allowed",
        });

        // 6. Team member with active membership can read; after removal fails closed
        const memberMinted = await inTx((tx) => mintPluginWebhookSecretUseInTx(tx, {
            endpointId: memberEndpoint.id,
            requesterAccountId: member.id,
            jobId: "job-member-1",
            purpose: "channel_status_notice",
            workerIdentity: "connection-worker-1",
            expiresAt: future,
            now,
        }));
        expect(memberMinted.ok).toBe(true);
        if (!memberMinted.ok) throw new Error("expected member mint ok");
        expect(await inTx((tx) => readHostedWorkerSavedSecretInTx(tx, memberMinted.value, { now }))).toMatchObject({
            ok: true,
            value: { secretValue: "super-secret-bot-token" },
        });

        // Outsider cannot mint against owner's endpoint
        const outsiderMint = await inTx((tx) => mintPluginWebhookSecretUseInTx(tx, {
            endpointId: endpoint.id,
            requesterAccountId: outsider.id,
            jobId: "job-outsider",
            purpose: "channel_status_notice",
            workerIdentity: "connection-worker-1",
            expiresAt: future,
            now,
        }));
        expect(outsiderMint).toEqual({ ok: false, error: "binding_not_found" });

        // Remove member from Team → next admission fails closed
        await db.teamMembership.delete({
            where: { teamId_accountId: { teamId: team.id, accountId: member.id } },
        });
        expect(await inTx((tx) => readHostedWorkerSavedSecretInTx(tx, memberMinted.value, { now }))).toEqual({
            ok: false,
            error: "resource_not_found",
        });

        // 7. E2EE and external v2 secrets return typed refusals
        const e2eeEndpoint = await db.pluginWebhookEndpoint.create({
            data: {
                id: `ep-e2ee-${randomUUID().slice(0, 8)}`,
                accountId: owner.id,
                pluginId: "happier.channel.telegram",
                routeId: route.id,
                routingKind: "accountEndpoint",
                enabled: true,
                telegramStatusNoticeBinding: { resourceId: e2eeId, resourceRevision: 1, botId: "12345" },
            },
            select: { id: true },
        });
        const e2eeMinted = await inTx((tx) => mintPluginWebhookSecretUseInTx(tx, {
            endpointId: e2eeEndpoint.id,
            requesterAccountId: owner.id,
            jobId: "job-e2ee",
            purpose: "channel_status_notice",
            workerIdentity: "connection-worker-1",
            expiresAt: future,
            now,
        }));
        if (!e2eeMinted.ok) throw new Error("expected e2ee mint ok");
        expect(await inTx((tx) => readHostedWorkerSavedSecretInTx(tx, e2eeMinted.value, { now }))).toEqual({
            ok: false,
            error: "secret_requires_home_managed_storage",
        });

        const extEndpoint = await db.pluginWebhookEndpoint.create({
            data: {
                id: `ep-ext-${randomUUID().slice(0, 8)}`,
                accountId: owner.id,
                pluginId: "happier.channel.telegram",
                routeId: route.id,
                routingKind: "accountEndpoint",
                enabled: true,
                telegramStatusNoticeBinding: { resourceId: externalId, resourceRevision: 1, botId: "12345" },
            },
            select: { id: true },
        });
        const extMinted = await inTx((tx) => mintPluginWebhookSecretUseInTx(tx, {
            endpointId: extEndpoint.id,
            requesterAccountId: owner.id,
            jobId: "job-ext",
            purpose: "channel_status_notice",
            workerIdentity: "connection-worker-1",
            expiresAt: future,
            now,
        }));
        if (!extMinted.ok) throw new Error("expected ext mint ok");
        expect(await inTx((tx) => readHostedWorkerSavedSecretInTx(tx, extMinted.value, { now }))).toEqual({
            ok: false,
            error: "external_secret_unsupported",
        });

        // 8. Structured audit logs include domainOwner + workerIdentity and NEVER leak plaintext
        const auditCalls = logSpy.mock.calls.filter(([, message]) => message === "hosted_worker_secret_read");
        expect(auditCalls.length).toBeGreaterThanOrEqual(6);
        const serialized = JSON.stringify(auditCalls);
        expect(serialized).not.toContain("super-secret-bot-token");
        expect(serialized).not.toContain("do-not-read-me");
        expect(serialized).toContain("connection-worker-1");
        expect(serialized).toContain("plugin_webhook_endpoint");
    });
});
