import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { MachineTransferReceiveEnvelope, SessionHandoffPrepareTargetRequest } from '@happier-dev/protocol';
import { HANDOFF_FINITE_EXPORT_SERVER_ORIGIN, type HandoffFiniteExportPrepareV1 } from '@happier-dev/protocol/socketRpc';
import { describe, expect, it, vi } from 'vitest';

import { machineCarrierUnavailableError } from '@/daemon/peer/iroh/machineCarrier';
import { startAdmittedTransferTcpProxy } from '@/machines/transfer/admittedTransferTcpProxy.testkit';
import { createDirectTransferServerLifecycle } from '@/machines/transfer/directTransferServerLifecycle';
import { registerServerRoutedTransferResponder, type MachineTransferChannel } from '@/machines/transfer/serverRoutedTransport';
import { createBufferTransferPayloadSource, resolveTransferPayloadManifestHash } from '@/machines/transfer/transferPayloadSource';
import {
  buildSessionHandoffAgentBundleTransferId,
  buildSessionHandoffWorkspaceSeedTransferId,
} from '@/session/handoff/agentBundle/transferPublication';
import { createSessionHandoffSourceExportStore } from '@/session/handoff/state/sessionHandoffSourceExportStore';
import { prepareSessionHandoffFiniteSourceExport } from './prepareFiniteSourceExport';
import { acquireHandoffPayloadTransport } from './prepareTransport';

const writerActivation = vi.hoisted(() => ({ enabled: false }));
vi.mock('@happier-dev/protocol/crypto/pqcWriterActivation', () => ({
  get pqcWriterActivationEnabled() { return writerActivation.enabled; },
}));

const request: SessionHandoffPrepareTargetRequest = {
  handoffId: 'handoff-finite-transfer', sessionId: 'session', sourceMachineId: 'source', targetMachineId: 'target',
  targetPath: '/repo', sourceSessionStorageMode: 'persisted', negotiatedTransportStrategy: 'direct_peer', endpointCandidates: [],
};
const bundleId = buildSessionHandoffAgentBundleTransferId(request.handoffId);
const managedSeedId = buildSessionHandoffWorkspaceSeedTransferId(request.handoffId);
const bundle = createBufferTransferPayloadSource(Buffer.from('agent bundle'));
const seed = createBufferTransferPayloadSource(Buffer.from('managed workspace seed'));

function relayFixture() {
  type Listener = (payload: MachineTransferReceiveEnvelope) => void;
  const listeners = new Map<string, Listener>();
  const frames: MachineTransferReceiveEnvelope[] = [];
  const channel = (machineId: string): MachineTransferChannel => ({
    onEnvelope(listener) {
      listeners.set(machineId, listener);
      return () => { listeners.delete(machineId); };
    },
    sendEnvelope(payload) {
      const received = { ...payload, sourceMachineId: machineId };
      frames.push(received);
      listeners.get(payload.targetMachineId)?.(received);
    },
  });
  const stop = registerServerRoutedTransferResponder({ machineTransferChannel: channel('source'),
    loadTransferPayloadSource: ({ transferId }) => transferId === bundleId ? bundle : transferId === managedSeedId ? seed : null,
  });
  return { frames, machineTransferChannel: channel('target'), stop };
}

async function expectPayloads(transport: Awaited<ReturnType<typeof acquireHandoffPayloadTransport>>) {
  const directory = await mkdtemp(join(tmpdir(), 'happier-handoff-transport-'));
  try {
    for (const [transferId, payload] of [[bundleId, bundle], [managedSeedId, seed]] as const) {
      const destinationPath = join(directory, 'received-payload');
      await transport.requestPayload({ transferId, destinationPath, expectedSizeBytes: payload.payload.length,
        expectedManifestHash: await resolveTransferPayloadManifestHash(payload) });
      expect(await readFile(destinationPath)).toEqual(payload.payload);
    }
  } finally {
    await transport.release();
    await rm(directory, { recursive: true, force: true });
  }
}

describe('handoff finite payload transport', () => {
  it('refuses another handoff, Session, or receiving Machine before publishing the stored export', async () => {
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-handoff-export-authority-'));
    const sourceExportStore = createSessionHandoffSourceExportStore({ activeServerDir });
    const lifecycle = createDirectTransferServerLifecycle({ bindPort: 0, listenerClasses: ['loopback_http'] });
    const claim: HandoffFiniteExportPrepareV1 = { t: 'session_handoff_finite_export_v1', handoffId: request.handoffId,
      sessionId: 'session', actorAccountId: 'owner', carrierGrantId: 'grant',
      exporter: { machineId: 'source', installationId: 'export-installation', custodianAccountId: 'owner' },
      receiver: { machineId: 'target', installationId: 'receiving-installation', custodianAccountId: 'owner' },
    };
    const context: NonNullable<Parameters<typeof prepareSessionHandoffFiniteSourceExport>[0]['context']> = {
      machineAdmission: { actorAccountId: 'owner', machineId: 'source', installationId: 'export-installation',
        custodianAccountId: 'owner', role: 'manage', encryptionMode: 'plain' },
      authorization: HANDOFF_FINITE_EXPORT_SERVER_ORIGIN, signal: new AbortController().signal,
    };
    try {
      const agentBundle = await sourceExportStore.writeAgentBundleFile({ handoffId: request.handoffId,
        agentBundle: { agentId: 'claude', remoteSessionId: 'native-session', transcriptBase64: 'e30K' } });
      await sourceExportStore.save({ handoffId: request.handoffId, sessionId: 'session', sourceMachineId: 'source',
        sourceInstallationId: 'export-installation', targetMachineId: 'target', exportedAtMs: Date.now(), agentBundle });
      for (const mismatch of [{ ...claim, handoffId: 'other-handoff' }, { ...claim, sessionId: 'other-session' },
        { ...claim, receiver: { ...claim.receiver, machineId: 'other-machine' } }]) {
        await expect(prepareSessionHandoffFiniteSourceExport({ request: mismatch, context, sourceExportStore, lifecycle }))
          .rejects.toMatchObject({ code: 'handoff_export_forbidden' });
      }
      const prepared = await prepareSessionHandoffFiniteSourceExport({ request: claim, context, sourceExportStore, lifecycle });
      expect(prepared).toMatchObject({ transferId: agentBundle.transferId, sizeBytes: agentBundle.sizeBytes, manifestHash: agentBundle.manifestHash });
    } finally {
      await lifecycle.stop();
      await rm(activeServerDir, { recursive: true, force: true });
    }
  });

  it.each(['predecessor', 'finite'] as const)('serves and consumes the %s format for the agent bundle and managed seed', async format => {
    const relay = relayFixture();
    const listener = createDirectTransferServerLifecycle({ bindPort: 0, listenerClasses: ['loopback_http'] });
    const admission = { homeId: 'home', accountId: 'owner', grantId: 'admitted-handoff-grant' };
    const openManifests: unknown[] = [];
    writerActivation.enabled = format === 'finite';
    const fetchHttp = globalThis.fetch;
    const httpBoundary = vi.spyOn(globalThis, 'fetch').mockImplementation(async (request, init) => {
      const response = await fetchHttp(request, init);
      if (response.ok && new URL(String(request)).pathname.endsWith('/open')) openManifests.push(await response.clone().json());
      return response;
    });
    let tunnel: Awaited<ReturnType<typeof startAdmittedTransferTcpProxy>> | undefined;
    try {
      const publication = await listener.publishTransferWhenReady({ transferId: bundleId, payloadSource: bundle,
        finiteCarrierGrantId: admission.grantId,
        onDemandScope: { maxResolvedTransfers: 1, allowTransferId: id => id === managedSeedId, resolvePayloadSourceOnOpen: async () => seed },
      });
      // The native TCP tunnel and Home request are the transport boundaries. The actual HTTP
      // listener, on-demand seed publication, encrypted stream, and receiving file sink run here.
      const transport = await acquireHandoffPayloadTransport({ request, machineTransferChannel: relay.machineTransferChannel,
        openCarrier: async input => {
          if (input.flow !== 'file_transfer') throw new Error('Expected finite transfer');
          await input.prepareAdmittedFiniteTransfer?.('receiver-proof-key');
          tunnel = await startAdmittedTransferTcpProxy(() => listener.resolveFiniteTransferApplicationTarget(admission.grantId, new AbortController().signal, admission));
          const lease = { ...tunnel, finiteAdmission: admission };
          return lease;
        },
        prepare: async carrierPublicKey => {
          expect(carrierPublicKey).toBe('receiver-proof-key');
          return { kind: 'ready', allowServerRelay: true, carrier: {} as never,
            prepared: { success: true, transferId: bundleId, sizeBytes: bundle.payload.length, manifestHash: await resolveTransferPayloadManifestHash(bundle),
              expiresAt: publication.expiresAt, endpointCandidates: [...publication.endpointCandidates] } };
        },
      });
      expect(transport.strategy).toBe('direct_peer');
      await expectPayloads(transport);
      expect(openManifests).toHaveLength(2);
      for (const [manifest, transferId] of [[openManifests[0], bundleId], [openManifests[1], managedSeedId]] as const) {
        expect(manifest).toMatchObject({ transferId });
        if (format === 'finite') expect(manifest).toHaveProperty('encryptedDataKeyEnvelopeBase64', expect.any(String));
        else expect(manifest).not.toHaveProperty('encryptedDataKeyEnvelopeBase64');
      }
      expect(relay.frames).toEqual([]);
    } finally {
      writerActivation.enabled = false;
      httpBoundary.mockRestore();
      await tunnel?.close();
      relay.stop();
      await listener.stop();
    }
  });

  it.each(['standard_only', 'iroh_unavailable', 'iroh_unreachable'] as const)('uses V1 only after same-Account %s', async mode => {
    const relay = relayFixture();
    try {
      const transport = await acquireHandoffPayloadTransport({ request, machineTransferChannel: relay.machineTransferChannel,
        openCarrier: async input => {
          if (input.flow !== 'file_transfer') throw new Error('Expected finite transfer');
          await input.prepareAdmittedFiniteTransfer?.('receiver-proof-key');
          if (mode === 'iroh_unreachable') throw Object.assign(new Error('endpoint unreachable'), { code: 'transport' });
          throw machineCarrierUnavailableError();
        },
        prepare: async () => ({ kind: 'unavailable', allowServerRelay: true }),
      });
      expect(transport.strategy).toBe('server_routed_stream');
      await expectPayloads(transport);
      expect(relay.frames.flatMap(frame => frame.envelope.kind === 'open' ? [frame.envelope.transferId] : [])).toEqual([bundleId, managedSeedId]);
    } finally {
      relay.stop();
    }
  });

  it('refuses the classical relay for protected exports when carrier preparation cannot complete', async () => {
    const relay = relayFixture();
    writerActivation.enabled = true;
    try {
      await expect(acquireHandoffPayloadTransport({
        request: { ...request, allowServerRoutedFallback: true }, machineTransferChannel: relay.machineTransferChannel,
        openCarrier: async input => {
          await input.prepareAdmittedFiniteTransfer?.('receiver-proof-key');
          throw machineCarrierUnavailableError();
        },
        prepare: async () => ({ kind: 'unavailable', allowServerRelay: true }),
      })).rejects.toMatchObject({ code: 'transport_unavailable' });
      expect(relay.frames).toEqual([]);
    } finally {
      writerActivation.enabled = false;
      relay.stop();
    }
  });

  it.each(['standard_only', 'iroh_unavailable', 'iroh_unreachable'] as const)('refuses cross-Account %s before either export sends a V1 frame', async mode => {
    const relay = relayFixture();
    try {
      await expect(acquireHandoffPayloadTransport({
        request: { ...request, allowServerRoutedFallback: true }, machineTransferChannel: relay.machineTransferChannel,
        openCarrier: async input => {
          if (input.flow !== 'file_transfer') throw new Error('Expected finite transfer');
          await input.prepareAdmittedFiniteTransfer?.('receiver-proof-key');
          if (mode === 'iroh_unreachable') throw Object.assign(new Error('endpoint unreachable'), { code: 'transport' });
          throw machineCarrierUnavailableError();
        },
        prepare: async () => ({ kind: 'unavailable', allowServerRelay: false }),
      })).rejects.toMatchObject({ code: 'transport_unavailable' });
      expect(relay.frames).toEqual([]);
    } finally {
      relay.stop();
    }
  });
});
