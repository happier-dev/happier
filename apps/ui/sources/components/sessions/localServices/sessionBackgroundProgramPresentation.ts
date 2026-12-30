import type { SessionBackgroundProgramPortV1, SessionBackgroundProgramV1 } from '@happier-dev/protocol/local/services/inventory/v1';

import type { LocalServiceBackgroundProgram } from '@/sync/domains/local/services/inventory/store';
import { inventoryIdFromTarget, type ServiceRow } from '@/sync/domains/local/services/serviceRow';

import { isLocalServiceSupervisorControlled } from './localServiceEntryActions';
import type { SessionRunningProgramItem, SessionRunningProgramPreview } from './SessionRunningProgramsPill';

type PresentedBackgroundProgram = Pick<LocalServiceBackgroundProgram, 'id' | 'sessionId' | 'status' | 'label'>
    & Partial<Pick<LocalServiceBackgroundProgram, 'command' | 'pid' | 'uptimeMs' | 'uptimeStartedAt' | 'terminalId' | 'restartTerminalKey'>>
    & { ports: readonly Pick<SessionBackgroundProgramPortV1, 'inventoryId' | 'port'>[] };

export function readBackgroundProgramRestartTarget(program: Pick<SessionBackgroundProgramV1, 'sessionId' | 'terminalId' | 'restartTerminalKey'>) {
    const { sessionId, terminalId, restartTerminalKey } = program;
    if (!terminalId || !restartTerminalKey) return undefined;
    return { sessionId, terminalId, terminalKey: restartTerminalKey };
}

export function backgroundProgramStopTarget(program: Pick<SessionBackgroundProgramV1, 'id' | 'sessionId'>) {
    return { kind: 'background_program' as const, id: program.id, sessionId: program.sessionId };
}

export function toBackgroundProgramItem(program: PresentedBackgroundProgram): SessionRunningProgramItem {
    return {
        id: program.id,
        name: program.label,
        command: program.command,
        pid: program.pid,
        ...(program.uptimeStartedAt !== undefined ? { uptimeStartedAt: program.uptimeStartedAt }
            : program.uptimeMs !== undefined ? { uptimeMs: program.uptimeMs } : {}),
        status: program.status,
        ...(readBackgroundProgramRestartTarget(program) ? { canRestart: true } : {}),
        ports: [...new Set(program.ports?.map(binding => binding.port))],
    };
}

export function readProgramPreview(row: ServiceRow): SessionRunningProgramPreview | undefined {
    if (row.primaryAction?.kind !== 'open') return undefined;
    return { id: row.id, label: row.portLabel ?? row.title, target: row.primaryAction.openTarget };
}

/** `rows` folds each program into one. Every matched row shares its program's previews and lifecycle lead. */
export function projectBackgroundProgramOccurrences<Program extends PresentedBackgroundProgram>(
    programs: readonly Program[],
    rows: readonly ServiceRow[],
) {
    const byRowId = new Map<string, {
        program: Program;
        supervised: boolean;
        lead: boolean;
        previews: readonly SessionRunningProgramPreview[];
    }>();
    if (programs.length === 0) return { rows, byRowId, unmatched: programs };
    const byInventoryId = new Map<string, Program>();
    for (const program of programs) {
        for (const binding of program.ports) {
            if (binding.inventoryId) byInventoryId.set(binding.inventoryId, program);
        }
    }

    const programsByRowId = new Map<string, Program>();
    const representatives = new Map<string, { row: ServiceRow; supervised: boolean; previews: SessionRunningProgramPreview[] }>();
    for (const row of rows) {
        if (row.internal) continue;
        const inventoryId = inventoryIdFromTarget(row.target);
        const program = inventoryId ? byInventoryId.get(inventoryId) : undefined;
        if (!program) continue;
        programsByRowId.set(row.id, program);
        const existing = representatives.get(program.id);
        const supervised = isLocalServiceSupervisorControlled(row.target);
        const previews = existing?.previews ?? [];
        const preview = readProgramPreview(row);
        if (preview) previews.push(preview);
        if (!existing || (supervised && !existing.supervised)) {
            representatives.set(program.id, { row, supervised, previews });
        }
    }
    for (const [rowId, program] of programsByRowId) {
        const { row, supervised, previews } = representatives.get(program.id)!;
        byRowId.set(rowId, { program, supervised, lead: row.id === rowId, previews });
    }
    const unmatched = programs.filter(program => !representatives.has(program.id));
    const visibleRows = rows.flatMap(row => {
        const program = programsByRowId.get(row.id);
        if (!program) return [row];
        const representative = representatives.get(program.id)?.row;
        return representative?.id === row.id ? [representative] : [];
    });
    return { rows: visibleRows, byRowId, unmatched };
}
