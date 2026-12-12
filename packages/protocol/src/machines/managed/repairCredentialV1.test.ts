import { describe, expect, it } from 'vitest';
import { MachineRepairSetupReceiptBodyV1Schema } from './repairCredentialV1.js';

const receipt = {
    machineId: 'machine-1', installationId: 'installation-1',
    publicKey: 'ssh-ed25519 Zml4dHVyZS1rZXk=',
    address: 'host.example', port: 22,
    hostKey: 'ssh-ed25519 Zml4dHVyZS1ob3N0LWtleQ==',
};

describe('repair receipt SSH target', () => {
    it('accepts a host address but refuses a user-qualified or option-like target', () => {
        expect(MachineRepairSetupReceiptBodyV1Schema.safeParse(receipt).success).toBe(true);
        expect(MachineRepairSetupReceiptBodyV1Schema.safeParse({ ...receipt, address: 'root@host.example' }).success).toBe(false);
        expect(MachineRepairSetupReceiptBodyV1Schema.safeParse({ ...receipt, address: '-oProxyCommand=bad' }).success).toBe(false);
    });

    it('binds broker repair eligibility to the dedicated Linux daemon topology', () => {
        expect(MachineRepairSetupReceiptBodyV1Schema.safeParse({
            ...receipt,
            daemonObservation: { kind: 'dedicated-linux-v1' },
        }).success).toBe(true);
    });
});
