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
import { readNewSessionDraftFromRepository, writeNewSessionContinuedSessionToRepository } from '@/components/sessions/composer/newSessionDraftRepositoryAdapter';
import { isNewSessionDraftListed, listNewSessionDraftProjections } from '@/sync/ops/sessionDrafts/sessionDraftRepository';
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

/** The person's newest unsent draft that continues this Session. It may hold messages that are no longer in there. */
function findUnsentContinuation(scope: ServerAccountScopeLifetime['scope'], sourceSessionId: string) {
    const listed = listNewSessionDraftProjections(scope).filter(isNewSessionDraftListed)
        .sort((left, right) => right.updatedAt - left.updatedAt);
    for (const { draftId } of listed) {
        const continued = readNewSessionDraftFromRepository({ scope, draftId })?.continuedSession;
        if (continued?.sourceContext.continuation && !continued.historyRemoved
            && continued.sourceContext.sourceSessionId === sourceSessionId) return { draftId, continued };
    }
    return null;
}

/**
 * Opens the canonical durable New Session draft with a source Session
 * attached as a continuation recipe.
 *
 * Configuration and the recipe are written before navigation through the seed settlement, so the child starts on the
 * source Session's Agent, model, machine and folder with every one of them editable.
 */
export async function openNewSessionSourceContextNavigation(params: Readonly<{
    sourceSessionId: string;
    forkPoint: SessionForkPoint;
    serverId: string | null;
    accountLifetime?: ServerAccountScopeLifetime | null;
    /** Restored user text from an editable fork point or a refused Send. */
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
    const open = (draftId: string) => {
        const href: NewSessionSourceContextNavigation = {
            pathname: '/new', params: {
                draftId, draftServerId: lifetime.scope.serverId, draftAccountId: lifetime.scope.accountId, spawnServerId: serverId,
                ...(params.openMachinePicker ? { openMachinePicker: '1' } : {}),
            },
        };
        if (!interceptNewSessionEntry(href)) params.navigateToNewSession(href);
    };
    const waiting = params.waitingMessages;
    const unsent = params.continuation ? findUnsentContinuation(lifetime.scope, params.sourceSessionId) : null;
    if (unsent) {
        const held = unsent.continued.waiting;
        // What waits there since then isn't in this draft.
        if (waiting && !held?.someStay && (waiting.someStay || waiting.messages.some(message =>
            !held?.messages.some(item => item.localId === message.localId)))) {
            writeNewSessionContinuedSessionToRepository({ scope: lifetime.scope, draftId: unsent.draftId,
                continuedSession: { ...unsent.continued, waiting: { messages: held?.messages ?? [], someStay: true } } });
        }
        open(unsent.draftId);
        return { kind: 'opened', draftId: unsent.draftId, destination: 'newSession' } as const;
    }
    const draftFiles = params.withDraftFiles
        ? await readDraftFilesForNewSession(resolveSessionAttachmentDraftScope({ serverId,
            accountId: lifetime.scope.accountId, sessionId: params.sourceSessionId }))
        : [];
    const restoredText = params.restoredDraftText?.trim() ? projectInlineReferenceLabelsV1(params.restoredDraftText) : '';
    return openSessionAuthoringSeed({
        ...(params.continuation ? { continuation: waiting && (waiting.messages.length > 0 || waiting.someStay)
            ? { waiting: { messages: [...waiting.messages], someStay: waiting.someStay } } : {} } : {}),
        sourceSession: { serverId, sessionId: params.sourceSessionId },
        replay: params.forkPoint,
        // The seed carries words only, so a reference in them keeps its name.
        seed: restoredText ? { prompt: restoredText } : {},
        accountLifetime: lifetime,
        scope: lifetime.scope, isCurrent: lifetime.isCurrent, createDraftId: params.createDraftId,
        navigateToNewSession: ({ draftId }) => {
            if (waiting && waiting.messages.length > 0) {
                createNewSessionComposerDocumentOwner({ scope: lifetime.scope, ref: { kind: 'newSession', instanceId: draftId } })
                    .replaceDocument(restoredText
                        ? { ...waiting.document, text: `${waiting.document.text}\n\n${restoredText}` }
                        : waiting.document);
            }
            if (draftFiles.length > 0) {
                writeNewSessionAttachmentDrafts(resolveNewSessionDraftAttachmentFlowId(draftId), draftFiles, lifetime.scope);
            }
            open(draftId);
        },
    });
}
