import * as React from 'react';
import { useShallow } from 'zustand/react/shallow';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { getSessionDraftSnapshot, subscribeSessionDraft, type SessionDraftSnapshot } from '@/sync/ops/sessionDrafts/sessionDraftRepository';
import { selectSessionDraftSyncBadgeStatus, type SessionDraftSyncBadgeStatus } from '@/components/sessions/drafts/sessionDraftStatusPresentation';
import { readNewSessionDraftAttachmentSeeds } from '@/components/sessions/composer/newSessionDraftRepositoryAdapter';
import { getSessionDraftDocumentFieldValue } from '@/sync/ops/sessionDrafts/sessionDraftDocumentFields';
import {
    readNewSessionDraftIdentity,
    readNewSessionDraftTitle,
    type NewSessionDraftIdentity,
} from '@/components/sessions/drafts/newSessionDraftPresentation';

type NewSessionDraftPresentation = Readonly<Pick<SessionDraftSnapshot, 'materialized' | 'conflict'> & {
    intro?: NonNullable<SessionDraftSnapshot['localSupplement']['newSessionLocalState']>['intro'];
    /** Only the status the badge shows: `pending` flips with every remote flush of a typing burst. */
    badgeStatus: SessionDraftSyncBadgeStatus | null;
    launchUserAttemptId: string | null;
    authoringOrigin: NonNullable<SessionDraftSnapshot['localSupplement']['newSessionLocalState']>['authoringOrigin'];
    /** The item the draft was opened from: its first attached item's label (pasted media is not an item). */
    subjectLabel: string | null;
}>;

function readLabel(presentation: unknown): string | null {
    const label = presentation && typeof presentation === 'object' ? (presentation as { label?: unknown }).label : null;
    return typeof label === 'string' && label.trim().length > 0 ? label : null;
}

function readSubjectLabel(snapshot: SessionDraftSnapshot): string | null {
    const attachments = getSessionDraftDocumentFieldValue(snapshot.document, { kind: 'composer', field: 'attachments' });
    for (const entry of Array.isArray(attachments) ? attachments : []) {
        if (!entry || typeof entry !== 'object' || 'content' in entry) continue;
        const label = readLabel((entry as { presentation?: unknown }).presentation);
        if (label) return label;
    }
    // A seed the mounted composer has not admitted yet already names its item.
    for (const seed of readNewSessionDraftAttachmentSeeds(snapshot)) {
        const label = readLabel(seed.value.presentation);
        if (label) return label;
    }
    return null;
}

/** Draft presentation above the editor is independent of the model's authoring inputs. */
export function useNewSessionDraftPresentation(scope: ServerAccountScope | null, draftId: string): NewSessionDraftPresentation | null {
    const address = React.useMemo(() => ({ kind: 'newSession' as const, draftId }), [draftId]);
    const subscribe = React.useCallback((listener: () => void) => (
        scope ? subscribeSessionDraft(scope, address, listener) : () => undefined
    ), [address, scope]);
    // The repository must publish real text edits to its editor. The surrounding
    // screen needs only chrome/custody facts, never that document or revision.
    const selectPresentation = useShallow((snapshot: SessionDraftSnapshot | null): NewSessionDraftPresentation | null => snapshot ? {
        ...(snapshot.localSupplement.newSessionLocalState?.intro === undefined ? {} : {
            intro: snapshot.localSupplement.newSessionLocalState.intro,
        }),
        materialized: snapshot.materialized,
        badgeStatus: selectSessionDraftSyncBadgeStatus(snapshot),
        conflict: snapshot.conflict,
        launchUserAttemptId: snapshot.localSupplement.launchUserAttemptId ?? null,
        authoringOrigin: snapshot.localSupplement.newSessionLocalState?.authoringOrigin,
        subjectLabel: readSubjectLabel(snapshot),
    } : null);
    const getSnapshot = React.useCallback(() => selectPresentation(scope ? getSessionDraftSnapshot(scope, address) : null), [address, scope, selectPresentation]);
    return React.useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/** Read the draft once to present an Action targeting it. Deletion uses the same title as the row. */
export function getNewSessionDraftActionIdentity(
    scope: ServerAccountScope | null,
    draftId: string,
    useRowTitle: boolean,
): NewSessionDraftIdentity & Readonly<{ subject: string | null }> {
    const snapshot = scope ? getSessionDraftSnapshot(scope, { kind: 'newSession', draftId }) : null;
    const identity = readNewSessionDraftIdentity(snapshot?.document);
    if (!useRowTitle || !snapshot) return { ...identity, subject: identity.name };
    const value = getSessionDraftDocumentFieldValue(snapshot.document, { kind: 'composer', field: 'text' });
    const prompt = typeof value === 'string' ? value : '';
    // The row's own name, never an attached item's label (a page, a PR); an unnamed draft has no subject.
    return { ...identity, subject: readNewSessionDraftTitle(snapshot, prompt) };
}

/** The folded composer's identity and text marker, without subscribing it to every draft edit. */
export function useNewSessionDraftDockPresentation(
    scope: ServerAccountScope | null,
    draftId: string | null,
    includeText = false,
): Readonly<{ hasText: boolean; text?: string; /** A start from this draft is not settled: its computer, or the message it sent, is still here. */ startUnsettled: boolean; launchRequestId: string | null } & NewSessionDraftIdentity> {
    const subscribe = React.useCallback((listener: () => void) => (
        scope && draftId ? subscribeSessionDraft(scope, { kind: 'newSession', draftId }, listener) : () => undefined
    ), [draftId, scope]);
    const selectPresentation = useShallow((snapshot: SessionDraftSnapshot | null) => {
        const text = snapshot ? getSessionDraftDocumentFieldValue(snapshot.document, { kind: 'composer', field: 'text' }) : null;
        return {
            hasText: typeof text === 'string' && text.trim().length > 0,
            ...(includeText ? { text: typeof text === 'string' ? text : '' } : {}),
            launchRequestId: snapshot?.localSupplement.launchUserAttemptId ?? null,
            startUnsettled: Boolean(snapshot?.localSupplement.newSessionLocalState?.managedMachineAcquisition
                || snapshot?.localSupplement.launchUserAttemptId),
            ...readNewSessionDraftIdentity(snapshot?.document),
        };
    });
    const getSnapshot = React.useCallback(() => selectPresentation(scope && draftId
        ? getSessionDraftSnapshot(scope, { kind: 'newSession', draftId }) : null), [draftId, scope, selectPresentation]);
    return React.useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
