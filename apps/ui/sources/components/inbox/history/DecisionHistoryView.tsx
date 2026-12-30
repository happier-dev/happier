import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierListDetailLayout, useHappierCollectionLayout, useHappierMaterialColorResolver } from '@happier-dev/plugin-ui/presentation';

import type { DecisionHistoryResult, DecisionHistoryRow as Decision } from '@/activity/history/decisionHistoryTypes';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { EmptyState } from '@/components/ui/empty/EmptyState';
import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { PageHeader } from '@/components/ui/layout/PageHeader';
import { PageLoadingRows } from '@/components/ui/layout/PageLoadingRows';
import { useCollectionRailWidth } from '@/components/ui/lists/collection/useCollectionRailWidth';
import { VirtualizedItemList } from '@/components/ui/lists/VirtualizedItemList';
import { SurfaceFreshnessLine, SurfaceFreshnessOnSheetProvider } from '@/components/ui/surfaces/SurfaceFreshnessLine';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { buildSessionListDateGroups } from '@/sync/domains/session/listing/sessionListDateGroups';
import { t } from '@/text';
import { useWindowFontScale } from '@/utils/platform/useWindowFontScale';
import { decisionTimeOf, describeDecisionDay, wasAnsweredForPerson } from './decisionPresentation';
import type { LeadTrigger } from './automationAnswerer';
import { DecisionHistoryRow } from './DecisionHistoryRow';
import { useEarlierDecisions } from './useEarlierDecisions';

const LIST_MIN_WIDTH_PX = 360;
const DETAIL_MIN_WIDTH_PX = 440;
const LIST_PREFERRED_RATIO = 0.59;

export type DecisionHistoryShow = 'all' | 'forYou';

type Entry = Readonly<{ row: Decision; title?: string }>;

/** What was decided, by day, with the open decision beside the list (on a phone, its own page). */
export const DecisionHistoryView = React.memo(function DecisionHistoryView(props: Readonly<{
    history: DecisionHistoryResult;
    selectedKey: string | null;
    onSelect: (key: string) => void;
    renderDetail: (row: Decision, asPage: boolean) => React.ReactNode;
    /** Only the answers somebody gave for the person; `onShow` is absent until there can be any. */
    show: DecisionHistoryShow;
    /** The one Project or Session it is about. */
    subject?: string;
    onShow?: (show: DecisionHistoryShow) => void;
    /** Let my lead answer: the offer, or the rule in force. */
    lead?: React.ReactNode;
    /** Which answers were that lead's. */
    leadTrigger: LeadTrigger;
}>) {
    const { selectedKey, onSelect, renderDetail, show, onShow, leadTrigger } = props;
    const history = React.useMemo(() => show === 'all' ? props.history
        : { ...props.history, rows: props.history.rows.filter(wasAnsweredForPerson) }, [props.history, show]);
    const { theme } = useUnistyles();
    const materialColor = useHappierMaterialColorResolver();
    const scale = Math.max(1, useWindowFontScale());
    const railWidth = useCollectionRailWidth('inbox-history');
    const { looking, lookEarlier } = useEarlierDecisions(history);
    const selected = React.useMemo(() => history.rows.find(row => row.key === selectedKey) ?? null, [history.rows, selectedKey]);
    const entries = React.useMemo(() => buildSessionListDateGroups({ items: history.rows, readMeaningfulActivityAt: decisionTimeOf })
        .flatMap((day): Entry[] => day.items.map((row, index) => ({
            row, ...(index === 0 ? { title: describeDecisionDay(decisionTimeOf(row), day.title) } : {}),
        }))), [history.rows]);
    const missing = history.unavailable.length;
    const missingSessions = history.unavailable.filter(({ source }) => 'sessionId' in source).length;
    const missingText = missingSessions ? t('inbox.work.history.sessionsMissing', { count: missingSessions }) : t('inbox.work.stale.sources');
    const loading = history.rows.length === 0 && (looking || history.status === 'loading' || history.status === 'idle');
    const header = (
        <>
            <PageHeader title={t('inbox.work.history.title')} description={props.subject ?? t('inbox.work.history.description')} />
            {props.lead}
            {onShow ? (
                <ItemGroup surface="none" header="none" style={styles.show}><SegmentedTabBar<DecisionHistoryShow> testIDPrefix="decision-history.show" accessibilityLabel={t('inbox.work.history.title')} segmentSizing="content"
                    tabs={[{ id: 'all', label: t('inbox.work.lead.everything') }, { id: 'forYou', label: t('inbox.work.lead.answeredForYou') }]}
                    activeTabId={show} onSelectTab={onShow} /></ItemGroup>
            ) : null}
            {missing > 0 && history.rows.length > 0 ? (
                <ItemGroup surface="none" header="none" style={styles.line}><SurfaceFreshnessOnSheetProvider>
                    <SurfaceFreshnessLine testID="decision-history.partial" reason={missingText}
                        busy={history.refreshing} action={{ label: t('common.retry'), onPress: history.refresh, testID: 'decision-history.retry' }} />
                </SurfaceFreshnessOnSheetProvider></ItemGroup>
            ) : null}
        </>
    );
    const renderItem = React.useCallback(({ item }: { item: Entry }) => (
        <ItemGroup surface="none" header="none" style={item.title ? styles.day : styles.next}>
            {item.title ? <Text accessibilityRole="header" style={styles.dayTitle}>{item.title}</Text> : null}
            <DecisionHistoryRow row={item.row} selected={item.row.key === selectedKey} onOpen={onSelect} showReason={show === 'forYou'} leadTrigger={leadTrigger} />
        </ItemGroup>
    ), [leadTrigger, onSelect, selectedKey, show]);
    const list = (
        <VirtualizedItemList<Entry>
            testID="decision-history.list"
            data={entries}
            renderItem={renderItem}
            keyExtractor={(entry) => entry.row.key}
            extraData={renderItem}
            onEndReached={history.hasMore && !looking ? lookEarlier : undefined}
            ListHeaderComponent={header}
            ListEmptyComponent={loading
                ? <PageLoadingRows testID="decision-history.loading" loadingLabel={t('inbox.work.history.loading')} />
                : missing > 0 ? <ItemGroup surface="none" header="none"><EmptyState testID="decision-history.missing" layout="page" iconName="clock-counter-clockwise" quietTitle
                    title={missingText}
                    primaryAction={{ label: t('common.retry'), onPress: history.refresh, busy: history.refreshing, testID: 'decision-history.retry' }} /></ItemGroup>
                : <ItemGroup surface="none" header="none"><EmptyState testID="decision-history.empty" layout="page" iconName="clock-counter-clockwise"
                    title={t(show === 'all' ? 'inbox.work.history.emptyTitle' : 'inbox.work.lead.noneForYouTitle')}
                    subtitle={t(show === 'all' ? 'inbox.work.history.emptyDescription' : 'inbox.work.lead.noneForYouDescription')} /></ItemGroup>}
            ListFooterComponent={entries.length === 0 || !history.hasMore ? null : (
                <View style={styles.footer} accessibilityLiveRegion="polite">
                    {looking ? (
                        <><ActivitySpinner size="small" color={theme.colors.text.tertiary} /><Text style={styles.footerText}>{t('inbox.work.history.lookingBack')}</Text></>
                    ) : <RoundButton testID="decision-history.earlier" size="small" display="secondary" title={t('inbox.work.history.earlier')} onPress={lookEarlier} />}
                </View>
            )}
        />
    );
    return (
        <View testID="decision-history" style={[styles.root, { backgroundColor: materialColor(theme.colors.surface.base, 'transparent') }]}>
            <HappierListDetailLayout
                testID="decision-history.layout"
                listTestID="decision-history.list-pane"
                detailTestID="decision-history.detail-pane"
                minListWidth={LIST_MIN_WIDTH_PX * scale}
                minDetailWidth={DETAIL_MIN_WIDTH_PX * scale}
                preferredListRatio={LIST_PREFERRED_RATIO}
                listWidthPx={railWidth.widthPx}
                onListWidthCommit={railWidth.commit}
                onListWidthReset={railWidth.reset}
                labels={{
                    resize: t('ui.resizableDockedPane.resizeA11y'),
                    resizeHint: t('ui.resizableDockedPane.resizeHint'),
                    resizeValue: (px) => t('ui.resizableDockedPane.resizeValue', { px }),
                }}
                listStyle={selected ? { borderRightWidth: 1, borderRightColor: theme.colors.border.default } : undefined}
                list={list}
                detail={selected ? <DetailSlot row={selected} render={renderDetail} /> : null}
            />
        </View>
    );
});

/** The layout says whether the detail stands beside the list or is the page. */
function DetailSlot(props: Readonly<{ row: Decision; render: (row: Decision, asPage: boolean) => React.ReactNode }>) {
    return <>{props.render(props.row, useHappierCollectionLayout()?.mode === 'stacked')}</>;
}

const styles = StyleSheet.create((theme) => ({
    root: { flex: 1, minHeight: 0 },
    show: { marginTop: theme.space.s12 },
    day: { marginTop: 22 },
    next: { marginTop: theme.space.s8 },
    dayTitle: { ...Typography.variant('body', 'medium'), color: theme.colors.text.secondary, marginBottom: theme.space.s8 },
    line: { marginTop: theme.space.s12, marginBottom: theme.space.s4 },
    footer: { flexDirection: 'row', justifyContent: 'center', alignItems: 'center', gap: theme.space.s8, paddingVertical: theme.space.s20 },
    footerText: { ...Typography.variant('meta'), color: theme.colors.text.secondary },
}));
