import { randomBytes, randomUUID } from 'node:crypto';
import Fastify from 'fastify';
import { type ZodTypeProvider } from 'fastify-type-provider-zod';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
    ACCOUNT_API_TOKEN_CHILDREN_CREATE_HTTP_PATH_V1, ACCOUNT_API_TOKEN_ENCRYPTION_ACCESS_HTTP_PATH_V1, ACCOUNT_API_TOKENS_CREATE_HTTP_PATH_V1, ACCOUNT_API_TOKENS_UPDATE_HTTP_PATH_V1,
    AccountApiTokensCreateActionOutputV1Schema,
} from '@happier-dev/protocol/auth/accountApiTokens';
import { API_TOKEN_FULL_GRANT_V1, type ApiTokenGrantV1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { buildAccountStoredContentCompatibilityHttpHeadersV1, CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION,
} from '@happier-dev/protocol/clientCompatibility/accountStoredContentCompatibilityV1';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { createApiTokenEmbedSessionRecipientV1, deriveApiTokenProofKeyPairV1 } from '@happier-dev/protocol/crypto/apiTokenEncryptionAccess';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { openEncryptedDataKeyEnvelopeV1, sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { loadXWingDraft11 } from '@happier-dev/protocol/crypto/xWingDraft11';
import { signEmbedSessionRecipientBindingV2, type EmbedSessionRecipientBindingV2 } from '@happier-dev/protocol/embed/embedSessionRecipientBindingV2';
import { sealSessionOwnerMetadataEnvelopeV1, SessionOwnerMetadataV1Schema } from '@happier-dev/protocol/sessions';
import { sealSessionEmbedRecipientEnvelopeV1 } from '@happier-dev/protocol/sessions/encryption/prepareSessionDataKeyEnvelopeItemV1';
import { createSessionEmbedRecipientContextV1, SESSION_DATA_KEY_ENVELOPE_DUE_PATH_V1, SESSION_DETAIL_EMBED_RECIPIENT_HEADER,
    SessionDataKeyEnvelopeDuePageV1Schema } from '@happier-dev/protocol/sessions/encryption/sessionDataKeyEnvelopes';
import type { Fastify as AppFastify } from '@/app/api/types';
import { enableAuthentication } from '@/app/api/utils/enableAuthentication';
import { enableSchemaValidation } from '@/app/api/utils/enableSchemaValidation';
import { auth } from '@/app/auth/auth';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { db } from '@/storage/db';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { prepareCurrentE2eeAccountApiTokenLabel } from '@/testkit/privateLabelFixture';
import { createRotatedE2eeAccount } from '@/testkit/rotatedAccount';
import { EmbedConfigV1Schema, type EmbedConfigV1 } from '@happier-dev/protocol/embed';
import { createSessionContentEncryption } from '../../../../../../../packages/sdk/src/live/openSessionDataKey.js';
import { registerSessionCreateOrLoadRoute } from '../session/registerSessionCreateOrLoadRoute';
import { registerSessionDataKeyEnvelopeRoutes } from '../session/registerSessionDataKeyEnvelopeRoutes';
import { registerSessionListingRoutes } from '../session/registerSessionListingRoutes';
import { registerAccountApiTokenManagementRoutes } from './registerAccountApiTokenManagementRoutes';

const bearer = (token: string) => ({ authorization: `Bearer ${token}` });
const contentHeaders = buildAccountStoredContentCompatibilityHttpHeadersV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION);

describe('limited API token on an encrypted Account (integration)', () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-limited-token-', initAuth: true, env: {
            AUTH_REQUIRED_LOGIN_PROVIDERS: '', AUTH_LOGIN_ELIGIBILITY_CACHE_TTL_MS: '0', HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
        } });
    }, 120_000);
    afterAll(async () => { await harness?.close(); });

    async function fixture() {
        const fastify = Fastify({ logger: false });
        enableSchemaValidation(fastify);
        const app = fastify.withTypeProvider<ZodTypeProvider>() as unknown as AppFastify;
        enableAuthentication(app);
        registerAccountApiTokenManagementRoutes(app);
        registerSessionCreateOrLoadRoute(app);
        registerSessionDataKeyEnvelopeRoutes(app);
        registerSessionListingRoutes(app);
        const homeId = await getOrCreateServerIdentityId();
        const { accountId, retiredContent, rotatedRoot: contentRoot } = await createRotatedE2eeAccount();
        const signed = await auth.createToken(accountId, undefined, { kind: 'account', authority: 'present_user', signIn: 'new' });
        const post = (url: string, payload: object) => app.inject({ method: 'POST', url, headers: { ...bearer(signed), ...contentHeaders }, payload });
        const createSession = async () => {
            const dataKey = randomBytes(32);
            const response = await post('/v1/sessions', { tag: randomUUID(), encryptionMode: 'e2ee', metadataLayoutVersion: 1,
                sharedMetadata: { ciphertext: await createSessionContentEncryption(dataKey).encryptRaw({ v: 1 }) },
                ownerMetadata: sealSessionOwnerMetadataEnvelopeV1({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 }),
                    material: { type: 'contentRoot', contentRoot }, ownerMetadata: SessionOwnerMetadataV1Schema.parse({ v: 1 }), randomBytes }),
                agentState: null,
                dataEncryptionKey: encodeBase64(sealEncryptedDataKeyEnvelopeV1({ purpose: 'session', dataKey, randomBytes, suite: 'self', contentRoot }), 'base64') });
            expect(response.statusCode, response.body).toBe(200);
            return { id: response.json().session.id as string, dataKey };
        };
        const wrappingSecret = randomBytes(32);
        const recipient = await createApiTokenEmbedSessionRecipientV1(wrappingSecret);
        const tokenId = randomUUID();
        const state = (grant: ApiTokenGrantV1, change: Partial<EmbedSessionRecipientBindingV2> = {}) => signEmbedSessionRecipientBindingV2({ contentRoot, payload: {
            v: 2, homeId, accountId, tokenId, recipientPublicKey: encodeBase64(recipient.publicKey, 'base64url'),
            proofPublicKey: encodeBase64(deriveApiTokenProofKeyPairV1(wrappingSecret).publicKey, 'base64url'), grant, expiresAt: null, computers: [], ...change } });
        const create = async (grant: ApiTokenGrantV1, binding: string | undefined, embedConfig?: EmbedConfigV1) => post(ACCOUNT_API_TOKENS_CREATE_HTTP_PATH_V1, { tokenId, grant, ...(embedConfig ? { embedConfig } : {}),
            label: await prepareCurrentE2eeAccountApiTokenLabel(accountId, tokenId, 'Limited'),
            encryption: { access: { v: 3, serverIdentityId: homeId, contentPublicKey: encodeBase64(retiredContent.publicKey, 'base64'),
                embedSessionRecipientPublicKey: encodeBase64(recipient.publicKey, 'base64url'), ...(binding ? { embedSessionRecipientBinding: binding } : {}) } } });
        return { app, homeId, accountId, signed, post, createSession, recipient, tokenId, state, create };
    }
    const grantFor = (sessions: string[]): ApiTokenGrantV1 => ({ ...API_TOKEN_FULL_GRANT_V1,
        actions: { families: [], ids: ['session.spawn_new', 'session.message.send'] }, targets: { sessions, machines: ['laptop'] } });

    it('stores and serves the owner\'s statement, and asks for a new one with every changed rule', async () => {
        const f = await fixture();
        try {
            const grant = grantFor(['named']);
            for (const refused of [undefined, f.state(grant, { tokenId: randomUUID() }), f.state(grant, { accountId: 'other' }),
                f.state(grant, { expiresAt: '2030-01-01T00:00:00.000Z' }), f.state(API_TOKEN_FULL_GRANT_V1)]) {
                const response = await f.create(grant, refused);
                expect(response.json()).toEqual({ error: 'embed_session_binding_required' });
            }
            const binding = f.state(grant);
            const created = await f.create(grant, binding);
            expect(created.statusCode, created.body).toBe(200);
            const { token } = AccountApiTokensCreateActionOutputV1Schema.parse(created.json());
            const access = await f.app.inject({ method: 'POST', url: ACCOUNT_API_TOKEN_ENCRYPTION_ACCESS_HTTP_PATH_V1, headers: bearer(token), payload: {} });
            expect(access.json()).toMatchObject({ encryptionAccess: { v: 3, embedSessionRecipientBinding: binding } });

            const wider = { ...grant, permissionModes: null, actions: { families: [], ids: ['session.spawn_new', 'session.message.send', 'session.stop'] } };
            const update = (extra: object) => f.post(ACCOUNT_API_TOKENS_UPDATE_HTTP_PATH_V1, { tokenId: f.tokenId, grant: wider, ...extra });
            expect((await update({})).statusCode).toBe(409);
            expect((await update({ embedSessionRecipientBinding: binding })).statusCode, 'the old statement has other rules').toBe(409);
            expect((await update({ embedSessionRecipientBinding: f.state(wider) })).statusCode).toBe(200);

            // The owner's App adds a computer. The rules stay the Home's current ones.
            const renew = (embedSessionRecipientBinding: string) => f.post(ACCOUNT_API_TOKENS_UPDATE_HTTP_PATH_V1, { tokenId: f.tokenId, embedSessionRecipientBinding });
            const computers = [{ machineId: 'laptop', installationId: 'install', installationXWingPublicKey: encodeBase64(f.recipient.publicKey, 'base64url') }];
            expect((await renew(f.state(grant, { computers }))).statusCode, 'older rules never come back').toBe(409);
            const renewed = f.state(wider, { computers });
            expect((await renew(renewed)).json()).toMatchObject({ apiToken: { grant: wider, embedSessionRecipient: { binding: renewed } } });
        } finally { await f.app.close(); }
    });

    it('stores the statement of an Embed with the mark the Home adds to its calls, and takes a Session key from the computer that started it', async () => {
        const f = await fixture();
        try {
            const started = await f.createSession();
            const terminal = await auth.createToken(f.accountId, undefined, { kind: 'terminal', authority: 'account_automation', signIn: 'new' });
            const machineId = randomUUID();
            await db.machine.create({ data: { id: machineId, accountId: f.accountId, metadata: '{}', signInId: (await auth.verifyToken(terminal))!.signIn!.id } });
            const embedConfig = EmbedConfigV1Schema.parse({ v: 1, ui: { attachments: false }, newChat: null,
                organization: { folderId: null, tagIds: [] }, style: null });
            const grant: ApiTokenGrantV1 = { ...grantFor([]), actions: { families: [], ids: ['session.spawn_new', 'session.transcript.get'] },
                targets: { sessions: [], machines: [machineId] } };
            const marked = (rules: ApiTokenGrantV1) => f.state({ ...rules, followsApprovalSettings: true });
            expect((await f.create(grant, f.state(grant), embedConfig)).json(), 'its computer would refuse every call').toEqual({ error: 'embed_session_binding_required' });
            const created = await f.create(grant, marked(grant), embedConfig);
            expect(created.statusCode, created.body).toBe(200);
            const update = (rules: ApiTokenGrantV1, extra: object = {}) => f.post(ACCOUNT_API_TOKENS_UPDATE_HTTP_PATH_V1, { tokenId: f.tokenId, grant: rules, ...extra });
            const narrower = { ...grant, permissionModes: ['default' as const] };
            expect((await update(narrower)).statusCode, 'every rule is signed, not only the targets').toBe(409);
            expect((await update(narrower, { embedSessionRecipientBinding: marked(narrower) })).statusCode).toBe(200);

            const recipientPublicKey = encodeBase64(f.recipient.publicKey, 'base64url');
            const { encryptedDataKey } = await sealSessionEmbedRecipientEnvelopeV1({ embedTokenId: f.tokenId, recipientPublicKey,
                serverIdentityId: f.homeId, accountId: f.accountId, sessionId: started.id, sessionDataKey: started.dataKey, randomBytes });
            const delivered = await f.app.inject({ method: 'PATCH', url: `/v2/sessions/${started.id}/data-key/envelopes`, headers: bearer(terminal),
                payload: { delivery: { kind: 'embed', embedTokenId: f.tokenId, recipientPublicKey }, encryptedDataKey } });
            expect(delivered.statusCode, delivered.body).toBe(200);

            // Its visitor gets a key through the page, never from the Home.
            const { token } = AccountApiTokensCreateActionOutputV1Schema.parse(created.json());
            const visitorId = randomUUID();
            const visitor = { tokenId: visitorId, label: await prepareCurrentE2eeAccountApiTokenLabel(f.accountId, visitorId, 'Visitor'),
                expiresAt: new Date(Date.now() + 900_000).toISOString(), grant: { ...narrower, targets: { sessions: [], machines: [machineId] } } };
            const mint = (extra: object) => f.app.inject({ method: 'POST', url: ACCOUNT_API_TOKEN_CHILDREN_CREATE_HTTP_PATH_V1, headers: bearer(token), payload: { ...visitor, ...extra } });
            expect((await mint({ sessionKeys: [{ sessionId: started.id, encryptedDataKey }] })).json()).toEqual({ error: 'api_token_child_invalid' });
            const made = AccountApiTokensCreateActionOutputV1Schema.parse((await mint({})).json());
            expect((await f.app.inject({ method: 'GET', url: `/v2/sessions/${started.id}`,
                headers: { ...bearer(made.token), ...contentHeaders, [SESSION_DETAIL_EMBED_RECIPIENT_HEADER]: '1' } })).statusCode).toBe(403);
        } finally { await f.app.close(); }
    });

    it('serves a token made by a limited token its maker\'s statement, and keeps the keys sealed to it', async () => {
        const f = await fixture();
        try {
            const [named, other, started] = [await f.createSession(), await f.createSession(), await f.createSession()];
            const terminal = await auth.createToken(f.accountId, undefined, { kind: 'terminal', authority: 'account_automation', signIn: 'new' });
            const machineId = randomUUID();
            await db.machine.create({ data: { id: machineId, accountId: f.accountId, metadata: '{}', signInId: (await auth.verifyToken(terminal))!.signIn!.id } });
            const grant: ApiTokenGrantV1 = { ...grantFor([named.id]), actions: { families: [], ids: ['session.spawn_new', 'session.transcript.get'] },
                targets: { sessions: [named.id], machines: [machineId] } };
            const binding = f.state(grant);
            const { token } = AccountApiTokensCreateActionOutputV1Schema.parse((await f.create(grant, binding)).json());
            const [childId, childKey] = [randomUUID(), await createApiTokenEmbedSessionRecipientV1(randomBytes(32))];
            const recipientPublicKey = encodeBase64(childKey.publicKey, 'base64url');
            const sealFor = async (session: { id: string; dataKey: Uint8Array }) => (await sealSessionEmbedRecipientEnvelopeV1({ embedTokenId: childId,
                recipientPublicKey, serverIdentityId: f.homeId, accountId: f.accountId, sessionId: session.id, sessionDataKey: session.dataKey, randomBytes })).encryptedDataKey;
            const label = await prepareCurrentE2eeAccountApiTokenLabel(f.accountId, childId, 'Job');
            const mint = async (session: { id: string; dataKey: Uint8Array }) => f.app.inject({ method: 'POST', url: ACCOUNT_API_TOKEN_CHILDREN_CREATE_HTTP_PATH_V1,
                headers: bearer(token), payload: { tokenId: childId, label, expiresAt: new Date(Date.now() + 900_000).toISOString(), grant,
                    sessionKeys: [{ sessionId: session.id, encryptedDataKey: await sealFor(session) }] } });
            expect((await mint(other)).json(), 'its rules don\'t name that Session').toEqual({ error: 'api_token_child_invalid' });
            const made = await mint(named);
            expect(made.statusCode, made.body).toBe(200);
            const child = AccountApiTokensCreateActionOutputV1Schema.parse(made.json());
            const access = await f.app.inject({ method: 'POST', url: ACCOUNT_API_TOKEN_ENCRYPTION_ACCESS_HTTP_PATH_V1, headers: bearer(child.token), payload: {} });
            expect(access.json()).toMatchObject({ tokenId: f.tokenId, encryptionAccess: { v: 3, embedSessionRecipientBinding: binding } });

            const deliver = async (credential: string) => f.app.inject({ method: 'PATCH', url: `/v2/sessions/${started.id}/data-key/envelopes`, headers: bearer(credential),
                payload: { delivery: { kind: 'embed', embedTokenId: childId, recipientPublicKey }, encryptedDataKey: await sealFor(started) } });
            expect((await deliver(f.signed)).statusCode, 'only the computer read what the maker signed').toBe(409);
            const delivered = await deliver(terminal);
            expect(delivered.statusCode, delivered.body).toBe(200);
            const read = await f.app.inject({ method: 'GET', url: `/v2/sessions/${named.id}`,
                headers: { ...bearer(child.token), ...contentHeaders, [SESSION_DETAIL_EMBED_RECIPIENT_HEADER]: '1' } });
            const opened = openEncryptedDataKeyEnvelopeV1({ envelope: decodeBase64(read.json().session.dataEncryptionKey), recipient: childKey, purpose: 'session',
                kem: await loadXWingDraft11(), context: createSessionEmbedRecipientContextV1({ serverIdentityId: f.homeId, accountId: f.accountId,
                    sessionId: named.id, tokenId: childId }) });
            expect(Buffer.from(opened!)).toEqual(named.dataKey);
        } finally { await f.app.close(); }
    });

    it('hands over only named Sessions, and the Session its own computer started', async () => {
        const f = await fixture();
        try {
            const [named, started] = [await f.createSession(), await f.createSession()];
            const grant = { ...grantFor([named.id]), targets: null, actions: { families: [], ids: ['session.transcript.get'] } };
            const created = await f.create(grant, f.state(grant));
            expect(created.statusCode, created.body).toBe(200);
            const { token } = AccountApiTokensCreateActionOutputV1Schema.parse(created.json());
            const due = async () => SessionDataKeyEnvelopeDuePageV1Schema.parse((await f.app.inject({ method: 'GET',
                url: SESSION_DATA_KEY_ENVELOPE_DUE_PATH_V1, headers: bearer(f.signed) })).json());
            expect(await due(), 'every Session isn\'t a named Session').toMatchObject({ items: [], embeds: [{ embedTokenId: f.tokenId }] });
            const named1 = { ...grant, targets: { sessions: [named.id], machines: ['laptop'] } };
            expect((await f.post(ACCOUNT_API_TOKENS_UPDATE_HTTP_PATH_V1, { tokenId: f.tokenId, grant: named1,
                embedSessionRecipientBinding: f.state(named1) })).statusCode).toBe(200);
            expect((await due()).items.map(item => item.sessionId)).toEqual([named.id]);

            expect((await f.post(ACCOUNT_API_TOKENS_UPDATE_HTTP_PATH_V1, { tokenId: f.tokenId, grant,
                embedSessionRecipientBinding: f.state(grant) })).statusCode).toBe(200);
            const terminal = await auth.createToken(f.accountId, undefined, { kind: 'terminal', authority: 'account_automation', signIn: 'new' });
            const signInId = (await auth.verifyToken(terminal))?.signIn?.id;
            const ownMachineId = randomUUID();
            await db.machine.create({ data: { id: ownMachineId, accountId: f.accountId, signInId: signInId!, metadata: '{}' } });
            const recipientPublicKey = encodeBase64(f.recipient.publicKey, 'base64url');
            const read = () => f.app.inject({ method: 'GET', url: `/v2/sessions/${started.id}`,
                headers: { ...bearer(token), ...contentHeaders, [SESSION_DETAIL_EMBED_RECIPIENT_HEADER]: '1' } });
            expect((await read()).json()).toEqual({ error: 'session_key_pending' });
            const { encryptedDataKey } = await sealSessionEmbedRecipientEnvelopeV1({ embedTokenId: f.tokenId, recipientPublicKey,
                serverIdentityId: f.homeId, accountId: f.accountId, sessionId: started.id, sessionDataKey: started.dataKey, randomBytes });
            const deliver = (credential: string) => f.app.inject({ method: 'PATCH', url: `/v2/sessions/${started.id}/data-key/envelopes`,
                headers: bearer(credential), payload: { delivery: { kind: 'embed', embedTokenId: f.tokenId, recipientPublicKey }, encryptedDataKey } });
            expect((await deliver(token)).statusCode, 'the token can\'t give itself a key').toBe(403);
            // The rules name a computer. The one that started the Session is the one that delivers.
            const limitTo = async (machineId: string) => {
                const limited = { ...grant, targets: { sessions: [], machines: [machineId] } };
                expect((await f.post(ACCOUNT_API_TOKENS_UPDATE_HTTP_PATH_V1, { tokenId: f.tokenId, grant: limited,
                    embedSessionRecipientBinding: f.state(limited) })).statusCode).toBe(200);
            };
            await limitTo('laptop');
            expect((await deliver(terminal)).statusCode, 'another computer').toBe(409);
            await limitTo(ownMachineId);
            const delivered = await deliver(terminal);
            expect(delivered.statusCode, delivered.body).toBe(200);
            expect((await f.post(ACCOUNT_API_TOKENS_UPDATE_HTTP_PATH_V1, { tokenId: f.tokenId, grant,
                embedSessionRecipientBinding: f.state(grant) })).statusCode).toBe(200);
            const opened = openEncryptedDataKeyEnvelopeV1({ envelope: decodeBase64((await read()).json().session.dataEncryptionKey),
                recipient: f.recipient, purpose: 'session', kem: await loadXWingDraft11(),
                context: createSessionEmbedRecipientContextV1({ serverIdentityId: f.homeId, accountId: f.accountId, sessionId: started.id, tokenId: f.tokenId }) });
            expect(Buffer.from(opened!)).toEqual(started.dataKey);
        } finally { await f.app.close(); }
    });
});
