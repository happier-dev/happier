import * as React from 'react';
import type { View } from 'react-native';
import type { DaemonTerminalListEntryV1 } from '@happier-dev/protocol/daemon/terminal';
import type { LocalServiceSessionProgramSummaryV1, SessionBackgroundProgramV1 } from '@happier-dev/protocol/local/services/inventory/v1';

import { useMachinePresenceSummary, type MachinePresenceSummary } from '@/components/sessions/model/useMachinePresenceSummary';
import { selectLocalServiceInventoryPresentationRows } from '@/sync/domains/local/services/inventory/store';
import { useLocalServiceSessionProgramSummary } from '@/sync/domains/local/services/inventory/useLocalServiceSessionProgramSummary';
import { selectLocalServiceLaunchTargets } from '@/sync/domains/local/services/launch/store';
import { buildLocalServiceRows, inventoryIdFromTarget, type ServiceRow } from '@/sync/domains/local/services/serviceRow';
import { t } from '@/text';

import {
    SessionRunningProgramsPill,
    type SessionRunningProgramItem,
    type SessionRunningProgramStatus,
} from './SessionRunningProgramsPill';
import { resolveLocalServiceEntryActions } from './localServiceEntryActions';
import { useLocalServiceEntryActions } from './useLocalServiceEntryActions';
import { useLocalServiceLiveFeeds } from './useLocalServiceLiveFeeds';
import { matchBackgroundProgramsToInventoryRows, toBackgroundProgramItem } from './sessionBackgroundProgramPresentation';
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

function toProgramItem(row: ServiceRow): SessionRunningProgramItem | null {
    const status = mapRowStatus(row.status);
    if (!status) return null;
    const pid = readRowPid(row);
    const openTarget = row.primaryAction?.kind === 'open' ? row.primaryAction.openTarget : undefined;
    return {
        id: row.id,
        name: row.title,
        ...(row.processLabel ? { command: row.processLabel } : {}),
        ...(pid !== undefined ? { pid } : {}),
        status,
        ...(row.port !== undefined ? { ports: [row.port] } : {}),
        ...(openTarget ? { browserOpenTarget: openTarget } : {}),
        ...(row.target.terminalView ? { outputTerminal: row.target.terminalView } : {}),
    };
}

/** The closed header consumes one passive Session summary. */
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
        enabled: available && reachable && !open,
    });
    if (!available || !serverId || !machineId || (!open && !summary?.runningCount && !summary?.exitedCount)) return null;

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
        }).filter((row) => !row.internal && row.scope === 'thisSession');
    }, [feeds.inventoryState, feeds.launcherState, open, sessionId]);

    const rowsById = React.useMemo(() => new Map(rows.map((row) => [row.id, row])), [rows]);
    const effectiveBackgroundPrograms = React.useMemo(() => open
        ? (feeds.inventoryState.backgroundPrograms ?? []).filter((program) => program.sessionId === sessionId)
        : [], [feeds.inventoryState.backgroundPrograms, open, sessionId]);
    const backgroundProgramsById = React.useMemo(
        () => new Map(effectiveBackgroundPrograms.map((program) => [program.id, program])),
        [effectiveBackgroundPrograms],
    );
    const recordedFailuresById = React.useMemo(() => new Map<SessionRunningProgramItem['id'], DaemonTerminalListEntryV1>(open
        ? (feeds.inventoryState.recordedProgramFailures ?? []).filter(failure => failure.sessionId === sessionId)
            .map(failure => [`terminal:${failure.terminalId}`, failure] as const)
        : []), [feeds.inventoryState.recordedProgramFailures, open, sessionId]);
    const { programs: visiblePrograms, backgroundProgramsByRowId } = React.useMemo(() => {
        const backgroundByRowId = matchBackgroundProgramsToInventoryRows(effectiveBackgroundPrograms, rows);
        const programs: SessionRunningProgramItem[] = [];
        const matched = new Map<string, { row: ServiceRow; item: SessionRunningProgramItem }>();
        for (const row of rows) {
            const item = toProgramItem(row);
            if (!item) continue;
            const background = backgroundByRowId.get(row.id);
            if (!background) {
                programs.push(item);
                continue;
            }
            const existing = matched.get(background.id);
            if (!existing) {
                matched.set(background.id, { row, item });
                continue;
            }
            // Preserve a managed lifecycle when present, and keep the Open intent from any bound HTTP listener.
            const useNewRow = existing.row.target.source !== 'managed_service' && row.target.source === 'managed_service';
            const selected = useNewRow ? { row, item } : existing;
            const preview = selected.item.browserOpenTarget ?? (useNewRow ? existing.item : item).browserOpenTarget;
            matched.set(background.id, {
                row: selected.row,
                item: { ...selected.item, ...(preview ? { browserOpenTarget: preview } : {}) },
            });
        }
        const backgroundProgramsByRowId = new Map<string, SessionBackgroundProgramV1>();
        for (const background of effectiveBackgroundPrograms) {
            const occurrence = toBackgroundProgramItem(background);
            const binding = matched.get(background.id);
            if (binding) {
                backgroundProgramsByRowId.set(binding.row.id, background);
                programs.push({ ...binding.item, ...occurrence, id: binding.row.id, status: binding.item.status });
            } else {
                programs.push(occurrence);
            }
        }
        for (const [id, failure] of recordedFailuresById) {
            const { terminalId, terminalKey, cwd } = failure;
            programs.push({ id, name: t('settings.terminal'), status: 'exited_error', canRestart: true,
                exitCode: failure.exit?.exitCode,
                outputTerminal: { kind: 'terminal_view', machineId, terminalId, terminalKey, cwd, sessionId },
            });
        }
        return { programs, backgroundProgramsByRowId };
    }, [effectiveBackgroundPrograms, machineId, recordedFailuresById, rows, sessionId]);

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

    const handleOpenPreview = React.useCallback((program: SessionRunningProgramItem) => {
        if (program.browserOpenTarget) {
            return openServiceInBrowser(program.browserOpenTarget);
        }
    }, [openServiceInBrowser]);

    const { programs, stopActions } = React.useMemo(() => {
        const { onStopManagedService, onTerminateDetectedService } = entryActions.handlers;
        const stopActions = new Map<string, (alreadyWarned: boolean) => void | Promise<unknown>>();
        const programs = visiblePrograms.map((program) => {
            const row = rowsById.get(program.id);
            const offered = row ? resolveLocalServiceEntryActions(row, entryActions.handlers) : null;
            let closingTerminal: SessionRunningProgramItem['closingTerminal'];
            if (row?.target.source === 'managed_service') {
                const target = row.target;
                if (offered?.stopManaged && onStopManagedService) {
                    stopActions.set(program.id, () => onStopManagedService(target));
                }
            } else {
                const background = backgroundProgramsByRowId.get(program.id) ?? backgroundProgramsById.get(program.id);
                const inventoryId = background?.id ?? (row && offered?.terminateDetected
                    ? inventoryIdFromTarget(row.target) : null);
                if (inventoryId && onTerminateDetectedService) {
                    const listener = background?.ports.map(port => feeds.inventoryState.rowsById.get(port.inventoryId))
                        .find(entry => entry?.state === 'listening' && entry.closingTerminalId);
                    const terminalId = listener?.closingTerminalId ?? row?.closingTerminalId;
                    const port = listener?.port ?? row?.port;
                    const terminal = terminalId && port !== undefined ? { id: terminalId, name: `${program.name} (:${port})`, port } : undefined;
                    closingTerminal = terminal;
                    const target = { kind: 'background_program' as const, id: inventoryId, sessionId };
                    stopActions.set(program.id, alreadyWarned => terminal && !alreadyWarned
                        ? onTerminateDetectedService(target, serviceTerminalCloseConfirmation(terminal))
                        : onTerminateDetectedService(target));
                }
            }
            return { ...program, canStop: stopActions.has(program.id), ...(closingTerminal ? { closingTerminal } : {}) };
        });
        return { programs, stopActions };
    }, [backgroundProgramsById, backgroundProgramsByRowId, entryActions.handlers, feeds.inventoryState.rowsById, rowsById, sessionId, visiblePrograms]);

    const handleStop = React.useCallback((program: SessionRunningProgramItem, alreadyWarned = false) =>
        stopActions.get(program.id)?.(alreadyWarned), [stopActions]);

    const handleRestart = React.useCallback((program: SessionRunningProgramItem) => {
        const failure = recordedFailuresById.get(program.id);
        if (failure) return entryActions.onRestartBackgroundProgram({ terminalId: failure.terminalId, terminalKey: failure.terminalKey });
        const bg = backgroundProgramsByRowId.get(program.id) ?? backgroundProgramsById.get(program.id);
        if (bg?.terminalId && bg.restartTerminalKey) {
            return entryActions.onRestartBackgroundProgram({ terminalId: bg.terminalId, terminalKey: bg.restartTerminalKey });
        }
        const row = rowsById.get(program.id);
        if (!row) return;
        if (row.target.source === 'managed_service') {
            return entryActions.handlers.onRestartManagedService?.(row.target);
        }
        if (isStartableLauncherTarget(row)) {
            return entryActions.handlers.onStartLauncherTarget?.(row.target);
        }
        return undefined;
    }, [backgroundProgramsByRowId, backgroundProgramsById, entryActions.handlers, entryActions.onRestartBackgroundProgram, recordedFailuresById, rowsById]);

    const handleShowOutput = React.useCallback((program: SessionRunningProgramItem) => {
        if (program.outputTerminal) return entryActions.handlers.onShowServiceTerminal?.({ terminalView: program.outputTerminal });
    }, [entryActions.handlers]);

    return (
        <>
            <SessionRunningProgramsPill
                programs={programs}
                summary={!open || programs.length === 0 ? props.summary : null}
                open={open}
                onOpenChange={props.onOpenChange}
                forceOpenEmpty={open}
                overflowAnchorRef={props.fromOverflow ? props.overflowAnchorRef : undefined}
                machineName={machine.name}
                connectionState={machine.reachability === 'unreachable' ? 'disconnected' : 'connected'}
                lastSeenAt={machine.lastSeenAt}
                onOpenPreview={handleOpenPreview}
                onStop={handleStop}
                onRestart={handleRestart}
                onShowOutput={handleShowOutput}
            />
            {entryActions.review}
        </>
    );
});
