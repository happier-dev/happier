import type { SessionForkPoint } from '@happier-dev/protocol/sessions/fork';

import { projectInlineReferenceLabelsV1 } from '@happier-dev/protocol/sessions/messages/sessionInputReferenceProjectionV1';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { openSessionAuthoringSeed } from '@/sync/ops/actions/openSessionAuthoringSeed';
import type { AttachmentDraft } from '@/components/sessions/attachments/attachmentDraftModel';
import { loadAttachmentDraftsForKey, retainAttachmentDraftsForKey } from '@/components/sessions/attachments/attachmentDraftMemoryStore';
import { readSessionAttachmentDrafts, resolveSessionAttachmentDraftScope, sessionAttachmentDraftKey,
    type SessionAttachmentDraftScope } from '@/components/sessions/attachments/sessionAttachmentDraftStore';
import { writeNewSessionAttachmentDrafts } from '@/components/sessions/new/attachments/newSessionAttachmentDraftStore';
import { resolveNewSessionDraftAttachmentFlowId } from '@/components/sessions/new/attachments/newSessionDraftAttachmentFlowId';
import { createNewSessionComposerDocumentOwner } from '@/components/sessions/composer/newSessionComposerDocumentOwner';
import type { WaitingMessagesForNewSession } from '@/components/sessions/pending/waitingMessagesForNewSession';
import { interceptNewSessionEntry } from './newSessionEntry';

export type NewSessionSourceContextNavigation = Readonly<{
    pathname: '/new';
    params: Readonly<Record<string, string>>;
}>;

/** The files of a Session's draft without their uploads, which belong to that Session. */
async function readDraftFilesForNewSession(source: SessionAttachmentDraftScope): Promise<readonly AttachmentDraft[]> {
    const key = sessionAttachmentDraftKey(source);
    const release = retainAttachmentDraftsForKey(key);
    try {
        // A failed read of the saved files is told by the draft store; files picked since are still here.
        await loadAttachmentDraftsForKey(key).catch(() => undefined);
        return readSessionAttachmentDrafts(source).map(draft => draft.errorCode === 'attachment_source_missing' ? draft : {
            id: draft.id, source: draft.source, status: 'pending',
            ...(draft.edit ? { edit: draft.edit } : {}),
            ...(draft.browserAnnotation ? { browserAnnotation: draft.browserAnnotation } : {}),
        });
    } finally {
        release();
    }
}

/**
 * Opens the canonical durable New Session draft with a source Session
 * attached as a continuation recipe.
 *
 * Configuration is written before navigation through the seed settlement.
 * Only the continuation recipe rides the incumbent one-shot channel, so the child starts on the source
 * Session's Agent, model, machine and folder with every one of them editable.
 */
export async function openNewSessionSourceContextNavigation(params: Readonly<{
    sourceSessionId: string;
    forkPoint: SessionForkPoint;
    serverId: string | null;
    accountLifetime?: ServerAccountScopeLifetime | null;
    /** Restored user text when the fork point is an editable user message. */
    restoredDraftText?: string | null;
    /** The restored text is the Session's own unsent draft: its files are copied along with it. */
    withDraftFiles?: true;
    /** Failed-start recovery opens the existing picker on the new editable draft. */
    openMachinePicker?: true;
    /**
     * Set only by Continue after a failed resume: the child is the same Session to the person,
     * so its "allow for this Session" rows move to it. Fork never sets it.
     */
    continuation?: true;
    /** The person's messages still waiting in the source Session: the draft holds them, ready to edit and send. */
    waitingMessages?: WaitingMessagesForNewSession;
    createDraftId?: () => string;
    navigateToNewSession: (route: NewSessionSourceContextNavigation) => void;
}>) {
    const lifetime = params.accountLifetime === undefined
        ? captureActiveServerAccountScopeLifetime()
        : params.accountLifetime;
    if (!lifetime || !lifetime.isCurrent()
        || !params.serverId || !areServerProfileIdentifiersEquivalent(lifetime.scope.serverId, params.serverId)) {
        return { kind: 'stale', reason: 'host_retired' } as const;
    }
    const serverId = params.serverId;
    const draftFiles = params.withDraftFiles
        ? await readDraftFilesForNewSession(resolveSessionAttachmentDraftScope({ serverId,
            accountId: lifetime.scope.accountId, sessionId: params.sourceSessionId }))
        : [];
    const waiting = params.waitingMessages;
    return openSessionAuthoringSeed({
        ...(waiting && (waiting.localIds.length > 0 || waiting.someStay)
            ? { carriedPendingMessages: { localIds: waiting.localIds, someStay: waiting.someStay } } : {}),
        sourceSession: { serverId, sessionId: params.sourceSessionId },
        replay: params.forkPoint,
        // The seed carries words only, so a reference in them keeps its name.
        seed: params.restoredDraftText?.trim() ? { prompt: projectInlineReferenceLabelsV1(params.restoredDraftText) } : {},
        accountLifetime: lifetime,
        scope: lifetime.scope, isCurrent: lifetime.isCurrent, createDraftId: params.createDraftId,
        navigateToNewSession: ({ draftId, dataId }) => {
            if (waiting && waiting.localIds.length > 0) {
                createNewSessionComposerDocumentOwner({ scope: lifetime.scope, ref: { kind: 'newSession', instanceId: draftId } })
                    .replaceDocument(waiting.document);
            }
            if (draftFiles.length > 0) {
                writeNewSessionAttachmentDrafts(resolveNewSessionDraftAttachmentFlowId(draftId), draftFiles, lifetime.scope);
            }
            const href: NewSessionSourceContextNavigation = {
                pathname: '/new', params: {
                    draftId, draftServerId: lifetime.scope.serverId, draftAccountId: lifetime.scope.accountId,
                    ...(dataId ? { dataId } : {}), ...(serverId ? { spawnServerId: serverId } : {}),
                    ...(params.continuation ? { continuation: '1' } : {}),
                    ...(params.openMachinePicker ? { openMachinePicker: '1' } : {}),
                },
            };
            if (!interceptNewSessionEntry(href)) params.navigateToNewSession(href);
        },
    });
}
