import { describe, expect, it } from 'vitest';
import { decideHostedMachineLifecycle } from './hostedMachineLifecycleDecision';

const minute = 60_000;
const startedAt = 1_000_000;
const retention = { kind: 'unused', afterMs: 5 * minute, effect: 'stop' } as const;

describe('hosted Machine lifecycle decision', () => {
    it.each([
        { active: true, lastActiveAt: startedAt + 9 * minute, reason: 'quiet' },
        { active: false, lastActiveAt: startedAt + minute, reason: 'silent' },
        { active: false, lastActiveAt: null, reason: 'never_connected' },
    ] as const)('retains a ready reply on a $reason guest, then allows idle stop after settlement', guest => {
        const automationRuns: { replyHandoffState: string | null }[] = [
            { replyHandoffState: 'accepted' }, { replyHandoffState: 'ready' },
        ];
        const input = { startedAt, hearingSince: startedAt, now: startedAt + 9 * minute,
            active: guest.active, lastActiveAt: guest.lastActiveAt,
            presenceTimeoutMs: minute, retention,
            activity: { kind: 'idle', since: startedAt } as const, automationRuns };

        expect(decideHostedMachineLifecycle(input).kind).toBe('retain');
        for (const settledState of ['accepted', 'none', 'suppressed', 'blocked', null]) {
            automationRuns[1].replyHandoffState = settledState;
            expect(decideHostedMachineLifecycle(input)).toEqual({ kind: 'stop', reason: guest.reason });
        }
        automationRuns.length = 0;
        expect(decideHostedMachineLifecycle(input)).toEqual({ kind: 'stop', reason: guest.reason });
    });

    it('retains a working guest, then stops only after its confirmed quiet window', () => {
        const base = { startedAt, hearingSince: startedAt,
            active: true, presenceTimeoutMs: minute, retention };
        expect(decideHostedMachineLifecycle({ ...base, lastActiveAt: startedAt + 6 * minute, now: startedAt + 6 * minute,
            activity: { kind: 'busy' } })).toEqual({ kind: 'retain', nextAt: startedAt + 12 * minute });
        expect(decideHostedMachineLifecycle({ ...base, lastActiveAt: startedAt + 8 * minute, now: startedAt + 8 * minute,
            activity: { kind: 'idle', since: startedAt + 4 * minute } })).toEqual({ kind: 'retain', nextAt: startedAt + 9 * minute });
        expect(decideHostedMachineLifecycle({ ...base, lastActiveAt: startedAt + 9 * minute, now: startedAt + 9 * minute,
            activity: { kind: 'idle', since: startedAt + 4 * minute } })).toEqual({ kind: 'stop', reason: 'quiet' });
    });

    it('stops a silent or never-connected guest after the quiet window and presence grace', () => {
        const base = { startedAt, hearingSince: startedAt, active: false, presenceTimeoutMs: minute, retention,
            activity: { kind: 'busy' } as const };
        expect(decideHostedMachineLifecycle({ ...base, lastActiveAt: startedAt + minute,
            now: startedAt + 6 * minute })).toEqual({ kind: 'retain', nextAt: startedAt + 7 * minute });
        expect(decideHostedMachineLifecycle({ ...base, lastActiveAt: startedAt + minute,
            now: startedAt + 7 * minute })).toEqual({ kind: 'stop', reason: 'silent' });
        expect(decideHostedMachineLifecycle({ ...base, lastActiveAt: null,
            now: startedAt + 6 * minute })).toEqual({ kind: 'stop', reason: 'never_connected' });
    });

    it('gives a woken guest its whole quiet window before the earlier silence or quiet can stop it', () => {
        const wokenAt = startedAt + 60 * minute;
        const base = { startedAt: wokenAt, hearingSince: startedAt, lastActiveAt: startedAt + minute, presenceTimeoutMs: minute, retention,
            activity: { kind: 'idle', since: startedAt } as const, now: wokenAt + minute };
        expect(decideHostedMachineLifecycle({ ...base, active: false })).toEqual({ kind: 'retain', nextAt: wokenAt + 6 * minute });
        expect(decideHostedMachineLifecycle({ ...base, active: true, lastActiveAt: wokenAt + minute }))
            .toEqual({ kind: 'retain', nextAt: wokenAt + 5 * minute });
    });

    it('gives a guest its whole window to come back after the Home itself was away', () => {
        const homeBackAt = startedAt + 120 * minute;
        const base = { startedAt, hearingSince: homeBackAt, active: true, presenceTimeoutMs: minute, retention,
            activity: { kind: 'busy' } as const };
        for (const lastActiveAt of [startedAt + minute, null]) {
            expect(decideHostedMachineLifecycle({ ...base, lastActiveAt, now: homeBackAt + minute }))
                .toEqual({ kind: 'retain', nextAt: homeBackAt + 6 * minute });
        }
        expect(decideHostedMachineLifecycle({ ...base, lastActiveAt: startedAt + minute, now: homeBackAt + 6 * minute }))
            .toEqual({ kind: 'stop', reason: 'silent' });
        // A guest that is back and says it was idle all along needs no second window.
        expect(decideHostedMachineLifecycle({ ...base, lastActiveAt: homeBackAt + minute, now: homeBackAt + minute,
            activity: { kind: 'idle', since: startedAt + minute } })).toEqual({ kind: 'stop', reason: 'quiet' });
    });

    it('keeps persistent and still-connected unknown guests available', () => {
        const base = { startedAt, hearingSince: startedAt, lastActiveAt: startedAt + 8 * minute,
            active: true, presenceTimeoutMs: minute, now: startedAt + 8 * minute };
        expect(decideHostedMachineLifecycle({ ...base, retention,
            activity: { kind: 'unknown' } })).toEqual({ kind: 'retain', nextAt: startedAt + 14 * minute });
        expect(decideHostedMachineLifecycle({ ...base, retention: { kind: 'until-delete' },
            activity: { kind: 'idle', since: startedAt } })).toEqual({ kind: 'retain' });
    });
});
