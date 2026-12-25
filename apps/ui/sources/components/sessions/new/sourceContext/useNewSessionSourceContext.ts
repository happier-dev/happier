import * as React from 'react';

import type { SessionSpawnSourceContextV1 } from '@happier-dev/protocol/sessions/creation/sessionSpawnSourceContextV1';

import type { AgentInputExtraActionPresentation } from '@/components/sessions/agentInput/agentInputContracts';
import { createSessionSourceContextActionChip } from '@/components/sessions/agentInput/definitions/createSessionSourceContextActionChip';
import { readNewSessionDraftFromRepository, writeNewSessionContinuedSessionToRepository } from '@/components/sessions/composer/newSessionDraftRepositoryAdapter';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import type { NewSessionDraft } from '@/sync/domains/state/persistence';
import { useSessionDisplayNameSource } from '@/sync/domains/state/storage';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { t } from '@/text';
import { getSessionName } from '@/utils/sessions/sessionUtils';

export type NewSessionSourceContextState = Readonly<{
    /** The continuation recipe the spawn must carry, or null for an ordinary new Session. */
    sourceContext: SessionSpawnSourceContextV1 | null;
    /** What a continued Session brings along and what of it stays, or null for any other draft. */
    carriedOver: string | null;
    /** The removable composer chip, or null when there is no source context. */
    presentation: AgentInputExtraActionPresentation | null;
    /**
     * True when the chosen target server is not the source Session's server.
     * V1 requires them to match, so authoring must say so rather than silently
     * dropping the recipe at submit.
     */
    serverMismatch: boolean;
    remove: () => void;
}>;

function normalize(value: string | null | undefined): string | null {
    if (typeof value !== 'string') return null;
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
}

/**
 * The Session a New Session draft continues from, as the draft keeps it: a reopened draft is the same form.
 *
 * Removal clears only this, so the Agent, model, machine, folder, permissions and
 * MCP selections the user already made are untouched.
 */
export function useNewSessionSourceContext(params: Readonly<{
    continued: NewSessionDraft['continuedSession'];
    /** The draft that keeps it; the source Session is on the same Home. */
    scope: ServerAccountScope | null;
    draftId: string;
    targetServerId: string | null;
}>): NewSessionSourceContextState {
    const { continued, scope, draftId } = params;
    const sourceServerId = normalize(scope?.serverId);
    const remove = React.useCallback(() => {
        const current = scope ? readNewSessionDraftFromRepository({ scope, draftId })?.continuedSession : undefined;
        if (scope && current) writeNewSessionContinuedSessionToRepository({ scope, draftId, continuedSession: { ...current, historyRemoved: true } });
    }, [draftId, scope]);

    const sourceContext = continued && !continued.historyRemoved ? continued.sourceContext : null;
    const sourceSession = useSessionDisplayNameSource(continued?.sourceContext.sourceSessionId ?? '', sourceServerId);
    const sourceSessionTitle = React.useMemo(() => {
        return sourceSession ? normalize(getSessionName(sourceSession, sourceServerId)) : null;
    }, [sourceServerId, sourceSession]);

    const targetServerId = normalize(params.targetServerId);
    const serverMismatch = Boolean(
        sourceContext
        && sourceServerId
        && targetServerId
        && !areServerProfileIdentifiersEquivalent(sourceServerId, targetServerId),
    );

    const presentation = React.useMemo(() => {
        if (!sourceContext) return null;
        return createSessionSourceContextActionChip({
            sourceSessionTitle,
            isMessageCutoff: sourceContext.forkPoint.type === 'seq',
            serverMismatch,
            onRemove: remove,
        });
    }, [remove, serverMismatch, sourceContext, sourceSessionTitle]);

    // The words the chip's detail says; a continued Session states them on the page itself.
    const session = sourceSessionTitle ?? t('session.sourceContext.unknownSession');
    const carriedOver = continued?.sourceContext.continuation ? [
        ...(sourceContext ? [t(sourceContext.forkPoint.type === 'seq'
            ? 'session.sourceContext.detailBodyAtMessage' : 'session.sourceContext.detailBodyLatest', { session })] : []),
        ...(continued.waiting?.messages.some(message => message.takenOut) ? [t('session.sourceContext.movedHere', { session })] : []),
        ...(continued.waiting?.someStay ? [t('session.sourceContext.someWaitingStay', { session })] : []),
    ].join(' ') || null : null;

    return { sourceContext, presentation, carriedOver, serverMismatch, remove };
}
