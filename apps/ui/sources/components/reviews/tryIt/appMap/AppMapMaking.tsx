import * as React from 'react';
import { Platform, View } from 'react-native';
import Animated, { FadeIn, LinearTransition } from 'react-native-reanimated';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HAPPIER_PAGE_METRICS } from '@happier-dev/plugin-ui/presentation';

import type { BrowserStreamedPageRect } from '@/components/browser/adapters/BrowserStreamedTarget';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';
import { RouteBarTitle } from '@/components/ui/layout/RouteBarTitle';
import { ItemList } from '@/components/ui/lists/ItemList';
import { PageContentColumn } from '@/components/ui/lists/PageContentColumn';
import { PageHeader, type PageHeaderPrimaryAction } from '@/components/ui/layout/PageHeader';
import { measureRectInContainer, type FlightRect } from '@/components/ui/motion/rectFlight';
import { Text } from '@/components/ui/text/Text';
import { useReducedMotionPreference } from '@/hooks/ui/useReducedMotionPreference';
import { t } from '@/text';
import { useDeviceType } from '@/utils/platform/responsive';

import { AppMapGrid, AppMapSection } from './AppMapGrid';
import { AppMapLift } from './AppMapLift';
import { AppMapPicture, type AppMapItem } from './AppMapPicture';
import { groupAppFeatures } from './appMapProposal';
import { APP_FEATURE_COVER_ASPECT_RATIO } from './renderAppFeatureCover';
import { useTileGlide, type TilePlaces } from './useTileGlide';

/** Lab `unfold`: how long the ring stands before the part lifts off, what the others take to make room, and the pause after. */
const RING_MS = 420;
const GLIDE_MS = 360;
const PAUSE_MS = 120;
const FOUND_MS = 600;
const STILL_FADE_MS = 160;

/** A part of the screen as shares of it. */
export type ScreenPart = Readonly<{ x: number; y: number; width: number; height: number }>;
type Moment = Readonly<{ name: string; ring: FlightRect }> & (Readonly<{ phase: 'ring' }> | Readonly<{ phase: 'lift'; from: FlightRect; to: FlightRect }> | Readonly<{ phase: 'place' }>);

const wait = (ms: number) => new Promise<void>(resolve => { setTimeout(resolve, ms); });

export type AppMapMakingProps = Readonly<{
    appName: string;
    agentName: string;
    address: string | null;
    items: readonly AppMapItem[];
    /** Draws the live screen; it says where the page stands in it. */
    renderScreen: (onPageRect: (rect: BrowserStreamedPageRect | null) => void) => React.ReactNode;
    /** Where the tester saw this feature. */
    partOf: (name: string) => ScreenPart | null;
    /** The tester is done: what is still on its way lands, then `onDone`. */
    ended: boolean;
    onDone: (places: TilePlaces) => void;
    stop: PageHeaderPrimaryAction | null;
}>;

/** Lab `qmap/making`: the screen the tester is on, and the map filling up beside it. */
export function AppMapMaking(props: AppMapMakingProps) {
    const { address, agentName, appName, ended, items, onDone, partOf, stop } = props;
    const { theme } = useUnistyles();
    const phone = useDeviceType() === 'phone';
    const reducedMotion = useReducedMotionPreference();
    const glide = useTileGlide();
    const page = React.useRef<View>(null);
    const screen = React.useRef<View>(null);
    const pictures = React.useRef(new Map<string, View>());
    const pageRect = React.useRef<BrowserStreamedPageRect | null>(null);
    const onPageRect = React.useCallback((rect: BrowserStreamedPageRect | null) => { pageRect.current = rect; }, []);
    // What was there when the page opened stands there; only what comes afterwards lifts off.
    const [placed, setPlaced] = React.useState<ReadonlySet<string>>(() => new Set(items.map(({ page: { name } }) => name)));
    const [moment, setMoment] = React.useState<Moment | null>(null);
    const [resting, setResting] = React.useState(false);
    const from = React.useRef<TilePlaces | null>(null);
    React.useLayoutEffect(() => {
        if (!from.current) return;
        glide.play(from.current, { durationMs: GLIDE_MS });
        from.current = null;
    }, [glide, placed]);

    const place = React.useCallback((name: string) => {
        from.current = glide.read();
        setPlaced(current => new Set(current).add(name));
    }, [glide]);
    const next = items.find(({ page: { name } }) => !placed.has(name))?.page.name ?? null;
    const waits = moment !== null || resting;
    const latest = React.useRef({ partOf, reducedMotion });
    React.useEffect(() => { latest.current = { partOf, reducedMotion }; });
    React.useEffect(() => {
        if (next === null || waits) return;
        const part = latest.current.partOf(next);
        const rect = pageRect.current;
        if (part && rect && !latest.current.reducedMotion) {
            setMoment({ name: next, phase: 'ring', ring: { x: rect.x + part.x * rect.width, y: rect.y + part.y * rect.height, w: part.width * rect.width, h: part.height * rect.height } });
            return;
        }
        // Nothing to lift it from (its screen isn't there, or the person asked for less motion): it stands in its place.
        place(next);
        setResting(true);
    }, [next, place, waits]);
    // Each step of the moment follows the one before it; leaving the page ends it.
    React.useEffect(() => {
        if (moment === null) return undefined;
        let live = true;
        void (async () => {
            if (moment.phase === 'ring') {
                await wait(RING_MS);
                if (!live) return;
                place(moment.name);
                setMoment({ name: moment.name, ring: moment.ring, phase: 'place' });
            } else if (moment.phase === 'place') {
                const [stage, tile] = await Promise.all([measureRectInContainer(screen.current, page.current), measureRectInContainer(pictures.current.get(moment.name), page.current)]);
                if (!live) return;
                if (!stage || !tile || tile.w === 0) { setMoment(null); setResting(true); return; }
                const { ring } = moment;
                // The picture is 16:10, the marked part may be a little lower or higher: it lifts off from the middle of it.
                const h = ring.w / APP_FEATURE_COVER_ASPECT_RATIO;
                setMoment({ ...moment, phase: 'lift', from: { x: stage.x + ring.x, y: stage.y + ring.y + (ring.h - h) / 2, w: ring.w, h }, to: tile });
            }
        })();
        return () => { live = false; };
    }, [moment, place]);
    React.useEffect(() => {
        if (!resting) return undefined;
        const timer = setTimeout(() => setResting(false), PAUSE_MS);
        return () => clearTimeout(timer);
    }, [resting]);
    const landed = React.useCallback(() => { setMoment(null); setResting(true); }, []);

    const done = ended && next === null && !waits;
    const finish = React.useRef(onDone);
    React.useEffect(() => { finish.current = onDone; });
    React.useEffect(() => {
        if (!done) return undefined;
        const timer = setTimeout(() => finish.current(glide.read()), latest.current.reducedMotion ? 0 : FOUND_MS);
        return () => clearTimeout(timer);
    }, [done, glide]);

    const shown = items.filter(({ page: { name } }) => placed.has(name));
    const { groups, notReached } = groupAppFeatures(shown);
    const title = t('appMap.goingThrough', { app: appName });
    const who = address ? t('appMap.agentOn', { agent: agentName, address }) : agentName;
    const now = done || ended && next === null ? t('appMap.found') : moment ? items.find(({ page: { name } }) => name === moment.name)?.page.title ?? '' : t('appMap.looking');
    const tile = (item: AppMapItem) => {
        const { name, title: called } = item.page;
        const flying = moment !== null && moment.name === name && moment.phase !== 'ring';
        return <Animated.View key={name} testID={`app-map:found:${name}`} layout={Platform.OS === 'web' || reducedMotion ? undefined : LinearTransition.duration(GLIDE_MS)}
            entering={reducedMotion ? FadeIn.duration(STILL_FADE_MS) : undefined}>
            <View ref={node => { glide.register(name)(node); if (node) pictures.current.set(name, node); else pictures.current.delete(name); }} style={flying ? styles.away : undefined}>
                <AppMapPicture source={item.picture} still={item.still} words={item.page.notReached === undefined ? item.page.worksWhen : item.page.notReached} size={phone ? 'phoneMini' : 'mini'} testID={`app-map:picture:${name}`} />
            </View>
            <Text variant="meta" style={styles.name}>{called}</Text>
        </Animated.View>;
    };
    const map = <View style={phone ? null : styles.map} testID="app-map:filling" accessibilityLiveRegion="polite">
        {[...groups, ...(notReached.length > 0 ? [{ name: t('appMap.notReached'), features: notReached }] : [])].map((group, index) =>
            <Animated.View key={group.name ?? ''} entering={reducedMotion ? undefined : FadeIn.duration(300)}>
                <AppMapSection testID={`app-map:group:${index}`} title={group.name} first={index === 0} tight>
                    <AppMapGrid columns={3} size={phone ? 'phoneMini' : 'mini'}>{group.features.map(tile)}</AppMapGrid>
                </AppMapSection>
            </Animated.View>)}
    </View>;
    const ringed = moment?.phase === 'ring' ? moment : null;
    const lifted = moment?.phase === 'lift' ? moment : null;
    const liftedItem = lifted && items.find(({ page: { name } }) => name === lifted.name);
    return <>
        <RouteBarTitle title={title} />
        <ItemList pageColumn="wide" testID="app-map:making">
            <PageHeader title={title} testID="app-map:header" meta={phone ? [{ key: 'leave', text: t('appMap.canLeavePhone') }]
                : [{ key: 'who', text: who }, { key: 'leave', text: t('appMap.canLeave') }]} />
            <PageContentColumn style={phone ? styles.phoneColumn : styles.column}>
                <View ref={page} style={phone ? styles.phonePage : styles.page}>
                    <View style={[phone ? styles.phoneLive : styles.live, Platform.OS === 'web' ? stickyOnWeb(phone) : null]}>
                        <View ref={screen} style={styles.screen} testID="app-map:screen">
                            {props.renderScreen(onPageRect)}
                            {ringed ? <Animated.View testID="app-map:ring" entering={FadeIn.duration(200)} style={[styles.ring,
                                { left: ringed.ring.x, top: ringed.ring.y, width: ringed.ring.w, height: ringed.ring.h }]} /> : null}
                        </View>
                        <View style={styles.now}>
                            {done || ended ? null : <ActivitySpinner size="small" color={theme.colors.text.secondary} />}
                            <Text variant="body" style={styles.nowWords} numberOfLines={1} accessibilityLiveRegion="polite" testID="app-map:now">{now}</Text>
                            {stop && !ended ? <RoundButton size="small" display="ghost" testID="app-map:stop" title={t('appMap.stop')} accessibilityLabel={stop.title}
                                loading={stop.loading} disabled={stop.disabled} onPress={stop.onPress} /> : null}
                        </View>
                    </View>
                    {map}
                    {lifted && liftedItem ? <AppMapLift key={lifted.name} from={lifted.from} to={lifted.to} onLanded={landed}>
                        <AppMapPicture source={liftedItem.picture} still={liftedItem.still} words={liftedItem.page.worksWhen} size="mini" />
                    </AppMapLift> : null}
                </View>
            </PageContentColumn>
        </ItemList>
    </>;
}

/** The live screen stays in view while the map grows below it. The phone's own App lets it scroll away. */
const stickyOnWeb = (phone: boolean) => ({ position: 'sticky', top: phone ? 0 : 20 }) as unknown as object;

const styles = StyleSheet.create(theme => ({
    column: { paddingTop: theme.space.s20, paddingHorizontal: HAPPIER_PAGE_METRICS.pageTextInsetPx },
    phoneColumn: { paddingTop: theme.space.s8, paddingHorizontal: HAPPIER_PAGE_METRICS.pageTextInsetPx },
    page: { flexDirection: 'row', alignItems: 'flex-start', gap: theme.space.s32 },
    phonePage: { gap: theme.space.s14 },
    live: { flex: 1, minWidth: 0 },
    phoneLive: { zIndex: 6, paddingBottom: theme.space.s8, backgroundColor: theme.colors.surface.base },
    screen: { width: '100%', aspectRatio: APP_FEATURE_COVER_ASPECT_RATIO, borderRadius: 12, overflow: 'hidden', borderWidth: StyleSheet.hairlineWidth, borderColor: theme.colors.border.default },
    ring: { position: 'absolute', borderRadius: 10, pointerEvents: 'none',
        boxShadow: `0 0 0 2.5px ${theme.colors.overlay.mediaPaper}, 0 0 0 5px ${theme.colors.overlay.stageImmersive}, 0 0 0 2000px ${theme.colors.overlay.scrimSoft}` },
    now: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s10, minHeight: 32, marginTop: theme.space.s12 },
    nowWords: { flex: 1, minWidth: 0, color: theme.colors.text.primary },
    map: { flex: 1, minWidth: 0 },
    name: { marginTop: 7, color: theme.colors.text.secondary },
    away: { opacity: 0 },
}));
