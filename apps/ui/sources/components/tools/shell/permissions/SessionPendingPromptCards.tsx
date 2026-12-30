import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { PermissionPromptCard } from '@/components/tools/shell/permissions/PermissionPromptCard';
import { UserActionPromptCard, type QuestionWaits } from '@/components/tools/shell/userActions/UserActionPromptCard';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import type { Session } from '@/sync/domains/state/storageTypes';
import { useSessionMachineAway } from '@/components/sessions/model/useSessionMachineAway';
import { isSessionProcessLost } from '@/sync/domains/session/control/sessionStopHold';
import { deriveTranscriptInteractionFromSession } from '@/utils/sessions/deriveTranscriptInteraction';
import type { PendingPermissionRequest } from '@/utils/sessions/sessionUtils';
import { useSessionTranscriptSource } from '@/components/sessions/transcript/source/SessionTranscriptSourceContext';
import { buildSessionMessageRouteId } from '@happier-dev/session-core/messages';
import { resolvePermissionToolCallLocations } from '@/utils/sessions/permissions/resolvePermissionToolCallLocations';
import { useRetainedToolCallLocations } from '@/utils/sessions/permissions/useRetainedToolCallLocations';
import { normalizeSessionAddress } from '@/sync/domains/session/sessionAddress';
import { PendingNavigationSettledNotice } from '@/components/sessions/pendingNavigation/PendingNavigationSettledNotice';
import type { PermissionToolCallMessageLocation } from '@/utils/sessions/permissions/permissionToolCallLocationTypes';
import type { SessionTranscriptSource } from '@/components/sessions/transcript/source/types';

const EMPTY_LOCATIONS: ReadonlyMap<string, PermissionToolCallMessageLocation | null> = new Map();
const NO_TEXT_UPDATES = Object.freeze({ textUpdates: false });

const stylesheet = StyleSheet.create((theme) => ({
    prompts: {
        gap: 4,
    },
    // Inline prompts share their host's card, so one hairline tells one request from the next (lab session-orchestration W1).
    inlineSeparator: {
        height: StyleSheet.hairlineWidth,
        marginVertical: theme.space.s8,
        backgroundColor: theme.colors.border.subtle,
    },
}));

type SessionPendingPromptCardsProps = Readonly<{
    testID: string;
    sessionId: string;
    serverId?: string | null;
    session: Session;
    permissions: readonly PendingPermissionRequest[];
    userActions: readonly PendingPermissionRequest[];
    chrome?: 'card' | 'inline';
    /** The place has no heading of its own: the question's head names who asks. */
    questionWaits?: QuestionWaits;
    questionAnswersInFoot?: boolean;
}>;

const SessionPendingPromptCardsBody = React.memo(function SessionPendingPromptCardsBody(props: SessionPendingPromptCardsProps & Readonly<{
    resolvedServerId: string | undefined;
    sourceServerId: string | null;
    locations: ReadonlyMap<string, PermissionToolCallMessageLocation | null>;
}>) {
    const styles = stylesheet;
    const { session, locations, resolvedServerId: serverId, sourceServerId } = props;
    const metadata = React.useMemo(
        () => readSessionOwnerMetadataView({
            metadata: session.metadata,
            metadataLayoutVersion: session.metadataLayoutVersion,
            ownerMetadataView: session.ownerMetadataView,
        }),
        [session.metadata, session.metadataLayoutVersion, session.ownerMetadataView],
    );
    const { machineAway } = useSessionMachineAway(props.sessionId, serverId ?? sourceServerId);
    const processLost = isSessionProcessLost(session);
    const interaction = React.useMemo(() => deriveTranscriptInteractionFromSession({
        access: session.access,
        active: session.active,
        presence: session.presence,
        processLost,
    }, machineAway ? 'unreachable' : undefined), [machineAway, processLost, session.access, session.active, session.presence]);
    const address = normalizeSessionAddress(serverId ?? sourceServerId, props.sessionId);
    const chrome = props.chrome ?? 'inline';
    return (
        <View testID={props.testID} style={styles.prompts}>
            <PendingNavigationSettledNotice address={address} />
            {props.permissions.map((request, index) => (
                <React.Fragment key={request.id}>
                {chrome === 'inline' && index > 0 ? <View style={styles.inlineSeparator} /> : null}
                <PermissionPromptCard
                    chrome={chrome}
                    request={request}
                    location={locations.get(request.id) ?? null}
                    sessionId={props.sessionId}
                    serverId={serverId}
                    metadata={metadata}
                    canApprovePermissions={interaction.canApprovePermissions}
                    disabledReason={interaction.permissionDisabledReason}
                />
                </React.Fragment>
            ))}
            {props.userActions.map((request, index) => (
                <React.Fragment key={request.id}>
                {chrome === 'inline' && index + props.permissions.length > 0 ? <View style={styles.inlineSeparator} /> : null}
                <UserActionPromptCard
                    chrome={chrome}
                    waits={props.questionWaits}
                    answersInFoot={props.questionAnswersInFoot}
                    session={session}
                    request={request}
                    location={locations.get(request.id) ?? null}
                    sessionId={props.sessionId}
                    serverId={serverId}
                    metadata={metadata}
                    canApprovePermissions={interaction.canApprovePermissions}
                    disabledReason={interaction.permissionDisabledReason}
                />
                </React.Fragment>
            ))}
        </View>
    );
});

const SessionPendingPromptCardsWithLocations = React.memo(function SessionPendingPromptCardsWithLocations(props: SessionPendingPromptCardsProps & Readonly<{
    resolvedServerId: string | undefined;
    source: SessionTranscriptSource;
}>) {
    const { source, resolvedServerId } = props;
    const messageIdsOldestFirst = source.useMessageIdsOldestFirst();
    const messagesById = source.useMessagesById(NO_TEXT_UPDATES);
    const reducerState = source.useReducerState(NO_TEXT_UPDATES);
    const locations = useRetainedToolCallLocations(React.useMemo(() => {
        return resolvePermissionToolCallLocations({
            permissionIds: [...props.permissions, ...props.userActions].map((request) => request.id),
            messageIdsOldestFirst,
            messagesById,
            toolIdToMessageId: reducerState?.toolIdToMessageId,
            sidechainToolIdToMessageId: reducerState?.sidechainToolIdToMessageId,
            indexComplete: reducerState != null,
            resolveRouteMessageId: (messageId) => buildSessionMessageRouteId({ messageId, messagesById, reducerState }),
        });
    }, [messageIdsOldestFirst, messagesById, props.permissions, props.userActions, reducerState]));
    return (
        <SessionPendingPromptCardsBody
            testID={props.testID}
            sessionId={props.sessionId}
            serverId={props.serverId}
            session={props.session}
            permissions={props.permissions}
            userActions={props.userActions}
            chrome={props.chrome}
            questionWaits={props.questionWaits}
            questionAnswersInFoot={props.questionAnswersInFoot}
            resolvedServerId={resolvedServerId}
            sourceServerId={source.serverId}
            locations={locations}
        />
    );
});

/**
 * A Session's waiting prompts drawn through the canonical prompt owners — the same Allow / Deny and
 * answer controls the composer and the Inbox show, deciding through the session's own approval
 * custody. Hosts choose which requests to show (a subagent's, the Voice conversation's); nothing here
 * answers a prompt any other way.
 */
export const SessionPendingPromptCards = React.memo(function SessionPendingPromptCards(props: SessionPendingPromptCardsProps) {
    const serverId = props.serverId ?? undefined;
    const source = useSessionTranscriptSource();
    const needsLocations = (props.permissions.length > 0 || props.userActions.length > 0)
        && source.sessionId === props.sessionId
        && (serverId === undefined || source.serverId === serverId);
    if (!needsLocations) {
        return (
            <SessionPendingPromptCardsBody
                {...props}
                resolvedServerId={serverId}
                sourceServerId={source.serverId}
                locations={EMPTY_LOCATIONS}
            />
        );
    }
    return (
        <SessionPendingPromptCardsWithLocations
            {...props}
            resolvedServerId={serverId}
            source={source}
        />
    );
});
