import type { ProviderAccountUsageSnapshotV1 } from '@happier-dev/protocol/connect/account-usage-primitives';
import {
    hasProviderAccountUsageWitnessedReset,
    ProviderAccountUsageDerivationOperands,
    ProviderAccountUsageWindowGroups,
    resolveProviderAccountUsagePaceWindow,
} from '@happier-dev/protocol/connect/deriveProviderAccountUsagePace';

/**
 * The one moment the kit celebrates (lab `kitmotion` reset): a window the viewer had used up is read
 * again, in a later cycle, with room in it — while they were looking. It compares two consecutive
 * admitted readings of the same window and decides nothing about quota itself.
 */
export type UsageWindowReading = Readonly<{
    /** The window's own identity (account and meter). */
    key: string;
    snapshot: ProviderAccountUsageSnapshotV1;
    meterId: string;
    resetAtMs: number | null;
    /** 0–1 still available; null when the provider reported no comparable value. */
    remainingFraction: number | null;
}>;

/** Windows used up in `previous` that `next` shows in a later cycle with room again. A first read witnesses nothing. */
export function detectWitnessedResets<T extends UsageWindowReading>(
    previous: readonly UsageWindowReading[] | null,
    next: readonly T[],
    nowMs: number,
): readonly T[] {
    if (!previous) return [];
    const before = new Map(previous.map((entry) => [entry.key, entry]));
    const operands = new ProviderAccountUsageDerivationOperands();
    return next.filter((entry) => {
        const was = before.get(entry.key);
        return was !== undefined
            && was.remainingFraction !== null && was.remainingFraction <= 0
            && entry.remainingFraction !== null && entry.remainingFraction > 0
            && hasProviderAccountUsageWitnessedReset({
                previous: was.snapshot, current: entry.snapshot, meterId: entry.meterId, nowMs,
            }, operands);
    });
}

/**
 * Remembers the last reading seen while the app was being looked at. A reading taken while hidden
 * clears it, so returning to the app is a first read: a reset nobody watched is not replayed.
 * Each reset is reported once, however many bodies or renders observe it.
 */
export function createWitnessedResetWatch() {
    let previous: readonly UsageWindowReading[] | null = null;
    const reported = new ProviderAccountUsageWindowGroups<true>();
    return {
        observe<T extends UsageWindowReading>(next: readonly T[], viewed: boolean, nowMs: number): readonly T[] {
            if (!viewed) {
                previous = null;
                return [];
            }
            const witnessed = detectWitnessedResets(previous, next, nowMs).filter((entry) => {
                const window = resolveProviderAccountUsagePaceWindow(entry.snapshot, entry.meterId);
                if (!window || reported.find(entry.key, window.resetAtMs, window.windowDurationMs)) return false;
                reported.add(entry.key, window.resetAtMs, window.windowDurationMs, true);
                return true;
            });
            previous = next;
            return witnessed;
        },
    };
}

/** One watch for the app session: every mounted Capacity body shares what was already celebrated. */
export const usageWitnessedResetWatch = createWitnessedResetWatch();
