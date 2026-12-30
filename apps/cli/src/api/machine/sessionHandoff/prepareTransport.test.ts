import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SessionHandoffPrepareTargetResultGetResponseSchema, type SessionHandoffPrepareTargetRequest } from '@happier-dev/protocol';
import { HANDOFF_FINITE_EXPORT_SERVER_ORIGIN, type HandoffFiniteExportPrepareV1 } from '@happier-dev/protocol/socketRpc';
import { describe, expect, it, vi } from 'vitest';

import { machineCarrierUnavailableError } from '@/daemon/peer/iroh/machineCarrier';
import { startAdmittedTransferTcpProxy } from '@/machines/transfer/admittedTransferTcpProxy.testkit';
import { createDirectTransferServerLifecycle } from '@/machines/transfer/directTransferServerLifecycle';
import { createBufferTransferPayloadSource, resolveTransferPayloadManifestHash } from '@/machines/transfer/transferPayloadSource';
import {
  buildSessionHandoffAgentBundleTransferId,
  buildSessionHandoffWorkspaceSeedTransferId,
} from '@/session/handoff/agentBundle/transferPublication';
import { createSessionHandoffSourceExportStore } from '@/session/handoff/state/sessionHandoffSourceExportStore';
import { createSessionHandoffPrepareTargetJobStore } from '@/session/handoff/prepare/sessionHandoffPrepareTargetJobStore';
import { logger } from '@/ui/logger';
import { prepareSessionHandoffFiniteSourceExport } from './prepareFiniteSourceExport';
import { createSessionHandoffPrepareTargetResultGetActionHandler } from './prepareTargetResultGet';
import { runSessionHandoffPrepareTargetJob } from './prepareTargetRunJob';
import { isTerminalHandoffStatus, readPersistedPrepareJob } from './prepareTargetState';
import { acquireHandoffPayloadTransport } from './prepareTransport';


const request = {
  handoffId: 'handoff-finite-transfer', sessionId: 'session', sourceMachineId: 'source', targetMachineId: 'target',
  targetPath: '/repo', sourceSessionStorageMode: 'persisted', negotiatedTransportStrategy: 'direct_peer', endpointCandidates: [],
} satisfies SessionHandoffPrepareTargetRequest;
const bundleId = buildSessionHandoffAgentBundleTransferId(request.handoffId);
const managedSeedId = buildSessionHandoffWorkspaceSeedTransferId(request.handoffId);
const bundle = createBufferTransferPayloadSource(Buffer.from('agent bundle'));
const seed = createBufferTransferPayloadSource(Buffer.from('managed workspace seed'));

const tokenFor = (claims: Readonly<Record<string, unknown>>) =>
  `e30.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.fixture`;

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
  it.each(['encrypted Full', 'plain', 'Restricted', 'guest'] as const)(
    'honors receiver custody with a %s exporter', async exporter => {
      const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-handoff-export-custody-'));
      const sourceExportStore = createSessionHandoffSourceExportStore({ activeServerDir });
      const lifecycle = createDirectTransferServerLifecycle({ bindPort: 0, listenerClasses: ['loopback_http'] });
      const root = { requestId: 'root-request', requestEnvelopeDigest: 'a'.repeat(43) };
      const installedAccountId = 'installed-account';
      const actorAccountId = exporter === 'guest' ? 'guest-account' : installedAccountId;
      const encryptionMode = exporter === 'plain' ? 'plain' : 'e2ee';
      const token = tokenFor({ sub: installedAccountId, ...(exporter === 'Restricted' ? { sid: 'restricted-sign-in',
        provenance: { v: 1, kind: 'restricted_machine', authority: 'account_automation' },
        restrictedMachine: { v: 1, homeId: 'srv_home', machineId: 'source', installationId: 'export-installation' },
      } : {}) });
      const credentials = exporter === 'plain' || exporter === 'Restricted'
        ? { token, encryption: null }
        : { token, encryption: { type: 'legacy' as const, secret: new Uint8Array(32).fill(8) } };
      const claim: HandoffFiniteExportPrepareV1 = {
        handoffId: request.handoffId, sessionId: request.sessionId, root, t: 'session_handoff_finite_export_v1',
        actorAccountId, carrierGrantId: 'grant',
        exporter: { machineId: 'source', installationId: 'export-installation', custodianAccountId: installedAccountId },
        receiver: { machineId: 'target', installationId: 'receiving-installation', custodianAccountId: 'other-account' },
      };
      try {
        const agentBundle = await sourceExportStore.writeAgentBundleFile({ handoffId: request.handoffId,
          agentBundle: { agentId: 'claude', remoteSessionId: 'native-session', transcriptBase64: 'e30K' } });
        await sourceExportStore.save({ handoffId: request.handoffId, sessionId: request.sessionId, sourceMachineId: 'source',
          sourceInstallationId: claim.exporter.installationId, targetMachineId: 'target', exportedAtMs: Date.now(), agentBundle,
          acceptedHandoffAuthorization: { v: 1, token: 'admitted-root', binding: {
            ...root, accountId: actorAccountId, authentication: { kind: 'account', tokenEpoch: 0 }, serverIdentityId: 'srv_home',
            machineId: 'source', custodianAccountId: installedAccountId, installationId: claim.exporter.installationId,
            actionId: 'session.handoff', target: { kind: 'machine', machineId: 'source' },
            handoffAdmission: { sessionId: request.sessionId, sourceMachineId: 'source', targetMachineId: 'target',
              sourceInstallationId: claim.exporter.installationId, targetInstallationId: claim.receiver.installationId,
              targetCustodianAccountId: claim.receiver.custodianAccountId },
          } },
        });
        const input = {
          request: claim, sourceExportStore, lifecycle, credentials, readMachineEncryptionMode: () => encryptionMode,
          context: { machineAdmission: { actorAccountId, ...claim.exporter, role: 'manage', encryptionMode },
            authorization: HANDOFF_FINITE_EXPORT_SERVER_ORIGIN, signal: new AbortController().signal },
          readExpectedReceiverEndpoint: async () => { throw new Error('No receiver lookup is needed'); },
        } satisfies Parameters<typeof prepareSessionHandoffFiniteSourceExport>[0];
        const prepared = prepareSessionHandoffFiniteSourceExport(input);
        if (exporter === 'encrypted Full') {
          await expect(prepared).rejects.toMatchObject({ code: 'handoff_export_forbidden' });
          expect(lifecycle.getState().publishedTransferCount).toBe(0);
        } else {
          await expect(prepared).resolves.toMatchObject({ transferId: agentBundle.transferId });
        }
      } finally {
        await lifecycle.stop();
        await rm(activeServerDir, { recursive: true, force: true });
      }
    });

  it.each(['owned', 'signed'] as const)('checks retained receiver custody on the %s export path', async (authority) => {
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-handoff-export-authority-'));
    const sourceExportStore = createSessionHandoffSourceExportStore({ activeServerDir });
    const lifecycle = createDirectTransferServerLifecycle({ bindPort: 0, listenerClasses: ['loopback_http'] });
    const root = { requestId: 'root-request', requestEnvelopeDigest: 'a'.repeat(43) };
    const claim: HandoffFiniteExportPrepareV1 = { ...(authority === 'signed' ? { root } : {}), t: 'session_handoff_finite_export_v1', handoffId: request.handoffId,
      sessionId: 'session', actorAccountId: 'owner', carrierGrantId: 'grant',
      exporter: { machineId: 'source', installationId: 'export-installation', custodianAccountId: 'owner' },
      receiver: { machineId: 'target', installationId: 'receiving-installation', custodianAccountId: 'owner' },
    };
    const context: NonNullable<Parameters<typeof prepareSessionHandoffFiniteSourceExport>[0]['context']> = {
      machineAdmission: { actorAccountId: 'owner', machineId: 'source', installationId: 'export-installation',
        custodianAccountId: 'owner', role: 'manage', encryptionMode: 'e2ee' },
      authorization: HANDOFF_FINITE_EXPORT_SERVER_ORIGIN, signal: new AbortController().signal,
    };
    try {
      const agentBundle = await sourceExportStore.writeAgentBundleFile({ handoffId: request.handoffId,
        agentBundle: { agentId: 'claude', remoteSessionId: 'native-session', transcriptBase64: 'e30K' } });
      await sourceExportStore.save({ handoffId: request.handoffId, sessionId: 'session', sourceMachineId: 'source',
        sourceInstallationId: 'export-installation', targetMachineId: 'target', exportedAtMs: Date.now(), agentBundle,
        ...(authority === 'signed' ? { acceptedHandoffAuthorization: { v: 1, token: 'admitted-root', binding: {
          ...root, accountId: 'owner', authentication: { kind: 'account', tokenEpoch: 0 }, serverIdentityId: 'srv_home',
          machineId: 'source', custodianAccountId: 'owner', installationId: 'export-installation',
          actionId: 'session.handoff', target: { kind: 'machine', machineId: 'source' },
          handoffAdmission: { sessionId: 'session', sourceMachineId: 'source', targetMachineId: 'target',
            sourceInstallationId: 'export-installation', targetInstallationId: 'receiving-installation', targetCustodianAccountId: 'owner' },
        } } } : {}),
      });
      let expectedEndpoint = 'a'.repeat(64);
      const input = {
        request: claim, context, sourceExportStore, lifecycle,
        credentials: { token: tokenFor({ sub: 'owner' }), encryption: { type: 'legacy' as const, secret: new Uint8Array(32).fill(8) } },
        readMachineEncryptionMode: () => 'e2ee' as const,
        readExpectedReceiverEndpoint: async (target: HandoffFiniteExportPrepareV1['receiver']) => {
          expect(target.machineId).toBe('target');
          return expectedEndpoint;
        },
      };
      for (const mismatch of [{ ...claim, handoffId: 'other-handoff' }, { ...claim, sessionId: 'other-session' },
        { ...claim, receiver: { ...claim.receiver, machineId: 'other-machine' } },
        { ...claim, receiver: { ...claim.receiver, custodianAccountId: 'other-account' } }]) {
        await expect(prepareSessionHandoffFiniteSourceExport({ ...input, request: mismatch }))
          .rejects.toMatchObject({ code: 'handoff_export_forbidden' });
      }
      await expect(prepareSessionHandoffFiniteSourceExport({ ...input, readExpectedReceiverEndpoint: async () => undefined }))
        .rejects.toMatchObject({ code: 'machine_carrier_unavailable' });
      expect(lifecycle.getState().publishedTransferCount).toBe(0);
      const actor = { homeId: 'home', accountId: 'owner' };
      for (const [carrierGrantId, endpointId, oldEndpointId] of [
        [claim.carrierGrantId, 'a'.repeat(64), 'b'.repeat(64)],
        ['after-receiver-restart', 'c'.repeat(64), 'a'.repeat(64)],
      ]) {
        expectedEndpoint = endpointId;
        const prepared = await prepareSessionHandoffFiniteSourceExport({ ...input, request: { ...claim, carrierGrantId } });
        await expect(lifecycle.resolveFiniteTransferApplicationTarget(carrierGrantId, context.signal, actor, oldEndpointId))
          .rejects.toMatchObject({ code: 'transport_identity_mismatch' });
        const transport = await acquireHandoffPayloadTransport({ request,
          openCarrier: async input => {
            if (input.flow !== 'file_transfer') throw new Error('Expected finite transfer');
            await input.prepareAdmittedFiniteTransfer?.('receiver-proof-key');
            const tunnel = await startAdmittedTransferTcpProxy(() =>
              lifecycle.resolveFiniteTransferApplicationTarget(carrierGrantId, context.signal, actor, endpointId));
            return { ...tunnel, finiteAdmission: { ...actor, grantId: carrierGrantId } };
          },
          prepare: async () => ({ kind: 'ready', allowServerRelay: false, carrier: {} as never,
            prepared: { success: true, ...prepared, endpointCandidates: [...prepared.endpointCandidates] } }),
        });
        try {
          const destinationPath = join(activeServerDir, carrierGrantId);
          await transport.requestPayload({ transferId: agentBundle.transferId, destinationPath,
            expectedSizeBytes: agentBundle.sizeBytes, expectedManifestHash: agentBundle.manifestHash });
          expect(await readFile(destinationPath)).toEqual(await readFile(agentBundle.filePath));
        } finally {
          await transport.release();
        }
      }
    } finally {
      await lifecycle.stop();
      await rm(activeServerDir, { recursive: true, force: true });
    }
  });

  it.each(['bundle and seed', 'source refusal', 'carrier closed', 'missing admission', 'stream closed'] as const)(
    'settles handoff with the real prepare result for %s', async mode => {
    const listener = createDirectTransferServerLifecycle({ bindPort: 0, listenerClasses: ['loopback_http'] });
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-handoff-transport-result-'));
    const code = 'filesystem_identity_custody_unavailable';
    let openedBundle = false;
    const admission = { homeId: 'home', accountId: 'owner', grantId: 'admitted-handoff-grant' };
    const openManifests: unknown[] = [];
    const fetchHttp = globalThis.fetch;
    const httpBoundary = vi.spyOn(globalThis, 'fetch').mockImplementation(async (request, init) => {
      if (mode === 'stream closed') {
        throw new TypeError('fetch failed', { cause: Object.assign(new Error(activeServerDir), { code: 'UND_ERR_SOCKET' }) });
      }
      const response = await fetchHttp(request, init);
      if (response.ok && new URL(String(request)).pathname.endsWith('/open')) {
        openManifests.push(await response.clone().json());
        openedBundle = true;
      }
      return response;
    });
    const log = vi.spyOn(logger, 'warnLocalFile');
    let tunnel: Awaited<ReturnType<typeof startAdmittedTransferTcpProxy>> | undefined;
    try {
      const payloadSource = mode === 'source refusal' ? { ...bundle, assertCurrentAuthority: async () => {
        if (openedBundle) throw Object.assign(new Error('Filesystem identity custody unavailable'), { code });
      } } : bundle;
      const publication = await listener.publishTransferWhenReady({ transferId: bundleId, payloadSource,
        finiteCarrierGrantId: admission.grantId,
        onDemandScope: { maxResolvedTransfers: 1, allowTransferId: id => id === managedSeedId, resolvePayloadSourceOnOpen: async () => seed },
      });
      // The native TCP tunnel and Home request are the transport boundaries. The actual HTTP
      // listener, on-demand seed publication, encrypted stream, and receiving file sink run here.
      const acquireTransport = () => acquireHandoffPayloadTransport({ request,
        openCarrier: async input => {
          if (input.flow !== 'file_transfer') throw new Error('Expected finite transfer');
          await input.prepareAdmittedFiniteTransfer?.('receiver-proof-key');
          if (mode === 'carrier closed') throw Object.assign(new Error(activeServerDir), { code: 'transport_closed' });
          if (mode === 'missing admission') return {
            localPort: 0, observedPath: 'unknown', finiteAdmission: { ...admission, grantId: '' }, close: async () => {},
          };
          tunnel = await startAdmittedTransferTcpProxy(() => listener.resolveFiniteTransferApplicationTarget(admission.grantId, new AbortController().signal, admission));
          return { ...tunnel, finiteAdmission: admission,
            ...(mode === 'stream closed' ? { readFailureDiagnostic: async () => ({
              closingSide: 'peer_or_transport', closingStage: 'stream_decision',
            } as const) } : {}),
          };
        },
        prepare: async carrierPublicKey => {
          expect(carrierPublicKey).toBe('receiver-proof-key');
          return { kind: 'ready', allowServerRelay: true, carrier: {} as never,
            prepared: { success: true, transferId: bundleId, sizeBytes: bundle.payload.length, manifestHash: await resolveTransferPayloadManifestHash(bundle),
              expiresAt: publication.expiresAt, endpointCandidates: [...publication.endpointCandidates] } };
        },
      });
      if (mode !== 'bundle and seed') {
        const jobId = 'prepare-finite-handoff';
        const prepareJobStore = createSessionHandoffPrepareTargetJobStore({ activeServerDir });
        await runSessionHandoffPrepareTargetJob({
          activeServerDir, jobId, handoffId: request.handoffId, createdAtMs: 1, request,
          actualTransportStrategy: 'direct_peer',
          pendingStatus: { handoffId: request.handoffId, jobId, status: 'pending', phase: 'staging_target', recoveryActions: [] },
          prepareJobStore, sourceExportStore: createSessionHandoffSourceExportStore({ activeServerDir }),
          prepareTargetJobLeaseOwnerId: `test:${process.pid}`, acquirePayloadTransport: acquireTransport,
          importSessionBundle: async () => { throw new Error('The peer refused the bundle'); },
        });
        const readResult = createSessionHandoffPrepareTargetResultGetActionHandler({ prepareJobStore,
          readPersistedPrepareJob, isTerminalHandoffStatus, invalidRequest: () => ({ ok: false, errorCode: 'invalid_request' }) });
        const result = await readResult({ handoffId: request.handoffId });
        if (mode === 'source refusal') {
          expect(result).toMatchObject({ ok: false, errorCode: code });
          return;
        }
        const [stage, originalCode] = mode === 'carrier closed' ? ['carrier_open', 'transport_closed']
          : mode === 'missing admission' ? ['envelope_binding', 'machine_carrier_unavailable']
            : ['stream_decision', 'UND_ERR_SOCKET'];
        const phase = `session_handoff.prepare_transport.${stage}`;
        expect(SessionHandoffPrepareTargetResultGetResponseSchema.parse(result)).toMatchObject({
          ok: false, errorCode: 'transport_unavailable', error: 'The handoff transfer is unavailable',
          failureCause: { phase, errorCode: originalCode } });
        expect(await prepareJobStore.read(jobId)).toMatchObject({ failureCause: { phase, errorCode: originalCode } });
        expect(log.mock.calls.filter(([line]) => line === '[session-handoff] Target prepare transport failed')).toEqual([
          ['[session-handoff] Target prepare transport failed', { handoffId: request.handoffId, stage: phase, code: originalCode }],
        ]);
        expect(JSON.stringify(result)).not.toContain(activeServerDir);
        return;
      }
      const transport = await acquireTransport();
      expect(transport.strategy).toBe('direct_peer');
      await expectPayloads(transport);
      expect(openManifests).toHaveLength(2);
      for (const [manifest, transferId] of [[openManifests[0], bundleId], [openManifests[1], managedSeedId]] as const) {
        expect(manifest).toMatchObject({ transferId });
        expect(manifest).toHaveProperty('encryptedDataKeyEnvelopeBase64', expect.any(String));
      }
    } finally {
      log.mockRestore();
      httpBoundary.mockRestore();
      await tunnel?.close();
      await listener.stop();
      await rm(activeServerDir, { recursive: true, force: true });
    }
  });

  it.each(['standard_only', 'iroh_unavailable', 'iroh_unreachable'] as const)('reports transport unavailable after same-Account %s', async mode => {
    await expect(acquireHandoffPayloadTransport({ request,
      openCarrier: async input => {
        if (input.flow !== 'file_transfer') throw new Error('Expected finite transfer');
        await input.prepareAdmittedFiniteTransfer?.('receiver-proof-key');
        if (mode === 'iroh_unreachable') throw Object.assign(new Error('endpoint unreachable'), { code: 'transport' });
        throw machineCarrierUnavailableError();
      },
      prepare: async () => ({ kind: 'unavailable', allowServerRelay: true }),
    })).rejects.toMatchObject({ code: 'transport_unavailable' });
  });

  it('refuses the classical relay for protected exports when carrier preparation cannot complete', async () => {
    await expect(acquireHandoffPayloadTransport({
      request: { ...request, allowServerRoutedFallback: true },
      openCarrier: async input => {
        await input.prepareAdmittedFiniteTransfer?.('receiver-proof-key');
        throw machineCarrierUnavailableError();
      },
      prepare: async () => ({ kind: 'unavailable', allowServerRelay: true }),
    })).rejects.toMatchObject({ code: 'transport_unavailable' });
  });

  it.each(['standard_only', 'iroh_unavailable', 'iroh_unreachable'] as const)('reports transport unavailable after cross-Account %s', async mode => {
    await expect(acquireHandoffPayloadTransport({
      request: { ...request, allowServerRoutedFallback: true },
      openCarrier: async input => {
        if (input.flow !== 'file_transfer') throw new Error('Expected finite transfer');
        await input.prepareAdmittedFiniteTransfer?.('receiver-proof-key');
        if (mode === 'iroh_unreachable') throw Object.assign(new Error('endpoint unreachable'), { code: 'transport' });
        throw machineCarrierUnavailableError();
      },
      prepare: async () => ({ kind: 'unavailable', allowServerRelay: false }),
    })).rejects.toMatchObject({ code: 'transport_unavailable' });
  });
});
