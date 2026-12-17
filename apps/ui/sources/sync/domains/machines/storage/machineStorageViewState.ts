import { z } from 'zod/mini';

import {
    createPersistentUiState, UiStatePersistenceError, usePersistentUiStateValue,
} from '@/sync/domains/state/persistentUiState';

const ShapeSchema = z.enum(['list', 'map', 'rings']);
const SortBySchema = z.enum(['name', 'size', 'items', 'changed', 'since']);
const SortDirectionSchema = z.enum(['asc', 'desc']);
const SortSchema = z.strictObject({ by: SortBySchema, direction: SortDirectionSchema });

export const MACHINE_STORAGE_VIEW_DEFAULT = { shape: 'list', sort: { by: 'size', direction: 'desc' } } as const;

const MachineStorageViewSchema = z.object({
    shape: z.catch(ShapeSchema, 'list'),
    sort: z.catch(z.object({ by: z.catch(SortBySchema, 'size'), direction: z.catch(SortDirectionSchema, 'desc') }), MACHINE_STORAGE_VIEW_DEFAULT.sort),
});
const LegacyMachineStorageViewMapSchema = z.record(z.string(), MachineStorageViewSchema);
export const retainedMachineStorageViewKey = 'machineStorageViewV1';
const viewState = createPersistentUiState('machine-storage-view-v1',
    value => MachineStorageViewSchema.safeParse(value).data ?? MACHINE_STORAGE_VIEW_DEFAULT, { syncWebKeys: true });

/** The persisted identity is Home + NUL + Machine, including for equal IDs on different Homes. */
export const MachineStorageViewSettingKeySchema = z.string().check(z.regex(/^[^\u0000]+\u0000[^\u0000]+$/u));
export const MachineStorageViewSettingChangeSchema = z.strictObject({
    shape: z.optional(ShapeSchema),
    sort: z.optional(SortSchema),
}).check(z.refine(value => value.shape !== undefined || value.sort !== undefined));
export type MachineStorageViewSettingChange = z.infer<typeof MachineStorageViewSettingChangeSchema>;

export function machineStorageViewKey(serverId: string, machineId: string): string {
    return `${serverId}\u0000${machineId}`;
}

function encodeDeviceKey(key: string): string {
    // MMKV web reserves backslashes. Encode the escaped JSON string content,
    // leaving a Home-and-separator prefix usable for qualified retirement.
    return encodeURIComponent(JSON.stringify(key).slice(1, -1));
}

export function readMachineStorageViewSetting(key: string) {
    return viewState.read(encodeDeviceKey(key)) ?? MACHINE_STORAGE_VIEW_DEFAULT;
}

export function useStoredMachineStorageView(key: string) {
    return usePersistentUiStateValue(viewState, encodeDeviceKey(key)) ?? MACHINE_STORAGE_VIEW_DEFAULT;
}

export function writeMachineStorageViewSetting(key: string, change: MachineStorageViewSettingChange): void {
    const deviceKey = encodeDeviceKey(key);
    viewState.set(deviceKey, { ...(viewState.readStrict(deviceKey) ?? MACHINE_STORAGE_VIEW_DEFAULT), ...change });
}

function removeMachineStorageView(key: string): void {
    try { viewState.remove(key); }
    catch (error) {
        if (!(error instanceof UiStatePersistenceError)) throw error;
        console.warn('[ui-state] Retired Machine storage view could not be removed.');
    }
}

export function retireMachineStorageView(serverId: string, machineId: string): void {
    removeMachineStorageView(encodeDeviceKey(machineStorageViewKey(serverId, machineId)));
}

export function retireHomeMachineStorageViews(serverIds: ReadonlySet<string>): void {
    if (serverIds.size === 0) return;
    const prefixes = [...serverIds].map(serverId => encodeDeviceKey(machineStorageViewKey(serverId, '')));
    for (const key of Object.keys(viewState.readAll())) {
        if (prefixes.some(prefix => key.startsWith(prefix))) removeMachineStorageView(key);
    }
}

export function migrateMachineStorageViewFromSettings(input: unknown): unknown {
    if (!input || typeof input !== 'object' || Array.isArray(input) || !Object.hasOwn(input, retainedMachineStorageViewKey)) return input;
    const { [retainedMachineStorageViewKey]: machineStorageViewV1, ...remaining } = input as Record<string, unknown>;
    const legacy = LegacyMachineStorageViewMapSchema.safeParse(machineStorageViewV1);
    if (legacy.success) {
        for (const [key, value] of Object.entries(legacy.data)) {
            const deviceKey = encodeDeviceKey(key);
            if (MachineStorageViewSettingKeySchema.safeParse(key).success
                && viewState.readStrict(deviceKey, MachineStorageViewSchema.parse) === undefined) viewState.set(deviceKey, value);
        }
    }
    return remaining;
}
