import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierPressable } from '@happier-dev/plugin-ui/presentation';

import { MainScreenHeader } from '@/components/navigation/shell/MainScreenHeader';
import { EmptyState } from '@/components/ui/empty/EmptyState';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { ItemList } from '@/components/ui/lists/ItemList';
import { NavigationTitleChromeProvider } from '@/components/ui/layout/navigationTitleChrome';
import { PageLoadingRows } from '@/components/ui/layout/PageLoadingRows';
import { PAGE_LIST_METRICS } from '@/components/ui/lists/pageListMetrics';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';
import { useDeviceType } from '@/utils/platform/responsive';

import { ExperimentMiniPath } from './ExperimentMiniPath';
import { ExperimentPath } from './ExperimentPath';
import type { ExperimentView } from './experimentView';

/** One experiment of the Project: its own tries, or a test with visitors, which brings its picture instead of a path. */
export type ExperimentsEntry = Readonly<{
    id: string;
    title: string;
    /** What it brought, in one sentence. */
    line?: string;
    state: 'waiting' | 'running' | 'ended';
    /** What happens now, or what it waits for. */
    now?: string;
    /** When it ended. */
    when?: string;
    withVisitors?: boolean;
    /** Where its visitors come, when the Project has more than one such place. */
    place?: string;
    view?: ExperimentView;
    picture?: React.ReactNode;
    /** A picture as small as a row's, for a card that has nothing large to show. */
    smallPicture?: React.ReactNode;
}>;

const SECTIONS = ['waiting', 'running', 'ended'] as const;
const PATH_HEIGHT_PX = 220;
const THUMBNAIL_WIDTH_PX = 132;
const PHONE_THUMBNAIL_WIDTH_PX = 104;
const THUMBNAIL_RATIO = 14 / 9;

/** Everything that was tried in a Project: what waits for you, what runs, and what each one brought. */
export function ExperimentsPage(props: Readonly<{
    entries: readonly ExperimentsEntry[] | null;
    /** Reads what an entry still lacks (its tries), and draws it with that. */
    readEntry?: (entry: ExperimentsEntry, draw: (entry: ExperimentsEntry) => React.ReactNode) => React.ReactNode;
    problem?: React.ReactNode;
    onMore?: () => void;
    loadingMore?: boolean;
    onOpen: (id: string, tryId?: string) => void;
    onNew: (() => void) | null;
}>) {
    const { entries, onOpen, onNew } = props;
    const { theme } = useUnistyles();
    const phone = useDeviceType() === 'phone';
    const empty = entries?.length === 0;
    return (
        // The Project's own bar stands above on a phone and takes no page's actions: New stays beside the title.
        <NavigationTitleChromeProvider showsTitle={false}>
            <ItemList testID="experiments-page" pageColumn="wide">
                <MainScreenHeader title={t('experiments.crumb')} description={t('experiments.pageLine')} create={onNew && !empty ? { label: t('experiments.pageNew'), onPress: onNew, testID: 'experiments-new' } : null}
                    {...(onNew && !empty && !phone ? { createTrigger: <RoundButton testID="experiments-new" size="normal" title={t('experiments.pageNewShort')} accessibilityLabel={t('experiments.pageNew')} onPress={onNew}
                        leading={<Icon name="plus" size={ICON_SIZE.sm} color={theme.colors.button.primary.tint} />} /> } : {})} />
                {props.problem ?? null}
                {entries === null ? props.problem ? null : <PageLoadingRows testID="experiments-loading" /> : empty ? (
                    <EmptyState layout="page" iconName="flask" title={t('experiments.pageEmptyTitle')} subtitle={t('experiments.pageEmptyLine')}
                        {...(onNew ? { primaryAction: { label: t('experiments.pageEmptyAction'), onPress: onNew } } : {})} />
                ) : SECTIONS.map((state) => {
                    const items = entries.filter((entry) => entry.state === state);
                    if (items.length === 0) return null;
                    return (
                        <ItemGroup key={state} {...(state === 'ended' ? { title: t('experiments.pageSections.ended') } : { header: 'none' as const })}>
                            {items.map((entry, index) => {
                                const draw = (full: ExperimentsEntry) => state === 'ended'
                                    ? <EndedRow entry={full} phone={phone} divided={index > 0} onOpen={onOpen} />
                                    : <LiveCard entry={full} phone={phone} onOpen={onOpen} />;
                                return <React.Fragment key={entry.id}>{props.readEntry ? props.readEntry(entry, draw) : draw(entry)}</React.Fragment>;
                            })}
                        </ItemGroup>
                    );
                })}
                {props.onMore ? <RoundButton testID="experiments-more" size="normal" display="ghost" title={t('experiments.pageMore')} loading={props.loadingMore} onPress={props.onMore} /> : null}
            </ItemList>
        </NavigationTitleChromeProvider>
    );
}

const spokenEntry = (entry: ExperimentsEntry) => [entry.title, entry.line, entry.place].filter(Boolean).join(', ');

/** Who says what is better: a measurement, or the visitors. */
function KindMark(props: Readonly<{ entry: ExperimentsEntry }>) {
    if (props.entry.withVisitors === undefined) return <Mark />;
    return props.entry.withVisitors ? <Mark icon="users" text={[t('experiments.withVisitors'), props.entry.place].filter(Boolean).join(' · ')} /> : <Mark icon="speedometer" text={t('experiments.byMeasurement')} />;
}

function Mark(props: Readonly<{ icon?: 'users' | 'speedometer'; text?: string }>) {
    const { theme } = useUnistyles();
    return (
        <View style={styles.mark}>
            {props.icon ? <Icon name={props.icon} size={ICON_SIZE.xs} color={theme.colors.text.secondary} /> : null}
            <Text variant="body" style={styles.quiet} aria-hidden={props.text === undefined ? true : undefined}>{props.text ?? '\u00a0'}</Text>
        </View>
    );
}

function LiveCard(props: Readonly<{ entry: ExperimentsEntry; phone: boolean; onOpen: (id: string, tryId?: string) => void }>) {
    const { entry, onOpen, phone } = props;
    const { theme } = useUnistyles();
    const openTry = React.useCallback((tryId: string) => onOpen(entry.id, tryId), [entry.id, onOpen]);
    return (
        <View style={styles.live} testID={`experiments-entry-${entry.id}`}>
            <HappierPressable accessibilityRole="button" accessibilityLabel={spokenEntry(entry)} onPress={() => onOpen(entry.id)} style={styles.liveHead}>
                {entry.smallPicture ? <View style={phone ? styles.pictureColumnPhone : styles.pictureColumn}>{entry.smallPicture}</View> : null}
                <View style={[styles.fill, phone || entry.smallPicture ? null : styles.headWords]}>
                    <Text variant="heading" numberOfLines={2}>{entry.title}</Text>
                    {entry.line ? <Text variant="body" style={styles.quiet}>{entry.line}</Text> : null}
                </View>
                <Icon name="caret-right" size={ICON_SIZE.sm} color={theme.colors.text.secondary} />
            </HappierPressable>
            {entry.picture ?? (entry.view ? <View style={styles.path}><ExperimentPath small view={entry.view} openId={null} onOpen={openTry} /></View> : null)}
            <View style={styles.marks}>
                <KindMark entry={entry} />
                {entry.state === 'waiting' ? (
                    <View style={styles.mark}>
                        <View style={[styles.dot, { backgroundColor: theme.colors.state.warning.foreground }]} />
                        <Text variant="body" emphasis="medium">{entry.now ?? t('experiments.pageSections.waiting')}</Text>
                    </View>
                ) : entry.now ? <Text variant="body" style={styles.quiet}>{entry.now}</Text> : null}
            </View>
        </View>
    );
}

function EndedRow(props: Readonly<{ entry: ExperimentsEntry; phone: boolean; divided: boolean; onOpen: (id: string) => void }>) {
    const { entry, onOpen, phone } = props;
    const { theme } = useUnistyles();
    return (
        <HappierPressable testID={`experiments-entry-${entry.id}`} accessibilityRole="button" accessibilityLabel={spokenEntry(entry)}
            onPress={() => onOpen(entry.id)} style={[styles.ended, props.divided ? styles.divided : null]}>
            <View style={phone ? styles.pictureColumnPhone : styles.pictureColumn}>{entry.picture ?? <View style={styles.thumbnail}>{(entry.view && entry.view.before.value !== null ? <ExperimentMiniPath view={entry.view} />
                : <View style={styles.noPath}><Icon name="flask" size={ICON_SIZE.md} color={theme.colors.text.tertiary} /></View>)}</View>}</View>
            <View style={styles.fill}>
                <Text variant="label" emphasis="semiBold" numberOfLines={2}>{entry.title}</Text>
                {entry.line ? <Text variant="body" style={styles.quiet}>{entry.line}</Text> : null}
                <KindMark entry={entry} />
            </View>
            {entry.when ? <Text variant="body" style={styles.quiet}>{entry.when}</Text> : null}
        </HappierPressable>
    );
}

const styles = StyleSheet.create((theme) => ({
    // Bare rows reach past the page's text by their padding; a card and a divided row stand on it.
    live: { padding: theme.space.s20, gap: theme.space.s12, marginTop: theme.space.s12, marginHorizontal: PAGE_LIST_METRICS.rowPaddingHorizontalPx, borderRadius: theme.borderRadius.xl, borderWidth: 1, borderColor: theme.colors.border.default },
    headWords: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline', columnGap: theme.space.s12 },
    liveHead: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s12 },
    path: { height: PATH_HEIGHT_PX },
    marks: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.space.s16, paddingTop: theme.space.s12, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.colors.border.default },
    dot: { width: 7, height: 7, borderRadius: 4, marginRight: theme.space.s2 },
    noPath: { flex: 1, alignItems: 'center', justifyContent: 'center', borderRadius: theme.borderRadius.md, backgroundColor: theme.colors.surface.inset },
    mark: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s4 },
    fill: { flex: 1, minWidth: 0, gap: 2 },
    quiet: { color: theme.colors.text.secondary, fontVariant: ['tabular-nums'] },
    ended: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s16, paddingVertical: theme.space.s16, marginHorizontal: PAGE_LIST_METRICS.rowPaddingHorizontalPx },
    divided: { borderTopWidth: 1, borderTopColor: theme.colors.border.default },
    pictureColumn: { width: THUMBNAIL_WIDTH_PX },
    pictureColumnPhone: { width: PHONE_THUMBNAIL_WIDTH_PX },
    thumbnail: { width: '100%', aspectRatio: THUMBNAIL_RATIO, overflow: 'hidden' },
}));
