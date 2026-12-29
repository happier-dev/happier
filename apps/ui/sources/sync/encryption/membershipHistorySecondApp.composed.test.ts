import { expect, it, vi } from 'vitest';
import tweetnacl from 'tweetnacl';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import type { V2SessionRecord } from '@happier-dev/protocol/sessions/control/contract';
import type { PatchMembershipSessionDataKeyEnvelopesV1 } from '@happier-dev/protocol/sessions/encryption/membershipSessionDataKeyEnvelopes';

import { createEncryptionFromAuthCredentials } from '@/auth/encryption/createEncryptionFromAuthCredentials';
import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import { createLegacyAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createSessionAccessFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { makeSignedAccountResourceRecipient, saveAccountResourceRecipientTestHome } from '@/dev/testkit/harness/accountResourceRecipient';
import { createCompactSessionListFetchBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { encodeBase64 } from '@/encryption/base64';
import { fetchAndApplySessionById } from '@/sync/engine/sessions/sessionById';
import { fetchAndApplySessions } from '@/sync/engine/sessions/sessionSnapshot';

import { AccountEncryptionMaterialUnavailableError } from './accountEncryptionMaterialUnavailable';
import { Encryption } from './encryption';
import { AES256Encryption } from './encryptor';
import { prepareMembershipHistorySessionDataKeyEnvelopes } from './prepareMembershipHistorySessionDataKeyEnvelopes';

const HOME_ID = 'srv_member_second_app';
const TEAM_ID = 'team-1';
const MEMBER_ID = 'member';
const memberSecret = new Uint8Array(32).fill(42);
const SESSIONS = ['started-before-joining', 'started-after-joining'] as const;

/** A Home that keeps one sealed key per Session for the member, never per App. */
async function createHome() {
    const serverId = await saveAccountResourceRecipientTestHome(HOME_ID);
    const recipient = await makeSignedAccountResourceRecipient({ homeId: HOME_ID, accountId: MEMBER_ID, recoverySecret: memberSecret });
    const admin = await Encryption.create(new Uint8Array(32).fill(7));
    const member = await Encryption.create(memberSecret);
    const keys = new Map(SESSIONS.map((id, index) => [id as string, new Uint8Array(32).fill(80 + index)]));
    keys.set('own', new Uint8Array(32).fill(90));
    keys.set('own-current', new Uint8Array(32).fill(91));
    await admin.initializeSessions(keys);
    const metadata = new Map<string, string>();
    const messages = new Map<string, Parameters<NonNullable<ReturnType<Encryption['getSessionEncryption']>>['decryptMessages']>[0]>();
    for (const [id, key] of keys) {
        const [sealed] = await new AES256Encryption(key).encrypt([{ v: 1, teamShareStatementV1: { v: 1, teamIds: [TEAM_ID] } }]);
        metadata.set(id, encodeBase64(sealed!, 'base64'));
        messages.set(id, await Promise.all([`${id}: first words`, `${id}: last words`].map(async (text, index) => ({
            id: `${id}-${index}`, seq: index + 1, localId: null, messageRole: 'user' as const, createdAt: index + 1, updatedAt: index + 1,
            content: { t: 'encrypted' as const, c: await admin.getSessionEncryption(id)!.encryptRawRecord({ role: 'user', content: { type: 'text', text } }) },
        }))));
    }
    const sealClassic = (dataKey: Uint8Array, owner: Encryption) => encodeBase64(sealEncryptedDataKeyEnvelopeV1({ purpose: 'session',
        suite: 'legacy', dataKey, recipientPublicKey: owner.contentDataKey, randomBytes: tweetnacl.randomBytes }), 'base64');
    const memberEnvelopes = new Map<string, string>([
        ['own', sealClassic(keys.get('own')!, member)],
        ['own-current', encodeBase64(sealEncryptedDataKeyEnvelopeV1({ suite: 'self', purpose: 'session', dataKey: keys.get('own-current')!,
            contentRoot: deriveAccountContentRootV2(memberSecret), randomBytes: tweetnacl.randomBytes }), 'base64')],
    ]);

    const grant = () => prepareMembershipHistorySessionDataKeyEnvelopes({
        scope: { serverId, teamId: TEAM_ID, recipientAccountId: MEMBER_ID }, encryption: admin, isHostScopeCurrent: () => true,
        transport: {
            fetchPage: async () => ({ status: 'ready', recipientAccountId: MEMBER_ID, contentKey: { status: 'unavailable', reason: 'encryption_setup_required' } as never,
                currentRecipient: recipient.projection, nextCursor: null,
                exceptions: { callerVisibleNonTransferableSessionCount: 0, callerEnvelopeRepairRequiredCount: 0 },
                items: SESSIONS.filter(id => !memberEnvelopes.has(id)).map(id => ({ sessionId: id,
                    callerDataKeyEnvelope: sealClassic(keys.get(id)!, admin), metadata: metadata.get(id)!, metadataLayoutVersion: 1 })) }),
            patchPage: async (request: PatchMembershipSessionDataKeyEnvelopesV1) => {
                for (const entry of request.entries) memberEnvelopes.set(entry.sessionId, entry.encryptedDataKey);
                return { appliedCount: request.entries.length };
            },
        },
    });
    const rows = () => ['own', 'own-current', ...SESSIONS].map((id): V2SessionRecord => {
        const { role: _role, ...access } = createSessionAccessFixture('edit');
        return { id, seq: 2, createdAt: 1, updatedAt: 1, active: true, activeAt: 1, archivedAt: null, encryptionMode: 'e2ee',
            metadata: metadata.get(id)!, metadataLayoutVersion: 1, metadataVersion: 1, agentState: null, agentStateVersion: 0,
            dataEncryptionKey: memberEnvelopes.get(id) ?? null, effectiveAccess: { v: 1, ...access, sources: [] } } as V2SessionRecord;
    });
    return { grant, rows, messages };
}

/** One App of the member: its own credentials, key runtime and key maps. */
async function createApp(home: Awaited<ReturnType<typeof createHome>>, credentials: AuthCredentials,
    encryption?: Encryption) {
    encryption ??= await createEncryptionFromAuthCredentials(credentials);
    const sessionDataKeys = new Map<string, Uint8Array>();
    const sessionDataKeyEnvelopes = new Map<string, string>();
    return {
        /** What a person reaches by opening the Session itself. */
        async open(id: string) {
            const applySessions = vi.fn();
            await fetchAndApplySessionById({ sessionId: id, credentials, encryption, sessionDataKeys, sessionDataKeyEnvelopes, applySessions,
                accountCurrentness: createLegacyAccountEncryptionCurrentnessFixture({ secret: memberSecret }), log: { log: () => {} },
                includeTurnsProjection: false, request: async () => Response.json({ session: home.rows().find(row => row.id === id) }) });
            return applySessions.mock.calls.flatMap(([sessions]) => sessions)[0]?.encryptedContentAvailability;
        },
        async load() {
            const applySessions = vi.fn();
            await fetchAndApplySessions({ credentials, encryption, sessionDataKeys, sessionDataKeyEnvelopes, applySessions,
                accountCurrentness: createLegacyAccountEncryptionCurrentnessFixture({ secret: memberSecret }), log: { log: () => {} },
                awaitSessionListHydration: true,
                request: createCompactSessionListFetchBoundary(async path => path.startsWith('/v2/sessions?')
                    ? Response.json({ sessions: home.rows(), nextCursor: null, hasNext: false }) : undefined) });
        },
        async read(id: string) {
            const opened = await encryption.getSessionEncryption(id)?.decryptMessages(home.messages.get(id)!);
            return opened?.map(message => (message?.content as { content?: { text?: string } } | null)?.content?.text ?? null) ?? 'locked';
        },
    };
}

async function memberCredentials(kind: 'recovery key' | 'linked' | 'linked without the content root'): Promise<AuthCredentials> {
    if (kind === 'recovery key') return { token: 'app', secret: encodeBase64(memberSecret, 'base64url') };
    const member = await Encryption.create(memberSecret);
    return { token: 'app', encryption: { publicKey: encodeBase64(member.contentDataKey), machineKey: encodeBase64(member.getContentPrivateKey()),
        ...(kind === 'linked' ? { contentRoot: encodeBase64(deriveAccountContentRootV2(memberSecret)) } : {}) } };
}

const bothTexts = (id: string) => [`${id}: first words`, `${id}: last words`];

it.each(['recovery key', 'linked'] as const)('opens granted Sessions on a second App (%s) that comes before the first one', async kind => {
    const home = await createHome();
    const first = await createApp(home, await memberCredentials('recovery key'));
    await first.load();
    expect(await first.read(SESSIONS[0])).toBe('locked');

    // The first App is offline from here on; the admin's App prepares the keys.
    expect(await home.grant()).toMatchObject({ status: 'complete', preparedCount: 2 });
    const second = await createApp(home, await memberCredentials(kind));
    await second.load();
    for (const id of ['own-current', ...SESSIONS]) expect(await second.read(id)).toEqual(bothTexts(id));
    expect(await first.read(SESSIONS[0])).toBe('locked');

    await first.load();
    for (const id of SESSIONS) expect(await first.read(id)).toEqual(bothTexts(id));

    const stranger = await createApp(home, { token: 'other', secret: encodeBase64(new Uint8Array(32).fill(43), 'base64url') });
    await stranger.load();
    for (const id of SESSIONS) expect(await stranger.read(id)).toBe('locked');
});

it('keeps the other Sessions readable on an App linked without the content root', async () => {
    const home = await createHome();
    const app = await createApp(home, await memberCredentials('linked without the content root'));
    await app.load();
    expect(await app.read('own')).toEqual(bothTexts('own'));

    await home.grant();
    const reopened = await createApp(home, await memberCredentials('linked without the content root'));
    await reopened.load();
    expect(await reopened.read('own')).toEqual(bothTexts('own'));
    for (const id of ['own-current', SESSIONS[0]]) {
        expect(await reopened.read(id)).toBe('locked');
        expect(await reopened.open(id)).toBe('encrypted_access_needs_repair');
    }
    expect(await reopened.open('own')).toBe('ready');
});

it('still fails the whole read when the Account key itself is unavailable', async () => {
    const home = await createHome();
    await home.grant();
    const failure = new AccountEncryptionMaterialUnavailableError('Account material could not be read');
    const app = await createApp(home, await memberCredentials('recovery key'),
        Encryption.createForRotatedAccount({ readContentRoot: () => Promise.reject(failure) }));
    await expect(app.load()).rejects.toBe(failure);
});
