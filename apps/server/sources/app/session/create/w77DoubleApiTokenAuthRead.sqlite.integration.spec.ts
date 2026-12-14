import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { API_TOKEN_FULL_GRANT_V1 } from "@happier-dev/protocol/auth/apiTokenGrant";
import { encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER } from "@happier-dev/protocol/machines/machineStoredContent";
import { decodeBase64 } from "privacy-kit";

import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { auth, ApiTokenOperationError } from "@/app/auth/auth";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { createOrRejoinLayout1SessionByTagInTx } from "./createOrRejoinLayout1SessionByTag";
import { prepareLayout1SessionCreate } from "./prepareLayout1SessionCreate";
import { readSessionCreationApiTokenIdInTx } from "./apiTokenSessionCreationAuthorization";
import type { SessionCreationExecutionAuthorization } from "./apiTokenSessionCreationAuthorization";

const TEST_AUTHENTICATION = {
    env: process.env,
    authority: "present_user",
    authenticationEvidence: [],
} as const;

describe("W77 double readSessionCreationApiTokenIdInTx elimination (SQLite integration)", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-w77-double-token-auth-",
            initAuth: false,
        });
    }, 120_000);

    afterEach(async () => {
        vi.restoreAllMocks();
        await harness.resetDbTables([
            () => db.accountChange.deleteMany(),
            () => db.session.deleteMany(),
            () => db.machine.deleteMany(),
            () => db.accountApiToken.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    afterAll(async () => {
        if (harness) await harness.close();
    });

    async function seedAccountAndSpawnBinding() {
        const account = await db.account.create({
            data: {
                publicKey: `pk-${randomUUID()}`,
                encryptionMode: "plain",
            },
        });
        const parentTokenId = `pat-root-${randomUUID()}`;
        const childTokenId = `pat-child-${randomUUID()}`;
        const futureExpiry = new Date(Date.now() + 3_600_000);
        await db.accountApiToken.create({
            data: {
                id: parentTokenId,
                accountId: account.id,
                label: "root-pat",
                secretDigest: `digest-${randomUUID()}`,
                displayPrefix: "hp_root",
                accessGrant: API_TOKEN_FULL_GRANT_V1 as never,
            },
        });
        await db.accountApiToken.create({
            data: {
                id: childTokenId,
                accountId: account.id,
                parentTokenId,
                label: "child-spawn-pat",
                secretDigest: `digest-${randomUUID()}`,
                displayPrefix: "hp_chld",
                accessGrant: API_TOKEN_FULL_GRANT_V1 as never,
                expiresAt: futureExpiry,
            },
        });
        const machineId = `m-${randomUUID()}`;
        await db.machine.create({
            data: {
                id: machineId,
                accountId: account.id,
                installationId: "inst-1",
                active: true,
                metadata: encodePlainMachineStoredContent({
                    host: "w77-host",
                    platform: "linux",
                    happyCliVersion: "test",
                    homeDir: "/home/w77",
                    happyHomeDir: "/home/w77/.happier",
                }),
                dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, "base64"),
            },
        });
        const authorization = {
            v: 1,
            accountId: account.id,
            principalId: account.id,
            actionId: "session.spawn_new",
            credentialId: childTokenId,
            parentTokenId,
            grant: API_TOKEN_FULL_GRANT_V1,
            target: { kind: "machine", machineId },
            machineId,
            installationId: "inst-1",
            custodianAccountId: account.id,
            requestId: `req-${randomUUID()}`,
            serverIdentityId: "srv-1",
            accountEncryptionMode: "plain",
        } as unknown as SessionCreationExecutionAuthorization;
        return { account, childTokenId, authorization };
    }

    it("verifies the external-action API token principal only once inside a single Layout-1 birth transaction", async () => {
        const { account, childTokenId, authorization } = await seedAccountAndSpawnBinding();
        const verifySpy = vi.spyOn(auth, "verifyCurrentApiTokenPrincipal");
        const prepared = prepareLayout1SessionCreate({
            accountId: account.id,
            tag: `w77-tag-${randomUUID()}`,
            metadata: JSON.stringify({ v: 1 }),
            ownerMetadata: { t: "plain", v: { v: 1 } },
            agentState: null,
            dataEncryptionKey: null,
            requestedEncryptionMode: undefined,
            requestedStorageState: undefined,
            organizationPlacement: undefined,
            accountEncryptionMode: "plain",
            storagePolicy: "optional",
            defaultAccountMode: "e2ee",
        });
        if (!prepared.ok) throw new Error(`prepare failed: ${JSON.stringify(prepared)}`);

        const outcome = await inTx(async (tx) => {
            return await createOrRejoinLayout1SessionByTagInTx(
                tx,
                prepared.prepared,
                TEST_AUTHENTICATION,
                authorization,
            );
        }, { transactionClass: "session.w77-birth-test" });

        const resolved = outcome;
        expect(resolved.kind).toBe("created");
        if (resolved.kind !== "created") throw new Error("expected created");
        expect(resolved.session.createdByApiTokenId).toBe(childTokenId);
        // Must verify principal ONCE in the transaction, not twice (createOrRejoin + layout1SessionRowWrite).
        expect(verifySpy).toHaveBeenCalledTimes(1);
    });

    it("re-verifies freshly in a subsequent transaction and never caches revoked failures", async () => {
        const { account, childTokenId, authorization } = await seedAccountAndSpawnBinding();
        const verifySpy = vi.spyOn(auth, "verifyCurrentApiTokenPrincipal");

        const id1 = await inTx(async (tx) => {
            const a = await readSessionCreationApiTokenIdInTx(tx, account.id, authorization);
            const b = await readSessionCreationApiTokenIdInTx(tx, account.id, authorization);
            expect(a).toBe(childTokenId);
            expect(b).toBe(childTokenId);
            return a;
        }, { transactionClass: "session.w77-tx1" });
        expect(id1).toBe(childTokenId);
        expect(verifySpy).toHaveBeenCalledTimes(1);

        // Revoke token by deleting it; a fresh transaction MUST re-verify and reject!
        await db.accountApiToken.delete({ where: { id: childTokenId } });
        await expect(inTx(async (tx) => {
            await readSessionCreationApiTokenIdInTx(tx, account.id, authorization);
        }, { transactionClass: "session.w77-tx2" })).rejects.toBeInstanceOf(ApiTokenOperationError);
        expect(verifySpy).toHaveBeenCalledTimes(2);
    });
});
