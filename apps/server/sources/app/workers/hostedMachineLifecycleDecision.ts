import type { RetentionV1 } from '@happier-dev/protocol/machines/managed/retentionV1';
import type { ManagedActivityPresenceV1 } from '@happier-dev/protocol/machines/managed/activityDecisionV1';

import type { StoredManagedMachine } from '@/app/machines/managed/managedRows';

export function observedRunningAt(row: Pick<StoredManagedMachine, 'observation'>): number {
    const observation = row.observation as { power?: unknown; observedAt?: unknown } | null;
    return observation?.power === 'running' && typeof observation.observedAt === 'number' ? observation.observedAt : 0;
}

export function readHostedMachineActivity(machine: Readonly<{
    managedActivityKind: string | null;
    managedActivityIdleSince: Date | null;
}>): ManagedActivityPresenceV1 | null {
    if (machine.managedActivityKind === 'idle' && machine.managedActivityIdleSince) {
        return { kind: 'idle', since: machine.managedActivityIdleSince.getTime() };
    }
    return machine.managedActivityKind === 'busy' || machine.managedActivityKind === 'unknown'
        ? { kind: machine.managedActivityKind } : null;
}

export function decideHostedMachineLifecycle(input: Readonly<{
    now: number;
    /** Creation, or the last wake: silence and quiet from before it say nothing about this start. */
    startedAt: number;
    /** When this Home began listening: nobody could be heard before it, so that silence isn't the computer's. */
    hearingSince: number;
    lastActiveAt: number | null;
    active: boolean;
    presenceTimeoutMs: number;
    retention: RetentionV1;
    activity: ManagedActivityPresenceV1 | null;
    automationRuns?: readonly Readonly<{ replyHandoffState: string | null }>[];
}>): Readonly<{ kind: 'retain'; nextAt?: number } | { kind: 'stop'; reason: 'deadline'; at: number }
    | { kind: 'stop' | 'delete'; reason: 'quiet' | 'silent' | 'never_connected' }> {
    const { retention, now } = input;
    if (retention.kind === 'until-delete') return { kind: 'retain' };
    if (retention.effect === 'stop' && input.automationRuns?.some(run => run.replyHandoffState === 'ready')) {
        return { kind: 'retain' };
    }
    if (retention.kind === 'deadline') {
        if (now < retention.at) return { kind: 'retain', nextAt: retention.at };
        return retention.effect === 'stop' ? { kind: 'stop', reason: 'deadline', at: retention.at } : { kind: 'delete', reason: 'quiet' };
    }

    const connected = input.active && input.lastActiveAt !== null
        && input.lastActiveAt + input.presenceTimeoutMs > now;
    if (!connected) {
        const nextAt = Math.max(input.lastActiveAt ?? 0, input.startedAt, input.hearingSince) + retention.afterMs + input.presenceTimeoutMs;
        return now >= nextAt
            ? { kind: retention.effect, reason: input.lastActiveAt === null ? 'never_connected' : 'silent' }
            : { kind: 'retain', nextAt };
    }
    if (input.activity?.kind !== 'idle') return { kind: 'retain',
        nextAt: input.lastActiveAt! + input.presenceTimeoutMs + retention.afterMs };
    const idleSince = Math.min(now, Math.max(input.startedAt, input.activity.since));
    const nextAt = idleSince + retention.afterMs;
    return now >= nextAt ? { kind: retention.effect, reason: 'quiet' } : { kind: 'retain', nextAt };
}
