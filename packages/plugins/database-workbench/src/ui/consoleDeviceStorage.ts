import type { DatabaseDescriptorV1 } from '@happier-dev/plugin-sdk/database';
import { createCanonicalJsonSigningInput, PluginError } from '@happier-dev/plugin-sdk';
import { projectNativeJsonValueForTransport } from '@happier-dev/plugin-sdk/protocol';
import type { PluginUiHostApi } from '@happier-dev/plugin-sdk/ui';
import { emptyConsoleState, projectConsoleHistoryEntry, type ConsoleDeviceStorage, type ConsoleState } from './consoleState.js';

function readConsoleState(value: unknown): ConsoleState | null {
    if (value === null) return null;
    if (typeof value !== 'object' || Array.isArray(value)
        || !('sql' in value) || typeof value.sql !== 'string'
        || !('history' in value) || !Array.isArray(value.history)) {
        throw new TypeError('Stored database console draft has an invalid shape');
    }
    const history: unknown[] = value.history;
    return { sql: value.sql, history: history.map(entry => {
        if (typeof entry !== 'object' || entry === null || Array.isArray(entry)
            || !('sql' in entry) || typeof entry.sql !== 'string') {
            throw new TypeError('Stored database console history has an invalid shape');
        }
        const finishedAt = 'finishedAt' in entry && typeof entry.finishedAt === 'number'
            && Number.isFinite(new Date(entry.finishedAt).getTime()) ? entry.finishedAt : undefined;
        const rowCount = 'rowCount' in entry && typeof entry.rowCount === 'string'
            && /^\d+$/.test(entry.rowCount) ? entry.rowCount : undefined;
        const failed = 'failed' in entry && entry.failed === true ? true : undefined;
        return projectConsoleHistoryEntry({ sql: entry.sql, finishedAt, rowCount, failed });
    }) };
}

/** The host owns Home/Account/plugin scope; the descriptor adds Machine and database identity. */
export function createConsoleDeviceStorage(
    host: Pick<PluginUiHostApi, 'deviceState'>,
    descriptor: Pick<DatabaseDescriptorV1, 'target' | 'placement'>,
): ConsoleDeviceStorage {
    const key = createCanonicalJsonSigningInput(['database-console', descriptor.placement.machineId,
        projectNativeJsonValueForTransport(descriptor.target)]);
    return {
        async read() {
            const result = await host.deviceState({ operation: 'read', scope: 'plugin', key });
            if (result.status === 'unavailable') throw new Error(`Device draft storage unavailable: ${result.reason}`);
            return readConsoleState(result.value);
        },
        async write(edit) {
            const result = await host.deviceState({ operation: 'update', scope: 'plugin', key, initial: emptyConsoleState,
                set: { ...(edit.sql === undefined ? {} : { sql: edit.sql }), ...(edit.clearHistory ? { history: [] } : {}) },
                ...(!edit.clearHistory && edit.entries?.length ? {
                    append: { field: 'history', items: edit.entries.map(projectConsoleHistoryEntry) },
                } : {}),
            });
            if (result.status === 'unavailable') {
                throw new PluginError({ code: result.reason, message: `Device draft storage unavailable: ${result.reason}` });
            }
        },
    };
}
