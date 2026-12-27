import * as React from 'react';
import { useShallow } from 'zustand/react/shallow';

import { compareTurnChangeSetChronology } from '@happier-dev/protocol/sessions/changes/mergeTurnChangeSets';
import type { SessionChangeSet, TurnChangeSet } from '@happier-dev/protocol/sessions/changes/types';
import type { TranscriptAccountActor } from '@happier-dev/session-core/messages';

import { useSessionMessages, useSessionSelector } from '@/sync/domains/state/storage';
import { readStoredSessionMessagesForAddress } from '@/sync/domains/messages/readStoredSessionMessagesForAddress';
import {
    areSessionAddressesEqual,
    normalizeSessionAddress,
    type SessionAddress,
} from '@/sync/domains/session/sessionAddress';

import { deriveLatestTurnScopedChangeSet } from '../derivation/deriveLatestTurnScopedChangeSet';
import { deriveFileChangeDiff } from '../derivation/deriveFileChangeDiff';
import { deriveSessionChangeSet } from '../derivation/deriveSessionChangeSet';
import { deriveTurnChangeSetsFromMessages } from '../derivation/deriveTurnChangeSetsFromMessages';
import { deriveTurnRequesters } from '../derivation/deriveTurnRequesters';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';

type UseDerivedSessionChangeSetResult = Readonly<{
    turnChangeSets: readonly TurnChangeSet[];
    /** The presented turn: `presentedTurnId` when given, otherwise the Session's latest turn. */
    latestTurnId: string | null;
    /** The Session's canonical latest turn, whatever turn is presented. */
    sessionLatestTurnId: string | null;
    latestTurnChangeSet: TurnChangeSet | null;
    latestTurnScopedChangeSet: SessionChangeSet | null;
    sessionChangeSet: SessionChangeSet | null;
    latestTurnDiffByPath: ReadonlyMap<string, string | null> | null;
    latestTurnAgentReportedDiffByPath: ReadonlyMap<string, string | null> | null;
    latestTurnCheckpointDiffByPath: ReadonlyMap<string, string | null> | null;
    providerDiffByPath: ReadonlyMap<string, string | null> | null;
    turnRequestersById: ReadonlyMap<string, TranscriptAccountActor | null>;
}>;

const EMPTY_TURN_REQUESTERS: ReadonlyMap<string, TranscriptAccountActor | null> = new Map();

function buildDiffByPath(changeSet: SessionChangeSet | null): ReadonlyMap<string, string | null> | null {
    if (!changeSet) return null;
    // Preserve explicit unavailable entries: review must not replace scoped evidence with SCM.
    const entries = changeSet.files.map((file) => [file.filePath, deriveFileChangeDiff(file)] as const);
    return entries.length > 0 ? new Map(entries) : null;
}

export type UseDerivedSessionChangeSetOptions = Readonly<{
    /**
     * Present this turn's evidence in the `latestTurn*` fields instead of the latest turn's (a turn
     * card's link opens that exact turn). A turn without published evidence presents nothing.
     */
    presentedTurnId?: string | null;
    /**
     * Whether to compute per-file diff maps (`latestTurnDiffByPath`, `latestTurnAgentReportedDiffByPath`,
     * `latestTurnCheckpointDiffByPath`, `providerDiffByPath`) and `latestTurnScopedChangeSet`.
     * Defaults to `true`; consumers that only read `sessionChangeSet.turns` and `turnRequestersById`
     * pass `false` to skip O(4 * F) diff derivation.
     */
    includeDiffs?: boolean;
    /** Derive evidence only for the named turn and omit the Session range and requester index. */
    presentedTurnOnly?: boolean;
}>;

export function useDerivedSessionChangeSet(
    address: SessionAddress | null,
    repoRootPath?: string | null,
    options?: UseDerivedSessionChangeSetOptions,
): UseDerivedSessionChangeSetResult {
    const includeDiffs = options?.includeDiffs !== false;
    const presentedTurnOnly = options?.presentedTurnOnly === true;
    const presentedTurnId = typeof options?.presentedTurnId === 'string' && options.presentedTurnId.trim().length > 0
        ? options.presentedTurnId.trim()
        : null;
    const evidenceTurnId = presentedTurnOnly ? presentedTurnId : null;
    const requestedAddress = React.useMemo(
        () => normalizeSessionAddress(address?.serverId, address?.sessionId),
        [address?.serverId, address?.sessionId],
    );
    const sessionId = requestedAddress?.sessionId ?? '';
    const session = useSessionSelector(sessionId, undefined, useShallow(row => row && ({
        serverId: row.serverId,
        latestTurnId: row.latestTurnId,
        sessionTurns: row.sessionTurns,
        metadata: readSessionOwnerMetadataView(row),
    })));
    // Change sets read tool and user rows only; streamed agent text never changes them.
    const { messages: storedMessages } = useSessionMessages(sessionId, {
        enabled: requestedAddress !== null,
        textUpdates: false,
    });

    const storedServerId = session?.serverId;
    const hasStoredSession = session !== null;
    const messages = React.useMemo(() => readStoredSessionMessagesForAddress(
        {
            sessions: sessionId && hasStoredSession ? { [sessionId]: { serverId: storedServerId } } : {},
            sessionMessages: sessionId ? { [sessionId]: { messages: storedMessages } } : {},
        },
        requestedAddress,
    ), [requestedAddress, hasStoredSession, storedServerId, sessionId, storedMessages]);

    const exactSession = React.useMemo(() => {
        if (!requestedAddress || !session) return null;
        const storedAddress = normalizeSessionAddress(session.serverId, sessionId);
        return areSessionAddressesEqual(storedAddress, requestedAddress) ? session : null;
    }, [requestedAddress, session, sessionId]);

    const turnChangeSets = React.useMemo(() => {
        if (presentedTurnOnly && !evidenceTurnId) return [];
        return deriveTurnChangeSetsFromMessages(messages, evidenceTurnId, exactSession?.sessionTurns);
    }, [messages, evidenceTurnId, presentedTurnOnly, exactSession?.sessionTurns]);

    const turnRequestersById = React.useMemo(() => {
        if (presentedTurnOnly) return EMPTY_TURN_REQUESTERS;
        return deriveTurnRequesters(exactSession?.sessionTurns?.turns ?? [], messages);
    }, [exactSession?.sessionTurns?.turns, messages, presentedTurnOnly]);

    const latestTurnChangeSet = React.useMemo(() => {
        if (presentedTurnId) return turnChangeSets.find((turn) => turn.turnId === presentedTurnId) ?? null;
        const latestTurnId = exactSession?.latestTurnId;
        if (typeof latestTurnId === 'string' && latestTurnId.trim().length > 0) {
            // Empty and unavailable turns publish lifecycle facts without a Diff transcript row.
            return turnChangeSets.find((turn) => turn.turnId === latestTurnId) ?? null;
        }
        // "Latest" is canonical turn identity, not transcript arrival order: a turn's evidence can
        // be published after a later turn's, and the presented scope must still be the later turn.
        // Retain evidence chronology for Sessions whose host has not supplied lifecycle identity.
        return turnChangeSets.reduce<TurnChangeSet | null>((latest, turn) => (
            latest === null || compareTurnChangeSetChronology(latest, turn) <= 0 ? turn : latest
        ), null);
    }, [exactSession?.latestTurnId, presentedTurnId, turnChangeSets]);

    const sessionChangeSet = React.useMemo(() => {
        if (presentedTurnOnly) return null;
        return deriveSessionChangeSet({
            sessionId,
            repoRootPath,
            metadata: exactSession?.metadata,
            turnChangeSets,
        });
    }, [
        exactSession?.metadata,
        presentedTurnOnly,
        sessionId,
        repoRootPath,
        turnChangeSets,
    ]);

    const latestTurnScopedChangeSet = React.useMemo(() => {
        if (!includeDiffs) return null;
        return deriveLatestTurnScopedChangeSet({
            sessionId,
            repoRootPath,
            latestTurnChangeSet,
        });
    }, [includeDiffs, latestTurnChangeSet, repoRootPath, sessionId]);

    const latestTurnDiffByPath = React.useMemo(() => {
        if (!includeDiffs) return null;
        return buildDiffByPath(latestTurnScopedChangeSet);
    }, [includeDiffs, latestTurnScopedChangeSet]);

    const latestTurnAgentReportedDiffByPath = React.useMemo(() => {
        if (!includeDiffs) return null;
        return buildDiffByPath(deriveLatestTurnScopedChangeSet({
            sessionId,
            repoRootPath,
            latestTurnChangeSet,
            evidenceScope: 'agent_reported',
        }));
    }, [includeDiffs, latestTurnChangeSet, repoRootPath, sessionId]);

    const latestTurnCheckpointDiffByPath = React.useMemo(() => {
        if (!includeDiffs) return null;
        return buildDiffByPath(deriveLatestTurnScopedChangeSet({
            sessionId,
            repoRootPath,
            latestTurnChangeSet,
            evidenceScope: 'checkpoint',
        }));
    }, [includeDiffs, latestTurnChangeSet, repoRootPath, sessionId]);

    const providerDiffByPath = React.useMemo(() => {
        if (!includeDiffs) return null;
        return buildDiffByPath(sessionChangeSet);
    }, [includeDiffs, sessionChangeSet]);

    return {
        turnChangeSets,
        latestTurnId: presentedTurnId ?? exactSession?.latestTurnId ?? null,
        sessionLatestTurnId: exactSession?.latestTurnId ?? null,
        latestTurnChangeSet,
        latestTurnScopedChangeSet,
        sessionChangeSet,
        latestTurnDiffByPath,
        latestTurnAgentReportedDiffByPath,
        latestTurnCheckpointDiffByPath,
        providerDiffByPath,
        turnRequestersById,
    };
}
