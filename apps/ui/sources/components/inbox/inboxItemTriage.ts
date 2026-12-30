import type { InboxItem } from './inboxItems';
import type { InboxModel } from '@/hooks/inbox/useInboxModel';
import type { InboxItemTriageActions } from '@/hooks/inbox/useInboxItemNavigation';
import { executeSessionTriage, type SessionTriageVerb } from '@/components/sessions/actions/sessionTriage';
import { createSessionActionTarget } from '@/components/sessions/actions/sessionActionContext';
import { readSessionPresentationControl } from '@/sync/domains/session/listing/sessionListRenderableSessionProjection';
import { storage } from '@/sync/domains/state/storageStore';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { presentActionExecutionResult } from '@/sync/ops/actions/alertActionExecutionFailure';
import { isDeferredApprovalResult } from '@happier-dev/protocol/actions/executor/resultProjection';
import { isActionApprovalDeclinedErrorCode } from '@happier-dev/protocol/actions/actionExecutionResult';
import { alertInboxNoticeDismissalFailure } from './noticeDismissalFailure';
import { showLaterChoices } from '@/components/reminders/laterMenu/showLaterChoices';
import { resolveSessionReminderPresentation } from '@/sync/domains/session/organization/attentionStanding';
import { buildSessionOrganizationSessionKey } from '@/sync/domains/session/organization/keys';
import { inboxNoticeLaterChoices, inboxSessionLaterChoices } from './inboxLaterChoices';

const execute = createFrontDoorActionExecute();

/** The selected source exposes its existing actions; Inbox never assigns a new lifecycle to another kind. */
export function createInboxItemTriageActions(item: InboxItem | undefined, model: InboxModel): InboxItemTriageActions {
    if (!item) return {};
    if (item.source.kind === 'session') {
        const candidate = model.sessionCandidates.find(candidate => candidate.sessionId === item.source.id
            && areServerProfileIdentifiersEquivalent(candidate.address?.serverId ?? candidate.serverId ?? '', item.source.serverId));
        if (!candidate) return {};
        const readSession = () => readSessionPresentationControl({ record: candidate.session, serverId: item.source.serverId,
            baseSession: candidate.presentationSource?.baseSession });
        const run = async (verb: Exclude<SessionTriageVerb, 'snooze'>) => {
            try {
                const session = readSession();
                const actionTarget = createSessionActionTarget({ session, serverId: item.source.serverId,
                    currentUserId: storage.getState().profile.id });
                const targets = [{ sessionId: item.source.id,
                    serverId: item.source.serverId, agentStateVersion: session.agentStateVersion,
                    actionTarget,
                }];
                const results = await executeSessionTriage({ verb, targets, execute: (actionId, input, target) => execute(actionId, input, {
                    surface: 'ui', authority: 'present_user', defaultSessionId: target.sessionId,
                    serverId: target.serverId ?? undefined,
                }) });
                for (const { result } of results) {
                    if (!result.ok && isActionApprovalDeclinedErrorCode(result.errorCode)) continue;
                    presentActionExecutionResult(result);
                }
                return results.length > 0 && results.every(({ result }) => result.ok && !isDeferredApprovalResult(result));
            } catch (error) { alertInboxNoticeDismissalFailure(error); return false; }
        };
        const snooze = () => {
            const key = buildSessionOrganizationSessionKey(item.source.serverId, item.source.id);
            const standing = storage.getState().sessionOrganizationAttentionStandingsBySessionKey?.[key];
            return showLaterChoices(inboxSessionLaterChoices(resolveSessionReminderPresentation(standing, Date.now()), readSession, model.setReminder));
        };
        return { settle: () => run('settle'), snooze,
            'read.toggle': () => run('toggleRead'), archive: () => run('archive') };
    }
    if (item.source.kind === 'discussion' && item.discussion?.askedRequest && !item.read) {
        return { 'read.toggle': async () => { await model.markItemOpened(item, 'mark_read'); return true; } };
    }
    if (item.source.kind === 'approval_receipt') {
        const dismiss = async () => { model.dismissFailedReceipt(item.source.id); return true; };
        return { settle: dismiss, archive: dismiss };
    }
    if (item.producer !== 'notice') return {};
    const entry = model.accountNotices.find(entry => entry.artifact.id === item.source.id);
    if (!entry) return {};
    const dismiss = async () => {
        try { await model.dismissAccountNotice(entry); return true; }
        catch (error) { alertInboxNoticeDismissalFailure(error); return false; }
    };
    const noticeChoices = inboxNoticeLaterChoices({
        entry, onSetReminder: (remindAt, signal) => model.setAccountNoticeReminder(entry, remindAt, signal),
    });
    return { settle: dismiss, archive: dismiss,
        ...(noticeChoices.canSchedule ? { snooze: () => showLaterChoices(noticeChoices) } : {}) };
}
