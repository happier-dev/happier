import type { SessionActivityAttention } from '@/activity/attention/activityAttentionTypes';
import type { SessionBulkActionTarget } from '@/components/sessions/actions/sessionBulkActionTypes';
import type { CurrentUiSelectedActionTarget } from '@/components/appShell/currentUiContext/currentUiContextSelection';
import type { AccountNoticeArtifact } from '@/sync/domains/artifacts/usageNoticeArtifacts';
import { readSessionPresentationControl } from '@/sync/domains/session/listing/sessionListRenderableSessionProjection';
import { buildServerScopedSessionKey } from '@/sync/domains/session/navigation/sessionNavigationOrder';
import type { Session } from '@/sync/domains/state/storageTypes';
import type { InboxItem } from './inboxItems';
import { filterInboxQuestionsToFirstHome, type InboxQuestion } from './questions/inboxQuestions';

export type InboxLaterTarget =
    | Readonly<{ key: string; kind: 'session'; session: Session }>
    | Readonly<{ key: string; kind: 'notice'; entry: AccountNoticeArtifact }>;
/** Selected rows supply operands only to their existing domain mutation owner. */
export function projectInboxBulkTargets(items: readonly InboxItem[], selected: ReadonlySet<string>, targets: ReadonlyMap<string, SessionBulkActionTarget>, accountNotices: readonly AccountNoticeArtifact[],
    inboxQuestions: readonly InboxQuestion[] = [], sessionCandidates: readonly SessionActivityAttention[] = []) {
    const sessions: { key: string; target: SessionBulkActionTarget }[] = [];
    const notices: { key: string; entry: AccountNoticeArtifact }[] = [];
    const later: InboxLaterTarget[] = [];
    const eligibleKeys = new Set<string>();
    const candidates = new Map(sessionCandidates.map(candidate =>
        [buildServerScopedSessionKey(candidate.sessionId, candidate.address?.serverId ?? candidate.serverId), candidate] as const));
    const selectedActionTargets: CurrentUiSelectedActionTarget[] = [];
    const noticeById = new Map(accountNotices.map(entry => [entry.artifact.id, entry]));
    for (const item of items) {
        if (!selected.has(item.key)) continue;
        if (item.type === 'approval') continue;
        eligibleKeys.add(item.key);
        const focus = item.focus;
        const notice = focus.kind === 'notice' ? noticeById.get(focus.id) : undefined;
        const kind = focus.kind === 'notice' ? 'artifact' : focus.kind === 'workflow_run' ? 'workflowRun'
            : focus.kind === 'session' || focus.kind === 'discussion' ? focus.kind : null;
        if (kind) {
            const artifact = notice?.artifact;
            selectedActionTargets.push({ kind, id: focus.id, serverId: focus.serverId, label: item.title,
                ...(artifact?.bodyVersion !== undefined ? { artifactRevision: { headerVersion: artifact.headerVersion, bodyVersion: artifact.bodyVersion } } : {}),
            });
        }
        if (item.producer === 'notice' && notice) {
            notices.push({ key: item.key, entry: notice });
            later.push({ key: item.key, kind: 'notice', entry: notice });
        } else if (focus.kind === 'session') {
            const addressKey = buildServerScopedSessionKey(focus.id, focus.serverId);
            const target = targets.get(addressKey);
            if (target) sessions.push({ key: item.key, target });
            const candidate = item.source.kind === 'session' ? candidates.get(addressKey) : undefined;
            if (candidate) later.push({ key: item.key, kind: 'session', session: readSessionPresentationControl({
                record: candidate.session, serverId: focus.serverId, baseSession: candidate.presentationSource?.baseSession,
            }) });
        }
    }
    const questions = filterInboxQuestionsToFirstHome(inboxQuestions.filter(question => eligibleKeys.has(question.itemKey)));
    return { sessions, notices, selectedActionTargets, questions, later, counts: {
        questions: new Set(questions.map(question => question.itemKey)).size,
        later: later.length, sessions: sessions.length, notices: notices.length,
    } };
}
