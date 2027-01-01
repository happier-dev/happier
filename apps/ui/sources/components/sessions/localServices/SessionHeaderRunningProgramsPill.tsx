import * as React from 'react';
import type { View } from 'react-native';
import type { DaemonTerminalListEntryV1 } from '@happier-dev/protocol/daemon/terminal';
import type { LocalServiceSessionProgramSummaryV1 } from '@happier-dev/protocol/local/services/inventory/v1';

import { useMachinePresenceSummary, type MachinePresenceSummary } from '@/components/sessions/model/useMachinePresenceSummary';
import { resolveServerScopedMachine } from '@/sync/domains/machines/resolveServerScopedMachine';
import { selectLocalServiceInventoryPresentationRows } from '@/sync/domains/local/services/inventory/store';
import { useLocalServiceSessionProgramSummary } from '@/sync/domains/local/services/inventory/useLocalServiceSessionProgramSummary';
import { selectLocalServiceLaunchTargets } from '@/sync/domains/local/services/launch/store';
import type { LocalServiceBrowserOpenTarget } from '@/sync/domains/local/services/preview/resolveLaunchTarget';
import { buildLocalServiceRows, inventoryIdFromTarget, type ServiceRow } from '@/sync/domains/local/services/serviceRow';
import { useServerScopedMachineRecordSelection } from '@/sync/store/hooks';
import { t } from '@/text';

import {
    SessionRunningProgramsPill,
    type SessionRunningProgramItem,
    type SessionRunningProgramPreview,
    type SessionRunningProgramStatus,
} from './SessionRunningProgramsPill';
import { isLocalServiceSupervisorControlled, resolveLocalServiceEntryActions } from './localServiceEntryActions';
import { useLocalServiceEntryActions } from './useLocalServiceEntryActions';
import { useLocalServiceLiveFeeds } from './useLocalServiceLiveFeeds';
import { backgroundProgramStopTarget, projectBackgroundProgramOccurrences, readBackgroundProgramRestartTarget, readProgramPreview, toBackgroundProgramItem } from './sessionBackgroundProgramPresentation';
import { useServicesOpenInBrowser } from './useServicesOpenInBrowser';
import { serviceTerminalCloseConfirmation } from './terminalCloseConfirmation';

export type SessionHeaderRunningProgramsPillProps = Readonly<{
    sessionId: string;
    paneScopeId: string;
    serverId: string | null;
    machineId: string | null;
    available: boolean;
    open: boolean;
    fromOverflow: boolean;
    overflowAnchorRef?: React.RefObject<React.ComponentRef<typeof View> | null>;
    onOpenChange(open: boolean): void;
}>;

function mapRowStatus(status: ServiceRow['status']): SessionRunningProgramStatus | null {
    switch (status) {
        case 'running':
        case 'starting':
            return 'running';
        case 'stopping':
            return 'stopping';
        case 'failed':
            return 'exited_error';
        case 'stale':
            return 'stale';
        default:
            return null;
    }
}

function readRowPid(row: ServiceRow): number | undefined {
    const target = row.target as Readonly<Record<string, unknown>>;
    if (typeof target.pid === 'number' && Number.isInteger(target.pid) && target.pid > 0) {
        return target.pid;
    }
    const provenance = target.provenance as Readonly<Record<string, unknown>> | undefined;
    if (provenance && typeof provenance.pid === 'number' && Number.isInteger(provenance.pid) && provenance.pid > 0) {
        return provenance.pid;
    }
    return undefined;
}

function isStartableLauncherTarget(row: ServiceRow): boolean {
    if (row.target.source === 'inventory_entry') {
        return false;
    }
    if (row.target.source === 'package_script' || row.target.source === 'recent') {
        return true;
    }
    return Array.isArray(row.target.actions) && row.target.actions.includes('start');
}

function toProgramItem(row: ServiceRow, previews?: readonly SessionRunningProgramPreview[]): SessionRunningProgramItem | null {
    const status = mapRowStatus(row.status);
    if (!status) return null;
    const pid = readRowPid(row);
    const preview = previews === undefined ? readProgramPreview(row) : undefined;
    return {
        id: row.id,
        name: row.title,
        ...(row.processLabel ? { command: row.processLabel } : {}),
        ...(pid !== undefined ? { pid } : {}),
        status,
        ...(row.port !== undefined ? { ports: [row.port] } : {}),
        previews: previews ?? (preview ? [preview] : []),
        ...(row.target.terminalView ? { outputTerminal: row.target.terminalView } : {}),
    };
}

/** The header and its open panel share one passive Session summary. */
export const SessionHeaderRunningProgramsPill = React.memo(function SessionHeaderRunningProgramsPill(
    props: SessionHeaderRunningProgramsPillProps,
): React.ReactElement | null {
    const { sessionId, serverId, machineId, available, open } = props;
    const machine = useMachinePresenceSummary(serverId, machineId);
    const reachable = machine.reachability !== 'unreachable';
    const summary = useLocalServiceSessionProgramSummary({
        sessionId,
        serverId,
        machineId,
        enabled: available && reachable,
        includePrograms: open,
    });
    if (!available || !serverId || !machineId || (!open && !summary?.runningCount && !summary?.exitedCount && !summary?.refreshUnavailable)) return null;

    return (
        <SessionHeaderRunningProgramsPillActive
            sessionId={sessionId}
            paneScopeId={props.paneScopeId}
            serverId={serverId}
            machineId={machineId}
            machine={machine}
            open={open}
            fromOverflow={props.fromOverflow}
            overflowAnchorRef={props.overflowAnchorRef}
            onOpenChange={props.onOpenChange}
            summary={summary}
        />
    );
});

const SessionHeaderRunningProgramsPillActive = React.memo(function SessionHeaderRunningProgramsPillActive(
    props: Readonly<{
        sessionId: string;
        paneScopeId: string;
        serverId: string;
        machineId: string;
        machine: MachinePresenceSummary;
        open: boolean;
        fromOverflow: boolean;
        overflowAnchorRef?: SessionHeaderRunningProgramsPillProps['overflowAnchorRef'];
        onOpenChange: (open: boolean) => void;
        summary: LocalServiceSessionProgramSummaryV1 | null;
    }>,
): React.ReactElement | null {
    const { sessionId, serverId, machineId, machine, open } = props;
    const feeds = useLocalServiceLiveFeeds({
        observe: open && machine.reachability !== 'unreachable',
        machineId,
        serverId,
        sessionId,
        scope: 'workspace',
    });
    // The launcher can supply Session previews even when the Machine inventory is unavailable.
    const { refreshState, generatedAt } = feeds.inventoryState;
    const inventoryRefused = refreshState === 'unavailable' && generatedAt === null;
    const machineTarget = React.useMemo(() => [{ serverId, machineId }], [serverId, machineId]);
    const sharedMachine = useServerScopedMachineRecordSelection(machineTarget, state => {
        const record = resolveServerScopedMachine(state, serverId, machineId);
        return record ? record.isShared === true : null;
    });
    // Sharing is already known while the detailed feeds are asleep.
    const guest = sharedMachine ?? inventoryRefused;
    // A guest can't read the inventory; their Session summary answers instead. An owner's
    // summary names the programs too, but only the inventory knows restarts and failures.
    const guestPrograms = guest ? props.summary?.programs : undefined;
    const inventoryStatus = (inventoryRefused && props.summary) || guestPrograms ? 'ready' : refreshState === 'error' || refreshState === 'unavailable'
        ? 'error' : generatedAt === null ? 'loading' : 'ready';
    const refreshRequested = React.useRef(false);
    const refresh = feeds.refresh;
    React.useEffect(() => {
        if (!props.fromOverflow) {
            refreshRequested.current = false;
        } else if (!refreshRequested.current && refresh) {
            refreshRequested.current = true;
            if (machine.reachability !== 'unreachable' && !props.summary?.runningCount) void refresh();
        }
    }, [machine.reachability, props.fromOverflow, props.summary?.runningCount, refresh]);

    const rows = React.useMemo(() => {
        if (!open) return [];
        const inventoryRows = selectLocalServiceInventoryPresentationRows(feeds.inventoryState);
        return buildLocalServiceRows({
            inventoryRows,
            launchTargets: feeds.launcherState ? selectLocalServiceLaunchTargets(feeds.launcherState) : [],
            sessionId,
            scope: 'workspace',
        }).filter((row) => !row.internal && row.scope === 'thisSession'
            && (!(inventoryRefused || guestPrograms) || row.primaryAction?.kind === 'open' && row.status !== 'failed'));
    }, [feeds.inventoryState, feeds.launcherState, guestPrograms, inventoryRefused, open, sessionId]);

    const rowsById = React.useMemo(() => new Map(rows.map((row) => [row.id, row])), [rows]);
    const effectiveBackgroundPrograms = React.useMemo(() => open
        ? guestPrograms?.map(program => ({ ...program, sessionId, status: 'running' as const }))
            ?? (feeds.inventoryState.backgroundPrograms ?? []).filter((program) => program.sessionId === sessionId)
        : [], [feeds.inventoryState.backgroundPrograms, guestPrograms, open, sessionId]);
    const backgroundProgramsById = React.useMemo(
        () => new Map(effectiveBackgroundPrograms.map((program) => [program.id, program])),
        [effectiveBackgroundPrograms],
    );
    const recordedFailuresById = React.useMemo(() => new Map<SessionRunningProgramItem['id'], DaemonTerminalListEntryV1>(open && !guestPrograms
        ? (feeds.inventoryState.recordedProgramFailures ?? []).filter(failure => failure.sessionId === sessionId)
            .map(failure => [`terminal:${failure.terminalId}`, failure] as const)
        : []), [feeds.inventoryState.recordedProgramFailures, guestPrograms, open, sessionId]);
    const { programs: visiblePrograms, backgroundProgramsByRowId } = React.useMemo(() => {
        const occurrences = projectBackgroundProgramOccurrences(effectiveBackgroundPrograms, rows.filter(row => mapRowStatus(row.status)));
        const programs: SessionRunningProgramItem[] = [];
        for (const row of occurrences.rows) {
            const occurrence = occurrences.byRowId.get(row.id);
            const item = toProgramItem(row, occurrence?.previews);
            if (!item) continue;
            if (occurrence && guestPrograms) {
                programs.push({ ...toBackgroundProgramItem(occurrence.program), previews: item.previews });
            } else {
                programs.push(occurrence
                    ? { ...item, ...toBackgroundProgramItem(occurrence.program), id: item.id, name: item.name, status: item.status }
                    : item);
            }
        }
        for (const background of occurrences.unmatched) programs.push(toBackgroundProgramItem(background));
        for (const [id, failure] of recordedFailuresById) {
            const { terminalId, terminalKey, cwd } = failure;
            programs.push({ id, name: t('settings.terminal'), status: 'exited_error', canRestart: true,
                exitCode: failure.exit?.exitCode,
                outputTerminal: { kind: 'terminal_view', machineId, terminalId, terminalKey, cwd, sessionId },
            });
        }
        return { programs, backgroundProgramsByRowId: occurrences.byRowId };
    }, [effectiveBackgroundPrograms, guestPrograms, machineId, recordedFailuresById, rows, sessionId]);

    const openServiceInBrowser = useServicesOpenInBrowser({
        scopeId: props.paneScopeId,
        scope: 'sessionDetails',
        sessionId,
        machineId,
        serverId,
    });

    const entryActions = useLocalServiceEntryActions({
        machineId,
        serverId,
        sessionId,
        scope: 'workspace',
        terminalScopeId: props.paneScopeId,
        onRefresh: feeds.refresh,
        applyLauncherSnapshot: feeds.applyLauncherSnapshot,
        testID: 'session-header-running-programs',
    });

    const handleOpenPreview = React.useCallback((_program: SessionRunningProgramItem, target?: LocalServiceBrowserOpenTarget) => {
        if (target) return openServiceInBrowser(target);
    }, [openServiceInBrowser]);

    const { programs, stopActions } = React.useMemo(() => {
        const { onStopManagedService, onTerminateDetectedService } = entryActions.handlers;
        const stopActions = new Map<string, (alreadyWarned: boolean) => void | Promise<unknown>>();
        if (inventoryRefused && !guestPrograms) return { programs: visiblePrograms, stopActions };
        const programs = visiblePrograms.map((program) => {
            const matched = backgroundProgramsByRowId.get(program.id);
            const background = matched?.program ?? backgroundProgramsById.get(program.id);
            if (guestPrograms) {
                if (background && onTerminateDetectedService) {
                    const target = backgroundProgramStopTarget(background);
                    stopActions.set(program.id, () => onTerminateDetectedService(target));
                }
                return { ...program, canStop: stopActions.has(program.id) };
            }
            const row = rowsById.get(program.id);
            const offered = row ? resolveLocalServiceEntryActions(row, entryActions.handlers) : null;
            let closingTerminal: SessionRunningProgramItem['closingTerminal'];
            if (row && (matched?.supervised ?? isLocalServiceSupervisorControlled(row.target))) {
                const target = row.target;
                if (offered?.stopManaged && onStopManagedService) {
                    stopActions.set(program.id, () => onStopManagedService(target));
                }
                return { ...program, canRestart: program.canRestart && offered?.restartManaged, canStop: stopActions.has(program.id) };
            } else {
                const inventoryId = background?.id ?? (row && offered?.terminateDetected
                    ? inventoryIdFromTarget(row.target) : null);
                if (inventoryId && onTerminateDetectedService) {
                    const listener = background?.ports.map(port => feeds.inventoryState.rowsById.get(port.inventoryId))
                        .find(entry => entry?.state === 'listening' && entry.closingTerminalId);
                    const terminalId = listener?.closingTerminalId ?? row?.closingTerminalId;
                    const port = listener?.port ?? row?.port;
                    const terminal = terminalId && port !== undefined ? { id: terminalId, name: `${program.name} (:${port})`, port } : undefined;
                    closingTerminal = terminal;
                    const target = background ? backgroundProgramStopTarget(background)
                        : { kind: 'background_program' as const, id: inventoryId, sessionId };
                    stopActions.set(program.id, alreadyWarned => terminal && !alreadyWarned
                        ? onTerminateDetectedService(target, serviceTerminalCloseConfirmation(terminal))
                        : onTerminateDetectedService(target));
                }
            }
            return { ...program, canStop: stopActions.has(program.id), ...(closingTerminal ? { closingTerminal } : {}) };
        });
        return { programs, stopActions };
    }, [backgroundProgramsById, backgroundProgramsByRowId, entryActions.handlers, feeds.inventoryState.rowsById, guestPrograms, inventoryRefused, rowsById, sessionId, visiblePrograms]);

    const handleStop = React.useCallback((program: SessionRunningProgramItem, alreadyWarned = false) =>
        stopActions.get(program.id)?.(alreadyWarned), [stopActions]);

    const handleRestart = React.useCallback((program: SessionRunningProgramItem) => {
        const failure = recordedFailuresById.get(program.id);
        if (failure) return entryActions.onRestartBackgroundProgram({ sessionId, terminalId: failure.terminalId, terminalKey: failure.terminalKey });
        const row = rowsById.get(program.id);
        const matched = backgroundProgramsByRowId.get(program.id);
        if (row && (matched?.supervised ?? isLocalServiceSupervisorControlled(row.target))) {
            return entryActions.handlers.onRestartManagedService?.(row.target);
        }
        const bg = matched?.program ?? backgroundProgramsById.get(program.id);
        const target = bg && readBackgroundProgramRestartTarget(bg);
        if (target) return entryActions.onRestartBackgroundProgram(target);
        if (!row) return;
        if (isStartableLauncherTarget(row)) {
            return entryActions.handlers.onStartLauncherTarget?.(row.target);
        }
        return undefined;
    }, [backgroundProgramsByRowId, backgroundProgramsById, entryActions.handlers, entryActions.onRestartBackgroundProgram, recordedFailuresById, rowsById, sessionId]);

    const handleShowOutput = React.useCallback((program: SessionRunningProgramItem) => {
        if (program.outputTerminal) return entryActions.handlers.onShowServiceTerminal?.({ terminalView: program.outputTerminal });
    }, [entryActions.handlers]);
    let hasUnlistedPrograms = false;
    if (open && inventoryRefused && props.summary && !guestPrograms) {
        const visiblePorts = new Set(programs
            .filter(program => program.status === 'running' || program.status === 'stopping')
            .flatMap(program => program.ports ?? []));
        const visibleSessionPortCount = props.summary.ports.filter(port => visiblePorts.has(port)).length;
        // Each visible Session port can account for at most one program in the summary.
        hasUnlistedPrograms = props.summary.runningCount > visibleSessionPortCount;
    }

    return (
        <>
            <SessionRunningProgramsPill
                programs={programs}
                summary={guest || !open || programs.length === 0 ? props.summary : null}
                refreshUnavailable={props.summary?.refreshUnavailable}
                guest={guest}
                inventoryStatus={inventoryStatus}
                hasUnlistedPrograms={hasUnlistedPrograms}
                open={open}
                onOpenChange={props.onOpenChange}
                forceOpenEmpty={open}
                overflowAnchorRef={props.fromOverflow ? props.overflowAnchorRef : undefined}
                machineName={machine.name}
                connectionState={machine.reachability === 'unreachable' ? 'disconnected' : 'connected'}
                lastSeenAt={machine.lastSeenAt}
                onOpenPreview={handleOpenPreview}
                onStop={inventoryRefused && !guestPrograms ? undefined : handleStop}
                onRestart={inventoryRefused || guestPrograms ? undefined : handleRestart}
                onShowOutput={inventoryRefused || guestPrograms ? undefined : handleShowOutput}
            />
            {entryActions.review}
        </>
    );
});
