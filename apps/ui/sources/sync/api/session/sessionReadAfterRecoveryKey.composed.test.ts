import tweetnacl from 'tweetnacl';
import { expect, it, vi } from 'vitest';
import { ACCOUNT_RECOVERY_HISTORY_PATH_V1 } from '@happier-dev/protocol/auth/accountRecoveryRotation';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';

import { createRotatedRecoveryAccountFixture } from '@/dev/testkit/fixtures/rotatedRecoveryAccount';
import { createSessionAccessFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createServedHomeAccountToken, serveAccountHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { encodeBase64 } from '@/encryption/base64';
import { Encryption } from '@/sync/encryption/encryption';
import { runWithServerRequestAuthorityForServerAccountScope } from '@/sync/runtime/orchestration/serverScopedRpc/createServerRequestWithServerScope';
import { readSessionSnapshotForAuthority, readSessionSnapshotsForAuthority } from '@/sync/runtime/orchestration/serverScopedRpc/readSessionSnapshotForAuthority';
import { readBulkSessionAuthoringSnapshots } from '@/components/sessions/authoring/bulk/bulkSessionAuthoringHydration';
import { readPendingNavigationDetails } from '@/sync/ops/sessionPendingNavigationDetails';
import { readSessionTranscriptForAction } from './sessionTranscriptActions';

vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
installDisconnectedServerSocketBoundary();

// 0.2 gave a Session no key of its own on a recovery-key Account; later Sessions carry one.
it.each(['its own key', 'no key of its own'] as const)('reads a Session with %s from before a new recovery key, one history read per page', async kind => {
    const homeId = `srv_01jbr9mpvxt8a3h4nq6y7k5w${kind === 'its own key' ? '2z' : '3z'}`;
    const serverUrl = `https://read-after-recovery-${kind === 'its own key' ? 'keyed' : 'keyless'}.test`;
    const accountId = 'alice';
    const sessionId = 'before-new-key';
    const previousSecret = new Uint8Array(32).fill(61);
    const currentSecret = new Uint8Array(32).fill(62);
    const rotated = await createRotatedRecoveryAccountFixture({ homeId, accountId, previousSecret, currentSecret });

    const dataKey = kind === 'its own key' ? tweetnacl.randomBytes(32) : null;
    const before = await Encryption.create(previousSecret);
    await before.initializeSessions(new Map([[sessionId, dataKey]]));
    const writer = before.getSessionEncryption(sessionId)!;
    const messages = await Promise.all(['First question', 'Second question'].map(async (text, index) => ({
        id: `message-${index + 1}`, seq: index + 1, localId: null, messageRole: 'user' as const, createdAt: index + 1,
        content: { t: 'encrypted' as const, c: await writer.encryptRawRecord({ role: 'user', content: { type: 'text', text } }) },
    })));
    const { role: _role, ...access } = createSessionAccessFixture('owner');
    const session = { id: sessionId, createdAt: 1, updatedAt: 1, seq: 2, active: false, activeAt: 0, encryptionMode: 'e2ee',
        dataEncryptionKey: dataKey && encodeBase64(sealEncryptedDataKeyEnvelopeV1({ suite: 'self', purpose: 'session', dataKey,
            contentRoot: deriveAccountContentRootV2(previousSecret), randomBytes: tweetnacl.randomBytes })),
        metadataLayoutVersion: 0, share: null, metadataVersion: 1, metadata: await writer.encryptMetadata({ path: '/old', host: 'old-computer' }),
        agentStateVersion: 0, agentState: null, effectiveAccess: { v: 1, ...access, sources: [] } };
    before.retireAccountMaterial();

    let historyReads = 0;
    const served = await serveAccountHomes({ homes: [{ key: 'home', serverUrl, serverIdentityId: homeId, accountId, accountMode: 'e2ee',
        encryptionCurrentness: () => rotated.currentness,
        credentials: { token: createServedHomeAccountToken(accountId), secret: encodeBase64(currentSecret, 'base64url'),
            recoveryLocator: rotated.recoveryLocator, legacyContentKey: rotated.legacyContentKey } }],
        route: request => {
            const path = request.path.split('?')[0];
            if (path === ACCOUNT_RECOVERY_HISTORY_PATH_V1) { historyReads += 1; return Response.json(rotated.historyResponse); }
            if (path === `/v2/sessions/${sessionId}`) return Response.json({ session });
            if (path === `/v1/sessions/${sessionId}/messages`) {
                return Response.json({ messages, hasMore: false, nextBeforeSeq: null, nextAfterSeq: null });
            }
            return undefined;
        } });
    try {
        const serverId = served.homes.home!.id;
        const scope = { serverId, accountId };
        // A sweep over many Sessions names none of them, so it leaves the history alone.
        await runWithServerRequestAuthorityForServerAccountScope({ scope, activeRequest: async () => { throw new Error('Expected the captured Account'); } },
            async authority => { await readSessionSnapshotsForAuthority({ authority, sessionIds: [sessionId], includeTurns: false }); });
        expect(historyReads).toBe(0);

        const result = await readSessionTranscriptForAction({ context: { surface: 'ui' }, sessionId }, scope);
        expect(result).toMatchObject({ ok: true, items: [{ text: 'First question' }, { text: 'Second question' }] });
        // One for the Session, and for a Session without a key one more for the page, never one per message.
        expect(historyReads).toBeLessThanOrEqual(2);

        const { session: read } = await runWithServerRequestAuthorityForServerAccountScope({ scope,
            activeRequest: async () => { throw new Error('Expected the captured Account'); } },
            authority => readSessionSnapshotForAuthority({ authority, sessionId, includeTurns: false }));
        expect(read.metadata).toMatchObject({ path: '/old', host: 'old-computer' });

        // Sessions a person selected, and one whose open request they look at, are named as well.
        const [selected] = [...(await readBulkSessionAuthoringSnapshots([{ serverId, sessionId }])).values()];
        expect(selected?.session?.metadata).toMatchObject({ path: '/old' });
        expect(await readPendingNavigationDetails({ serverId, sessionId }, scope)).toMatchObject({ kind: 'available',
            messages: [{ text: 'First question' }, { text: 'Second question' }] });
    } finally {
        await served.dispose();
    }
});
