import tweetnacl from 'tweetnacl';
import { expect, it, vi } from 'vitest';
import { ACCOUNT_RECOVERY_HISTORY_PATH_V1 } from '@happier-dev/protocol/auth/accountRecoveryRotation';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { openEncryptedDataKeyEnvelopeV1, sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { readEncryptedDataKeyEnvelopeV1Base64Tag } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1';
import { deriveAccountContentRootV2, deriveAccountXWingSeedV1 } from '@happier-dev/protocol/crypto/keyDerivation';
import { createXWingDraft11Recipient, loadXWingDraft11 } from '@happier-dev/protocol/crypto/xWingDraft11';
import { PatchMembershipSessionDataKeyEnvelopesV1Schema } from '@happier-dev/protocol/sessions/encryption/membershipSessionDataKeyEnvelopes';
import { PatchSessionDataKeyEnvelopeRequestV1Schema } from '@happier-dev/protocol/sessions/encryption/sessionDataKeyEnvelopes';
import { SessionSharedMetadataV1Schema } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { SessionReadBatchRequestV1Schema } from '@happier-dev/protocol/sessions/read/sessionReadBatchV1';
import { nameSessionInOwnerMetadataV1, sealSessionOwnerMetadataEnvelopeV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataEnvelopesV1';
import { createRotatedRecoveryAccountFixture } from '@/dev/testkit/fixtures/rotatedRecoveryAccount';
import { createPlainSessionCurrentProjectionRecordFixture, createSessionAccessFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { makeSignedAccountResourceRecipient } from '@/dev/testkit/harness/accountResourceRecipient';
import { createServedHomeAccountToken, serveAccountHomes, type ServedHomeRequest } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { decodeBase64, encodeBase64 } from '@/encryption/base64';
import { prepareMembershipHistoryEnvelopesForScope } from '@/sync/api/teams/membershipSessionDataKeyEnvelopesApi';
import { AES256Encryption } from '@/sync/encryption/encryptor';
import { runWithServerRequestAuthorityForServerAccountScope } from '@/sync/runtime/orchestration/serverScopedRpc/createServerRequestWithServerScope';
import { executeSessionAccessHttpAction } from './sessionAccessApi';
import { readOwnSessionKeysOnMachine } from './sessionDataKeyEnvelopesApi';

vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
installDisconnectedServerSocketBoundary();

const accountId = 'owner';
const teamId = 'team-1';
const recipientAccountId = 'recipient';
const target = { kind: 'team', teamMembershipId: 'membership-1' } as const;
const historyPath = '/v2/teams/team-1/members/membership-1/sessions/data-key/envelopes';
const previousSecret = new Uint8Array(32).fill(61);
const currentSecret = new Uint8Array(32).fill(62);
const previousRoot = deriveAccountContentRootV2(previousSecret);
const currentRoot = deriveAccountContentRootV2(currentSecret);
const { randomBytes } = tweetnacl;

async function sessionFixture(
    id: string,
    kind: 'authored' | 'received' | 'non-authored' | 'current' | 'invalid binding' | 'cold',
    machineId?: string,
) {
    const key = randomBytes(32);
    const cipher = new AES256Encryption(key);
    const plain = createPlainSessionCurrentProjectionRecordFixture({ id, active: false });
    if (plain.ownerMetadata?.t !== 'plain') throw new Error('Expected owner fixture');
    const received = kind === 'received';
    let dataEncryptionKey: string;
    if (received || kind === 'non-authored') {
        const previousRecipient = await createXWingDraft11Recipient(deriveAccountXWingSeedV1(previousRoot));
        dataEncryptionKey = encodeBase64(sealEncryptedDataKeyEnvelopeV1({
            suite: 'other', purpose: 'session', dataKey: key, recipientPublicKey: previousRecipient.publicKey,
            kem: await loadXWingDraft11(), randomBytes,
        }));
    } else {
        dataEncryptionKey = encodeBase64(sealEncryptedDataKeyEnvelopeV1({
            suite: 'self', purpose: 'session', dataKey: key,
            contentRoot: kind === 'current' ? currentRoot : previousRoot, randomBytes,
        }));
    }
    const { level, capabilities } = createSessionAccessFixture(received ? 'admin' : 'owner');
    const { ownerMetadata, ...base } = plain;
    const row = {
        ...base,
        encryptionMode: 'e2ee' as const,
        effectiveAccess: { v: 1 as const, level, capabilities, sources: received ? [] : [{ kind: 'owner' as const }] },
        share: received ? { accessLevel: 'admin' as const, canApprovePermissions: false } : null,
        dataEncryptionKey,
        metadata: encodeBase64((await cipher.encrypt([{ v: 1,
            teamShareStatementV1: { v: 1, teamIds: [teamId], accountIds: [recipientAccountId] } }]))[0]!),
        ...(received ? {} : { ownerMetadata: sealSessionOwnerMetadataEnvelopeV1({
            writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 }),
            material: { type: 'contentRoot', contentRoot: kind === 'cold' ? previousRoot : currentRoot },
            ownerMetadata: { ...ownerMetadata.v, ...(machineId ? { workspace: { ...ownerMetadata.v.workspace, machineId } } : {}),
                ...nameSessionInOwnerMetadataV1(id, kind === 'invalid binding' ? randomBytes(32) : key) },
            randomBytes,
        }) }),
    };
    return { row, cipher, key };
}

async function serveRotation(route: (request: ServedHomeRequest) => Response | undefined) {
    const homeId = `srv_${crypto.randomUUID()}`;
    const rotation = await createRotatedRecoveryAccountFixture({ homeId, accountId, previousSecret, currentSecret });
    const recipient = await makeSignedAccountResourceRecipient({ homeId, accountId: recipientAccountId,
        recoverySecret: new Uint8Array(32).fill(63) });
    const served = await serveAccountHomes({
        homes: [{ key: 'home', serverUrl: `https://${homeId.replace('_', '-')}.test`, serverIdentityId: homeId,
            accountId, accountMode: 'e2ee', encryptionCurrentness: () => ({
                ...rotation.currentness, accountScopedWriteV2At: 1, recipientEnvelopeReadiness: { status: 'available' },
                signedXWingRecipient: { binding: rotation.historyResponse.binding, possessionSignature: rotation.historyResponse.possessionSignature },
            }),
            credentials: { token: createServedHomeAccountToken(accountId), secret: encodeBase64(currentSecret, 'base64url'),
                recoveryLocator: rotation.recoveryLocator, legacyContentKey: rotation.legacyContentKey } }],
        route(request) {
            if (request.path === ACCOUNT_RECOVERY_HISTORY_PATH_V1) return Response.json(rotation.historyResponse);
            if (request.path === historyPath && request.method === 'GET') {
                const response = route(request);
                if (response) return response.json().then(page => Response.json({ ...page, currentRecipient: recipient.projection }));
            }
            return route(request);
        },
    });
    return { ...served, scope: { serverId: served.homes.home!.id, accountId }, recipient };
}

it.each(['account', 'team', 'primary Team', 'unavailable renewal'] as const)('settles withdrawal after recovery-key replacement (%s)', async kind => {
    const { row, cipher } = await sessionFixture('before-replacement', kind === 'team' ? 'non-authored' : 'authored');
    const sessionPath = `/v2/sessions/${row.id}`;
    const subject = kind === 'team' ? { kind: 'team', teamId } : { kind: 'account', accountId: recipientAccountId };
    const writes: string[] = [];
    let newMetadata: string | undefined;
    let persistedEnvelope = row.dataEncryptionKey;
    const served = await serveRotation(request => {
        if (request.path === sessionPath && request.method === 'GET') {
            return Response.json({ session: { ...row, dataEncryptionKey: persistedEnvelope } });
        }
        if (request.path === sessionPath && request.method === 'PATCH') {
            writes.push('statement');
            newMetadata = (request.body as { sharedMetadata: { ciphertext: string } }).sharedMetadata.ciphertext;
            return Response.json({ success: true, metadataLayoutVersion: 1, sharedMetadata: { version: 2 }, agentState: { version: 1 } });
        }
        if (request.path === `${sessionPath}/data-key/envelopes` && request.method === 'PATCH') {
            writes.push('renewal');
            if (kind === 'unavailable renewal') return Response.json({ error: 'session_not_found' }, { status: 404 });
            const patch = PatchSessionDataKeyEnvelopeRequestV1Schema.parse(request.body);
            expect(patch.expectedOwnerDataEncryptionKey).toBe(row.dataEncryptionKey);
            persistedEnvelope = patch.entries[0]!.encryptedDataKey;
            expect(readEncryptedDataKeyEnvelopeV1Base64Tag(persistedEnvelope))
                .toBe(readEncryptedDataKeyEnvelopeV1Base64Tag(row.dataEncryptionKey));
            return Response.json({ appliedCount: 1 });
        }
        if (request.path === '/v2/sessions/access-grants/remove' || request.path === '/v2/sessions/access-context/set') {
            writes.push('withdrawal');
            return Response.json(kind === 'primary Team' ? { changed: true, primaryTeamId: null } : { changed: true, subject });
        }
        if (request.path === '/v2/sessions/access-grants/list') return Response.json({
            visibility: 'complete',
            owner: { kind: 'account', accountId, firstName: 'Owner', lastName: null, username: 'owner', avatarUrl: null },
            primaryTeamId: null, grants: [], effectiveAccess: row.effectiveAccess,
        });
        return undefined;
    });
    try {
        const onShareStatementWithdrawalFailed = vi.fn();
        const result = await executeSessionAccessHttpAction({
            scope: served.scope, availability: 'available', onShareStatementWithdrawalFailed,
            ...(kind === 'primary Team'
                ? { actionId: 'session.access.context.set', input: { sessionId: row.id, primaryTeamId: null } }
                : { actionId: 'session.access.grant.remove', input: { sessionId: row.id, subject } }),
        });
        expect(result).toMatchObject({ changed: true });
        if (kind === 'unavailable renewal') {
            expect(writes).toEqual(['withdrawal', 'renewal']);
            expect(onShareStatementWithdrawalFailed).toHaveBeenCalledWith(expect.objectContaining({ code: 'session_not_found' }));
        } else {
            expect(writes).toEqual(['withdrawal', 'renewal', 'statement']);
            expect(onShareStatementWithdrawalFailed).not.toHaveBeenCalled();
            const [opened] = await cipher.decrypt([decodeBase64(newMetadata!)]);
            const statement = SessionSharedMetadataV1Schema.parse(opened).teamShareStatementV1;
            expect(statement?.teamIds ?? []).toEqual(kind === 'account' ? [teamId] : []);
            expect(statement?.accountIds ?? []).toEqual(kind === 'account' ? [] : [recipientAccountId]);
        }
    } finally {
        await served.dispose();
    }
}, 180_000);

it('prepares history only from the current or renewable own copy after recovery-key replacement', async () => {
    const sessions = await Promise.all([
        sessionFixture('own-older', 'authored'),
        sessionFixture('own-current', 'current'),
        sessionFixture('someone-elses', 'received'),
        sessionFixture('invalid-binding', 'invalid binding'),
    ]);
    const delivered = new Map<string, string>();
    const served = await serveRotation(request => {
        if (request.path === historyPath && request.method === 'GET') return Response.json({
            status: 'ready', recipientAccountId, contentKey: { status: 'unavailable', reason: 'encryption_setup_required' },
            items: sessions.filter(({ row }) => !delivered.has(row.id)).map(({ row }) => ({
                sessionId: row.id, metadata: row.metadata, metadataLayoutVersion: row.metadataLayoutVersion,
                callerDataKeyEnvelope: row.dataEncryptionKey })),
            nextCursor: null, exceptions: null,
        });
        if (request.path === historyPath && request.method === 'PATCH') {
            const { entries } = PatchMembershipSessionDataKeyEnvelopesV1Schema.parse(request.body);
            for (const entry of entries) delivered.set(entry.sessionId, entry.encryptedDataKey);
            return Response.json({ appliedCount: entries.length });
        }
        const session = sessions.find(({ row }) => request.path === `/v2/sessions/${row.id}`);
        if (session) return Response.json({ session: session.row });
        if (request.path.startsWith('/v2/sessions/') && request.path.endsWith('/data-key/envelopes') && request.method === 'PATCH') {
            return Response.json({ appliedCount: 1 });
        }
        return undefined;
    });
    try {
        const outcome = await prepareMembershipHistoryEnvelopesForScope({
            scope: served.scope, availability: 'available', address: { serverId: served.scope.serverId, teamId },
            target, recipientAccountId,
        });
        expect(outcome).toMatchObject({ status: 'incomplete', preparedCount: 2 });
        expect(outcome.repairRequiredSessions.map(address => address.sessionId)).toEqual(['someone-elses', 'invalid-binding']);
        expect([...delivered.keys()]).toEqual(['own-older', 'own-current']);
        const recipient = await createXWingDraft11Recipient(served.recipient.xWingSeed);
        const kem = await loadXWingDraft11();
        for (const { row, key } of sessions.slice(0, 2)) {
            expect(await openEncryptedDataKeyEnvelopeV1({ envelope: decodeBase64(delivered.get(row.id)!),
                recipient, kem, purpose: 'session' })).toEqual(key);
        }
        expect(served.httpRequests.filter(request => request.path === '/v2/sessions/read-batch')
            .map(request => SessionReadBatchRequestV1Schema.parse(request.body).sessionIds))
            .toEqual([['own-older', 'someone-elses', 'invalid-binding']]);
        expect(served.requests.filter(request => request.path === '/v2/sessions/own-current')).toEqual([]);
        expect(served.requests.filter(request => request.path === '/v2/sessions/someone-elses/data-key/envelopes')).toEqual([]);
    } finally {
        await served.dispose();
    }
}, 180_000);

it('hands on cold and current named Session keys only for their own Machine after recovery-key replacement', async () => {
    const current = await sessionFixture('current', 'current', 'machine-a');
    const cold = await sessionFixture('cold', 'cold', 'machine-a');
    const elsewhere = await sessionFixture('elsewhere', 'current', 'machine-b');
    const shared = await sessionFixture('shared', 'received');
    const rows = new Map([current, cold, elsewhere, shared].map(({ row }) => [row.id, row]));
    rows.set('without-key', { ...current.row, id: 'without-key', dataEncryptionKey: '' });
    const served = await serveRotation(request => {
        for (const [id, row] of rows) {
            const path = `/v2/sessions/${id}`;
            if (request.path === path && request.method === 'GET') return Response.json({ session: row });
            if (request.path === `${path}/data-key/envelopes` && request.method === 'PATCH') {
                const patch = PatchSessionDataKeyEnvelopeRequestV1Schema.parse(request.body);
                expect(patch.expectedOwnerDataEncryptionKey).toBe(row.dataEncryptionKey);
                expect(patch.entries.map(entry => entry.recipientAccountId)).toEqual([accountId]);
                rows.set(id, { ...row, dataEncryptionKey: patch.entries[0]!.encryptedDataKey });
                return Response.json({ appliedCount: 1 });
            }
        }
        return undefined;
    });
    try {
        const keys = await runWithServerRequestAuthorityForServerAccountScope({
            scope: served.scope, activeRequest: async () => { throw new Error('Expected the captured Account'); },
        }, authority => readOwnSessionKeysOnMachine({ authority, sessionIds: [...rows.keys()], machineId: 'machine-a', assertCurrent: () => {} }));
        expect(keys.map(entry => entry.sessionId)).toEqual([current.row.id, cold.row.id]);
        expect(tweetnacl.verify(keys[0]!.dataKey, current.key)).toBe(true);
        expect(tweetnacl.verify(keys[1]!.dataKey, cold.key)).toBe(true);
        const copy = decodeBase64(rows.get(cold.row.id)!.dataEncryptionKey);
        const opened = openEncryptedDataKeyEnvelopeV1({ envelope: copy, purpose: 'session', contentRoot: currentRoot });
        expect(opened !== null && tweetnacl.verify(opened, cold.key)).toBe(true);
    } finally {
        await served.dispose();
    }
}, 180_000);
