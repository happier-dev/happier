import * as React from 'react';
import { Platform, View } from 'react-native';
import Animated, { FadeIn, LinearTransition } from 'react-native-reanimated';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HAPPIER_PAGE_METRICS } from '@happier-dev/plugin-ui/presentation';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';
import { RouteBarTitle } from '@/components/ui/layout/RouteBarTitle';
import { ItemList } from '@/components/ui/lists/ItemList';
import { PageContentColumn } from '@/components/ui/lists/PageContentColumn';
import { PageHeader, type PageHeaderPrimaryAction } from '@/components/ui/layout/PageHeader';
import { Text } from '@/components/ui/text/Text';
import { useReducedMotionPreference } from '@/hooks/ui/useReducedMotionPreference';
import { t } from '@/text';
import { useDeviceType } from '@/utils/platform/responsive';

import { AppMapGrid, AppMapSection } from './AppMapGrid';
import { AppMapPicture, type AppMapItem } from './AppMapPicture';
import { groupAppFeatures } from './appMapProposal';
import { APP_FEATURE_COVER_ASPECT_RATIO } from './renderAppFeatureCover';
import { useTileGlide, type TilePlaces } from './useTileGlide';

/** What the others take to make room for a new one, and how long its name stands under the screen. */
const GLIDE_MS = 360;
const FOUND_MS = 600;
const STILL_FADE_MS = 160;

export type AppMapMakingProps = Readonly<{
    appName: string;
    agentName: string;
    address: string | null;
    items: readonly AppMapItem[];
    /** The live screen. */
    screen: React.ReactNode;
    /** The tester is done: what is still on its way lands, then `onDone`. */
    ended: boolean;
    onDone: (places: TilePlaces) => void;
    stop: PageHeaderPrimaryAction | null;
}>;

/** Lab `qmap/making`: the screen the tester is on, and the map filling up beside it. */
export function AppMapMaking(props: AppMapMakingProps) {
    const { address, agentName, appName, ended, items, onDone, screen, stop } = props;
    const { theme } = useUnistyles();
    const phone = useDeviceType() === 'phone';
    const reducedMotion = useReducedMotionPreference();
    const glide = useTileGlide();
    // What was there when the page opened stands there; what comes afterwards appears one at a time.
    const [placed, setPlaced] = React.useState<ReadonlySet<string>>(() => new Set(items.map(({ page: { name } }) => name)));
    const [arriving, setArriving] = React.useState<string | null>(null);
    const from = React.useRef<TilePlaces | null>(null);
    React.useLayoutEffect(() => {
        if (!from.current) return;
        glide.play(from.current, { durationMs: GLIDE_MS });
        from.current = null;
    }, [glide, placed]);

    const next = items.find(({ page: { name } }) => !placed.has(name))?.page.name ?? null;
    React.useEffect(() => {
        if (next === null || arriving !== null) return;
        // Testers report once they have moved on, so nothing says where on the screen this was.
        from.current = glide.read();
        setPlaced(current => new Set(current).add(next));
        setArriving(next);
    }, [arriving, glide, next]);
    React.useEffect(() => {
        if (arriving === null) return undefined;
        const timer = setTimeout(() => setArriving(null), FOUND_MS);
        return () => clearTimeout(timer);
    }, [arriving]);

    const done = ended && next === null && arriving === null;
    const finish = React.useRef(onDone);
    React.useEffect(() => { finish.current = onDone; });
    React.useEffect(() => {
        if (!done) return undefined;
        const timer = setTimeout(() => finish.current(glide.read()), reducedMotion ? 0 : FOUND_MS);
        return () => clearTimeout(timer);
    }, [done, glide, reducedMotion]);

    const shown = items.filter(({ page: { name } }) => placed.has(name));
    const { groups, notReached } = groupAppFeatures(shown);
    const title = t('appMap.goingThrough', { app: appName });
    const who = address ? t('appMap.agentOn', { agent: agentName, address }) : agentName;
    const now = done || ended && next === null ? t('appMap.found') : arriving !== null ? items.find(({ page: { name } }) => name === arriving)?.page.title ?? '' : t('appMap.looking');
    const tile = (item: AppMapItem) => {
        const { name, title: called } = item.page;
        return <Animated.View key={name} testID={`app-map:found:${name}`} layout={Platform.OS === 'web' || reducedMotion ? undefined : LinearTransition.duration(GLIDE_MS)}
            entering={FadeIn.duration(reducedMotion ? STILL_FADE_MS : GLIDE_MS)}>
            <View ref={glide.register(name)}>
                <AppMapPicture source={item.picture} words={item.page.notReached === undefined ? item.page.worksWhen : item.page.notReached} size={phone ? 'phoneMini' : 'mini'} testID={`app-map:picture:${name}`} />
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
    return <>
        <RouteBarTitle title={title} />
        <ItemList pageColumn="wide" testID="app-map:making">
            <PageHeader title={title} testID="app-map:header" meta={phone ? [{ key: 'leave', text: t('appMap.canLeavePhone') }]
                : [{ key: 'who', text: who }, { key: 'leave', text: t('appMap.canLeave') }]} />
            <PageContentColumn style={phone ? styles.phoneColumn : styles.column}>
                <View style={phone ? styles.phonePage : styles.page}>
                    <View style={[phone ? styles.phoneLive : styles.live, Platform.OS === 'web' ? stickyOnWeb(phone) : null]}>
                        <View style={styles.screen} testID="app-map:screen">{screen}</View>
                        <View style={styles.now}>
                            {done || ended ? null : <ActivitySpinner size="small" color={theme.colors.text.secondary} />}
                            <Text variant="body" style={styles.nowWords} numberOfLines={1} accessibilityLiveRegion="polite" testID="app-map:now">{now}</Text>
                            {stop && !ended ? <RoundButton size="small" display="ghost" testID="app-map:stop" title={t('appMap.stop')} accessibilityLabel={stop.title}
                                loading={stop.loading} disabled={stop.disabled} onPress={stop.onPress} /> : null}
                        </View>
                    </View>
                    {map}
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
    now: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s10, minHeight: 32, marginTop: theme.space.s12 },
    nowWords: { flex: 1, minWidth: 0, color: theme.colors.text.primary },
    map: { flex: 1, minWidth: 0 },
    name: { marginTop: 7, color: theme.colors.text.secondary },
}));
