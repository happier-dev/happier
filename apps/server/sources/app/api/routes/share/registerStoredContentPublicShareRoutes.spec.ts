import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { createPublicShareMessagesAccessToken } from './publicShareMessageAccessGrant';
import { deriveSessionSystemRecordAddressKeys } from '@/app/session/systemRecords/sessionSystemRecordAddressKeys';
import { encodeSessionSystemRecordRevision } from '@/app/session/systemRecords/sessionSystemRecordRevision';
import * as privacyKit from 'privacy-kit';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent, sealSessionDataKeyBundleV0, sealPublicShareDataKeyV1 } from '@happier-dev/protocol';
import { createDbMocks, createDbTransactionMock, installDbModuleMock, inTxPostgresControlStatementMock } from '../../testkit/dbMocks';
import { homeConfigSnapshotPostgresQueryMock } from '@/app/home/settings/homeConfigSnapshot.testkit';

// Database transport is the only substitute. Route parsing, transaction handling,
// Account mode, stored-content opening, kind policy and publication owner are real.
const mocks = createDbMocks({ artifact: ['findFirst', 'findMany'], publicSessionShare: ['findUnique', 'create', 'update'], session: ['findUnique'], sessionMessage: ['findFirst'], sessionSystemRecord: ['findFirst'], homeSettings: ['findUnique'], homeGovernancePolicy: ['findUnique'] } as const);
const transactions = createDbTransactionMock(() => ({
    ...inTxPostgresControlStatementMock, ...mocks.db,
    async $queryRawUnsafe(this: ThisParameterType<typeof homeConfigSnapshotPostgresQueryMock.$queryRawUnsafe>, query: string, id: unknown) {
        // Persistence locks return the selected fixture identity; domain admission stays real.
        if ((query === 'SELECT "id" FROM "Account" WHERE "id" = $1 FOR KEY SHARE'
            || query === 'SELECT "id" FROM "Artifact" WHERE "id" = $1 FOR NO KEY UPDATE') && typeof id === 'string') {
            return [{ id }];
        }
        return homeConfigSnapshotPostgresQueryMock.$queryRawUnsafe.call(this, query, id);
    },
}));
installDbModuleMock(() => ({ db: transactions.wrapDb({ ...mocks.db, ...homeConfigSnapshotPostgresQueryMock }) }));
// Replace the SQLite connection boundary as well as the Prisma write transport.
vi.doMock('@/storage/prisma', async importOriginal => ({
    ...await importOriginal<typeof import('@/storage/prisma')>(),
    withSqliteReadSnapshot: transactions.readSnapshot,
}));
const { withAuthenticatedTestApp } = await import('../../testkit/sqliteFastify');
const { registerStoredContentPublicShareRoutes } = await import('./registerStoredContentPublicShareRoutes');
const { storePlainArtifactDbBytes } = await import('@/app/artifacts/artifactStoredContent');
const { initEncrypt } = await import('@/modules/encrypt');

describe('Artifact public-share kind admission through the HTTP owner', () => {
    const artifactId = '11111111-1111-4111-8111-111111111111';
    const lookupId = '22222222-2222-4222-8222-222222222222';
    const share = { id: '33333333-3333-4333-8333-333333333333', sessionId: null, artifactId,
        tokenHash: createHash('sha256').update(lookupId).digest(), encryptedDataKey: null,
        keyDerivation: 'fragment_v1', expiresAt: null, maxUses: null, useCount: 0, isConsentRequired: false,
        createdAt: new Date(1), updatedAt: new Date(1), createdByUserId: 'owner' };
    beforeEach(() => {
        mocks.reset();
        mocks.db.artifact.findMany.mockResolvedValue([{ id: artifactId, kind: null, accountId: 'owner',
            account: { encryptionMode: 'plain' }, accountGrants: [], teamGrants: [], groupGrants: [] }]);
        mocks.db.homeSettings.findUnique.mockResolvedValue(null);
        mocks.db.homeGovernancePolicy.findUnique.mockResolvedValue(null);
        mocks.db.publicSessionShare.findUnique.mockResolvedValue(share);
        vi.stubEnv('HAPPIER_PUBLIC_SERVER_URL', 'https://home.example.test');
        vi.stubEnv('HAPPIER_FEATURE_LOCAL_SERVICES_PREVIEW__HOST_ORIGIN_DOMAIN', 'preview.example.test');
        vi.stubEnv('HAPPIER_FEATURE_LOCAL_SERVICES_PUBLIC_PREVIEW__ALLOW_TEST_RATE_LIMIT_CHECKER', '1');
    });
    afterEach(() => vi.unstubAllEnvs());
    it.each(['widget-area-layout.v1', 'home-hub-layout.v1', 'approval_request.v1', 'text', undefined])(
        'admits the canonical Plain Account policy for %s', async kind => {
            mocks.db.artifact.findFirst.mockResolvedValue({ id: artifactId, accountId: 'owner', account: { encryptionMode: 'plain' },
                header: privacyKit.decodeBase64(encodePlainArtifactStoredContent(kind ? { kind } : {})),
                body: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ body: '{}' })),
                dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER) });
            await withAuthenticatedTestApp(registerStoredContentPublicShareRoutes, async app => {
                const response = await app.inject({ method: 'POST', url: '/v1/public-shares', headers: { 'x-test-user-id': 'owner' },
                    payload: { subject: { kind: 'artifact', id: artifactId }, lookupId, keyDerivation: 'fragment_v1' } });
                if (kind === 'text' || kind === undefined) {
                    expect(response.statusCode, response.body).toBe(200);
                    expect(response.json()).toMatchObject({ publicShare: { subject: { kind: 'artifact', id: artifactId } } });
                } else {
                    expect(response.statusCode, response.body).toBe(400);
                    expect(response.json()).toEqual({ error: 'artifact_kind_not_shareable' });
                }
                expect(mocks.db.publicSessionShare.create).not.toHaveBeenCalled();
                expect(mocks.db.publicSessionShare.update).not.toHaveBeenCalled();
            });
        });
    it('enforces the policy after opening a Plain Account header sealed at rest', async () => {
        vi.stubEnv('HANDY_MASTER_SECRET', 'fx7-kind-policy-test-secret');
        vi.stubEnv('HAPPIER_FEATURE_ENCRYPTION__PLAIN_ACCOUNT_ARTIFACTS_AT_REST', 'server_sealed');
        await initEncrypt();
        const header = storePlainArtifactDbBytes({ accountId: 'owner', artifactId, field: 'header',
            content: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ kind: 'home-hub-layout.v1' })) });
        if (!header) throw new Error('Missing sealed test header');
        expect(JSON.parse(new TextDecoder().decode(header))).toMatchObject({ t: 'sealed_v1' });
        mocks.db.artifact.findFirst.mockResolvedValue({ id: artifactId, accountId: 'owner', account: { encryptionMode: 'plain' },
            header, body: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ body: '{}' })),
            dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER) });
        await withAuthenticatedTestApp(registerStoredContentPublicShareRoutes, async app => {
            const response = await app.inject({ method: 'POST', url: '/v1/public-shares', headers: { 'x-test-user-id': 'owner' },
                payload: { subject: { kind: 'artifact', id: artifactId }, lookupId, keyDerivation: 'fragment_v1' } });
            expect(response.statusCode, response.body).toBe(400);
            expect(response.json()).toEqual({ error: 'artifact_kind_not_shareable' });
        });
    });
    it('keeps E2EE headers opaque instead of assuming a server-readable kind', async () => {
        const key = new Uint8Array(32).fill(9);
        const encryptedDataKey = privacyKit.decodeBase64(sealPublicShareDataKeyV1({ dataKey: key, secret: 'A'.repeat(43),
            randomBytes: length => new Uint8Array(length).fill(4) }));
        mocks.db.publicSessionShare.findUnique.mockResolvedValue({ ...share, encryptedDataKey });
        mocks.db.artifact.findFirst.mockResolvedValue({ id: artifactId, accountId: 'owner', account: { encryptionMode: 'e2ee' },
            header: new Uint8Array(await sealSessionDataKeyBundleV0({ kind: 'home-hub-layout.v1' }, key)),
            body: new Uint8Array(await sealSessionDataKeyBundleV0({ body: '{}' }, key)), dataEncryptionKey: new Uint8Array([31]) });
        await withAuthenticatedTestApp(registerStoredContentPublicShareRoutes, async app => {
            const response = await app.inject({ method: 'POST', url: '/v1/public-shares', headers: { 'x-test-user-id': 'owner' },
                payload: { subject: { kind: 'artifact', id: artifactId }, lookupId, keyDerivation: 'fragment_v1' } });
            expect(response.statusCode, response.body).toBe(200);
        });
    });

    it('opens only an admitted message-linked Session visual without consuming another share use', async () => {
        vi.stubEnv('HANDY_MASTER_SECRET', 'public-visual-test-secret');
        const sessionShare = { ...share, sessionId: 'session', artifactId: null, networkOff: true, useCount: 1, maxUses: 1 };
        mocks.db.publicSessionShare.findUnique.mockResolvedValue(sessionShare);
        mocks.db.session.findUnique.mockResolvedValue({ accountId: 'owner', encryptionMode: 'plain', currentStorageState: 'hosted', seq: 7 });
        mocks.db.sessionMessage.findFirst.mockResolvedValue({ id: 'message', content: { t: 'plain', v: {} }, surfaceItemReference: {
            v: 1, itemId: 'visual', itemRevision: encodeSessionSystemRecordRevision({ id: 'record', version: 1 }), sourceAddress: { serverId: 'home', sessionId: 'session' },
        } });
        const address = { ownerKind: 'host' as const, pluginId: null, namespace: 'surface', localId: 'visual' };
        mocks.db.sessionSystemRecord.findFirst.mockResolvedValue({ id: 'record', accountId: 'owner', sessionId: 'session', ...address,
            ...deriveSessionSystemRecordAddressKeys(address), kind: 'item.v1', version: 1, createdAt: new Date(1), updatedAt: new Date(1),
            content: { t: 'plain', v: { v: 1, destination: 'transcript', title: 'Published', frame: 'card', height: { mode: 'auto', fallback: 'regular' },
                source: { kind: 'declarative', document: { version: 1, root: { kind: 'text', text: 'Published visual' } } } } } });
        const token = createPublicShareMessagesAccessToken({ secret: 'public-visual-test-secret', publicShareId: share.id, sessionId: 'session', tokenHashHex: Buffer.from(share.tokenHash).toString('hex') });
        await withAuthenticatedTestApp(registerStoredContentPublicShareRoutes, async app => {
            const headers = { host: `share-${share.id}.preview.example.test`, 'x-public-share-messages-access-token': token };
            // Resolve the actual existing isolation owner, not a reconstructed hostname.
            const { resolveStoredContentPublicShareSubjectOrigin } = await import('@/app/share/storedContentPublicShareOrigin');
            headers.host = new URL(resolveStoredContentPublicShareSubjectOrigin(sessionShare)!).host;
            const response = await app.inject({ method: 'GET', url: `/v1/public-shares/${lookupId}/visual/message`, headers });
            expect(response.statusCode, response.body).toBe(200);
            expect(response.json()).toMatchObject({ messageId: 'message', networkOff: true, record: { address: { owner: 'host', namespace: 'surface', kind: 'item.v1', localId: 'visual' }, content: { t: 'plain' } } });
            expect(mocks.db.publicSessionShare.update).not.toHaveBeenCalled();
            const revision = encodeSessionSystemRecordRevision({ id: 'record', version: 1 });
            const members = ['first', 'second'].map(sourceItemId => ({ v: 1, itemId: 'visual', itemRevision: revision,
                sourceAddress: { serverId: 'origin-home', sessionId: 'parent' }, sourceItemId, sourceItemRevision: revision }));
            mocks.db.sessionMessage.findFirst.mockResolvedValue({ id: 'message', content: { t: 'plain', v: {} },
                surfaceItemReference: { v: 1, references: members } });
            const selected = await app.inject({ method: 'GET', url: `/v1/public-shares/${lookupId}/visual/message?referenceIndex=1`, headers });
            expect(selected.statusCode, selected.body).toBe(200);
            expect(selected.json().reference).toEqual(members[1]);
            expect((await app.inject({ method: 'GET', url: `/v1/public-shares/${lookupId}/visual/message?referenceIndex=2`, headers })).statusCode).toBe(404);
            expect(mocks.db.publicSessionShare.update).not.toHaveBeenCalled();
            mocks.db.sessionMessage.findFirst.mockResolvedValue(null);
            expect((await app.inject({ method: 'GET', url: `/v1/public-shares/${lookupId}/visual/other`, headers })).statusCode).toBe(404);
            expect((await app.inject({ method: 'GET', url: `/v1/public-shares/${lookupId}/visual/message`, headers: { ...headers, cookie: 'owner=secret' } })).statusCode).toBe(403);
        });
    });
});
