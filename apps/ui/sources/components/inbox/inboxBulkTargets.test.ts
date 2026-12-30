import { describe, expect, it } from 'vitest';
import { projectInboxBulkTargets } from './inboxBulkTargets';
import { buildServerScopedSessionKey } from '@/sync/domains/session/navigation/sessionNavigationOrder';
import type { InboxItem } from './inboxItems';
import { createAccountNoticeArtifactFixture } from '@/dev/testkit/fixtures/usageNoticeFixtures';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { buildSessionActivityAttention } from '@/activity/attention/buildSessionActivityAttention';
import type { InboxQuestion } from './questions/inboxQuestions';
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

it('counts selected rows for each verb, keeps question order on the first Home, and reads control Sessions for Later', () => {
    const first = item('first', 'session');
    const remote = { ...item('remote', 'session'), focus: { kind: 'session' as const, id: 'remote', serverId: 'other' } };
    const approval = item('approval', 'approval');
    const noticeRow = item('notice', 'notice');
    const artifact = createAccountNoticeArtifactFixture({ id: noticeRow.key });
    const notice = { artifact, header: AccountNoticeArtifactHeaderV1Schema.parse(artifact.header) };
    const sessionCandidates = [
        createSessionFixture({ id: first.key, serverId: 'home', agentStateVersion: 18 }),
        createSessionFixture({ id: remote.key, serverId: 'other', agentStateVersion: 41 }),
    ].map(session => buildSessionActivityAttention({ session, nowMs: 200 }));

    const question = (row: InboxItem, requestId: string): InboxQuestion => ({
        itemKey: row.key,
        member: { key: requestId, sessionTitle: row.title, address: { sessionId: row.key, serverId: row.focus.serverId },
            request: { id: requestId, tool: 'AskUserQuestion', kind: 'user_action', createdAt: 1, arguments: {} } },
    });
    const rows = [remote, first, approval, noticeRow];
    const questions = [question(approval, 'approval'), question(first, 'first'), question(first, 'second'), question(remote, 'remote')];
    const result = projectInboxBulkTargets(rows, new Set(rows.map(row => row.key)), new Map(), [notice], questions, sessionCandidates);

    expect(result.questions).toEqual(questions.slice(1, 3));
    expect(result.later).toEqual([
        { key: remote.key, kind: 'session', session: sessionCandidates[1].session },
        { key: first.key, kind: 'session', session: sessionCandidates[0].session },
        { key: noticeRow.key, kind: 'notice', entry: notice },
    ]);
    expect(result.counts).toEqual({ questions: 1, later: 3, sessions: 0, notices: 1 });
});
