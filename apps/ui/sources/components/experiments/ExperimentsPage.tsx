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
import { PageLoadingRows } from '@/components/ui/layout/PageLoadingRows';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';
import { useDeviceType } from '@/utils/platform/responsive';

import { ExperimentLadder } from './ExperimentLadder';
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
    withVisitors: boolean;
    view?: ExperimentView;
    picture?: React.ReactNode;
}>;

const SECTIONS = ['waiting', 'running', 'ended'] as const;
const PATH_HEIGHT_PX = 220;
const THUMBNAIL_WIDTH_PX = 112;
const THUMBNAIL_HEIGHT_PX = 72;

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
    const phone = useDeviceType() === 'phone';
    const empty = entries?.length === 0;
    return (
        <ItemList testID="experiments-page">
            <MainScreenHeader title={t('experiments.crumb')} description={t('experiments.pageLine')} create={onNew && !empty ? { label: t('experiments.pageNew'), onPress: onNew, testID: 'experiments-new' } : null} />
            {props.problem ?? null}
            {entries === null ? props.problem ? null : <PageLoadingRows testID="experiments-loading" /> : empty ? (
                <EmptyState layout="page" iconName="flask" title={t('experiments.pageEmptyTitle')} subtitle={t('experiments.pageEmptyLine')}
                    {...(onNew ? { primaryAction: { label: t('experiments.pageEmptyAction'), onPress: onNew } } : {})} />
            ) : SECTIONS.map((state) => {
                const items = entries.filter((entry) => entry.state === state);
                if (items.length === 0) return null;
                return (
                    <ItemGroup key={state} title={t(`experiments.pageSections.${state}`)}>
                        {items.map((entry, index) => {
                            const draw = (full: ExperimentsEntry) => state === 'ended'
                                ? <EndedRow entry={full} divided={index > 0} onOpen={onOpen} />
                                : <LiveCard entry={full} divided={index > 0} phone={phone} onOpen={onOpen} />;
                            return <React.Fragment key={entry.id}>{props.readEntry ? props.readEntry(entry, draw) : draw(entry)}</React.Fragment>;
                        })}
                    </ItemGroup>
                );
            })}
            {props.onMore ? <RoundButton testID="experiments-more" size="normal" display="ghost" title={t('experiments.pageMore')} loading={props.loadingMore} onPress={props.onMore} /> : null}
        </ItemList>
    );
}

function Mark(props: Readonly<{ icon: 'users' | 'clock' | 'bell'; text: string }>) {
    const { theme } = useUnistyles();
    return (
        <View style={styles.mark}>
            <Icon name={props.icon} size={ICON_SIZE.xs} color={theme.colors.text.secondary} />
            <Text variant="body" style={styles.quiet}>{props.text}</Text>
        </View>
    );
}

function LiveCard(props: Readonly<{ entry: ExperimentsEntry; divided: boolean; phone: boolean; onOpen: (id: string, tryId?: string) => void }>) {
    const { entry, onOpen, phone } = props;
    const { theme } = useUnistyles();
    const openTry = React.useCallback((tryId: string) => onOpen(entry.id, tryId), [entry.id, onOpen]);
    return (
        <View style={[styles.live, props.divided ? styles.divided : null]} testID={`experiments-entry-${entry.id}`}>
            <HappierPressable accessibilityRole="button" accessibilityLabel={[entry.title, entry.line].filter(Boolean).join(', ')} onPress={() => onOpen(entry.id)} style={styles.liveHead}>
                <View style={styles.fill}>
                    <Text variant="title" numberOfLines={2}>{entry.title}</Text>
                    {entry.line ? <Text variant="body" style={styles.quiet}>{entry.line}</Text> : null}
                </View>
                <Icon name="caret-right" size={ICON_SIZE.sm} color={theme.colors.text.secondary} />
            </HappierPressable>
            {entry.picture ?? (entry.view ? phone
                ? <ExperimentLadder view={entry.view} onOpen={openTry} />
                : <View style={styles.path}><ExperimentPath small view={entry.view} openId={null} onOpen={openTry} /></View> : null)}
            {entry.withVisitors || entry.now ? (
                <View style={styles.marks}>
                    {entry.withVisitors ? <Mark icon="users" text={t('experiments.withVisitors')} /> : null}
                    {entry.now ? <Mark icon={entry.state === 'waiting' ? 'bell' : 'clock'} text={entry.now} /> : null}
                </View>
            ) : null}
        </View>
    );
}

function EndedRow(props: Readonly<{ entry: ExperimentsEntry; divided: boolean; onOpen: (id: string) => void }>) {
    const { entry, onOpen } = props;
    return (
        <HappierPressable testID={`experiments-entry-${entry.id}`} accessibilityRole="button" accessibilityLabel={[entry.title, entry.line].filter(Boolean).join(', ')}
            onPress={() => onOpen(entry.id)} style={[styles.ended, props.divided ? styles.divided : null]}>
            <View style={styles.thumbnail}>{entry.picture ?? (entry.view ? <ExperimentMiniPath view={entry.view} /> : null)}</View>
            <View style={styles.fill}>
                <Text variant="label" emphasis="semiBold" numberOfLines={2}>{entry.title}</Text>
                {entry.line ? <Text variant="body" style={styles.quiet}>{entry.line}</Text> : null}
                {entry.withVisitors ? <Mark icon="users" text={t('experiments.withVisitors')} /> : null}
            </View>
            {entry.when ? <Text variant="body" style={styles.quiet}>{entry.when}</Text> : null}
        </HappierPressable>
    );
}

const styles = StyleSheet.create((theme) => ({
    live: { padding: theme.space.s20, gap: theme.space.s16 },
    liveHead: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s12 },
    path: { height: PATH_HEIGHT_PX },
    marks: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.space.s16 },
    mark: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s4 },
    fill: { flex: 1, minWidth: 0, gap: 2 },
    quiet: { color: theme.colors.text.secondary, fontVariant: ['tabular-nums'] },
    ended: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s16, paddingVertical: theme.space.s12, paddingHorizontal: theme.space.s20 },
    divided: { borderTopWidth: 1, borderTopColor: theme.colors.border.default },
    thumbnail: { width: THUMBNAIL_WIDTH_PX, height: THUMBNAIL_HEIGHT_PX, overflow: 'hidden' },
}));
