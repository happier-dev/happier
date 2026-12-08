import { describe, expect, it } from 'vitest';

import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { Encryption } from '@/sync/encryption/encryption';
import { buildUpdatedMachineFromSocketUpdate, fetchAndApplyMachines } from './syncMachines';

async function setup() {
    const state = { status: 'running', pid: 123, httpPort: 35801 };
    const previousState = { status: 'running', pid: 42, httpPort: 44437 };
    const machine = createMachineFixture({ daemonState: previousState, daemonStateVersion: 12 });
    const encryption = await Encryption.create(new Uint8Array(32).fill(1));
    await encryption.initializeMachines(new Map([[machine.id, null]]));
    const cipher = encryption.getMachineEncryption(machine.id)!;
    const wrongEncryption = await Encryption.create(new Uint8Array(32).fill(2));
    await wrongEncryption.initializeMachines(new Map([[machine.id, null]]));
    const unreadable = await wrongEncryption.getMachineEncryption(machine.id)!.encryptDaemonState(state);
    const readable = await cipher.encryptDaemonState(state);
    return { encryption, cipher, machine, previousState, state, unreadable, readable };
}

describe('machine daemon-state hydration', () => {
    it('can open the same revision after a failed decrypt', async () => {
        const { cipher, unreadable, readable, state } = await setup();
        await expect(cipher.decryptDaemonState(15, unreadable)).resolves.toBeNull();
        await expect(cipher.decryptDaemonState(15, readable)).resolves.toEqual(state);
    });

    it('keeps the last opened daemon state through a failed list hydration and accepts that revision over the socket', async () => {
        const { encryption, cipher, machine, previousState, state, unreadable, readable } = await setup();
        let current: Machine = machine;
        await fetchAndApplyMachines({
            credentials: { token: 'test-token', secret: 'test-secret' },
            encryption,
            machineDataKeys: new Map(),
            replace: true,
            request: async () => Response.json([{
                ...machine, metadata: await cipher.encryptMetadata(machine.metadata!),
                daemonState: unreadable, daemonStateVersion: 15, dataEncryptionKey: null, activeAt: 200,
            }]),
            getExistingMachine: () => current,
            applyMachines: (machines) => { current = machines[0]!; },
        });
        expect(current).toMatchObject({ daemonState: previousState, daemonStateVersion: 12, activeAt: 200 });

        const applySocket = async (value: string | null, version: number) => {
            const updated = await buildUpdatedMachineFromSocketUpdate({
                machineUpdate: { machineId: machine.id, daemonState: { value, version } },
                updateSeq: 90, updateCreatedAt: 201,
                existingMachine: current, getMachineEncryption: (id) => encryption.getMachineEncryption(id),
            });
            expect(updated).not.toBeNull();
            current = updated!;
        };
        await applySocket(unreadable, 15);
        expect(current).toMatchObject({ daemonState: previousState, daemonStateVersion: 12 });
        await applySocket(readable, 15);
        expect(current).toMatchObject({ daemonState: state, daemonStateVersion: 15 });
        await applySocket(null, 16);
        expect(current).toMatchObject({ daemonState: null, daemonStateVersion: 16 });
    });
});
