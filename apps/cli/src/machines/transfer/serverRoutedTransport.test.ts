import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

import { deriveBoxPublicKeyFromSeed, type MachineTransferReceiveEnvelope, type MachineTransferSendEnvelope } from '@happier-dev/protocol';
import { MachineTransferSendEnvelopeSchema } from '@happier-dev/protocol/machines/transfer/transferStream';
import { registerServerRoutedTransferResponder, requestServerRoutedTransferToFile } from './serverRoutedTransport';
import { createBufferTransferPayloadSource } from './transferPayloadSource';
import { IN_MEMORY_TRANSFER_HARD_MAX_BYTES, resolveInMemoryTransferMaxBytes } from './inMemoryTransferSizeLimit';

type Listener = (payload: MachineTransferReceiveEnvelope) => void;

// Machine-channel delivery is the network boundary; transfer admission stays real.
function loopbackChannels() {
  const listeners = new Map<string, Set<Listener>>();
  const sent: MachineTransferSendEnvelope[] = [];
  const channel = (machineId: string) => ({
    onEnvelope(listener: Listener) {
      const registered = listeners.get(machineId) ?? new Set<Listener>();
      registered.add(listener);
      listeners.set(machineId, registered);
      return () => { registered.delete(listener); };
    },
    sendEnvelope(payload: MachineTransferSendEnvelope) {
      sent.push(payload);
      for (const listener of listeners.get(payload.targetMachineId) ?? []) {
        listener({ sourceMachineId: machineId, targetMachineId: payload.targetMachineId, envelope: payload.envelope });
      }
    },
  });
  return { source: channel('machine_source'), target: channel('machine_target'), sent };
}

describe('server routed machine transfer refusal', () => {
  it('refuses a classical relay request before sending an envelope or changing destination bytes', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'happier-refused-relay-'));
    const destinationPath = join(directory, 'destination');
    const { target, sent } = loopbackChannels();
    try {
      await writeFile(destinationPath, 'previous complete delivery');
      await expect(requestServerRoutedTransferToFile({ transferId: 'refused-transfer', sourceMachineId: 'machine_source',
        machineTransferChannel: target, destinationPath })).rejects.toMatchObject({ code: 'machine_carrier_unavailable' });
      expect(sent).toEqual([]);
      expect(await readFile(destinationPath, 'utf8')).toBe('previous complete delivery');
      expect(await readdir(directory)).toEqual(['destination']);
    } finally { await rm(directory, { recursive: true, force: true }); }
  });

  it('refuses a predecessor relay open before loading source bytes and cannot resume it through an acknowledgement', async () => {
    const { source, target, sent } = loopbackChannels();
    let loads = 0;
    const dispose = registerServerRoutedTransferResponder({ machineTransferChannel: source,
      loadTransferPayloadSource: () => { loads += 1; return createBufferTransferPayloadSource(Buffer.from([0, 255, 128])); } });
    try {
      target.sendEnvelope({ targetMachineId: 'machine_source', envelope: { transferId: 'old-client', kind: 'open',
        manifestHash: 'sha256:test', recipientPublicKeyBase64: Buffer.from(deriveBoxPublicKeyFromSeed(new Uint8Array(32).fill(7))).toString('base64') } });
      await vi.waitFor(() => expect(sent).toContainEqual({ targetMachineId: 'machine_target',
        envelope: { transferId: 'old-client', kind: 'abort', reason: 'machine_carrier_unavailable' } }));
      target.sendEnvelope({ targetMachineId: 'machine_source', envelope: { transferId: 'old-client', kind: 'ack', nextSequence: 1 } });
      await Promise.resolve();
      expect(loads).toBe(0);
      expect(sent.map(entry => entry.envelope.kind)).toEqual(['open', 'abort', 'ack']);
    } finally { dispose(); }
  });

  it('rejects a pathological transfer id before loading source bytes without echoing it in the abort reason', async () => {
    const { source, target, sent } = loopbackChannels();
    const pathologicalTransferId = 'x'.repeat(257);
    let payloadLoads = 0;
    const dispose = registerServerRoutedTransferResponder({ machineTransferChannel: source,
      loadTransferPayloadSource: () => { payloadLoads += 1; return createBufferTransferPayloadSource(Buffer.from([0, 255, 128])); } });
    try {
      target.sendEnvelope(MachineTransferSendEnvelopeSchema.parse({ targetMachineId: 'machine_source',
        envelope: { transferId: pathologicalTransferId, kind: 'open', manifestHash: 'sha256:test',
          recipientPublicKeyBase64: Buffer.from(deriveBoxPublicKeyFromSeed(new Uint8Array(32).fill(7))).toString('base64') } }));
      await vi.waitFor(() => expect(sent).toContainEqual({ targetMachineId: 'machine_target', envelope: {
        transferId: pathologicalTransferId, kind: 'abort', reason: 'invalid_open_request:transfer_id_out_of_range',
      } }));
      const abort = sent.find(entry => entry.envelope.kind === 'abort');
      if (!abort || abort.envelope.kind !== 'abort') throw new Error('Expected abort envelope');
      expect(abort.envelope.reason).not.toContain(pathologicalTransferId);
      expect(payloadLoads).toBe(0);
    } finally { dispose(); }
  });

  it('retains the independent in-memory payload ceiling', () => {
    expect(resolveInMemoryTransferMaxBytes({ ...process.env,
      HAPPIER_FILES_READ_MAX_BYTES: String(IN_MEMORY_TRANSFER_HARD_MAX_BYTES * 10) })).toBe(IN_MEMORY_TRANSFER_HARD_MAX_BYTES);
  });
});
