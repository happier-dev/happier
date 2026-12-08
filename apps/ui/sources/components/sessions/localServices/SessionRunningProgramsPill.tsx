import * as React from 'react';
import { Pressable, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { formatElapsedDuration } from '@/components/machines/durationWords';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { FloatingOverlay } from '@/components/ui/overlays/FloatingOverlay';
import { Popover } from '@/components/ui/popover';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import type { LocalServiceBrowserOpenTarget } from '@/sync/domains/local/services/preview/resolveLaunchTarget';
import type { ServiceRowStatus } from '@/sync/domains/local/services/serviceRow';
import { t } from '@/text';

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
    exitCode?: number | null;
    /** Listening localhost TCP port, if any. */
    port?: number;
    /** HTTP/HTTPS preview URL; only present for HTTP listeners so Open preview is HTTP-only. */
    previewUrl?: string;
    /** Optional canonical browser target for useServicesOpenInBrowser. */
    browserOpenTarget?: LocalServiceBrowserOpenTarget;
}>;

export type SessionRunningProgramsPillProps = Readonly<{
    programs: readonly SessionRunningProgramItem[];
    /** Connection/reachability state of the Machine hosting these programs. */
    connectionState?: 'connected' | 'disconnected';
    /** Age in ms since the programs were last seen when disconnected. */
    lastSeenAgeMs?: number;
    /** When true (e.g. opened from the Session "..." menu), renders the empty-state popover. */
    forceOpenEmpty?: boolean;
    /** Optional controlled popover open state. */
    open?: boolean;
    onOpenChange?: (open: boolean) => void;
    /** Opens HTTP preview via the canonical useServicesOpenInBrowser owner. */
    onOpenPreview?: (program: SessionRunningProgramItem) => void | Promise<unknown>;
    /** Direct one-click Stop with NO confirmation modal (approved r2 default; Restart sits on the row). */
    onStop?: (program: SessionRunningProgramItem) => void | Promise<unknown>;
    /** Restart action on the row. */
    onRestart?: (program: SessionRunningProgramItem) => void | Promise<unknown>;
    /** Show output action for exited-error rows. */
    onShowOutput?: (program: SessionRunningProgramItem) => void | Promise<unknown>;
    /** Stop all running programs attributed to this Session. */
    onStopAll?: () => void | Promise<unknown>;
    testID?: string;
}>;

const POPOVER_MAX_WIDTH_PX = 360;
const POPOVER_MAX_HEIGHT_PX = 420;

const stylesheet = StyleSheet.create((theme) => ({
    pill: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s6,
        paddingHorizontal: theme.space.s10,
        paddingVertical: theme.space.s4,
        borderRadius: 999,
        borderWidth: 1,
        borderColor: theme.colors.border.subtle,
        backgroundColor: theme.colors.surface.subtle,
    },
    pillPressed: {
        opacity: 0.8,
    },
    pillCount: {
        ...Typography.variant('meta', 'strong'),
        color: theme.colors.text.primary,
    },
    pillPorts: {
        ...Typography.mono(),
        color: theme.colors.text.secondary,
    },
    pillMuted: {
        ...Typography.variant('meta'),
        color: theme.colors.text.secondary,
    },
    popoverBody: {
        padding: theme.space.s12,
        gap: theme.space.s10,
    },
    disconnectedBanner: {
        paddingHorizontal: theme.space.s10,
        paddingVertical: theme.space.s6,
        borderRadius: theme.space.s8,
        backgroundColor: theme.colors.surface.subtle,
    },
    disconnectedText: {
        ...Typography.variant('meta'),
        color: theme.colors.text.secondary,
    },
    list: {
        gap: theme.space.s8,
    },
    row: {
        gap: theme.space.s6,
        paddingVertical: theme.space.s6,
        borderBottomWidth: 1,
        borderBottomColor: theme.colors.border.subtle,
    },
    rowMuted: {
        opacity: 0.6,
    },
    rowHeader: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: theme.space.s8,
    },
    rowTitleGroup: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s6,
        flexShrink: 1,
        minWidth: 0,
    },
    rowName: {
        ...Typography.variant('body', 'strong'),
        color: theme.colors.text.primary,
        flexShrink: 1,
    },
    rowPort: {
        ...Typography.mono(),
        color: theme.colors.text.secondary,
    },
    rowStatusText: {
        ...Typography.variant('meta'),
        color: theme.colors.text.secondary,
    },
    rowErrorText: {
        ...Typography.variant('meta'),
        color: theme.colors.state.danger.textForeground,
    },
    rowMeta: {
        ...Typography.variant('meta'),
        color: theme.colors.text.tertiary,
    },
    rowActions: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        alignItems: 'center',
        gap: theme.space.s6,
    },
    emptyContainer: {
        paddingVertical: theme.space.s8,
        gap: theme.space.s4,
    },
    emptyTitle: {
        ...Typography.variant('body', 'strong'),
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
        gap: theme.space.s8,
        paddingTop: theme.space.s4,
    },
    footerHint: {
        ...Typography.variant('meta'),
        color: theme.colors.text.tertiary,
        flexShrink: 1,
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

function statusWord(status: SessionRunningProgramStatus): string {
    switch (status) {
        case 'running':
            return t('localServices.rowStatus.running');
        case 'stopping':
            return t('localServices.rowStatus.stopping');
        case 'exited_error':
            return t('localServices.rowStatus.failed');
        case 'stale':
            return t('localServices.rowStatus.stale');
    }
}

function formatDisconnectedSummary(count: number, lastSeenAgeMs?: number): string {
    if (typeof lastSeenAgeMs === 'number' && Number.isFinite(lastSeenAgeMs) && lastSeenAgeMs >= 0) {
        return t('localServices.runningPrograms.disconnectedLastSeen', {
            count,
            age: formatElapsedDuration(lastSeenAgeMs),
        });
    }
    return t('localServices.runningPrograms.disconnectedOffline', { count });
}

type PopoverBodyProps = Readonly<{
    programs: readonly SessionRunningProgramItem[];
    disconnected: boolean;
    lastSeenAgeMs?: number;
    runningCount: number;
    onOpenPreview?: (program: SessionRunningProgramItem) => void | Promise<unknown>;
    onStop?: (program: SessionRunningProgramItem) => void | Promise<unknown>;
    onRestart?: (program: SessionRunningProgramItem) => void | Promise<unknown>;
    onShowOutput?: (program: SessionRunningProgramItem) => void | Promise<unknown>;
    onStopAll?: () => void | Promise<unknown>;
}>;

/** Mounted only while the popover is open so closed chrome pays zero row-projection cost. */
const SessionRunningProgramsPopoverBody = React.memo(function SessionRunningProgramsPopoverBody(
    props: PopoverBodyProps,
): React.ReactElement {
    const styles = stylesheet;

    if (props.programs.length === 0) {
        return (
            <View testID="session-running-programs-empty" style={styles.popoverBody}>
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
            {props.disconnected ? (
                <View testID="session-running-programs-disconnected" style={styles.disconnectedBanner}>
                    <Text style={styles.disconnectedText}>
                        {formatDisconnectedSummary(props.programs.length, props.lastSeenAgeMs)}
                    </Text>
                </View>
            ) : null}

            <View style={styles.list}>
                {props.programs.map((program) => {
                    const isError = program.status === 'exited_error';
                    const isStopping = program.status === 'stopping';
                    const hasHttpPreview = Boolean(program.previewUrl || program.browserOpenTarget);
                    const metaParts: string[] = [];
                    if (typeof program.pid === 'number' && Number.isInteger(program.pid) && program.pid > 0) {
                        metaParts.push(`PID ${program.pid}`);
                    }
                    if (typeof program.uptimeMs === 'number' && Number.isFinite(program.uptimeMs)) {
                        metaParts.push(formatElapsedDuration(program.uptimeMs));
                    }

                    return (
                        <View
                            key={program.id}
                            testID={`session-program-row-${program.id}`}
                            style={[styles.row, props.disconnected ? styles.rowMuted : null]}
                        >
                            <View style={styles.rowHeader}>
                                <View style={styles.rowTitleGroup}>
                                    <ServiceStatusDot
                                        status={props.disconnected ? 'stale' : mapProgramStatusToDot(program.status)}
                                        testID={`session-program-dot-${program.id}`}
                                    />
                                    <Text style={styles.rowName} numberOfLines={1}>
                                        {program.name}
                                    </Text>
                                    {typeof program.port === 'number' ? (
                                        <Text style={styles.rowPort}>{`:${program.port}`}</Text>
                                    ) : null}
                                </View>
                                <Text style={isError ? styles.rowErrorText : styles.rowStatusText}>
                                    {isError
                                        ? t('localServices.runningPrograms.exitedWithCode', { code: program.exitCode ?? 1 })
                                        : statusWord(program.status)}
                                </Text>
                            </View>

                            {metaParts.length > 0 ? (
                                <Text style={styles.rowMeta}>{metaParts.join(' · ')}</Text>
                            ) : null}

                            <View style={styles.rowActions}>
                                {!isError && hasHttpPreview && props.onOpenPreview ? (
                                    <RoundButton
                                        title={t('localServices.runningPrograms.openPreview')}
                                        size="small"
                                        disabled={props.disconnected || isStopping}
                                        testID={`session-program-open-preview-${program.id}`}
                                        onPress={() => {
                                            void props.onOpenPreview?.(program);
                                        }}
                                    />
                                ) : null}

                                {isError && props.onShowOutput ? (
                                    <RoundButton
                                        title={t('localServices.runningPrograms.showOutput')}
                                        size="small"
                                        display="inverted"
                                        disabled={props.disconnected}
                                        testID={`session-program-show-output-${program.id}`}
                                        onPress={() => {
                                            void props.onShowOutput?.(program);
                                        }}
                                    />
                                ) : null}

                                {props.onRestart ? (
                                    <RoundButton
                                        title={t('localServices.effectReview.restart')}
                                        size="small"
                                        display="inverted"
                                        disabled={props.disconnected || isStopping}
                                        testID={`session-program-restart-${program.id}`}
                                        onPress={() => {
                                            void props.onRestart?.(program);
                                        }}
                                    />
                                ) : null}

                                {!isError && props.onStop ? (
                                    <RoundButton
                                        title={t('localServices.effectReview.stop')}
                                        size="small"
                                        display="inverted"
                                        disabled={props.disconnected || isStopping}
                                        testID={`session-program-stop-${program.id}`}
                                        onPress={() => {
                                            void props.onStop?.(program);
                                        }}
                                    />
                                ) : null}
                            </View>
                        </View>
                    );
                })}
            </View>

            <View style={styles.footer}>
                <Text style={styles.footerHint}>{t('localServices.runningPrograms.footerHint')}</Text>
                {props.runningCount > 0 && props.onStopAll ? (
                    <RoundButton
                        title={t('localServices.runningPrograms.stopAll')}
                        size="small"
                        display="inverted"
                        disabled={props.disconnected}
                        testID="session-running-programs-stop-all"
                        onPress={() => {
                            void props.onStopAll?.();
                        }}
                    />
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
    const styles = stylesheet;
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

    const hasVisibleItems = runningPrograms.length > 0
        || errorPrograms.length > 0
        || (disconnected && props.programs.length > 0);

    if (!hasVisibleItems && !props.forceOpenEmpty) {
        return null;
    }

    const ports = runningPrograms
        .map((p) => p.port)
        .filter((port): port is number => typeof port === 'number' && Number.isInteger(port) && port > 0);
    const uniquePorts = [...new Set(ports)];
    const portsSummary = uniquePorts.length > 0 ? uniquePorts.map((port) => `:${port}`).join(' ') : null;

    const pillDotStatus: ServiceRowStatus = disconnected
        ? 'stale'
        : errorPrograms.length > 0 && runningPrograms.length === 0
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
                            ? formatDisconnectedSummary(props.programs.length, props.lastSeenAgeMs)
                            : portsSummary
                                ? t('localServices.runningPrograms.runningWithPortsA11y', {
                                      count: props.programs.length,
                                      ports: portsSummary,
                                  })
                                : t('localServices.pane.running', { count: props.programs.length })
                    }
                    onPress={() => setOpen(!isOpen)}
                    style={({ pressed }) => [styles.pill, pressed ? styles.pillPressed : null]}
                >
                    <ServiceStatusDot
                        status={pillDotStatus}
                        testID={`${pillTestId}-dot`}
                    />
                    {disconnected ? (
                        <Text style={styles.pillMuted}>
                            {formatDisconnectedSummary(props.programs.length, props.lastSeenAgeMs)}
                        </Text>
                    ) : (
                        <>
                            <Text style={styles.pillCount}>{String(props.programs.length)}</Text>
                            {portsSummary ? (
                                <Text style={styles.pillPorts}>{`· ${portsSummary}`}</Text>
                            ) : null}
                        </>
                    )}
                </Pressable>
            ) : null}

            <Popover
                open={isOpen}
                anchorRef={anchorRef}
                onRequestClose={() => setOpen(false)}
                placement="bottom"
                gap={8}
                maxWidthCap={POPOVER_MAX_WIDTH_PX}
                maxHeightCap={POPOVER_MAX_HEIGHT_PX}
            >
                {({ maxHeight }) => (
                    <FloatingOverlay maxHeight={maxHeight}>
                        <SessionRunningProgramsPopoverBody
                            programs={props.programs}
                            disconnected={disconnected}
                            lastSeenAgeMs={props.lastSeenAgeMs}
                            runningCount={runningPrograms.length}
                            onOpenPreview={props.onOpenPreview}
                            onStop={props.onStop}
                            onRestart={props.onRestart}
                            onShowOutput={props.onShowOutput}
                            onStopAll={props.onStopAll}
                        />
                    </FloatingOverlay>
                )}
            </Popover>
        </View>
    );
}
