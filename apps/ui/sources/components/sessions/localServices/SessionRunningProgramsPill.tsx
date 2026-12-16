import * as React from 'react';
import type { LocalServiceSessionProgramSummaryV1 } from '@happier-dev/protocol/local/services/inventory/v1';
import type { SessionTerminalViewTargetV1 } from '@happier-dev/protocol/terminal/workspace';
import { ActivityIndicator, Pressable, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { useDetailsTabHeaderActionsCompact } from '@/components/appShell/panes/details/header/DetailsTabHeader';
import { formatElapsedDuration } from '@/components/machines/durationWords';
import { Icon } from '@/components/ui/icons/Icon';
import { FloatingOverlay } from '@/components/ui/overlays/FloatingOverlay';
import { Popover } from '@/components/ui/popover';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import type { LocalServiceBrowserOpenTarget } from '@/sync/domains/local/services/preview/resolveLaunchTarget';
import type { ServiceRowStatus } from '@/sync/domains/local/services/serviceRow';
import { t } from '@/text';

import { LocalServiceActionFailureNotice } from './LocalServiceActionFailureNotice';
import {
    describeLocalServiceActionFailure,
    readLocalServiceActionOutcome,
    readLocalServiceFailureOutcome,
    type LocalServiceActionFailure,
    useLocalServiceActionRunner,
} from './localServiceActionOutcome';
import { ServiceStatusDot } from './ServiceStatusDot';

export type SessionRunningProgramStatus = 'running' | 'stopping' | 'exited_error' | 'stale';

export type SessionRunningProgramItem = Readonly<{
    id: string;
    name: string;
    command?: string;
    pid?: number;
    /** Elapsed uptime in milliseconds. */
    uptimeMs?: number;
    status: SessionRunningProgramStatus;
    canRestart?: boolean;
    exitCode?: number | null;
    /** Listening TCP ports bound to this occurrence. */
    ports?: readonly number[];
    /** HTTP/HTTPS preview URL; only present for HTTP listeners so Open preview is HTTP-only. */
    previewUrl?: string;
    /** Optional canonical browser target for useServicesOpenInBrowser. */
    browserOpenTarget?: LocalServiceBrowserOpenTarget;
    outputTerminal?: SessionTerminalViewTargetV1;
}>;

export type SessionRunningProgramsPillProps = Readonly<{
    programs: readonly SessionRunningProgramItem[];
    summary?: LocalServiceSessionProgramSummaryV1 | null;
    /** Connection/reachability state of the Machine hosting these programs. */
    connectionState?: 'connected' | 'disconnected';
    /** The Machine’s last-seen timestamp, in epoch milliseconds. */
    lastSeenAt?: number | null;
    /** When true (e.g. opened from the Session "..." menu), renders the empty-state popover. */
    forceOpenEmpty?: boolean;
    /** Overflow opens this panel even when the pill has no measurable anchor. */
    overflowAnchorRef?: React.RefObject<React.ComponentRef<typeof View> | null>;
    /** Optional controlled popover open state. */
    open?: boolean;
    onOpenChange?: (open: boolean) => void;
    /** Opens HTTP preview via the canonical useServicesOpenInBrowser owner. */
    onOpenPreview?: (program: SessionRunningProgramItem) => void | Promise<unknown>;
    /** Direct one-click Stop with NO confirmation modal (approved r2 default). */
    onStop?: (program: SessionRunningProgramItem) => void | Promise<unknown>;
    /** Restart is available for failed launches and running rows with a recorded command. */
    onRestart?: (program: SessionRunningProgramItem) => void | Promise<unknown>;
    /** Show output action for exited-error rows. */
    onShowOutput?: (program: SessionRunningProgramItem) => void | Promise<unknown>;
    testID?: string;
}>;

const POPOVER_MAX_WIDTH_PX = 432;
const POPOVER_MIN_WIDTH_PX = 340;
const POPOVER_MAX_HEIGHT_PX = 420;

const stylesheet = StyleSheet.create((theme) => ({
    pill: {
        minHeight: 28,
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s6,
        paddingHorizontal: theme.space.s10,
        paddingVertical: theme.space.s4,
        borderRadius: 14,
        borderWidth: 1,
        borderColor: theme.colors.border.subtle,
        backgroundColor: theme.colors.surface.elevated,
    },
    pillOpen: {
        backgroundColor: theme.colors.surface.selected,
    },
    pillPressed: {
        opacity: 0.8,
    },
    pillLabelRow: {
        flexDirection: 'row',
        alignItems: 'baseline',
        gap: theme.space.s4,
    },
    pillCount: {
        ...Typography.variant('meta', 'semiBold'),
        color: theme.colors.text.primary,
        fontVariant: ['tabular-nums'],
    },
    pillWord: {
        ...Typography.variant('meta'),
        color: theme.colors.text.primary,
    },
    pillPorts: {
        ...Typography.mono(),
        color: theme.colors.text.tertiary,
    },
    pillMuted: {
        ...Typography.variant('meta'),
        color: theme.colors.text.secondary,
    },
    popoverBody: {
        paddingTop: theme.space.s6,
    },
    popoverHeader: {
        paddingHorizontal: theme.space.s16,
        paddingTop: theme.space.s8,
        paddingBottom: theme.space.s6,
        gap: theme.space.s2,
    },
    popoverTitle: {
        ...Typography.variant('body', 'semiBold'),
        color: theme.colors.text.primary,
    },
    popoverSubtitle: {
        ...Typography.variant('meta'),
        color: theme.colors.text.secondary,
    },
    disconnectedBanner: {
        marginHorizontal: theme.space.s16,
        marginBottom: theme.space.s6,
        paddingHorizontal: theme.space.s10,
        paddingVertical: theme.space.s8,
        borderRadius: theme.borderRadius.md,
        backgroundColor: theme.colors.state.warning.background,
        borderWidth: 1,
        borderColor: theme.colors.state.warning.border,
    },
    disconnectedText: {
        ...Typography.variant('meta'),
        color: theme.colors.state.warning.textForeground,
    },
    list: {
        paddingHorizontal: theme.space.s16,
    },
    row: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        alignItems: 'center',
        columnGap: theme.space.s10,
        rowGap: theme.space.s6,
        minHeight: 56,
        paddingVertical: theme.space.s8,
    },
    rowDivider: {
        borderTopWidth: 1,
        borderTopColor: theme.colors.border.divider,
    },
    rowMuted: {
        opacity: 0.55,
    },
    rowDot: {
        width: 14,
        alignItems: 'center',
        justifyContent: 'center',
        flexShrink: 0,
    },
    rowInfo: {
        flex: 1,
        minWidth: 130,
        gap: theme.space.s2,
    },
    rowTitleLine: {
        flexDirection: 'row',
        alignItems: 'baseline',
        gap: theme.space.s6,
    },
    rowName: {
        ...Typography.variant('body', 'semiBold'),
        color: theme.colors.text.primary,
        flexShrink: 1,
    },
    rowPort: {
        ...Typography.mono(),
        color: theme.colors.text.secondary,
        flexShrink: 0,
    },
    rowErrorText: {
        ...Typography.variant('meta'),
        color: theme.colors.state.danger.textForeground,
    },
    rowMeta: {
        ...Typography.variant('meta'),
        color: theme.colors.text.secondary,
        fontVariant: ['tabular-nums'],
    },
    rowActions: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s4,
        flexShrink: 0,
    },
    secondaryAction: {
        minHeight: 28,
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s6,
        paddingHorizontal: theme.space.s10,
        paddingVertical: theme.space.s4,
        borderRadius: theme.borderRadius.sm,
        borderWidth: 1,
        borderColor: theme.colors.border.default,
        backgroundColor: theme.colors.surface.elevated,
    },
    secondaryActionLabel: {
        ...Typography.variant('meta', 'semiBold'),
        color: theme.colors.text.primary,
    },
    ghostAction: {
        minHeight: 28,
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s4,
        paddingHorizontal: theme.space.s8,
        paddingVertical: theme.space.s4,
        borderRadius: theme.borderRadius.sm,
    },
    ghostActionLabel: {
        ...Typography.variant('meta', 'semiBold'),
        color: theme.colors.text.secondary,
    },
    actionDisabled: {
        opacity: 0.45,
    },
    emptyContainer: {
        paddingHorizontal: theme.space.s16,
        paddingTop: theme.space.s10,
        paddingBottom: theme.space.s16,
        gap: theme.space.s4,
    },
    emptyTitle: {
        ...Typography.variant('body', 'semiBold'),
        color: theme.colors.text.primary,
    },
    emptyDescription: {
        ...Typography.variant('meta'),
        color: theme.colors.text.secondary,
    },
    footer: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: theme.space.s10,
        marginTop: theme.space.s4,
        paddingHorizontal: theme.space.s16,
        paddingTop: theme.space.s10,
        paddingBottom: theme.space.s12,
        borderTopWidth: 1,
        borderTopColor: theme.colors.border.divider,
    },
    footerHint: {
        ...Typography.variant('meta'),
        color: theme.colors.text.secondary,
        flex: 1,
    },
    stopAllButton: {
        paddingHorizontal: theme.space.s4,
        paddingVertical: theme.space.s2,
    },
    stopAllLabel: {
        ...Typography.variant('meta', 'semiBold'),
        color: theme.colors.text.primary,
    },
}));

function mapProgramStatusToDot(status: SessionRunningProgramStatus): ServiceRowStatus {
    switch (status) {
        case 'running':
            return 'running';
        case 'stopping':
            return 'stopping';
        case 'exited_error':
            return 'failed';
        case 'stale':
            return 'stale';
    }
}

function formatDisconnectedSummary(count: number, lastSeenAt?: number | null): string {
    if (typeof lastSeenAt === 'number' && Number.isFinite(lastSeenAt)) {
        return t('localServices.runningPrograms.disconnectedLastSeen', {
            count,
            age: formatElapsedDuration(Math.max(0, Date.now() - lastSeenAt)),
        });
    }
    return t('localServices.runningPrograms.disconnectedOffline', { count });
}

type PopoverBodyProps = Readonly<{
    programs: readonly SessionRunningProgramItem[];
    disconnected: boolean;
    lastSeenAt?: number | null;
    onOpenPreview?: (program: SessionRunningProgramItem) => void | Promise<unknown>;
    onStop?: (program: SessionRunningProgramItem) => void | Promise<unknown>;
    onRestart?: (program: SessionRunningProgramItem) => void | Promise<unknown>;
    onShowOutput?: (program: SessionRunningProgramItem) => void | Promise<unknown>;
}>;

type ProgramRowProps = Pick<PopoverBodyProps, 'disconnected' | 'onOpenPreview' | 'onStop' | 'onRestart' | 'onShowOutput'> & Readonly<{
    program: SessionRunningProgramItem;
    index: number;
    stopOutcome?: 'pending' | LocalServiceActionFailure;
    dismissStopFailure?: () => void;
}>;

export function SessionRunningProgramRow(props: ProgramRowProps): React.ReactElement {
    const { program, index } = props;
    const { theme } = useUnistyles();
    const styles = stylesheet;
    const runner = useLocalServiceActionRunner({ presentation: 'inline' });
    const isError = program.status === 'exited_error';
    const isStopping = program.status === 'stopping';
    const hasHttpPreview = Boolean(program.previewUrl || program.browserOpenTarget);
    const metaParts: string[] = [];
    if (typeof program.pid === 'number' && Number.isInteger(program.pid) && program.pid > 0) {
        metaParts.push(t('localServices.runningPrograms.pid', { pid: program.pid }));
    }
    if (props.disconnected) {
        metaParts.push(t('localServices.runningPrograms.offlineState'));
    } else if (isStopping) {
        metaParts.push(t('localServices.rowStatus.stopping'));
    } else if (typeof program.uptimeMs === 'number' && Number.isFinite(program.uptimeMs)) {
        metaParts.push(formatElapsedDuration(program.uptimeMs));
    }
    const stopPending = props.stopOutcome === 'pending';
    const stopFailure = stopPending ? null : props.stopOutcome;
    const failure = stopFailure ?? runner.failure;
    const actionsDisabled = props.disconnected || isStopping || stopPending || runner.pendingId !== null;

    return (
        <>
            <View
                testID={`session-program-row-${program.id}`}
                style={[
                    styles.row,
                    index > 0 ? styles.rowDivider : null,
                    props.disconnected || isStopping ? styles.rowMuted : null,
                ]}
            >
                <View style={styles.rowDot}>
                    <ServiceStatusDot
                        status={props.disconnected ? 'stale' : mapProgramStatusToDot(program.status)}
                        testID={`session-program-dot-${program.id}`}
                    />
                </View>

                <View style={styles.rowInfo}>
                    <View style={styles.rowTitleLine}>
                        <Text style={styles.rowName} numberOfLines={1}>
                            {program.name}
                        </Text>
                        {program.ports?.length ? (
                            <Text style={styles.rowPort}>{program.ports.map(port => `:${port}`).join(' ')}</Text>
                        ) : null}
                    </View>
                    {isError ? (
                        <Text style={styles.rowErrorText} numberOfLines={1}>
                            {typeof program.exitCode === 'number'
                                ? t('localServices.runningPrograms.exitedWithCode', { code: program.exitCode })
                                : t('localServices.rowStatus.failed')}
                        </Text>
                    ) : metaParts.length > 0 ? (
                        <Text style={styles.rowMeta} numberOfLines={1}>
                            {metaParts.join(' · ')}
                        </Text>
                    ) : null}
                </View>

                <View style={styles.rowActions}>
                    {!isError && hasHttpPreview && props.onOpenPreview ? (
                        <Pressable
                            accessibilityRole="button"
                            disabled={actionsDisabled}
                            testID={`session-program-open-preview-${program.id}`}
                            onPress={() => {
                                void runner.run({
                                    id: 'open',
                                    failureTitle: t('localServices.actions.failureTitle.open', { service: program.name }),
                                    action: async () => props.onOpenPreview?.(program),
                                });
                            }}
                            style={({ pressed }) => [
                                styles.secondaryAction,
                                actionsDisabled ? styles.actionDisabled : null,
                                pressed ? styles.pillPressed : null,
                            ]}
                        >
                            <Icon
                                name="arrow-square-out"
                                size={13}
                                color={theme.colors.text.primary}
                            />
                            <Text style={styles.secondaryActionLabel}>
                                {t('localServices.runningPrograms.openPreview')}
                            </Text>
                        </Pressable>
                    ) : null}

                    {isError && program.outputTerminal && props.onShowOutput ? (
                        <Pressable
                            accessibilityRole="button"
                            disabled={actionsDisabled}
                            testID={`session-program-show-output-${program.id}`}
                            onPress={() => {
                                void runner.run({
                                    id: 'output',
                                    failureTitle: t('localServices.actions.failureTitle.open', { service: program.name }),
                                    action: async () => props.onShowOutput?.(program),
                                });
                            }}
                            style={({ pressed }) => [
                                styles.secondaryAction,
                                actionsDisabled ? styles.actionDisabled : null,
                                pressed ? styles.pillPressed : null,
                            ]}
                        >
                            <Text style={styles.secondaryActionLabel}>
                                {t('localServices.runningPrograms.showOutput')}
                            </Text>
                        </Pressable>
                    ) : null}

                    {(isError || program.status === 'running' && program.canRestart) && props.onRestart ? (
                        <Pressable
                            accessibilityRole="button"
                            disabled={actionsDisabled}
                            testID={`session-program-restart-${program.id}`}
                            onPress={() => {
                                void runner.run({
                                    id: 'restart',
                                    failureTitle: t('localServices.actions.failureTitle.restart', { service: program.name }),
                                    action: async () => props.onRestart?.(program),
                                });
                            }}
                            style={({ pressed }) => [
                                styles.ghostAction,
                                actionsDisabled ? styles.actionDisabled : null,
                                pressed ? styles.pillPressed : null,
                            ]}
                        >
                            <Text style={styles.ghostActionLabel}>
                                {t('localServices.effectReview.restart')}
                            </Text>
                        </Pressable>
                    ) : null}

                    {!isError && props.onStop ? (
                        <Pressable
                            accessibilityRole="button"
                            disabled={actionsDisabled}
                            accessibilityState={{ disabled: actionsDisabled, busy: stopPending }}
                            testID={`session-program-stop-${program.id}`}
                            onPress={() => { void props.onStop?.(program); }}
                            style={({ pressed }) => [
                                styles.ghostAction,
                                actionsDisabled ? styles.actionDisabled : null,
                                pressed ? styles.pillPressed : null,
                            ]}
                        >
                            {stopPending ? <ActivityIndicator size="small" color={theme.colors.text.secondary} />
                                : <Icon name="square" size={11} color={theme.colors.text.secondary} />}
                            <Text style={styles.ghostActionLabel}>
                                {t('localServices.effectReview.stop')}
                            </Text>
                        </Pressable>
                    ) : null}
                </View>
            </View>
            {failure ? (
                <LocalServiceActionFailureNotice failure={failure} onDismiss={stopFailure ? props.dismissStopFailure ?? runner.dismissFailure : runner.dismissFailure}
                    testID={`session-program-action-failure-${program.id}`} />
            ) : null}
        </>
    );
}

/** Mounted only while the popover is open so closed chrome pays zero row-projection cost. */
const SessionRunningProgramsPopoverBody = React.memo(function SessionRunningProgramsPopoverBody(
    props: PopoverBodyProps,
): React.ReactElement {
    const { theme } = useUnistyles();
    const styles = stylesheet;
    const [stops, setStops] = React.useState<ReadonlyMap<string, 'pending' | LocalServiceActionFailure>>(new Map());
    const updateStop = (id: string, outcome?: 'pending' | LocalServiceActionFailure) => setStops(previous => {
        const next = new Map(previous);
        if (outcome) next.set(id, outcome);
        else next.delete(id);
        return next;
    });
    const stop = async (program: SessionRunningProgramItem) => {
        const onStop = props.onStop;
        if (!onStop || stops.get(program.id) === 'pending') return;
        updateStop(program.id, 'pending');
        const outcome = await Promise.resolve().then(() => onStop(program)).then(readLocalServiceActionOutcome, readLocalServiceFailureOutcome);
        if (outcome.kind === 'failed' || outcome.kind === 'outcome_unknown') {
            const unknown = outcome.kind === 'outcome_unknown';
            const title = unknown ? t('localServices.rowStatus.unknown') : t('localServices.actions.failureTitle.stop', { service: program.name });
            updateStop(program.id, { ...outcome, ...describeLocalServiceActionFailure({ ...outcome, title }), title,
                retry: unknown ? null : () => { void stop(program); } });
        } else {
            updateStop(program.id);
        }
    };
    const runningPrograms = props.programs.filter(program => program.status === 'running');
    const stopAllDisabled = props.disconnected || runningPrograms.some(program => stops.get(program.id) === 'pending');

    if (props.programs.length === 0) {
        return (
            <View testID="session-running-programs-empty" style={styles.popoverBody}>
                <View style={styles.popoverHeader}>
                    <Text style={styles.popoverTitle}>{t('localServices.runningPrograms.title')}</Text>
                    <Text style={styles.popoverSubtitle}>{t('localServices.runningPrograms.subtitle')}</Text>
                </View>
                <View style={styles.emptyContainer}>
                    <Text style={styles.emptyTitle}>{t('localServices.runningPrograms.emptyTitle')}</Text>
                    <Text style={styles.emptyDescription}>
                        {t('localServices.runningPrograms.emptyDescription')}
                    </Text>
                </View>
            </View>
        );
    }

    return (
        <View testID="session-running-programs-popover" style={styles.popoverBody}>
            <View style={styles.popoverHeader}>
                <Text style={styles.popoverTitle}>{t('localServices.runningPrograms.populatedTitle')}</Text>
                <Text style={styles.popoverSubtitle}>{t('localServices.runningPrograms.subtitle')}</Text>
            </View>

            {props.disconnected ? (
                <View testID="session-running-programs-disconnected" style={styles.disconnectedBanner}>
                    <Text style={styles.disconnectedText}>
                        {formatDisconnectedSummary(props.programs.length, props.lastSeenAt)}
                    </Text>
                </View>
            ) : null}

            <View style={styles.list}>
                {props.programs.map((program, index) => (
                    <SessionRunningProgramRow key={program.id} program={program} index={index} disconnected={props.disconnected}
                        onOpenPreview={props.onOpenPreview} onStop={props.onStop ? stop : undefined} onRestart={props.onRestart}
                        stopOutcome={stops.get(program.id)} dismissStopFailure={() => updateStop(program.id)}
                        onShowOutput={props.onShowOutput} />
                ))}
            </View>

            <View style={styles.footer}>
                <Text style={styles.footerHint}>{t('localServices.runningPrograms.footerHint')}</Text>
                {runningPrograms.length > 0 && props.onStop ? (
                    <Pressable
                        accessibilityRole="button"
                        disabled={stopAllDisabled}
                        testID="session-running-programs-stop-all"
                        onPress={() => {
                            for (const program of runningPrograms) void stop(program);
                        }}
                        style={({ pressed }) => [
                            styles.stopAllButton,
                            stopAllDisabled ? styles.actionDisabled : null,
                            pressed ? styles.pillPressed : null,
                        ]}
                    >
                        <Text style={styles.stopAllLabel}>
                            {t('localServices.runningPrograms.stopAll')}
                        </Text>
                    </Pressable>
                ) : null}
            </View>
        </View>
    );
});

/**
 * Compact Session bar pill showing left-running background programs and listening localhost ports.
 * Hidden when nothing is running unless force-opened from the Session overflow menu.
 */
export function SessionRunningProgramsPill(
    props: SessionRunningProgramsPillProps,
): React.ReactElement | null {
    const { theme } = useUnistyles();
    const styles = stylesheet;
    // A header short of room for its title keeps the dot and the count; the accessible label still says it all.
    const compact = useDetailsTabHeaderActionsCompact();
    const anchorRef = React.useRef<React.ComponentRef<typeof View> | null>(null);
    const [uncontrolledOpen, setUncontrolledOpen] = React.useState(false);

    const isControlled = props.open !== undefined;
    const isOpen = isControlled ? props.open : uncontrolledOpen;
    const setOpen = React.useCallback((next: boolean) => {
        if (!isControlled) setUncontrolledOpen(next);
        props.onOpenChange?.(next);
    }, [isControlled, props.onOpenChange]);

    const disconnected = props.connectionState === 'disconnected';
    const runningPrograms = React.useMemo(
        () => props.programs.filter((p) => p.status === 'running' || p.status === 'stopping'),
        [props.programs],
    );
    const errorPrograms = React.useMemo(
        () => props.programs.filter((p) => p.status === 'exited_error'),
        [props.programs],
    );

    const runningCount = props.summary?.runningCount ?? runningPrograms.length;
    const exitedCount = props.summary ? (props.summary.exitedCount ?? 0) : errorPrograms.length;
    const reportedCount = props.summary ? runningCount + exitedCount : props.programs.length;
    const hasVisibleItems = runningCount > 0
        || exitedCount > 0
        || (disconnected && props.programs.length > 0);

    if (!hasVisibleItems && !props.forceOpenEmpty) {
        return null;
    }

    const uniquePorts = props.summary?.ports ?? [...new Set(runningPrograms.flatMap(program => program.ports ?? []))];
    const portsSummary = uniquePorts.length > 0 ? uniquePorts.map((port) => `:${port}`).join(' ') : null;

    const pillDotStatus: ServiceRowStatus = disconnected
        ? 'stale'
        : exitedCount > 0
            ? 'failed'
            : 'running';

    const pillTestId = props.testID ?? 'session-running-programs-pill';

    return (
        <View ref={anchorRef}>
            {hasVisibleItems ? (
                <Pressable
                    testID={pillTestId}
                    accessibilityRole="button"
                    accessibilityLabel={
                        disconnected
                            ? formatDisconnectedSummary(reportedCount, props.lastSeenAt)
                            : exitedCount > 0
                                ? [
                                      ...(runningCount > 0 ? [t('localServices.pane.running', { count: runningCount })] : []),
                                      `${exitedCount} ${t('localServices.runningPrograms.exited', { count: exitedCount })}`,
                                      ...(portsSummary ? [portsSummary] : []),
                                  ].join(' · ')
                                : portsSummary
                                ? t('localServices.runningPrograms.runningWithPortsA11y', {
                                      count: reportedCount,
                                      ports: portsSummary,
                                  })
                                : t('localServices.pane.running', { count: reportedCount })
                    }
                    onPress={() => setOpen(!isOpen)}
                    style={({ pressed }) => [
                        styles.pill,
                        isOpen ? styles.pillOpen : null,
                        pressed ? styles.pillPressed : null,
                    ]}
                >
                    <ServiceStatusDot
                        status={pillDotStatus}
                        testID={`${pillTestId}-dot`}
                    />
                    {compact ? (
                        <Text style={disconnected ? styles.pillMuted : styles.pillCount}>{String(reportedCount)}</Text>
                    ) : disconnected ? (
                        <Text style={styles.pillMuted}>
                            {formatDisconnectedSummary(reportedCount, props.lastSeenAt)}
                        </Text>
                    ) : exitedCount > 0 ? (
                        <>
                            <View style={styles.pillLabelRow}>
                                {runningCount > 0 ? (
                                    <>
                                        <Text style={styles.pillCount}>{String(runningCount)}</Text>
                                        <Text style={styles.pillWord}>{t('localServices.runningPrograms.running')} ·</Text>
                                    </>
                                ) : null}
                                <Text style={styles.pillCount}>{String(exitedCount)}</Text>
                                <Text style={styles.pillWord}>{t('localServices.runningPrograms.exited', { count: exitedCount })}</Text>
                            </View>
                            {portsSummary ? (
                                <Text style={styles.pillPorts}>{portsSummary}</Text>
                            ) : null}
                        </>
                    ) : (
                        <>
                            <View style={styles.pillLabelRow}>
                                <Text style={styles.pillCount}>{String(runningCount)}</Text>
                                <Text style={styles.pillWord}>{t('localServices.runningPrograms.running')}</Text>
                            </View>
                            {portsSummary ? (
                                <Text style={styles.pillPorts}>{portsSummary}</Text>
                            ) : null}
                        </>
                    )}
                    <Icon name="caret-down" size={12} color={theme.colors.text.tertiary} />
                </Pressable>
            ) : null}

            <Popover
                open={isOpen}
                anchorRef={props.overflowAnchorRef ?? anchorRef}
                onRequestClose={() => setOpen(false)}
                placement="bottom"
                gap={8}
                minWidth={POPOVER_MIN_WIDTH_PX}
                maxWidthCap={POPOVER_MAX_WIDTH_PX}
                maxHeightCap={POPOVER_MAX_HEIGHT_PX}
                portal={{
                    web: true,
                    native: true,
                    matchAnchorWidth: false,
                    anchorAlign: 'end',
                }}
            >
                {({ maxHeight }) => (
                    <FloatingOverlay maxHeight={maxHeight}>
                        <SessionRunningProgramsPopoverBody
                            programs={props.programs}
                            disconnected={disconnected}
                            lastSeenAt={props.lastSeenAt}
                            onOpenPreview={props.onOpenPreview}
                            onStop={props.onStop}
                            onRestart={props.onRestart}
                            onShowOutput={props.onShowOutput}
                        />
                    </FloatingOverlay>
                )}
            </Popover>
        </View>
    );
}
