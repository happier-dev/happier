import { expect, it } from 'vitest';
import { deriveSessionRecordAssociationKeyV1, SESSION_RECORD_HISTORY_PATH_V1 } from '@happier-dev/protocol/sessions/listing/recordHistory';
import { deriveAccountMachineKeyFromRecoverySecret } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { ACCOUNT_RECOVERY_HISTORY_PATH_V1 } from '@happier-dev/protocol/auth/accountRecoveryRotation';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { computeCanonicalDomainSeparatedKeyedDigest } from '@happier-dev/protocol/crypto/canonicalDigest';

import { createRotatedRecoveryAccountFixture } from '@/dev/testkit/fixtures/rotatedRecoveryAccount';
import { createLegacyAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createServedHomeAccountToken, serveAccountHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { initializeRealAppRuntimeForTests } from '@/dev/testkit/harness/realAppRuntimeHarness';
import { loadRecordSessionHistory, resolveSessionRecordAssociationKey } from './recordHistory';
import { encodeBase64 } from '@/encryption/base64';

await initializeRealAppRuntimeForTests();

it('pages record history through the record Home and refuses changed Accounts before requesting history', async () => {
    const historyRow = { sessionId: 'session-record', createdAt: 123 };
    const record = { kind: 'workflow', id: 'existing-record' };
    const homes = await serveAccountHomes({
        homes: [
            { key: 'record', serverUrl: 'https://record-history-home.test', accountId: 'record-account' },
            { key: 'focused', serverUrl: 'https://record-history-focused.test', accountId: 'focused-account' },
        ],
        route: request => request.path === SESSION_RECORD_HISTORY_PATH_V1
            ? Response.json({ sessions: [historyRow], nextCursor: null })
            : undefined,
    });
    try {
        const serverId = homes.homes.record!.id;
        const scope = { serverId, accountId: 'record-account' };
        const cursor = { sessionId: 'session-before', createdAt: 200 };
        await expect(loadRecordSessionHistory({ scope, record, cursor })).resolves.toEqual({
            sessions: [{ ...historyRow, serverId }], nextCursor: null,
        });
        await homes.switchAccount('record', 'replacement-account');
        await expect(loadRecordSessionHistory({ scope, record })).rejects.toThrow();
        const requests = homes.httpRequests.filter(request => request.path === SESSION_RECORD_HISTORY_PATH_V1);
        expect(requests.map(({ home, accountId, body }) => ({ home, accountId, body }))).toEqual([{
            home: 'record', accountId: 'record-account',
            body: { associationKey: deriveSessionRecordAssociationKeyV1({ accountId: scope.accountId, record }), cursor },
        }]);
    } finally {
        await homes.dispose();
    }
});

it('uses the admitted record Account content key so a Home cannot derive the link from public record coordinates', async () => {
    const secret = new Uint8Array(32).fill(13);
    const accountId = 'record-e2ee-account';
    const record = { kind: 'workflow', id: 'existing-record' };
    const homes = await serveAccountHomes({
        homes: [
            { key: 'record', serverUrl: 'https://record-private-home.test', accountId, accountMode: 'e2ee',
                credentials: { token: createServedHomeAccountToken(accountId, true), secret: encodeBase64(secret, 'base64url') },
                encryptionCurrentness: () => createLegacyAccountEncryptionCurrentnessFixture({ secret }) },
            { key: 'focused', serverUrl: 'https://record-private-focused.test', accountId: 'other-account' },
        ],
        route: request => request.path === SESSION_RECORD_HISTORY_PATH_V1
            ? Response.json({ sessions: [], nextCursor: null })
            : undefined,
    });
    try {
        const scope = { serverId: homes.homes.record!.id, accountId };
        await loadRecordSessionHistory({ scope, record });
        const requests = homes.httpRequests.filter(request => request.path === SESSION_RECORD_HISTORY_PATH_V1);
        const digest = computeCanonicalDomainSeparatedKeyedDigest(
            deriveAccountMachineKeyFromRecoverySecret(secret), 'happier.session.record-association.v1',
            [accountId, record.kind, record.id],
        );
        expect(requests.map(({ body }) => body)).toEqual([{
            associationKey: `e2ee:${Buffer.from(digest, 'base64url').toString('hex')}`,
        }]);
    } finally {
        await homes.dispose();
    }
});

it('loads and starts linked Side Chats from a device paired after Account key rotation', async () => {
    const homeId = 'srv_record-history-after-rotation';
    const accountId = 'record-after-rotation';
    const record = { kind: 'workflow', id: 'existing-record' };
    const previousSecret = new Uint8Array(32).fill(17);
    const currentSecret = new Uint8Array(32).fill(18);
    const rotated = await createRotatedRecoveryAccountFixture({ homeId, accountId, previousSecret, currentSecret });
    const associationKey = deriveSessionRecordAssociationKeyV1({
        accountId, record, accountContentKey: deriveAccountMachineKeyFromRecoverySecret(previousSecret),
    });
    const historyRow = { sessionId: 'side-chat-from-before-rotation', createdAt: 123 };
    const homes = await serveAccountHomes({
        homes: [
            { key: 'record', serverUrl: 'https://record-after-rotation.test', serverIdentityId: homeId, accountId,
                accountMode: 'e2ee', encryptionCurrentness: () => rotated.currentness,
                credentials: { token: createServedHomeAccountToken(accountId, true), rotatedContent: {
                    contentRoot: encodeBase64(deriveAccountContentRootV2(currentSecret)), recoveryLocator: encodeBase64(rotated.locator),
                } } },
            { key: 'focused', serverUrl: 'https://record-after-rotation-focused.test', accountId: 'other-account' },
        ],
        route: request => {
            if (request.path === ACCOUNT_RECOVERY_HISTORY_PATH_V1) return Response.json(rotated.historyResponse);
            if (request.path === SESSION_RECORD_HISTORY_PATH_V1) return Response.json({
                sessions: (request.body as { associationKey: string }).associationKey === associationKey ? [historyRow] : [],
                nextCursor: null,
            });
            return undefined;
        },
    });
    try {
        const serverId = homes.homes.record!.id;
        const scope = { serverId, accountId };
        await expect.soft(loadRecordSessionHistory({ scope, record })).resolves.toEqual({
            sessions: [{ ...historyRow, serverId }], nextCursor: null,
        });
        await expect.soft(resolveSessionRecordAssociationKey({ scope, record })).resolves.toBe(associationKey);
    } finally {
        await homes.dispose();
    }
});
