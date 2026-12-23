import Fastify from "fastify";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { serializerCompiler, validatorCompiler, ZodTypeProvider } from "fastify-type-provider-zod";
import { buildAccountStoredContentCompatibilityHttpHeadersV1 } from "@happier-dev/protocol";

import { auth } from "@/app/auth/auth";
import { enableAuthentication } from "@/app/api/utils/enableAuthentication";
import { db } from "@/storage/db";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";

import { accountRoutes } from "./accountRoutes";
import { currentAccountStoredContentCompatibilityHeaders } from "../../testkit/accountStoredContentCompatibility";
import { homeDomainActionPathForMethod } from '../actions/homeDomainActionRoute';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { preparePlainAccountApiTokenLabel } from "@/testkit/privateLabelFixture";
import { createRotatedE2eeAccount } from "@/testkit/rotatedAccount";
import { getOrCreateServerIdentityId } from "@/app/serverIdentity/serverIdentity";
import { createSignedAccountContentBinding } from "@/testkit/accountEncryption";

function createTestApp() {
    const app = Fastify({ logger: false });
    app.setValidatorCompiler(validatorCompiler);
    app.setSerializerCompiler(serializerCompiler);
    const typed = app.withTypeProvider<ZodTypeProvider>() as any;
    enableAuthentication(typed);
    accountRoutes(typed);
    return typed;
}

describe("accountRoutes (direct-route auth authority) (integration)", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-account-route-authority-",
            initAuth: true,
            initEncrypt: true,
            env: {
                AUTH_REQUIRED_LOGIN_PROVIDERS: "",
                AUTH_LOGIN_ELIGIBILITY_CACHE_TTL_MS: "0",
            },
        });
    }, 120_000);

    afterEach(async () => {
        harness.resetEnv();
        await db.accountEncryptionTransitionCollectionStage.deleteMany();
        await db.accountEncryptionTransition.deleteMany();
        await db.accountSettingsSnapshot.deleteMany();
        await db.accountChange.deleteMany();
        await db.repeatKey.deleteMany();
        await db.account.deleteMany();
    });

    afterAll(async () => {
        await harness.close();
    });

    it.each(['promotion', 'entity-row'] as const)('allows terminal SSH resource packets through %s', async path => {
        const account = await db.account.create({ data: { publicKey: null, encryptionMode: 'plain', settingsVersion: 0 } });
        const terminalToken = await auth.createToken(account.id, { session: 'ssh-authority-terminal' }, { signIn: { none: "readiness" }, kind: 'terminal', authority: 'account_automation' });
        const app = createTestApp();
        await app.ready();
        // The terminal calls stand for an agent-originated invocation: the daemon attributes
        // them with the per-invocation automation ceiling.
        const headers = (token: string) => ({ authorization: `Bearer ${token}`, 'content-type': 'application/json',
            ...(token === terminalToken ? { 'x-happier-authority-ceiling': 'account_automation' } : {}),
            ...currentAccountStoredContentCompatibilityHeaders });
        const route = '/v1/account/entity-rows/remote-hosts';
        const host = { id: 'ssh-authority-host', name: 'Host', ssh: { target: 'dev@example.test', authMode: 'agent' },
            createdAt: 1, updatedAt: 1, lastUsedAt: null };
        const resource = { resourceId: 'ssh-authority-password', displayName: 'SSH password', kind: 'password', encryptionMode: 'plain',
            storedContent: { t: 'plain', v: { v: 1, name: 'SSH password', kind: 'password', value: 'authority-private-fixture' } } };
        const mutation = { expectedRevision: 0, referencedSavedSecretRevisions: [{ resourceId: resource.resourceId, revision: 1 }],
            content: { t: 'plain', v: { v: 1, hosts: [{ ...host, ssh: { ...host.ssh, authMode: 'password',
                passwordSecretRef: formatSharedSavedSecretRefV1(resource.resourceId) } }] } } };
        const referenceCensus = { scope: 'catalogs', accountMode: 'plain', catalogs: {}, remoteHosts: { revision: 0, resourceRefs: [] } };
        try {
            // Real signed terminal provenance, not client headers or a substituted authority stamp.
            const metadata = await app.inject({ method: 'POST', url: route, headers: headers(terminalToken),
                payload: { mutation: { expectedRevision: 'absent', sourceSettingsVersion: 0, referencedSavedSecretRevisions: [],
                    content: { t: 'plain', v: { v: 1, hosts: [host] } } } } });
            expect(metadata.statusCode, metadata.body).toBe(200);
            expect(metadata.json()).toMatchObject({ status: 'updated', revision: 0 });
            const response = path === 'promotion'
                ? await app.inject({ method: 'POST', url: homeDomainActionPathForMethod('secrets.shared.promote', 'POST'),
                    headers: headers(terminalToken), payload: { ...resource, nextSettings: null, profileMutations: [], referenceCensus,
                        remoteHostMutation: mutation } })
                : await app.inject({ method: 'POST', url: route, headers: headers(terminalToken),
                    payload: { mutation, savedSecretResources: [resource], referenceCensus } });
            expect(response.statusCode, response.body).toBe(200);
            expect((await app.inject({ method: 'GET', url: route, headers: headers(terminalToken) })).json())
                .toEqual({ status: 'present', revision: 1, content: mutation.content });
            expect(await db.savedSecretResource.count({ where: { ownerAccountId: account.id } })).toBe(1);
            expect((await db.account.findUniqueOrThrow({ where: { id: account.id } })).settingsVersion).toBe(0);
            expect(await db.accountSettingsSnapshot.count({ where: { accountId: account.id } })).toBe(0);
        } finally {
            await app.close();
            await db.savedSecretResource.deleteMany({ where: { ownerAccountId: account.id } });
            await db.userKVStore.deleteMany({ where: { accountId: account.id } });
        }
    });

    it('preserves the provider-required auth response for host metadata and SSH resource packets', async () => {
        harness.resetEnv({ AUTH_REQUIRED_LOGIN_PROVIDERS: 'github', AUTH_LOGIN_ELIGIBILITY_CACHE_TTL_MS: '0' });
        const account = await db.account.create({ data: { publicKey: null, encryptionMode: 'plain', settingsVersion: 0 } });
        const token = await auth.createToken(account.id, undefined, { signIn: { none: "readiness" }, kind: 'account', authority: 'present_user' });
        const app = createTestApp();
        await app.ready();
        const route = '/v1/account/entity-rows/remote-hosts';
        const headers = { authorization: `Bearer ${token}`, 'content-type': 'application/json',
            ...currentAccountStoredContentCompatibilityHeaders };
        const host = { id: 'ssh-provider-required', name: 'Host', ssh: { target: 'dev@example.test', authMode: 'agent' },
            createdAt: 1, updatedAt: 1, lastUsedAt: null };
        const metadataMutation = { expectedRevision: 'absent', sourceSettingsVersion: 0, referencedSavedSecretRevisions: [],
            content: { t: 'plain', v: { v: 1, hosts: [host] } } };
        const resource = { resourceId: 'ssh-provider-required-password', displayName: 'SSH password', kind: 'password', encryptionMode: 'plain',
            storedContent: { t: 'plain', v: { v: 1, name: 'SSH password', kind: 'password', value: 'eligibility-private-fixture' } } };
        const resourceMutation = { ...metadataMutation, referencedSavedSecretRevisions: [{ resourceId: resource.resourceId, revision: 1 }],
            content: { t: 'plain', v: { v: 1, hosts: [{ ...host, ssh: { ...host.ssh, authMode: 'password',
                passwordSecretRef: formatSharedSavedSecretRefV1(resource.resourceId) } }] } } };
        const refusal = { status: 403, body: { error: 'provider-required', provider: 'github' } };
        try {
            // Missing required identity is resolved by the real provider catalog/DB owner, without upstream calls.
            const read = await app.inject({ method: 'GET', url: route, headers });
            expect({ status: read.statusCode, body: read.json() }).toEqual(refusal);
            for (const payload of [{ mutation: metadataMutation }, { mutation: resourceMutation, savedSecretResources: [resource] }]) {
                const response = await app.inject({ method: 'POST', url: route, headers, payload });
                expect({ status: response.statusCode, body: response.json() }).toEqual(refusal);
            }
            expect(await db.savedSecretResource.count({ where: { ownerAccountId: account.id } })).toBe(0);
            expect(await db.userKVStore.count({ where: { accountId: account.id } })).toBe(0);
            expect((await db.account.findUniqueOrThrow({ where: { id: account.id } })).settingsVersion).toBe(0);
            expect(await db.accountSettingsSnapshot.count({ where: { accountId: account.id } })).toBe(0);
        } finally {
            await app.close();
        }
    });

    it('preserves the origin-denied auth response before a remote host catalog write', async () => {
        harness.resetEnv({ HAPPIER_WEBAPP_URL: 'https://happier.test/app' });
        const account = await db.account.create({ data: { publicKey: null, encryptionMode: 'plain', settingsVersion: 0 } });
        const pat = await auth.createApiToken({ accountId: account.id, tokenId: crypto.randomUUID(), label: await preparePlainAccountApiTokenLabel(account.id, 'Remote host origin'),
            grant: { v: 1, actions: null, targets: null, approve: false, origins: [], models: null, permissionModes: null, create: null } });
        const app = createTestApp();
        await app.ready();
        try {
            // The real global Origin hook runs before this route's ordinary PAT refusal.
            const response = await app.inject({ method: 'POST', url: '/v1/account/entity-rows/remote-hosts',
                headers: { authorization: `Bearer ${pat.token}`, origin: 'https://denied.test',
                    'content-type': 'application/json', ...currentAccountStoredContentCompatibilityHeaders },
                payload: { mutation: { expectedRevision: 'absent', sourceSettingsVersion: 0, referencedSavedSecretRevisions: [],
                    content: { t: 'plain', v: { v: 1, hosts: [] } } } } });
            expect({ status: response.statusCode, body: response.json() })
                .toEqual({ status: 403, body: { error: 'credential_origin_denied' } });
            expect(await db.userKVStore.count({ where: { accountId: account.id } })).toBe(0);
            expect(await db.savedSecretResource.count({ where: { ownerAccountId: account.id } })).toBe(0);
            expect((await db.account.findUniqueOrThrow({ where: { id: account.id } })).settingsVersion).toBe(0);
            expect(await db.accountSettingsSnapshot.count({ where: { accountId: account.id } })).toBe(0);
        } finally {
            await app.close();
        }
    });

    it('preserves the not-eligible auth response before a remote host catalog write', async () => {
        harness.resetEnv({ AUTH_REQUIRED_LOGIN_PROVIDERS: 'github', AUTH_GITHUB_ALLOWED_USERS: 'bob',
            AUTH_LOGIN_ELIGIBILITY_CACHE_TTL_MS: '0' });
        const account = await db.account.create({ data: { publicKey: null, encryptionMode: 'plain', settingsVersion: 0 } });
        await db.accountIdentity.create({ data: { accountId: account.id, provider: 'github', providerUserId: '123',
            providerLogin: 'octocat', profile: { id: 123, login: 'octocat' } } });
        const token = await auth.createToken(account.id, undefined, { signIn: { none: "readiness" }, kind: 'account', authority: 'present_user' });
        const app = createTestApp();
        await app.ready();
        try {
            // The real provider catalog and persisted linked identity resolve the configured allowlist.
            const response = await app.inject({ method: 'POST', url: '/v1/account/entity-rows/remote-hosts',
                headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json',
                    ...currentAccountStoredContentCompatibilityHeaders },
                payload: { mutation: { expectedRevision: 'absent', sourceSettingsVersion: 0, referencedSavedSecretRevisions: [],
                    content: { t: 'plain', v: { v: 1, hosts: [] } } } } });
            expect({ status: response.statusCode, body: response.json() })
                .toEqual({ status: 403, body: { error: 'not-eligible' } });
            expect(await db.userKVStore.count({ where: { accountId: account.id } })).toBe(0);
            expect(await db.savedSecretResource.count({ where: { ownerAccountId: account.id } })).toBe(0);
            expect((await db.account.findUniqueOrThrow({ where: { id: account.id } })).settingsVersion).toBe(0);
            expect(await db.accountSettingsSnapshot.count({ where: { accountId: account.id } })).toBe(0);
        } finally {
            await app.close();
            await db.accountIdentity.deleteMany({ where: { accountId: account.id } });
        }
    });

    it("allows an interactive signed session to update Settings but refuses a PAT before the direct write", async () => {
        const account = await db.account.create({
            data: {
                publicKey: null,
                encryptionMode: "plain",
                settings: null,
                settingsVersion: 0,
            },
            select: { id: true },
        });
        const [signedToken, pat] = await Promise.all([
            auth.createToken(account.id, undefined, { signIn: { none: "readiness" }, kind: "account", authority: "present_user" }),
            auth.createApiToken({
                accountId: account.id,
                tokenId: crypto.randomUUID(),
                label: await preparePlainAccountApiTokenLabel(account.id, "Settings automation regression"),
            }),
        ]);
        const app = createTestApp();
        await app.ready();

        try {
            const interactiveWrite = await app.inject({
                method: "POST",
                url: "/v2/account/settings",
                headers: {
                    authorization: `Bearer ${signedToken}`,
                    "content-type": "application/json",
                    ...currentAccountStoredContentCompatibilityHeaders,
                },
                payload: {
                    content: { t: "plain", v: { schemaVersion: 2 } },
                    expectedVersion: 0,
                },
            });
            expect(interactiveWrite.statusCode).toBe(200);
            expect(interactiveWrite.json()).toEqual({ success: true, version: 1 });

            const automationWrite = await app.inject({
                method: "POST",
                url: "/v2/account/settings",
                headers: {
                    authorization: `Bearer ${pat.token}`,
                    "content-type": "application/json",
                    ...currentAccountStoredContentCompatibilityHeaders,
                },
                payload: {
                    content: { t: "plain", v: { schemaVersion: 3 } },
                    expectedVersion: 1,
                },
            });

            expect(automationWrite.statusCode).toBe(403);
            expect(automationWrite.json()).toEqual({ error: "present_user_required" });
            await expect(db.account.findUniqueOrThrow({
                where: { id: account.id },
                select: { settingsVersion: true },
            })).resolves.toEqual({ settingsVersion: 1 });
        } finally {
            await app.close();
        }
    });

    it.each(["pat", "machine"] as const)("refuses %s credentials before an encryption migration control operation", async kind => {
        const account = await db.account.create({
            data: {
                publicKey: null,
                encryptionMode: "plain",
            },
            select: { id: true },
        });
        const machineId = kind === "machine" ? crypto.randomUUID() : null;
        let token: string;
        if (machineId !== null) {
            const signIn = await db.accountSignIn.create({ data: { accountId: account.id, kind: "terminal" } });
            token = await auth.createToken(account.id, undefined, { signIn: { existing: signIn.id }, kind: "terminal", authority: "account_automation" });
            await db.machine.create({ data: { id: machineId, accountId: account.id, signInId: signIn.id, metadata: "{}" } });
        } else {
            const pat = await auth.createApiToken({
                accountId: account.id,
                tokenId: crypto.randomUUID(),
                label: await preparePlainAccountApiTokenLabel(account.id, "Encryption migration regression"),
            });
            token = pat.token;
        }
        harness.resetEnv({ HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional", HAPPIER_FEATURE_ENCRYPTION__ALLOW_ACCOUNT_OPTOUT: "1" });
        const app = createTestApp();
        await app.ready();

        try {
            const response = await app.inject({
                method: "POST",
                url: "/v1/account/encryption/migrate/transition/prepare",
                headers: {
                    authorization: `Bearer ${token}`,
                    "content-type": "application/json",
                    ...buildAccountStoredContentCompatibilityHttpHeadersV1({
                        v: 1,
                        protocolVersion: 5,
                    }),
                },
                payload: {
                    toMode: "e2ee",
                    expectedAccountVersion: 0,
                    expectedSigningKeyFingerprint: null,
                    expectedContentKeyFingerprint: null,
                },
            });

            const mode = await app.inject({ method: "PATCH", url: "/v1/account/encryption",
                headers: { authorization: `Bearer ${token}` }, payload: { mode: "plain" } });
            expect.soft(mode.statusCode, mode.body).toBe(403);
            expect.soft(mode.json()).toEqual({ error: "present_user_required" });
            expect(response.statusCode, response.body).toBe(403);
            expect(response.json()).toEqual({ error: "present_user_required" });
            await expect(db.accountEncryptionTransition.count({
                where: { accountId: account.id },
            })).resolves.toBe(0);
        } finally {
            await app.close();
            if (machineId !== null) await db.machine.delete({ where: { id: machineId } });
        }
    });

    it("denies a PAT from legacy direct reads while missing and invalid credentials still use authentication refusal", async () => {
        const account = await db.account.create({
            data: {
                publicKey: null,
                encryptionMode: "plain",
            },
            select: { id: true },
        });
        const pat = await auth.createApiToken({
            accountId: account.id,
            tokenId: crypto.randomUUID(),
            label: await preparePlainAccountApiTokenLabel(account.id, "Read-only automation"),
        });
        const app = createTestApp();
        await app.ready();

        try {
            const [automationRead, missingCredential, invalidCredential] = await Promise.all([
                app.inject({
                    method: "GET",
                    url: "/v1/account/encryption",
                    headers: { authorization: `Bearer ${pat.token}` },
                }),
                app.inject({ method: "GET", url: "/v1/account/encryption" }),
                app.inject({
                    method: "GET",
                    url: "/v1/account/encryption",
                    headers: { authorization: "Bearer not-a-real-token" },
                }),
            ]);

            expect(automationRead.statusCode).toBe(403);
            expect(automationRead.json()).toEqual({ error: "present_user_required" });
            expect(missingCredential.statusCode).toBe(401);
            expect(missingCredential.json()).toEqual({ error: "Missing authorization header" });
            expect(invalidCredential.statusCode).toBe(401);
            expect(invalidCredential.json()).toEqual({ error: "invalid_token" });
        } finally {
            await app.close();
        }
    });

    it("projects only the authenticated Account recipient on currentness", async () => {
        const actor = await createRotatedE2eeAccount({ seed: 201 });
        const other = await createRotatedE2eeAccount({ seed: 202 });
        const actorToken = await auth.createToken(actor.accountId, { session: "actor-currentness" }, { signIn: { none: "readiness" }, kind: "account", authority: "present_user" });
        const otherToken = await auth.createToken(other.accountId, { session: "other-currentness" }, { signIn: { none: "readiness" }, kind: "account", authority: "present_user" });
        const app = createTestApp();
        await app.ready();
        const read = (token: string, claimed: string) => app.inject({ method: "GET",
            url: `/v1/account/encryption/currentness?accountId=${encodeURIComponent(claimed)}`,
            headers: { authorization: `Bearer ${token}` } });
        try {
            for (const [recipient, token, foreign] of [[actor, actorToken, other], [other, otherToken, actor]] as const) {
                const locator = await db.account.findUniqueOrThrow({ where: { id: recipient.accountId }, select: { publicKey: true } });
                const response = await read(token, foreign.accountId);
                expect(response.statusCode, response.body).toBe(200);
                expect(response.json()).toMatchObject({
                    recipientEd25519Pk: Buffer.from(locator.publicKey!, "hex").toString("base64url"),
                    signedXWingRecipient: { binding: { accountId: recipient.accountId,
                        xWingDraft11Pk: Buffer.from(recipient.currentRecipient.publicKey).toString("base64url") } },
                });
            }
        } finally {
            await app.close();
        }
    });

    it("distinguishes an unenrolled Account from broken PQ material for an authorized seal read", async () => {
        await getOrCreateServerIdentityId();
        const account = await db.account.create({ data: { ...createSignedAccountContentBinding(), encryptionMode: "e2ee" } });
        const token = await auth.createToken(account.id, undefined, { signIn: { none: "readiness" }, kind: "terminal", authority: "account_automation" });
        const app = createTestApp();
        await app.ready();
        const read = (seal: boolean) => app.inject({ method: "GET",
            url: seal ? "/v1/account/encryption/currentness?recipient=seal" : "/v1/account/encryption/currentness",
            headers: { authorization: `Bearer ${token}` } });
        try {
            const unenrolled = await read(true);
            expect(unenrolled.statusCode).toBe(200);
            expect(unenrolled.json()).toMatchObject({ recipientEnvelopeReadiness: { status: "unavailable", reason: "encryption_setup_required" } });
            expect(unenrolled.json()).not.toHaveProperty("signedXWingRecipient");
            // The ordinary read gives the same typed setup cause, so senders and the Session view agree.
            const legacy = await read(false);
            expect(legacy.json()).toMatchObject({ recipientEnvelopeReadiness: { status: "unavailable", reason: "encryption_setup_required" } });
            await db.account.update({ where: { id: account.id }, data: { pqSigningPublicKey: Buffer.alloc(1952, 1) } });
            const broken = await read(true);
            expect(broken.statusCode).toBe(200);
            expect(broken.json()).toMatchObject({ recipientEnvelopeReadiness: { status: "unavailable", reason: "encryption_inconsistent" } });
            expect(broken.json()).not.toHaveProperty("signedXWingRecipient");
            await db.account.update({ where: { id: account.id }, data: { pqSigningPublicKey: null } });
            await createRotatedE2eeAccount({ existingAccountId: account.id });
            const enrolled = await read(true);
            expect(enrolled.statusCode).toBe(200);
            expect(enrolled.json()).toMatchObject({ recipientEnvelopeReadiness: { status: "available" },
                signedXWingRecipient: { binding: { accountId: account.id } } });
        } finally {
            await app.close();
        }
    });

    it("admits an unrestricted PAT to the Account encryption currentness read while restricted and revoked tokens keep their refusal", async () => {
        const account = await db.account.create({ data: { publicKey: null, encryptionMode: "plain" }, select: { id: true } });
        const pat = await auth.createApiToken({ accountId: account.id, tokenId: crypto.randomUUID(),
            label: await preparePlainAccountApiTokenLabel(account.id, "SDK currentness") });
        const restricted = await auth.createApiToken({ accountId: account.id, tokenId: crypto.randomUUID(),
            label: await preparePlainAccountApiTokenLabel(account.id, "Session-only currentness"),
            grant: { v: 1, actions: { families: [], ids: ["session.message.send"] }, targets: null, approve: false,
                origins: [], models: null, permissionModes: null, create: null } });
        const app = createTestApp();
        await app.ready();
        const read = (token: string) => app.inject({ method: "GET", url: "/v1/account/encryption/currentness",
            headers: { authorization: `Bearer ${token}` } });

        try {
            const admitted = await read(pat.token);
            expect(admitted.statusCode, admitted.body).toBe(200);
            expect(admitted.json()).not.toHaveProperty("signedXWingRecipient");
            expect(admitted.json()).not.toHaveProperty("recipientEd25519Pk");
            expect(admitted.json()).toMatchObject({
                mode: "plain",
                signingKeyFingerprint: null,
                contentKeyFingerprint: null,
                recipientEnvelopeReadiness: { status: "unavailable", reason: "plain_account" },
            });
            const scoped = await read(restricted.token);
            expect({ status: scoped.statusCode, body: scoped.json() }).toEqual({ status: 403, body: { error: "present_user_required" } });

            await auth.revokeApiToken({ accountId: account.id, tokenId: pat.tokenId });
            expect((await read(pat.token)).statusCode).toBe(401);
        } finally {
            await app.close();
        }
    });
});
