import { SessionPendingWithdrawResultV1Schema } from '@happier-dev/protocol/sessions/control/pendingWithdrawV1';
import { SESSION_MESSAGE_MOVED_TO_NEW_SESSION_REASON_V1 } from '@happier-dev/protocol/sessions/messages/sessionMessageDeliveryResolutionV1';

import { createNewSessionComposerDocumentOwner } from '@/components/sessions/composer/newSessionComposerDocumentOwner';
import { readNewSessionDraftFromRepository, writeNewSessionContinuedSessionToRepository } from '@/components/sessions/composer/newSessionDraftRepositoryAdapter';
import { Modal } from '@/modal';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { storage } from '@/sync/domains/state/storage';
import type { NewSessionDraft } from '@/sync/domains/state/persistence';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { t } from '@/text';

type ContinuedSession = NonNullable<NewSessionDraft['continuedSession']>;
type WaitingMessage = NonNullable<ContinuedSession['waiting']>['messages'][number];
type Draft = Readonly<{ scope: ServerAccountScope; draftId: string }>;

const PREVIEW_CODE_POINTS = 60;

/**
 * Send of a draft that holds another Session's waiting messages: each leaves that Session before anything starts, so
 * it is never in both. The draft keeps the text, and notes which ones left. False when nothing may start: the person
 * was told why, and presses Send again.
 */
export async function takeOutWaitingMessages(draft: Draft): Promise<boolean> {
    const continued = readNewSessionDraftFromRepository(draft)?.continuedSession;
    for (const message of continued?.waiting?.messages ?? []) {
        if (message.takenOut) continue;
        const sourceSessionId = continued!.sourceContext.sourceSessionId;
        try {
            if (await leavesSourceSession(draft.scope, sourceSessionId, message.localId)) {
                updateWaiting(draft, messages => messages.map(item => item.localId === message.localId ? { ...item, takenOut: true } : item));
                continue;
            }
        } catch (error) {
            Modal.alert(t('common.error'), error instanceof Error && error.message ? error.message : t('common.requestFailed'));
            return false;
        }
        const removed = removeFromForm(draft, message);
        updateWaiting(draft, messages => messages.filter(item => item.localId !== message.localId));
        const preview = Array.from(message.text.replace(/\s+/g, ' ').trim());
        const shown = preview.length > PREVIEW_CODE_POINTS ? `${preview.slice(0, PREVIEW_CODE_POINTS).join('')}…` : preview.join('');
        Modal.alert(t('session.sourceContext.mayHaveArrivedTitle'), t(removed ? 'session.sourceContext.mayHaveArrivedRemoved'
            : 'session.sourceContext.mayHaveArrivedEdited', { message: shown }));
        return false;
    }
    return true;
}

/** Whether the message is out of its Session. One the Agent has or may have stays there. */
async function leavesSourceSession(scope: ServerAccountScope, sessionId: string, localId: string): Promise<boolean> {
    const { createFrontDoorActionExecute } = await import('@/sync/ops/actions/frontDoorRuntimeActionExecutor');
    const executed = await createFrontDoorActionExecute()('session.pending.withdraw',
        { sessionId, localId, serverId: scope.serverId, reason: SESSION_MESSAGE_MOVED_TO_NEW_SESSION_REASON_V1 },
        { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, serverId: scope.serverId, expectedAccountId: scope.accountId });
    if (!executed.ok) throw new Error(executed.error);
    const { outcome } = SessionPendingWithdrawResultV1Schema.parse(executed.result);
    if (outcome !== 'delivery_unknown') return outcome === 'removed';
    // The Home answers the same for a message it no longer has: one this draft took out while the answer got lost,
    // or one the person removed there. Its queue tells them apart from one that is just being handed over.
    const { sync } = await import('@/sync/sync');
    const account = await captureLazyActionAccountContext(scope.serverId);
    try {
        await sync.fetchPendingMessages(sessionId, scope, undefined, { invalidateSnapshot: true, accountLifetime: account.accountLifetime });
    } finally { account.dispose(); }
    const queue = storage.getState().sessionPending[sessionId];
    if (!queue?.mainSnapshot) throw new Error(t('common.requestFailed'));
    return ![...queue.messages, ...queue.discarded].some(row => (row.localId ?? row.id) === localId);
}

function updateWaiting(draft: Draft, change: (messages: readonly WaitingMessage[]) => WaitingMessage[]): void {
    const continued = readNewSessionDraftFromRepository(draft)?.continuedSession;
    if (!continued?.waiting) return;
    writeNewSessionContinuedSessionToRepository({ ...draft, continuedSession: { ...continued,
        waiting: { ...continued.waiting, messages: change(continued.waiting.messages) } } });
}

/** False when the person changed the message's words here, so they aren't found as they came. */
function removeFromForm(draft: Draft, message: WaitingMessage): boolean {
    const owner = createNewSessionComposerDocumentOwner({ scope: draft.scope, ref: { kind: 'newSession', instanceId: draft.draftId } });
    const document = owner.read().document;
    const attachments = document.composerAttachments.filter(item => !message.attachmentInstanceIds?.includes(item.instanceId));
    const range = findParagraphs(document.text, message.text);
    owner.replaceDocument({
        text: range ? document.text.slice(0, range.start) + document.text.slice(range.end) : document.text,
        structuredInputMentions: !range ? document.structuredInputMentions : document.structuredInputMentions.flatMap(mention =>
            mention.end <= range.start ? [mention] : mention.start < range.end ? []
                : [{ ...mention, start: mention.start - (range.end - range.start), end: mention.end - (range.end - range.start) }]),
        composerAttachments: attachments,
    });
    return range !== null || !message.text.trim();
}

/** Where the text stands as whole paragraphs, with the blank line that joined it to its neighbour. */
function findParagraphs(text: string, wanted: string): Readonly<{ start: number; end: number }> | null {
    if (!wanted.trim()) return null;
    let range: Readonly<{ start: number; end: number }> | null = null;
    for (let start = text.indexOf(wanted); start >= 0; start = text.indexOf(wanted, start + 1)) {
        const end = start + wanted.length;
        const first = start === 0;
        if (!first && !text.startsWith('\n\n', start - 2) || end < text.length && !text.startsWith('\n\n', end)) continue;
        if (range) return null;
        range = end < text.length ? { start, end: end + 2 } : { start: first ? 0 : start - 2, end };
    }
    return range;
}
