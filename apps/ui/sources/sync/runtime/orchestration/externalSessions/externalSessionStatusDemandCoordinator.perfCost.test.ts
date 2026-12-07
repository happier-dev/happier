import { afterEach, describe, expect, it, vi } from 'vitest';

import {
    registerExternalSessionStatusDemandTransport,
    replaceExternalSessionStatusDemandViewport,
    resetExternalSessionStatusDemandCoordinatorForTests,
} from './externalSessionStatusDemandCoordinator';

describe('externalSessionStatusDemandCoordinator cost contracts', () => {
    afterEach(() => {
        resetExternalSessionStatusDemandCoordinatorForTests();
    });

    it('does not resend status demand when an unrelated machine transitions to active', () => {
        const emit = vi.fn();
        const transport = registerExternalSessionStatusDemandTransport('server-1', emit);

        replaceExternalSessionStatusDemandViewport('viewport-1', [
            {
                serverId: 'server-1',
                sessionId: 'session-1',
                machineId: 'machine-1',
                linkGeneration: 'gen-1',
                demand: 'visible',
            },
        ]);
        expect(emit).toHaveBeenCalledTimes(1);

        // 20 unrelated machines coming online must emit 0 resends for machine-1's viewport!
        for (let index = 2; index <= 21; index += 1) {
            transport.observeEphemeral({
                type: 'machine-activity',
                id: `machine-${index}`,
                active: true,
                activeAt: index,
            });
        }
        expect(emit).toHaveBeenCalledTimes(1);

        // When machine-1 itself transitions offline -> online, it DOES resend once.
        transport.observeEphemeral({
            type: 'machine-activity',
            id: 'machine-1',
            active: false,
            activeAt: 100,
        });
        transport.observeEphemeral({
            type: 'machine-activity',
            id: 'machine-1',
            active: true,
            activeAt: 101,
        });
        expect(emit).toHaveBeenCalledTimes(2);
        transport.dispose();
    });

    it('does not emit or touch unrelated servers when updating a single-server viewport', () => {
        const emitOne = vi.fn();
        const emitTwo = vi.fn();
        registerExternalSessionStatusDemandTransport('server-1', emitOne);
        registerExternalSessionStatusDemandTransport('server-2', emitTwo);

        replaceExternalSessionStatusDemandViewport('viewport-s2', [{
            serverId: 'server-2',
            sessionId: 'session-s2',
            machineId: 'machine-2',
            linkGeneration: 'gen-1',
            demand: 'visible',
        }]);
        expect(emitOne).toHaveBeenCalledTimes(0);
        expect(emitTwo).toHaveBeenCalledTimes(1);

        for (let tick = 0; tick < 50; tick += 1) {
            replaceExternalSessionStatusDemandViewport('viewport-s1', [{
                serverId: 'server-1',
                sessionId: `session-s1-${tick}`,
                machineId: 'machine-1',
                linkGeneration: 'gen-1',
                demand: 'visible',
            }]);
        }

        expect(emitOne).toHaveBeenCalledTimes(50);
        expect(emitTwo).toHaveBeenCalledTimes(1);
    });
});
