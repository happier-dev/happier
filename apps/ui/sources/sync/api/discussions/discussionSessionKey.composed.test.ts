import { afterEach, expect, it, vi } from 'vitest';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { deriveEd25519KeyPair } from '@happier-dev/protocol/crypto/ed25519';
import { sealEncryptedDataKeyEnvelopeV1, sealOwnResourceDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { deriveAccountContentRootV2, deriveAccountSigningSeedV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { openMachineSessionSecretGrantV1, SessionLentAccountsResponseV1Schema } from '@happier-dev/protocol/deployments/machineSessionSecretGrantV1';
import { DiscussionCreateRequestV1Schema } from '@happier-dev/protocol/discussions/api';
import { DiscussionSummaryV1Schema } from '@happier-dev/protocol/discussions/models';
import { DiscussionStoredInviteRequestV1Schema, type DiscussionSessionKeyV1 } from '@happier-dev/protocol/discussions/participants';
import { deriveDiscussionIdV1 } from '@happier-dev/protocol/discussions/sealedIdentityV1';
import { signMachineInstallationBindingV1 } from '@happier-dev/protocol/machines/identity/machineInstallationBindingV1';
import { V2SessionByIdResponseSchema } from '@happier-dev/protocol/sessions/control/contract';
import { computeSessionKeyDigestV1, createSessionOwnerMetadataV1, sealSessionOwnerMetadataEnvelopeV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataEnvelopesV1';
import { installationRecipientAnswerFixture, installationXWingSeedFixture } from '../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';

import { createPlainSessionCurrentProjectionRecordFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createSealingLegacyAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { makeSignedAccountResourceRecipient } from '@/dev/testkit/harness/accountResourceRecipient';
import { createServedHomeAccountToken, serveActionHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { getRandomBytes } from '@/platform/cryptoRandom';
import { createSessionDataKeyCipher } from '@/sync/encryption/sessionDataKeyCipher';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { createDiscussionStoredContentCodec, executeDiscussionActionInAccountContext } from './discussionActions';

let home: Awaited<ReturnType<typeof serveActionHomes>> | undefined;
afterEach(async () => { await home?.dispose(); home = undefined; vi.unstubAllGlobals(); });

let homes = 0;
const sessionId = 'their-session', discussionId = 'their-discussion', custodianAccountId = 'colleague';

/** The person's own encrypted Session on a colleague's computer, and an encrypted Discussion of theirs. */
async function setUp(change: Readonly<{
    fullAccess?: true; plainSession?: true; ownComputer?: true; otherKeys?: true; unsigned?: true; anothersSession?: true; unreachable?: true; olderSignIn?: true;
    title?: 'another Discussion' | 'before ids'; plainDiscussion?: true;
}> = {}) {
    const homeId = `srv_session_discussion_key_${++homes}`;
    const accountSecret = new Uint8Array(32).fill(17), contentRoot = deriveAccountContentRootV2(accountSecret);
    const sessionKey = new Uint8Array(32).fill(23), discussionKey = new Uint8Array(32).fill(41);
    const { publicKey } = deriveEd25519KeyPair(new Uint8Array(32).fill(7));
    const keys = installationRecipientAnswerFixture({ publicKey });
    const placement = { machineId: 'shared-machine', installationId: keys.installationId };
    const recoverySecret = new Uint8Array(32).fill(31);
    const { projection: custodianRecipient } = await makeSignedAccountResourceRecipient({ homeId, accountId: custodianAccountId, recoverySecret,
        incumbentSigningSeed: recoverySecret, pqSigningSeed: deriveAccountSigningSeedV2(recoverySecret) });
    const installationBinding = await signMachineInstallationBindingV1({ recoverySecret, randomBytes: getRandomBytes,
        accountMlDsa65Pk: custodianRecipient.signedXWingRecipient.binding.mlDsa65Pk,
        payload: { v: 1, homeId, accountId: custodianAccountId, ...placement,
            installationEd25519Pk: keys.installationPublicKey, installationXWingPk: keys.installationXWingPublicKey } });
    // The Home names another computer's keys than the colleague signed.
    const served = change.otherKeys ? installationRecipientAnswerFixture({ publicKey: deriveEd25519KeyPair(new Uint8Array(32).fill(8)).publicKey }) : keys;
    const installation = { ...served, installationId: keys.installationId, accessClass: 'full' as const, custodianRecipient,
        ...(change.unsigned ? {} : { installationBinding }) };
    const metadata = { path: '/work', host: 'fixture', machineId: placement.machineId };
    const owner = createSessionOwnerMetadataV1({ metadata });
    if (!owner.ok) throw new Error('Expected owner metadata');
    const named = change.anothersSession ? 'another-session' : sessionId;
    const plainRow = createPlainSessionCurrentProjectionRecordFixture({ id: sessionId, active: true, metadata });
    const session = V2SessionByIdResponseSchema.parse({ session: change.plainSession ? plainRow : { ...plainRow,
        encryptionMode: 'e2ee', metadata: await createSessionDataKeyCipher(sessionKey).seal({ v: 1 }),
        ownerMetadata: sealSessionOwnerMetadataEnvelopeV1({ material: { type: 'legacy', secret: accountSecret }, randomBytes: getRandomBytes,
            writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
            ownerMetadata: { ...owner.ownerMetadata, sessionId: named, sessionKeyDigest: computeSessionKeyDigestV1(named, sessionKey) } }),
        dataEncryptionKey: encodeBase64(sealEncryptedDataKeyEnvelopeV1({ suite: 'self', purpose: 'session', contentRoot, dataKey: sessionKey, randomBytes: getRandomBytes })) } });
    const codec = createDiscussionStoredContentCodec(change.plainDiscussion ? { mode: 'plain', dataKey: null, dataEncryptionKey: null } : { mode: 'e2ee', dataKey: discussionKey, dataEncryptionKey: null });
    const discussion = DiscussionSummaryV1Schema.parse({ id: discussionId, ownerAccountId: 'guest', encryptionMode: change.plainDiscussion ? 'plain' : 'e2ee', anchor: null,
        access: 'owner', keyReadiness: true, creationLocalId: 'create', dataEncryptionKey: change.plainDiscussion ? null
            : encodeBase64(await sealOwnResourceDataKeyEnvelopeV1({ purpose: 'discussion', contentRoot, dataKey: discussionKey, randomBytes: getRandomBytes })),
        titleContent: await codec.seal({ v: 1, title: 'Review', ...(change.title === 'before ids' ? {}
            : { discussionId: change.title ? 'another-discussion' : discussionId }) }),
        latestMessage: { id: 'question', localId: 'question', seq: 1, authorAccountId: 'guest', accountActor: { v: 1, accountId: 'guest', profile: null }, producerV1: null,
            createdAt: 1 }, messageSeq: 1, lastReadSeq: 1, unreadCount: 0, unreadMentionCount: 0, recentAuthorAccountIds: ['guest'], archivedAt: null,
        capabilities: { postMessages: true, rename: true, archive: true, restore: false, askAgent: true, sendToSession: true, manageAccess: true, leave: false } });
    const sent: { invites: unknown[]; creates: unknown[] } = { invites: [], creates: [] };
    const currentness = await createSealingLegacyAccountEncryptionCurrentnessFixture({ accountId: 'guest', homeId, secret: accountSecret });
    home = await serveActionHomes({
        homes: [{ key: 'a', serverUrl: `https://session-discussion-key-${homes}.test`, serverIdentityId: homeId, accountId: 'guest', accountMode: 'e2ee', encryptionCurrentness: () => currentness,
            credentials: { token: createServedHomeAccountToken('guest'), secret: Buffer.from(accountSecret).toString('base64url') } }],
        route(request) {
            if (request.path === '/v1/kv/bulk') return Response.json({ values: [] });
            if (request.path === `/v2/sessions/${sessionId}`) return Response.json(session);
            if (request.path === `/v1/sessions/${sessionId}/machine-secret-grants/lent`) return change.unreachable ? Response.json({ error: 'unavailable' }, { status: 503 })
                : change.olderSignIn ? Response.json({ ok: false, error: 'machine_unavailable' }, { status: 403 })
                : Response.json(SessionLentAccountsResponseV1Schema.parse({ lent: null, projectSelection: change.ownComputer ? null
                    : { homeId, ...placement, installation, custodianAccountId, hasProject: false, workspaceRef: null,
                        // The colleague shares an ordinary computer with Restricted access.
                        ...(change.fullAccess ? {} : { accessRestricted: true }) } }));
            if (request.path === `/v1/discussions/${discussionId}`) return Response.json({ discussion });
            if (request.path === `/v1/discussions/${discussionId}/participants/invite`) {
                sent.invites.push(request.body);
                return Response.json({ discussionId, ownerAccountId: 'guest', access: 'owner', grants: [], changed: true });
            }
            if (request.path === '/v1/discussions' && request.method === 'POST') {
                sent.creates.push(request.body);
                return Response.json({ error: 'discussion_audience_changed' }, { status: 409 });
            }
        },
    });
    const account = await captureLazyActionAccountContext(home.homes.a!.id);
    const run = (actionId: 'discussion.invite' | 'discussion.create', input: unknown, authority: 'present_user' | 'account_automation' = 'present_user') => executeDiscussionActionInAccountContext(account, 'available',
        { actionId, input, context: { surface: 'ui', authority } } as Parameters<typeof executeDiscussionActionInAccountContext>[2]);
    const open = (key: DiscussionSessionKeyV1 | undefined, id: string, sessionCipher = createSessionDataKeyCipher(sessionKey)) => key
        ? openMachineSessionSecretGrantV1({ issuer: { homeId, accountId: 'guest' }, sessionId, ...placement, installationXWingSeed: installationXWingSeedFixture(publicKey), sessionCipher,
            grant: { v: 1, kind: 'session', sessionId, machineId: key.machineId, installationId: key.installationId, sealedContent: key.sealedContent, credential: { kind: 'discussion', discussionId: id } } })
        : Promise.resolve(null);
    return { run, open, sent, placement, discussionKey, invite: (authority?: 'present_user' | 'account_automation') => run('discussion.invite', { discussionId, participant: { kind: 'session', sessionId }, answerPolicy: 'when_addressed' }, authority),
        dispose: () => account.dispose() };
}

it.each([
    { name: 'a colleague’s computer', change: {} },
    // Like the start: a colleague without encryption signs nothing. The Session's own key still closes the inner layer.
    { name: 'a computer whose keys nobody signed', change: { unsigned: true } },
] as const)("sends the Discussion's key along when the person invites their Session on $name", async ({ change }) => {
    const { invite, open, sent, placement, discussionKey, dispose } = await setUp(change);
    try {
        expect(await invite()).not.toMatchObject({ ok: false });
        const request = DiscussionStoredInviteRequestV1Schema.parse(sent.invites[0]);
        const key = 'sessionKey' in request ? request.sessionKey : undefined;
        expect(request).toMatchObject({ participant: { kind: 'session', sessionId }, answerPolicy: 'when_addressed', sessionKey: placement });
        expect(JSON.stringify(request)).not.toContain(encodeBase64(discussionKey));
        expect(await open(key, discussionId)).toEqual({ kind: 'discussion', dataKey: encodeBase64(discussionKey) });
        expect(await open(key, 'another-discussion')).toBeNull();
        expect(await open(key, discussionId, createSessionDataKeyCipher(new Uint8Array(32).fill(1)))).toBeNull();
    } finally { dispose(); }
});

it.each([
    { name: 'keys the colleague didn’t sign', change: { otherKeys: true }, errorCode: 'machine_key_changed' },
    { name: 'a Session whose own record names another one', change: { anothersSession: true }, errorCode: 'machine_key_changed' },
    { name: 'an unanswered question about the computer', change: { unreachable: true }, errorCode: 'server_unreachable' },
    { name: 'a key whose title names another Discussion', change: { title: 'another Discussion' }, errorCode: 'discussion_creation_required' },
    { name: 'a Discussion from before its title named it', change: { title: 'before ids' }, errorCode: 'discussion_creation_required' },
] as const)('invites nobody who couldn’t read: $name', async ({ change, errorCode }) => {
    const { invite, sent, dispose } = await setUp(change);
    try {
        expect(await invite()).toMatchObject({ ok: false, errorCode });
        expect(sent.invites).toEqual([]);
    } finally { dispose(); }
});

it.each([
    { name: 'a computer that holds the person’s sign-in', change: { fullAccess: true } },
    { name: 'a Session from before the person turned encryption on', change: { plainSession: true } },
    { name: 'the person’s own computer', change: { ownComputer: true } },
    { name: 'a sign-in that may hand over no key', change: { olderSignIn: true } },
    { name: 'a Discussion without encryption', change: { plainDiscussion: true } },
] as const)('sends no key for $name', async ({ change }) => {
    const { invite, sent, dispose } = await setUp(change);
    try {
        expect(await invite()).not.toMatchObject({ ok: false });
        expect(sent.invites).toHaveLength(1);
        expect(sent.invites[0]).not.toHaveProperty('sessionKey');
    } finally { dispose(); }
});

it("sends no key with an invitation that isn't the person's own press", async () => {
    const { invite, sent, dispose } = await setUp();
    try {
        expect(await invite('account_automation')).not.toMatchObject({ ok: false });
        expect(sent.invites).toHaveLength(1);
        expect(sent.invites[0]).not.toHaveProperty('sessionKey');
    } finally { dispose(); }
});

it('sends the key along when a new Discussion starts with that Session', async () => {
    const { run, open, sent, dispose } = await setUp();
    try {
        await run('discussion.create', { title: 'New', creationLocalId: 'new', participants: [{ kind: 'session', sessionId }],
            firstMessage: { content: { v: 1, parts: [{ t: 'text', text: 'Hello' }] } } });
        const [key] = DiscussionCreateRequestV1Schema.parse(sent.creates[0]).sessionKeys ?? [];
        const id = deriveDiscussionIdV1({ createdByAccountId: 'guest', creationLocalId: 'new', anchor: undefined });
        expect(key).toMatchObject({ sessionId });
        expect(await open(key, id)).toMatchObject({ kind: 'discussion' });
    } finally { dispose(); }
});
