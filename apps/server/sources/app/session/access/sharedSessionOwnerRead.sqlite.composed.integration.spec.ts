import { installationKeyPairFixture } from '../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { signMachineInstallationProof } from '@happier-dev/protocol/machines/identity/installationProof';
import { signExternalActionMachineRequestV1 } from '@happier-dev/protocol/actions/externalActionMachineSignature';
import { MACHINE_PLAIN_DATA_KEY_MARKER, encodePlainMachineStoredContent } from '@happier-dev/protocol';
import {
  ExternalActionExecutionAuthorizationV1Schema,
  bindExternalActionExecutionAuthorizationHttpPathV1,
  computeExternalActionRequestEnvelopeDigestV1,
  encodeExternalActionResolvedTargetV1,
  type ExternalActionRequestEnvelopeV1,
} from '@happier-dev/protocol/actions';
import { projectExternalActionMachineRuntimeDemandV1 } from '@happier-dev/protocol/actions/actionSpecs';
import { sealExternalActionRequestV2 } from '@happier-dev/protocol/actions/externalActionEncryption';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { bindDiscussionActionHttpRequestV1 } from '@happier-dev/protocol/actions/discussionActionFamily';
import type { ActionRequestAttributionV1 } from '@happier-dev/protocol/actions/actionRequestAttributionV1';
import {
    EXTERNAL_ACTION_EFFECT_ACTION_HEADER,
    EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER,
    EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER,
    EXTERNAL_ACTION_RESOLVED_TARGET_HEADER,
} from '@happier-dev/protocol/actions/externalActionApi';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { DiscussionCreateRequestV1Schema } from '@happier-dev/protocol/discussions/api';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { SessionActionRpcOriginV1Schema } from '@happier-dev/protocol/socketRpc';
import Fastify from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { decodeBase64 } from 'privacy-kit';
import tweetnacl from 'tweetnacl';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { registerExternalActionRoutes } from '@/app/api/routes/actions/registerExternalActionRoutes';
import { registerDiscussionRoutes } from '@/app/api/routes/discussions/registerDiscussionRoutes';
import { registerSessionMessageRoutes } from '@/app/api/routes/session/registerSessionMessageRoutes';
import type { Fastify as AppFastify } from '@/app/api/types';
import { enableAuthentication } from '@/app/api/utils/enableAuthentication';
import { enableSchemaValidation } from '@/app/api/utils/enableSchemaValidation';
import { createArtifact } from '@/app/artifacts/artifactWriteService';
import { auth } from '@/app/auth/auth';
import { createDiscussion } from '@/app/discussions/mutations';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { createPresentUserSessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication.testkit';
import { db } from '@/storage/db';
import { createEnrolledE2eeFixtureAccount } from '@/testkit/accountEncryption';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';

const CONVERSATION_READS = ['session.transcript.get', 'session.messages.recent.get', 'session.history.get', 'session.events.get'] as const;

describe('an Agent reading its owner\u2019s other text from a shared Session', () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-shared-session-read-', initAuth: true, initEncrypt: true,
            env: { AUTH_REQUIRED_LOGIN_PROVIDERS: '', AUTH_LOGIN_ELIGIBILITY_CACHE_TTL_MS: '0',
                HAPPIER_FEATURE_SESSIONS__ENABLED: '1', HAPPIER_FEATURE_SESSIONS_CONVERSATIONS__ENABLED: '1',
                HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional' } });
    }, 180_000);
    afterAll(async () => { await harness?.close(); });

    /** An owner's Session on `machineOwner`'s computer, and text only the owner can read: a chat, and two Discussions that quote it or a document. */
    async function fixture(encryptionMode: 'plain' | 'e2ee', machineOwner: 'owner' | 'guest' = 'owner') {
        const account = async () => encryptionMode === 'e2ee' ? (await createEnrolledE2eeFixtureAccount()).id
            : (await db.account.create({ data: { encryptionMode } })).id;
        const [owner, guest] = [await account(), await account()];
        const session = () => db.session.create({ data: { accountId: owner, tag: crypto.randomUUID(), encryptionMode,
            metadata: encryptionMode === 'plain' ? '{}' : 'ciphertext' } });
        const [calling, privateSession] = [await session(), await session()];
        const text = `private-${crypto.randomUUID()}`;
        const message = await db.sessionMessage.create({ data: { sessionId: privateSession.id, seq: 1, messageRole: 'agent',
            content: encryptionMode === 'plain' ? { t: 'plain', v: { role: 'agent', content: [{ type: 'text', text }] } }
                : { t: 'encrypted', c: text } } });
        await db.session.update({ where: { id: privateSession.id }, data: { seq: 1 } });
        const keys = installationKeyPairFixture();
        const custodian = machineOwner === 'owner' ? owner : guest;
        const machine = await db.machine.create({ data: { id: crypto.randomUUID(), accountId: custodian,
            // An encrypted Account's computer keeps content the Home can't open.
            metadata: encryptionMode === 'e2ee' ? 'opaque-owned-machine-metadata' : encodePlainMachineStoredContent({ host: 'own',
                platform: 'linux', happyCliVersion: 'test', homeDir: '/home/own', happyHomeDir: '/home/own/.happier' }), metadataVersion: 1,
            dataEncryptionKey: encryptionMode === 'e2ee' ? null : decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64'), daemonState: null, daemonStateVersion: 0,
            installationId: crypto.randomUUID(), installationMlDsa65PublicKey: new Uint8Array(keys.publicKey) } });
        if (custodian !== owner) await db.machineGrant.create({ data: { principalKind: 'account', machineId: machine.id, accountId: owner,
            accessLevel: 'admin', createdByAccountId: custodian } });
        await db.accessKey.create({ data: { accountId: owner, machineId: machine.id, sessionId: calling.id, data: 'calling-session-key' } });
        const token = await auth.createToken(owner, undefined, { signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user' });
        const homeId = await getOrCreateServerIdentityId();
        const app = Fastify().withTypeProvider<ZodTypeProvider>() as AppFastify;
        enableSchemaValidation(app);
        app.decorate('resolveCurrentSessionMachine', async () => machine.id);
        enableAuthentication(app);
        registerExternalActionRoutes(app, { dispatch: async () => ({ kind: 'placement_error', code: 'target_unavailable' }) });
        registerSessionMessageRoutes(app);
        registerDiscussionRoutes(app);

        const askedBy = (accountId: string | null, extra: Partial<ActionRequestAttributionV1> = {}): ActionRequestAttributionV1 => ({
            requestRef: 'input', requester: accountId ? { serverId: homeId, accountId } : null,
            persona: { serverId: homeId, sessionId: calling.id }, origin: null, ...extra });
        /** The computer names whose turn asks inside the proof it signs; the Action's own input never does. */
        const send = async (actionId: ActionId, input: unknown, path: string, askedFor: ActionRequestAttributionV1 | undefined) => {
            const requestId = crypto.randomUUID();
            const source = { machineId: machine.id, installationId: machine.installationId! };
            const target = { kind: 'machine' as const, machineId: machine.id };
            const envelope = encryptionMode === 'plain' ? { v: 1, requestId, target, input } satisfies ExternalActionRequestEnvelopeV1
                : sealExternalActionRequestV2({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
                    projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, input, randomBytes: tweetnacl.randomBytes,
                    binding: { serverIdentityId: homeId, accountId: owner, authentication: { kind: 'account', tokenEpoch: 0 }, actionId, requestId, target },
                    material: { type: 'dataKey', machineKey: tweetnacl.randomBytes(32) } });
            const origin = SessionActionRpcOriginV1Schema.parse({ v: 1,
                caller: { kind: 'session', sessionId: calling.id, starterDepth: 0, turnDepth: 0 },
                sourceTurnId: 'turn', callerPermissionMode: null, requestId,
                ...(askedFor ? { actionRequestAttributionV1: askedFor } : {}) });
            const installationProof = signMachineInstallationProof({ privateKey: keys.secretKey, payload: { version: 1,
                accountId: owner, ...source, externalActionOrigin: { homeId, actionId, requestId,
                    requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope), origin } } });
            const minted = await app.inject({ method: 'POST', url: bindExternalActionExecutionAuthorizationHttpPathV1(actionId),
                headers: { authorization: `Bearer ${token}` },
                payload: { v: 1, machineId: machine.id, envelope, sessionActionOrigin: origin, sessionActionSource: source, installationProof } });
            expect(minted.statusCode, minted.body).toBe(200);
            const authorization = ExternalActionExecutionAuthorizationV1Schema.parse(minted.json());
            const boundTarget = authorization.binding.target;
            return app.inject({ method: 'GET', url: path, headers: {
                [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: authorization.token,
                [EXTERNAL_ACTION_EFFECT_ACTION_HEADER]: actionId,
                [EXTERNAL_ACTION_RESOLVED_TARGET_HEADER]: encodeExternalActionResolvedTargetV1(boundTarget),
                [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: signExternalActionMachineRequestV1({ authorizationToken: authorization.token,
                    effectActionId: actionId, target: boundTarget, installationId: machine.installationId!, requestId: authorization.binding.requestId,
                    method: 'GET', path, privateKey: keys.secretKey }),
            } });
        };
        const read = async (actionId: typeof CONVERSATION_READS[number], askedFor?: ActionRequestAttributionV1, sessionId = privateSession.id) => {
            const response = await send(actionId, { sessionId }, `/v1/sessions/${sessionId}/messages?limit=10&scope=main`, askedFor);
            // Text and status agree: a refusal never carries what it refuses.
            expect(response.body.includes(text), response.body).toBe(response.statusCode === 200);
            return response.statusCode === 200 ? 200 : `${response.statusCode} ${response.json().error}`;
        };
        const share = () => db.sessionGrant.create({ data: { principalKind: 'account', sessionId: calling.id, accountId: guest,
            createdByAccountId: owner, accessLevel: 'edit' } });
        /** A Discussion at this place, and whether reading it shows the text it quotes. */
        const discuss = async (anchor: unknown, firstMessage: object) => {
            const result = await createDiscussion({ actorAccountId: owner, authentication: createPresentUserSessionAccessAuthentication(),
                request: DiscussionCreateRequestV1Schema.parse({ creationLocalId: crypto.randomUUID(), anchor,
                    titleContent: { t: 'plain', v: { v: 1, title: 'Quoted' } },
                    firstMessage: { localId: crypto.randomUUID(), mentionedAccountIds: [], ...firstMessage } }) });
            if (!result.ok) throw new Error(result.error);
            return result.value.discussion.id;
        };
        const shows = async (discussionId: string, askedFor?: ActionRequestAttributionV1) => {
            const input = { discussionId };
            return (await send('discussion.read', input, bindDiscussionActionHttpRequestV1('discussion.read', input).path, askedFor)).body.includes(text);
        };
        return { app, discuss, shows, owner, guest, calling, privateSession, message, text, homeId, askedBy, send, read, share };
    }

    const UNKNOWN = '404 Session not found';

    it.each(['plain', 'e2ee'] as const)('opens a chat in the owner\u2019s own turn, and in nobody else\u2019s (%s)', async encryptionMode => {
        const f = await fixture(encryptionMode);
        try {
            await f.share();
            for (const actionId of CONVERSATION_READS) {
                expect(await f.read(actionId, f.askedBy(f.owner)), `${actionId}: the owner's turn`).toBe(200);
                expect(await f.read(actionId), `${actionId}: a turn without a name is the Session's own Account's`).toBe(200);
                expect(await f.read(actionId, f.askedBy(null)), `${actionId}: nobody is known`).toBe(UNKNOWN);
                expect(await f.read(actionId, f.askedBy(f.owner, { fromAnotherPerson: true })), `${actionId}: another person set it off`).toBe(UNKNOWN);
                expect(await f.read(actionId, f.askedBy(null, { fromAnotherPerson: true })), `${actionId}: an Embed's visitor`).toBe(UNKNOWN);
                expect(await f.read(actionId, f.askedBy(f.guest)), `${actionId}: the guest's turn`).toBe(UNKNOWN);
            }
            // What the owner can't read stays closed and unnamed in the owner's own turn too.
            const foreign = await db.session.create({ data: { accountId: f.guest, tag: crypto.randomUUID(), encryptionMode,
                metadata: encryptionMode === 'plain' ? '{}' : 'ciphertext' } });
            for (const sessionId of [foreign.id, 'c' + crypto.randomUUID().replaceAll('-', '').slice(0, 24)]) {
                expect(await f.read('session.transcript.get', f.askedBy(f.owner), sessionId)).toBe(UNKNOWN);
            }
        } finally { await f.app.close(); }
    });

    it('reads as the owner in a Session with a public link, also on a computer somebody shared with them', async () => {
        const f = await fixture('plain', 'guest');
        try {
            await f.share();
            await db.publicSessionShare.create({ data: { sessionId: f.calling.id, tokenHash: tweetnacl.randomBytes(32), createdByUserId: f.owner } });
            const quote = await f.discuss({ kind: 'session', sessionId: f.privateSession.id, messageId: f.message.id },
                { content: { t: 'plain', v: { v: 1, parts: [{ t: 'text', text: f.text }] } } });
            expect(await f.shows(quote, f.askedBy(f.owner))).toBe(true);
            expect(await f.shows(quote, f.askedBy(f.guest))).toBe(false);
        } finally { await f.app.close(); }
    });

    it('opens a Discussion\u2019s quotes of a chat and of a document by the same rule', async () => {
        const f = await fixture('plain');
        try {
            const created = await createArtifact({ actorUserId: f.owner, artifactId: crypto.randomUUID(),
                header: decodeBase64(encodePlainArtifactStoredContent({ title: 'Source', kind: 'markdown' })),
                body: decodeBase64(encodePlainArtifactStoredContent({ body: 'again / again!' })),
                dataEncryptionKey: decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER) });
            if (!created.ok) throw new Error(created.error);
            const doc = { ref: { kind: 'doc' as const, artifactId: created.artifact.id, serverId: f.homeId },
                revision: { headerVersion: created.artifact.headerVersion, bodyVersion: created.artifact.bodyVersion } };
            const content = { v: 1, parts: [{ t: 'text', text: f.text }] };
            const quotes = {
                chat: await f.discuss({ kind: 'session', sessionId: f.privateSession.id, messageId: f.message.id }, { content: { t: 'plain', v: content } }),
                document: await f.discuss({ kind: 'doc', doc }, { replyTarget: { kind: 'doc_passage', doc }, content: { t: 'plain', v: { kind: 'doc_passage_comment',
                    passage: { ...doc, range: { start: 8, end: 13 }, quote: 'again', prefix: 'again / ', suffix: '!' }, content } } }),
            };
            await f.share();
            for (const [kind, id] of Object.entries(quotes)) {
                expect(await f.shows(id, f.askedBy(f.owner)), `${kind}: the owner's turn`).toBe(true);
                expect(await f.shows(id, f.askedBy(f.guest)), `${kind}: the guest's turn`).toBe(false);
            }
        } finally { await f.app.close(); }
    });
});
