import Fastify, { type InjectOptions } from "fastify";
import type { Server } from "socket.io";
import { randomUUID, randomBytes } from "node:crypto";
import tweetnacl from "tweetnacl";
import * as privacyKit from "privacy-kit";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { serializerCompiler, validatorCompiler, ZodTypeProvider } from "fastify-type-provider-zod";

import {
    API_TOKEN_FULL_GRANT_V1,
    ApiTokenGrantV1Schema,
    StoredApiTokenGrantV1Schema,
    AccountApiTokensCreateActionOutputV1Schema,
    AccountApiTokensListActionOutputV1Schema,
    AccountApiTokensUpdateActionOutputV1Schema,
    AccountApiTokenSelfV1Schema,
    SessionMessagesPageV1Schema,
    evaluateApiTokenGrantV1,
    isModelRefGrantedV1,
    isPermissionModeGrantedV1,
    parseAccountApiTokenBearerV1,
    signAccountContentKeyBindingV1,
    ACCOUNT_API_TOKEN_ENCRYPTION_ACCESS_HTTP_PATH_V1,
    ACCOUNT_API_TOKENS_CREATE_HTTP_PATH_V1,
    ACCOUNT_API_TOKENS_LIST_HTTP_PATH_V1,
    ACCOUNT_API_TOKENS_REVOKE_ALL_HTTP_PATH_V1,
    ACCOUNT_API_TOKENS_REVOKE_HTTP_PATH_V1,
    ACCOUNT_API_TOKENS_UPDATE_HTTP_PATH_V1,
    MACHINE_PLAIN_DATA_KEY_MARKER,
    encodePlainMachineStoredContent,
    FeaturesResponseSchema,
    readServerEnabledBit,
} from "@happier-dev/protocol";
import {
    ApprovalProfileArtifactChangeV1Schema,
    executeApprovalProfileArtifactChangeV1,
    listReadableApprovalProfilesV1,
    type ApprovalProfileArtifactStoreV1,
} from "@happier-dev/protocol/actions/approvalProfileArtifactV1";
import { APPROVAL_PROFILE_ARTIFACT_KIND_V1, decodeArtifactKindV1 } from "@happier-dev/protocol/artifacts/artifactKindV1";
import { materializeApiTokenApprovalProfileGrantV1 } from "@happier-dev/protocol/auth/apiTokenGrant";
import { READ_ONLY_APPROVAL_PROFILE_ID } from "@happier-dev/protocol/actions/approvalProfileIdV1";
import { AUTHORITY_CEILING_HEADER_V1 } from "@happier-dev/protocol/actions/invocationAuthority";
import { USAGE_PRICE_ACTION_IDS } from "@happier-dev/protocol/usage/usageActionIdsV1";
import { createAccountPqEnrollmentSigningInput, createAccountPqPossessionSigningInput } from "@happier-dev/protocol/crypto/accountPqEnrollment";
import { deriveAccountMlDsa65PublicKey, signAccountMlDsa65 } from "@happier-dev/protocol/crypto/accountMlDsa65";
import { encodeBase64 } from "@happier-dev/protocol/crypto/base64";
import { deriveAccountXWingSeedV1 } from "@happier-dev/protocol/crypto/keyDerivation";
import { createXWingDraft11Recipient } from "@happier-dev/protocol/crypto/xWingDraft11";
import { openApiTokenEncryptionAccessV2, wrapApiTokenEncryptionAccessV2 } from "@happier-dev/protocol/crypto/apiTokenEncryptionAccess";

import { auth } from "@/app/auth/auth";
import { setAccountStatusInTx } from "@/app/home/governance/accountLifecycle";
import { getOrCreateServerIdentityId, initializeServerIdentityCache } from "@/app/serverIdentity/serverIdentity";
import { resolveCurrentSessionPublishersFromServer } from "@/app/api/socket/externalActionDispatcher";
import { createSessionPublisherPresence } from "@/app/presence/sessionPublisherPresence";
import { getAccountSessionSocketRoom } from "@/app/api/socketRooms";
import { ACCOUNT_API_TOKENS_REVOKE_ACTION_ID_V1, SESSION_TRANSCRIPT_GET_ACTION_ID_V1 } from "@happier-dev/protocol/actions/actionIds";
import { enableAuthentication } from "@/app/api/utils/enableAuthentication";
import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { acquireAccountSessionOwnerMetadataFenceInTx } from "@/app/encryption/accountSessionOwnerMetadataFence";
import { admitAccountPqEnrollmentInTx } from "@/app/encryption/accountContentKeyAdmission";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { observeSqliteRequests } from "@/testkit/observeSqliteRequests";
import { createEnrolledE2eeFixtureAccount } from "@/testkit/accountEncryption";

import { registerAccountApiTokenManagementRoutes } from "./registerAccountApiTokenManagementRoutes";
import { registerSessionCreateOrLoadRoute } from "../session/registerSessionCreateOrLoadRoute";
import { registerSessionMessageRoutes } from "../session/registerSessionMessageRoutes";
import { createSessionMessage } from "@/app/session/sessionWriteService";
import type { Fastify as AppFastify } from "@/app/api/types";
import { plainPrivateLabel, prepareCurrentE2eeAccountApiTokenLabel, preparePlainAccountApiTokenLabel } from "@/testkit/privateLabelFixture";

import { createRotatedE2eeAccount } from "@/testkit/rotatedAccount";
import { registerAccountEncryptionRoutes } from "../account/registerAccountEncryptionRoutes";
import { registerAccountUsageRoutes } from "../account/registerAccountUsageRoutes";
import { registerExternalActionRoutes } from "../actions/registerExternalActionRoutes";
import { artifactsRoutes } from "../artifacts/artifactsRoutes";
import { resolveFeaturesFromEnvReadOnly } from "@/app/features/registry";

type RotatedProfileCredentials = Readonly<{
    token: string;
    encryption: Readonly<{ type: "rotatedContent"; contentRoot: Uint8Array; recoveryLocator: Uint8Array }>;
}>;

async function importWorkspaceSource<T>(specifier: string): Promise<T> {
    // Resolve real CLI transport at runtime while keeping Server typechecking rooted in this package.
    return import(specifier) as Promise<T>;
}

function createTestApp() {
    const app = Fastify({ logger: false });
    app.setValidatorCompiler(validatorCompiler);
    app.setSerializerCompiler(serializerCompiler);
    const typed = app.withTypeProvider<ZodTypeProvider>() as unknown as AppFastify;
    enableAuthentication(typed);
    registerAccountApiTokenManagementRoutes(typed);
    registerSessionCreateOrLoadRoute(typed);
    return typed;
}

function bearer(token: string): Readonly<{ authorization: string }> {
    return { authorization: `Bearer ${token}` };
}

async function createMachineTerminal(accountId: string, accessClass: "full" | "restricted"): Promise<string> {
    const signIn = await db.accountSignIn.create({ data: { accountId, kind: "terminal" } });
    await db.machine.create({ data: {
        id: randomUUID(), accountId, signInId: signIn.id, accessClass, metadata: "{}",
    } });
    return auth.createToken(accountId, undefined, {
        kind: "terminal", authority: "account_automation", signIn: { existing: signIn.id },
    });
}

describe("authRoutes (API-token management) (integration)", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-auth-api-token-management-",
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
        await db.sessionMessage.deleteMany();
        await db.accessKey.deleteMany();
        await db.session.deleteMany();
        await db.machine.deleteMany();
        await db.account.deleteMany();
    });

    afterAll(async () => {
        if (harness) await harness.close();
    });

    it("returns the label mode refusal from the API token route", async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'e2ee' } });
        const token = await auth.createToken(account.id, undefined, { signIn: { replaces: { tokenEpoch: 0 } },
            kind: 'account', authority: 'present_user' });
        const app = createTestApp();
        try {
            const response = await app.inject({ method: 'POST', url: ACCOUNT_API_TOKENS_CREATE_HTTP_PATH_V1,
                headers: bearer(token), payload: { tokenId: randomUUID(), label: plainPrivateLabel('Wrong mode') } });
            expect(response.statusCode).toBe(400);
            expect(response.json()).toEqual({ error: 'api_token_label_mode_mismatch' });
        } finally {
            await app.close();
        }
    });

    it("returns the label refusal on rename and keeps the stored label", async () => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const signIn = await auth.createToken(account.id, undefined, { signIn: { replaces: { tokenEpoch: 0 } },
            kind: 'account', authority: 'present_user' });
        const tokenId = randomUUID();
        const oldLabel = await preparePlainAccountApiTokenLabel(account.id, 'Original');
        const app = createTestApp();
        try {
            const created = await app.inject({ method: 'POST', url: ACCOUNT_API_TOKENS_CREATE_HTTP_PATH_V1,
                headers: bearer(signIn), payload: { tokenId, label: oldLabel } });
            expect(created.statusCode).toBe(200);
            const where = { id: tokenId };
            const original = await db.accountApiToken.findUniqueOrThrow({ where, select: { label: true } });
            await db.account.update({ where: { id: account.id }, data: { encryptionMode: 'e2ee' } });
            const renamed = await app.inject({ method: 'POST', url: ACCOUNT_API_TOKENS_UPDATE_HTTP_PATH_V1,
                headers: bearer(signIn), payload: { tokenId, label: plainPrivateLabel('Stale rename') } });
            expect.soft(renamed.statusCode).toBe(400);
            expect.soft(renamed.json()).toEqual({ error: 'api_token_label_mode_mismatch' });
            await expect(db.accountApiToken.findUniqueOrThrow({ where, select: { label: true } })).resolves.toEqual(original);
        } finally {
            await app.close();
        }
    });

    it("admits unbound and own Full terminals to the mint owner while refusing Restricted custody", async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: "e2ee" } });
        const issueTerminal = async (binding?: "restricted") => {
            const signIn = await db.accountSignIn.create({ data: { accountId: account.id, kind: "terminal" } });
            if (binding) {
                await db.machine.create({ data: {
                    id: randomUUID(), accountId: account.id, signInId: signIn.id, accessClass: binding, metadata: "{}",
                } });
            }
            return auth.createToken(account.id, undefined, {
                kind: "terminal", authority: "account_automation", signIn: { existing: signIn.id },
            });
        };
        const app = createTestApp();
        try {
            const unbound = await issueTerminal();
            const full = await createMachineTerminal(account.id, "full");
            const restricted = await issueTerminal("restricted");
            const tokenId = randomUUID();
            // Deliberately fail label admission after custody has been checked under the mint fence.
            // This distinguishes admission from refusal without creating a bearer.
            const create = (signIn: string) => app.inject({
                method: "POST", url: ACCOUNT_API_TOKENS_CREATE_HTTP_PATH_V1, headers: bearer(signIn),
                payload: { tokenId, label: plainPrivateLabel("Wrong mode") },
            });
            for (const signIn of [unbound, full]) {
                const response = await create(signIn);
                expect(response.statusCode).toBe(400);
                expect(response.json<{ error?: string }>().error).toBe("api_token_label_mode_mismatch");
            }
            const refused = await create(restricted);
            expect(refused.statusCode).toBe(403);
            expect(refused.json<{ error?: string }>().error).toBe("present_user_required");
            expect(await db.accountApiToken.count({ where: { accountId: account.id } })).toBe(0);
        } finally {
            await app.close();
        }
    });

    it("admits an Account sign-in tied to its own Full Machine like a terminal and refuses it on Restricted custody", async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: "e2ee" } });
        const issueAccountSignIn = async (accessClass?: "full" | "restricted") => {
            const signIn = await db.accountSignIn.create({ data: { accountId: account.id, kind: "account" } });
            if (accessClass) {
                await db.machine.create({ data: {
                    id: randomUUID(), accountId: account.id, signInId: signIn.id, accessClass, metadata: "{}",
                } });
            }
            return auth.createToken(account.id, undefined, {
                kind: "account", authority: "present_user", signIn: { existing: signIn.id },
            });
        };
        const app = createTestApp();
        try {
            const unbound = await issueAccountSignIn();
            const full = await issueAccountSignIn("full");
            const restricted = await issueAccountSignIn("restricted");
            const create = (signIn: string) => app.inject({
                method: "POST", url: ACCOUNT_API_TOKENS_CREATE_HTTP_PATH_V1, headers: bearer(signIn),
                payload: { tokenId: randomUUID(), label: plainPrivateLabel("Wrong mode") },
            });
            // The app's unbound sign-in is unchanged; the bound one gains the terminal's Full custody.
            for (const signIn of [unbound, full]) {
                const response = await create(signIn);
                expect(response.statusCode).toBe(400);
                expect(response.json<{ error?: string }>().error).toBe("api_token_label_mode_mismatch");
            }
            const refused = await create(restricted);
            expect(refused.statusCode).toBe(403);
            expect(refused.json<{ error?: string }>().error).toBe("present_user_required");
            expect(await db.accountApiToken.count({ where: { accountId: account.id } })).toBe(0);
        } finally {
            await app.close();
        }
    });

    it("issues a session-scoped credential through HTTP and admits only its stored grant at transcript ingress", async () => {
        harness.resetEnv({ HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional' });
        const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const sessions = await Promise.all([0, 1].map(() => db.session.create({ data: {
            accountId: account.id, tag: randomUUID(), encryptionMode: 'plain', metadata: '{}',
        } })));
        const session = sessions[0]!;
        const appended = await createSessionMessage({ inputAdmission: 'authenticatedAccount', actorUserId: account.id,
            authentication: { env: process.env, authority: 'present_user', authenticationEvidence: [] },
            sessionId: session.id, localId: 'scoped-http-row', messageRole: 'user',
            content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'Only this chat' } } } });
        if (!appended.ok) throw new Error(`Append failed: ${appended.error}`);
        const grant = ApiTokenGrantV1Schema.parse({ ...API_TOKEN_FULL_GRANT_V1,
            actions: { families: [], ids: ['session.transcript.get'] },
            targets: { sessions: [session.id], machines: [] }, approve: false });
        const signed = await auth.createToken(account.id, undefined, { signIn: { replaces: { tokenEpoch: 0 } }, kind: 'account', authority: 'present_user' });
        const app = createTestApp();
        registerSessionMessageRoutes(app);
        const endpoint = await app.listen({ host: '127.0.0.1', port: 0 });
        try {
            const created = await fetch(`${endpoint}${ACCOUNT_API_TOKENS_CREATE_HTTP_PATH_V1}`, {
                method: 'POST', headers: { ...bearer(signed), 'content-type': 'application/json' },
                body: JSON.stringify({ tokenId: randomUUID(), label: await preparePlainAccountApiTokenLabel(account.id, 'Scoped HTTP'), grant }),
            });
            expect(created.status).toBe(200);
            const issued = AccountApiTokensCreateActionOutputV1Schema.parse(await created.json());
            const stored = await db.accountApiToken.findUniqueOrThrow({ where: { id: issued.apiToken.tokenId } });
            expect(StoredApiTokenGrantV1Schema.parse(stored.accessGrant)).toEqual(grant);
            const self = await fetch(`${endpoint}/v1/auth/api-tokens/self`, { headers: bearer(issued.token) });
            expect(self.status).toBe(200);
            expect(AccountApiTokenSelfV1Schema.parse(await self.json())).toMatchObject({
                credentialId: issued.apiToken.tokenId, accountId: account.id, grant,
            });
            const allowed = await fetch(`${endpoint}/v1/sessions/${session.id}/messages?afterSeq=0`, { headers: bearer(issued.token) });
            expect(allowed.status).toBe(200);
            expect(SessionMessagesPageV1Schema.parse(await allowed.json()).messages).toMatchObject([
                { id: appended.message.id, seq: appended.message.seq, content: { t: 'plain', v: {
                    role: 'user', content: { type: 'text', text: 'Only this chat' },
                } } },
            ]);
            const denied = await fetch(`${endpoint}/v1/sessions/${sessions[1]!.id}/messages?afterSeq=0`, { headers: bearer(issued.token) });
            expect(denied.status).toBe(403);
            expect(await denied.json()).toEqual({ error: 'credential_scope_denied' });
            // Same target, different Action: a read-only token cannot append input.
            const send = await fetch(`${endpoint}/v2/sessions/${session.id}/messages`, {
                method: 'POST', headers: { ...bearer(issued.token), 'content-type': 'application/json' },
                body: JSON.stringify({ localId: 'refused-input', content: { t: 'plain', v: {
                    role: 'user', content: { type: 'text', text: 'Forbidden input' },
                } } }),
            });
            expect(send.status).toBe(403);
            expect(await send.json()).toEqual({ error: 'credential_scope_denied' });
            expect(await db.sessionMessage.count({ where: { sessionId: session.id } })).toBe(1);
        } finally { await app.close(); }
    });

    it("refuses forged session creation authorization before creating a Session", async () => {
        harness.resetEnv({ HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional' });
        const account = await db.account.create({ data: { publicKey: `pat-creator-${randomUUID()}`, encryptionMode: 'plain' } });
        const signed = await auth.createToken(account.id, undefined, { signIn: { replaces: { tokenEpoch: 0 } }, kind: 'account', authority: 'present_user' });
        const app = createTestApp();
        await app.ready();
        try {
            const response = await app.inject({ method: 'POST', url: '/v1/sessions',
                headers: { ...bearer(signed), 'x-happier-account-stored-content-protocol': '2',
                    'x-happier-session-creation-authorization': 'forged' },
                payload: { tag: randomUUID(), metadataLayoutVersion: 1, sharedMetadata: { ciphertext: '{"v":1}' },
                    ownerMetadata: { t: 'plain', v: { v: 1 } }, encryptionMode: 'plain' } });
            expect(response.statusCode, response.body).toBe(401);
            expect(await db.session.count({ where: { accountId: account.id } })).toBe(0);
        } finally { await app.close(); }
    });

    it("persists a restricted grant, attenuates children, and revokes children only when access changes", async () => {
        const account = await db.account.create({ data: { publicKey: `pat-grant-${randomUUID()}`, encryptionMode: 'plain' } });
        const signed = await auth.createToken(account.id, undefined, { signIn: { replaces: { tokenEpoch: 0 } }, kind: 'account', authority: 'present_user' });
        const grant = {
            v: 1, actions: { families: [], ids: ['session.message.send', 'session.transcript.get'] },
            targets: { sessions: ['S1'], machines: [] }, approve: false, origins: ['https://example.com'],
            models: null, permissionModes: ['default'], create: null,
        };
        const tokenId = randomUUID();
        const expiresAt = new Date(Date.now() + 60_000).toISOString();
        const app = createTestApp();
        await app.ready();
        try {
            const created = await app.inject({ method: 'POST', url: ACCOUNT_API_TOKENS_CREATE_HTTP_PATH_V1,
                headers: bearer(signed), payload: { tokenId, label: await preparePlainAccountApiTokenLabel(account.id, 'Restricted'), grant, expiresAt } });
            expect(created.statusCode, created.body).toBe(200);
            expect(created.json().apiToken.grant).toEqual(grant);
            const parent = created.json().token;
            const childPayload = { tokenId: randomUUID(), label: await preparePlainAccountApiTokenLabel(account.id, 'Child'), expiresAt, grant };
            const mint = (credential: string, payload: InjectOptions['payload'] = childPayload) => app.inject({ method: 'POST',
                url: '/v1/auth/api-tokens/children/create', headers: bearer(credential), payload });
            const wider = await mint(parent, { ...childPayload, grant: { ...grant, targets: null } });
            expect(wider.statusCode, wider.body).toBe(400);
            expect(wider.json()).toEqual({ error: 'api_token_child_invalid' });
            const tooLate = await mint(parent, { ...childPayload, expiresAt: new Date(Date.now() + 120_000).toISOString() });
            expect(tooLate.statusCode).toBe(400);
            const child = await mint(parent);
            expect(child.statusCode, child.body).toBe(200);
            expect(child.json().apiToken.hasEncryptionAccess).toBe(false);
            const childCredential = child.json().token;
            expect((await mint(childCredential, { ...childPayload, tokenId: randomUUID() })).statusCode).toBe(403);
            const self = await app.inject({ method: 'GET', url: '/v1/auth/api-tokens/self', headers: bearer(childCredential) });
            expect(self.statusCode, self.body).toBe(200);
            // Another token picked its Actions, so the approval settings still answer for it.
            expect(self.json()).toEqual({ accountId: account.id, accountEncryptionMode: 'plain', credentialId: childPayload.tokenId,
                parentTokenId: tokenId, expiresAt, grant: { ...grant, followsApprovalSettings: true }, embedConfig: null });
            const list = await app.inject({ method: 'POST', url: ACCOUNT_API_TOKENS_LIST_HTTP_PATH_V1,
                headers: bearer(signed), payload: {} });
            expect(list.json().tokens).toEqual([expect.objectContaining({ tokenId, grant, activeChildCount: 1 })]);
            const edit = (payload: InjectOptions['payload']) => app.inject({ method: 'POST', url: '/v1/auth/api-tokens/update',
                headers: bearer(signed), payload });
            expect((await edit({ tokenId, label: await preparePlainAccountApiTokenLabel(account.id, 'Renamed') })).statusCode).toBe(200);
            expect((await auth.verifyPat(childCredential)).ok).toBe(true);
            const embedConfig = { v: 1, ui: { attachments: false }, newChat: { enabled: false },
                organization: { folderId: null, tagIds: [] }, style: null };
            expect((await edit({ tokenId, embedConfig })).statusCode).toBe(200);
            const afterPresentationEdit = await app.inject({ method: 'GET', url: '/v1/auth/api-tokens/self', headers: bearer(childCredential) });
            expect(afterPresentationEdit.statusCode).toBe(200);
            expect(afterPresentationEdit.json().embedConfig).toEqual(embedConfig);
            expect((await auth.verifyPat(childCredential)).ok).toBe(true);
            expect((await edit({ tokenId, grant: { ...grant, actions: { families: [], ids: ['session.transcript.get'] } } })).statusCode).toBe(200);
            expect((await auth.verifyPat(childCredential)).ok).toBe(false);
            const fresh = await mint(parent, { ...childPayload, tokenId: randomUUID(),
                grant: { ...grant, actions: { families: [], ids: ['session.transcript.get'] } } });
            expect(fresh.statusCode, fresh.body).toBe(200);
            await app.inject({ method: 'POST', url: ACCOUNT_API_TOKENS_REVOKE_HTTP_PATH_V1,
                headers: bearer(signed), payload: { tokenId } });
            expect((await auth.verifyPat(fresh.json().token)).ok).toBe(false);
        } finally {
            await app.close();
        }
    });

    it("keeps the same root and child usable after encrypted profile metadata edits and a no-op", async () => {
        const owner = await createRotatedE2eeAccount();
        const serverIdentityId = await getOrCreateServerIdentityId();
        await initializeServerIdentityCache();
        const app = createTestApp();
        artifactsRoutes(app);
        registerAccountEncryptionRoutes(app);
        registerExternalActionRoutes(app);
        registerAccountUsageRoutes(app);

        try {
            const serverHttpBaseUrl = await app.listen({ host: "127.0.0.1", port: 0 });
            const { publicKey } = await db.account.findUniqueOrThrow({ where: { id: owner.accountId }, select: { publicKey: true } });
            if (!publicKey) throw new Error("Missing recovery locator on the encrypted Account");
            const signed = await auth.createToken(owner.accountId, undefined, {
                signIn: { replaces: { tokenEpoch: owner.tokenEpoch } }, kind: "account", authority: "present_user",
            });

            // Supply the Home's negotiated feature snapshot without booting its unrelated public status services.
            const features = FeaturesResponseSchema.parse(resolveFeaturesFromEnvReadOnly(process.env));
            expect(readServerEnabledBit(features, "artifacts.queryHints")).toBe(true);
            const { createCredentialedAccountArtifactStore } = await importWorkspaceSource<{
                createCredentialedAccountArtifactStore(
                    credentials: RotatedProfileCredentials,
                    options: {
                        serverIdentityId: string;
                        resolveServerFeaturesSnapshot: () => { status: "ready"; features: typeof features };
                    },
                ): ApprovalProfileArtifactStoreV1;
            }>("../../../../../../cli/src/api/artifacts/accountArtifactStore");
            const { runWithServerHttpBaseUrl } = await importWorkspaceSource<{
                runWithServerHttpBaseUrl<T>(url: string, operation: () => T): T;
            }>("../../../../../../cli/src/api/client/serverHttpBaseUrl");
            const store = createCredentialedAccountArtifactStore({ token: signed, encryption: {
                type: "rotatedContent", contentRoot: owner.rotatedRoot,
                recoveryLocator: Buffer.from(publicKey, "hex"),
            } }, { serverIdentityId, resolveServerFeaturesSnapshot: () => ({ status: "ready", features }) });
            // The profile owner produces the edit; the real CLI transport seals
            // and sends it to the fixture Home with its actual identity and URL.
            const save = async (profileChange: unknown) => {
                const parsed = ApprovalProfileArtifactChangeV1Schema.safeParse(profileChange);
                expect(parsed.success, "Approval profile edit is accepted by the signed Action schema").toBe(true);
                if (!parsed.success) throw parsed.error;
                const result = await runWithServerHttpBaseUrl(serverHttpBaseUrl,
                    () => executeApprovalProfileArtifactChangeV1(store, parsed.data));
                if (!result.ok) throw new Error(`Profile save failed: ${result.errorCode}`);
                return result;
            };
            const profile = { name: "Original profile", unlistedDefault: "off" as const, actions: {
                [USAGE_PRICE_ACTION_IDS.get]: { enabled: true },
            } };
            const saved = await save({ kind: "create", profile });
            const { id, revision } = saved.result.profileChange;
            const row = await db.artifact.findUniqueOrThrow({ where: { id }, select: {
                accountId: true, kind: true, headerVersion: true, bodyVersion: true,
            } });
            expect(row).toMatchObject({ accountId: owner.accountId, ...revision });
            expect(decodeArtifactKindV1(row.kind).kindHint).toBe(APPROVAL_PROFILE_ARTIFACT_KIND_V1);
            if (!saved.profile) throw new Error("Missing saved approval profile");
            const grant = materializeApiTokenApprovalProfileGrantV1(API_TOKEN_FULL_GRANT_V1, saved.profile);

            const tokenId = randomUUID();
            const label = await prepareCurrentE2eeAccountApiTokenLabel(owner.accountId, tokenId, "Named grant");
            const created = await app.inject({ method: "POST", url: ACCOUNT_API_TOKENS_CREATE_HTTP_PATH_V1,
                headers: bearer(signed), payload: { tokenId, label, grant } });
            expect(created.statusCode, created.body).toBe(200);
            const root = AccountApiTokensCreateActionOutputV1Schema.parse(created.json());

            const childId = randomUUID();
            const childLabel = await prepareCurrentE2eeAccountApiTokenLabel(owner.accountId, childId, "Embed child");
            const childResponse = await app.inject({ method: "POST", url: "/v1/auth/api-tokens/children/create",
                headers: bearer(root.token), payload: { tokenId: childId, label: childLabel, grant,
                    expiresAt: new Date(Date.now() + 60_000).toISOString() } });
            expect(childResponse.statusCode, childResponse.body).toBe(200);
            const child = AccountApiTokensCreateActionOutputV1Schema.parse(childResponse.json());

            const readUsage = (token: string) => app.inject({ method: "POST", url: `/v1/actions/${USAGE_PRICE_ACTION_IDS.get}`,
                headers: bearer(token), payload: { v: 1, requestId: randomUUID(), input: {} } });
            for (const token of [root.token, child.token]) {
                const before = await readUsage(token);
                expect(before.statusCode, before.body).toBe(200);
                expect(before.json()).toMatchObject({ execution: { ok: true } });
            }
            const renamed = { ...profile, name: "Renamed profile" };
            const described = { ...renamed, description: "Read-only usage pricing" };
            let currentRevision = revision;
            for (const edit of [
                { label: "rename", content: renamed, changesRevision: true },
                { label: "description edit", content: described, changesRevision: true },
                { label: "no-op", content: described, changesRevision: false },
            ]) {
                const updated = await save({ kind: "update", id, expectedRevision: currentRevision, profile: edit.content });
                const nextRevision = updated.result.profileChange.revision;
                if (edit.changesRevision) expect(nextRevision, edit.label).not.toEqual(currentRevision);
                else expect(nextRevision, edit.label).toEqual(currentRevision);
                currentRevision = nextRevision;
                const reopened = await runWithServerHttpBaseUrl(serverHttpBaseUrl, () => store.read(id));
                if (!reopened) throw new Error(`Missing encrypted profile after the ${edit.label}`);
                expect(listReadableApprovalProfilesV1([reopened]), edit.label).toEqual([
                    expect.objectContaining({ id, profile: { id, ...edit.content }, revision: currentRevision }),
                ]);
                for (const [kind, token] of [["root", root.token], ["embed", child.token]] as const) {
                    const after = await readUsage(token);
                    const outcome = `${kind} bearer after the ${edit.label}`;
                    expect(after.statusCode, outcome).toBe(200);
                    expect(after.json(), outcome).toMatchObject({ execution: { ok: true } });
                }
            }
        } finally {
            owner.retiredContent.secretKey.fill(0);
            owner.currentRecipient.secretKey.fill(0);
            owner.rotatedRoot.fill(0);
            await app.close();
            await db.artifact.deleteMany({ where: { accountId: owner.accountId } });
        }
    });

    it("binds only the profile rules on the selected root through the existing update route", async () => {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const signed = await auth.createToken(account.id, undefined, { kind: "account", authority: "present_user",
            signIn: { replaces: { tokenEpoch: account.tokenEpoch } } });
        const terminalSignIn = await db.accountSignIn.create({ data: { accountId: account.id, kind: "terminal" } });
        const terminal = await auth.createToken(account.id, undefined, { kind: "terminal", authority: "account_automation",
            signIn: { existing: terminalSignIn.id } });
        const tokenId = randomUUID();
        const target = { sessions: [], machines: [randomUUID()] };
        await auth.createApiToken({
            accountId: account.id, tokenId, label: await preparePlainAccountApiTokenLabel(account.id, "Scoped root"),
            grant: { ...API_TOKEN_FULL_GRANT_V1, targets: target },
        });
        const app = createTestApp();
        try {
            const profileId = READ_ONLY_APPROVAL_PROFILE_ID;
            const update = (kind: "bind" | "retry", headers: Readonly<Record<string, string>> = bearer(signed)) => app.inject({
                method: "POST", url: ACCOUNT_API_TOKENS_UPDATE_HTTP_PATH_V1, headers,
                payload: { tokenId, profileUpdate: { kind, binding: { profileId }, actions: null } },
            });
            const retry = await update("retry");
            expect(retry.statusCode, retry.body).toBe(403);
            expect(retry.json()).toEqual({ error: "approval_profile_changed" });

            const automation = await update("bind", { ...bearer(terminal), [AUTHORITY_CEILING_HEADER_V1]: "account_automation" });
            expect(automation.statusCode, automation.body).toBe(403);
            expect(automation.json()).toEqual({ error: "present_user_required" });
            const bind = await update("bind", bearer(terminal));
            expect(bind.statusCode, bind.body).toBe(200);
            const { apiToken } = AccountApiTokensUpdateActionOutputV1Schema.parse(bind.json());
            expect(apiToken.grant).toMatchObject({ targets: target, approvalProfile: { profileId }, actions: null });
            expect((await update("retry")).statusCode).toBe(200);
            // A CLI sign-in is normally bound to its Machine; its custody decides, as it does for a new token.
            const full = await createMachineTerminal(account.id, "full");
            const restricted = await createMachineTerminal(account.id, "restricted");
            for (const kind of ["bind", "retry"] as const) {
                const fromFull = await update(kind, bearer(full));
                expect(fromFull.statusCode, fromFull.body).toBe(200);
                const fromRestricted = await update(kind, bearer(restricted));
                expect(fromRestricted.statusCode, fromRestricted.body).toBe(403);
                expect(fromRestricted.json()).toEqual({ error: "present_user_required" });
                const fromAutomation = await update(kind, { ...bearer(full), [AUTHORITY_CEILING_HEADER_V1]: "account_automation" });
                expect(fromAutomation.statusCode, fromAutomation.body).toBe(403);
            }
            // The rest of a token's settings stay with the app.
            const rename = await app.inject({ method: "POST", url: ACCOUNT_API_TOKENS_UPDATE_HTTP_PATH_V1, headers: bearer(full),
                payload: { tokenId, label: await preparePlainAccountApiTokenLabel(account.id, "Renamed") } });
            expect(rename.statusCode, rename.body).toBe(403);

            const other = await db.account.create({ data: { encryptionMode: "plain" } });
            const otherSigned = await auth.createToken(other.id, undefined, { kind: "account", authority: "present_user",
                signIn: { replaces: { tokenEpoch: other.tokenEpoch } } });
            const crossAccount = await update("bind", bearer(otherSigned));
            await db.accountApiToken.delete({ where: { id: tokenId } });
            const deleted = await update("bind");
            for (const refused of [crossAccount, deleted]) {
                expect(refused.statusCode, refused.body).toBe(403);
                expect(refused.json()).toEqual({ error: "api_token_required" });
            }

            const retired = await auth.createToken(other.id, undefined, { kind: "account", authority: "present_user",
                signIn: { replaces: { tokenEpoch: other.tokenEpoch } } });
            await db.account.update({ where: { id: other.id }, data: { tokenEpoch: { increment: 1 } } });
            expect((await update("bind", bearer(retired))).statusCode).toBe(401);
        } finally { await app.close(); }
    });

    it("opens approval for a signed root revoke by id without a Machine", async () => {
        const actionId = ACCOUNT_API_TOKENS_REVOKE_ACTION_ID_V1;
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const signed = await auth.createToken(account.id, undefined, { kind: "account", authority: "present_user",
            signIn: { replaces: { tokenEpoch: account.tokenEpoch } } });
        const tokenId = randomUUID();
        const root = await auth.createApiToken({
            accountId: account.id, tokenId, label: await preparePlainAccountApiTokenLabel(account.id, "Root to revoke"),
        });
        const app = createTestApp();
        registerExternalActionRoutes(app);
        try {
            const revoke = () => app.inject({
                method: "POST", url: `/v1/actions/${actionId}`, headers: bearer(signed),
                payload: { v: 1, input: { tokenId } },
            });
            const readSelf = () => app.inject({
                method: "GET", url: "/v1/auth/api-tokens/self", headers: bearer(root.token),
            });
            const response = await revoke();
            expect(response.statusCode, response.body).toBe(200);
            expect(response.json()).toMatchObject({ execution: { ok: false, errorCode: "approval_required" } });
            expect((await readSelf()).statusCode).toBe(200);
        } finally { await app.close(); }
    });

    it("does not grant child API-token issuance to a Restricted installation", async () => {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const signIn = await db.accountSignIn.create({ data: { accountId: account.id, kind: "terminal" } });
        const machineId = randomUUID();
        const installationId = randomUUID();
        await db.machine.create({ data: {
            id: machineId, accountId: account.id, signInId: signIn.id, installationId,
            accessClass: "restricted", metadata: "{}",
        } });
        const restricted = await auth.createToken(account.id, {
            restrictedMachine: { v: 1, homeId: await getOrCreateServerIdentityId(), machineId, installationId },
        }, { kind: "restricted_machine", authority: "account_automation", signIn: { existing: signIn.id } });
        const tokenId = randomUUID();
        const app = createTestApp();
        try {
            const response = await app.inject({ method: "POST", url: "/v1/auth/api-tokens/children/create",
                headers: bearer(restricted), payload: { tokenId,
                    label: await preparePlainAccountApiTokenLabel(account.id, "Child"),
                    expiresAt: new Date(Date.now() + 60_000).toISOString(),
                    grant: { ...API_TOKEN_FULL_GRANT_V1, targets: { sessions: [], machines: [machineId] } },
                } });
            expect(response.statusCode, response.body).toBe(403);
            expect(response.json()).toEqual({ error: "present_user_required" });
            expect(await db.accountApiToken.findUnique({ where: { id: tokenId } })).toBeNull();
        } finally {
            await app.close();
        }
    });

    it("discovers all Session targets in one socket census when minting a child token", async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const machineId = randomUUID();
        await db.machine.create({ data: { id: machineId, accountId: account.id, metadata: '{}' } });
        const sessionIds = [randomUUID(), randomUUID()];
        const parent = await auth.createApiToken({
            accountId: account.id, tokenId: randomUUID(), label: await preparePlainAccountApiTokenLabel(account.id, 'Machine parent'),
            grant: { ...API_TOKEN_FULL_GRANT_V1, targets: { sessions: [], machines: [machineId] } },
        });
        const expectedRooms = sessionIds.map(sessionId => getAccountSessionSocketRoom(account.id, sessionId));
        const discovered: Array<string | string[]> = [];
        const sockets = new Map<string, { data: Record<string, unknown> }>();
        const io = { in: (room: string | string[]) => ({ fetchSockets: async () => {
            discovered.push(room);
            return [room].flat().flatMap(name => {
                const socket = sockets.get(name);
                return socket ? [socket] : [];
            });
        } }) } as unknown as Server;
        const presence = createSessionPublisherPresence();
        const app = createTestApp();
        app.resolveCurrentSessionMachines = async input => {
            const publishers = await resolveCurrentSessionPublishersFromServer({ ...input, io, presence });
            return new Map([...publishers].map(([sessionId, publisher]) => [sessionId, publisher.machineId]));
        };
        const grant = { ...API_TOKEN_FULL_GRANT_V1, targets: { sessions: sessionIds, machines: [] } };
        const mint = async () => app.inject({ method: 'POST', url: '/v1/auth/api-tokens/children/create',
            headers: bearer(parent.token), payload: { tokenId: randomUUID(),
                label: await preparePlainAccountApiTokenLabel(account.id, 'Session child'),
                expiresAt: new Date(Date.now() + 60_000).toISOString(), grant } });
        try {
            const withoutPublishers = await mint();
            expect(withoutPublishers.statusCode, withoutPublishers.body).toBe(400);
            expect(withoutPublishers.json()).toEqual({ error: 'api_token_child_invalid' });
            expect(discovered).toEqual([expectedRooms]);

            for (const sessionId of sessionIds) {
                await db.session.create({ data: { id: sessionId, accountId: account.id, tag: randomUUID(), metadata: '{}' } });
                await db.accessKey.create({ data: { accountId: account.id, machineId, sessionId, data: 'opaque' } });
                const socket = { data: {} as Record<string, unknown> };
                const result = await presence.registerPublisher({ socket, binding: { accountId: account.id, machineId, sessionId },
                    completeActivitySnapshot: { state: 'idle', activeCount: 0 } });
                expect(result).toMatchObject({ status: 'registered' });
                sockets.set(getAccountSessionSocketRoom(account.id, sessionId), socket);
            }
            const withPublishers = await mint();
            expect(withPublishers.statusCode, withPublishers.body).toBe(200);
            expect(withPublishers.json().apiToken.grant).toEqual(grant);
            expect(discovered).toEqual([expectedRooms, expectedRooms]);
        } finally {
            await app.close();
        }
    });

    it("mints a child token for a stopped Session on the parent's Machine, and for no Session placed elsewhere", async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const homeId = await getOrCreateServerIdentityId();
        const createMachine = () => db.machine.create({ data: { id: randomUUID(), accountId: account.id,
            metadata: encodePlainMachineStoredContent({}), dataEncryptionKey: privacyKit.decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER),
            installationId: randomUUID() } });
        const [machine, elsewhere] = [await createMachine(), await createMachine()];
        const createStoppedSession = async (at: typeof machine) => {
            const id = randomUUID();
            await db.session.create({ data: { id, accountId: account.id, tag: randomUUID(), metadata: '{}', active: false,
                runtimeMachineTarget: { homeId, sessionId: id, accountId: account.id, machineId: at.id, installationId: at.installationId } } });
            await db.accessKey.create({ data: { accountId: account.id, machineId: at.id, sessionId: id, data: 'opaque' } });
            return id;
        };
        const parent = await auth.createApiToken({
            accountId: account.id, tokenId: randomUUID(), label: await preparePlainAccountApiTokenLabel(account.id, 'Machine parent'),
            grant: { ...API_TOKEN_FULL_GRANT_V1, targets: { sessions: [], machines: [machine.id] } },
        });
        const app = createTestApp();
        // No Runner publishes either Session.
        app.resolveCurrentSessionMachines = async () => new Map();
        const mint = async (sessionId: string) => app.inject({ method: 'POST', url: '/v1/auth/api-tokens/children/create',
            headers: bearer(parent.token), payload: { tokenId: randomUUID(),
                label: await preparePlainAccountApiTokenLabel(account.id, 'Session child'),
                expiresAt: new Date(Date.now() + 60_000).toISOString(),
                grant: { ...API_TOKEN_FULL_GRANT_V1, targets: { sessions: [sessionId], machines: [] } } } });
        try {
            const stopped = await createStoppedSession(machine);
            const minted = await mint(stopped);
            expect(minted.statusCode, minted.body).toBe(200);
            expect(minted.json().apiToken.grant.targets).toEqual({ sessions: [stopped], machines: [] });
            const refused = await mint(await createStoppedSession(elsewhere));
            expect(refused.statusCode, refused.body).toBe(400);
            expect(refused.json()).toEqual({ error: 'api_token_child_invalid' });
        } finally {
            await app.close();
        }
    });

    it("attributes only fresh Session rows to a current execution authorization and confines attribution children", async () => {
        harness.resetEnv({ HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional' });
        const account = await db.account.create({ data: { publicKey: `creator-${randomUUID()}`, encryptionMode: 'plain' } });
        const other = await db.account.create({ data: { publicKey: `creator-other-${randomUUID()}`, encryptionMode: 'plain' } });
        const signed = await auth.createToken(account.id, undefined, { signIn: { replaces: { tokenEpoch: 0 } }, kind: 'account', authority: 'present_user' });
        const root = await auth.createApiToken({ accountId: account.id, tokenId: randomUUID(), label: await preparePlainAccountApiTokenLabel(account.id, 'Creator') });
        const app = createTestApp();
        await app.ready();
        try {
            const expiresAt = new Date(Date.now() + 60_000).toISOString();
            const mintChild = async (grant = API_TOKEN_FULL_GRANT_V1, extra = {}) => app.inject({ method: 'POST',
                url: '/v1/auth/api-tokens/children/create', headers: bearer(root.token),
                payload: { tokenId: randomUUID(), label: await preparePlainAccountApiTokenLabel(account.id, 'Creator child'), expiresAt, grant, ...extra } });
            const child = await mintChild();
            expect(child.statusCode, child.body).toBe(200);
            const childId = child.json().apiToken.tokenId;
            const machineId = randomUUID();
            await db.machine.create({ data: {
                id: machineId,
                accountId: account.id,
                metadata: encodePlainMachineStoredContent({}),
                dataEncryptionKey: privacyKit.decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER),
                installationId: randomUUID(),
            } });
            const authorization = await auth.mintExternalActionExecutionAuthorization({
                serverIdentityId: await getOrCreateServerIdentityId(), accountId: account.id, principalId: account.id,
                credentialId: childId, grant: API_TOKEN_FULL_GRANT_V1, machineId,
                actionId: 'session.spawn_new', requestId: randomUUID(), requestEnvelopeDigest: 'a'.repeat(43),
                target: { kind: 'machine', machineId },
            });
            const rootAuthorization = await auth.mintExternalActionExecutionAuthorization({
                serverIdentityId: await getOrCreateServerIdentityId(), accountId: account.id, principalId: account.id,
                credentialId: root.tokenId, grant: API_TOKEN_FULL_GRANT_V1, machineId,
                actionId: 'session.spawn_new', requestId: randomUUID(), requestEnvelopeDigest: 'b'.repeat(43),
                target: { kind: 'machine', machineId },
            });
            const create = (tag: string, proof?: string, credential = signed) => app.inject({ method: 'POST', url: '/v1/sessions',
                headers: { ...bearer(credential), 'x-happier-account-stored-content-protocol': '2',
                    ...(proof ? { 'x-happier-session-creation-authorization': proof } : {}) },
                payload: { tag, metadataLayoutVersion: 1, sharedMetadata: { ciphertext: '{"v":1}' },
                    ownerMetadata: { t: 'plain', v: { v: 1 } }, encryptionMode: 'plain' } });
            const tag = randomUUID();
            const attributed = await create(tag, authorization.token);
            expect(attributed.statusCode, attributed.body).toBe(200);
            const created = await db.session.findUniqueOrThrow({ where: { accountId_tag: { accountId: account.id, tag } } });
            expect(created.createdByApiTokenId).toBe(childId);
            expect((await create(tag)).statusCode).toBe(200);
            expect((await db.session.findUniqueOrThrow({ where: { id: created.id } })).createdByApiTokenId).toBe(childId);
            const ordinaryTag = randomUUID();
            expect((await create(ordinaryTag)).statusCode).toBe(200);
            const ordinary = await db.session.findUniqueOrThrow({ where: { accountId_tag: { accountId: account.id, tag: ordinaryTag } } });
            expect(ordinary.createdByApiTokenId).toBeNull();
            const rootCreatedTag = randomUUID();
            expect((await create(rootCreatedTag, rootAuthorization.token)).statusCode).toBe(200);
            const rootCreated = await db.session.findUniqueOrThrow({ where: { accountId_tag: {
                accountId: account.id, tag: rootCreatedTag,
            } } });
            expect(rootCreated.createdByApiTokenId).toBeNull();
            const otherSigned = await auth.createToken(other.id, undefined, { signIn: { replaces: { tokenEpoch: 0 } }, kind: 'account', authority: 'present_user' });
            expect((await create(randomUUID(), authorization.token, otherSigned)).statusCode).toBe(401);
            const explicitGrant = { ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: ['session.message.send'] },
                targets: { sessions: [created.id], machines: [] } };
            expect((await mintChild(explicitGrant, { requireCreatedByChildTokenId: childId })).statusCode).toBe(200);
            expect((await mintChild({ ...explicitGrant, targets: { sessions: [ordinary.id], machines: [] } },
                { requireCreatedByChildTokenId: childId })).statusCode).toBe(400);
            const sibling = await mintChild();
            expect((await mintChild(explicitGrant, { requireCreatedByChildTokenId: sibling.json().apiToken.tokenId })).statusCode).toBe(400);
            const revoked = await app.inject({ method: 'POST', url: ACCOUNT_API_TOKENS_REVOKE_HTTP_PATH_V1,
                headers: bearer(signed), payload: { tokenId: root.tokenId } });
            expect(revoked.statusCode, revoked.body).toBe(200);
            expect(revoked.json()).toEqual({ revoked: true });
            expect((await db.session.findUniqueOrThrow({ where: { id: rootCreated.id } })).createdByApiTokenId).toBeNull();
            expect((await auth.verifyPat(root.token)).ok).toBe(false);
            expect((await auth.verifyPat(child.json().token)).ok).toBe(false);
            expect((await create(randomUUID(), authorization.token)).statusCode).toBe(401);
        } finally { await app.close(); }
    });

    it("admits nullable child constraints only when every effective outcome remains within the parent", async () => {
        const account = await db.account.create({ data: { publicKey: `attenuation-${randomUUID()}` } });
        const modelA = { agentTargetKey: 'agent:happier.agent.claude/claude', providerConnectionId: null, modelId: 'a' };
        const modelB = { ...modelA, modelId: 'b' };
        const creation = { machineId: 'M1', agentTargetKey: modelA.agentTargetKey, directory: 'managed',
            placement: { folderId: 'leads', tagIds: ['inbound'] } };
        const spawn = { executionTarget: { serverId: 'home', machineId: 'M1' },
            agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
            directory: { kind: 'managed' }, organizationPlacement: creation.placement };
        const bounded = ApiTokenGrantV1Schema.parse({ ...API_TOKEN_FULL_GRANT_V1,
            actions: { families: [], ids: ['session.message.send'] }, targets: { sessions: ['S1'], machines: ['M1'] },
            models: [modelA], permissionModes: ['default'], create: creation });
        const requests = [
            ...['M1', 'M2'].map((machineId) => ({ actionId: 'session.spawn_new', target: { kind: 'machine' as const, machineId },
                spawnInput: { ...spawn, executionTarget: { serverId: 'home', machineId } } })),
            ...[{ ...spawn, directory: { kind: 'path', path: '/tmp' } },
                { ...spawn, organizationPlacement: { folderId: 'other', tagIds: ['inbound'] } },
                { ...spawn, organizationPlacement: { folderId: 'leads', tagIds: ['other'] } },
                { ...spawn, agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } }]
                .map((spawnInput) => ({ actionId: 'session.spawn_new', target: { kind: 'machine' as const, machineId: 'M1' }, spawnInput })),
            ...['S1', 'S2'].flatMap((sessionId) => ['session.message.send', 'approval.request.decide']
                .map((actionId) => ({ actionId, target: { kind: 'session' as const, sessionId } }))),
        ];
        const app = createTestApp();
        await app.ready();
        try {
            const cases = (['actions', 'targets', 'models', 'permissionModes', 'create'] as const).flatMap((field) => [
                { parent: ApiTokenGrantV1Schema.parse({ ...API_TOKEN_FULL_GRANT_V1, [field]: bounded[field] }),
                    child: API_TOKEN_FULL_GRANT_V1, accepted: false },
                { parent: API_TOKEN_FULL_GRANT_V1,
                    child: ApiTokenGrantV1Schema.parse({ ...API_TOKEN_FULL_GRANT_V1, [field]: bounded[field] }), accepted: true },
            ]);
            cases.push({ parent: ApiTokenGrantV1Schema.parse({ ...API_TOKEN_FULL_GRANT_V1, create: creation }),
                child: ApiTokenGrantV1Schema.parse({ ...API_TOKEN_FULL_GRANT_V1, actions: bounded.actions }), accepted: true });
            cases.push({ parent: ApiTokenGrantV1Schema.parse({ ...API_TOKEN_FULL_GRANT_V1, create: creation }),
                child: ApiTokenGrantV1Schema.parse({ ...API_TOKEN_FULL_GRANT_V1, create: { ...creation,
                    agentTargetKey: 'agent:happier.agent.codex/codex' } }), accepted: false });
            for (const testCase of cases) {
                const root = await auth.createApiToken({ accountId: account.id, tokenId: randomUUID(), label: await preparePlainAccountApiTokenLabel(account.id, 'Parent'), grant: testCase.parent });
                const response = await app.inject({ method: 'POST', url: '/v1/auth/api-tokens/children/create', headers: bearer(root.token),
                    payload: { tokenId: randomUUID(), label: await preparePlainAccountApiTokenLabel(account.id, 'Child'), expiresAt: new Date(Date.now() + 60_000).toISOString(), grant: testCase.child } });
                expect(response.statusCode, response.body).toBe(testCase.accepted ? 200 : 400);
                if (!testCase.accepted) continue;
                expect(response.json().apiToken.grant).toEqual(testCase.child);
                for (const request of requests) if (evaluateApiTokenGrantV1({ ...request, grant: testCase.child }).ok) {
                    expect(evaluateApiTokenGrantV1({ ...request, grant: testCase.parent }).ok).toBe(true);
                }
                for (const ref of [modelA, modelB, 'automatic'] as const) if (isModelRefGrantedV1(testCase.child, ref)) {
                    expect(isModelRefGrantedV1(testCase.parent, ref)).toBe(true);
                }
                for (const mode of ['default', 'bypassPermissions'] as const) if (isPermissionModeGrantedV1(testCase.child, mode)) {
                    expect(isPermissionModeGrantedV1(testCase.parent, mode)).toBe(true);
                }
            }
        } finally { await app.close(); }
    });

    it("lists exact child-token summaries only on request and never crosses the authenticated Account", async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID() } });
        const foreignAccount = await db.account.create({ data: { publicKey: randomUUID() } });
        const signed = await auth.createToken(account.id, undefined, { signIn: { replaces: { tokenEpoch: 0 } }, kind: 'account', authority: 'present_user' });
        const root = await auth.createApiToken({ accountId: account.id, tokenId: randomUUID(), label: await preparePlainAccountApiTokenLabel(account.id, 'CI root') });
        await auth.createApiToken({ accountId: foreignAccount.id, tokenId: randomUUID(), label: await preparePlainAccountApiTokenLabel(foreignAccount.id, 'Foreign CI') });
        const verified = await auth.verifyToken(root.token);
        if (!verified?.apiTokenPrincipal) throw new Error('Expected verified root API-token principal');
        const child = await auth.createChildApiToken({ principal: verified.apiTokenPrincipal,
            tokenId: randomUUID(), label: await preparePlainAccountApiTokenLabel(verified.apiTokenPrincipal.accountId, 'CI child'), expiresAt: new Date(Date.now() + 3_600_000),
            grant: API_TOKEN_FULL_GRANT_V1 });
        const app = createTestApp();
        await app.ready();
        try {
            const defaults = await app.inject({ method: 'POST', url: ACCOUNT_API_TOKENS_LIST_HTTP_PATH_V1,
                headers: bearer(signed), payload: {} });
            expect(defaults.statusCode).toBe(200);
            expect(AccountApiTokensListActionOutputV1Schema.parse(defaults.json()).tokens.map(row => row.tokenId)).toEqual([root.tokenId]);
            const all = await app.inject({ method: 'POST', url: ACCOUNT_API_TOKENS_LIST_HTTP_PATH_V1,
                headers: bearer(signed), payload: { includeChildren: true } });
            expect(all.statusCode, all.body).toBe(200);
            const listed = AccountApiTokensListActionOutputV1Schema.parse(all.json());
            expect(listed.tokens).toEqual(expect.arrayContaining([
                expect.objectContaining({ tokenId: root.tokenId, parentTokenId: null, activeChildCount: 1 }),
                expect.objectContaining({ tokenId: child.tokenId, parentTokenId: root.tokenId,
                    grant: child.grant, activeChildCount: 0 }),
            ]));
            expect(listed.tokens).toHaveLength(2);
            const exactRoot = await app.inject({ method: 'POST', url: ACCOUNT_API_TOKENS_LIST_HTTP_PATH_V1,
                headers: bearer(signed), payload: { tokenId: root.tokenId } });
            expect(exactRoot.statusCode, exactRoot.body).toBe(200);
            expect(AccountApiTokensListActionOutputV1Schema.parse(exactRoot.json()).tokens.map(row => row.tokenId)).toEqual([root.tokenId]);
            const exactChildWithoutFlag = await app.inject({ method: 'POST', url: ACCOUNT_API_TOKENS_LIST_HTTP_PATH_V1,
                headers: bearer(signed), payload: { tokenId: child.tokenId } });
            expect(exactChildWithoutFlag.statusCode).toBe(200);
            expect(AccountApiTokensListActionOutputV1Schema.parse(exactChildWithoutFlag.json()).tokens).toEqual([]);
            const exactChild = await app.inject({ method: 'POST', url: ACCOUNT_API_TOKENS_LIST_HTTP_PATH_V1,
                headers: bearer(signed), payload: { includeChildren: true, tokenId: child.tokenId } });
            expect(exactChild.statusCode).toBe(200);
            expect(AccountApiTokensListActionOutputV1Schema.parse(exactChild.json()).tokens.map(row => row.tokenId)).toEqual([child.tokenId]);
            const foreign = await app.inject({ method: 'POST', url: ACCOUNT_API_TOKENS_LIST_HTTP_PATH_V1,
                headers: bearer(signed), payload: { includeChildren: true, accountId: foreignAccount.id } });
            expect(foreign.statusCode).toBe(400);
        } finally { await app.close(); }
    });

    it("renews a child's own evidence without permitting child configuration, self approval or foreign Account updates", async () => {
        const [account, foreignAccount] = await Promise.all([createEnrolledE2eeFixtureAccount(), createEnrolledE2eeFixtureAccount()]);
        const evidence = [{ kind: 'home_method' as const, methodId: 'key_challenge' as const }];
        const signed = await auth.createToken(account.id, undefined, { signIn: { replaces: { tokenEpoch: 0 } }, kind: 'account', authority: 'present_user', authenticationEvidence: evidence });
        const foreignSigned = await auth.createToken(foreignAccount.id, undefined,
            { signIn: { replaces: { tokenEpoch: 0 } }, kind: 'account', authority: 'present_user', authenticationEvidence: evidence });
        const rootTokenId = randomUUID();
        const childTokenId = randomUUID();
        const root = await auth.createApiToken({ accountId: account.id, tokenId: rootTokenId, label: await prepareCurrentE2eeAccountApiTokenLabel(account.id, rootTokenId, 'CI root') });
        const principal = (await auth.verifyToken(root.token))?.apiTokenPrincipal;
        if (!principal) throw new Error('Expected verified root API-token principal');
        const child = await auth.createChildApiToken({ principal, tokenId: childTokenId, label: await prepareCurrentE2eeAccountApiTokenLabel(principal.accountId, childTokenId, 'CI child'),
            expiresAt: new Date(Date.now() + 3_600_000), grant: API_TOKEN_FULL_GRANT_V1 });
        const app = createTestApp();
        await app.ready();
        try {
            const input = { tokenId: child.tokenId, authorizeUnattendedTeamAccess: true };
            for (const patch of [{ label: await prepareCurrentE2eeAccountApiTokenLabel(account.id, childTokenId, 'Changed') }, { grant: API_TOKEN_FULL_GRANT_V1 }, { embedConfig: null }, { deployment: null }]) {
                const mixed = await app.inject({ method: 'POST', url: ACCOUNT_API_TOKENS_UPDATE_HTTP_PATH_V1,
                    headers: bearer(signed), payload: { ...input, ...patch } });
                expect(mixed.statusCode).toBe(403);
                expect(mixed.json()).toEqual({ error: "api_token_required" });
            }
            const orphanConsent = await app.inject({ method: 'POST', url: ACCOUNT_API_TOKENS_UPDATE_HTTP_PATH_V1,
                headers: bearer(signed), payload: { ...input, deploymentConsent: null } });
            expect(orphanConsent.statusCode).toBe(400);
            for (const rejected of [foreignSigned, child.token]) {
                const response = await app.inject({ method: 'POST', url: ACCOUNT_API_TOKENS_UPDATE_HTTP_PATH_V1,
                    headers: bearer(rejected), payload: input });
                expect(response.statusCode).toBe(403);
                if (rejected === foreignSigned) expect(response.json()).toEqual({ error: "api_token_required" });
            }
            const renewed = await app.inject({ method: 'POST', url: ACCOUNT_API_TOKENS_UPDATE_HTTP_PATH_V1,
                headers: bearer(signed), payload: input });
            expect(renewed.statusCode, renewed.body).toBe(200);
            expect(renewed.json().apiToken).toMatchObject({ tokenId: child.tokenId, parentTokenId: root.tokenId,
                hasUnattendedTeamAccess: true, grant: child.grant, label: child.label });
            expect((await auth.verifyToken(child.token))?.authenticationEvidence).toEqual(evidence);
            expect((await auth.verifyToken(root.token))?.authenticationEvidence ?? []).toEqual([]);
        } finally { await app.close(); }
    });

    it("reapproves an existing token from current person evidence and preserves its bearer and grant", async () => {
        const account = await createEnrolledE2eeFixtureAccount();
        const signed = await auth.createToken(account.id, undefined, { signIn: { replaces: { tokenEpoch: 0 } }, kind: "account", authority: "present_user",
            authenticationEvidence: [{ kind: 'home_method', methodId: 'key_challenge' }] });
        const withoutEvidence = await auth.createToken(account.id, undefined, { signIn: { replaces: { tokenEpoch: 0 } }, kind: "account", authority: "present_user" });
        const rootTokenId = randomUUID();
        const childTokenId = randomUUID();
        const unrelatedTokenId = randomUUID();
        const token = await auth.createApiToken({ accountId: account.id, tokenId: rootTokenId, label: await prepareCurrentE2eeAccountApiTokenLabel(account.id, rootTokenId, "Deploy from CI") });
        const principal = (await auth.verifyToken(token.token))?.apiTokenPrincipal;
        if (!principal) throw new Error('Expected verified root API-token principal');
        const child = await auth.createChildApiToken({ principal, tokenId: childTokenId, label: await prepareCurrentE2eeAccountApiTokenLabel(principal.accountId, childTokenId, 'Independent CI child'),
            expiresAt: new Date(Date.now() + 3_600_000), grant: API_TOKEN_FULL_GRANT_V1 });
        await auth.createApiToken({ accountId: account.id, tokenId: unrelatedTokenId, label: await prepareCurrentE2eeAccountApiTokenLabel(account.id, unrelatedTokenId, 'Unrelated token') });
        const tokenCount = await db.accountApiToken.count({ where: { accountId: account.id } });
        const app = createTestApp();
        const disconnected: string[][] = [];
        app.disconnectApiTokenSockets = tokenIds => { disconnected.push([...tokenIds]); };
        await app.ready();
        try {
            let inventoryReads = 0;
            const stopObserving = observeSqliteRequests({ before: query => {
                if (query.model === 'AccountApiToken' && query.action === 'findMany') inventoryReads++;
            } });
            try {
                const edited = await app.inject({ method: 'POST', url: ACCOUNT_API_TOKENS_UPDATE_HTTP_PATH_V1,
                    headers: bearer(signed), payload: { tokenId: token.tokenId, label: await prepareCurrentE2eeAccountApiTokenLabel(account.id, rootTokenId, "Deploy from CI") } });
                expect(edited.statusCode, edited.body).toBe(200);
                expect(edited.json().apiToken.tokenId).toBe(token.tokenId);
            } finally { stopObserving(); }
            expect(inventoryReads).toBe(0);
            const payload = { tokenId: token.tokenId, authorizeUnattendedTeamAccess: true };
            const denied = await app.inject({ method: "POST", url: ACCOUNT_API_TOKENS_UPDATE_HTTP_PATH_V1,
                headers: bearer(withoutEvidence), payload });
            expect(denied.statusCode).toBe(409);
            expect(denied.json()).toEqual({ error: "credential_authentication_evidence_unavailable" });
            expect((await auth.verifyToken(token.token))?.authenticationEvidence ?? []).toEqual([]);
            expect(disconnected).toEqual([]);
            const updated = await app.inject({ method: "POST", url: ACCOUNT_API_TOKENS_UPDATE_HTTP_PATH_V1,
                headers: bearer(signed), payload });
            expect(updated.statusCode, updated.body).toBe(200);
            expect(updated.json().apiToken).toMatchObject({ tokenId: token.tokenId,
                grant: token.grant, hasUnattendedTeamAccess: true });
            expect(updated.json()).not.toHaveProperty('token');
            expect(await db.accountApiToken.count({ where: { accountId: account.id } })).toBe(tokenCount);
            expect(disconnected).toEqual([[token.tokenId]]);
            expect((await auth.verifyToken(token.token))?.authenticationEvidence).toEqual([
                { kind: 'home_method', methodId: 'key_challenge' },
            ]);
            expect((await auth.verifyToken(child.token))?.authenticationEvidence ?? []).toEqual([]);
            const repeated = await app.inject({ method: "POST", url: ACCOUNT_API_TOKENS_UPDATE_HTTP_PATH_V1,
                headers: bearer(signed), payload });
            expect(repeated.statusCode).toBe(200);
            expect(disconnected).toEqual([[token.tokenId]]);
            const delegated = await app.inject({ method: "POST", url: ACCOUNT_API_TOKENS_UPDATE_HTTP_PATH_V1,
                headers: bearer(token.token), payload });
            expect(delegated.statusCode).toBe(403);
            const stored = await db.accountApiToken.findUniqueOrThrow({ where: { id: token.tokenId } });
            await db.account.update({ where: { id: account.id }, data: { publicKey: null } });
            const stale = await app.inject({ method: "POST", url: ACCOUNT_API_TOKENS_UPDATE_HTTP_PATH_V1,
                headers: bearer(signed), payload });
            expect(stale.statusCode).toBe(409);
            expect(stale.json()).toEqual({ error: "credential_authentication_evidence_unavailable" });
            expect(await db.accountApiToken.findUniqueOrThrow({ where: { id: token.tokenId } })).toEqual(stored);
            expect(disconnected).toEqual([[token.tokenId]]);
        } finally { await app.close(); }
    });

    it("rejects explicit unattended delegation when the initiating credential has no evidence", async () => {
        const account = await db.account.create({ data: { publicKey: `pat-no-evidence-${Date.now()}` } });
        const signed = await auth.createToken(account.id, undefined, { signIn: { replaces: { tokenEpoch: 0 } }, kind: "account", authority: "present_user" });
        const app = createTestApp();
        await app.ready();
        const response = await app.inject({
            method: "POST",
            url: ACCOUNT_API_TOKENS_CREATE_HTTP_PATH_V1,
            headers: bearer(signed),
            payload: { tokenId: randomUUID(), label: await preparePlainAccountApiTokenLabel(account.id, "Must not silently downgrade"), authorizeUnattendedTeamAccess: true },
        });
        expect(response.statusCode, response.body).toBe(409);
        expect(response.json()).toEqual({ error: "credential_authentication_evidence_unavailable" });
        expect(await db.accountApiToken.count({ where: { accountId: account.id } })).toBe(0);
        await app.close();
    });

    it("atomically issues sealed access, keeps V1 exact, retrieves only PAT-self and rejects stale bindings", async () => {
        const account = await createEnrolledE2eeFixtureAccount();
        const { content } = account;
        const tokenId = randomUUID();
        const encryptionAccess = { v: 1, serverIdentityId: await getOrCreateServerIdentityId(),
            contentPublicKey: privacyKit.encodeBase64(new Uint8Array(content.publicKey)),
            wrappedContentPrivateKey: privacyKit.encodeBase64(new Uint8Array(72).fill(7), "base64url") };
        const appSignIn = await db.accountSignIn.create({ data: { accountId: account.id, kind: 'account', method: 'qr' } });
        const signed = await auth.createToken(account.id, undefined, { signIn: { existing: appSignIn.id },
            kind: 'account',
            authority: 'present_user',
            authenticationEvidence: [{ kind: 'home_method', methodId: 'key_challenge' }],
        });
        const app = createTestApp();
        const tokenLabel = await prepareCurrentE2eeAccountApiTokenLabel(account.id, tokenId, "Encrypted SDK");
        await app.ready();
        try {
            const machineSignIn = await db.accountSignIn.create({ data: { accountId: account.id, kind: 'account' } });
            const machineAccount = await auth.createToken(account.id, undefined, {
                signIn: { existing: machineSignIn.id }, kind: 'account', authority: 'present_user',
            });
            await db.machine.create({ data: {
                id: randomUUID(), accountId: account.id, signInId: machineSignIn.id, accessClass: 'restricted', metadata: 'test',
            } });
            const refused = await app.inject({ method: 'POST', url: ACCOUNT_API_TOKENS_CREATE_HTTP_PATH_V1,
                headers: bearer(machineAccount), payload: { tokenId, label: tokenLabel, encryption: { access: encryptionAccess } } });
            expect(refused.statusCode).toBe(403);
            expect(refused.json()).toEqual({ error: 'present_user_required' });
            const create = () => app.inject({
                method: "POST",
                url: ACCOUNT_API_TOKENS_CREATE_HTTP_PATH_V1,
                headers: bearer(signed),
                payload: {
                    tokenId,
                    label: tokenLabel,
                    authorizeUnattendedTeamAccess: true,
                    encryption: { access: encryptionAccess },
                },
            });
            const created = await create();
            expect(created.statusCode).toBe(200);
            const body = created.json();
            expect(body.apiToken.tokenId).toBe(tokenId);
            expect(body.apiToken.hasEncryptionAccess).toBe(true);
            expect(body.apiToken.hasUnattendedTeamAccess).toBe(true);
            const reapproved = await app.inject({ method: "POST", url: ACCOUNT_API_TOKENS_UPDATE_HTTP_PATH_V1,
                headers: bearer(signed), payload: { tokenId, authorizeUnattendedTeamAccess: true } });
            expect(reapproved.statusCode, reapproved.body).toBe(200);
            expect(reapproved.json().apiToken).toMatchObject({ tokenId, hasEncryptionAccess: true,
                hasUnattendedTeamAccess: true, grant: body.apiToken.grant });
            expect(reapproved.json()).not.toHaveProperty('token');
            expect((await auth.verifyToken(body.token))?.authenticationEvidence).toEqual([
                { kind: 'home_method', methodId: 'key_challenge' },
            ]);
            expect(body.token).toMatch(new RegExp(`^hap_v1_${tokenId}_`));
            const conflict = await create();
            expect(conflict.statusCode).toBe(409);
            expect(conflict.json()).toEqual({ error: 'api_token_id_conflict' });
            expect(await db.accountApiToken.count({ where: { accountId: account.id, id: tokenId } })).toBe(1);
            const list = await app.inject({ method: "POST", url: ACCOUNT_API_TOKENS_LIST_HTTP_PATH_V1, headers: bearer(signed), payload: {} });
            expect(list.json()).toEqual({
                tokens: [{
                    ...body.apiToken,
                    // The preceding PAT verification is a real admitted use and
                    // the canonical token owner records it before list projection.
                    lastUsedAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/u),
                }],
            });
            expect((await app.inject({ method: "POST", url: "/v2/auth/api-tokens/create", headers: bearer(signed), payload: { label: "Removed" } })).statusCode).toBe(404);
            expect((await app.inject({ method: "POST", url: `${ACCOUNT_API_TOKENS_LIST_HTTP_PATH_V1}?projectionVersion=2`, headers: bearer(signed), payload: {} })).statusCode).toBe(400);
            for (const payload of [
                { tokenId: randomUUID(), label: "Partial token", encryption: {} },
                { label: "Missing token selector", encryption: { access: encryptionAccess } },
                {
                    tokenId: randomUUID(),
                    label: "Caller-supplied evidence",
                    authenticationEvidence: [{ kind: "home_method", methodId: "key_challenge" }],
                },
            ]) {
                const partial = await app.inject({ method: "POST", url: ACCOUNT_API_TOKENS_CREATE_HTTP_PATH_V1, headers: bearer(signed), payload });
                expect(partial.statusCode).toBe(400);
                expect(partial.json()).toEqual({ error: "invalid_request" });
            }
            const limitedGrant = { ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: [SESSION_TRANSCRIPT_GET_ACTION_ID_V1] } };
            const limitedTokenId = randomUUID();
            const limited = await app.inject({ method: "POST", url: ACCOUNT_API_TOKENS_CREATE_HTTP_PATH_V1, headers: bearer(signed),
                payload: { tokenId: limitedTokenId, label: await prepareCurrentE2eeAccountApiTokenLabel(account.id, limitedTokenId, 'Limited SDK'),
                    grant: limitedGrant, encryption: { access: encryptionAccess } } });
            expect(limited.json().error, 'only full access carries an Account key').toBe('credential_scope_denied');
            const fetch = (token: string, payload = {}) => app.inject({ method: "POST", url: ACCOUNT_API_TOKEN_ENCRYPTION_ACCESS_HTTP_PATH_V1, headers: bearer(token), payload });
            expect((await fetch(body.token)).json()).toEqual({ v: 1, accountId: account.id, tokenId, encryptionAccess });
            const updateGrant = (grant: typeof limitedGrant | typeof API_TOKEN_FULL_GRANT_V1) => app.inject({
                method: 'POST', url: ACCOUNT_API_TOKENS_UPDATE_HTTP_PATH_V1, headers: bearer(signed),
                payload: { tokenId, grant },
            });
            const limitedUpdate = await updateGrant(limitedGrant);
            expect(limitedUpdate.statusCode).toBe(200);
            expect((await fetch(body.token)).json()).toEqual({ error: 'api_token_encryption_unavailable' });
            expect(limitedUpdate.json().apiToken).toMatchObject({ tokenId, hasEncryptionAccess: false });
            expect((await updateGrant(API_TOKEN_FULL_GRANT_V1)).statusCode).toBe(200);
            expect((await app.inject({ method: "POST", url: ACCOUNT_API_TOKEN_ENCRYPTION_ACCESS_HTTP_PATH_V1, payload: {} })).statusCode).toBe(401);
            expect((await fetch(signed)).json()).toEqual({ error: 'api_token_required' });
            expect((await fetch(body.token, { tokenId: randomUUID() })).statusCode).toBe(400);
            const ordinaryTokenId = randomUUID();
            const ordinary = await auth.createApiToken({ accountId: account.id, tokenId: ordinaryTokenId,
                label: await prepareCurrentE2eeAccountApiTokenLabel(account.id, ordinaryTokenId, 'Ordinary') });
            const listed = await app.inject({ method: "POST", url: ACCOUNT_API_TOKENS_LIST_HTTP_PATH_V1, headers: bearer(signed), payload: {} });
            expect(listed.json()).toEqual({
                tokens: [
                    expect.objectContaining({ tokenId: ordinary.tokenId, hasEncryptionAccess: false }),
                    expect.objectContaining({ tokenId, hasEncryptionAccess: true }),
                ],
            });
            expect((await fetch(ordinary.token)).json()).toEqual({ error: 'api_token_encryption_unavailable' });
            const crossAccount = await db.account.create({ data: { publicKey: 'other-api-token-account' } });
            const crossToken = await auth.createApiToken({ accountId: crossAccount.id, tokenId: randomUUID(), label: await preparePlainAccountApiTokenLabel(crossAccount.id, 'Other Account') });
            expect((await fetch(crossToken.token)).json()).toEqual({ error: 'api_token_encryption_unavailable' });
            await auth.signOutEverywhere(account.id);
            expect((await fetch(body.token)).statusCode).toBe(200);
            await db.accountApiToken.update({ where: { id: tokenId }, data: { expiresAt: new Date(0) } });
            expect((await fetch(body.token)).statusCode).toBe(401);
            await db.accountApiToken.update({ where: { id: tokenId }, data: { expiresAt: null } });
            await db.account.update({ where: { id: account.id }, data: { encryptionMode: 'plain' } });
            expect((await fetch(body.token)).json()).toEqual({ error: 'api_token_encryption_stale' });
            await auth.revokeApiToken({ accountId: account.id, tokenId });
            expect((await fetch(body.token)).statusCode).toBe(401);
            await db.account.update({ where: { id: account.id }, data: { encryptionMode: 'e2ee' } });
            const racingEncryptedTokenId = randomUUID();
            const racingOrdinaryTokenId = randomUUID();
            const races = await Promise.allSettled([
                auth.createApiToken({ accountId: account.id, tokenId: racingEncryptedTokenId,
                    label: await prepareCurrentE2eeAccountApiTokenLabel(account.id, racingEncryptedTokenId, 'Racing encrypted'), encryption: {
                    access: { ...encryptionAccess, v: 1 },
                } }),
                auth.createApiToken({ accountId: account.id, tokenId: racingOrdinaryTokenId,
                    label: await prepareCurrentE2eeAccountApiTokenLabel(account.id, racingOrdinaryTokenId, 'Racing ordinary') }),
                inTx((tx) => setAccountStatusInTx(tx, { actorAccountId: account.id, targetAccountId: account.id, status: 'disabled', authority: 'account_erasure' })),
            ]);
            expect(races[2]?.status).toBe('fulfilled');
            for (const result of races.slice(0, 2)) {
                if (result.status === 'rejected') expect(result.reason).toMatchObject({ code: 'account-disabled' });
            }
            expect(await auth.listApiTokens(account.id)).toEqual([]);
        } finally { await app.close(); }
    });

    it("mints the new content wrapper only for full grant and the current Account recipient", async () => {
        const signing = tweetnacl.sign.keyPair();
        const legacyContent = tweetnacl.box.keyPair();
        const contentRoot = tweetnacl.randomBytes(32);
        const signingSeed = tweetnacl.randomBytes(32);
        const account = await db.account.create({ data: {
            publicKey: privacyKit.encodeHex(signing.publicKey), encryptionMode: "e2ee",
            contentPublicKey: legacyContent.publicKey,
            contentPublicKeySig: signAccountContentKeyBindingV1({
                accountSigningSecretKey: signing.secretKey, contentPublicKey: legacyContent.publicKey,
            }),
        } });
        const serverIdentityId = await getOrCreateServerIdentityId();
        const facts = await inTx(tx => admitAccountPqEnrollmentInTx(tx, account.id, { operation: "prepare_pq_enrollment" }));
        if (facts.status !== "ready") throw new Error("Expected enrollment preparation");
        const recipient = await createXWingDraft11Recipient(deriveAccountXWingSeedV1(contentRoot));
        const accountXWingPublicKey = encodeBase64(recipient.publicKey, "base64url");
        const { homeId, accountId, ed25519Pk, predecessorInstallations } = facts;
        const binding = {
            v: 1 as const, homeId, accountId, ed25519Pk, predecessorInstallations,
            mlDsa65Pk: encodeBase64(await deriveAccountMlDsa65PublicKey(signingSeed), "base64url"),
            xWingDraft11Pk: accountXWingPublicKey,
        };
        expect(await inTx(async tx => admitAccountPqEnrollmentInTx(tx, account.id, {
            operation: "enroll_pq",
            mlDsa65Pk: binding.mlDsa65Pk,
            xWingDraft11Pk: binding.xWingDraft11Pk,
            incumbentSignature: encodeBase64(tweetnacl.sign.detached(createAccountPqEnrollmentSigningInput(binding), signing.secretKey), "base64url"),
            possessionSignature: encodeBase64(await signAccountMlDsa65(createAccountPqPossessionSigningInput(binding), signingSeed, randomBytes), "base64url"),
        }))).toMatchObject({ status: "enrolled" });
        const tokenId = randomUUID();
        const context = { serverIdentityId, accountId, tokenId, contentPublicKey: privacyKit.encodeBase64(legacyContent.publicKey), accountXWingPublicKey };
        const wrappingSecret = tweetnacl.randomBytes(32);
        const access = await wrapApiTokenEncryptionAccessV2({ context, wrappingSecret, contentPrivateKey: legacyContent.secretKey,
            contentRoot, randomBytes: tweetnacl.randomBytes });
        const appSignIn = await db.accountSignIn.create({ data: { accountId, kind: 'account', method: 'qr' } });
        const signed = await auth.createToken(accountId, undefined, {
            kind: "account", authority: "present_user", signIn: { existing: appSignIn.id },
        });
        const app = createTestApp();
        await app.ready();
        try {
            const label = await prepareCurrentE2eeAccountApiTokenLabel(accountId, tokenId, "Explicit SDK content access");
            const mint = (encryptionAccess: typeof access, grant?: unknown, credential = signed) => app.inject({
                method: "POST", url: ACCOUNT_API_TOKENS_CREATE_HTTP_PATH_V1, headers: bearer(credential), payload: {
                    tokenId, label, ...(grant ? { grant } : {}), encryption: { access: encryptionAccess },
                },
            });
            const delegated = await app.inject({
                method: "POST", url: ACCOUNT_API_TOKENS_CREATE_HTTP_PATH_V1,
                headers: { ...bearer(signed), "x-happier-authority-ceiling": "account_automation" },
                payload: { tokenId, label, encryption: { access } },
            });
            expect(delegated.statusCode).toBe(403);
            expect(delegated.json()).toEqual({ error: "present_user_required" });
            expect((await mint(access, { ...API_TOKEN_FULL_GRANT_V1, targets: { sessions: ["scoped-session"], machines: [] } })).json())
                .toEqual({ error: "credential_scope_denied" });
            expect((await mint({ ...access, accountXWingPublicKey: encodeBase64(new Uint8Array(recipient.publicKey.length), "base64url") })).json())
                .toEqual({ error: "api_token_encryption_not_ready" });
            const terminal = await createMachineTerminal(accountId, "full");
            const refusedScope = await mint(access, {
                ...API_TOKEN_FULL_GRANT_V1, targets: { sessions: ["scoped-session"], machines: [] },
            }, terminal);
            const created = await mint(access, undefined, terminal);
            expect.soft(refusedScope.statusCode).toBe(403);
            expect.soft(refusedScope.json()).toEqual({ error: "credential_scope_denied" });
            expect(created.statusCode).toBe(200);
            const { token, apiToken } = AccountApiTokensCreateActionOutputV1Schema.parse(created.json());
            expect(apiToken).toMatchObject({ tokenId, hasEncryptionAccess: true });
            expect(await auth.verifyToken(token)).toMatchObject({ userId: accountId, authTokenKind: "api_token" });
            const read = () => app.inject({ method: "POST", url: ACCOUNT_API_TOKEN_ENCRYPTION_ACCESS_HTTP_PATH_V1, headers: bearer(token), payload: {} });
            expect(await openApiTokenEncryptionAccessV2({ context, wrappingSecret, encryptionAccess: (await read()).json().encryptionAccess }))
                .toEqual({ contentPrivateKey: legacyContent.secretKey, contentRoot });
            await db.account.update({ where: { id: accountId }, data: { xWingContentPublicKey: new Uint8Array(recipient.publicKey.length) } });
            expect((await read()).json()).toEqual({ error: "api_token_encryption_stale" });
            await auth.revokeApiToken({ accountId, tokenId });
            expect((await read()).statusCode).toBe(401);
        } finally {
            await app.close();
        }
    });

    it("never repairs missing E2EE bindings or creates encryption access for Plain Accounts", async () => {
        const signing = tweetnacl.sign.keyPair();
        const access = { v: 1 as const, serverIdentityId: await getOrCreateServerIdentityId(),
            contentPublicKey: privacyKit.encodeBase64(new Uint8Array(tweetnacl.box.keyPair().publicKey)),
            wrappedContentPrivateKey: privacyKit.encodeBase64(new Uint8Array(72), "base64url") };
        for (const encryptionMode of ['plain', 'e2ee']) {
            const account = await db.account.create({ data: { encryptionMode,
                publicKey: encryptionMode === 'plain' ? null : Buffer.from(signing.publicKey).toString('hex') } });
            await expect(auth.createApiToken({ accountId: account.id, tokenId: randomUUID(), label: plainPrivateLabel('Unavailable'),
                encryption: { access } })).rejects.toMatchObject({
                code: encryptionMode === 'plain' ? 'api_token_encryption_not_ready' : 'api_token_label_mode_mismatch',
            });
            expect(await db.accountApiToken.count({ where: { accountId: account.id } })).toBe(0);
            expect(await db.account.findUnique({ where: { id: account.id }, select: { contentPublicKey: true, contentPublicKeySig: true } })).toEqual({ contentPublicKey: null, contentPublicKeySig: null });
        }
    });

    it("refuses a mint that was waiting behind a committed Account disable fence", async () => {
        const account = await db.account.create({ data: { publicKey: 'waiting-api-token' } });
        const label = await preparePlainAccountApiTokenLabel(account.id, 'Waiting');
        let releaseFence!: () => void;
        let signalFence!: () => void;
        const held = new Promise<void>((resolve) => { signalFence = resolve; });
        const release = new Promise<void>((resolve) => { releaseFence = resolve; });
        const disabling = inTx(async (tx) => {
            await acquireAccountSessionOwnerMetadataFenceInTx(tx, account.id, "exclusive");
            await setAccountStatusInTx(tx, { actorAccountId: account.id, targetAccountId: account.id, status: 'disabled', authority: 'account_erasure' });
            signalFence();
            await release;
        });
        await held;
        const minting = auth.createApiToken({ accountId: account.id, tokenId: randomUUID(), label });
        releaseFence();
        await disabling;
        await expect(minting).rejects.toMatchObject({ code: 'account-disabled' });
        expect(await db.accountApiToken.count({ where: { accountId: account.id } })).toBe(0);
    });

    it("Disable deletes PATs and refuses late issuance; Re-enable cannot resurrect them", async () => {
        const owner = await db.account.create({ data: { homeRole: 'owner' } });
        const account = await db.account.create({ data: { publicKey: 'disable-api-token' } });
        const minted = await auth.createApiToken({ accountId: account.id, tokenId: randomUUID(), label: await preparePlainAccountApiTokenLabel(account.id, 'Before disable') });
        await inTx((tx) => setAccountStatusInTx(tx, { actorAccountId: owner.id, targetAccountId: account.id, status: 'suspended', authority: 'home_administration' }));
        expect(await auth.listApiTokens(account.id)).toEqual([]);
        await expect(auth.createApiToken({ accountId: account.id, tokenId: randomUUID(), label: await preparePlainAccountApiTokenLabel(account.id, 'Late mint') })).rejects.toThrow();
        await inTx((tx) => setAccountStatusInTx(tx, { actorAccountId: owner.id, targetAccountId: account.id, status: 'active', authority: 'home_administration' }));
        expect(await auth.verifyPat(minted.token)).toEqual({ ok: false, reason: 'invalid_token' });
    });

    it("creates a one-time bearer, permits terminal list, and rejects PATs on every direct management route", async () => {
        const account = await db.account.create({
            data: { publicKey: "api-token-management-owner" },
            select: { id: true },
        });
        const signedToken = await auth.createToken(account.id, undefined, { signIn: { replaces: { tokenEpoch: 0 } }, kind: "account", authority: "present_user" });
        const app = createTestApp();
        await app.ready();

        try {
            const terminalToken = await createMachineTerminal(account.id, "full");
            const requestedTokenId = randomUUID();
            const payload = {
                tokenId: requestedTokenId, label: await preparePlainAccountApiTokenLabel(account.id, "CI deploy"),
                expiresAt: "2030-08-22T12:00:00.000Z",
            };
            const create = (headers?: Readonly<{ authorization: string }>) => app.inject({
                method: "POST", url: ACCOUNT_API_TOKENS_CREATE_HTTP_PATH_V1, headers, payload,
            });
            expect((await create()).statusCode).toBe(401);
            expect(await auth.listApiTokens(account.id)).toEqual([]);
            const created = await create(bearer(terminalToken));
            expect(created.statusCode).toBe(200);
            const createdBody = AccountApiTokensCreateActionOutputV1Schema.parse(created.json());
            const duplicate = await create(bearer(terminalToken));
            expect(duplicate.statusCode).toBe(409);
            expect(duplicate.json()).toEqual({ error: "api_token_id_conflict" });
            expect(createdBody).toEqual({
                token: expect.stringMatching(/^hap_v1_[0-9a-f-]{36}_[A-Za-z0-9_-]{43}$/u),
                apiToken: {
                    tokenId: requestedTokenId,
                    label: { content: { t: "plain", v: "CI deploy" }, recipientEnvelope: null },
                    displayPrefix: expect.stringMatching(/^hap_v1_[0-9a-f]{8}$/u),
                    createdAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/u),
                    lastUsedAt: null,
                    expiresAt: "2030-08-22T12:00:00.000Z",
                    hasEncryptionAccess: false,
                    hasUnattendedTeamAccess: false,
                    grant: API_TOKEN_FULL_GRANT_V1,
                    parentTokenId: null,
                    activeChildCount: 0,
                    embedConfig: null,
                },
            });

            const signedList = await app.inject({
                method: "POST",
                url: ACCOUNT_API_TOKENS_LIST_HTTP_PATH_V1,
                headers: bearer(signedToken),
                payload: {},
            });
            expect(signedList.statusCode).toBe(200);
            expect(signedList.json()).toEqual({ tokens: [createdBody.apiToken] });
            // Verifying the bearer stamps lastUsedAt, so check it after the exact list projection.
            expect(await auth.verifyToken(createdBody.token)).toMatchObject({ userId: account.id, authTokenKind: "api_token" });
            expect(signedList.body).not.toContain(createdBody.token);
            const parsedBearer = parseAccountApiTokenBearerV1(createdBody.token);
            expect(parsedBearer).not.toBeNull();
            expect(signedList.body).not.toContain(parsedBearer!.secret);

            const [createWithPat, listWithPat, revokeWithPat, revokeAllWithPat] = await Promise.all([
                app.inject({
                    method: "POST",
                    url: ACCOUNT_API_TOKENS_CREATE_HTTP_PATH_V1,
                    headers: bearer(createdBody.token),
                    payload: { tokenId: randomUUID(), label: await preparePlainAccountApiTokenLabel(account.id, "forbidden replacement") },
                }),
                app.inject({
                    method: "POST",
                    url: ACCOUNT_API_TOKENS_LIST_HTTP_PATH_V1,
                    headers: bearer(createdBody.token),
                    payload: {},
                }),
                app.inject({
                    method: "POST",
                    url: ACCOUNT_API_TOKENS_REVOKE_HTTP_PATH_V1,
                    headers: bearer(createdBody.token),
                    payload: { tokenId: createdBody.apiToken.tokenId },
                }),
                app.inject({
                    method: "POST",
                    url: ACCOUNT_API_TOKENS_REVOKE_ALL_HTTP_PATH_V1,
                    headers: bearer(createdBody.token),
                    payload: {},
                }),
            ]);

            for (const response of [createWithPat, listWithPat, revokeWithPat, revokeAllWithPat]) {
                expect(response.statusCode).toBe(403);
                expect(response.json()).toEqual({ error: "present_user_required" });
            }

            const terminalList = await app.inject({
                method: "POST",
                url: ACCOUNT_API_TOKENS_LIST_HTTP_PATH_V1,
                headers: bearer(terminalToken),
                payload: {},
            });
            expect(terminalList.statusCode).toBe(200);
            expect(terminalList.json()).toEqual({
                tokens: [{
                    ...createdBody.apiToken,
                    // Authentication must inspect a PAT before the shared
                    // direct-route deny applies, so the denied attempt can
                    // legitimately advance this activity projection.
                    lastUsedAt: expect.any(String),
                }],
            });
        } finally {
            await app.close();
        }
    });

    it("revokes a PAT through the current-Account route and rejects a past expiry as an invalid request", async () => {
        const account = await db.account.create({
            data: { publicKey: "api-token-management-revocation" },
            select: { id: true },
        });
        const signedToken = await auth.createToken(account.id, undefined, { signIn: { replaces: { tokenEpoch: 0 } }, kind: "account", authority: "present_user" });
        const app = createTestApp();
        await app.ready();

        try {
            const created = await app.inject({
                method: "POST",
                url: ACCOUNT_API_TOKENS_CREATE_HTTP_PATH_V1,
                headers: bearer(signedToken),
                payload: { tokenId: randomUUID(), label: await preparePlainAccountApiTokenLabel(account.id, "Revocable") },
            });
            expect(created.statusCode).toBe(200);
            const createdBody = created.json();

            expect(await auth.verifyToken(createdBody.token)).toMatchObject({
                userId: account.id,
                authTokenKind: "api_token",
                authority: "account_automation",
            });

            const revoked = await app.inject({
                method: "POST",
                url: ACCOUNT_API_TOKENS_REVOKE_HTTP_PATH_V1,
                headers: bearer(signedToken),
                payload: { tokenId: createdBody.apiToken.tokenId },
            });
            expect(revoked.statusCode).toBe(200);
            expect(revoked.json()).toEqual({ revoked: true });

            expect(await auth.verifyToken(createdBody.token)).toBeNull();

            const expired = await app.inject({
                method: "POST",
                url: ACCOUNT_API_TOKENS_CREATE_HTTP_PATH_V1,
                headers: bearer(signedToken),
                payload: { tokenId: randomUUID(), label: await preparePlainAccountApiTokenLabel(account.id, "already expired"), expiresAt: "2020-08-22T12:00:00.000Z" },
            });
            expect(expired.statusCode).toBe(400);
            expect(expired.json()).toEqual({ error: "invalid_request" });
        } finally {
            await app.close();
        }
    });

    it("links a child token only to the caller's own root and refuses foreign roots or child encryption on create", async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: "plain" } });
        const otherAccount = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: "plain" } });
        const signed = await auth.createToken(account.id, undefined, {
            signIn: { replaces: { tokenEpoch: 0 } },
            kind: "account",
            authority: "present_user",
        });
        const ownRoot = await auth.createApiToken({
            accountId: account.id,
            tokenId: randomUUID(),
            label: await preparePlainAccountApiTokenLabel(account.id, "Own root"),
        });
        const foreignRoot = await auth.createApiToken({
            accountId: otherAccount.id,
            tokenId: randomUUID(),
            label: await preparePlainAccountApiTokenLabel(otherAccount.id, "Foreign root"),
        });
        const encryptionAccess = {
            v: 1 as const,
            serverIdentityId: await getOrCreateServerIdentityId(),
            contentPublicKey: privacyKit.encodeBase64(new Uint8Array(tweetnacl.box.keyPair().publicKey)),
            wrappedContentPrivateKey: privacyKit.encodeBase64(new Uint8Array(72).fill(7), "base64url"),
        };
        const expiresAt = new Date(Date.now() + 60_000).toISOString();
        const app = createTestApp();
        await app.ready();
        try {
            const childTokenId = randomUUID();
            const created = await app.inject({
                method: "POST",
                url: ACCOUNT_API_TOKENS_CREATE_HTTP_PATH_V1,
                headers: bearer(signed),
                payload: {
                    tokenId: childTokenId,
                    label: await preparePlainAccountApiTokenLabel(account.id, "Own child"),
                    parentTokenId: ownRoot.tokenId,
                    expiresAt,
                },
            });
            expect(created.statusCode, created.body).toBe(200);
            const createdBody = AccountApiTokensCreateActionOutputV1Schema.parse(created.json());
            expect(createdBody.apiToken.parentTokenId).toBe(ownRoot.tokenId);
            expect(createdBody.apiToken.hasEncryptionAccess).toBe(false);
            expect(await db.accountApiToken.findUniqueOrThrow({
                where: { id: childTokenId },
                select: { accountId: true, parentTokenId: true },
            })).toEqual({ accountId: account.id, parentTokenId: ownRoot.tokenId });

            const foreignChildId = randomUUID();
            const foreignRefused = await app.inject({
                method: "POST",
                url: ACCOUNT_API_TOKENS_CREATE_HTTP_PATH_V1,
                headers: bearer(signed),
                payload: {
                    tokenId: foreignChildId,
                    label: await preparePlainAccountApiTokenLabel(account.id, "Foreign child"),
                    parentTokenId: foreignRoot.tokenId,
                    expiresAt,
                },
            });
            expect(foreignRefused.statusCode, foreignRefused.body).toBe(400);
            expect(foreignRefused.json()).toEqual({ error: "api_token_child_invalid" });
            expect(await db.accountApiToken.findUnique({ where: { id: foreignChildId } })).toBeNull();

            const encryptedChildId = randomUUID();
            const encryptedRefused = await app.inject({
                method: "POST",
                url: ACCOUNT_API_TOKENS_CREATE_HTTP_PATH_V1,
                headers: bearer(signed),
                payload: {
                    tokenId: encryptedChildId,
                    label: await preparePlainAccountApiTokenLabel(account.id, "Encrypted child"),
                    parentTokenId: ownRoot.tokenId,
                    expiresAt,
                    encryption: { access: encryptionAccess },
                },
            });
            expect(encryptedRefused.statusCode, encryptedRefused.body).toBe(400);
            expect(encryptedRefused.json()).toEqual({ error: "api_token_child_invalid" });
            expect(await db.accountApiToken.findUnique({ where: { id: encryptedChildId } })).toBeNull();
        } finally {
            await app.close();
        }
    });
});
