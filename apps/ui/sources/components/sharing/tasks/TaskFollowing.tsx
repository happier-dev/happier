import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import type { PrincipalRefV1 } from '@happier-dev/protocol/teams/principal';
import { HappierPressable } from '@happier-dev/plugin-ui/presentation';

import { AgentIcon } from '@/agents/registry/AgentIcon';
import type { SessionViewEmbeddedPresentation } from '@/components/sessions/shell/embedded/embeddedSessionPresentation';
import { projectSessionBlockedSurfacePresentation } from '@/components/sessions/shell/sessionBlockedSurfaceState';
import { PaneHeaderScrollIsolation } from '@/components/appShell/panes/paneHeaderScroll';
import { OnTaskPageContext } from '@/components/sessions/work/sessionWorkTaskItems';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';
import { Icon } from '@/components/ui/icons/Icon';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { retryableLazy } from '@/components/ui/performance/retryableLazy';
import { Text } from '@/components/ui/text/Text';
import { Modal } from '@/modal';
import { useSessionAwareness } from '@/sync/domains/session/awareness/useSessionAwareness';
import { readSessionPresentationAgentId } from '@/sync/domains/session/presentation/readSessionPresentationAgentId';
import { readBlockedSessionContentAvailability, readSessionContentAvailability } from '@/sync/domains/session/encryptedContentAvailability';
import type { SessionAddress } from '@/sync/domains/session/sessionAddress';
import { t } from '@/text';
import { useDeviceType } from '@/utils/platform/responsive';
import { sessionDisplayTitle } from '@/utils/sessions/sessionDisplayTitle';
import { presentSessionAwarenessV1 } from '@/utils/sessions/sessionUtils';
import { joinList } from '@/utils/text/joinList';

import { presentSharePrincipal } from '../sharePrincipalPresentation';
import { OpenScreen } from './ClosedScreen';
import type { VisibleTaskRecipient } from './visibleTaskRoster';

// The whole Session view: loaded only where somebody's work is shown.
const SessionInPane = retryableLazy(() => import('@/components/sessions/panes/SessionInPane')
    .then(module => ({ default: module.SessionInPane })));

export type TaskWorkManner = 'own' | 'open';

/**
 * One of the Task's people. `cannot`: why this one can't follow yet. `shared`: whether the Session is shared with them at
 * all. `collective`: a Team or group, which also covers who joins it later.
 */
export type TaskFollower = Readonly<{ key: string; name: string; face: React.ReactNode; shared: boolean; cannot?: string; collective?: boolean }>;

/** "Nora, Lea and 2 others", with the count its verb needs. */
function namesOf(followers: readonly TaskFollower[]): { names: string; count: number } {
    const names = followers.map(follower => follower.name), count = names.length;
    return { count, names: joinList(count > 3 ? [names[0]!, names[1]!, t('sessionWork.cameBack.person.others', { count: count - 2 })] : names) };
}
const ableOf = (followers: readonly TaskFollower[]) => followers.filter(follower => follower.shared && follower.cannot === undefined);

/** Lab agents-at-work, story 11: the blinds stay down, or everybody on the Task may look in. */
export function TaskMannerChoice(props: Readonly<{
    manner: TaskWorkManner; disabled: boolean; openRefusal?: string; label: string; onChoose: (manner: TaskWorkManner) => void;
}>) {
    const { theme } = useUnistyles();
    const glyph = (name: 'lock' | 'eye', manner: TaskWorkManner) =>
        <Icon name={name} size={15} color={props.manner === manner ? theme.colors.text.primary : theme.colors.text.secondary} />;
    return <SegmentedTabBar<TaskWorkManner> testIDPrefix="task-person:manner" role="radiogroup" accessibilityLabel={props.label} iconPlacement="leading" labelSize="field"
        activeTabId={props.manner} onSelectTab={props.onChoose} tabs={[
            { id: 'own', label: t('sessionWork.cameBack.person.onYourOwn'), icon: glyph('lock', 'own'), disabled: props.disabled },
            { id: 'open', label: t('sessionWork.cameBack.person.everybodyFollows'), icon: glyph('eye', 'open'),
                disabled: props.disabled || props.openRefusal !== undefined, unavailableReason: props.openRefusal },
        ]} />;
}

/**
 * The open screen before anything runs: who will read along, by face and name, and that they read everything. It never
 * shows invented work. `followers` is null while the Task's people are being read.
 */
export function TaskFollowersScreen(props: Readonly<{
    agentId: string; agentName: string; title: string; followers: readonly TaskFollower[] | null; failure?: string; onRetry: () => void;
}>) {
    const { followers } = props;
    const able = ableOf(followers ?? []);
    return <OpenScreen testID="task-person:open-screen" height={206}>
        <ScreenBar agentId={props.agentId} title={props.title} />
        <View style={styles.body}>
            {props.failure ? <View style={styles.middle} accessibilityRole="alert">
                <Text variant="body" style={[styles.quiet, styles.centered]}>{props.failure}</Text>
                <RoundButton testID="task-person:followers-retry" size="small" display="secondary" title={t('common.retry')} onPress={props.onRetry} />
            </View> : followers === null ? <View style={styles.middle}><ActivitySpinner accessibilityLabel={t('common.loading')} /></View> : <View style={styles.middle}>
                <Faces followers={followers} />
                <View style={styles.reads}>
                    <Text testID="task-person:reads" variant="lead" emphasis="semiBold" style={styles.centered}>
                        {able.length > 0 ? t('sessionWork.cameBack.person.canRead', namesOf(able)) : t('sessionWork.cameBack.person.nobodyFollows')}</Text>
                    {able.length > 0 ? <Text variant="meta" style={[styles.quiet, styles.centered]}>{t('sessionWork.cameBack.person.wholeConversation', { agent: props.agentName })}</Text> : null}
                </View>
            </View>}
        </View>
    </OpenScreen>;
}

/** The Task's people side by side; more than fit stand behind "+3", and whoever can't follow is never among those. */
function Faces({ followers, all }: Readonly<{ followers: readonly TaskFollower[]; all?: boolean }>) {
    const fits = useDeviceType() === 'phone' ? 3 : 4;
    const [open, setOpen] = React.useState(all === true);
    const rest = open ? 0 : Math.max(0, followers.length - fits);
    const shown = rest > 0 ? [...followers].sort((a, b) => Number(a.cannot === undefined) - Number(b.cannot === undefined)).slice(0, fits) : followers;
    return <View style={styles.faces}>
        {shown.map(follower => <Face key={follower.key} follower={follower} />)}
        {rest > 0 ? <HappierPressable testID="task-person:more-followers" accessibilityRole="button" accessibilityLabel={t('sessionWork.cameBack.person.seeEverybody')}
            onPress={() => setOpen(true)} style={styles.more}><Text variant="label" emphasis="semiBold">{`+${rest}`}</Text></HappierPressable> : null}
    </View>;
}

function Face({ follower }: Readonly<{ follower: TaskFollower }>) {
    const { theme } = useUnistyles();
    const more = follower.cannot ?? (follower.collective ? t('sessionWork.cameBack.person.laterMembers') : null);
    return <View testID={`task-person:follower:${follower.key}`} style={styles.face}>
        <View>
            <View style={follower.cannot === undefined ? undefined : styles.dimmed}>{follower.face}</View>
            {follower.cannot === undefined ? null : <View style={styles.faceLock}><Icon name="lock" size={10} color={theme.colors.text.primary} /></View>}
        </View>
        <Text variant="label" emphasis={follower.cannot === undefined ? 'medium' : 'regular'} style={[styles.centered, follower.cannot === undefined ? null : styles.quiet]}>{follower.name}</Text>
        {more ? <Text variant="meta" style={[styles.quiet, styles.centered]}>{more}</Text> : null}
    </View>;
}

function ScreenBar({ agentId, title, working }: Readonly<{ agentId: string | null; title: string; working?: React.ReactNode }>) {
    return <View style={styles.bar}>
        {agentId ? <AgentIcon agentId={agentId} size={16} /> : null}
        <Text variant="meta" emphasis="semiBold" numberOfLines={1} style={styles.barTitle}>{title}</Text>
        {working}
    </View>;
}

/** The one sentence under the open screen, naming only who really can follow. */
export function readFollowingSentence(followers: readonly TaskFollower[]): string {
    const able = ableOf(followers);
    return able.length === 0 ? t('sessionWork.cameBack.person.nobodyOpens') : t('sessionWork.cameBack.person.shoulder', namesOf(able));
}

/** Who can still follow once the person stops working on it. */
export function readLeaveSentence(followers: readonly TaskFollower[] | null): string {
    const able = ableOf(followers ?? []);
    return able.length === 0 ? t('sessionWork.cameBack.person.leaveAlone') : t('sessionWork.cameBack.person.leaveShared', namesOf(able));
}

/** The Session's own transcript, only to look at. */
export function TaskSessionContent({ session: { sessionId, serverId }, transcriptViewport }: Readonly<{
    session: SessionAddress;
    transcriptViewport?: SessionViewEmbeddedPresentation['transcriptViewport'];
}>) {
    // Its transcript is not the Task's page: how far it has moved says nothing about the page's own head.
    return <PaneHeaderScrollIsolation><OnTaskPageContext.Provider value>
        <React.Suspense fallback={null}><SessionInPane sessionId={sessionId} serverId={serverId} active focused={false} composer={false} transcriptViewport={transcriptViewport} /></React.Suspense>
    </OnTaskPageContext.Provider></PaneHeaderScrollIsolation>;
}

/** The Task's Session at work, as its own transcript shows it. The whole screen opens the Session. */
export function TaskLiveScreen(props: Readonly<{ session: SessionAddress; label: string; onOpen: () => void; height?: number;
    /** What the screen is headed with instead of the Session's own title. */
    title?: string }>) {
    const { serverId, sessionId } = props.session;
    const { session, awareness } = useSessionAwareness(sessionId, serverId);
    const state = session && awareness ? presentSessionAwarenessV1({ ...awareness, viewer: session.viewer }).state : null;
    return <View>
        <OpenScreen testID="task-person:live-screen" height={props.height ?? 252}>
            <ScreenBar agentId={session ? readSessionPresentationAgentId(session) : null} title={props.title ?? sessionDisplayTitle(session ?? null, serverId) ?? t('common.loading')}
                working={state === 'thinking' || state === 'background_active' ? <ActivitySpinner size="small" animationEnabled={awareness?.freshness === 'live'} /> : undefined} />
            <View style={styles.live} pointerEvents="none" aria-hidden>
                <TaskSessionContent session={props.session} />
            </View>
        </OpenScreen>
        <HappierPressable testID="task-person:open-session" accessibilityRole="link" accessibilityLabel={props.label} onPress={props.onOpen} style={styles.hit} />
    </View>;
}

function readFollowedLine(followers: readonly TaskFollower[], sharedWithOthers: boolean): string {
    // "Only you see this" would be untrue while somebody outside the Task reads along.
    if (sharedWithOthers && ableOf(followers).length === 0) return t('sessionWork.cameBack.person.stillShared');
    if (followers.length === 0) return t('sessionWork.cameBack.person.onlyYouSee');
    // Somebody in a Team may still get in through it, so only the missing share is said.
    if (!followers.some(follower => follower.shared)) return t(followers.some(follower => follower.collective) ? 'sessionWork.cameBack.person.notShared' : 'sessionWork.cameBack.person.onlyYouSeeThis');
    const able = ableOf(followers);
    if (able.length === followers.length) return t('sessionWork.cameBack.person.everybodyHere');
    if (able.length === 0) return t('sessionWork.cameBack.person.nobodyFollows');
    if (followers.length > 3) return t('sessionWork.cameBack.person.someFollow', { able: able.length, all: followers.length });
    return `${t('sessionWork.cameBack.person.canFollow', namesOf(able))} · ${t('sessionWork.cameBack.person.cantYet', namesOf(followers.filter(follower => !able.includes(follower))))}`;
}

/** Under your own running part: who can follow, and at its end the one press that stops or starts sharing. */
export function TaskFollowedLine(props: Readonly<{ followers: readonly TaskFollower[] | null; unread: boolean; sharedWithOthers: boolean; losesView: readonly VisibleTaskRecipient[]; onStop: StopSharingPress; onShareAgain: () => Promise<boolean>; onSharing: () => void }>) {
    const { theme } = useUnistyles();
    const [open, setOpen] = React.useState(false);
    const { pressed, failed, press, stop } = useSharingPress(props.losesView, props.onStop);
    const { followers, sharedWithOthers } = props;
    // Nothing is said about who sees it while that can't be read, but the way to Share stays.
    if (followers === null) return props.unread ? <View style={styles.followed}>
        <View style={styles.line}><StopSharing pressed={false} byHand onStop={stop} onSharing={props.onSharing} /></View>
        {failed ? <SharingFailed /> : null}
    </View> : null;
    const shared = followers.some(follower => follower.shared);
    const words = readFollowedLine(followers, sharedWithOthers);
    const line = <><Icon name={shared || sharedWithOthers ? 'eye' : 'lock'} size={14} color={theme.colors.text.secondary} /><Text variant="meta" style={styles.lineWords}>{words}</Text></>;
    return <View testID="task-person:followed" style={styles.followed}>
        <View style={styles.line}>
            {followers.length > 0 ? <HappierPressable testID="task-person:followers" accessibilityRole="button" expanded={open}
                accessibilityLabel={words} onPress={() => setOpen(value => !value)} style={styles.lineSaid}>{line}</HappierPressable>
                : <View style={styles.lineSaid}>{line}</View>}
            {shared || sharedWithOthers ? <StopSharing pressed={pressed} byHand={props.losesView.length === 0} onStop={stop} onSharing={props.onSharing} />
                : followers.length > 0 ? <TextLinkButton testID="task-person:share-again" size="meta" disabled={pressed}
                    label={t('sessionWork.cameBack.person.shareAgain')} onPress={() => press(props.onShareAgain)} /> : null}
        </View>
        {open ? <Faces followers={followers} all /> : null}
        {failed ? <SharingFailed /> : null}
    </View>;
}

/** `named`: everybody the question named; exactly they lose View. */
export type StopSharingPress = (named: readonly PrincipalRefV1[]) => Promise<boolean>;

function useSharingPress(losesView: readonly VisibleTaskRecipient[], onStop: StopSharingPress) {
    const [state, setState] = React.useState<'idle' | 'pressed' | 'failed'>('idle');
    const press = (change: () => Promise<boolean>) => {
        setState('pressed');
        void change().then(changed => setState(changed ? 'idle' : 'failed'), () => setState('failed'));
    };
    const stop = async () => {
        const people = losesView.map(({ principal, name }) => {
            const { key, displayName } = presentSharePrincipal({ ref: principal, name });
            // The dialog draws the face of this id: the same one as on the page.
            return { id: principal.kind === 'account' ? principal.accountId : key, name: displayName };
        });
        if (await Modal.confirm(t('sessionWork.cameBack.person.stopAsk'), t('sessionWork.cameBack.person.stopAskWhy'), {
            destructive: true, confirmText: t('sessionWork.cameBack.person.stopNow'),
            people: [{ label: t('sessionWork.cameBack.person.losesView'), people }],
        })) press(() => onStop(losesView.map(({ principal }) => principal)));
    };
    return { pressed: state === 'pressed', failed: state === 'failed', press, stop: () => { void stop(); } };
}

/** Takes back the plain View of the Task's people. Whoever still follows then has another way in, which only the Share window changes. */
function StopSharing(props: Readonly<{ pressed: boolean; byHand: boolean; onStop: () => void; onSharing: () => void }>) {
    return props.byHand ? <TextLinkButton testID="task-person:sharing" size="meta" label={t('sessionWork.cameBack.person.stopSharing')} onPress={props.onSharing} />
        : <TextLinkButton testID="task-person:stop-sharing" size="meta" disabled={props.pressed} label={t('sessionWork.cameBack.person.stopNow')} onPress={props.onStop} />;
}

function SharingFailed() {
    return <Text testID="task-person:sharing-failure" accessibilityRole="alert" variant="meta" style={styles.failure}>{t('sessionWork.cameBack.person.sharingFailed')}</Text>;
}

/** Under somebody else's running part: you can read along, or not yet and why, in the Session's own words. */
export function TaskReadAlongLine({ locked }: Readonly<{ locked?: SessionAddress }>) {
    const { theme } = useUnistyles();
    return <View testID="task-person:read-along" style={styles.line}><View style={styles.lineSaid}>
        <Icon name={locked ? 'lock' : 'eye'} size={14} color={theme.colors.text.secondary} />
        <Text variant="meta" style={styles.lineWords}>{t(locked ? 'sessionWork.cameBack.person.youCantYet' : 'sessionWork.cameBack.person.youFollow')}</Text>
        {locked ? <LockedReason session={locked} /> : null}
    </View></View>;
}

function LockedReason({ session: address }: Readonly<{ session: SessionAddress }>) {
    const { session } = useSessionAwareness(address.sessionId, address.serverId);
    const availability = session ? readBlockedSessionContentAvailability(readSessionContentAvailability(session)) : null;
    if (availability === null) return null;
    return <Text variant="meta" style={styles.lineWords}>{`· ${projectSessionBlockedSurfacePresentation({ kind: 'content_blocked', availability }, { collaborationAvailable: false }).title}`}</Text>;
}

/** For as long as a Session that no longer works on the Task is still shared. `unread`: that can't be read just now. */
export function TaskStillSharedLine(props: Readonly<{ unread: boolean; losesView: readonly VisibleTaskRecipient[]; onStop: StopSharingPress; onSharing: () => void }>) {
    const { theme } = useUnistyles();
    const { pressed, failed, stop } = useSharingPress(props.losesView, props.onStop);
    return <View testID="task-person:still-shared" style={styles.followed}>
        <View style={styles.line}>
            {props.unread ? null : <View style={styles.lineSaid}><Icon name="eye" size={14} color={theme.colors.text.secondary} /><Text variant="meta" style={styles.lineWords}>{t('sessionWork.cameBack.person.stillShared')}</Text></View>}
            <StopSharing pressed={pressed} byHand={props.losesView.length === 0} onStop={stop} onSharing={props.onSharing} />
        </View>
        {failed ? <SharingFailed /> : null}
    </View>;
}

const styles = StyleSheet.create(theme => ({
    bar: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 34, paddingHorizontal: 12, borderBottomWidth: 1, borderBottomColor: theme.colors.border.default },
    barTitle: { flex: 1, minWidth: 0 },
    body: { flexGrow: 1, paddingVertical: 12, paddingHorizontal: 16 },
    middle: { flexGrow: 1, alignItems: 'center', justifyContent: 'center', gap: 12 },
    reads: { gap: 3, alignItems: 'center' },
    faces: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', columnGap: 16, rowGap: 10 },
    face: { alignItems: 'center', gap: 4, maxWidth: 104 },
    dimmed: { opacity: 0.45 },
    faceLock: { position: 'absolute', right: -5, bottom: -4, width: 17, height: 17, borderRadius: 9, alignItems: 'center', justifyContent: 'center', backgroundColor: theme.colors.surface.base },
    more: { width: 28, height: 28, borderRadius: 14, alignItems: 'center', justifyContent: 'center', backgroundColor: theme.colors.surface.inset },
    live: { height: 202 },
    hit: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, borderRadius: 13 },
    quiet: { color: theme.colors.text.secondary },
    centered: { textAlign: 'center' },
    failure: { color: theme.colors.text.destructive, textAlign: 'center' },
    followed: { gap: 12 },
    line: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'center', columnGap: 12, rowGap: 4 },
    lineSaid: { flexDirection: 'row', alignItems: 'center', gap: 7, flexShrink: 1, borderRadius: 6 },
    lineWords: { color: theme.colors.text.secondary, flexShrink: 1 },
}));
