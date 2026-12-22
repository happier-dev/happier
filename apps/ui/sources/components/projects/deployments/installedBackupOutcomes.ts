import type { DeploymentEnvironmentHeaderV1 } from '@happier-dev/protocol/deployments/deploymentHeadersV1';
import {
    classifyInstalledBackupOutcomesRowV1,
    installedBackupOutcomesKvKeyV1,
    type InstalledBackupOutcomesRowReadV1,
    type InstalledBackupOutcomesSlotsV1,
} from '@happier-dev/protocol/deployments/installedBackupOutcomesV1';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { retainDeep } from '@/sync/domains/state/structuralSharing';
import type { KvKeyChange } from '@/sync/engine/socket/kvUpdateDispatcher';

export type InstalledBackupOutcomeTarget = Readonly<{
    serverId: string;
    environmentId: string;
    owner: DeploymentEnvironmentHeaderV1['owner'];
}>;

export type InstalledBackupOutcomeRefusalReason =
    | 'team_owned_environment'
    | 'foreign_environment_owner'
    | 'home_mismatch';

export type InstalledBackupOutcomeReadState =
    | Readonly<{ status: 'loading' }>
    | Readonly<{ status: 'ready'; slots: InstalledBackupOutcomesSlotsV1 }>
    | Readonly<{ status: 'unavailable'; code: string; lastKnown?: InstalledBackupOutcomesSlotsV1 }>
    | Readonly<{ status: 'refused'; reason: InstalledBackupOutcomeRefusalReason }>;

export type InstalledBackupOutcomesPageRead = Readonly<{
    byEnvironmentId: ReadonlyMap<string, InstalledBackupOutcomeReadState>;
    pending: boolean;
    refreshError?: Readonly<{ code: string }>;
}>;

export const EMPTY_INSTALLED_BACKUP_SLOTS: InstalledBackupOutcomesSlotsV1 = Object.freeze({});
export const EMPTY_INSTALLED_BACKUP_OUTCOMES_PAGE: InstalledBackupOutcomesPageRead = Object.freeze({
    byEnvironmentId: new Map<string, InstalledBackupOutcomeReadState>(),
    pending: false,
});

export const LOADING_INSTALLED_BACKUP_OUTCOME_STATE: InstalledBackupOutcomeReadState = Object.freeze({ status: 'loading' });

/** Canonical P45 owner-eligibility gate: decided before any Account KV read or exposure. */
export function evaluateInstalledBackupOutcomeOwnerEligibility(
    scope: ServerAccountScope,
    target: InstalledBackupOutcomeTarget,
): Readonly<{ eligible: true; kvKey: string }> | Readonly<{ eligible: false; reason: InstalledBackupOutcomeRefusalReason }> {
    if (!areServerProfileIdentifiersEquivalent(target.serverId, scope.serverId)) {
        return { eligible: false, reason: 'home_mismatch' };
    }
    if (target.owner.kind !== 'account') {
        return { eligible: false, reason: 'team_owned_environment' };
    }
    if (target.owner.accountId !== scope.accountId) {
        return { eligible: false, reason: 'foreign_environment_owner' };
    }
    return {
        eligible: true,
        kvKey: installedBackupOutcomesKvKeyV1(target.serverId, target.environmentId),
    };
}

/** Classifies a raw opened KV row for a target, separating absent from invalid/mismatched nonempty rows. */
export function classifyInstalledBackupOutcomesRowForTarget(
    value: unknown,
    target: Readonly<{ serverId: string; environmentId: string }>,
): InstalledBackupOutcomesRowReadV1 {
    return classifyInstalledBackupOutcomesRowV1(value, target, areServerProfileIdentifiersEquivalent);
}

function readErrorCode(error: unknown): string {
    return error && typeof error === 'object' && 'code' in error && typeof error.code === 'string'
        ? error.code : 'installed_backup_outcomes_unavailable';
}

type EligibleEntry = {
    environmentId: string;
    serverId: string;
    kvKey: string;
    loaded: boolean;
    slots?: InstalledBackupOutcomesSlotsV1;
    errorCode?: string;
};

/**
 * Page-scoped batch observer for retained installed backup outcomes.
 * Reads only exact eligible Account KV keys (zero prefix scan), separates genuinely absent rows
 * from invalid/mismatched nonempty rows, applies push invalidation per changed key, preserves
 * lastKnown on refresh failure, and withdraws demand on dispose.
 */
export function observeInstalledBackupOutcomes(input: Readonly<{
    scope: ServerAccountScope;
    targets: readonly InstalledBackupOutcomeTarget[];
    signal: AbortSignal;
    readBatch(keys: readonly string[], signal: AbortSignal): Promise<ReadonlyMap<string, InstalledBackupOutcomesRowReadV1>>;
    subscribeInvalidation(listener: (changes: readonly KvKeyChange[]) => void): () => void;
    publish(snapshot: InstalledBackupOutcomesPageRead): void;
}>) {
    const eligibleByKey = new Map<string, EligibleEntry>();
    const refusedByEnv = new Map<string, InstalledBackupOutcomeRefusalReason>();
    const targetOrder: string[] = [];
    const dirtyKeys = new Set<string>();
    let running = false;
    let disposed = false;
    let disposeInvalidation: (() => void) | null = null;
    let published: InstalledBackupOutcomesPageRead | null = null;

    const buildSnapshot = (): InstalledBackupOutcomesPageRead => {
        const byEnvironmentId = new Map<string, InstalledBackupOutcomeReadState>();
        let pending = false;
        let refreshErrorCode: string | undefined;
        const eligibleByEnv = new Map<string, EligibleEntry>();
        for (const entry of eligibleByKey.values()) eligibleByEnv.set(entry.environmentId, entry);

        for (const envId of targetOrder) {
            const refused = refusedByEnv.get(envId);
            if (refused) {
                byEnvironmentId.set(envId, { status: 'refused', reason: refused });
                continue;
            }
            const entry = eligibleByEnv.get(envId);
            if (!entry) continue;
            if (entry.errorCode) {
                refreshErrorCode ??= entry.errorCode;
                byEnvironmentId.set(envId, entry.slots !== undefined
                    ? { status: 'unavailable', code: entry.errorCode, lastKnown: entry.slots }
                    : { status: 'unavailable', code: entry.errorCode });
            } else if (!entry.loaded) {
                pending = true;
                byEnvironmentId.set(envId, LOADING_INSTALLED_BACKUP_OUTCOME_STATE);
            } else {
                byEnvironmentId.set(envId, { status: 'ready', slots: entry.slots ?? EMPTY_INSTALLED_BACKUP_SLOTS });
            }
        }
        return {
            byEnvironmentId,
            pending,
            ...(refreshErrorCode ? { refreshError: { code: refreshErrorCode } } : {}),
        };
    };

    const emit = () => {
        if (disposed || input.signal.aborted) return;
        const next = buildSnapshot();
        if (published && published.pending === next.pending
            && published.refreshError?.code === next.refreshError?.code
            && published.byEnvironmentId.size === next.byEnvironmentId.size
            && [...next.byEnvironmentId].every(([envId, state]) =>
                retainDeep(published!.byEnvironmentId.get(envId), state) === published!.byEnvironmentId.get(envId))) {
            return;
        }
        published = next;
        input.publish(next);
    };

    const refresh = async (keys: Iterable<string>) => {
        for (const key of keys) {
            if (eligibleByKey.has(key)) dirtyKeys.add(key);
        }
        if (running || disposed || input.signal.aborted) return;
        running = true;
        try {
            while (dirtyKeys.size > 0 && !disposed && !input.signal.aborted) {
                const batchEntries = [...dirtyKeys].flatMap(key => {
                    const entry = eligibleByKey.get(key);
                    return entry ? [[key, entry] as const] : [];
                });
                dirtyKeys.clear();
                if (batchEntries.length === 0) break;
                try {
                    const batchResult = await input.readBatch(batchEntries.map(([key]) => key), input.signal);
                    if (disposed || input.signal.aborted) return;
                    for (const [key, entry] of batchEntries) {
                        if (eligibleByKey.get(key) !== entry) continue;
                        const rowRead = batchResult.get(key) ?? { kind: 'absent' as const };
                        if (rowRead.kind === 'invalid') {
                            entry.errorCode = rowRead.code;
                            continue;
                        }
                        if (rowRead.kind === 'record') {
                            if (rowRead.record.environmentId !== entry.environmentId
                                || !areServerProfileIdentifiersEquivalent(rowRead.record.serverId, entry.serverId)) {
                                entry.errorCode = 'backup_outcomes_target_mismatch';
                                continue;
                            }
                            entry.slots = retainDeep(entry.slots, rowRead.record.slots);
                            entry.loaded = true;
                            entry.errorCode = undefined;
                            continue;
                        }
                        // Genuinely absent or tombstoned key -> ready empty.
                        entry.slots = EMPTY_INSTALLED_BACKUP_SLOTS;
                        entry.loaded = true;
                        entry.errorCode = undefined;
                    }
                    emit();
                } catch (error) {
                    if (disposed || input.signal.aborted) return;
                    const code = readErrorCode(error);
                    for (const [key, entry] of batchEntries) {
                        if (eligibleByKey.get(key) !== entry) continue;
                        entry.errorCode = code;
                    }
                    emit();
                }
            }
        } finally {
            running = false;
        }
    };

    const syncSubscription = () => {
        if (eligibleByKey.size === 0 || disposed || input.signal.aborted) {
            disposeInvalidation?.();
            disposeInvalidation = null;
            return;
        }
        if (disposeInvalidation) return;
        disposeInvalidation = input.subscribeInvalidation(changes => {
            if (disposed || input.signal.aborted) return;
            if (changes.some(change => change.key === null)) {
                void refresh(eligibleByKey.keys());
                return;
            }
            const changed: string[] = [];
            for (const change of changes) {
                if (change.key !== null && eligibleByKey.has(change.key)) changed.push(change.key);
            }
            if (changed.length > 0) void refresh(changed);
        });
    };

    const setTargets = (targets: readonly InstalledBackupOutcomeTarget[]) => {
        if (disposed || input.signal.aborted) return;
        targetOrder.length = 0;
        refusedByEnv.clear();
        const nextEligibleKeys = new Set<string>();
        const addedKeys: string[] = [];

        for (const target of targets) {
            if (targetOrder.includes(target.environmentId)) continue;
            targetOrder.push(target.environmentId);
            const verdict = evaluateInstalledBackupOutcomeOwnerEligibility(input.scope, target);
            if (!verdict.eligible) {
                refusedByEnv.set(target.environmentId, verdict.reason);
                continue;
            }
            nextEligibleKeys.add(verdict.kvKey);
            if (!eligibleByKey.has(verdict.kvKey)) {
                eligibleByKey.set(verdict.kvKey, {
                    environmentId: target.environmentId,
                    serverId: target.serverId,
                    kvKey: verdict.kvKey,
                    loaded: false,
                });
                addedKeys.push(verdict.kvKey);
            }
        }

        for (const key of [...eligibleByKey.keys()]) {
            if (!nextEligibleKeys.has(key)) {
                eligibleByKey.delete(key);
                dirtyKeys.delete(key);
            }
        }

        syncSubscription();
        emit();
        if (addedKeys.length > 0) void refresh(addedKeys);
    };

    const dispose = () => {
        if (disposed) return;
        disposed = true;
        disposeInvalidation?.();
        disposeInvalidation = null;
        eligibleByKey.clear();
        refusedByEnv.clear();
        dirtyKeys.clear();
        targetOrder.length = 0;
        input.signal.removeEventListener('abort', dispose);
    };

    input.signal.addEventListener('abort', dispose, { once: true });
    setTargets(input.targets);

    return {
        setTargets,
        retry() { void refresh(eligibleByKey.keys()); },
        dispose,
    };
}
