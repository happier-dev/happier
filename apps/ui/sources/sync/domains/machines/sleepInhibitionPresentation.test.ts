import { describe, expect, it } from 'vitest';

import type { MachineSleepInhibitionStatusV1 } from '@happier-dev/protocol';

import {
    resolveExtendedSleepInhibitionStatus,
    resolveSleepInhibitionPresentation,
} from './sleepInhibitionPresentation';

function status(overrides: Partial<MachineSleepInhibitionStatusV1> = {}): MachineSleepInhibitionStatusV1 {
    return {
        v: 1,
        active: true,
        provider: 'caffeinate',
        startedAtMs: 1_000,
        expiresAtMs: null,
        ...overrides,
    };
}

describe('sleep inhibition presentation', () => {
    it('keeps the daemon-started inhibition indefinite until the first extension', () => {
        expect(resolveSleepInhibitionPresentation(status(), 10_000)).toEqual({
            phase: 'indefinite',
            active: true,
            provider: 'caffeinate',
            expiresAtMs: null,
            remainingMs: null,
        });
    });

    it('reports the remaining window of an explicit extension', () => {
        expect(resolveSleepInhibitionPresentation(status({ expiresAtMs: 3_610_000 }), 10_000)).toEqual({
            phase: 'active',
            active: true,
            provider: 'caffeinate',
            expiresAtMs: 3_610_000,
            remainingMs: 3_600_000,
        });
    });

    it('drops the guarantee but keeps inhibition active once an elapsed window is over', () => {
        expect(resolveSleepInhibitionPresentation(status({ expiresAtMs: 3_610_000 }), 3_610_000)).toEqual({
            phase: 'expired',
            active: true,
            provider: 'caffeinate',
            expiresAtMs: 3_610_000,
            remainingMs: 0,
        });
    });

    it('reports provider-owned inhibition as inactive once the daemon released it', () => {
        expect(resolveSleepInhibitionPresentation(status({
            active: false,
            provider: 'none',
            startedAtMs: null,
            expiresAtMs: null,
        }), 10_000)).toMatchObject({ phase: 'inactive', active: false, provider: 'none' });
    });
});

describe('extended sleep inhibition status', () => {
    const extended = status({ expiresAtMs: 3_610_000 });

    it('uses the extension response until the heartbeat reflects its window', () => {
        expect(resolveExtendedSleepInhibitionStatus({
            machineId: 'm1',
            extension: { machineId: 'm1', status: extended },
            telemeteredStatus: status({ active: false, provider: 'none', startedAtMs: null, expiresAtMs: null }),
        })).toEqual(extended);

        expect(resolveExtendedSleepInhibitionStatus({
            machineId: 'm1',
            extension: { machineId: 'm1', status: extended },
            telemeteredStatus: status({ expiresAtMs: 3_000_000 }),
        })).toEqual(extended);
    });

    it('defers to a heartbeat that already includes the extension or a later one', () => {
        const heartbeat = status({ expiresAtMs: 3_610_000 });
        expect(resolveExtendedSleepInhibitionStatus({
            machineId: 'm1',
            extension: { machineId: 'm1', status: extended },
            telemeteredStatus: heartbeat,
        })).toEqual(heartbeat);

        const later = status({ expiresAtMs: 7_210_000 });
        expect(resolveExtendedSleepInhibitionStatus({
            machineId: 'm1',
            extension: { machineId: 'm1', status: extended },
            telemeteredStatus: later,
        })).toEqual(later);
    });

    it('never applies one machine extension to another machine', () => {
        expect(resolveExtendedSleepInhibitionStatus({
            machineId: 'm2',
            extension: { machineId: 'm1', status: extended },
            telemeteredStatus: null,
        })).toBeNull();
    });
});
