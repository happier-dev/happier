import type { InboxItem } from './inboxItems';
import type { InboxModel } from '@/hooks/inbox/useInboxModel';
import type { InboxItemTriageActions } from '@/hooks/inbox/useInboxItemNavigation';
import { executeSessionTriage, requestSessionSnooze, type SessionTriageVerb } from '@/components/sessions/actions/sessionTriage';
import { createSessionActionTarget } from '@/components/sessions/actions/sessionActionContext';
import { readSessionPresentationControl } from '@/sync/domains/session/listing/sessionListRenderableSessionProjection';
import { storage } from '@/sync/domains/state/storageStore';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { presentActionExecutionResult } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { isDeferredApprovalResult } from '@happier-dev/protocol/actions/executor/resultProjection';
import { canSetAccountNoticeReminderV1 } from '@happier-dev/protocol/activity/usageNoticeArtifactV1';
import { INBOX_NOTICE_REMINDER_SET_ACTION_ID_V1 } from '@happier-dev/protocol/actions/appShellActionIdsV1';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { isActionApprovalDeclinedErrorCode, parseActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { alertInboxNoticeDismissalFailure } from './noticeDismissalFailure';
import { t } from '@/text';

const execute = createFrontDoorActionExecute();

/** The selected source exposes its existing actions; Inbox never assigns a new lifecycle to another kind. */
export function createInboxItemTriageActions(item: InboxItem | undefined, model: InboxModel): InboxItemTriageActions {
    if (!item) return {};
    if (item.source.kind === 'session') {
        const candidate = model.sessionCandidates.find(candidate => candidate.sessionId === item.source.id
            && areServerProfileIdentifiersEquivalent(candidate.address?.serverId ?? candidate.serverId ?? '', item.source.serverId));
        if (!candidate) return {};
        const run = async (verb: SessionTriageVerb) => {
            try {
                const session = readSessionPresentationControl({ record: candidate.session, serverId: item.source.serverId,
                    baseSession: candidate.presentationSource?.baseSession });
                const actionTarget = createSessionActionTarget({ session, serverId: item.source.serverId,
                    currentUserId: storage.getState().profile.id });
                const targets = [{ sessionId: item.source.id,
                    serverId: item.source.serverId, agentStateVersion: session.agentStateVersion,
                    actionTarget,
                }];
                const remindAt = verb === 'snooze' ? await requestSessionSnooze(targets[0]) : undefined;
                if (verb === 'snooze' && remindAt === undefined) return false;
                const intent = verb === 'snooze' ? { verb, remindAt: remindAt! } as const : { verb };
                const results = await executeSessionTriage({ ...intent, targets, execute: (actionId, input, target) => execute(actionId, input, {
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
        return { settle: () => run('settle'), snooze: () => run('snooze'),
            'read.toggle': () => run('toggleRead'), archive: () => run('archive') };
    }
    if (item.producer !== 'notice') return {};
    const entry = model.accountNotices.find(entry => entry.artifact.id === item.source.id);
    if (!entry) return {};
    const dismiss = async () => {
        try { await model.dismissAccountNotice(entry); return true; }
        catch (error) { alertInboxNoticeDismissalFailure(error); return false; }
    };
    return { settle: dismiss, archive: dismiss,
        ...(canSetAccountNoticeReminderV1(entry.header) ? { snooze: () => requestNoticeReminder(entry, model) } : {}) };
}

async function requestNoticeReminder(entry: InboxModel['accountNotices'][number], model: InboxModel): Promise<boolean> {
    const lifetime = captureActiveServerAccountScopeLifetime();
    const [{ createActionInputForm }, { presentActionInputForm }] = await Promise.all([
        import('@/components/plugins/actions/actionInputForm'), import('@/components/plugins/actions/presentActionInputForm'),
    ]);
    const spec = getActionSpec(INBOX_NOTICE_REMINDER_SET_ACTION_ID_V1);
    return new Promise(resolve => {
        const form = createActionInputForm({
            hostAction: true,
            presentation: { title: t('sessionsList.reminders.title'), description: null,
                inputHints: { ...spec.inputHints, title: t('sessionsList.reminders.title'), description: undefined,
                    fields: spec.inputHints?.fields.filter(field => field.path === 'remindAt') ?? [] } },
            initialInput: { artifactId: entry.artifact.id,
                expectedRevision: { headerVersion: entry.artifact.headerVersion, bodyVersion: entry.artifact.bodyVersion } },
            accountLifetime: lifetime,
            onRetire: () => resolve(false),
            submit: async candidate => {
                const parsed = spec.inputSchema.safeParse(candidate);
                if (!parsed.success) return { ok: false, code: 'invalid_action_input', message: parsed.error.issues[0]?.message };
                const remindAt = candidate.remindAt;
                if (typeof remindAt !== 'number' && remindAt !== null) return { ok: false, code: 'invalid_action_input' };
                try {
                    await model.setAccountNoticeReminder(entry, remindAt);
                    resolve(true);
                    return { ok: true };
                } catch (error) {
                    const failure = parseActionExecuteFailure(error);
                    return { ok: false, ...(failure ? { ...failure, code: failure.errorCode, message: failure.error } : {}) };
                }
            },
        });
        presentActionInputForm({ form, actionId: spec.id });
    });
}
