import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { TickRibbon } from '@happier-dev/plugin-ui/presentation';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { formatPinLimit, formatRetentionPeriod } from '@/components/plans/planSurfaceCopy';
import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { SETTINGS_ROUTES } from '@/components/settings/catalog/routes';
import { showExportSheet } from '@/components/sessions/export/ExportSheet';
import { showKeepOrLetGoSheet } from '@/components/sessions/keepOrLetGo/KeepOrLetGoSheet';
import { showHomeCopiesSheet } from '@/components/sessions/keepOrLetGo/HomeCopiesSheet';
import { useHasHomeCopies } from '@/components/sessions/keepOrLetGo/useHasHomeCopies';
import { formatLeavingDate } from '@/components/sessions/keepOrLetGo/keepOrLetGoCopy';
import { LeavingSessionsProvider, useLeavingSessionsView } from '@/components/sessions/keepOrLetGo/leavingSessionsView';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { Icon } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { useLayoutPresentationActive, useLayoutPresentationSignal } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { StatusPill } from '@/components/ui/status/StatusPill';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { fetchSessionRetentionSummary, type SessionRetentionSummary } from '@/sync/api/session/apiRetentionSummary';
import { useAccountPlan, useAccountPlanValue, type AccountPlanEntry } from '@/sync/domains/plans/accountPlanResource';
import { readDirectHomeCopies } from '@/sync/domains/session/retention/directHomeCopies';
import { captureActiveServerAccountScopeCurrentness, type ActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { useActiveServerAccountScopeLifetime } from '@/sync/store/hooks';
import { t } from '@/text';
import { useDeviceType } from '@/utils/platform/responsive';

import { GoldChip } from './GoldChip';
import { usePlanSurfaceVisibility } from './usePlanSurfaceVisibility';
import { isHappierCloudServerUrl } from '@happier-dev/cli-common/happierCloud';
import { resolveAccountPlanStandingV1 } from '@happier-dev/protocol/plans/accountPlanV1';
import { useActiveServerSnapshot } from '@/hooks/server/useActiveServerSnapshot';

const RIBBON_INSET = 20;
const DAY_MS = 86_400_000;
/** The ribbon's one fixed landmark: the 30-day line every plan's period is read against. */
const RIBBON_GUIDE_DAYS = 30;

const selectData = (entry: AccountPlanEntry) => entry.data;
/** The read settled with no plan to show (refused or failed before any success): no card is coming. */
const selectSettledWithoutPlan = (entry: AccountPlanEntry) => entry.data === null && (entry.status === 'unavailable' || entry.status === 'error');

/** Export is one sheet; this section opens it on "everything", with the history's session count for its bar. */
function exportEverything(totalSessions: number | null): void {
    showExportSheet({ initialScope: 'everything', totalSessions });
}

type SummaryState = Readonly<{ status: 'idle' | 'ready' | 'error'; summary: SessionRetentionSummary | null; readAtMs: number }>;
const IDLE_SUMMARY: SummaryState = { status: 'idle', summary: null, readAtMs: 0 };

/** Start one summary read per eligible scope when Storage is presented. */
function useRetentionSummaryOnOpen(enabled: boolean, serverId: string): SummaryState {
    const presentation = useLayoutPresentationSignal();
    const lifetime = useActiveServerAccountScopeLifetime(enabled);
    const [state, setState] = React.useState<(SummaryState & Readonly<{
        serverId: string;
        lifetime: ActiveServerAccountScopeLifetime | null;
    }>) | null>(null);
    React.useEffect(() => {
        if (!enabled) return undefined;
        const controller = new AbortController();
        const account = lifetime ?? captureActiveServerAccountScopeCurrentness();
        const retirement = account.onRetire(() => controller.abort());
        const isCurrent = () => !controller.signal.aborted && account.isCurrent();
        const read = () => {
            if (!isCurrent()) return;
            void fetchSessionRetentionSummary(controller.signal).then(
                (summary) => {
                    if (isCurrent()) setState({ serverId, lifetime, status: 'ready', summary, readAtMs: Date.now() });
                },
                () => {
                    if (isCurrent()) setState({ serverId, lifetime, status: 'error', summary: null, readAtMs: Date.now() });
                },
            );
        };
        let stopWaiting: (() => void) | undefined;
        if (presentation.get()) {
            read();
        } else {
            // Parking defers a new read. A read already issued can still settle in this scope.
            stopWaiting = presentation.subscribe(() => {
                if (!presentation.get()) return;
                stopWaiting?.();
                stopWaiting = undefined;
                read();
            });
        }
        return () => {
            stopWaiting?.();
            retirement.dispose();
            controller.abort();
        };
    }, [enabled, serverId, lifetime, presentation]);
    return enabled && state?.serverId === serverId && state.lifetime === lifetime ? state : IDLE_SUMMARY;
}

/**
 * Settings › Storage: your history on this server (plan 04 U3, moved from Plans by plans-system r2). The stats, the
 * ribbon of sessions against this plan's period and what leaves next, then the way out (export, local history), all one
 * section under one heading. The plan read runs only where the `plans` bit is on, so a default server issues no plan read
 * from Storage.
 */
export function PlanHistorySection() {
    const visibility = usePlanSurfaceVisibility();
    return visibility.plans ? <PlanHistoryBody /> : <YourHistoryGroup title={t('planSurface.yourHistoryTitle')} totalSessions={null} />;
}

/**
 * The history section: the plan's card when there is one, then the way out on every server (export everything, and the
 * agent logs kept on your machines) as its rows.
 */
function YourHistoryGroup(props: Readonly<{ title: string; totalSessions: number | null; children?: React.ReactNode }>) {
    const { theme } = useUnistyles();
    const router = useRouter();
    return (
        <ItemGroup testID="plan-your-history" title={props.title}>
            {props.children}
            <Item
                testID="plan-export-everything"
                title={t('planSurface.exportEverything')}
                detail={t('planSurface.exportFormats')}
                icon={<Icon name="download" size={22} color={theme.colors.text.secondary} />}
                onPress={() => exportEverything(props.totalSessions)}
            />
            <Item
                testID="plan-local-history"
                title={t('planSurface.localHistory')}
                detail={t('planSurface.localHistoryHint')}
                icon={<Icon name="hard-drives" size={22} color={theme.colors.text.secondary} />}
                onPress={() => router.push(SETTINGS_ROUTES.machines)}
            />
            <HomeCopiesRow />
        </ItemGroup>
    );
}

/** The way to the copies 0.2 stored of "Direct" Sessions, for everyone who has one: the Session list's notice doesn't know archived ones. */
function HomeCopiesRow() {
    const { theme } = useUnistyles();
    const presented = useLayoutPresentationActive();
    const { serverId } = useActiveServerSnapshot();
    const account = useActiveServerAccountScopeLifetime(presented);
    React.useEffect(() => {
        if (!account) return undefined;
        const reading = new AbortController();
        // Without an answer there is no row; the next visit asks again.
        void readDirectHomeCopies(account, reading.signal).catch(() => undefined);
        return () => reading.abort();
    }, [account]);
    if (!useHasHomeCopies(serverId)) return null;
    return (
        <Item
            testID="plan-home-copies"
            title={t('keepOrLetGo.homeCopies.settingsRow')}
            detail={t('keepOrLetGo.homeCopies.settingsRowDetail')}
            icon={<Icon name="copy" size={22} color={theme.colors.text.secondary} />}
            onPress={showHomeCopiesSheet}
        />
    );
}

/** The history card over the plan read (the Storage section mounts it where the `plans` bit is on). */
export function PlanHistoryBody() {
    const { theme } = useUnistyles();
    const presented = useLayoutPresentationActive();
    const data = useAccountPlan(selectData, { enabled: presented });
    const settledWithoutPlan = useAccountPlanValue(selectSettledWithoutPlan);
    const { serverId, serverUrl } = useActiveServerSnapshot();
    const isOfficialCloud = isHappierCloudServerUrl(serverUrl);
    const compact = useDeviceType() === 'phone';
    const showRetention = data !== null && (isOfficialCloud || data.limits.sessionRetentionDays !== null);
    const summaryState = useRetentionSummaryOnOpen(isOfficialCloud || showRetention, serverId);
    // The server's history heading leads while the plan reads, so the common case (a card) never retitles on arrival.
    const serverTitle = t(isOfficialCloud ? 'planSurface.historyTitle' : 'planSurface.selfHistoryTitle');
    if (!data) return <YourHistoryGroup title={settledWithoutPlan ? t('planSurface.yourHistoryTitle') : serverTitle} totalSessions={null} />;
    const summary = showRetention ? summaryState.summary : null;
    const { sessionRetentionDays: sessionsPeriod, pinnedSessions: pinLimit } = data.limits;
    // Stored files are not history: the page's Artifact limit row above states them against the same limit.
    const showHistory = showRetention || pinLimit !== null;
    return (
        <YourHistoryGroup title={showHistory ? serverTitle : t('planSurface.yourHistoryTitle')} totalSessions={summary?.sessions ?? null}>
            {showHistory ? (
            <LeavingSessionsProvider enabled={showRetention && presented}>
            <View style={[styles.historyTop, compact ? styles.historyTopCompact : null]} testID="plan-history-stats">
                {summary ? (
                    <View style={styles.stat}>
                        <Text style={styles.statValue}>{String(summary.sessions)}</Text>
                        <Text style={styles.statLabel}>{t(isOfficialCloud ? 'planSurface.statSessions' : 'planSurface.statSessionsSelf')}</Text>
                    </View>
                ) : null}
                <View style={styles.stat}>
                    <Text style={styles.statValue}>{formatPinLimit(data.usage.pinnedSessions)}</Text>
                    <Text style={styles.statLabel}>
                        {pinLimit === null
                            ? t('planSurface.statPins')
                            : t('planSurface.statPinsOf', { limit: formatPinLimit(pinLimit) })}
                    </Text>
                </View>
                {showRetention ? (
                    <>
                    <View style={styles.grow} />
                    <HistoryChip isMember={resolveAccountPlanStandingV1(data.plan).state === 'current'} keptForLabel={sessionsPeriod !== null
                        ? t('planSurface.keptFor', { period: formatRetentionPeriod(sessionsPeriod) })
                        : null}
                    />
                    </>
                ) : null}
            </View>
            {showRetention ? (
            <>
            <View style={styles.ribbonWrap}>
                {summary ? (
                    <PlanHistoryRibbon summary={summary} nowMs={summaryState.readAtMs} retentionDays={sessionsPeriod} compact={compact} isOfficialCloud={isOfficialCloud} />
                ) : summaryState.status === 'error' ? (
                    <Text variant="body" style={styles.secondary}>{t('planSurface.ribbonUnavailable')}</Text>
                ) : null}
            </View>
            <View style={[styles.legend, { borderTopColor: theme.colors.border.default }]}>
                {summary ? (
                    <>
                    <View style={styles.legendKey}>
                        <View style={[styles.keyTick, { backgroundColor: theme.colors.text.primary }]} />
                        <Text style={styles.legendText}>{t('planSurface.ribbonKeySession')}</Text>
                    </View>
                    <View style={styles.legendKey}>
                        <View style={[styles.keyDot, { backgroundColor: theme.colors.supporter.accent }]} />
                        <Text style={styles.legendText}>{t('planSurface.ribbonKeyPinned')}</Text>
                    </View>
                    {summary.ticks.some((tick) => tick.leaving) ? (
                        <View style={styles.legendKey}>
                            <View style={[styles.keyTick, styles.keyOutline, { borderColor: theme.colors.text.secondary }]} />
                            <Text style={styles.legendText}>{t('planSurface.ribbonKeyLeaving')}</Text>
                        </View>
                    ) : null}
                    </>
                ) : null}
                <View style={styles.grow} />
                <ReviewLeavingLink />
            </View>
            </>
            ) : null}
            </LeavingSessionsProvider>
            ) : null}
        </YourHistoryGroup>
    );
}

/**
 * The history ribbon (plan 04 U3) through the shared `TickRibbon`: one mark per session over the
 * server's window, pins as gold dots, sessions leaving soon as outlines, and this plan's edge where it
 * falls inside the window. Assistive technology reads the counts.
 */
function PlanHistoryRibbon(props: Readonly<{ summary: SessionRetentionSummary; nowMs: number; retentionDays: number | null; compact: boolean; isOfficialCloud: boolean }>) {
    const { theme } = useUnistyles();
    const pluginTheme = usePluginUiTheme(theme);
    const { summary, nowMs, retentionDays, compact, isOfficialCloud } = props;
    const ticks = React.useMemo(() => summary.ticks.map((tick) => ({
        at: tick.atMs, magnitude: tick.messages, marked: tick.pinned, outlined: tick.leaving,
    })), [summary.ticks]);
    const domain = React.useMemo(() => ({ start: nowMs - summary.windowDays * DAY_MS, end: nowMs }), [nowMs, summary.windowDays]);
    const guides = React.useMemo(() => [{
        at: nowMs - RIBBON_GUIDE_DAYS * DAY_MS,
        label: compact ? t('planSurface.daysShort', { count: RIBBON_GUIDE_DAYS }) : t('planSurface.days', { count: RIBBON_GUIDE_DAYS }),
    }], [compact, nowMs]);
    const edge = retentionDays === null ? null : {
        at: nowMs - retentionDays * DAY_MS,
        label: compact
            ? t('planSurface.daysShort', { count: retentionDays })
            : isOfficialCloud
                ? t('planSurface.ribbonEdge', { days: retentionDays })
                : t('planSurface.days', { count: retentionDays }),
    };
    const counts = {
        sessions: summary.ticks.filter((tick) => tick.atMs >= domain.start).length,
        pinned: summary.ticks.filter((tick) => tick.pinned).length,
        leaving: summary.ticks.filter((tick) => tick.leaving).length,
    };
    return (
        <TickRibbon
            theme={pluginTheme}
            testID="tick-ribbon"
            label={t('planSurface.ribbonA11y', counts)}
            ticks={ticks}
            domain={domain}
            edge={edge}
            guides={guides}
            startLabel={compact ? t('planSurface.daysShort', { count: summary.windowDays }) : t('planSurface.ribbonAxisStart', { days: summary.windowDays })}
            endLabel={t('planSurface.ribbonAxisToday')}
            emptyLabel={t('planSurface.ribbonEmpty')}
            markColor={theme.colors.supporter.accent}
        />
    );
}

/**
 * The history card's chip: a member's "Kept a year after last use" in gold; on Free or after a plan ended, the next
 * batch leaving ("4 leave on 31 Dec") from the same leaving read the session list uses.
 */
function HistoryChip(props: Readonly<{ isMember: boolean; keptForLabel: string | null }>) {
    const view = useLeavingSessionsView();
    if (props.isMember) return props.keptForLabel ? <GoldChip label={props.keptForLabel} /> : null;
    if (view) {
        return (
            <StatusPill
                variant="neutral"
                label={view.soonestLeavesAt === null
                    ? t('keepOrLetGo.footLeavingTitle', { count: view.count })
                    : t('planSurface.leavingOn', { count: view.count, date: formatLeavingDate(view.soonestLeavesAt, Date.now()) })}
                labelVariant="phrase"
                testID="plan-history-leaving"
            />
        );
    }
    return props.keptForLabel ? <StatusPill variant="neutral" label={props.keptForLabel} labelVariant="phrase" /> : null;
}

/** "Review 4 leaving": opens Keep or let go on the batch the session list foot counts. */
function ReviewLeavingLink() {
    const view = useLeavingSessionsView();
    if (!view) return null;
    return <TextLinkButton tone="strong" testID="plan-review-leaving" label={t('planSurface.reviewLeaving', { count: view.count })} onPress={showKeepOrLetGoSheet} />;
}

const styles = StyleSheet.create((theme) => ({
    historyTop: {
        flexDirection: 'row',
        alignItems: 'flex-start',
        gap: 28,
        padding: 20,
    },
    historyTopCompact: {
        flexWrap: 'wrap',
        gap: 16,
    },
    stat: {
        gap: theme.space.s2,
    },
    secondary: {
        color: theme.colors.text.secondary,
    },
    ribbonWrap: {
        paddingHorizontal: RIBBON_INSET,
        paddingBottom: 16,
    },
    legend: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        alignItems: 'center',
        gap: 18,
        marginHorizontal: 20,
        paddingVertical: 14,
        borderTopWidth: 1,
    },
    legendKey: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6,
    },
    legendText: {
        ...Typography.variant('meta'),
        color: theme.colors.text.secondary,
    },
    keyTick: {
        width: 2,
        height: 11,
        borderRadius: 1,
    },
    keyOutline: {
        width: 4,
        borderWidth: 1,
        backgroundColor: 'transparent',
    },
    keyDot: {
        width: 5,
        height: 5,
        borderRadius: 2.5,
    },
    statValue: {
        ...Typography.variant('title'),
        color: theme.colors.text.primary,
        fontVariant: ['tabular-nums'],
    },
    statLabel: {
        ...Typography.variant('body'),
        color: theme.colors.text.secondary,
    },
    grow: {
        flex: 1,
    },
}));
