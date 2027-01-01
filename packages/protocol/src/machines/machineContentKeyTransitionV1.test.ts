import { describe, expect, it } from 'vitest';
import { deriveBoxPublicKeyFromSeed } from '../crypto/boxBundle.js';
import { sealEncryptedDataKeyEnvelopeV1 } from '../crypto/encryptedDataKeyEnvelopeV1.js';
import { encodeBase64 } from '../crypto/base64.js';

import { MachineContentKeyTransitionInputV1Schema, MachineContentKeyTransitionResultV1Schema, MachinePublishedRowV1Schema, MachinePublishedRowWireV1Schema } from './machineContentKeyTransitionV1.js';
import { MachineReadBatchResponseV1Schema } from './machineReadBatchV1.js';
import { MachineUpdateOperationProtocolCapabilitiesRequestV1Schema } from './operationProtocolCapabilitiesV1.js';

describe('Machine whole-content transition seam', () => {
  it('retains the known capabilities in a newer Home batch answer', () => {
    const known = {
      sessionSpawn: { protocolVersions: [1, 2] },
      finiteTransferRpc: { protocolVersions: [1] },
    };
    const future = {
      ...known,
      sessionSpawn: { ...known.sessionSpawn, futureHint: true },
      futureOperation: { protocolVersions: [1] },
    };
    const machine = {
      id: 'machine', managedMachineRef: null, metadata: 'opaque', metadataVersion: 1,
      daemonState: null, daemonStateVersion: 0,
    };
    const read = (capabilities: unknown) => MachineReadBatchResponseV1Schema.parse({
      results: [{ machineId: machine.id, status: 'found', machine: { ...machine, operationProtocolCapabilities: capabilities } }],
    });
    expect(read(future)).toEqual(read(known));
    expect(read(known)).toEqual({
      results: [{ machineId: machine.id, status: 'found', machine: { ...machine, kind: 'persistent', operationProtocolCapabilities: known } }],
    });
    expect(read('unreadable')).toEqual(read(null));
    expect(MachineUpdateOperationProtocolCapabilitiesRequestV1Schema.safeParse({ capabilities: known }).success).toBe(true);
    expect(MachineUpdateOperationProtocolCapabilitiesRequestV1Schema.safeParse({ capabilities: future }).success).toBe(false);
  });

  it('reads a released Home row without managed classification while keeping current writes explicit', () => {
    // 0.2 Home serializeMachineRow at 1321319f omits managedMachineRef.
    const legacy = { id: 'machine', metadata: 'opaque', metadataVersion: 1, daemonState: null, daemonStateVersion: 0 };
    expect(MachinePublishedRowV1Schema.parse(legacy)).toMatchObject({ ...legacy, managedMachineRef: null });
    expect(MachinePublishedRowWireV1Schema.safeParse(legacy).success).toBe(false);
    expect(MachinePublishedRowWireV1Schema.parse({ ...legacy, managedMachineRef: null })).toMatchObject({ managedMachineRef: null });
    expect(MachinePublishedRowV1Schema.safeParse({ ...legacy, managedMachineRef: { homeId: 'home' } }).success).toBe(false);
  });
  it('projects stored row additions but closes transition authority and preserves null state', () => {
    const envelope = encodeBase64(sealEncryptedDataKeyEnvelopeV1({
      purpose: 'machine',
      suite: 'legacy',
      dataKey: new Uint8Array(32).fill(7), recipientPublicKey: deriveBoxPublicKeyFromSeed(new Uint8Array(32).fill(11)),
      randomBytes: (length) => new Uint8Array(length).fill(13),
    }));
    const expected = { dataEncryptionKey: null, metadataVersion: 3, daemonStateVersion: 5 };
    const input = { machineId: 'machine', expected, next: { dataEncryptionKey: envelope, metadata: 'opaque', daemonState: null } };
    expect(MachineContentKeyTransitionInputV1Schema.parse(input)).toEqual(input);
    expect(MachineContentKeyTransitionInputV1Schema.safeParse({ ...input, expected: { ...expected, owner: 'foreign' } }).success).toBe(false);
    expect(MachineContentKeyTransitionInputV1Schema.safeParse({ ...input, next: { ...input.next, dataEncryptionKey: envelope.slice(0, -1) } }).success).toBe(false);
    const machine = { id: 'machine', managedMachineRef: null, kind: 'persistent' as const, metadata: 'opaque', metadataVersion: 4, daemonState: null, daemonStateVersion: 6,
      dataEncryptionKey: envelope, keyBasis: { dataEncryptionKey: envelope, metadataVersion: 4, daemonStateVersion: 6 } };
    expect(MachineContentKeyTransitionResultV1Schema.parse({ kind: 'committed', machine: { ...machine, future: true } }))
      .toEqual({ kind: 'committed', machine });
    expect(MachineContentKeyTransitionResultV1Schema.safeParse({ kind: 'committed', machine, authority: 'foreign' }).success).toBe(false);
  });
});
