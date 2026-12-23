import { describe, expect, it } from 'vitest';
import { ManagedOpaquePresetMachineV1Schema } from '@happier-dev/protocol/machines/managed/managedMachineV1';

import { readMachinePickerMachineKinds } from './machinePickerKind';

describe('machine picker kinds', () => {
    it('lists a managed Machine whose private preset is not opened', () => {
        const opaque = ManagedOpaquePresetMachineV1Schema.parse({
            id: 'opaque-creation', homeId: 'home-a', custodianAccountId: 'owner',
            preset: { id: 'sealed-preset', revision: 1, contentEncryptionMode: 'e2ee' },
            enrolledMachineId: 'guest', allocation: 'bound', creationState: 'active',
            desired: 'delete', desiredWhen: 'now', intentRevision: 1,
            retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false,
            observation: { observedAt: 20, availability: 'present', power: 'stopped' },
            cleanup: { disposition: 'pending', reason: 'cleanup_pending' },
        });
        expect(readMachinePickerMachineKinds(false, opaque)).toEqual(['mine']);
        expect(readMachinePickerMachineKinds(true, opaque)).toEqual(['shared']);
    });
});
