import { describe, expect, it } from 'vitest';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { hasWorkingSessionInSameFolder } from './sameFolderWorkingSessions';

describe('same folder worktree hint', () => {
    it('offers an own worktree only for a working Session in the exact selected Machine folder', () => {
        const now = Date.now();
        const working = createSessionFixture({ id: 'working', active: true, thinking: true,
            activeAt: now, thinkingAt: now, updatedAt: now,
            metadata: { path: '/w/app', host: 'mac', machineId: 'm1' } as never });
        expect(hasWorkingSessionInSameFolder({ sessions: [working], machineId: 'm1', path: '/w/app/',
            machineHomeDir: null, machinePlatform: 'linux' })).toBe(true);
        expect(hasWorkingSessionInSameFolder({ sessions: [working], machineId: 'm2', path: '/w/app',
            machineHomeDir: null, machinePlatform: 'linux' })).toBe(false);
        expect(hasWorkingSessionInSameFolder({ sessions: [working], machineId: 'm1', path: '/w/app2',
            machineHomeDir: null, machinePlatform: 'linux' })).toBe(false);
        expect(hasWorkingSessionInSameFolder({ sessions: [{ ...working, thinking: false, active: false }], machineId: 'm1',
            path: '/w/app', machineHomeDir: null, machinePlatform: 'linux' })).toBe(false);
    });
});
