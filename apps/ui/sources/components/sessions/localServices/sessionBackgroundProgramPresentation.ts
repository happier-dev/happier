import type { SessionBackgroundProgramV1 } from '@happier-dev/protocol/local/services/inventory/v1';

import type { LocalServiceBackgroundProgram } from '@/sync/domains/local/services/inventory/store';
import { inventoryIdFromTarget, type ServiceRow } from '@/sync/domains/local/services/serviceRow';

import { isLocalServiceSupervisorControlled } from './localServiceEntryActions';
import type { SessionRunningProgramItem } from './SessionRunningProgramsPill';

export function readBackgroundProgramRestartTarget(program: SessionBackgroundProgramV1) {
    const { sessionId, terminalId, restartTerminalKey } = program;
    if (!terminalId || !restartTerminalKey) return undefined;
    return { sessionId, terminalId, terminalKey: restartTerminalKey };
}

export function backgroundProgramStopTarget(program: SessionBackgroundProgramV1) {
    return { kind: 'background_program' as const, id: program.id, sessionId: program.sessionId };
}

export function toBackgroundProgramItem(program: LocalServiceBackgroundProgram): SessionRunningProgramItem {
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

/** `rows` folds each program into one; `byRowId` keeps every port's row, and only its `lead` carries Restart and Stop. */
export function projectBackgroundProgramOccurrences(
    programs: readonly LocalServiceBackgroundProgram[],
    rows: readonly ServiceRow[],
) {
    const byRowId = new Map<string, { program: LocalServiceBackgroundProgram; supervised: boolean; lead: boolean }>();
    if (programs.length === 0) return { rows, byRowId, unmatched: programs };
    const byInventoryId = new Map<string, LocalServiceBackgroundProgram>();
    for (const program of programs) {
        for (const binding of program.ports) {
            if (binding.inventoryId) byInventoryId.set(binding.inventoryId, program);
        }
    }

    const programsByRowId = new Map<string, LocalServiceBackgroundProgram>();
    const representatives = new Map<string, { row: ServiceRow; supervised: boolean }>();
    for (const row of rows) {
        if (row.internal) continue;
        const inventoryId = inventoryIdFromTarget(row.target);
        const program = inventoryId ? byInventoryId.get(inventoryId) : undefined;
        if (!program) continue;
        programsByRowId.set(row.id, program);
        const existing = representatives.get(program.id);
        const supervised = isLocalServiceSupervisorControlled(row.target);
        const selected = !existing || (supervised && !existing.supervised) ? { row, supervised } : existing;
        const alternate = selected === existing ? row : existing?.row;
        const open = selected.row.primaryAction?.kind === 'open' ? selected.row.primaryAction : alternate?.primaryAction;
        representatives.set(program.id, open?.kind === 'open' && open !== selected.row.primaryAction
            ? { ...selected, row: { ...selected.row, primaryAction: open } } : selected);
    }
    for (const [rowId, program] of programsByRowId) {
        const { row, supervised } = representatives.get(program.id)!;
        byRowId.set(rowId, { program, supervised, lead: row.id === rowId });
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
