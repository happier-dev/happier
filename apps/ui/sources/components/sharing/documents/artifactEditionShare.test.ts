import { afterEach, expect, it, vi } from 'vitest';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';

import { createPlainArtifactHomeFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { createArtifactEditionShare } from './artifactEditionShare';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());

const sourceId = 'retained-report';
const accountId = 'artifact-account';
const header = { title: 'Release notes', kind: 'markdown', mime: 'text/markdown' };
const privateFiling = { projectKey: 'private-project', projectSourceId: 'private-source',
    returned: { v: 1, at: 2, by: { kind: 'session', id: 'private-session' }, bodyVersion: 2 } };
const copyId = '4c0b9f1e-6d2a-4c57-9f3e-1f1d5a6b7c80';
const secondRecipient = { kind: 'account', accountId: 'second-reader' } as const;
const recipient = { kind: 'account', accountId: 'reader' } as const;
let fixture: Awaited<ReturnType<typeof createPlainArtifactHomeFixture>> | undefined;

afterEach(async () => {
    await fixture?.dispose();
    fixture = undefined;
    vi.restoreAllMocks();
});

it('copies the version once, under the title that was shown, and only gives the access that is missing when Share is pressed again', async () => {
    let refuseSecond = true;
    const home = fixture = await createPlainArtifactHomeFixture('https://edition-share.test', { handleRequest: async (path, init) => {
        if (path === `/v1/artifacts/${sourceId}/revisions/2`) return Response.json({
            bodyVersion: 2, body: encodePlainArtifactStoredContent({ body: 'Edition two' }), createdAt: 2, sizeBytes: 11,
        });
        if (refuseSecond && init?.method === 'PUT' && String(init.body).includes(secondRecipient.accountId))
            return Response.json({ error: 'artifact_access_forbidden' }, { status: 403 });
        return null;
    } });
    home.boundary.replaceStoredRow({ id: sourceId, ownerAccountId: accountId, access: 'owner', encryptionMode: 'plain',
        header: encodePlainArtifactStoredContent({ ...header, title: 'Renamed while the window was open', sourcePath: '/private/report.md',
            sessionId: 'private-session', ...privateFiling, sharing: { existing: 'private' } }),
        headerVersion: 1, body: encodePlainArtifactStoredContent({ body: 'Edition three' }), bodyVersion: 3,
        dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, seq: 3, createdAt: 1, updatedAt: 3 });
    const scope = { serverId: home.home.id, accountId };
    const share = createArtifactEditionShare({ artifactId: sourceId, bodyVersion: 2, shown: { title: header.title, header: { ...header, ...privateFiling } }, copyId, scope });
    expect(home.boundary.list().map(row => row.id)).toEqual([sourceId]);

    const intent = { recipients: [recipient, secondRecipient], signedInLink: false };
    expect(await share.share(intent)).toMatchObject({ kind: 'refused', copied: true });
    expect(home.boundary.readGrants(copyId)).toMatchObject([{ principal: recipient, accessLevel: 'view' }]);
    refuseSecond = false;
    const grants = () => home.requests.filter(request => request.method === 'PUT').length;
    const before = grants();
    expect(await share.share(intent)).toEqual({ kind: 'shared' });
    expect(grants()).toBe(before + 1);
    expect(home.boundary.list().map(row => row.id)).toEqual([sourceId, copyId]);
    expect(home.boundary.readGrants(copyId)).toHaveLength(2);
    expect(home.boundary.readGrants(sourceId)).toEqual([]);

    const opened = await createFrontDoorActionExecute()('artifact.get', { artifactId: copyId },
        { surface: 'ui', authority: 'present_user', serverId: scope.serverId, expectedAccountId: scope.accountId });
    expect(opened).toMatchObject({ ok: true, result: { artifact: { ownerAccountId: accountId, body: 'Edition two', revision: { bodyVersion: 1 } } } });
    expect(opened.ok && opened.result).toHaveProperty('artifact.header', { ...header, excerpt: 'Edition two' });
});

it.each([
    { reply: 'created' },
    { reply: 'wrong_subject' },
    { reply: 'gateway_failure' },
] as const)('makes one signed-in link to the copy, never a second one ($reply)', async ({ reply }) => {
    const targets: string[] = [];
    const home = fixture = await createPlainArtifactHomeFixture('https://edition-link.test', { handleRequest: async (path, init) => {
        if (path === `/v1/artifacts/${sourceId}/revisions/2`) return Response.json({
            bodyVersion: 2, body: encodePlainArtifactStoredContent({ body: 'Edition two' }), createdAt: 2, sizeBytes: 11,
        });
        if (path === '/v1/artifact-signed-in-links' && init?.method === 'POST') {
            const request = JSON.parse(String(init.body)) as { subject?: { kind: 'artifact'; id: string }; artifactId?: string };
            const subject = request.subject ?? { kind: 'artifact', id: request.artifactId };
            if (!subject.id) throw new Error('Expected the link to address an Artifact');
            targets.push(subject.id);
            if (reply === 'gateway_failure') return Response.json({}, { status: 502 });
            return Response.json({ publicShare: { id: 'edition-link', subject: reply === 'wrong_subject' ? { ...subject, id: sourceId } : subject,
                expiresAt: null, maxUses: null,
                useCount: 0, isConsentRequired: false, createdAt: 1, updatedAt: 1, keyDerivation: 'fragment_v1',
                audience: 'signed_in' }, viewerOrigin: 'https://public.example.test' });
        }
        return null;
    } });
    home.boundary.replaceStoredRow({ id: sourceId, ownerAccountId: accountId, access: 'owner', encryptionMode: 'plain', publicAudience: 'none',
        header: encodePlainArtifactStoredContent(header), headerVersion: 1, body: encodePlainArtifactStoredContent({ body: 'Edition three' }), bodyVersion: 3,
        dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, seq: 3, createdAt: 1, updatedAt: 3 });
    const share = createArtifactEditionShare({ artifactId: sourceId, bodyVersion: 2, shown: { title: header.title, header }, copyId, scope: { serverId: home.home.id, accountId } });
    const intent = { recipients: [], signedInLink: true };
    const result = await share.share(intent);
    if (reply !== 'created') {
        expect(result).toMatchObject({ kind: 'unknown', copied: true,
            failure: { errorCode: reply === 'wrong_subject' ? 'public_share_subject_mismatch' : 'artifact_access_failed' } });
        expect(await share.share(intent)).toEqual(result);
        expect(targets).toEqual([copyId]);
        return;
    }
    expect(result).toMatchObject({ kind: 'shared' });
    expect(new URL(result.kind === 'shared' && result.shareUrl || '').origin).toBe('https://public.example.test');
    expect(home.boundary.readPlainBody(copyId)).toBe('Edition two');
    expect(await share.share(intent)).toEqual(result);
    expect(targets).toEqual([copyId]);
});

it('copies nothing once the right to share the document was withdrawn, also after a refused first try', async () => {
    let refuseCopy = true;
    let sourceReadable = true;
    const home = fixture = await createPlainArtifactHomeFixture('https://edition-withdrawn.test', { handleRequest: async (path, init) => {
        if (path === `/v1/artifacts/${sourceId}/revisions/2`) return Response.json({
            bodyVersion: 2, body: encodePlainArtifactStoredContent({ body: 'Edition two' }), createdAt: 2, sizeBytes: 11 });
        if (!sourceReadable && path === `/v1/artifacts/${sourceId}`) return Response.json({}, { status: 404 });
        return refuseCopy && init?.method === 'POST' && path === '/v1/artifacts'
            ? Response.json({ error: 'artifact_access_forbidden' }, { status: 403 }) : null;
    } });
    home.boundary.replaceStoredRow({ id: sourceId, ownerAccountId: 'author', access: 'admin', encryptionMode: 'plain',
        header: encodePlainArtifactStoredContent(header), headerVersion: 1, body: encodePlainArtifactStoredContent({ body: 'Edition three' }),
        bodyVersion: 3, dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, seq: 3, createdAt: 1, updatedAt: 3 });
    home.boundary.seedAccountGrant(sourceId, accountId, 'admin');
    const share = createArtifactEditionShare({ artifactId: sourceId, bodyVersion: 2, shown: { title: header.title, header }, copyId, scope: { serverId: home.home.id, accountId } });
    const intent = { recipients: [recipient], signedInLink: false };
    expect(await share.share(intent)).toMatchObject({ kind: 'refused', copied: false });
    refuseCopy = false;
    home.boundary.seedAccountGrant(sourceId, accountId, 'view');
    expect(await share.share(intent)).toMatchObject({ kind: 'refused', copied: false, failure: { errorCode: 'artifact_access_forbidden' } });
    sourceReadable = false;
    expect(await share.share(intent)).toMatchObject({ kind: 'refused', copied: false, failure: { errorCode: 'not_found' } });
    expect(home.boundary.list().map(row => row.id)).toEqual([sourceId]);
});

it('does not grant access when the copy acknowledgement addresses the source', async () => {
    const source = { id: sourceId, ownerAccountId: accountId, access: 'owner' as const, encryptionMode: 'plain' as const,
        publicAudience: 'none' as const, header: encodePlainArtifactStoredContent(header), headerVersion: 1,
        body: encodePlainArtifactStoredContent({ body: 'Edition three' }), bodyVersion: 3,
        dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, seq: 3, createdAt: 1, updatedAt: 3 };
    const home = fixture = await createPlainArtifactHomeFixture('https://edition-copy-receipt.test', { handleRequest: async (path, init) => {
        if (path === `/v1/artifacts/${sourceId}/revisions/2`) return Response.json({
            bodyVersion: 2, body: encodePlainArtifactStoredContent({ body: 'Edition two' }), createdAt: 2, sizeBytes: 11,
        });
        if (path === '/v1/artifacts' && init?.method === 'POST') return Response.json({ ...source, created: true });
        return null;
    } });
    home.boundary.replaceStoredRow(source);
    const share = createArtifactEditionShare({ artifactId: sourceId, bodyVersion: 2, shown: { title: header.title, header }, copyId, scope: { serverId: home.home.id, accountId } });
    const result = await share.share({ recipients: [recipient], signedInLink: false });
    expect(result).toMatchObject({ copied: false, failure: { errorCode: 'artifact_content_unavailable' } });
    expect(home.boundary.readGrants(sourceId)).toEqual([]);
    expect(home.requests.filter(request => request.method === 'PUT')).toHaveLength(0);
});
