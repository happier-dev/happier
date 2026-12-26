import { installationRecipientAnswerFixture } from '../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { createHash } from 'node:crypto';
import sodium from 'libsodium-wrappers';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  MachineServiceRowV1Schema,
  MachineServicesDiscoveryResultV1Schema,
  MachineServicesListResultV1Schema,
} from '@happier-dev/protocol';
import { ExternalActionExecutionAuthorizationRequestV1Schema, ExternalActionRequestEnvelopeV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import type { PluginUiHostReadReferenceV1 } from '@happier-dev/protocol/plugins/ui/client';
import { resolvePluginUiHostReadActionIdV1 } from '@happier-dev/protocol/plugins/ui/subscriptions';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';

import { flushHookEffects, renderHook, standardCleanup } from '@/dev/testkit';
import { createHydratedPlainMachineFixture, createMachineReadBatchResponseFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installHostResourceWatchSocket, type SelectResourceWatchFixture } from '@/components/projects/deployments/resourceWatchSocket.testFixture';
import { initializeRealAppRuntimeForTests } from '@/dev/testkit/harness/realAppRuntimeHarness';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';

const machineTransport = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', async () => {
  const { createServerScopedMachineRpcBoundaryMock } = await import('@/dev/testkit/mocks/serverScopedRpc');
  return createServerScopedMachineRpcBoundaryMock(machineTransport.rpc);
});
vi.mock('@/sync/ops/actions/frontDoorRuntimeActionExecutor', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/sync/ops/actions/frontDoorRuntimeActionExecutor')>();
  const { createFrontDoorActionExecuteForVitest } = await import('@/dev/testkit/harness/frontDoorActionExecutorBoundary');
  return { ...original, createFrontDoorActionExecute: createFrontDoorActionExecuteForVitest(original) };
});

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
await import('@/sync/ops/actions/defaultActionExecutor');

const SERVER_URL = 'http://happier-agent-qa-dbw-ui-compose-1126.localhost:3018';
const HOME_IDENTITY_ID = 'srv_LS41VXLeny45rit3HXlHj4deP32B7W01';
const ACCOUNT_ID = 'owner-account';
const MACHINE_ID = '53092066-bf88-4993-b450-dd20ca370cc1';

type Envelope = ReturnType<typeof ExternalActionRequestEnvelopeV1Schema.parse>;

describe('Machine Services portable Home identity (profile ID !== serverIdentityId)', () => {
  let profileId = '';
  const resourceWatches = new Map<string, SelectResourceWatchFixture>();
  let resourceSocket: ReturnType<typeof installHostResourceWatchSocket> | null = null;

  function installationKeys() {
    const { publicKey, privateKey } = sodium.crypto_sign_seed_keypair(new Uint8Array(32).fill(29));
    return { publicKey, secretKey: privateKey };
  }

  function answerStrictDaemonAction(
    actionId: string,
    execute: (envelope: Envelope) => ActionExecuteResult | Promise<ActionExecuteResult>,
  ) {
    const path = `/v1/actions/${actionId}`;
    homes.answer(profileId, `${path}/execution-authorization`, {
      select: (body) => {
        const envelope = ExternalActionRequestEnvelopeV1Schema.parse((body as { envelope: unknown }).envelope);
        return {
          body: {
            v: 1,
            token: 'strict-daemon-admission',
            installationRecipient: installationRecipientAnswerFixture(installationKeys(), 'installation-1'),
            binding: {
              serverIdentityId: HOME_IDENTITY_ID,
              accountId: ACCOUNT_ID,
              authentication: { kind: 'account', tokenEpoch: 0 },
              actionId,
              requestId: envelope.requestId,
              target: { kind: 'machine', machineId: MACHINE_ID },
              machineId: MACHINE_ID,
              installationId: 'installation-1',
              custodianAccountId: ACCOUNT_ID,
              accountEncryptionMode: 'plain',
              requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
            },
          },
        };
      },
    });
    homes.answer(profileId, path, {
      select: async (body) => {
        const authorized = ExternalActionExecutionAuthorizationRequestV1Schema.safeParse(body);
        const envelope = ExternalActionRequestEnvelopeV1Schema.parse(authorized.success ? authorized.data.envelope : body);
        // Real daemon admission only knows its own Home identity (never the UI's local profile ID).
        const wireInput = envelope.input as Readonly<{ serverId?: unknown }>;
        if (wireInput?.serverId !== HOME_IDENTITY_ID) {
          return {
            body: {
              v: 1,
              actionId,
              requestId: envelope.requestId,
              execution: {
                ok: false,
                errorCode: 'server_target_mismatch',
                error: 'server_target_mismatch',
                requestId: envelope.requestId,
                effectAttempted: false,
              },
            },
          };
        }
        return {
          body: {
            v: 1,
            actionId,
            requestId: envelope.requestId,
            execution: await execute(envelope),
          },
        };
      },
    });
  }

  function answerStrictDaemonServiceList(services: ReturnType<typeof MachineServiceRowV1Schema.parse>[]) {
    const snapshot = MachineServicesListResultV1Schema.parse({ kind: 'snapshot', services });
    const bytes = Buffer.from(JSON.stringify(snapshot));
    const digest = `sha256:${createHash('sha256').update(bytes).digest('hex')}` as const;

    answerStrictDaemonAction('machines.services.list', (envelope) => {
      const continuation = envelope.resourceContinuation;
      if (!continuation) return { ok: true, result: snapshot };
      const reference = continuation.params.resource as PluginUiHostReadReferenceV1;
      if (reference.hostRead !== 'machines.services.list' || reference.input.serverId !== HOME_IDENTITY_ID) {
        return {
          ok: false,
          errorCode: 'server_target_mismatch',
          error: 'server_target_mismatch',
          requestId: envelope.requestId,
          effectAttempted: false,
        };
      }
      if (continuation.method !== RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_READ) {
        throw new Error(`Unexpected continuation method: ${continuation.method}`);
      }
      return {
        ok: true,
        result: {
          ok: true,
          resource: reference,
          contentType: 'application/json',
          bytesBase64: bytes.toString('base64'),
          digest,
        },
      };
    });

    resourceWatches.set('machines.services.list', (reference) => {
      if (reference.hostRead !== 'machines.services.list' || reference.input.serverId !== HOME_IDENTITY_ID) {
        throw new Error(`Expected canonical Home serverIdentityId on resource watch, got ${JSON.stringify(reference.input)}`);
      }
      return {
        actionId: 'machines.services.list',
        digest: () => digest,
        onOpen() {},
        onDisconnect() {},
      };
    });
  }

  beforeEach(async () => {
    await homes.reset();
    machineTransport.rpc.mockReset();
    await initializeRealAppRuntimeForTests();
    installHomeGovernanceBoundaries(homes);
    resourceSocket = installHostResourceWatchSocket((reference) => {
      const actionId = resolvePluginUiHostReadActionIdV1(reference.hostRead);
      const selectWatch = resourceWatches.get(actionId);
      if (!selectWatch) throw new Error(`Unexpected Resource watch: ${actionId}`);
      return selectWatch(reference);
    });
    profileId = await homes.addHome({
      name: 'QA Local Stack',
      serverUrl: SERVER_URL,
      serverIdentityId: HOME_IDENTITY_ID,
      accountId: ACCOUNT_ID,
      currentAccount: true,
      active: true,
    });
    expect(profileId).not.toBe(HOME_IDENTITY_ID);

    await sodium.ready;
    const machine = createHydratedPlainMachineFixture({
      id: MACHINE_ID,
      accountId: ACCOUNT_ID,
      machine: {
        activeAt: Date.now(),
        isShared: false,
        installationId: 'installation-1',
        installationPublicKey: encodeBase64(installationKeys().publicKey, 'base64'),
      },
    });
    const row = createPlainMachineRowFixture({ id: MACHINE_ID, accountId: ACCOUNT_ID, machine });
    homes.answer(profileId, 'POST /v1/machines/read-batch', {
      select: async (input) => ({
        body: await createMachineReadBatchResponseFixture(input, () => row).json(),
      }),
    });
    const { TokenStorage } = await import('@/auth/storage/tokenStorage');
    const { restoreConnectionToActiveServer } = await import('@/sync/runtime/orchestration/connectionManager');
    const credentials = await TokenStorage.getCredentialsForServerUrl(SERVER_URL, { serverId: profileId });
    if (!credentials) throw new Error('Expected Home credentials');
    await restoreConnectionToActiveServer(credentials);
    await act(async () => {
      await publishMachineInventoryForTest({ serverId: profileId, accountId: ACCOUNT_ID }, [machine]);
    });
  });

  afterEach(async () => {
    standardCleanup();
    resourceSocket?.mockRestore();
    resourceSocket = null;
    resourceWatches.clear();
    await homes.reset();
  });

  it('sends canonical Home serverIdentityId for machines.services.discovery and machines.services.watch when UI profile ID differs', async () => {
    const candidateId = JSON.stringify(['happier.machine.services', 'systemd', 'user/owned-qa-unit.service']);
    const discoverySnapshot = MachineServicesDiscoveryResultV1Schema.parse({
      kind: 'snapshot',
      failures: [],
      candidates: [{
        candidateId,
        name: 'owned-qa-unit.service',
        adapter: { pluginId: 'happier.machine.services', localId: 'systemd' },
        nativeResourceId: 'user/owned-qa-unit.service',
        revision: 'rev-1',
        observation: { phase: 'running', readiness: 'not_reported', endpoint: null },
      }],
    });
    const receivedDiscoveryInputs: unknown[] = [];
    const receivedWatchInputs: unknown[] = [];

    answerStrictDaemonAction('machines.services.discovery', (envelope) => {
      receivedDiscoveryInputs.push(envelope.input);
      return { ok: true, result: discoverySnapshot };
    });
    answerStrictDaemonAction('machines.services.watch', (envelope) => {
      receivedWatchInputs.push(envelope.input);
      return { ok: true, result: { kind: 'selection', outcomes: [{ candidateId, result: { kind: 'applied', revision: 'rev-2' } }] } };
    });

    const { useMachineServiceWatch } = await import('./useMachineServiceWatch');
    const hook = await renderHook(() => useMachineServiceWatch({ serverId: profileId, machineId: MACHINE_ID, active: true }));
    try {
      await vi.waitFor(() => expect(hook.getCurrent().discovery).toMatchObject({
        kind: 'listed',
        candidates: [{ candidateId, name: 'owned-qa-unit.service' }],
      }));
      expect(receivedDiscoveryInputs).toEqual([{ serverId: HOME_IDENTITY_ID, machineId: MACHINE_ID }]);

      let watched = false;
      await act(async () => {
        const { machineServiceWatchChoices } = await import('./machineServicesPresentation');
        if (discoverySnapshot.kind !== 'snapshot') throw new Error('Expected discovery snapshot');
        watched = await hook.getCurrent().watch(machineServiceWatchChoices(discoverySnapshot.candidates, []));
      });
      expect(watched).toBe(true);
      expect(hook.getCurrent().outcome).toBeNull();
      expect(receivedWatchInputs).toEqual([{
        serverId: HOME_IDENTITY_ID,
        machineId: MACHINE_ID,
        selection: [{ candidateId, expectedRevision: 'rev-1' }],
        lifecyclePurpose: 'development',
      }]);
    } finally {
      await hook.unmount();
    }
  });

  it('sends canonical Home serverIdentityId for machines.services.list when UI profile ID differs', async () => {
    const ownedRow = MachineServiceRowV1Schema.parse({
      serviceId: 'owned-qa-unit',
      name: 'owned-qa-unit.service',
      authority: 'machine',
      lifecyclePurpose: 'development',
      generation: 'gen-1',
      state: 'running',
      watchId: 'watch-owned-qa-unit',
      watchRevision: 'rev-2',
      capabilities: { exec: true, start: true, stop: true, restart: true, logs: true, accounting: true },
    });
    answerStrictDaemonServiceList([ownedRow]);

    const { useMachineServicesList } = await import('./useMachineServicesList');
    const hook = await renderHook(() => useMachineServicesList({ serverId: profileId, machineId: MACHINE_ID, active: true }));
    try {
      await vi.waitFor(async () => {
        await flushHookEffects();
        expect(hook.getCurrent().rows?.map((row) => row.serviceId)).toEqual(['owned-qa-unit']);
      });
      expect(hook.getCurrent().error).toBeNull();
    } finally {
      await hook.unmount();
    }
  });

  it('still refuses a genuinely foreign serverId with server_target_mismatch (never rewrites cross-Home targets)', async () => {
    answerStrictDaemonAction('machines.services.discovery', () => ({
      ok: true,
      result: { kind: 'snapshot', candidates: [], failures: [] },
    }));
    const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
    const executor = createDefaultActionExecutor();
    const foreign = await executor.execute(
      'machines.services.discovery',
      { serverId: 'srv_foreign_other_home', machineId: MACHINE_ID },
      { surface: 'ui', serverId: profileId, expectedAccountId: ACCOUNT_ID },
    );
    expect(foreign).toMatchObject({ ok: false, errorCode: 'server_target_mismatch' });
  });
});
