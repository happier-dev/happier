import * as React from 'react';
import { View } from 'react-native';

import { useSideChatBodyTakenOver } from '@/components/sessions/presentation/sessionComposerPresentationTargets';
import { SessionView } from '@/components/sessions/shell/SessionViewHost';
import type { SessionViewEmbeddedPresentation } from '@/components/sessions/shell/embedded/embeddedSessionPresentation';
import { SessionCockpitBottomChromeHeightContext } from '@/components/workspaceCockpit/session/SessionCockpitChromeRegistry';
import { useHydrateSession } from '@/hooks/session/useHydrateSessionForRoute';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { normalizeSessionAddress } from '@/sync/domains/session/sessionAddress';
import { isSessionAccessOwner } from '@/sync/engine/sessions/normalizeSessionAccessProjection';
import { useSessionSelector } from '@/sync/store/hooks';

/**
 * One Session, embedded in another surface's pane (ORC §3.8 "Peek", O12; lab `session-D`).
 *
 * It is the real Session renderer — the same transcript and composer the Session's own screen draws,
 * in its embedded presentation — never a second transcript. A reply typed here goes to THIS Session.
 *
 * The body lives only while active, and a Side Chat yields its duplicate body to a focused route.
 * On activation the pane reads the transcript and draft from their existing owners.
 */
export type SessionInPaneProps = Readonly<{
    sessionId: string;
    active: boolean;
    /** Whether the pane offers the Session's composer. */
    composer: boolean;
    transcriptViewport?: SessionViewEmbeddedPresentation['transcriptViewport'];
    /** Focus inside the pane. Defaults to active. */
    focused?: boolean;
    /** Whether the mounted pane is currently visible/presented. Defaults to true. */
    visible?: boolean;
    /** The phone sheet lifts its entire body when the keyboard opens. */
    keyboardLiftSuppressed?: boolean;
    /** One quiet line under the composer, saying where replies go. */
    repliesBanner?: React.ReactNode;
    /** One strip directly above the composer (a Side Chat's Undo for its own agent edit). */
    composerStrip?: React.ReactNode;
    /** What the empty composer asks in this host; default the Session's own placeholder. */
    composerPlaceholder?: string;
}> & (
    | Readonly<{ placement?: 'peek'; serverId?: string | null }>
    | Readonly<{ placement: 'sideChat'; serverId: string }>
);

export const SessionInPane = React.memo((props: SessionInPaneProps) => {
    const sideChat = props.placement === 'sideChat';
    const sideChatAddress = sideChat ? normalizeSessionAddress(props.serverId, props.sessionId) : null;
    const takenOver = useSideChatBodyTakenOver(props.active ? sideChatAddress : null);
    if (!props.active) {
        return <View testID={`session-in-pane-inactive:${props.sessionId}`} style={{ flex: 1 }} />;
    }
    if (sideChat) {
        if (sideChatAddress === null || takenOver) return null;
        return <ActiveSideChat {...props} />;
    }
    return <ActiveSessionInPane {...props} />;
});

function ActiveSideChat(props: Extract<SessionInPaneProps, { placement: 'sideChat' }>) {
    // An owner turn can use the general current-UI dispatch until the exact route is committed.
    // Recipients use their own access and cannot claim or read the owner's route.
    const composerAdmitted = useSessionSelector(props.sessionId, props.serverId, session => session !== null && (
        !isSessionAccessOwner(session.access, session.accessLevel)
        || readSessionOwnerMetadataView(session)?.sideChatUiRouteV1 !== undefined
    ));
    return <ActiveSessionInPane {...props} composer={props.composer && composerAdmitted} />;
}

/** Only an opened pane demands exact detail/transcript hydration, through the route's existing owner. */
function ActiveSessionInPane(props: SessionInPaneProps) {
    const placement = props.placement ?? 'peek';
    const visible = props.visible ?? true;
    const focused = visible && (props.focused ?? true);
    const hydrationOptions = React.useMemo(() => props.serverId ? { serverId: props.serverId } : undefined, [props.serverId]);
    const routeHydrationState = useHydrateSession(props.sessionId, 'SessionInPane.hydrate', hydrationOptions);
    // The one embedded arm (plan 05 §4.3.1). A reply typed here goes to this Session, so its model
    // stays choosable; configuration it would not own (agent, profile, voice) stays with the Session.
    const presentation = React.useMemo<SessionViewEmbeddedPresentation>(() => ({
        kind: 'embedded',
        composer: props.composer ? 'auto' : 'none',
        composerControls: 'session',
        panePlacement: placement,
        transcriptViewport: props.transcriptViewport,
        modelPicker: true,
        readOnlyNotice: placement === 'sideChat' ? 'readOnly' : 'openSession',
        composerKeyboardLayout: placement === 'sideChat'
            ? { keyboardLiftSuppressed: props.keyboardLiftSuppressed, reportPageComposerChrome: false }
            : undefined,
        repliesBanner: props.repliesBanner,
        ...(props.composerStrip === undefined ? {} : { composerStrip: props.composerStrip }),
        ...(props.composerPlaceholder === undefined ? {} : { composerPlaceholder: props.composerPlaceholder }),
    }), [placement, props.composer, props.composerPlaceholder, props.keyboardLiftSuppressed, props.repliesBanner, props.composerStrip, props.transcriptViewport]);
    const body = (
        <View testID={`session-in-pane:${props.sessionId}`} style={{ flex: 1, minHeight: 0, minWidth: 0 }}>
            <SessionView
                id={props.sessionId}
                {...(props.serverId ? { routeServerId: props.serverId } : {})}
                routeHydrationState={routeHydrationState}
                surfaceFocusedOverride={focused}
                surfaceVisibleOverride={visible}
                routeAnchorOverride={false}
                chatBottomSpacing="none"
                presentation={presentation}
            />
        </View>
    );
    return placement === 'sideChat'
        ? <SessionCockpitBottomChromeHeightContext.Provider value={0}>{body}</SessionCockpitBottomChromeHeightContext.Provider>
        : body;
}
