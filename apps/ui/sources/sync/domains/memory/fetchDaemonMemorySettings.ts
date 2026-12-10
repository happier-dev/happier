import { DEFAULT_MEMORY_SETTINGS, MemorySettingsV1Schema, type MemorySettingsV1 } from '@happier-dev/protocol/memory/memorySettings';
import { isRpcMethodNotFoundError } from '@happier-dev/protocol/rpcErrors';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';

import { createMachineRpcReadAdmission } from '@/sync/runtime/orchestration/serverScopedRpc/machineRpcReadAdmission';
import { machineRpcWithServerScope } from '@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc';

export type DaemonMemorySettingsFetchResult = Readonly<
    | {
        supported: true;
        settings: MemorySettingsV1;
    }
    | {
        supported: false;
        settings: MemorySettingsV1;
    }
>;

export async function fetchDaemonMemorySettings(args: Readonly<{
    serverId: string | null | undefined;
    machineId: string | null | undefined;
    accountId?: string;
    signal?: AbortSignal;
}>): Promise<DaemonMemorySettingsFetchResult> {
    const serverId = typeof args.serverId === 'string' ? args.serverId.trim() : '';
    const machineId = typeof args.machineId === 'string' ? args.machineId.trim() : '';
    if (!serverId || !machineId) {
        return {
            supported: false,
            settings: DEFAULT_MEMORY_SETTINGS,
        };
    }

    try {
        const raw = await machineRpcWithServerScope<unknown, unknown>({
            machineId,
            serverId,
            ...(args.accountId ? { accountId: args.accountId, preferScoped: true } : {}),
            ...(args.signal ? { signal: args.signal } : {}),
            method: RPC_METHODS.DAEMON_MEMORY_SETTINGS_GET,
            payload: {},
            readAdmission: createMachineRpcReadAdmission([
                RPC_METHODS.DAEMON_MEMORY_SETTINGS_GET,
            ]),
        });
        return {
            supported: true,
            settings: MemorySettingsV1Schema.parse(raw),
        };
    } catch (error) {
        if (isRpcMethodNotFoundError(error)) {
            return {
                supported: false,
                settings: DEFAULT_MEMORY_SETTINGS,
            };
        }
        throw error;
    }
}

export async function writeDaemonMemorySettings(args: Readonly<{
    serverId: string | null | undefined;
    machineId: string | null | undefined;
    settings: MemorySettingsV1;
    signal?: AbortSignal;
}>): Promise<DaemonMemorySettingsFetchResult> {
    const serverId = typeof args.serverId === 'string' ? args.serverId.trim() : '';
    const machineId = typeof args.machineId === 'string' ? args.machineId.trim() : '';
    if (!serverId || !machineId) {
        return {
            supported: false,
            settings: DEFAULT_MEMORY_SETTINGS,
        };
    }

    try {
        const raw = await machineRpcWithServerScope<unknown, unknown>({
            machineId,
            serverId,
            method: RPC_METHODS.DAEMON_MEMORY_SETTINGS_SET,
            payload: args.settings,
            signal: args.signal,
        });
        return {
            supported: true,
            settings: MemorySettingsV1Schema.parse(raw),
        };
    } catch (error) {
        if (isRpcMethodNotFoundError(error)) {
            return {
                supported: false,
                settings: DEFAULT_MEMORY_SETTINGS,
            };
        }
        throw error;
    }
}
