import { describe, expect, it } from 'vitest';

import { MachinePresenceTransitionsV1Schema } from '@happier-dev/protocol/machines/machinePresenceTransitionsV1';
import { createMachineFixture } from '@/dev/testkit';

import { areStoredMachinesEqual, retainMachineRecord } from './areStoredMachinesEqual';

describe('areStoredMachinesEqual', () => {
    it('retains a changed record without inventing presence history it never had', () => {
        // Read currentness compares record shapes; an invented key retires an in-flight list read.
        const previous = createMachineFixture({ keyBasis: { dataEncryptionKey: 'owner', metadataVersion: 1, daemonStateVersion: 0 } });
        const hinted = { ...previous, keyBasis: { ...previous.keyBasis!, metadataVersion: 2 } };
        const retained = retainMachineRecord(previous, hinted);
        expect(retained).not.toBe(previous);
        expect(Object.keys(retained).sort()).toEqual(Object.keys({ ...hinted, activity: undefined }).sort());

        const history = MachinePresenceTransitionsV1Schema.parse({ v: 1, revision: 1, offline: null, online: { revision: 1, occurredAt: 1 } });
        const withHistory = retainMachineRecord({ ...previous, presenceTransitions: history },
            { ...hinted, presenceTransitions: { ...history } });
        expect(withHistory.presenceTransitions).toBe(history);
    });
    it('publishes managed enrollment changes without changing private Machine content', () => {
        const unknown = { ...createMachineFixture(), managedMachineRef: undefined };
        const ordinary = { ...unknown, managedMachineRef: null };
        const managed = { ...ordinary, managedMachineRef: { homeId: 'home', managedId: 'managed' } };
        expect(areStoredMachinesEqual(unknown, ordinary)).toBe(false);
        expect(retainMachineRecord(ordinary, managed)).toEqual(managed);
        expect(retainMachineRecord(managed, { ...managed, managedMachineRef: { ...managed.managedMachineRef } })).toBe(managed);
        expect(retainMachineRecord(managed, ordinary)).toEqual(ordinary);
    });
    it('keeps changed encryption/access authority even when display content is equal', () => {
        const previous = createMachineFixture({ dataEncryptionKey: 'old', keyBasis: { dataEncryptionKey: 'owner-old', metadataVersion: 1, daemonStateVersion: 1 } });
        expect(areStoredMachinesEqual(previous, { ...previous, dataEncryptionKey: 'new' })).toBe(false);
        expect(areStoredMachinesEqual(previous, { ...previous, keyBasis: { ...previous.keyBasis!, dataEncryptionKey: 'owner-new' } })).toBe(false);
        const access = { custodian: { accountId: 'custodian', displayName: 'Owner' }, role: 'use' as const, resourceMode: 'e2ee' as const, accessState: 'ready' as const };
        expect(areStoredMachinesEqual({ ...previous, access }, { ...previous, access: { ...access, accessState: 'key_pending' } })).toBe(false);
    });
    it('treats Machine storage availability and locked reason transitions as state changes', () => {
        const available = createMachineFixture({
            storageMode: 'e2ee',
            availability: { kind: 'available' },
        });
        const materialUnavailable = {
            ...available,
            metadata: null,
            daemonState: null,
            availability: {
                kind: 'locked',
                reason: 'encryption_material_unavailable',
            },
        } as const;
        const decryptionFailed = {
            ...materialUnavailable,
            availability: {
                kind: 'locked',
                reason: 'decryption_failed',
            },
        } as const;

        expect(areStoredMachinesEqual(available, materialUnavailable)).toBe(false);
        expect(areStoredMachinesEqual(materialUnavailable, decryptionFailed)).toBe(false);
        expect(areStoredMachinesEqual(
            available,
            { ...available, storageMode: 'plain' },
        )).toBe(false);
    });
});
