import { readServerConfig, type ServerConfigEnv } from '@happier-dev/protocol/serverConfig/serverConfigCodec';
import { SERVER_CONFIG } from '@happier-dev/protocol/serverConfig/registry';

import { log } from '@/utils/logging/log';

import { readHomeConfigFlag } from './homeConfigOverlay';
import { readHomeConfigSnapshot } from './homeSettings';
import { readRuntimeHomeBaseEnv } from './startupHomeEnv';
import type { HomeSettingsRecord } from './startupHomeSettingsRead';

/**
 * Authentication and socket-message diagnostic toggles share one refreshed Home snapshot.
 *
 * Every authenticated request and transcript message consults them without a Home read per event.
 * This server instance reads it once at startup and applies its own committed writes directly.
 * Another instance sees a change at its next restart or its own next Home settings write.
 * That lag is
 * acceptable only because this flag controls diagnostic logging, never authentication or access.
 * Before the first read (bare test apps) the deployment environment alone decides.
 *
 * Each update applies a committed record, keyed by the Home settings revision, so
 * concurrent writes on one instance converge on the latest commit regardless of completion order.
 */
const authEntry = SERVER_CONFIG.HAPPIER_AUTH_DECORATOR_DIAGNOSTIC_LOGS;
const socketEntry = SERVER_CONFIG.HAPPIER_SOCKET_MESSAGE_DIAGNOSTIC_LOGS;
let admitted: Readonly<{ revision: number; authEnabled: boolean; socketEnabled: boolean }> | null = null;

export function readAuthDiagnosticsLogsEnabled(): boolean {
    return admitted?.authEnabled ?? readServerConfig(process.env, authEntry);
}

export function readSocketMessageDiagnosticsLogsEnabled(): boolean {
    return admitted?.socketEnabled ?? readServerConfig(process.env, socketEntry);
}

export function applyCommittedDiagnosticsFlags(
    { revision, values }: HomeSettingsRecord,
    base: ServerConfigEnv = readRuntimeHomeBaseEnv() ?? process.env,
): void {
    if (admitted && revision < admitted.revision) return;
    admitted = {
        revision,
        authEnabled: readHomeConfigFlag(base, values, authEntry),
        socketEnabled: readHomeConfigFlag(base, values, socketEntry),
    };
}

/** Load the startup snapshot without opening secrets. Keep the previous value on failure. */
export async function refreshAuthDiagnosticsLogsFlag(): Promise<void> {
    try {
        const snapshot = await readHomeConfigSnapshot(process.env);
        applyCommittedDiagnosticsFlags(snapshot.record, snapshot.base);
    } catch (error) {
        log({ module: 'home-settings', level: 'warn' },
            `Diagnostics flags refresh failed; keeping the previous value (${error instanceof Error ? error.name : 'error'})`);
    }
}

/** A test that deletes the Home settings record starts again at revision 0. */
export function resetDiagnosticsFlagsForTests(): void {
    admitted = null;
}
