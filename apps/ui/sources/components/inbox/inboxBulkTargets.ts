import type { SessionBulkActionTarget } from '@/components/sessions/actions/sessionBulkActionTypes';
import type { CurrentUiSelectedActionTarget } from '@/components/appShell/currentUiContext/currentUiContextSelection';
import type { AccountNoticeArtifact } from '@/sync/domains/artifacts/usageNoticeArtifacts';
import { buildServerScopedSessionKey } from '@/sync/domains/session/navigation/sessionNavigationOrder';
import type { InboxItem } from './inboxItems';

/** Selected rows supply operands only to their existing domain mutation owner. */
export function projectInboxBulkTargets(items: readonly InboxItem[], selected: ReadonlySet<string>, targets: ReadonlyMap<string, SessionBulkActionTarget>, accountNotices: readonly AccountNoticeArtifact[]) {
    const sessions: { key: string; target: SessionBulkActionTarget }[] = [];
    const notices: { key: string; entry: AccountNoticeArtifact }[] = [];
    const selectedActionTargets: CurrentUiSelectedActionTarget[] = [];
    const noticeById = new Map(accountNotices.map(entry => [entry.artifact.id, entry]));
    for (const item of items) {
        if (!selected.has(item.key)) continue;
        if (item.type === 'approval') continue;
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
        if (item.producer === 'notice' && notice) notices.push({ key: item.key, entry: notice });
        else if (item.focus.kind === 'session') {
            const target = targets.get(buildServerScopedSessionKey(item.focus.id, item.focus.serverId));
            if (target) sessions.push({ key: item.key, target });
        }
    }
    return { sessions, notices, selectedActionTargets };
}
