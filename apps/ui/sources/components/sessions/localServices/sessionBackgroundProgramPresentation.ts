import type { SessionBackgroundProgramV1 } from '@happier-dev/protocol/local/services/inventory/v1';

import { inventoryIdFromTarget, type ServiceRow } from '@/sync/domains/local/services/serviceRow';

import type { SessionRunningProgramItem } from './SessionRunningProgramsPill';

export function toBackgroundProgramItem(program: SessionBackgroundProgramV1): SessionRunningProgramItem {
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

export function matchBackgroundProgramsToInventoryRows(
    programs: readonly SessionBackgroundProgramV1[],
    rows: readonly ServiceRow[],
) {
    const byInventoryId = new Map<string, SessionBackgroundProgramV1>();
    for (const program of programs) {
        for (const binding of program.ports) {
            if (binding.inventoryId) byInventoryId.set(binding.inventoryId, program);
        }
    }

    const byRowId = new Map<string, SessionBackgroundProgramV1>();
    for (const row of rows) {
        const inventoryId = inventoryIdFromTarget(row.target);
        const program = inventoryId ? byInventoryId.get(inventoryId) : undefined;
        if (program) byRowId.set(row.id, program);
    }
    return byRowId;
}
