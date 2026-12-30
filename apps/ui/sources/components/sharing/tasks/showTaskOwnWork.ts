import { INTERNAL_TASK_SOURCE_V1, internalTaskLocalRefV1 } from '@happier-dev/protocol/tasks/entryRefV1';
import type { HostTaskOwnWork } from '@happier-dev/plugin-ui/hostApi';

import { discussionFailureLabel } from '@/components/discussions/discussionFailureLabel';
import { openOrdinaryNewSessionSeed } from '@/components/sessions/new/newSessionSeedNavigation';
import { publishPresentationNotice } from '@/components/sessions/presentation/presentationNotices';
import { Modal } from '@/modal';
import { formatActionFailureDetails } from '@/utils/errors/alertActionFailure';
import { randomUUID } from '@/platform/randomUUID';
import { t } from '@/text';

type OwnWork = Parameters<HostTaskOwnWork['open']>[0];

/**
 * The person Responsible for a colleague's Task works on it in private: an optional note goes to the Task's
 * Discussion under their name, and their ordinary composer opens with the Task's title and notes as
 * their own editable text. Nothing in that Session links to the Task.
 */
export async function showTaskOwnWork({ taskRef, title, notes }: OwnWork): Promise<void> {
    const note = await Modal.prompt(t('sessionWork.cameBack.toTask.ownTitle'), t('sessionWork.cameBack.toTask.ownBody'), {
        placeholder: t('sessionWork.cameBack.toTask.ownNote'),
        confirmText: t('sessionWork.cameBack.toTask.ownOpen'),
    });
    if (note === null) return;
    const opening = openWithWords(taskRef.scope, [title, notes].map(words => words?.trim()).filter(Boolean).join('\n\n'));
    const text = note.trim();
    await Promise.all([opening, text ? postNote({ taskRef, title }, text, randomUUID()) : undefined]);
}

/** Its own draft each time, so whatever stands unsent in another one stays there. */
async function openWithWords(scope: OwnWork['taskRef']['scope'], prompt: string): Promise<void> {
    const outcome = await openOrdinaryNewSessionSeed({ seed: { prompt }, scope, isCurrent: () => true });
    if (outcome.kind !== 'opened') await Modal.alert(t('common.error'), formatActionFailureDetails({ code: outcome.reason }));
}

/** The note never holds the composer back. One that wasn't posted stays on screen with its words until it goes out. */
async function postNote(work: OwnWork, text: string, localId: string): Promise<void> {
    const { scope, taskId, ownerAccountId } = work.taskRef;
    const outcome = await import('@/sync/api/discussions/discussionActions').then(({ createDiscussionClient }) =>
        createDiscussionClient({ scope, availability: 'available' }).post({
            anchorTask: { source: INTERNAL_TASK_SOURCE_V1, ...internalTaskLocalRefV1(taskId, ownerAccountId) },
            localId, content: { v: 1, parts: [{ t: 'text', text }] },
        })).catch(() => ({ kind: 'failed' as const, errorCode: 'outcome_unknown' }));
    if (outcome.kind !== 'failed') return;
    publishPresentationNotice({
        key: `task-own-work:${localId}`, severity: 'warning', sticky: true, code: outcome.errorCode,
        message: `${t('sessionWork.cameBack.toTask.ownNoteNotPosted', { title: work.title, note: text })} ${discussionFailureLabel(outcome.errorCode)}`,
        // The same id again: a note that did reach the Task is never posted twice.
        action: { label: t('common.retry'), run: () => { void postNote(work, text, localId); } },
    });
}
