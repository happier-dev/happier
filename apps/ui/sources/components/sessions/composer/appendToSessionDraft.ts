import type { ComposerTransactionResultV1 } from '@happier-dev/protocol/plugins/ui/composer';
import type { ExactSessionMachineTargetIdentity } from '@/sync/ops/sessionMachineTarget';
import { admitComposerDraftItems, type AdmittedComposerDraftItems, type ComposerDraftAppendItem } from './admitComposerDraftItems';
import { projectAttachmentDraftToAgentInputRowItem } from '../attachments/attachmentDraftPresentation';
import { selectComposerAttachmentDrafts, type ComposerAttachmentReference } from '../attachments/attachmentDraftModel';
import {
    appendDurableAttachmentDraftsForKey, getAttachmentDraftsSnapshotForKey, loadAttachmentDraftsForKey,
    retainAttachmentDraftsForKey, settleAttachmentDraftsForKey, writeAttachmentDraftsForKey,
} from '../attachments/attachmentDraftMemoryStore';
import { resolveSessionAttachmentDraftScope, sessionAttachmentDraftKey } from '../attachments/sessionAttachmentDraftStore';
import { insertComposerAttachmentReferences } from '../presentation/sessionComposerPresentationTargets';
import { readAgentInputImageNumbers } from '../agentInput/agentInputContracts';
import type { SessionComposerDocumentBinding } from './existingSessionComposerDocumentOwner';
import type { ComposerPresentationDocumentMutation } from './composerDocumentOwner';
import { getActiveServerAccountScope } from '@/sync/domains/scope/activeServerAccountScope';
import { areServerAccountScopesEqual } from '@/sync/domains/scope/serverAccountScope';

// Prepared images arrive as memory bytes or a native URI. Raw web File picking
// keeps its existing hook-owned preview lifetime rather than creating one here.
export type SessionDraftAppendItem = ComposerDraftAppendItem;
export type SessionDraftAppendInput = Readonly<{
    sessionTarget: ExactSessionMachineTargetIdentity;
    items: readonly SessionDraftAppendItem[];
    note?: string;
    windowText?: Readonly<{ text: string; name: string }>;
    sessionBinding?: SessionComposerDocumentBinding;
    discussionSource?: ComposerPresentationDocumentMutation['sessionDiscussionSelectionSourceV1'];
}>;
export type SessionDraftAppendResult = Exclude<ComposerTransactionResultV1, { status: 'applied' }>
    | (Extract<ComposerTransactionResultV1, { status: 'applied' }> & Readonly<{
        attachmentIds: readonly string[];
        imageNumbers: readonly number[];
    }>);

/** Main-renderer append owner; callers resolve native capture references before entering. */
export async function appendToSessionDraft(input: SessionDraftAppendInput): Promise<SessionDraftAppendResult> {
    const admission = admitComposerDraftItems(input);
    if (admission.status !== 'admitted') return admission;
    return appendComposerDraft(input, admission, 'stage');
}

type ComposerDraftAppendTarget = Pick<SessionDraftAppendInput, 'sessionBinding' | 'discussionSource'> & {
    sessionTarget: Pick<ExactSessionMachineTargetIdentity, 'serverId' | 'accountId' | 'sessionId'>;
};

/** An admitted handoff settles its media before publishing the document that refers to it. */
export function appendAdmittedToSessionDraft(input: ComposerDraftAppendTarget, admission: AdmittedComposerDraftItems): Promise<SessionDraftAppendResult> {
    return appendComposerDraft(input, admission, 'settle');
}

async function appendComposerDraft(
    input: ComposerDraftAppendTarget, admission: AdmittedComposerDraftItems, delivery: 'stage' | 'settle',
): Promise<SessionDraftAppendResult> {
    // Authorize the newly needed local byte read before binding a draft key.
    if (admission.drafts.length > 0) {
        const scope = input.sessionBinding ? input.sessionBinding.scope : getActiveServerAccountScope();
        if (!areServerAccountScopesEqual(scope, input.sessionTarget) || input.sessionBinding?.isCurrent() === false) {
            return { status: 'composerUnavailable' };
        }
    }
    const key = admission.drafts.length > 0 ? sessionAttachmentDraftKey(resolveSessionAttachmentDraftScope(input.sessionTarget)) : null;
    const release = key ? retainAttachmentDraftsForKey(key) : undefined;
    let published = false;
    try {
        if (key) {
            if (delivery === 'settle') await appendDurableAttachmentDraftsForKey(key, admission.drafts);
            else await loadAttachmentDraftsForKey(key);
        }
        let references: readonly ComposerAttachmentReference[] = [];
        const result = insertComposerAttachmentReferences({ ref: { kind: 'session', sessionId: input.sessionTarget.sessionId },
            scope: input.sessionTarget, items: admission.items, placement: 'appendParagraph', sessionBinding: input.sessionBinding,
            discussionSource: input.discussionSource, onAppliedReferences: value => { references = value; } });
        if (result.status !== 'applied') return result;
        published = true;
        if (!key) return { ...result, attachmentIds: [], imageNumbers: [] };
        let drafts = getAttachmentDraftsSnapshotForKey(key);
        if (delivery === 'stage') {
            drafts = [...drafts, ...admission.drafts];
            writeAttachmentDraftsForKey(key, drafts);
        }
        const liveDrafts = selectComposerAttachmentDrafts(drafts, references);
        const imageNumbers = readAgentInputImageNumbers(liveDrafts.map(projectAttachmentDraftToAgentInputRowItem));
        return { ...result, attachmentIds: admission.drafts.map(draft => draft.id),
            imageNumbers: admission.drafts.flatMap(draft => {
                const number = imageNumbers.get(draft.id);
                return number === undefined ? [] : [number];
            }) };
    } finally {
        if (key && delivery === 'settle' && !published) settleAttachmentDraftsForKey(key, admission.drafts);
        release?.();
    }
}
