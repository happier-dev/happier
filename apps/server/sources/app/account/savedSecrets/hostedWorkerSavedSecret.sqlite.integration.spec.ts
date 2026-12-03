import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { encodeSensitiveContentForAtRestStorage } from "@/app/encryption/sensitiveContentAtRestStorage";
import { SavedSecretResourceStoredContentV1Schema } from "@happier-dev/protocol/account/settings/savedSecretResourceContentV1";
import * as logModule from "@/utils/logging/log";

import { readHostedWorkerSavedSecretInTx } from "./savedSecretResourceService";

function encodePlainV1(resourceId: string, name: string, value: string, allowHostedWorkerUse?: boolean): string {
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
                ...(allowHostedWorkerUse !== undefined ? { allowHostedWorkerUse } : {}),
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

describe("readHostedWorkerSavedSecretInTx", () => {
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

    it("enforces typed usage context, binding/revision authorization, Team revocation, typed custody refusals, and plaintext-free audit logging", async () => {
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
        const plainNotOptedInId = `sec-plain-noopt-${randomUUID().slice(0, 8)}`;
        const e2eeId = `sec-e2ee-${randomUUID().slice(0, 8)}`;
        const externalId = `sec-ext-${randomUUID().slice(0, 8)}`;

        await db.savedSecretResource.create({
            data: {
                id: plainId,
                ownerAccountId: owner.id,
                displayName: "Bot Token",
                kind: "token",
                encryptionMode: "plain",
                revision: 2,
                storedContent: encodePlainV1(plainId, "Bot Token", "super-secret-bot-token", true),
            },
        });
        await db.savedSecretResource.create({
            data: {
                id: plainNotOptedInId,
                ownerAccountId: owner.id,
                displayName: "Plain Without Worker Opt-In",
                kind: "token",
                encryptionMode: "plain",
                revision: 1,
                storedContent: encodePlainV1(plainNotOptedInId, "Plain Without Worker Opt-In", "do-not-read-me"),
            },
        });
        await db.savedSecretTeamGrant.create({
            data: { resourceId: plainId, teamId: team.id, createdByAccountId: owner.id },
        });

        await db.savedSecretResource.create({
            data: {
                id: e2eeId,
                ownerAccountId: owner.id,
                displayName: "Private E2EE Token",
                kind: "token",
                encryptionMode: "e2ee",
                revision: 1,
                storedContent: JSON.stringify({ v: 1, storage: "json_v1", content: { t: "encrypted", c: "AAAA" } }),
            },
        });

        await db.savedSecretResource.create({
            data: {
                id: externalId,
                ownerAccountId: owner.id,
                displayName: "1Password Token",
                kind: "token",
                encryptionMode: "plain",
                revision: 1,
                storedContent: encodePlainV2External(externalId, "1Password Token"),
            },
        });

        const usageFor = (requesterAccountId: string, resourceId: string, expectedRevision: number) => ({
            requesterAccountId,
            resourceId,
            expectedRevision,
            service: "always_on" as const,
            purpose: "channel_status_notice" as const,
            jobId: "job-123",
            bindingId: "binding-456",
            authorizedBinding: {
                bindingId: "binding-456",
                resourceId,
                resourceRevision: expectedRevision,
            },
        });

        const logSpy = vi.spyOn(logModule, "log");
        try {
            // Owner and active Team member succeed and emit plaintext-free audit event
            const ownerRead = await inTx((tx) =>
                readHostedWorkerSavedSecretInTx(tx, usageFor(owner.id, plainId, 2)),
            );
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
            const auditCalls = logSpy.mock.calls.filter(
                ([meta]) => typeof meta === "object" && meta !== null && (meta as { module?: string }).module === "saved-secrets-worker-audit",
            );
            expect(auditCalls.length).toBeGreaterThanOrEqual(1);
            expect(JSON.stringify(auditCalls)).not.toContain("super-secret-bot-token");

            const memberRead = await inTx((tx) =>
                readHostedWorkerSavedSecretInTx(tx, usageFor(member.id, plainId, 2)),
            );
            expect(memberRead).toEqual(ownerRead);

            // Empty jobId or bindingId fails closed
            const badContext = await inTx((tx) =>
                readHostedWorkerSavedSecretInTx(tx, { ...usageFor(owner.id, plainId, 2), jobId: "   " }),
            );
            expect(badContext).toEqual({ ok: false, error: "invalid_usage_context" });

            // Binding mismatch fails closed
            const mismatch = await inTx((tx) =>
                readHostedWorkerSavedSecretInTx(tx, {
                    ...usageFor(owner.id, plainId, 2),
                    authorizedBinding: { bindingId: "binding-456", resourceId: "other-secret", resourceRevision: 2 },
                }),
            );
            expect(mismatch).toEqual({ ok: false, error: "binding_secret_mismatch" });

            // Stale revision fails closed
            const staleRevision = await inTx((tx) =>
                readHostedWorkerSavedSecretInTx(tx, usageFor(owner.id, plainId, 1)),
            );
            expect(staleRevision).toEqual({ ok: false, error: "resource_changed" });

            // Outsider fails closed
            const outsiderRead = await inTx((tx) =>
                readHostedWorkerSavedSecretInTx(tx, usageFor(outsider.id, plainId, 2)),
            );
            expect(outsiderRead).toEqual({ ok: false, error: "resource_not_found" });

            // Team removal revokes member's next admission
            await db.teamMembership.deleteMany({ where: { teamId: team.id, accountId: member.id } });
            const removedMemberRead = await inTx((tx) =>
                readHostedWorkerSavedSecretInTx(tx, usageFor(member.id, plainId, 2)),
            );
            expect(removedMemberRead).toEqual({ ok: false, error: "resource_not_found" });

            // Plain Home-managed secret WITHOUT explicit allowHostedWorkerUse: true fails closed
            const notOptedInRead = await inTx((tx) =>
                readHostedWorkerSavedSecretInTx(tx, usageFor(owner.id, plainNotOptedInId, 1)),
            );
            expect(notOptedInRead).toEqual({ ok: false, error: "hosted_worker_use_not_allowed" });

            // E2EE secret returns typed custody refusal
            const e2eeRead = await inTx((tx) =>
                readHostedWorkerSavedSecretInTx(tx, usageFor(owner.id, e2eeId, 1)),
            );
            expect(e2eeRead).toEqual({ ok: false, error: "secret_requires_home_managed_storage" });

            // v2 external vault secret returns typed refusal
            const externalRead = await inTx((tx) =>
                readHostedWorkerSavedSecretInTx(tx, usageFor(owner.id, externalId, 1)),
            );
            expect(externalRead).toEqual({ ok: false, error: "external_secret_unsupported" });
        } finally {
            logSpy.mockRestore();
        }
    });
});
