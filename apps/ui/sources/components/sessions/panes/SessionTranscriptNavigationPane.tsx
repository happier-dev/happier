import { formatAgentLikeIdForDisplay } from '@/agents/catalog/formatAgentLikeIdForDisplay';
import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { getAgentCore } from '@/agents/catalog/catalog';
import { useSessionMachineName } from '@/components/sessions/agents/presentation/useSessionMachineName';
import { getSessionStorageKind } from '@/sync/domains/session/sessionStorageKind';
import { buildLoadedMessageRow } from '@/components/sessions/transcript/navigation/buildTranscriptNavigationLoadedMessages';
import type { ReadTranscriptNavigationPinMessages } from '@/components/sessions/transcript/navigation/useTranscriptNavigationPinPreviews';
import { TranscriptNavigationPanel } from '@/components/sessions/transcript/navigation/TranscriptNavigationPanel';
import type { TranscriptNavigationFilter } from '@/components/sessions/transcript/navigation/transcriptNavigationFilters';
import type { TranscriptNavigationSessionStart } from '@/components/sessions/transcript/navigation/TranscriptNavigationEntryList';
import {
    awaitTranscriptNavigationJumpHandler,
    readTranscriptNavigationJumpHandler,
} from '@/components/sessions/transcript/navigation/transcriptNavigationPaneStore';
import type {
    TranscriptNavigationEntry,
    TranscriptNavigationEntryPressResult,
} from '@/components/sessions/transcript/navigation/transcriptNavigationTypes';
import { useSessionTranscriptNavigationEntries } from '@/components/sessions/transcript/navigation/useSessionTranscriptNavigationEntries';
import { useTranscriptNavigationSessionPresent } from '@/components/sessions/transcript/navigation/useTranscriptNavigationSessionPresent';
import {
    useTranscriptNavigationCurrentAnchorId,
    useTranscriptNavigationVisibleAnchorIds,
} from '@/components/sessions/transcript/viewport/visibility/transcriptNavigationVisibilityStore';
import { useShallow } from 'zustand/react/shallow';
import { readSessionPresentationAgentId } from '@/sync/domains/session/presentation/readSessionPresentationAgentId';
import type { Session } from '@/sync/domains/state/storageTypes';
import { useActiveServerAccountScope, useSessionSelector } from '@/sync/store/hooks';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { AppSessionTranscriptSourceProvider } from '@/components/sessions/transcript/source/appSessionTranscriptSource';
import { useSessionTranscriptSource } from '@/components/sessions/transcript/source/SessionTranscriptSourceContext';
import { t } from '@/text';
import { fireAndForget } from '@/utils/system/fireAndForget';

export type SessionTranscriptNavigationPaneProps = Readonly<{
    sessionId: string;
    serverId?: string | null;
    /**
     * Reveals the transcript before the jump lands. Hosts that replace the transcript with
     * this pane (the mobile right-panel route, a separate screen from the transcript) pass
     * their reveal; hosts that render it beside a live transcript (the desktop right pane)
     * pass nothing.
     */
    onRevealTranscript?: () => void;
    onRequestClose?: () => void;
    testIDPrefix?: string;
}>;

const stylesheet = StyleSheet.create((theme) => ({
    pane: {
        flex: 1,
        minHeight: 0,
        minWidth: 0,
    },
}));

function defaultTestIDPrefix(prefix: string | undefined): string {
    return prefix && prefix.trim().length > 0 ? prefix.trim() : 'session-transcript-navigation';
}

const NOT_FOUND_OUTCOME = Object.freeze({ status: 'not-found' as const });

function selectSessionStartFacts(session: Session | null) {
    if (!session) return { hasSession: false, createdAt: null as number | null, agentId: null as string | null };
    return {
        hasSession: true,
        createdAt: typeof session.createdAt === 'number' ? session.createdAt : null,
        agentId: readSessionPresentationAgentId(session),
    };
}

/** "Session started … · Claude on MacBook Pro": who ran it and where, when both are known. */
function useSessionStart(sessionId: string, serverId: string | undefined, machineName: string | null): TranscriptNavigationSessionStart | null {
    const { hasSession, createdAt, agentId } = useSessionSelector(sessionId, serverId, useShallow(selectSessionStartFacts));
    const agentLabel = React.useMemo(() => {
        const core = agentId ? getAgentCore(agentId) : null;
        return core ? formatAgentLikeIdForDisplay(core.id) : null;
    }, [agentId]);
    // Selected primitives only: heartbeats (activeAt/thinking) never wake this pane.
    return React.useMemo(() => {
        if (!hasSession) return null;
        const detail = agentLabel && machineName
            ? t('session.transcriptNavigation.agentOnMachine', { agent: agentLabel, machine: machineName })
            : agentLabel ?? machineName ?? null;
        return { atMs: createdAt, detail };
    }, [agentLabel, createdAt, hasSession, machineName]);
}

/**
 * Owns the navigation pane's data: it derives entries itself and reads the reader's current
 * position from the session's visibility store, so the pane is complete on a surface where
 * the transcript is unmounted or frozen. The transcript host stays the owner of the JUMP —
 * it is the only thing that can move a live viewport — and the pane reaches it through the
 * session's jump-handler registry at press time.
 */
export const SessionTranscriptNavigationPane = React.memo((props: SessionTranscriptNavigationPaneProps) => {
    const presented = useLayoutPresentationActive();
    return (
        <React.Activity mode={presented ? 'visible' : 'hidden'}>
            <AppSessionTranscriptSourceProvider key={props.sessionId} sessionId={props.sessionId} serverId={props.serverId}>
                <SessionTranscriptNavigationPaneContent {...props} />
            </AppSessionTranscriptSourceProvider>
        </React.Activity>
    );
});

type SessionTranscriptNavigationPanelWithPresenceProps = Omit<
    React.ComponentProps<typeof TranscriptNavigationPanel>,
    'newestTurn' | 'offline'
> & Readonly<{
    machineName: string | null;
}>;

/**
 * Isolates live session awareness / offline presence from the outline entry derivation,
 * so session heartbeats (activeAt) never re-run `useSessionTranscriptNavigationEntries`.
 */
const SessionTranscriptNavigationPanelWithPresence = React.memo(function SessionTranscriptNavigationPanelWithPresence(
    props: SessionTranscriptNavigationPanelWithPresenceProps,
) {
    const { machineName, ...panelProps } = props;
    const present = useTranscriptNavigationSessionPresent();
    const offline = React.useMemo(() => (present.offline ? {
        asOfMs: present.offlineSinceMs,
        reason: machineName
            ? t('session.transcriptNavigation.machineOffline', { machine: machineName })
            : t('session.transcriptNavigation.sessionOffline'),
    } : null), [machineName, present.offline, present.offlineSinceMs]);
    return (
        <TranscriptNavigationPanel
            {...panelProps}
            newestTurn={present.newestTurn}
            offline={offline}
        />
    );
});

function SessionTranscriptNavigationPaneContent(props: SessionTranscriptNavigationPaneProps) {
    const styles = stylesheet;
    const source = useSessionTranscriptSource();
    const testIDPrefix = defaultTestIDPrefix(props.testIDPrefix);
    const sessionId = props.sessionId;
    const onRevealTranscript = props.onRevealTranscript;
    const {
        hasEarlierTranscript,
        historyComplete,
        isLoaded,
        requestEarlierHistory,
        transcriptNavigationEntries,
    } = useSessionTranscriptNavigationEntries(sessionId);
    const activeEntryId = useTranscriptNavigationCurrentAnchorId(sessionId);
    const visibleEntryIds = useTranscriptNavigationVisibleAnchorIds(sessionId);
    const serverId = source.serverId ?? undefined;
    const scope = useActiveServerAccountScope();
    const storageKind = useSessionSelector(sessionId, serverId, getSessionStorageKind);
    const { ownerAccountId } = source.useAuthorship();
    const sessionRestart = source.useSessionRestart?.();
    const readSelection = source.history.readSelection;
    const readPinnedMessages = React.useMemo<ReadTranscriptNavigationPinMessages | undefined>(() => {
        if (!scope || storageKind !== 'persisted' || !readSelection) return undefined;
        return async (seqs, signal) => (await readSelection(seqs, signal)).map(
            message => buildLoadedMessageRow(sessionId, message, undefined, sessionRestart, ownerAccountId),
        );
    }, [ownerAccountId, readSelection, scope, sessionId, sessionRestart, storageKind]);
    const machineName = useSessionMachineName(sessionId, serverId);
    const sessionStart = useSessionStart(sessionId, serverId, machineName);
    const [earlierStatus, setEarlierStatus] = React.useState<'idle' | 'loading' | 'error'>('idle');

    const handleEntryPress = React.useCallback((entry: TranscriptNavigationEntry): TranscriptNavigationEntryPressResult => {
        if (!onRevealTranscript) {
            const handler = readTranscriptNavigationJumpHandler(sessionId);
            return handler ? handler(entry) : NOT_FOUND_OUTCOME;
        }
        // Reveal FIRST: jumping while the transcript scene is still hidden scrolls a
        // viewport nobody can see, and on a frozen scene the host has torn its jump
        // handler down entirely. The awaiter yields the reveal a task and then takes the
        // handler the revealed host republishes.
        onRevealTranscript();
        return awaitTranscriptNavigationJumpHandler(sessionId).then((handler) => (
            handler ? Promise.resolve(handler(entry)) : NOT_FOUND_OUTCOME
        ));
    }, [onRevealTranscript, sessionId]);

    const loadOlder = source.history.loadOlder;
    const handleLoadEarlier = React.useCallback((filter: TranscriptNavigationFilter) => {
        if (earlierStatus === 'loading' || !loadOlder) return;
        setEarlierStatus('loading');
        // Questions, approvals, and errors need full rows. All can continue the outline directly.
        const request = filter === 'all' && requestEarlierHistory
            ? requestEarlierHistory(true).then((failure) => failure === 'error')
            : loadOlder().then(async (result) => {
                const settled = result.status === 'in_flight' && result.pending ? await result.pending : result;
                return settled.status === 'retryable_error';
            });
        fireAndForget(
            request.then((failed) => {
                setEarlierStatus(failed ? 'error' : 'idle');
            }, (error) => {
                setEarlierStatus('error');
                throw error;
            }),
            { tag: 'SessionTranscriptNavigationPane.loadEarlier' },
        );
    }, [earlierStatus, loadOlder, requestEarlierHistory]);

    return (
        <View testID={`${testIDPrefix}-pane`} style={styles.pane}>
            <SessionTranscriptNavigationPanelWithPresence
                sessionId={sessionId}
                entries={transcriptNavigationEntries}
                activeEntryId={activeEntryId}
                visibleEntryIds={visibleEntryIds}
                machineName={machineName}
                historyComplete={historyComplete}
                hasEarlierTranscript={hasEarlierTranscript}
                onLoadEarlier={loadOlder ? handleLoadEarlier : undefined}
                loadingEarlier={earlierStatus === 'loading'}
                loadEarlierFailed={earlierStatus === 'error'}
                sessionStart={sessionStart}
                onEntryPress={handleEntryPress}
                readPinnedMessages={readPinnedMessages}
                onRequestClose={props.onRequestClose}
                isLoading={!isLoaded}
                testIDPrefix={testIDPrefix}
            />
        </View>
    );
}
