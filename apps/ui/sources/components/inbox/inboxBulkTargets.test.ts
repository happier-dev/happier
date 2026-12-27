import { describe, expect, it } from 'vitest';
import { projectInboxBulkTargets } from './inboxBulkTargets';
import { buildServerScopedSessionKey } from '@/sync/domains/session/navigation/sessionNavigationOrder';
import type { InboxItem } from './inboxItems';
import { createAccountNoticeArtifactFixture } from '@/dev/testkit/fixtures/usageNoticeFixtures';
import { AccountNoticeArtifactHeaderV1Schema } from '@happier-dev/protocol/activity/usageNoticeArtifactV1';
const item = (key: string, kind: 'session' | 'notice' | 'approval'): InboxItem => ({
    key, producer: kind === 'notice' ? 'notice' : 'live', type: kind === 'approval' ? 'approval' : 'update',
    view: 'updates', title: key, context: null, createdAt: 0, read: false,
    focus: { kind, id: key, serverId: 'home' }, pageRoute: '/inbox',
    source: { kind: kind === 'notice' ? 'account_notice' : kind, id: key, serverId: 'home' },
});
describe('Inbox selected bulk operands', () => {
    it('uses admitted unread targets, preserves Home identities, and excludes approvals from every verb', () => {
        const target = { key: buildServerScopedSessionKey('s', 'home'), sessionId: 's', serverId: 'home', readState: 'unread' as const };
        const rows = [item('s', 'session'), item('n', 'notice'), item('a', 'approval')];
        const artifact = createAccountNoticeArtifactFixture({ id: 'n' });
        const notice = { artifact, header: AccountNoticeArtifactHeaderV1Schema.parse(artifact.header) };
        const result = projectInboxBulkTargets(rows, new Set(rows.map(row => row.key)), new Map([[target.key, target]]), [notice]);
        expect(result.sessions.map(({ target }) => target)).toEqual([target]);
        expect(result.notices).toEqual([{ key: 'n', entry: notice }]);
        expect(result.selectedActionTargets).toEqual([
            { kind: 'session', id: 's', serverId: 'home', label: 's' },
            { kind: 'artifact', id: 'n', serverId: 'home', label: 'n', artifactRevision: { headerVersion: 3, bodyVersion: 2 } },
        ]);
    });
});
