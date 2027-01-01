import * as React from 'react';
import { canonicalSessionDraftAddressV2 } from '@happier-dev/protocol/drafts/sessionDraftsV2';
import { useAttachmentDraftManager } from '@/components/sessions/attachments/useAttachmentDraftManager';
import { serverAccountScopedResourceKey, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import type { DiscussionDraftAddress } from './useDiscussionDraft';
import { prepareAttachmentPayloads, type PreparedAttachmentPayloads } from '@/sync/domains/attachments/prepareAttachmentPayloads';
import { assertAttachmentDraftSourcesAvailable, type AttachmentDraft } from '@/components/sessions/attachments/attachmentDraftModel';
import { areAttachmentDraftsLoadedForKey, bindAttachmentDraftPersistence, loadAttachmentDraftsForKey } from '@/components/sessions/attachments/attachmentDraftMemoryStore';
import type { DiscussionMutationStatus } from '@/sync/ops/discussions/discussionRepository';
import type { PreparedAttachmentSource } from '@/sync/domains/attachments/prepareAttachmentPayloads';
import { discussionFailureLabel } from './discussionFailureLabel';

export type DiscussionAttachmentSubmission = PreparedAttachmentPayloads & Readonly<{ drafts: readonly AttachmentDraft[] }>;
type PreparationOptions = Omit<Parameters<typeof prepareAttachmentPayloads>[0], 'drafts' | 'maxFileBytes'>;

export type DiscussionAttachmentDraftOptions = Readonly<{
    scope: ServerAccountScope;
    address: DiscussionDraftAddress;
    enabled: boolean;
    maxFileBytes: number;
    onPickedDrafts?: Parameters<typeof useAttachmentDraftManager>[0]['onPickedDrafts'];
    onRemoveDraft?: Parameters<typeof useAttachmentDraftManager>[0]['onRemoveDraft'];
}>;

/** The draft came from another device, which still holds the file. */
export const ATTACHMENT_NOT_ON_THIS_DEVICE = 'attachment_not_on_this_device';

/** The mounted Discussion document binds the existing shared intake owner. */
export function useDiscussionAttachmentDrafts(options: DiscussionAttachmentDraftOptions) {
    const key = serverAccountScopedResourceKey(options.scope, canonicalSessionDraftAddressV2(options.address));
    // The draft's text keeps each file's chip, so the files have to outlive a reload too.
    bindAttachmentDraftPersistence(key, options.scope);
    const mountedKey = React.useRef(key);
    const mounted = React.useRef(true);
    const manager = useAttachmentDraftManager({ enabled: options.enabled, maxFileBytes: options.maxFileBytes,
        memoryKey: key,
        onPickedDrafts: options.onPickedDrafts, onRemoveDraft: options.onRemoveDraft });
    const { getDraftsSnapshot, applyDraftPatch, removeSubmittedDrafts, retainDraftsForSubmit } = manager;
    // A send may finish after the person left: its files stay in memory until then, so its success still removes them.
    const sendHold = React.useMemo<{ release?: () => void }>(() => ({}), [key]);
    React.useLayoutEffect(() => {
        mounted.current = true;
        mountedKey.current = key;
        return () => { mounted.current = false; };
    }, [key]);
    const settleSubmission = React.useCallback((drafts: readonly AttachmentDraft[], status: DiscussionMutationStatus, errorCode?: string) => {
        // The captured manager settles its original memory address even after
        // navigation; it never consults a successor tray's mutable key.
        if (status === 'observed_success') { removeSubmittedDrafts(drafts); sendHold.release?.(); sendHold.release = undefined; return; }
        const failed = (status === 'failed' || status === 'outcome_unknown') && errorCode !== 'canceled';
        // The tray says the reason a person can act on (the repository's refusal vocabulary), not the code.
        const error = failed ? discussionFailureLabel(status === 'outcome_unknown' ? 'outcome_unknown' : errorCode ?? 'outcome_unknown') : undefined;
        for (const draft of drafts) applyDraftPatch(draft.id, {
            status: failed ? 'error' : status === 'sending' ? 'uploading' : 'pending',
            error,
            uploadProgress: undefined,
        }, draft.source);
    }, [applyDraftPatch, removeSubmittedDrafts, sendHold]);
    const prepareSubmission = React.useCallback(async ({ namedFileIds, ...input }: PreparationOptions & Readonly<{
        /** The files the text names; each of them has to be on this device. */
        namedFileIds?: readonly string[];
    }> = {}): Promise<DiscussionAttachmentSubmission> => {
        const isCurrent = () => mounted.current && mountedKey.current === key && input.isCurrent?.() !== false;
        if (!isCurrent() || input.signal?.aborted) throw Object.assign(new Error('Attachment preparation canceled'), { code: 'canceled' });
        if (!options.enabled) throw Object.assign(new Error('Attachment intake is unavailable'), { code: 'unsupported_action' });
        // The text already names files this device is still reading; if it can't read them, nothing is sent without them.
        if (!areAttachmentDraftsLoadedForKey(key)) await loadAttachmentDraftsForKey(key);
        const drafts = getDraftsSnapshot();
        if (namedFileIds?.some(id => !drafts.some(draft => draft.id === id))) {
            throw Object.assign(new Error('A named file is not on this device'), { code: ATTACHMENT_NOT_ON_THIS_DEVICE });
        }
        // The row already asks to attach a missing file again; sending would turn it into an empty one.
        assertAttachmentDraftSourcesAvailable(drafts);
        sendHold.release ??= retainDraftsForSubmit();
        settleSubmission(drafts, 'sending');
        try {
            const prepared = await prepareAttachmentPayloads({ ...input, drafts, maxFileBytes: options.maxFileBytes, isCurrent });
            return { ...prepared, drafts };
        } catch (error) {
            const code = error instanceof Error && 'code' in error && typeof error.code === 'string' ? error.code
                : input.signal?.aborted ? 'canceled' : 'attachment_source_unavailable';
            settleSubmission(drafts, 'failed', code);
            throw error;
        }
    }, [getDraftsSnapshot, key, options.enabled, options.maxFileBytes, retainDraftsForSubmit, sendHold, settleSubmission]);
    return { ...manager, prepareSubmission, settleSubmission };
}

/**
 * What a send hands its page: the process-local sources for the create/post, and the captured tray
 * settlement (an observed success removes only these files; a refusal keeps them with its reason).
 */
export type DiscussionAttachmentSendSubmission = Readonly<{
    sources: readonly PreparedAttachmentSource[];
    settle: (status: DiscussionMutationStatus, errorCode?: string) => void;
}>;
