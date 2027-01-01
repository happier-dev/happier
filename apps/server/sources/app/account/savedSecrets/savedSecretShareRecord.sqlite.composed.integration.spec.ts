import { installationKeyPairFixture } from '../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import tweetnacl from "tweetnacl";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createActionExecutor, type ActionExecutorDeps } from "@happier-dev/protocol/actions/actionExecutor";
import { deriveAccountContentRootV2 } from "@happier-dev/protocol/crypto/keyDerivation";
import { buildItemSharesKvKeyV1 } from "@happier-dev/protocol/teams/itemShareRecordV1";

import { registerAccountEncryptionRoutes } from "@/app/api/routes/account/registerAccountEncryptionRoutes";
import { registerSavedSecretResourceRoutes } from "@/app/api/routes/account/registerSavedSecretResourceRoutes";
import { kvRoutes } from "@/app/api/routes/kv/kvRoutes";
import { createAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { auth } from "@/app/auth/auth";
import { getOrCreateServerIdentityId } from "@/app/serverIdentity/serverIdentity";
import { db } from "@/storage/db";
import { createSignedAccountContentBinding, enrollE2eeFixtureAccount } from "@/testkit/accountEncryption";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";

type CliDeps = Readonly<{
    createAccountServerActionDeps(input: Readonly<{
        token: string;
        credentials: { token: string; encryption: { type: "dataKey"; machineKey: Uint8Array; publicKey: Uint8Array; contentRoot: Uint8Array } };
        serverId: string; serverHttpBaseUrl: string; serverIdentityId: string;
        externalActionMachineRequestPrivateKey: Uint8Array; externalActionMachineInstallationId: string;
    }>): ActionExecutorDeps;
}>;
// Crosses workspace source roots only at runtime, so the server typecheck stays local.
const importCliDeps = async (specifier: string): Promise<CliDeps> => await import(specifier) as CliDeps;

describe("the record of a shared Saved Secret (SQLite integration)", () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: "saved-secret-share-record-", initAuth: true, initEncrypt: true,
            env: { HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional" } });
    }, 180_000);
    afterAll(async () => harness.close());

    it("lets the owner's computer keep the record while it carries out a share, and no other Account document", async () => {
        const secret = tweetnacl.randomBytes(32);
        const { secretKey: machineKey, publicKey } = tweetnacl.box.keyPair();
        const { id } = await db.account.create({ data: { encryptionMode: "e2ee",
            ...createSignedAccountContentBinding(publicKey, tweetnacl.sign.keyPair.fromSeed(secret)) } });
        await enrollE2eeFixtureAccount(id, secret);
        const owner = await db.account.findUniqueOrThrow({ where: { id } });
        const recipient = await db.account.create({ data: { encryptionMode: "e2ee" } });
        await db.userRelationship.create({ data: { fromUserId: owner.id, toUserId: recipient.id, status: "friend" } });
        const resourceId = "recorded_secret";
        await db.savedSecretResource.create({ data: { id: resourceId, ownerAccountId: owner.id, displayName: "Shared key",
            kind: "token", encryptionMode: "e2ee", storedContent: "{}" } });
        const signingKey = installationKeyPairFixture();
        const installationId = crypto.randomUUID();
        const machine = await db.machine.create({ data: { id: crypto.randomUUID(), accountId: owner.id, metadata: "encrypted-test-metadata",
            active: true, installationId, installationMlDsa65PublicKey: new Uint8Array(signingKey.publicKey) } });
        const token = await auth.createToken(owner.id, undefined, { kind: "account", authority: "present_user", signIn: { none: "readiness" } });
        const app = createAuthenticatedTestApp({ authentication: "real" });
        const kvRequests: string[] = [];
        app.addHook("onResponse", async (request, reply) => {
            if (request.url.startsWith("/v1/kv")) kvRequests.push(`${request.method}:${reply.statusCode}:${request.externalActionExecutionAuthorized === true}`);
        });
        registerAccountEncryptionRoutes(app);
        registerSavedSecretResourceRoutes(app);
        kvRoutes(app);
        const serverHttpBaseUrl = await app.listen({ host: "127.0.0.1", port: 0 });
        try {
            const { createAccountServerActionDeps } = await importCliDeps("../../../../../cli/src/api/accountServerActionDeps");
            const serverIdentityId = await getOrCreateServerIdentityId(process.env);
            const deps = createAccountServerActionDeps({ token, serverId: serverIdentityId, serverIdentityId, serverHttpBaseUrl,
                credentials: { token, encryption: { type: "dataKey", machineKey, publicKey, contentRoot: deriveAccountContentRootV2(secret) } },
                externalActionMachineRequestPrivateKey: signingKey.secretKey, externalActionMachineInstallationId: installationId });
            const actionId = "secrets.shared.grants.set";
            const input = { resourceId, expectedRevision: 1, accountGrants: [recipient.id], teamGrants: [], groupGrants: [] };
            const target = { kind: "machine" as const, machineId: machine.id };
            const requestId = crypto.randomUUID();
            const root = await auth.mintExternalActionExecutionAuthorization({ serverIdentityId, accountId: owner.id,
                authentication: { kind: "account", tokenEpoch: owner.tokenEpoch }, actionId, machineId: machine.id, target, requestId,
                requestEnvelopeDigest: "a".repeat(43) }, { input });
            const context = { surface: "agent" as const, bypassApprovals: true, actionRequestId: requestId, externalActionTarget: target,
                externalActionContinuation: true as const, externalActionExecutionAuthorization: root };

            const result = await createActionExecutor(deps).execute(actionId, input, context);
            expect(result, JSON.stringify({ result, kvRequests })).toMatchObject({ ok: true, result: { resourceId, revision: 2 } });
            expect(new Set(kvRequests)).toEqual(new Set(["GET:404:true", "POST:200:true"]));
            const record = await deps.itemShareRecord!({ actionId, itemKind: "saved_secret" }, context);
            if (record.mode !== "e2ee") throw new Error(`Unexpected record host: ${record.mode}`);
            expect((await record.store.read()).items).toEqual([{ id: resourceId,
                audience: { accountIds: [recipient.id], teamIds: [], groupIds: [] } }]);
            const row = await db.userKVStore.findFirstOrThrow({ where: { accountId: owner.id, key: buildItemSharesKvKeyV1("saved_secret") } });
            expect(Buffer.from(row.value!).toString("utf8")).not.toContain(recipient.id);
            // The same signed Action opens no other document of the Account.
            const team = await deps.teamCredentialShareRecord!({ actionId }, context);
            if (team.mode !== "e2ee") throw new Error(`Unexpected record host: ${team.mode}`);
            await expect(team.store.read()).rejects.toThrow();
        } finally {
            await app.close();
        }
    }, 120_000);
});
