import { expect, it } from 'vitest';
import { deriveSessionRecordAssociationKeyV1, SESSION_RECORD_HISTORY_PATH_V1 } from '@happier-dev/protocol/sessions/listing/recordHistory';
import { deriveAccountMachineKeyFromRecoverySecret } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { computeCanonicalDomainSeparatedKeyedDigest } from '@happier-dev/protocol/crypto/canonicalDigest';

import { createLegacyAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createServedHomeAccountToken, serveAccountHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { initializeRealAppRuntimeForTests } from '@/dev/testkit/harness/realAppRuntimeHarness';
import { loadRecordSessionHistory } from './recordHistory';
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
