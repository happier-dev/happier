import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HAPPIER_PAGE_METRICS, HAPPIER_PAGE_TEXT, happierPageTextMetrics } from '@happier-dev/plugin-ui/presentation';
import { fitWidgetBodyRows, useWidgetPresentation } from '@happier-dev/plugin-ui';
import { ListeningMasts, type ListeningMast } from '@happier-dev/plugin-ui/presentation';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { useDestinationPaneScopeId } from '@/components/appShell/workspace/DestinationInstanceHost';
import { machinePageHref } from '@/components/machines/page/machinePageHref';
import { useMachinesDoor } from '@/components/machines/page/machinesDoor';
import { useLocalServiceLiveFeeds } from '@/components/sessions/localServices/useLocalServiceLiveFeeds';
import { useLocalServicePresentationFeatures } from '@/components/sessions/localServices/useLocalServicePublicPreviewFeature';
import type { FeatureAvailabilityArm } from '@/hooks/server/resolveFeatureAvailabilityArm';
import { retryServerFeaturesSnapshot } from '@/sync/api/capabilities/serverFeaturesClient';
import { useServicesOpenInBrowser } from '@/components/sessions/localServices/useServicesOpenInBrowser';
import { useMachinePresenceSummary } from '@/components/sessions/model/useMachinePresenceSummary';
import { useSessionMachineTarget } from '@/components/sessions/model/useSessionMachineTarget';
import { createSessionPaneScopeId } from '@/components/sessions/panes/sessionPaneScopeId';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { ICON_SIZE } from '@/components/ui/icons/Icon';
import { SectionActionButton } from '@/components/ui/lists/SectionActionButton';
import { StatusDot } from '@/components/ui/status/StatusDot';
import { SurfaceAsOfLabel } from '@/components/ui/surfaces/SurfaceAsOfLabel';
import { Text } from '@/components/ui/text/Text';
import { WidgetFrame, type WidgetFrameBody, type WidgetFrameStyle } from '@/components/widgets/frame/WidgetFrame';
import { useWidgetSummaryHeightPx, WidgetSummary } from '@/components/widgets/frame/WidgetSummary';
import { CorePluginUiPresentationScope } from '@/components/plugins/surfaces/CorePluginUiPresentationScope';
import { projectPluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { Typography } from '@/constants/Typography';
import { selectLocalServiceInventoryPresentationRows } from '@/sync/domains/local/services/inventory/store';
import { selectLocalServiceLaunchTargets } from '@/sync/domains/local/services/launch/store';
import type { LocalServiceLaunchTarget } from '@/sync/domains/local/services/launch';
import { buildLocalServiceRows, selectLocalServiceRunningCount } from '@/sync/domains/local/services/serviceRow';
import { t } from '@/text';

import { resolveLocalServicesGlanceRows, type LocalServicesGlanceRow } from './glanceModels';
import { useAppLocalServicesGlance, type AppLocalServicesGlanceState } from './useAppLocalServicesGlance';

const ROW_MIN_HEIGHT_PX = 40;
/** The free space above and below the Open button inside its row: its hit area reaches at most that far. */
const OPEN_VERTICAL_REACH_PX = (ROW_MIN_HEIGHT_PX - HAPPIER_PAGE_METRICS.controlHeightPx) / 2;

const stylesheet = StyleSheet.create((theme) => ({
    row: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s10, minHeight: ROW_MIN_HEIGHT_PX, minWidth: 0 },
    dotCell: { width: ICON_SIZE.sm, alignItems: 'center', justifyContent: 'center' },
    labels: { flex: 1, minWidth: 0 },
    title: { ...Typography.default(), ...happierPageTextMetrics('rowDescription'), color: theme.colors.text.primary },
    detail: { color: theme.colors.text.tertiary },
    status: { ...Typography.default(), ...happierPageTextMetrics('meta'), color: theme.colors.text.secondary },
    quiet: { ...Typography.default(), ...happierPageTextMetrics('meta'), color: theme.colors.text.secondary },
    meta: { ...Typography.default(), ...Typography.tabular(), ...happierPageTextMetrics('meta'), color: theme.colors.text.tertiary },
}));

export type LocalServicesGlanceState = (AppLocalServicesGlanceState & Readonly<{ refreshFailed?: never }>)
    | Readonly<{ kind: 'loading' }>
    | Readonly<{ kind: 'noMachine' }>
    /** The Home does not offer Local services (or could not be checked): the pane's availability state, glance-sized. */
    | Readonly<{ kind: 'unavailable'; availability: Exclude<FeatureAvailabilityArm, 'available' | 'checking'> }>
    | Readonly<{ kind: 'error' }>
    | Readonly<{ kind: 'ready'; rows: readonly LocalServicesGlanceRow[]; runningCount: number; refreshFailed?: boolean }>;

/**
 * The Local services glance (lab WC, C1, round 2): what runs where, Open on a running service, and a
 * script that is not running listed without Start. Static props only; {@link LocalServicesGlance}
 * subscribes.
 */
export const LocalServicesGlanceView = React.memo(function LocalServicesGlanceView(props: Readonly<{
    state: LocalServicesGlanceState;
    machineName: string | null;
    frameStyle: WidgetFrameStyle;
    presentation?: 'frame' | 'body';
    menu?: React.ReactNode;
    /** Last-known while away or after a failed refresh; replaces the running count. */
    asOf?: number | null;
    onOpen?: (target: LocalServiceLaunchTarget) => void;
    onOpenList?: (machineId: string) => void;
    onRetry?: () => void;
    testID: string;
}>) {
    const { theme } = useUnistyles();
    const styles = stylesheet;
    const widget = useWidgetPresentation();
    const compact = widget?.footprint.height === 'compact';
    const state = props.state;
    // A Home card (Home widgets r5) leads with how many run and where, over a mast per running service; a tall
    // card and the Companion keep the rows, with Open and the scripts that are not running.
    const masted = state.kind === 'ready' && 'scope' in state && state.runningCount > 0
        && widget?.bodyAllowance !== undefined && widget.footprint.height !== 'tall';
    let body: WidgetFrameBody;
    if (state.kind === 'loading') {
        body = { kind: 'loading', accessibilityLabel: t('widgetGlances.servicesLoading') };
    } else if (state.kind === 'noMachine') {
        body = { kind: 'content', children: <Text style={styles.quiet}>{t('widgetGlances.noMachine')}</Text> };
    } else if (state.kind === 'unavailable') {
        const unknown = state.availability === 'unknown';
        const off = state.availability === 'server_disabled';
        body = {
            kind: 'error', tone: unknown ? 'warning' : 'unavailable',
            title: unknown ? t('localServices.pane.availabilityUnknownTitle')
                : off ? t('localServices.pane.offTitle') : t('localServices.pane.notOfferedTitle'),
            reason: unknown ? t('localServices.pane.availabilityUnknownReason')
                : off ? t('localServices.pane.offReason') : t('localServices.pane.notOfferedReason'),
            ...(unknown && props.onRetry ? { action: { label: t('localServices.pane.checkAgain'), onPress: props.onRetry } } : {}),
        };
    } else if (state.kind === 'error') {
        body = {
            kind: 'error', title: t('localServices.inventory.errorTitle'), reason: t('widgetGlances.servicesReadFailed'),
            ...(props.onRetry ? { action: { label: t('common.retry'), onPress: props.onRetry } } : {}),
        };
    } else if (state.rows.length === 0 && 'scope' in state) {
        // Home's App glance: the frame sizes the state (a scene and one line in a card, a line in a column). A machine
        // it could not ask replaces the promise with that reason, said once; and with no machine listed at all the
        // title says only what is known, never that nothing runs.
        const degradedLine = readAppDegradedLine(state);
        const unlisted = (degradedLine !== null || state.machineAvailability?.kind === 'unavailable') && state.listedMachineCount === 0;
        body = { kind: 'empty', scene: 'nothingListening',
            title: unlisted ? t('widgetGlances.appUnlistedTitle') : t('widgetGlances.appEmptyTitle'),
            reason: degradedLine ?? (state.machineAvailability?.kind === 'unavailable' ? t('common.unavailable') : t('widgetGlances.appEmptyReason')) };
    } else if (state.rows.length === 0) {
        body = { kind: 'content', children: <Text style={styles.quiet}>{t('widgetGlances.nothingRunning')}</Text> };
    } else if (masted && 'scope' in state && widget?.bodyAllowance !== undefined) {
        body = { kind: 'content', children: <LocalServicesHomeSummary state={state} allowance={widget.bodyAllowance}
            side={compact} onOpen={props.onOpen} onOpenList={props.onOpenList} testID={props.testID} /> };
    } else {
        const app = 'scope' in state ? state : null;
        const degradedLine = app ? readAppDegradedLine(app) : null;
        const displayed = app && widget?.bodyAllowance !== undefined ? fitWidgetBodyRows({ count: app.rows.length,
            allowance: widget.bodyAllowance, rowHeight: ROW_MIN_HEIGHT_PX,
            leadingHeight: degradedLine ? Number(HAPPIER_PAGE_TEXT.meta.lineHeight) : 0,
            overflowHeight: HAPPIER_PAGE_METRICS.controlHeightPx }).count : state.rows.length;
        const next = app?.rows[displayed];
        body = {
            kind: 'content',
            children: <>{state.rows.slice(0, displayed).map((row) => {
                const onOpen = props.onOpen;
                const openTarget = row.openTarget;
                const status = row.running ? t('widgetGlances.running') : t('widgetGlances.notRunning');
                return (
                    <View key={row.id} style={styles.row} testID={`${props.testID}.row.${row.id}`}
                        accessibilityLabel={[row.title, row.detail, status].filter(Boolean).join(', ')}>
                        <View style={styles.dotCell} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
                            <StatusDot color={row.running ? theme.colors.state.success.foreground : theme.colors.border.strong} />
                        </View>
                        <View style={styles.labels}>
                            <Text style={styles.title} numberOfLines={1}>
                                {row.title}
                                {row.detail ? <Text style={styles.detail}>{` ${row.detail}`}</Text> : null}
                                {compact ? <Text style={styles.status}>{` · ${status}`}</Text> : null}
                            </Text>
                            {compact ? null : <Text testID={`${props.testID}.row.${row.id}.status`} style={styles.status} numberOfLines={1}>{status}</Text>}
                        </View>
                        {openTarget && onOpen ? (
                            <IconButton
                                testID={`${props.testID}.row.${row.id}.open`}
                                iconName="arrow-square-out"
                                size={HAPPIER_PAGE_METRICS.controlHeightPx}
                                variant="plain"
                                accessibilityLabel={t('widgetGlances.openInBrowser', { name: row.title })}
                                interactiveTargetEdgesPx={{
                                    leading: theme.space.s10 / 2,
                                    trailing: theme.space.s10 / 2,
                                    top: OPEN_VERTICAL_REACH_PX,
                                    bottom: OPEN_VERTICAL_REACH_PX,
                                }}
                                onPress={() => onOpen(openTarget)}
                            />
                        ) : null}
                    </View>
                );
            })}{degradedLine ? <Text testID={`${props.testID}.degraded`} style={styles.quiet} numberOfLines={1}>{degradedLine}</Text> : null}
            {next && props.onOpenList ? <SectionActionButton testID={`${props.testID}.more`}
                title={t('homeWidgets.yourHomeMore', { count: state.rows.length - displayed })}
                accessibilityLabel={t('homeWidgets.open', { destination: `${next.machineName} · ${t('machineServices.tab')}` })}
                destination onPress={() => props.onOpenList?.(next.machineId)} /> : null}</>,
        };
    }
    const meta = props.asOf
        ? <SurfaceAsOfLabel at={props.asOf} testID={`${props.testID}.asOf`} />
        : state.kind === 'ready' && state.runningCount > 0 && !masted
            ? <Text style={styles.meta}>{t('widgetGlances.runningCount', { count: state.runningCount })}</Text>
            : null;
    return (
        <WidgetFrame
            presentation={props.presentation}
            testID={props.testID}
            frameStyle={props.frameStyle}
            placement="companion"
            mark="hard-drives"
            title={t('widgetGlances.localServicesTitle')}
            {...(props.machineName ? { source: props.machineName } : {})}
            meta={meta}
            menu={props.menu}
            body={body}
            footer={state.kind === 'ready' && state.refreshFailed
                ? { kind: 'refreshFailed', reason: t('widgetGlances.servicesReadFailed'), onRetry: props.onRetry }
                : null}
        />
    );
});

const MAST_SUMMARY_SHARE = 0.44;
const MAST_SUMMARY_MAX_PX = 340;

/**
 * The Home card's running services (lab Local services): the count and the machine it runs on (or how many), the
 * one sentence (a machine it could not list, else how to open one), and one mast per running service, pressable
 * to open it. Compact cards set the summary beside the masts; taller ones stand the masts under it.
 */
function LocalServicesHomeSummary(props: Readonly<{
    state: AppLocalServicesGlanceState;
    allowance: number;
    side: boolean;
    onOpen?: (target: LocalServiceLaunchTarget) => void;
    onOpenList?: (machineId: string) => void;
    testID: string;
}>) {
    const { theme } = useUnistyles();
    const pluginTheme = React.useMemo(() => projectPluginUiTheme(theme), [theme]);
    const { state, onOpen, onOpenList, testID } = props;
    const running = React.useMemo(() => state.rows.filter(row => row.running), [state.rows]);
    const machineCount = new Set(running.map(row => row.machineId)).size;
    const degradedLine = readAppDegradedLine(state);
    const sentence = degradedLine ?? (onOpen && running.some(row => row.openTarget) ? t('widgetGlances.pressOneToOpen') : null);
    const masts = React.useMemo((): readonly ListeningMast[] => running.map((row) => {
        const target = row.openTarget;
        return {
            key: row.id, name: row.title,
            detail: [machineCount > 1 ? row.machineName : null, row.detail].filter(Boolean).join(' · ') || null,
            accessibilityLabel: target && onOpen ? t('widgetGlances.openInBrowser', { name: row.title })
                : `${row.title}, ${t('widgetGlances.running')}`,
            ...(target && onOpen ? { onPress: () => onOpen(target) } : {}),
            testID: `${testID}.mast.${row.id}`,
        };
    }), [machineCount, onOpen, running, testID]);
    const byKey = React.useMemo(() => new Map(running.map(row => [row.id, row.machineId])), [running]);
    const bodyWidthPx = useWidgetPresentation()?.geometry?.width;
    const summaryWidthPx = props.side && bodyWidthPx !== undefined
        ? Math.min(bodyWidthPx * MAST_SUMMARY_SHARE, MAST_SUMMARY_MAX_PX) : bodyWidthPx;
    const summary = (
        <WidgetSummary widthPx={summaryWidthPx} testID={`${testID}.summary`} hairline={false} figure={String(state.runningCount)}
            unit={machineCount === 1 && running[0] ? t('widgetGlances.runningOn', { machine: running[0].machineName })
                : t('widgetGlances.runningOnMachines', { count: machineCount })}
            {...(sentence ? { sentence, ...(degradedLine ? { tone: 'warning' as const } : {}) } : {})} />
    );
    const gap = theme.space.s16;
    const summaryHeight = useWidgetSummaryHeightPx(props.side ? null : { unit: true, sentence: sentence !== null, hairline: false });
    const mastHeight = props.side ? props.allowance : props.allowance - summaryHeight - gap;
    const picture = (
        <CorePluginUiPresentationScope>
            <ListeningMasts theme={pluginTheme} masts={masts} height={Math.max(0, mastHeight)} testID={`${testID}.masts`}
                moreLabel={count => t('homeWidgets.yourHomeMore', { count })}
                {...(onOpenList ? { onMore: (first: ListeningMast) => { const machineId = byKey.get(first.key); if (machineId) onOpenList(machineId); } } : {})} />
        </CorePluginUiPresentationScope>
    );
    return props.side ? (
        <View style={{ flexDirection: 'row', gap, alignItems: 'flex-start' }}>
            <View style={{ width: `${MAST_SUMMARY_SHARE * 100}%`, maxWidth: MAST_SUMMARY_MAX_PX }}>{summary}</View>
            <View style={{ flex: 1, minWidth: 0 }}>{picture}</View>
        </View>
    ) : <View style={{ gap }}>{summary}{picture}</View>;
}

function readAppDegradedLine(state: AppLocalServicesGlanceState): string | null {
    if (state.machineAvailability?.kind === 'unreachable') return state.machineAvailability.outage.sentence;
    const first = state.degraded[0];
    if (!first) return null;
    if (state.degraded.length > 1) return t('widgetGlances.machinesNotListed', { count: state.degraded.length });
    return first.kind === 'machineOutage' ? first.outage.sentence : t('widgetGlances.machineUnreadable', { machine: first.machineName });
}

type LocalServicesGlanceProps = Readonly<{
    sessionId: string;
    serverId: string | null;
    frameStyle: WidgetFrameStyle;
    presentation?: 'frame' | 'body';
    onAfterDetailsOpen?: () => void;
    menu?: React.ReactNode;
    measurementOnly: boolean;
    testID: string;
}>;

/** App and Session data share the same Services presenter. */
export function AppLocalServicesGlance(props: Readonly<{ serverId: string; testID: string }>) {
    const allowance = useWidgetPresentation()?.bodyAllowance;
    const state = useAppLocalServicesGlance(props.serverId, allowance === undefined || allowance > 0);
    const router = useRouter();
    const door = useMachinesDoor();
    const openList = React.useCallback((machineId: string) => router.push(machinePageHref({ door,
        target: { serverId: props.serverId, machineId }, tab: { id: 'services' } }) as never), [door, props.serverId, router]);
    return <LocalServicesGlanceView state={state} machineName={null} frameStyle="plain" presentation="body"
        onOpenList={openList} testID={props.testID} />;
}

/**
 * The Local services glance in the Companion. A measuring pass draws the frame at its loading size
 * and starts nothing; the visible glance mounts the Local services feeds (the inventory watch and the
 * launcher read — the same owner the pane uses, never a second poll).
 */
export function LocalServicesGlance(props: LocalServicesGlanceProps) {
    if (props.measurementOnly) {
        return (
            <LocalServicesGlanceView
                presentation={props.presentation}
                testID={props.testID}
                state={{ kind: 'loading' }}
                machineName={null}
                frameStyle={props.frameStyle}
                menu={props.menu}
            />
        );
    }
    return <LocalServicesLiveGlance {...props} />;
}

/**
 * The explicit Local services glance shares the pane's inventory watch, launcher read, ranked row
 * model and Open in the browser. The default Running section consumes the passive count instead.
 */
function useSessionLocalServicesGlance(input: Readonly<{ sessionId: string; serverId: string | null; onAfterDetailsOpen?: () => void }>) {
    const machineId = useSessionMachineTarget(input.sessionId, input.serverId)?.machineId ?? null;
    const machine = useMachinePresenceSummary(input.serverId, machineId);
    const { localServicesArm } = useLocalServicePresentationFeatures(input.serverId);
    const feeds = useLocalServiceLiveFeeds({
        available: localServicesArm === 'available',
        machineId,
        serverId: input.serverId,
        sessionId: input.sessionId,
        scope: 'workspace',
    });
    const scopeId = useDestinationPaneScopeId(createSessionPaneScopeId(input.sessionId, input.serverId));
    const openInBrowser = useServicesOpenInBrowser({
        scopeId,
        scope: 'sessionDetails',
        machineId,
        serverId: input.serverId,
        sessionId: input.sessionId,
        onAfterDetailsOpen: input.onAfterDetailsOpen,
    });
    // Scan clocks stay in raw inventory state; the state below depends only on material row facts.
    const inventoryRows = selectLocalServiceInventoryPresentationRows(feeds.inventoryState);
    const inventoryRefreshState = feeds.inventoryState.refreshState;
    const inventoryObserved = feeds.inventoryState.generatedAt !== null;
    const state = React.useMemo<LocalServicesGlanceState>(() => {
        if (localServicesArm === 'checking') return { kind: 'loading' };
        if (localServicesArm !== 'available') return { kind: 'unavailable', availability: localServicesArm };
        if (!machineId) return { kind: 'noMachine' };
        const rows = buildLocalServiceRows({
            inventoryRows,
            launchTargets: feeds.launcherState ? selectLocalServiceLaunchTargets(feeds.launcherState) : [],
            sessionId: input.sessionId,
            scope: 'workspace',
        });
        const refreshFailed = inventoryRefreshState === 'error' || feeds.launcherState?.refreshStatus === 'error';
        if (rows.length === 0) {
            if (refreshFailed) return { kind: 'error' };
            if (!inventoryObserved || !feeds.launcherState || feeds.launcherState.updatedAt === null) {
                return { kind: 'loading' };
            }
        }
        return { kind: 'ready', rows: resolveLocalServicesGlanceRows(rows), runningCount: selectLocalServiceRunningCount(rows), refreshFailed };
    }, [inventoryRows, inventoryRefreshState, inventoryObserved, feeds.launcherState, localServicesArm, machineId, input.sessionId]);
    const open = React.useCallback((target: LocalServiceLaunchTarget) => {
        void openInBrowser(target);
    }, [openInBrowser]);
    const away = machine.reachability === 'unreachable';
    const asOf = away || (state.kind === 'ready' && state.refreshFailed)
        ? feeds.launcherState?.updatedAt ?? feeds.inventoryState.generatedAt
        : null;
    // Not yet known whether the Home offers Local services: the retry asks the Home's feature probe again.
    const serverId = input.serverId;
    const checkAvailability = React.useCallback(() => {
        if (serverId) void retryServerFeaturesSnapshot({ serverId });
    }, [serverId]);
    return { state, machine, asOf, open, refresh: state.kind === 'unavailable' ? checkAvailability : feeds.refresh };
}

function LocalServicesLiveGlance(props: LocalServicesGlanceProps) {
    const { state, machine, asOf, open, refresh } = useSessionLocalServicesGlance(props);
    return (
        <View testID={`${props.testID}.live`}>
            <LocalServicesGlanceView
                presentation={props.presentation}
                testID={props.testID}
                state={state}
                machineName={machine.name}
                frameStyle={props.frameStyle}
                menu={props.menu}
                asOf={asOf}
                onOpen={open}
                onRetry={refresh}
            />
        </View>
    );
}
