import * as React from 'react';
import { View } from 'react-native';
import Animated, { FadeIn } from 'react-native-reanimated';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HAPPIER_PAGE_METRICS, HAPPIER_STATE_LINE_METRICS } from '@happier-dev/plugin-ui/presentation';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { PageHeader } from '@/components/ui/layout/PageHeader';
import { PagePinned } from '@/components/ui/layout/PagePinnedBarSlot';
import { RouteBarTitle } from '@/components/ui/layout/RouteBarTitle';
import { ItemList } from '@/components/ui/lists/ItemList';
import { PageContentColumn } from '@/components/ui/lists/PageContentColumn';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { useReducedMotionPreference } from '@/hooks/ui/useReducedMotionPreference';
import { t } from '@/text';
import { useDeviceType } from '@/utils/platform/responsive';

import { AppMapGrid, AppMapSection } from './AppMapGrid';
import type { AppMapItem } from './AppMapPicture';
import { AppMapReadWarning, type AppMapReadIssue } from './AppMapReadWarning';
import { AppMapPicture } from './AppMapPicture';
import { AppMapPlace, NamedText } from './AppMapPlace';
import { groupAppFeatures } from './appMapProposal';
import { AppMapName, AppMapTile, type AppMapTileActions } from './AppMapTile';
import type { AppMapWriter } from './appMapWriter';
import type { AppMapEditing } from './useAppMapEdits';
import { useTileGlide, type TilePlaces } from './useTileGlide';

/** Lab `glide`: the small pictures of the running view grow into this page, one a little after the other. */
const GROW = { durationMs: 640, staggerMs: 22 } as const;
const ARRIVE = { delayMs: 260, durationMs: 320 } as const;

export type AppMapProposalProps = Readonly<{
    appName: string;
    items: readonly AppMapItem[];
    writer: AppMapWriter | null;
    /** Something in the project would change. */
    changes: boolean;
    /** The pages of the project itself, opened to correct them, starting with the name of this one. A page that can't be read stops none of the others. */
    saved?: Readonly<{ startWith: string | null; onReadAgain: () => void }>;
    /** The exploration ended before it was done, and why. */
    stopped: string | null;
    /** The project's own pages couldn't be read, so nothing can be compared with them yet. */
    unread: (() => void) | null;
    readIssue?: AppMapReadIssue;
    /** Where the tiles stood in the running view. */
    enterFrom: TilePlaces | null;
    onEdit: AppMapEditing;
    onOpenPicture: (name: string) => void;
    onKeep: () => void;
    onLeave: () => void;
}>;

/** Lab `qmap/proposal`: everything that was found, to correct before anything is kept. */
export function AppMapProposal(props: AppMapProposalProps) {
    const { appName, enterFrom, items, onEdit, onKeep, onLeave, onOpenPicture, saved, writer } = props;
    const { theme } = useUnistyles();
    const phone = useDeviceType() === 'phone';
    const reducedMotion = useReducedMotionPreference();
    const glide = useTileGlide();
    const [editing, setEditing] = React.useState<string | null>(saved?.startWith ?? null);
    const [joining, setJoining] = React.useState<string | null>(null);
    const [over, setOver] = React.useState<string | null>(null);
    const origin = React.useRef(enterFrom);
    React.useLayoutEffect(() => {
        if (origin.current) glide.play(origin.current, GROW);
        origin.current = null;
    }, [glide]);
    const titleOf = (name: string) => items.find(({ page }) => page.name === name)?.page.title ?? name;
    const seeker = joining !== null && items.some(({ page }) => page.name === joining) ? joining : null;

    const rename = useEventCallback((name: string, title: string | null) => {
        setEditing(current => current === name ? null : current);
        const next = title?.trim();
        if (next && next !== titleOf(name)) onEdit({ kind: 'rename', name, title: next });
    });
    const join = useEventCallback((from: string, into: string) => {
        const title = titleOf(from);
        setJoining(null);
        onEdit({ kind: 'join', name: into, from }, { text: t('appMap.joinedWith', { title }), emphasis: title });
        // Two things under one name: it asks for the name they have together.
        setEditing(into);
    });
    const separate = useEventCallback((name: string) => onEdit({ kind: 'separate', name }));
    const takeOut = useEventCallback((name: string) => { const title = titleOf(name); onEdit({ kind: 'take_out', name }, { text: t('appMap.isOut', { title }), emphasis: title }); });
    const openPicture = useEventCallback((name: string) => onOpenPicture(name));
    const actions = React.useMemo((): AppMapTileActions => ({ startRename: setEditing, rename, startJoin: setJoining, join, separate, openPicture, ...(saved ? {} : { takeOut }) }), [join, openPicture, rename, saved === undefined, separate, takeOut]); // eslint-disable-line react-hooks/exhaustive-deps
    const drag = React.useMemo(() => ({ at: glide.at, over: setOver }), [glide]);
    React.useEffect(() => {
        if (seeker === null || typeof window === 'undefined' || typeof window.addEventListener !== 'function') return undefined;
        const leave = (event: KeyboardEvent) => { if (event.key === 'Escape') { event.stopPropagation(); setJoining(null); } };
        window.addEventListener('keydown', leave);
        return () => window.removeEventListener('keydown', leave);
    }, [seeker]);

    const { groups, notReached } = groupAppFeatures(items);
    const title = t('appMap.canDo', { app: appName });
    const readAgain = props.unread ?? (props.readIssue ? saved?.onReadAgain : undefined);
    const canKeep = writer !== null && props.changes && !props.unread;
    const keep = canKeep ? { title: t('appMap.keep'), testID: 'app-map:keep', onPress: onKeep } : undefined;
    const entering = origin.current && !reducedMotion ? FadeIn.delay(ARRIVE.delayMs).duration(ARRIVE.durationMs) : undefined;
    return <>
        <RouteBarTitle title={title} />
        <ItemList pageColumn="wide" testID="app-map:proposal">
            <PageHeader title={title} testID="app-map:header" {...(phone ? {} : { primaryAction: keep,
                actions: <RoundButton display="secondary" testID="app-map:not-now" title={t(saved ? 'common.cancel' : 'appMap.notNow')} onPress={onLeave} /> })} />
            <PageContentColumn style={phone ? styles.phoneColumn : styles.column}>
                <Animated.View entering={entering} style={styles.lead}>
                    {props.stopped !== null ? <View style={styles.stateLine}><SurfaceStateCard testID="app-map:stopped" kind="warning" size="line" title={t('appMap.stoppedEarly')} reason={props.stopped || undefined} /></View> : null}
                    {seeker === null ? <Text variant="lead" style={styles.say}>{t(saved ? 'appMap.leadSaved' : 'appMap.lead')}</Text>
                        : <View style={styles.ask} accessibilityLiveRegion="polite" testID="app-map:joining">
                            <NamedText variant="lead" text={t('appMap.joinAsk', { title: titleOf(seeker) })} name={titleOf(seeker)} />
                            <TextLinkButton testID="app-map:joining:leave" size="label" label={t('appMap.leaveIt')} onPress={() => setJoining(null)} />
                        </View>}
                    {readAgain ? <View style={styles.stateLine}><AppMapReadWarning testID="app-map:unread" issue={props.readIssue ?? {}} onRetry={readAgain} /></View>
                        : writer && !props.changes && !saved ? <Text variant="body" testID="app-map:nothing-changed" style={styles.say}>{t('appMap.nothingChanged')}</Text>
                            : writer && !saved && items.some(item => item.picture) ? <AppMapPlace writer={writer} what="pictures" /> : null}
                </Animated.View>
                {groups.map((group, index) => <AppMapSection key={group.name ?? ''} testID={`app-map:group:${index}`} title={group.name} tight={phone}>
                    <AppMapGrid columns={phone ? 2 : 3} size={phone ? 'phoneTile' : 'tile'} firstWide={phone && group.features.length % 2 === 1}>
                        {group.features.map((item, place) => <AppMapTile key={item.page.name} item={item} phone={phone} half={phone && (place > 0 || group.features.length % 2 === 0)} editing={editing === item.page.name} hasPictures={!saved || item.page.picture !== undefined} joining={seeker} target={over === item.page.name}
                            actions={actions} drag={drag} pictureRef={glide.register(item.page.name)} />)}
                    </AppMapGrid>
                </AppMapSection>)}
                {notReached.length > 0 ? <AppMapSection testID="app-map:not-reached" title={t('appMap.notReached')} tight={phone}>
                    <View style={styles.missed}>{notReached.map(item => <View key={item.page.name} testID={`app-map:tile:${item.page.name}`} style={[styles.miss, phone ? styles.missPhone : null]}>
                        <View ref={glide.register(item.page.name)} style={{ width: phone ? 128 : 160 }}><AppMapPicture source={item.picture} still={item.still} words={t('appMap.notReached')} size="tile" /></View>
                        <View style={styles.missWords}>
                            <AppMapName name={item.page.name} title={item.page.title} editing={editing === item.page.name} actions={actions} />
                            <Text variant="body" style={styles.quiet}>{item.page.notReached}</Text>
                        </View>
                        {saved ? null : <RoundButton size="small" display="ghost" testID={`app-map:out:${item.page.name}`} title={t('appMap.takeOut')} accessibilityLabel={t('appMap.takeOutThis', { title: item.page.title })} onPress={() => takeOut(item.page.name)} />}
                    </View>)}</View>
                </AppMapSection> : null}
                <View style={{ height: theme.space.s32 }} />
            </PageContentColumn>
        </ItemList>
        {phone && keep ? <PagePinned><RoundButton size="normal" testID={keep.testID} title={keep.title} onPress={keep.onPress} style={styles.across} /></PagePinned> : null}
    </>;
}

const styles = StyleSheet.create(theme => ({
    column: { paddingTop: theme.space.s24, paddingHorizontal: HAPPIER_PAGE_METRICS.pageTextInsetPx },
    phoneColumn: { paddingTop: theme.space.s8, paddingHorizontal: HAPPIER_PAGE_METRICS.pageTextInsetPx },
    lead: { gap: theme.space.s12 },
    /** Its mark, not its own inset, stands on the edge of the words below. */
    stateLine: { marginHorizontal: -HAPPIER_STATE_LINE_METRICS.paddingHorizontalPx },
    say: { maxWidth: 700, color: theme.colors.text.secondary },
    ask: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: theme.space.s8 },
    missed: { gap: theme.space.s16 },
    miss: { flexDirection: 'row', alignItems: 'center', gap: 18 },
    missPhone: { flexWrap: 'wrap' },
    missWords: { flex: 1, minWidth: 160 },
    quiet: { color: theme.colors.text.secondary },
    across: { width: '100%' },
}));
