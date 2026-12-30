import * as React from 'react';
import { Pressable, View } from 'react-native';
import Animated, { cubicBezier } from 'react-native-reanimated';
import Svg, { Path } from 'react-native-svg';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { useSessionMachinePresenceId } from '@/components/sessions/model/useSessionMachineTarget';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { Text } from '@/components/ui/text/Text';
import { useReducedMotionPreference } from '@/hooks/ui/useReducedMotionPreference';
import { shadowLevelStyle } from '@/shadowElevation';
import { useMachinePresenceSummary } from '@/sync/domains/machines/reachability/useMachinePresenceSummary';
import { useSession } from '@/sync/domains/state/storage';
import { t } from '@/text';
import { useHostActivelyViewed } from '@/utils/runtime/useHostActivelyViewed';
import { useSessionStatus } from '@/utils/sessions/sessionUtils';

/** A Crew this person invited, as it stands behind the message field. Its members carry To's own ids. */
export type DiscussionComposerCrewGroup = Readonly<{
    crewId: string;
    name: string;
    members: readonly Readonly<{ id: string; sessionId: string | null; mark: React.ReactNode }>[];
}>;

type MemberActivity = 'resting' | 'working' | 'computerOff';

const VISIBLE_FACES = 6;
const PEEK_HEIGHT_PX = 56;
const FACE_PX = Object.freeze({ wide: 38, phone: 34 });
/** How far a face stands below the field's upper edge: up when it is asked, most of it hidden while it sleeps. */
const RISE_PX = Object.freeze({ awake: -5, hovered: 8, asleep: 17 });
const CLOSED_EYES = 'M10.500 13.500c1.600 2.600 5.400 2.600 7 0M22.500 13.500c1.600 2.600 5.400 2.600 7 0';
const MOON = 'M19.500 14.500A8 8 0 0 1 9.500 4.500a8 8 0 1 0 10 10Z';

const at = (translateY: number) => ({ transform: [{ translateY }] });
const BREATHES = { from: at(RISE_PX.asleep), '50%': at(14), to: at(RISE_PX.asleep) };
const WORKS = { from: at(RISE_PX.awake), '40%': at(-12), to: at(RISE_PX.awake) };
const FLOATS = { from: { ...at(0), opacity: 1 }, '50%': { ...at(-3), opacity: 0.6 }, to: { ...at(0), opacity: 1 } };

/**
 * The faces of the Crews in a Discussion, looking over the upper edge of the message field. A sleeping Crew is asked
 * with a press: To then names it, and sending starts it as any other choice in To does.
 */
export function DiscussionComposerCrew(props: Readonly<{
    crews: readonly DiscussionComposerCrewGroup[];
    serverId: string;
    phone: boolean;
    /** Whom this message asks, from To. */
    askedIds: readonly string[];
    /** Members that may answer; a Crew without one can't be asked. */
    answerableIds: ReadonlySet<string>;
    /** Absent while the message itself says whom it asks, or can't be written. */
    onToggle?: (memberIds: readonly string[]) => void;
}>) {
    const moving = useHostActivelyViewed() && useLayoutPresentationActive();
    const still = useReducedMotionPreference() || !moving;
    return (
        <View style={styles.row} pointerEvents="box-none">
            {props.crews.map(crew => <CrewFaces key={crew.crewId} {...props} crew={crew} still={still} />)}
        </View>
    );
}

function CrewFaces(props: React.ComponentProps<typeof DiscussionComposerCrew> & Readonly<{ crew: DiscussionComposerCrewGroup; still: boolean }>) {
    const { crew, onToggle, phone, still } = props;
    const { theme } = useUnistyles();
    const [hovered, setHovered] = React.useState(false);
    const [activities, setActivities] = React.useState<ReadonlyMap<string, MemberActivity>>(() => new Map());
    const report = React.useCallback((id: string, activity: MemberActivity) => setActivities(current =>
        (current.get(id) ?? 'resting') === activity ? current : new Map(current).set(id, activity)), []);
    const activityOf = (id: string) => activities.get(id) ?? 'resting';
    const memberIds = React.useMemo(() => crew.members.map(member => member.id), [crew.members]);
    const working = memberIds.some(id => activityOf(id) === 'working');
    const askedIds = memberIds.filter(id => props.askedIds.includes(id));
    // Whoever would answer decides it; a member that never started has no computer yet.
    const answeringIds = askedIds.length > 0 ? askedIds : memberIds.filter(id => props.answerableIds.has(id));
    const computerOff = !working && answeringIds.length > 0 && answeringIds.every(id => activityOf(id) === 'computerOff');
    const asked = !computerOff && askedIds.length > 0;
    const press = !computerOff && onToggle && memberIds.some(id => props.answerableIds.has(id)) ? () => onToggle(memberIds) : undefined;
    // The Crew stands up as one; To names the member that answers.
    const pose = working ? 'working' : computerOff ? 'off' : asked ? 'awake' : hovered && press ? 'hovered' : 'asleep';
    const { name } = crew;
    const label = working ? t('session.collaboration.discussion.controls.crewWorking', { name })
        : computerOff ? t('session.collaboration.discussion.controls.crewComputerOff')
        : asked ? null : t('session.collaboration.discussion.controls.crewAsleep', { name });
    const spoken = [computerOff ? name : null, label ?? t('session.collaboration.discussion.controls.crewWillAnswer', { name }),
        !press ? null : asked ? t('session.collaboration.discussion.controls.crewPressNotToAsk') : t('session.collaboration.discussion.controls.crewPressToAsk'),
    ].filter(part => part !== null).join('. ');
    return (
        <Pressable
            testID={`session-discussion-composer-crew:${crew.crewId}`}
            accessibilityRole="button"
            accessibilityLabel={spoken}
            accessibilityState={{ disabled: !press, selected: asked }}
            disabled={!press}
            onPress={press}
            onHoverIn={() => setHovered(true)}
            onHoverOut={() => setHovered(false)}
            style={styles.crew}
        >
            {crew.members.map(member => <MemberActivityReader key={member.id} member={member} serverId={props.serverId} report={report} />)}
            {phone || label === null ? null : <Text variant="meta" numberOfLines={1} style={styles.label}>{label}</Text>}
            <View aria-hidden style={[styles.faces, { gap: phone ? 2 : 5 }]}>
                {crew.members.slice(0, VISIBLE_FACES).map((member, index) => <Face key={member.id} index={index} phone={phone} still={still}
                    mark={member.mark} pose={pose} />)}
                {pose === 'asleep' || pose === 'hovered' ? <Animated.View style={[styles.moon, still ? null : { animationName: FLOATS, animationDuration: '4.6s',
                    animationTimingFunction: 'ease-in-out', animationIterationCount: 'infinite' }]}>
                    <Svg width={13} height={13} viewBox="0 0 24 24"><Path d={MOON} fill={theme.colors.text.secondary} /></Svg>
                </Animated.View> : null}
            </View>
        </Pressable>
    );
}

/** One member's own state, read where a Session's state is decided; draws nothing. */
function MemberActivityReader(props: Readonly<{
    member: DiscussionComposerCrewGroup['members'][number];
    serverId: string;
    report: (id: string, activity: MemberActivity) => void;
}>) {
    const { member, report, serverId } = props;
    const status = useSessionStatus(useSession(member.sessionId ?? '', serverId));
    const machineId = useSessionMachinePresenceId(member.sessionId ?? '', serverId);
    // A computer that sleeps and wakes for a message still answers.
    const { reachability, asleepWake } = useMachinePresenceSummary(serverId, machineId);
    const activity: MemberActivity = machineId !== null && reachability === 'unreachable' && asleepWake !== 'onSend' ? 'computerOff'
        : status?.bucket === 'working' ? 'working' : 'resting';
    React.useEffect(() => { report(member.id, activity); return () => report(member.id, 'resting'); }, [activity, member.id, report]);
    return null;
}

function Face(props: Readonly<{ index: number; phone: boolean; still: boolean; mark: React.ReactNode;
    pose: 'asleep' | 'hovered' | 'awake' | 'working' | 'off' }>) {
    const { index, pose, still } = props;
    const { theme } = useUnistyles();
    const size = props.phone ? FACE_PX.phone : FACE_PX.wide;
    const up = pose === 'awake' || pose === 'working';
    const loop = still ? null : pose === 'asleep' ? { animationName: BREATHES, animationDuration: '4.6s' as const, animationDelay: `${index * 0.45}s` as const }
        : pose === 'working' ? { animationName: WORKS, animationDuration: '1.1s' as const, animationDelay: `${index * 0.13}s` as const } : null;
    const fade = still ? null : { transitionProperty: 'opacity' as const, transitionDuration: '0.2s' as const, transitionDelay: '0.1s' as const };
    return (
        <Animated.View style={[styles.face, up ? styles.faceUp : styles.faceDown, { width: size, height: size, borderRadius: size / 2 },
            at(up ? RISE_PX.awake : pose === 'hovered' ? RISE_PX.hovered : RISE_PX.asleep), pose === 'off' ? styles.faceOff : null,
            still ? null : { transitionProperty: 'transform' as const, transitionDuration: '0.55s' as const, transitionDelay: `${index * 0.06}s` as const,
                transitionTimingFunction: cubicBezier(0.3, 1.5, 0.5, 1) },
            loop && { ...loop, animationTimingFunction: 'ease-in-out' as const, animationIterationCount: 'infinite' as const }]}>
            <Animated.View style={[{ opacity: up ? 1 : 0 }, fade]}>{props.mark}</Animated.View>
            <Animated.View style={[styles.eyes, { opacity: up ? 0 : 0.72 }, fade]}>
                <Svg width={size} height={size} viewBox="0 0 40 40">
                    <Path d={CLOSED_EYES} fill="none" stroke={theme.colors.text.primary} strokeWidth={1.9} strokeLinecap="round" />
                </Svg>
            </Animated.View>
        </Animated.View>
    );
}

const styles = StyleSheet.create((theme) => ({
    // The faces stand on the field's own edge: the margin takes back the gap the composer keeps under other cards.
    row: { flexDirection: 'row', justifyContent: 'flex-end', paddingEnd: theme.space.s10, marginBottom: -theme.space.s8 },
    crew: { height: PEEK_HEIGHT_PX, flexDirection: 'row', alignItems: 'flex-end', overflow: 'hidden', flexShrink: 1, paddingStart: 4, paddingEnd: 16 },
    label: { flexShrink: 1, color: theme.colors.text.secondary, paddingEnd: theme.space.s12, paddingBottom: theme.space.s10 },
    faces: { flexDirection: 'row', flexShrink: 0 },
    face: { alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: theme.colors.border.default },
    faceUp: { backgroundColor: theme.dark ? theme.colors.surface.elevated : theme.colors.surface.base, ...shadowLevelStyle(theme.colors.shadowLevels[1]) },
    faceDown: { backgroundColor: theme.colors.surface.selected },
    faceOff: { opacity: 0.5 },
    eyes: { position: 'absolute' },
    moon: { position: 'absolute', end: -14, bottom: 32 },
}));
