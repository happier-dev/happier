import { ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1 } from '@happier-dev/protocol/account/encryptionMode';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { createSecretSettingsTestHarness } from '@/components/settings/secrets/secretSettingsTestHarness';
import { createAccountNoticeArtifactFixture, createServiceHealthNoticeArtifactFixture, createUsageNoticeArtifactFixture } from '@/dev/testkit/fixtures/usageNoticeFixtures';
import { readAccountNoticeArtifactHeader } from '@/sync/domains/artifacts/usageNoticeArtifacts';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { settingsParse } from '@/sync/domains/settings/settings';

// Only the network/socket boundary is replaced; Account custody, codecs,
// Artifact revisions and the ordinary Action front door remain real.
vi.mock('socket.io-client', async original =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(original));
installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();
const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
const { decryptArtifactListItems } = await import('@/sync/engine/artifacts/syncArtifacts');
const { storage } = await import('@/sync/domains/state/storage');
const originalState = storage.getState();
let account: Awaited<ReturnType<typeof createSecretSettingsTestHarness>> | undefined;
afterEach(async () => {
    await account?.dispose();
    account = undefined;
    storage.setState(originalState, true);
});

describe('private notice dismissal through the Account Action front door', () => {
    it.each(['plain', 'e2ee'] as const)('dismisses exact %s notice revisions and restores unresolved notices without fabricating recovery', async mode => {
        const noticeId = '22222222-2222-4222-8222-222222222222';
        let writeFromAnotherClient: (() => Promise<void>) | undefined;
        account = await createSecretSettingsTestHarness({ mode, settings: settingsParse({}),
            handleRequest: async (path, init) => {
                if (path === `/v1/artifacts/${noticeId}` && init?.method === 'POST' && writeFromAnotherClient) {
                    const write = writeFromAnotherClient;
                    writeFromAnotherClient = undefined;
                    await write();
                }
                return null;
            },
        });
        const home = account;
        const owner = await captureLazyActionAccountContext(home.scope.serverId);
        try {
            const fixture = createUsageNoticeArtifactFixture({ id: '11111111-1111-4111-8111-111111111111' });
            const usageNoticeHeader = fixture.rawHeader ?? fixture.header;
            if (!usageNoticeHeader) throw new Error('Missing fixture Usage Notice header');
            await owner.createArtifactDocument({ artifactId: fixture.id, header: usageNoticeHeader, body: fixture.body ?? '' });
            const execute = createFrontDoorActionExecute(createDefaultActionExecutor());
            const context = { surface: 'ui', authority: 'present_user', serverId: home.scope.serverId,
                runtimeAccountId: home.scope.accountId, expectedAccountId: home.scope.accountId } as const;
            const displayed = await owner.fetchArtifact(fixture.id, { fresh: true });
            if (!displayed) throw new Error('Missing created notice');
            expect(await execute('inbox.notice.dismiss', { artifactId: fixture.id }, context))
                .toMatchObject({ ok: true, result: { artifactId: fixture.id, status: 'dismissed' } });
            expect(await owner.fetchArtifact(fixture.id, { fresh: true }))
                .toMatchObject({ rawHeader: { kind: 'usage_notice.v1', status: 'dismissed' }, body: fixture.body });
            expect(await execute('inbox.notice.dismiss', { artifactId: fixture.id }, context))
                .toMatchObject({ ok: true, result: { status: 'unchanged' } });
            const recovery = createServiceHealthNoticeArtifactFixture(home.scope.serverId, {
                id: '33333333-3333-4333-8333-333333333333', header: {
                type: 'update', healthPhase: 'recovered', resolved: false,
            } });
            await owner.createArtifactDocument({ artifactId: recovery.id, header: recovery.rawHeader ?? recovery.header, body: recovery.body ?? '' });
            const stale = await owner.fetchArtifact(recovery.id, { fresh: true });
            if (!stale) throw new Error('Missing recovery notice');
            await owner.updateArtifact(recovery.id, { ...stale.header, title: 'New evidence' }, stale.body as string, stale);
            expect(await execute('inbox.notice.dismiss', { artifactId: recovery.id,
                expectedRevision: { headerVersion: stale.headerVersion, bodyVersion: stale.bodyVersion } }, context))
                .toMatchObject({ ok: false, errorCode: 'usage_notice_changed' });
            const beforeForeign = home.request.mock.calls.length;
            expect(await execute('inbox.notice.dismiss', { artifactId: recovery.id }, { ...context, expectedAccountId: 'foreign' }))
                .toMatchObject({ ok: false });
            expect(home.request.mock.calls).toHaveLength(beforeForeign);
            expect(await execute('inbox.notice.dismiss', { artifactId: recovery.id }, context)).toMatchObject({ ok: true });
            const settled = await owner.fetchArtifact(recovery.id, { fresh: true });
            expect(settled && readAccountNoticeArtifactHeader(settled, home.scope.accountId))
                .toMatchObject({ status: 'dismissed', healthPhase: 'recovered', resolved: true });
            const notice = createAccountNoticeArtifactFixture({ id: noticeId });
            if (typeof notice.body !== 'string') throw new Error('Expected a text Notice fixture');
            const noticeBody = notice.body;
            const readCalls = () => home.request.mock.calls.filter(([input]) => {
                const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url, 'https://home.test');
                return `${url.pathname}${url.search}` === ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1;
            }).length;
            const keyOpens = home.encryption && vi.spyOn(home.encryption, 'decryptEncryptionKeys');
            const beforeCreateReads = readCalls();
            await owner.createArtifactDocument({ artifactId: notice.id, header: notice.header, body: noticeBody });
            expect(readCalls() - beforeCreateReads).toBe(mode === 'e2ee' ? 1 : 0);
            expect(keyOpens?.mock.calls.length ?? 0).toBe(0);
            const pageEnvelopes = (rows: ReturnType<typeof home.artifacts.list>) => rows.flatMap(row =>
                row.provenanceDataEncryptionKey ? [row.dataEncryptionKey, row.provenanceDataEncryptionKey] : [row.dataEncryptionKey]);
            const beforeDismissalKeys = pageEnvelopes(home.artifacts.list());
            const checkPage = async (status: 'open' | 'dismissed') => {
                const beforePageReads = readCalls();
                const beforePageOpens = keyOpens?.mock.calls.length ?? 0;
                const rows = home.artifacts.list();
                const page = await decryptArtifactListItems({ artifacts: rows, encryption: home.encryption,
                    artifactDataKeys: new Map(), includeBody: true, accountMode: mode });
                expect(rows.length).toBe(3);
                const envelopes = pageEnvelopes(rows);
                expect(envelopes.length === beforeDismissalKeys.length
                    && envelopes.every((envelope, i) => envelope === beforeDismissalKeys[i])).toBe(true);
                expect(page.find(row => row.id === notice.id)).toMatchObject({ rawHeader: { status }, body: notice.body });
                expect(readCalls() - beforePageReads).toBe(0);
                const opened = keyOpens?.mock.calls.slice(beforePageOpens).flatMap(([envelopes]) => [...envelopes]) ?? [];
                const distinct = [...new Set(envelopes)];
                expect(distinct.map(envelope => opened.filter(key => key === envelope).length))
                    .toEqual(distinct.map(() => mode === 'e2ee' ? 1 : 0));
                expect(opened.length).toBe(mode === 'e2ee' ? distinct.length : 0);
            };
            await checkPage('open');
            const beforeDismiss = await owner.fetchArtifact(notice.id, { fresh: true });
            if (!beforeDismiss) throw new Error('Missing created private notice');
            const dismiss = await execute('inbox.notice.dismiss', {
                artifactId: notice.id, operation: 'dismiss',
                expectedRevision: { headerVersion: beforeDismiss.headerVersion, bodyVersion: beforeDismiss.bodyVersion },
            }, context);
            await checkPage('dismissed');
            const dismissed = await owner.fetchArtifact(notice.id, { fresh: true });
            expect(dismiss).toMatchObject({ ok: true, result: { status: 'dismissed',
                revision: { headerVersion: dismissed?.headerVersion, bodyVersion: dismissed?.bodyVersion } } });
            if (!dismiss.ok || !dismiss.result || typeof dismiss.result !== 'object' || !('revision' in dismiss.result)) throw new Error('Missing dismissal revision');
            expect(await execute('inbox.notice.dismiss', {
                artifactId: notice.id, operation: 'undo', expectedRevision: dismiss.result.revision,
            }, context)).toMatchObject({ ok: true, result: { status: 'restored' } });
            const restored = await owner.fetchArtifact(notice.id, { fresh: true });
            expect(restored).toMatchObject({ rawHeader: { status: 'open', resolved: false }, body: notice.body });
            if (!restored) throw new Error('Missing restored private notice');
            expect(await execute('inbox.notice.dismiss', {
                artifactId: notice.id, operation: 'dismiss',
                expectedRevision: { headerVersion: restored.headerVersion, bodyVersion: restored.bodyVersion },
            }, context)).toMatchObject({ ok: true, result: { status: 'dismissed' } });
            const displayedDismissal = await owner.fetchArtifact(notice.id, { fresh: true });
            if (!displayedDismissal) throw new Error('Missing displayed dismissal');
            writeFromAnotherClient = async () => {
                await owner.updateArtifact(notice.id,
                    { ...notice.header, status: 'dismissed', title: 'Updated evidence' }, noticeBody, displayedDismissal);
            };
            expect(await execute('inbox.notice.dismiss', {
                artifactId: notice.id, operation: 'undo',
                expectedRevision: { headerVersion: displayedDismissal.headerVersion, bodyVersion: displayedDismissal.bodyVersion },
            }, context)).toMatchObject({ ok: false, errorCode: 'version_mismatch' });
            expect(await owner.fetchArtifact(notice.id, { fresh: true }))
                .toMatchObject({ rawHeader: { status: 'dismissed', title: 'Updated evidence' }, body: notice.body });
        } finally { owner.dispose(); }
    });
});
