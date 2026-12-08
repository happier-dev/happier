import { describe, expect, it } from 'vitest';
import { decideHostedMachineLifecycle } from './hostedMachineLifecycleDecision';

const minute = 60_000;
const startedAt = 1_000_000;
const retention = { kind: 'unused', afterMs: 5 * minute, effect: 'stop' } as const;

describe('hosted Machine lifecycle decision', () => {
    it('retains a working guest, then stops only after its confirmed quiet window', () => {
        const base = { createdAt: startedAt,
            active: true, presenceTimeoutMs: minute, retention };
        expect(decideHostedMachineLifecycle({ ...base, lastActiveAt: startedAt + 6 * minute, now: startedAt + 6 * minute,
            activity: { kind: 'busy' } })).toEqual({ kind: 'retain', nextAt: startedAt + 12 * minute });
        expect(decideHostedMachineLifecycle({ ...base, lastActiveAt: startedAt + 8 * minute, now: startedAt + 8 * minute,
            activity: { kind: 'idle', since: startedAt + 4 * minute } })).toEqual({ kind: 'retain', nextAt: startedAt + 9 * minute });
        expect(decideHostedMachineLifecycle({ ...base, lastActiveAt: startedAt + 9 * minute, now: startedAt + 9 * minute,
            activity: { kind: 'idle', since: startedAt + 4 * minute } })).toEqual({ kind: 'stop', reason: 'quiet' });
    });

    it('stops a silent or never-connected guest after the quiet window and presence grace', () => {
        const base = { createdAt: startedAt, active: false, presenceTimeoutMs: minute, retention,
            activity: { kind: 'busy' } as const };
        expect(decideHostedMachineLifecycle({ ...base, lastActiveAt: startedAt + minute,
            now: startedAt + 6 * minute })).toEqual({ kind: 'retain', nextAt: startedAt + 7 * minute });
        expect(decideHostedMachineLifecycle({ ...base, lastActiveAt: startedAt + minute,
            now: startedAt + 7 * minute })).toEqual({ kind: 'stop', reason: 'silent' });
        expect(decideHostedMachineLifecycle({ ...base, lastActiveAt: null,
            now: startedAt + 6 * minute })).toEqual({ kind: 'stop', reason: 'never_connected' });
    });

    it('keeps persistent and still-connected unknown guests available', () => {
        const base = { createdAt: startedAt, lastActiveAt: startedAt + 8 * minute,
            active: true, presenceTimeoutMs: minute, now: startedAt + 8 * minute };
        expect(decideHostedMachineLifecycle({ ...base, retention,
            activity: { kind: 'unknown' } })).toEqual({ kind: 'retain', nextAt: startedAt + 14 * minute });
        expect(decideHostedMachineLifecycle({ ...base, retention: { kind: 'until-delete' },
            activity: { kind: 'idle', since: startedAt } })).toEqual({ kind: 'retain' });
    });
});
