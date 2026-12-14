import { describe, expect, it, vi } from 'vitest';

vi.mock('@/text', () => ({
    t: (key: string, params?: Record<string, unknown>) => params ? `${key}:${JSON.stringify(params)}` : key,
}));

import { describeSleepInhibition } from './sleepInhibitionText';

describe('sleep inhibition text', () => {
    it('distinguishes an indefinite daemon window from an explicit countdown', () => {
        expect(describeSleepInhibition({
            phase: 'indefinite',
            active: true,
            provider: 'caffeinate',
            expiresAtMs: null,
            remainingMs: null,
        })).toBe('machine.notifications.telemetrySleepIndefinite:{"provider":"caffeinate"}');

        expect(describeSleepInhibition({
            phase: 'active',
            active: true,
            provider: 'windows_execution_state',
            expiresAtMs: 3_610_000,
            remainingMs: 3_600_000,
        })).toBe('machine.notifications.telemetrySleepRemaining:{"provider":"windows_execution_state","minutes":60}');
    });

    it('rounds a partial minute up so a live window never shows zero minutes left', () => {
        expect(describeSleepInhibition({
            phase: 'active',
            active: true,
            provider: 'caffeinate',
            expiresAtMs: 31_000,
            remainingMs: 30_001,
        })).toBe('machine.notifications.telemetrySleepRemaining:{"provider":"caffeinate","minutes":1}');
    });

    it('shows the no-guarantee state after a window elapsed', () => {
        expect(describeSleepInhibition({
            phase: 'expired',
            active: true,
            provider: 'caffeinate',
            expiresAtMs: 3_610_000,
            remainingMs: 0,
        })).toBe('machine.notifications.telemetrySleepExpired');

        expect(describeSleepInhibition({
            phase: 'inactive',
            active: false,
            provider: 'none',
            expiresAtMs: null,
            remainingMs: null,
        })).toBe('machine.notifications.telemetrySleepInactive');

        expect(describeSleepInhibition(null)).toBe('machine.notifications.unknown');
    });
});
