import { expect, it, vi } from "vitest";
import tweetnacl from "tweetnacl";
import { admitAccountWritePolicy, sealAccountScopedBlobCiphertext } from "@happier-dev/protocol/crypto/accountScopedCipher";
import { encodeBase64 } from "@happier-dev/protocol/crypto/base64";
import { sealConnectedServiceCredentialCiphertext } from "@happier-dev/protocol/connect/connectedServiceCipher";
import { deriveAccountXWingSeedV1 } from "@happier-dev/protocol/crypto/keyDerivation";
import { createXWingDraft11Recipient } from "@happier-dev/protocol/crypto/xWingDraft11";
import { db } from "@/storage/db";
import { createSignedAccountContentBinding } from "@/testkit/accountEncryption";
import { createDatabaseIntegrationHarness } from "@/testkit/databaseIntegrationHarness";
import { withAuthenticatedTestApp } from "../../testkit/sqliteFastify";
import { registerConnectedServiceCredentialRoutesV2 } from "../connect/connectedServicesV2/registerConnectedServiceCredentialRoutesV2";
import { resolveLegacyQualifiedConnectedAccountService, resolveLegacyServiceAccountTokenIdentityFields } from "../connect/qualifiedConnectedAccounts/identity";
import { mutateQualifiedConnectedServiceCredential } from "../connect/qualifiedConnectedAccounts/credentialRepository";
import { accountRoutes } from "./accountRoutes";


it("completes the selected re-seal with an ended Google sign-in only for the current root and every active revision", async () => {
    const harness = await createDatabaseIntegrationHarness({ tempDirPrefix: "happier-selected-reseal-" });
    try {
        const account = await db.account.create({
            data: { ...createSignedAccountContentBinding(), encryptionMode: "e2ee" },
        });
        const contentRoot = new Uint8Array(32).fill(92);
        const recipient = await createXWingDraft11Recipient(deriveAccountXWingSeedV1(contentRoot));
        const accountXWingPk = encodeBase64(recipient.publicKey, "base64url");
        const material = { type: "legacy" as const, secret: new Uint8Array(32).fill(81), contentRoot };
        const headers = { "x-test-user-id": account.id };
        const ref = { service: resolveLegacyQualifiedConnectedAccountService("openai-codex"), accountId: "work" };
        const switchedAt = new Date();
        await withAuthenticatedTestApp(app => {
            accountRoutes(app);
            registerConnectedServiceCredentialRoutesV2(app, { credentialMaxLen: 1024 });
        }, async app => {
            const storeCredential = (version: 1 | 2, expectedCredentialRevision: string | null) => app.inject({
                method: "POST",
                url: "/v2/connect/openai-codex/profiles/work/credential",
                headers,
                payload: {
                    expectedCredentialRevision,
                    sealed: {
                        format: version === 1 ? "account_scoped_v1" : "account_scoped_v2",
                        ciphertext: sealConnectedServiceCredentialCiphertext({
                            material, writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: version === 1 ? null : switchedAt.getTime() }),
                            payload: { v: 1, token: "sealed-fixture" }, randomBytes: tweetnacl.randomBytes,
                        }),
                    },
                },
            });
            const oldCredential = await storeCredential(1, null);
            expect(oldCredential.statusCode, oldCredential.body).toBe(200);
            const oldRevision = oldCredential.json<{ credentialRevision: string }>().credentialRevision;
            const endedIdentity = { serviceId: "gemini", profileId: "ended-google" } as const;
            const endedMode = resolveLegacyServiceAccountTokenIdentityFields({ ...endedIdentity, credentialKind: "oauth" });
            const ended = await mutateQualifiedConnectedServiceCredential({
                accountId: account.id, ref: { service: resolveLegacyQualifiedConnectedAccountService(endedIdentity.serviceId),
                    accountId: endedMode.connectedAccountId },
                expectedCredentialRevision: null, authenticationModeId: endedMode.authenticationModeId,
                legacyIdentity: endedIdentity, metadata: { kind: "oauth", scopes: [] },
                content: { t: "encrypted", c: sealConnectedServiceCredentialCiphertext({
                    material, writePolicy: admitAccountWritePolicy({ mode: "e2ee", accountScopedWriteV2At: null }),
                    payload: { v: 1, ...endedIdentity, kind: "oauth", createdAt: 1, updatedAt: 1, expiresAt: null, token: null,
                        oauth: { accessToken: "fixture-access", refreshToken: "fixture-refresh", idToken: null,
                            scope: null, tokenType: null, providerAccountId: null, providerEmail: null } },
                    randomBytes: tweetnacl.randomBytes,
                }) },
            });
            expect(ended.status).toBe("written");
            const readEnded = () => db.serviceAccountToken.findFirstOrThrow({
                where: { accountId: account.id, vendor: endedIdentity.serviceId, profileId: endedIdentity.profileId },
                select: { id: true, token: true },
            });
            const endedBefore = await readEnded();
            const complete = (expectedSettingsVersion: number, revision: string | null, root = accountXWingPk) => app.inject({
                method: "POST", url: "/v1/account/encryption/reseal/complete", headers,
                payload: { expectedSettingsVersion, accountXWingPk: root, credentials: revision === null ? [] : [{ ref, revision }] },
            });
            // Start the re-seal test at the Account's committed switch boundary.
            const writeSelectedSettings = (settingsVersion: number, version: 1 | 2) => db.account.update({
                where: { id: account.id },
                data: {
                    accountScopedWriteV2At: switchedAt,
                    xWingContentPublicKey: new Uint8Array(recipient.publicKey),
                    settingsVersion,
                    settings: sealAccountScopedBlobCiphertext({
                        kind: "account_settings", material, payload: { analyticsOptOut: true },
                        writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: version === 1 ? null : switchedAt.getTime() ?? null }),
                        randomBytes: tweetnacl.randomBytes,
                    }),
                },
            });

            await writeSelectedSettings(12, 1);
            const predecessor = await complete(12, oldRevision);
            expect(predecessor.statusCode, predecessor.body).toBe(409);
            await writeSelectedSettings(13, 2);
            const remainingPredecessor = await complete(13, oldRevision);
            expect(remainingPredecessor.statusCode, remainingPredecessor.body).toBe(409);
            const replacement = await storeCredential(2, oldRevision);
            expect(replacement.statusCode, replacement.body).toBe(200);
            const revision = replacement.json<{ credentialRevision: string }>().credentialRevision;
            for (const refused of [
                await complete(12, revision),
                await complete(13, null),
                await complete(13, oldRevision),
                await complete(13, revision, encodeBase64(new Uint8Array(recipient.publicKey.byteLength).fill(2), "base64url")),
            ]) expect(refused.statusCode, refused.body).toBe(409);
            const { seq } = await db.account.findUniqueOrThrow({ where: { id: account.id }, select: { seq: true } });
            const current = await complete(13, revision);
            expect(current.statusCode, current.body).toBe(200);
            expect(current.json()).toEqual({ accountScopedResealComplete: true });
            const currentness = await app.inject({ method: "GET", url: "/v1/account/encryption/currentness", headers });
            expect(currentness.statusCode, currentness.body).toBe(200);
            expect(currentness.json()).toMatchObject({ accountScopedResealComplete: true });
            expect(await readEnded()).toEqual(endedBefore);
            const changes = await db.accountChange.findMany({
                where: { accountId: account.id, cursor: { gt: seq } },
                select: { kind: true, entityId: true },
            });
            expect(changes).toEqual([{ kind: 'account', entityId: 'account-scoped-reseal' }]);
        });
    } finally { await harness.close(); }
}, 120_000);
