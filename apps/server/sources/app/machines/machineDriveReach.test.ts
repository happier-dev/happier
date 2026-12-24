import { describe, expect, it } from 'vitest';

import { readMachineDriveCallerId } from './machineDriveReach';

describe('readMachineDriveCallerId', () => {
    // Constructed inputs pin the owner's order (a verified Machine binding wins before the
    // credential kind); in 0.3 Machines register with terminal sign-ins, so the bound Account row is not an app flow.
    it.each([
        { auth: { authMachineId: 'machine-1', authTokenKind: 'account' }, expected: 'machine-1' },
        { auth: { authMachineId: 'machine-1', authTokenKind: 'terminal' }, expected: 'machine-1' },
        { auth: { authTokenKind: 'terminal' }, expected: null },
        { auth: { authTokenKind: 'account' }, expected: undefined },
        { auth: { authTokenKind: 'terminal', authOtherComputer: { v: 1, machineId: 'studio' } }, expected: undefined },
    ])('reads $auth.authTokenKind bound to $auth.authMachineId as $expected', ({ auth, expected }) => {
        expect(readMachineDriveCallerId(auth)).toBe(expected);
    });

    it('keeps a verified Session origin unless the signed Machine disagrees', () => {
        expect(readMachineDriveCallerId({ authTokenKind: 'account' }, 'origin')).toBe('origin');
        expect(readMachineDriveCallerId({ authMachineId: 'origin' }, 'origin')).toBe('origin');
        expect(readMachineDriveCallerId({ authMachineId: 'other' }, 'origin')).toBeNull();
        expect(readMachineDriveCallerId({ authMachineId: 'other' }, 'origin', () => 'elsewhere')).toBeNull();
        expect(readMachineDriveCallerId({ authMachineId: 'other' }, 'origin', () => 'origin')).toBe('origin');
    });
});
