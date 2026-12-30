import {
    MachineDoctorSnapshotActionResultV1Schema,
    sanitizeDoctorSnapshotUrls,
    type DoctorSnapshot,
} from '@happier-dev/protocol/diagnostics/doctorSnapshot';
import { MACHINE_DOCTOR_SNAPSHOT_ACTION_ID } from '@happier-dev/protocol/actions/specs/machineConnectionActionIdsV1';
import { RPC_ERROR_CODES } from '@happier-dev/protocol/rpc';
import { MACHINE_RPC_TIMEOUT_ERROR_CODE } from '@happier-dev/protocol/rpcErrors';

import { createDefaultActionExecutor } from '@/sync/ops/actions/defaultActionExecutor';
import { machineCollectLegacyDoctorDiagnostics } from '@/sync/ops/machines';
import { t } from '@/text';

import {
    buildMachineDoctorSnapshotCacheKey,
    readCachedMachineDoctorSnapshot,
    writeCachedMachineDoctorSnapshot,
    type CachedMachineDoctorSnapshot,
} from './machineDoctorSnapshotCache';

export type MachineDoctorSnapshotState =
    | { status: 'idle' }
    | { status: 'loading' }
    | { status: 'ready'; snapshot: DoctorSnapshot; cachedAt: number; source: 'rpc' | 'cache' }
    | { status: 'error'; detail: string };

export function isFreshMachineDoctorSnapshot(
    state: MachineDoctorSnapshotState | undefined,
): state is Extract<MachineDoctorSnapshotState, { status: 'ready' }> & { source: 'rpc' } {
    return state?.status === 'ready' && state.source === 'rpc';
}

export type ReadMachineDoctorSnapshotInput = Readonly<{
    serverId: string;
    machineId: string;
}>;

export type FetchMachineDoctorSnapshotInput = Readonly<{
    serverId: string;
    machineId: string;
    timeoutMs: number;
}>;

export type MachineDoctorSnapshotCollectionRef = Readonly<{
    serverId: string;
    machineId: string;
    key?: string;
}>;

export function buildMachineDoctorSnapshotCollectionKey(input: Readonly<{
    serverId: string;
    machineId: string;
}>): string {
    return `${input.serverId}__${input.machineId}`;
}

export function readMachineDoctorSnapshot(input: ReadMachineDoctorSnapshotInput): CachedMachineDoctorSnapshot | null {
    return readCachedMachineDoctorSnapshot(input);
}

function readCachedMachineDoctorSnapshotState(input: Readonly<{
    serverId: string;
    machineId: string;
}>): MachineDoctorSnapshotState | null {
    const cached = readMachineDoctorSnapshot(input);
    if (!cached) return null;
    return {
        status: 'ready',
        snapshot: cached.snapshot,
        cachedAt: cached.cachedAt,
        source: 'cache',
    };
}

export function seedMachineDoctorSnapshotState(machineRefs: readonly MachineDoctorSnapshotCollectionRef[]): Record<string, MachineDoctorSnapshotState> {
    const next: Record<string, MachineDoctorSnapshotState> = {};
    for (const machineRef of machineRefs) {
        const machineId = String(machineRef.machineId ?? '').trim();
        const serverId = String(machineRef.serverId ?? '').trim();
        if (!machineId || !serverId) continue;
        const cached = readMachineDoctorSnapshot({ serverId, machineId });
        if (!cached) continue;
        next[machineRef.key ?? buildMachineDoctorSnapshotCollectionKey({ serverId, machineId })] = {
            status: 'ready',
            snapshot: cached.snapshot,
            cachedAt: cached.cachedAt,
            source: 'cache',
        };
    }
    return next;
}

const inFlightSnapshots = new Map<string, Promise<MachineDoctorSnapshotState>>();

export function fetchMachineDoctorSnapshot(input: FetchMachineDoctorSnapshotInput): Promise<MachineDoctorSnapshotState> {
    const key = buildMachineDoctorSnapshotCacheKey(input);
    const existing = inFlightSnapshots.get(key);
    if (existing) return existing;
    // Navigation joins the current daemon read; settled results still use the
    // existing cache and explicit refresh path.
    const pending = collectMachineDoctorSnapshot(input).finally(() => { inFlightSnapshots.delete(key); });
    inFlightSnapshots.set(key, pending);
    return pending;
}

function isDoctorActionPredecessorFallbackCode(errorCode: string | undefined): boolean {
    return errorCode === RPC_ERROR_CODES.METHOD_NOT_FOUND
        || errorCode === 'method_not_found'
        || errorCode === 'rpc_method_not_available';
}

async function collectMachineDoctorSnapshot(input: FetchMachineDoctorSnapshotInput): Promise<MachineDoctorSnapshotState> {
    const deadline = Date.now() + input.timeoutMs;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), input.timeoutMs);
    let rawDoctorSnapshot: DoctorSnapshot | null = null;
    let failure: 'unavailable' | 'invalid' | 'timeout' = 'unavailable';
    try {
        const execution = await createDefaultActionExecutor().execute(
            MACHINE_DOCTOR_SNAPSHOT_ACTION_ID,
            { machineId: input.machineId, serverId: input.serverId },
            { surface: 'ui', serverId: input.serverId, signal: controller.signal },
        );
        if (execution.ok) {
            const parsed = MachineDoctorSnapshotActionResultV1Schema.safeParse(execution.result);
            if (parsed.success) rawDoctorSnapshot = parsed.data.doctorSnapshot ?? null;
            else failure = 'invalid';
        } else if (execution.errorCode === 'invalid_action_output') {
            failure = 'invalid';
        } else if (execution.errorCode === MACHINE_RPC_TIMEOUT_ERROR_CODE) {
            failure = 'timeout';
        } else if (isDoctorActionPredecessorFallbackCode(execution.errorCode)) {
            const remainingMs = deadline - Date.now();
            if (!controller.signal.aborted && remainingMs > 0) {
                const legacy = await machineCollectLegacyDoctorDiagnostics(input.machineId, {
                    timeoutMs: remainingMs,
                    serverId: input.serverId,
                    signal: controller.signal,
                });
                if (legacy.status === 'ready') rawDoctorSnapshot = legacy.snapshot;
                else failure = legacy.status;
            } else {
                failure = 'timeout';
            }
        }
    } catch {
        rawDoctorSnapshot = null;
    } finally {
        clearTimeout(timer);
    }
    if (!rawDoctorSnapshot) {
        const cachedState = readCachedMachineDoctorSnapshotState(input);
        if (cachedState) return cachedState;
        const messageKey = controller.signal.aborted || failure === 'timeout' ? 'errors.connectionTimeout'
            : failure === 'invalid' ? 'errors.invalidFormat' : 'common.unavailable';
        return { status: 'error', detail: t(messageKey) };
    }
    const snapshot = sanitizeDoctorSnapshotUrls(rawDoctorSnapshot);
    const cachedAt = Date.now();
    writeCachedMachineDoctorSnapshot({
        serverId: input.serverId,
        machineId: input.machineId,
        cachedAt,
        snapshot,
    });

    return {
        status: 'ready',
        snapshot,
        cachedAt,
        source: 'rpc',
    };
}
