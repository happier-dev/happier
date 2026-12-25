import * as React from 'react';
import { Pressable, ScrollView, View } from 'react-native';
import { useLocalSearchParams } from '@/components/appShell/workspace/destinationRoute';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { useLayoutMaxWidth } from '@/components/ui/layout/layout';
import { useSessionAudienceContext } from '@/hooks/teams/useSessionAudienceContext';
import { UnboundSessionHomeScopeCard } from '@/components/sessions/access/UnboundSessionHomeScopeCard';
import { SessionResponsibilitySection } from '@/components/sessions/responsibility/SessionResponsibilitySection';
import { useSessionResponsibilityController } from '@/components/sessions/responsibility/useSessionResponsibilityController';
import { useSessionResponsibilityPickerHost } from '@/components/sessions/responsibility/useSessionResponsibilityPickerHost';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { RetainedPanelSurface } from '@/components/ui/panels/RetainedPanelSurface';
import { useSessionCollaborationAvailabilityState } from '@/hooks/session/useSessionCollaborationAvailability';
import { serverAccountScopeKeySuffix, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { useServerCredentialAccountScopeResolution } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { sessionAddressKey, type SessionAddress } from '@/sync/domains/session/sessionAddress';
import { t } from '@/text';
import { SessionPeopleFollowSections, type SessionPeopleFollowOpenRequest } from './SessionPeopleFollowSections';
import { SessionPresenceSection } from './SessionPresenceSection';
import { SessionPeopleReadinessSection } from './SessionPeopleReadinessSection';
import { SessionConversationsBody } from '@/components/sessions/conversations/SessionConversationsBody';
import { useSessionConversationsAvailability } from '@/components/sessions/conversations/useSessionConversationsAvailability';
import { restoreFocusToBestTarget } from '@/keyboard/focusReturn';
import {
    consumeSessionCollaborationIntent,
    normalizeSessionCollaborationFocusTarget,
    readSessionCollaborationIntent,
    subscribeSessionCollaborationIntent,
    type SessionCollaborationFocusTarget,
} from './sessionCollaborationIntent';
import { useConsumeSessionCollaborationRouteFocus } from './useOpenSessionCollaboration';
import { useExactSessionSnapshot, type ExactSessionSnapshotState } from './useExactSessionSnapshot';

import { Item } from '@/components/ui/lists/Item';
import { Icon } from '@/components/ui/icons/Icon';
import { showSessionShareSheet } from './showSessionShareSheet';
import { useSessionSharedPeopleLine } from './useSessionSharedPeopleLine';

const styles = StyleSheet.create((theme) => ({
    surface: { flex: 1, minHeight: 0, minWidth: 0 },
    // The pane's header band ends in its own air: the first row starts at the band's edge, as in every pane.
    // Opened wide, everything keeps the one content column its section titles stand in.
    column: { flex: 1, minHeight: 0, minWidth: 0, width: '100%', alignSelf: 'center' },
    // Conversations own the scroller; presence, Responsible and Share stay in reach.
    body: { flex: 1, minHeight: 0, minWidth: 0 },
    responsible: { paddingVertical: theme.space.s2 },
}));

/** Hosts supply geometry; each domain child retains its own state and failure boundary. */
export function SessionCollaborationSurface({ target }: Readonly<{ target: SessionAddress }>): React.ReactElement {
    const resolution = useServerCredentialAccountScopeResolution(target.serverId);
    return (
        <View style={styles.surface} testID="session-collaboration-surface">
            {resolution.kind === 'bound' ? (
                <SessionCollaborationAccountContent
                    key={`${serverAccountScopeKeySuffix(resolution.scope)}:${sessionAddressKey({ serverId: resolution.scope.serverId, sessionId: target.sessionId })}`}
                    scope={resolution.scope}
                    sessionId={target.sessionId}
                />
            ) : (
                <UnboundSessionHomeScopeCard resolution={resolution} serverId={target.serverId} testIDPrefix="session-collaboration" />
            )}
        </View>
    );
}

type PaneRefs = Readonly<{
    responsibleAnchor: React.RefObject<React.ElementRef<typeof View> | null>;
    followingAnchor: React.RefObject<React.ElementRef<typeof View> | null>;
    card: React.RefObject<React.ElementRef<typeof Pressable> | null>;
}>;

/** People keeps presence, conversations and following beside one entry to the shared Share modal. */
function SessionCollaborationAccountContent(props: Readonly<{ scope: ServerAccountScope; sessionId: string }>) {
    const availability = useSessionCollaborationAvailabilityState(props.scope.serverId);
    const conversationsEnabled = useSessionConversationsAvailability(props.scope.serverId);
    const target = React.useMemo(() => ({ serverId: props.scope.serverId, sessionId: props.sessionId }), [props.scope.serverId, props.sessionId]);
    const routeParams = useLocalSearchParams<{ collaborationFocus?: string | string[]; shareDirectory?: string }>();
    const routeFocus = normalizeSessionCollaborationFocusTarget(routeParams.collaborationFocus);
    const routeDirectory = routeFocus === 'access' && routeParams.shareDirectory === 'team' ? 'team' : undefined;
    const consumeRouteFocus = useConsumeSessionCollaborationRouteFocus();
    const pendingIntent = React.useSyncExternalStore(
        React.useCallback((listener) => subscribeSessionCollaborationIntent(target, listener), [target]),
        React.useCallback(() => readSessionCollaborationIntent(target), [target]),
        () => null,
    );
    // "Edit what it follows" opens People's Following sheet (its page on a phone), not just its summary row.
    const [followOpenRequest, setFollowOpenRequest] = React.useState<SessionPeopleFollowOpenRequest | null>(null);
    const acceptedFollowOpenRequest = React.useRef<SessionPeopleFollowOpenRequest | null>(null);
    const acknowledgeFollowOpenRequest = React.useCallback((accepted: SessionPeopleFollowOpenRequest) => {
        if (acceptedFollowOpenRequest.current === accepted) return false;
        acceptedFollowOpenRequest.current = accepted;
        setFollowOpenRequest((current) => current === accepted ? null : current);
        return true;
    }, []);
    const appliedIntentId = React.useRef(0);
    const appliedRouteFocus = React.useRef<SessionCollaborationFocusTarget | null>(null);
    const focusHandle = React.useRef<ReturnType<typeof setTimeout> | null>(null);
    const pendingFocusAnchor = React.useRef<React.RefObject<React.ElementRef<typeof View> | React.ElementRef<typeof Pressable> | null> | null>(null);

    const scheduleFocus = React.useCallback((anchor: React.RefObject<React.ElementRef<typeof View> | React.ElementRef<typeof Pressable> | null>) => {
        if (focusHandle.current !== null) clearTimeout(focusHandle.current);
        pendingFocusAnchor.current = anchor;
        focusHandle.current = setTimeout(() => {
            focusHandle.current = null;
            if (!anchor.current) return;
            pendingFocusAnchor.current = null;
            restoreFocusToBestTarget({ current: anchor.current });
        }, 0);
    }, []);
    const refs: PaneRefs = {
        responsibleAnchor: React.useRef<React.ElementRef<typeof View>>(null),
        followingAnchor: React.useRef<React.ElementRef<typeof View>>(null),
        card: React.useRef<React.ElementRef<typeof Pressable>>(null),
    };
    const openShare = React.useCallback(() => {
        showSessionShareSheet({ target, anchor: { kind: 'view', ref: refs.card } });
    }, [target, refs.card]);

    const applyFocus = React.useCallback((focusTarget: SessionCollaborationFocusTarget,
        share?: Readonly<{ query?: string; openDirectoryRequest?: 'team' }>) => {
        // A superseding intent always cancels the pending move; an ordinary `top`
        // entry schedules nothing, because only an explicit Access/Responsible/
        // Public Link request may take focus from the caller.
        if (focusHandle.current !== null) clearTimeout(focusHandle.current);
        focusHandle.current = null;
        pendingFocusAnchor.current = null;
        if (focusTarget === 'access' || focusTarget === 'publicLink') {
            showSessionShareSheet({ target, focusTarget, ...share });
            return;
        }
        if (focusTarget === 'following') {
            // The sheet takes focus and returns it to the Following row when it closes.
            setFollowOpenRequest({ direction: 'following' });
            return;
        }
        if (focusTarget === 'responsible') {
            scheduleFocus(refs.responsibleAnchor);
        }
    }, [target, refs.responsibleAnchor, scheduleFocus]);

    React.useEffect(() => () => {
        if (focusHandle.current !== null) clearTimeout(focusHandle.current);
        focusHandle.current = null;
        pendingFocusAnchor.current = null;
    }, []);

    React.useEffect(() => {
        if (!pendingIntent || pendingIntent.intentId <= appliedIntentId.current) return;
        appliedIntentId.current = pendingIntent.intentId;
        const consumed = consumeSessionCollaborationIntent(target);
        if (!consumed) return;
        // A routed handoff carries the same intent in its query. Apply it once.
        if (routeFocus) {
            appliedRouteFocus.current = routeFocus;
            consumeRouteFocus(routeDirectory);
        }
        applyFocus(consumed.focusTarget, {
            query: consumed.query,
            openDirectoryRequest: consumed.focusTarget === 'access' ? routeDirectory : undefined,
        });
    }, [applyFocus, consumeRouteFocus, pendingIntent, routeDirectory, routeFocus, target]);

    React.useEffect(() => {
        if (!routeFocus) {
            // The canonical one-shot route mailbox has been consumed. Forget
            // only the previous handled value so a later caller may issue the
            // same exact focus request while this retained surface stays mounted.
            appliedRouteFocus.current = null;
            return;
        }
        if (routeFocus === appliedRouteFocus.current) return;
        appliedRouteFocus.current = routeFocus;
        applyFocus(routeFocus, { openDirectoryRequest: routeDirectory });
        // Consumed exactly like the in-process intent: the key requested this one
        // move, so it is cleared at the canonical navigation owner and cannot
        // re-apply itself on a later remount, Back, or revisit of this Session.
        consumeRouteFocus(routeDirectory);
    }, [applyFocus, consumeRouteFocus, routeDirectory, routeFocus]);

    // Responsibility's one controller and one responsive presentation owner are
    // created here, not in the row, because the compact host pushes its step in
    // place of this surface's body. A row-owned host could only ever open an
    // overlay above the surface it belongs to.
    const responsibilityController = useSessionResponsibilityController(props.sessionId, props.scope);
    const responsibilityPickerHost = useSessionResponsibilityPickerHost({
        sessionId: props.sessionId,
        scope: props.scope,
        actingAccountId: props.scope.accountId,
        controller: responsibilityController,
        editable: responsibilityController.availability === 'editable',
        // A Home that stops projecting responsibility, or a target that is back to
        // first load, no longer has a row to pick for: dismiss rather than leave a
        // step over a section that is not rendered.
        available: availability === 'available'
            && (responsibilityController.availability === 'editable' || responsibilityController.availability === 'read_only'),
    });

    // Following consumes the exact Home snapshot; full sharing data is read only by its open modal.
    const snapshot = useExactSessionSnapshot(props.scope, props.sessionId);
    const pane = {
        scope: props.scope,
        sessionId: props.sessionId,
        target,
        refs,
        openShare,
        conversationsEnabled,
        responsibility: (
            <View ref={refs.responsibleAnchor} tabIndex={-1} style={styles.responsible} testID="session-collaboration-responsible-anchor">
                <SessionResponsibilitySection controller={responsibilityController} pickerHost={responsibilityPickerHost} />
            </View>
        ),
        snapshot,
        followOpenRequest,
        acknowledgeFollowOpenRequest,
    } as const;
    return (
        <View style={styles.surface}>
            {/*
              * The compact Responsibility step replaces this body instead of
              * floating above it, and the body stays mounted but inert so
              * conversations scroll and focus survive the step.
              */}
            <RetainedPanelSurface
                isActive={!responsibilityPickerHost.compactStepOpen}
                testID="session-collaboration-main-panel"
            >
                {availability === 'loading'
                    ? <SurfaceStateCard testID="session-collaboration-admission-loading" kind="loading" title={t('common.loading')} />
                    : availability === 'available'
                        ? <SessionCollaborationPane {...pane} namedAccess />
                        : <SessionCollaborationPane {...pane} namedAccess={false} />}
            </RetainedPanelSurface>
            {responsibilityPickerHost.compactStep}
        </View>
    );
}

type PaneProps = Readonly<{
    scope: ServerAccountScope;
    sessionId: string;
    target: SessionAddress;
    refs: PaneRefs;
    openShare: () => void;
    conversationsEnabled: boolean;
    responsibility: React.ReactElement;
    snapshot: ExactSessionSnapshotState;
    followOpenRequest: SessionPeopleFollowOpenRequest | null;
    acknowledgeFollowOpenRequest: (accepted: SessionPeopleFollowOpenRequest) => boolean;
}>;

function SessionCollaborationPane(props: PaneProps & Readonly<{ namedAccess: boolean }>) {
    const { theme } = useUnistyles();
    const maxWidth = useLayoutMaxWidth('reading');
    // The Team or group it is shared with, as the Session list already knows it. Single people come from Share's own list.
    const audienceAddresses = React.useMemo(() => [props.target], [props.target]);
    const audience = useSessionAudienceContext(audienceAddresses).presentationsBySessionKey.get(sessionAddressKey(props.target)) ?? null;
    const access = props.snapshot.session?.access;
    const sharedPeople = useSessionSharedPeopleLine({ scope: props.scope, sessionId: props.sessionId,
        enabled: props.namedAccess && audience === null && access?.role === 'owner' && !access.audienceContext });
    const followSections = <>
        <SessionPeopleReadinessSection scope={props.scope} sessionId={props.sessionId} />
        <SessionPeopleFollowSections target={props.target} session={props.snapshot.session} followingAnchorRef={props.refs.followingAnchor}
            openRequest={props.followOpenRequest} onOpenRequestAccepted={props.acknowledgeFollowOpenRequest} />
    </>;
    return <View style={styles.surface}>
        <View testID="session-collaboration-main-column" style={[styles.column, { maxWidth }]}>
            <SessionPresenceSection serverId={props.scope.serverId} sessionId={props.sessionId} />
            <View style={styles.body}>
                {props.namedAccess && props.conversationsEnabled
                    ? <SessionConversationsBody scope={props.scope} address={props.target} footer={followSections} />
                    : <ScrollView style={styles.body} testID="session-people-scroll">{followSections}</ScrollView>}
            </View>
            <View testID="session-collaboration-foot">
                {props.namedAccess ? props.responsibility : null}
                <Item pressableRef={props.refs.card} testID="session-collaboration-access-card" title={`${t('common.share')}…`}
                    subtitle={audience ? t('artifacts.browser.facts.sharedWithTeam', { team: audience.label }) : sharedPeople ?? undefined}
                    icon={<Icon name="share" color={theme.colors.text.secondary} />} onPress={props.openShare} showDivider={false} />
            </View>
        </View>
    </View>;
}
