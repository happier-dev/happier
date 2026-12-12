import * as React from 'react';

import { useMachinePresenceSummary } from '@/components/sessions/model/useMachinePresenceSummary';
import { createSessionPaneScopeId } from '@/components/sessions/panes/sessionPaneScopeId';
import { selectLocalServiceInventoryPresentationRows } from '@/sync/domains/local/services/inventory/store';
import { useLocalServiceInventoryHasRunningServices } from '@/sync/domains/local/services/inventory/useLocalServiceInventoryRunningCount';
import { selectLocalServiceLaunchTargets } from '@/sync/domains/local/services/launch/store';
import { buildLocalServiceRows, inventoryIdFromTarget, type ServiceRow } from '@/sync/domains/local/services/serviceRow';

import {
    SessionRunningProgramsPill,
    type SessionRunningProgramItem,
    type SessionRunningProgramStatus,
} from './SessionRunningProgramsPill';
import { useLocalServiceEntryActions } from './useLocalServiceEntryActions';
import { useLocalServiceLiveFeeds } from './useLocalServiceLiveFeeds';
import { useLocalServicePresentationFeatures } from './useLocalServicePublicPreviewFeature';
import { useServicesOpenInBrowser } from './useServicesOpenInBrowser';

export type SessionHeaderBackgroundProgram = Readonly<{
    id: string;
    sessionId: string;
    terminalId?: string;
    restartTerminalKey?: string;
    workspacePath?: string;
    pid: number;
    command: string;
    label: string;
    uptimeMs?: number;
    status: SessionRunningProgramStatus;
    ports?: readonly Readonly<{
        port: number;
        inventoryId?: string;
        previewUrl?: string;
    }>[];
    previewUrl?: string;
}>;

export type SessionHeaderRunningProgramsPillProps = Readonly<{
    sessionId: string;
    serverId: string | null;
    machineId: string | null;
    /** Optional Session-owned background child processes (including non-listening workers). */
    backgroundPrograms?: readonly SessionHeaderBackgroundProgram[];
    /** Optional stop callback for non-listening Session background processes. */
    onStopBackgroundProgram?: (program: SessionHeaderBackgroundProgram) => void | Promise<unknown>;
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
    };
}

function toBackgroundProgramItem(program: SessionHeaderBackgroundProgram): SessionRunningProgramItem {
    return {
        id: program.id,
        name: program.label,
        command: program.command,
        pid: program.pid,
        ...(program.uptimeMs !== undefined ? { uptimeMs: program.uptimeMs } : {}),
        status: program.status,
        ...(program.terminalId && program.restartTerminalKey ? { canRestart: true } : {}),
        ports: [...new Set(program.ports?.map(binding => binding.port))],
    };
}

/**
 * Passive Session header leaf for left-running background programs.
 * Subscribes only to the held local-services running-boolean summary (`enabled: false`),
 * mounting zero live feeds or DOM when nothing is running.
 */
export const SessionHeaderRunningProgramsPill = React.memo(function SessionHeaderRunningProgramsPill(
    props: SessionHeaderRunningProgramsPillProps,
): React.ReactElement | null {
    const hasRunning = useLocalServiceInventoryHasRunningServices({
        sessionId: props.sessionId,
        serverId: props.serverId ?? '',
        machineId: props.serverId ? props.machineId : null,
        enabled: false,
    });

    const sessionBackgroundPrograms = React.useMemo(
        () => (props.backgroundPrograms ?? []).filter((program) => program.sessionId === props.sessionId),
        [props.backgroundPrograms, props.sessionId],
    );

    if ((hasRunning !== true && sessionBackgroundPrograms.length === 0) || !props.serverId || !props.machineId) {
        return null;
    }

    return (
        <SessionHeaderRunningProgramsPillActive
            sessionId={props.sessionId}
            serverId={props.serverId}
            machineId={props.machineId}
            backgroundPrograms={sessionBackgroundPrograms}
            onStopBackgroundProgram={props.onStopBackgroundProgram}
        />
    );
});

const SessionHeaderRunningProgramsPillActive = React.memo(function SessionHeaderRunningProgramsPillActive(
    props: Readonly<{
        sessionId: string;
        serverId: string;
        machineId: string;
        backgroundPrograms: readonly SessionHeaderBackgroundProgram[];
        onStopBackgroundProgram?: (program: SessionHeaderBackgroundProgram) => void | Promise<unknown>;
    }>,
): React.ReactElement | null {
    const { sessionId, serverId, machineId, backgroundPrograms, onStopBackgroundProgram } = props;
    const machine = useMachinePresenceSummary(serverId, machineId);
    const { localServicesArm } = useLocalServicePresentationFeatures(serverId);
    const feeds = useLocalServiceLiveFeeds({
        available: localServicesArm === 'available',
        machineId,
        serverId,
        sessionId,
        scope: 'workspace',
    });

    const rows = React.useMemo(() => {
        const inventoryRows = selectLocalServiceInventoryPresentationRows(feeds.inventoryState);
        return buildLocalServiceRows({
            inventoryRows,
            launchTargets: feeds.launcherState ? selectLocalServiceLaunchTargets(feeds.launcherState) : [],
            sessionId,
            scope: 'workspace',
        }).filter((row) => !row.internal && row.scope === 'thisSession');
    }, [feeds.inventoryState, feeds.launcherState, sessionId]);

    const rowsById = React.useMemo(() => new Map(rows.map((row) => [row.id, row])), [rows]);
    const effectiveBackgroundPrograms = React.useMemo(() => {
        const feedPrograms = (feeds.inventoryState.backgroundPrograms ?? [])
            .filter((program) => program.sessionId === sessionId);
        if (feedPrograms.length === 0) return backgroundPrograms;
        if (backgroundPrograms.length === 0) return feedPrograms;
        const seen = new Set(backgroundPrograms.map((program) => program.id));
        const merged = [...backgroundPrograms];
        for (const program of feedPrograms) {
            if (!seen.has(program.id)) {
                seen.add(program.id);
                merged.push(program);
            }
        }
        return merged;
    }, [backgroundPrograms, feeds.inventoryState.backgroundPrograms, sessionId]);
    const backgroundProgramsById = React.useMemo(
        () => new Map(effectiveBackgroundPrograms.map((program) => [program.id, program])),
        [effectiveBackgroundPrograms],
    );
    const { programs, backgroundProgramsByRowId } = React.useMemo(() => {
        const backgroundByInventoryId = new Map<string, SessionHeaderBackgroundProgram>();
        for (const program of effectiveBackgroundPrograms) {
            for (const binding of program.ports ?? []) {
                if (binding.inventoryId) backgroundByInventoryId.set(binding.inventoryId, program);
            }
        }
        const programs: SessionRunningProgramItem[] = [];
        const matched = new Map<string, { row: ServiceRow; item: SessionRunningProgramItem }>();
        for (const row of rows) {
            const item = toProgramItem(row);
            if (!item) continue;
            const inventoryId = inventoryIdFromTarget(row.target);
            const background = inventoryId ? backgroundByInventoryId.get(inventoryId) : undefined;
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
        const backgroundProgramsByRowId = new Map<string, SessionHeaderBackgroundProgram>();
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
        return { programs, backgroundProgramsByRowId };
    }, [effectiveBackgroundPrograms, rows]);

    const openServiceInBrowser = useServicesOpenInBrowser({
        scopeId: createSessionPaneScopeId(sessionId),
        scope: 'sessionSidebar',
        sessionId,
        machineId,
        serverId,
    });

    const entryActions = useLocalServiceEntryActions({
        machineId,
        serverId,
        sessionId,
        scope: 'workspace',
        onRefresh: feeds.refresh,
        applyLauncherSnapshot: feeds.applyLauncherSnapshot,
        testID: 'session-header-running-programs',
    });

    const handleOpenPreview = React.useCallback((program: SessionRunningProgramItem) => {
        if (program.browserOpenTarget) {
            return openServiceInBrowser(program.browserOpenTarget);
        }
    }, [openServiceInBrowser]);

    const handleStop = React.useCallback((program: SessionRunningProgramItem) => {
        const row = rowsById.get(program.id);
        if (row?.target.source === 'managed_service') {
            return entryActions.handlers.onStopManagedService?.(row.target);
        }
        const bg = backgroundProgramsByRowId.get(program.id) ?? backgroundProgramsById.get(program.id);
        if (!bg) return row && entryActions.handlers.onTerminateDetectedService?.(row.target);
        if (onStopBackgroundProgram) {
            return onStopBackgroundProgram(bg);
        }
        return entryActions.handlers.onTerminateDetectedService?.({
            kind: 'background_program',
            id: bg.id,
            sessionId: bg.sessionId,
        });
    }, [backgroundProgramsById, backgroundProgramsByRowId, entryActions.handlers, onStopBackgroundProgram, rowsById]);

    const handleRestart = React.useCallback((program: SessionRunningProgramItem) => {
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
    }, [backgroundProgramsByRowId, backgroundProgramsById, entryActions.handlers, entryActions.onRestartBackgroundProgram, rowsById]);

    const handleStopAll = React.useCallback(async () => {
        const targets = new Map<string, SessionRunningProgramItem>();
        for (const program of programs) {
            if (program.status !== 'running' && program.status !== 'stopping') continue;
            targets.set(backgroundProgramsByRowId.get(program.id)?.id ?? program.id, program);
        }
        await Promise.all([...targets.values()].map(handleStop));
    }, [backgroundProgramsByRowId, handleStop, programs]);

    if (programs.length === 0) {
        return entryActions.review;
    }

    return (
        <>
            <SessionRunningProgramsPill
                programs={programs}
                connectionState={machine.reachability === 'unreachable' ? 'disconnected' : 'connected'}
                lastSeenAt={machine.lastSeenAt}
                onOpenPreview={handleOpenPreview}
                onStop={handleStop}
                onRestart={handleRestart}
                onStopAll={handleStopAll}
            />
            {entryActions.review}
        </>
    );
});
