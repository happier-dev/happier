import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { useShallow } from 'zustand/react/shallow';
import { SESSION_TURN_CANCEL_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { resolveWorkspaceSubpathV1, workspaceAddressFromRefV2 } from '@happier-dev/protocol/workspaces';

import { readSessionAgentLabel } from '@/components/sessions/companion/summary/useSessionSummaryModel';
import { alertComposerError } from '@/components/sessions/composer/alertComposerFailure';
import { usePhoneComposerDock } from '@/components/sessions/composer/phoneAsk/phoneComposerDock';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';
import { FloatingChromeClearedFrame } from '@/components/ui/layout/FloatingChromeClearedFrame';
import { useReportPageTellsTurn } from '@/components/ui/layout/useFloatingChromeClearance';
import { useSurfaceStateSize } from '@/components/ui/surfaces/surfaceStateSize';
import { Text } from '@/components/ui/text/Text';
import { resolveMachineAbsolutePath } from '@/sync/domains/fileSystem/resolveMachineAbsolutePath';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { useSessionAsksPerson } from '@/sync/domains/session/pending/useSessionAsksPerson';
import { selectHomeQualifiedSession } from '@/sync/domains/session/selectHomeQualifiedSession';
import { useStorage } from '@/sync/domains/state/storage';
import type { WorkspaceScopeBase } from '@/sync/domains/workspaces/workspaceScope';
import { hasSessionAgentInputAccess } from '@/sync/engine/sessions/normalizeSessionAccessProjection';
import { createFrontDoorActionExecute, requireActionSuccess } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { useSessionAcceptedWorkspaceRef } from '@/sync/store/hooks';
import { t } from '@/text';

import { useSessionChatStandsBeside } from '@/components/sessions/panes/useSessionChatReveal';
import { useOfficeFileAnswer, type OpenedOfficeEdition } from './OfficeFileAnswer';
import { readActiveOfficeSelectionMessage, resolveActiveOfficeSelectionFile } from './resolveActiveOfficeSelectionFile';

const execute = createFrontDoorActionExecute();

/** Both Office status placements read the same active turn and the same exact checkout. */
export function OfficeFileActivity({ scope, sessionId, path, active, edition, children }: Readonly<{
    scope: WorkspaceScopeBase;
    sessionId: string;
    path: string;
    /** The file the person looks at; a page kept behind it says nothing. */
    active: boolean;
    /** The bytes the page shows, to tell an answer from a change. */
    edition?: OpenedOfficeEdition;
    children: (activity?: React.ReactNode, notice?: React.ReactNode) => React.ReactNode;
}>) {
    const phone = useSurfaceStateSize() === 'phone';
    const { binding } = useServerCredentialAccountScopeBinding(scope.serverId);
    const checkout = useSessionAcceptedWorkspaceRef(sessionId, binding?.scope ?? null);
    const file = React.useMemo(() => {
        const address = checkout && workspaceAddressFromRefV2(checkout);
        if (!address || address.kind === 'managed' || address.machineId !== scope.machineId || scope.workspace) return null;
        const absolute = resolveMachineAbsolutePath({ rootPath: scope.rootPath, requestPath: path, pathKind: 'workspace_entry' });
        if (!resolveWorkspaceSubpathV1(address.rootPath, absolute).ok) return null;
        return { workspaceId: address.workspaceId, machineId: address.machineId, rootPath: address.rootPath, path: absolute };
    }, [checkout, path, scope]);
    const activity = useStorage(useShallow(state => {
        if (!file) return null;
        const session = selectHomeQualifiedSession(state, sessionId, scope.serverId, binding?.scope.serverId);
        if (!session) return null;
        const message = readActiveOfficeSelectionMessage(session, state.sessionMessages[sessionId]);
        if (!message) return null;
        return {
            message, turnId: session.latestTurnId ?? null, agent: readSessionAgentLabel(session), canStop: hasSessionAgentInputAccess(session),
        };
    }), { sessions: [sessionId], sessionMessages: [sessionId] });
    const asks = useSessionAsksPerson(sessionId, scope.serverId, path);
    const message = activity?.message ?? null;
    const place = React.useMemo(() => resolveActiveOfficeSelectionFile(message, file), [file, message]);
    const stop = async () => {
        if (!binding?.isCurrent()) return;
        try {
            requireActionSuccess(await execute(SESSION_TURN_CANCEL_ACTION_ID_V1, { sessionId }, {
                surface: 'ui', defaultSessionId: sessionId, serverId: scope.serverId, expectedAccountId: binding.scope.accountId,
            }));
        } catch (error) {
            if (binding.isCurrent()) alertComposerError(error);
        }
    };
    // While it asks the person something it changes nothing, and the question needs the room.
    const status = place && !asks ? t('files.agentChangingOfficePlace', {
        agent: activity?.agent ?? t('session.collaboration.readiness.facts.agent'), place,
    }) : null;
    const docked = usePhoneComposerDock();
    // On a wide screen the chat often stands beside the file and says all this itself.
    const chatBeside = useSessionChatStandsBeside(sessionId) && !phone;
    const answer = useOfficeFileAnswer({ sessionId, serverId: scope.serverId, accountServerId: binding?.scope.serverId, path,
        activeTurnId: place ? activity?.turnId ?? null : null, asks, docked, enabled: !chatBeside, edition });
    // The question stands in the composer docked under the file, or the file's own line says that it waits; else the capsule has to.
    useReportPageTellsTurn(active && phone && asks !== 'elsewhere' && (answer.waiting || (place !== null && (status !== null || docked))));
    // The line at the foot stands on the tab bar; the page above it then has nothing left to clear.
    return <FloatingChromeClearedFrame style={styles.page} enabled={phone && status !== null}>
        {children(status ? <View style={styles.fact} testID="office-file-activity-header">
            {phone ? null : <Text variant="meta" accessible={false}>·</Text>}
            <ActivitySpinner size={12} />
            <Text variant="meta" numberOfLines={1}>{status}</Text>
        </View> : undefined, answer.line ?? undefined)}
        {phone && status ? <View style={styles.bar} testID="office-file-activity-bar">
            <ActivitySpinner size={14} />
            <Text variant="label" numberOfLines={1} style={styles.barWords}>{status}</Text>
            {activity?.canStop ? <RoundButton size="small" display="ghost" title={t('common.stop')} testID="office-file-activity-stop" onPress={stop} /> : null}
        </View> : null}
    </FloatingChromeClearedFrame>;
}

const styles = StyleSheet.create((theme) => ({
    page: { flex: 1, minHeight: 0 },
    fact: { flexDirection: 'row', alignItems: 'center', gap: 6, minWidth: 0, flexShrink: 0, maxWidth: '100%' },
    /** It takes the seat of the selection bar and of the answer under the file. */
    bar: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 10,
        minHeight: 52,
        marginHorizontal: 10,
        marginTop: 8,
        marginBottom: 10,
        paddingLeft: 14,
        paddingRight: 6,
        borderRadius: 14,
        borderWidth: 1,
        borderColor: theme.colors.border.default,
        backgroundColor: theme.colors.surface.base,
    },
    barWords: { flex: 1 },
}));
