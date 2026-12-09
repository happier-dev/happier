import * as React from 'react';

import { useMachinePresenceSummary } from '@/components/sessions/model/useMachinePresenceSummary';
import { createSessionPaneScopeId } from '@/components/sessions/panes/sessionPaneScopeId';
import { selectLocalServiceInventoryPresentationRows } from '@/sync/domains/local/services/inventory/store';
import { useLocalServiceInventoryHasRunningServices } from '@/sync/domains/local/services/inventory/useLocalServiceInventoryRunningCount';
import { selectLocalServiceLaunchTargets } from '@/sync/domains/local/services/launch/store';
import { buildLocalServiceRows, type ServiceRow } from '@/sync/domains/local/services/serviceRow';

import {
    SessionRunningProgramsPill,
    type SessionRunningProgramItem,
    type SessionRunningProgramStatus,
} from './SessionRunningProgramsPill';
import { useLocalServiceEntryActions } from './useLocalServiceEntryActions';
import { useLocalServiceLiveFeeds } from './useLocalServiceLiveFeeds';
import { useLocalServicePresentationFeatures } from './useLocalServicePublicPreviewFeature';
import { useServicesOpenInBrowser } from './useServicesOpenInBrowser';

export type SessionHeaderRunningProgramsPillProps = Readonly<{
    sessionId: string;
    serverId: string | null;
    machineId: string | null;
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

function parsePort(portLabel: string | null): number | undefined {
    if (!portLabel) return undefined;
    const digits = portLabel.startsWith(':') ? portLabel.slice(1) : portLabel;
    const parsed = Number.parseInt(digits, 10);
    return Number.isInteger(parsed) && parsed > 0 ? parsed : undefined;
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
    const port = parsePort(row.portLabel);
    const pid = readRowPid(row);
    const isHttp = row.scheme === 'http' || row.scheme === 'https';
    const openTarget = row.primaryAction?.kind === 'open' ? row.primaryAction.openTarget : undefined;
    return {
        id: row.id,
        name: row.title,
        ...(row.processLabel ? { command: row.processLabel } : {}),
        ...(pid !== undefined ? { pid } : {}),
        status,
        ...(port !== undefined ? { port } : {}),
        ...(isHttp && row.addressLabel ? { previewUrl: row.addressLabel } : {}),
        ...(isHttp && openTarget ? { browserOpenTarget: openTarget } : {}),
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

    if (hasRunning !== true || !props.serverId || !props.machineId) {
        return null;
    }

    return (
        <SessionHeaderRunningProgramsPillActive
            sessionId={props.sessionId}
            serverId={props.serverId}
            machineId={props.machineId}
        />
    );
});

const SessionHeaderRunningProgramsPillActive = React.memo(function SessionHeaderRunningProgramsPillActive(
    props: Readonly<{ sessionId: string; serverId: string; machineId: string }>,
): React.ReactElement | null {
    const { sessionId, serverId, machineId } = props;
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
    const programs = React.useMemo(
        () => rows.map(toProgramItem).filter((item): item is SessionRunningProgramItem => item !== null),
        [rows],
    );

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
            void openServiceInBrowser(program.browserOpenTarget);
        }
    }, [openServiceInBrowser]);

    const handleStop = React.useCallback((program: SessionRunningProgramItem) => {
        const row = rowsById.get(program.id);
        if (!row) return;
        if (row.target.source === 'managed_service') {
            return entryActions.handlers.onStopManagedService?.(row.target);
        }
        return entryActions.handlers.onTerminateDetectedService?.(row.target);
    }, [entryActions.handlers, rowsById]);

    const handleRestart = React.useCallback((program: SessionRunningProgramItem) => {
        const row = rowsById.get(program.id);
        if (!row) return;
        if (row.target.source === 'managed_service') {
            return entryActions.handlers.onRestartManagedService?.(row.target);
        }
        if (isStartableLauncherTarget(row)) {
            return entryActions.handlers.onStartLauncherTarget?.(row.target);
        }
        return undefined;
    }, [entryActions.handlers, rowsById]);

    const handleStopAll = React.useCallback(async () => {
        await Promise.all(
            programs
                .filter((program) => program.status === 'running' || program.status === 'stopping')
                .map((program) => handleStop(program)),
        );
    }, [handleStop, programs]);

    if (programs.length === 0) {
        return entryActions.review;
    }

    return (
        <>
            <SessionRunningProgramsPill
                programs={programs}
                connectionState={machine.online === false ? 'disconnected' : 'connected'}
                onOpenPreview={handleOpenPreview}
                onStop={handleStop}
                onRestart={handleRestart}
                onStopAll={handleStopAll}
            />
            {entryActions.review}
        </>
    );
});
