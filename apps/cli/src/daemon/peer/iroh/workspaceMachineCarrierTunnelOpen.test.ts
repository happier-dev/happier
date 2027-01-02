import { readInstallationMlDsa65PublicKey } from '@/daemon/identity/readInstallationMlDsa65PublicKey';
import { randomBytes } from 'node:crypto';
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { deriveMlDsa65PublicKey, signMlDsa65 } from '@happier-dev/protocol/crypto/mlDsa65';
import { createFiniteTransferRecipient } from '@happier-dev/transfers/node';
import { IrohError } from '@happier-dev/iroh-native/node';

import {
  createDirectRouteGrantSigningInputV2,
  type DirectRouteGrantRequestV2,
} from '@happier-dev/protocol';
import {
  IROH_MACHINE_ADMISSION_PATH,
  IROH_MACHINE_APPLICATION_CAPABILITY_HEADER,
  IROH_MACHINE_APPLICATION_PORT_HEADER,
  IROH_MACHINE_REMOTE_ENDPOINT_HEADER,
} from '@happier-dev/iroh-native/node';
import { DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1 } from '@happier-dev/protocol/account/settings/sessionAgentSpawnPolicyV1';
import { DEFAULT_SESSION_AGENT_START_ALLOW_LISTS_V1 } from '@happier-dev/protocol/account/settings/sessionAgentStartAllowListsV1';
import { commitArmedActionOperandV1 } from '@happier-dev/protocol/automations/armedActionCommitmentV1';
import { deriveArmedWorkflowProjectFilesCopySourceKeyV1, verifyArmedWorkflowProjectFilesCopySourceV1 } from '@happier-dev/protocol/automations/automationArmedWorkflowMaterialV1';
import { MACHINE_ENDPOINT_PROOF_REQUIRED } from '@happier-dev/protocol/connectivity/iroh/endpointDescriptorV1';
import { deriveAccountMlDsa65PublicKey } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { deriveAccountSigningSeedV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { signRestrictedArmingDelegationV1 } from '@happier-dev/protocol/deployments/machineSecretGrantV1';
import { signMachineInstallationBindingV2, MachineInstallationBindingV2Schema } from '@happier-dev/protocol/machines/identity/machineInstallationBindingV1';
import { SESSION_PROJECT_FILES_OPEN_CHILDREN_V1 } from '@happier-dev/protocol/sessions/creation/sessionProjectFilesOpenV1';
import { SocketRpcWorkflowProjectFilesCopyOperandV1Schema } from '@happier-dev/protocol/socketRpc';
import { configuration, reloadConfiguration } from '@/configuration';
import { createManagedSessionDirectories } from '@/session/creation/managedSessionDirectories';
import { readInstallationXWingPublicKey } from '@/daemon/identity/readInstallationXWingPublicKey';
import { readOrCreateInstallationIdentity } from '@/daemon/identity/store';
import { createScheduledProjectWorkspaceCopy } from '@/daemon/workflows/copyScheduledProjectWorkspace';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { createServerUrlServerFeaturesSnapshotStore } from '@/features/serverFeaturesSnapshotStore';
import { resolvePeerMediationTrustRoots } from '../mediation/resolvePeerMediationTrustRoots';
import { createPeerMediationLoopbackApp } from '../mediation/loopback/server';
import { startAdmittedTransferTcpProxy } from '@/machines/transfer/admittedTransferTcpProxy.testkit';
import { createDirectTransferServerLifecycle } from '@/machines/transfer/directTransferServerLifecycle';
import { createBufferTransferPayloadSource, resolveTransferPayloadManifestHash } from '@/machines/transfer/transferPayloadSource';
import type {
  FiniteTransferMachineTunnel,
  WorkspaceSyncMachineTunnel,
  WorkspaceSyncMachineTunnelOpenInput,
} from '@/workspaces/sync/workspaceSyncMachineCarrierStream';
import { BrokerProtocolError } from '@/workspaces/sync/transport/workspaceSyncBrokerProtocol';
import { createDirectTransferCopy, fetchDirectTransferPayloadViaCarrier } from '@/workspaces/sync/directTransferSeedClient';
import { publishAdmittedScheduledProjectFiles, receiveScheduledProjectFiles } from '@/daemon/workflows/scheduledProjectFilesTransfer';
import { createTestGitScmBackendRegistry, runGit } from '@/scm/rpc/__tests__/testRpcHarness';
import {
  createMachineEndpointProof, readExpectedMachineEndpoint, type MachineCarrierTransportOpenInput,
} from './machineCarrier';
import { createWorkspaceMachineCarrierTunnelOpen } from './workspaceMachineCarrierTunnelOpen';

function base64url(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('base64url');
}

/** Two Machines with the real transfer listeners, admission route and grant checks; only the native stream is replaced. */
async function twoMachines(homeId = 'home-1', onFileConnectionAdmitted?: () => void) {
  const signingKeyPair = { publicKey: deriveMlDsa65PublicKey(new Uint8Array(32).fill(106)), secretKey: new Uint8Array(32).fill(106) };
  const trustRoots = [{ keyId: 'key-1', publicKey: base64url(signingKeyPair.publicKey) }];
  const copyingEndpointId = 'a'.repeat(64);
  const sourceEndpointId = 'b'.repeat(64);
  const clock = { nowMs: 2_000 };
  const directory = await mkdtemp(join(tmpdir(), 'happier-first-copy-carrier-'));
  const sourceLifecycle = createDirectTransferServerLifecycle({ bindPort: 0, listenerClasses: ['loopback_http'] });
  const copyingLifecycle = createDirectTransferServerLifecycle({ bindPort: 0, listenerClasses: ['loopback_http'] });
  const app = createPeerMediationLoopbackApp({
    nowMs: () => clock.nowMs, trustRoots,
    expected: { accountId: 'source-account', machineId: 'machine-source', flowKind: 'bounded_transfer',
      routeKind: 'loopback_direct', endpointFingerprint: 'loopback-endpoint' },
    irohMachineAdmission: { localEndpointId: sourceEndpointId, role: 'acceptor', allowedFlows: ['finite_transfer'],
      resolveApplicationTarget: ({ handshake, signal, authenticatedRemoteEndpointId }) => sourceLifecycle.resolveFiniteTransferApplicationTarget(
        handshake.grant.payload.grantId, signal, { homeId, accountId: handshake.accountId }, authenticatedRemoteEndpointId) },
  });
  const admissions: { accountId: string; status: number }[] = [];
  const grants: string[] = [];
  const tunnels: { close(): Promise<void> }[] = [];
  const sourceEndpoint = { protocolVersions: [1], endpointId: sourceEndpointId, directAddresses: ['10.0.0.2:7777'] };
  const mintGrant = async (accountId: string, { kind, ttlMs: _ttlMs, ...binding }: Extract<DirectRouteGrantRequestV2, { kind: 'ephemeral_ml_dsa_65' }>) => {
    const grantId = `grant-${accountId}-${grants.length}`;
    grants.push(grantId);
    const payload = { ...binding, grantId, accountId, iat: clock.nowMs - 1_000, exp: clock.nowMs + 299_000,
      aud: 'happier-daemon-route-grant' as const, proofKind: kind };
    return { payload, signature: { keyId: 'key-1', alg: 'ml-dsa-65' as const, valueBase64Url: base64url(signMlDsa65(
      Buffer.from(createDirectRouteGrantSigningInputV2(payload), 'utf8'), signingKeyPair.secretKey)) } };
  };
  const admitCopy = async (ephemeralPublicKeyBase64Url: string) => ({
    endpoint: sourceEndpoint,
    grant: await mintGrant('source-account', {
      v: 2, kind: 'ephemeral_ml_dsa_65', machineId: 'machine-source', routeKind: 'iroh_peer', flowKind: 'bounded_transfer',
      endpointFingerprint: sourceEndpointId, ttlMs: 300_000, scope: { kind: 'bounded_transfer', mode: 'carrier' }, ephemeralPublicKeyBase64Url,
      iroh: { initiator: { kind: 'machine', machineId: 'machine-copying', endpointId: copyingEndpointId },
        target: { machineId: 'machine-source', endpointId: sourceEndpointId }, operationKind: 'finite_transfer' },
    }),
  });
  const openFor = (accountId: string, resolveTrustRoots = () => trustRoots,
    controlPlane?: Pick<Parameters<typeof createWorkspaceMachineCarrierTunnelOpen>[0], 'readTargetMachine' | 'mintGrant'>,
  ) => createWorkspaceMachineCarrierTunnelOpen({
    accountId, localMachineId: 'machine-copying', nowMs: () => clock.nowMs,
    resolveTrustRoots, resolveVerifiedHomeId: async () => homeId,
    runtime: { available: true, endpoint: { endpointId: copyingEndpointId },
      // Like the native finite tunnel, every local connection asks for its own admission and closes when refused.
      openTunnel: async (request: MachineCarrierTransportOpenInput) => {
        const tunnel = await startAdmittedTransferTcpProxy(async () => {
          const response = await app.inject({ method: 'POST', url: IROH_MACHINE_ADMISSION_PATH, payload: request.handshake,
            headers: { [IROH_MACHINE_REMOTE_ENDPOINT_HEADER]: copyingEndpointId } });
          admissions.push({ accountId, status: response.statusCode });
          if (response.statusCode !== 204) throw new Error('Carrier admission refused');
          onFileConnectionAdmitted?.();
          return { port: Number(response.headers[IROH_MACHINE_APPLICATION_PORT_HEADER.toLowerCase()]),
            localCapability: String(response.headers[IROH_MACHINE_APPLICATION_CAPABILITY_HEADER.toLowerCase()]) };
        });
        tunnels.push(tunnel);
        return { ...tunnel, remoteEndpointId: sourceEndpointId };
      } } as never,
    readTargetMachine: async id => ({ id, operationProtocolCapabilitiesRevision: 1, operationProtocolCapabilities: {
      irohMachineEndpoint: sourceEndpoint } }),
    mintGrant: request => mintGrant(accountId, request),
    ...controlPlane,
  });
  return { clock, directory, copyingEndpointId, sourceLifecycle, copyingLifecycle, admissions, grants, tunnels, openFor, admitCopy, trustRoots,
    stop: async () => {
      await app.close();
      await Promise.all([sourceLifecycle.stop(), copyingLifecycle.stop(), ...tunnels.map(tunnel => tunnel.close())]);
      await rm(directory, { recursive: true, force: true });
    } };
}

describe('createWorkspaceMachineCarrierTunnelOpen', () => {
  it('opens a reverse seed with the admitted writer account and refuses another account at ingress', async () => {
    const signingKeyPair = { publicKey: deriveMlDsa65PublicKey(new Uint8Array(32).fill(105)), secretKey: new Uint8Array(32).fill(105) };
    const localEndpointId = 'a'.repeat(64);
    const targetEndpointId = 'b'.repeat(64);
    const trustRoots = [{ keyId: 'key-1', publicKey: base64url(signingKeyPair.publicKey) }];
    const endpoint = { endpointId: targetEndpointId, directAddresses: ['10.0.0.2:7777'] };
    const app = createPeerMediationLoopbackApp({
      nowMs: () => 2_000,
      expected: {
        accountId: 'writer-account', machineId: 'machine-target',
        flowKind: 'bounded_transfer', routeKind: 'loopback_direct', endpointFingerprint: 'loopback-endpoint',
      },
      trustRoots,
      irohMachineAdmission: {
        localEndpointId: targetEndpointId,
        role: 'acceptor',
        allowedFlows: ['finite_transfer'],
        resolveApplicationTarget: () => ({ port: 48123 }),
      },
    });
    const openTunnel = vi.fn(async (request: Parameters<
      Extract<Parameters<typeof createWorkspaceMachineCarrierTunnelOpen>[0]['runtime'], { available: true }>['openTunnel']
    >[0]) => {
      // Replace the native dial with the receiving daemon's real admission route.
      const response = await app.inject({
        method: 'POST',
        url: IROH_MACHINE_ADMISSION_PATH,
        headers: { [IROH_MACHINE_REMOTE_ENDPOINT_HEADER]: localEndpointId },
        payload: request.handshake,
      });
      const port = response.headers[IROH_MACHINE_APPLICATION_PORT_HEADER.toLowerCase()];
      if (response.statusCode !== 204) {
        expect(port).toBeUndefined();
        throw Object.assign(new Error('Carrier admission refused'), { status: response.statusCode });
      }
      return {
        localPort: Number(port),
        localCapability: 'd'.repeat(64),
        remoteEndpointId: targetEndpointId,
        observedPath: 'direct' as const,
        close: async () => undefined,
      };
    });
    const readTargetMachine = vi.fn(async () => null);
    const mintGrant = vi.fn();
    const open = createWorkspaceMachineCarrierTunnelOpen({
      accountId: 'installed-account',
      localMachineId: 'machine-source',
      runtime: { available: true, endpoint: { endpointId: localEndpointId }, openTunnel } as never,
      resolveTrustRoots: () => trustRoots,
      resolveVerifiedHomeId: async () => 'home-1',
      readTargetMachine,
      mintGrant,
      nowMs: () => 2_000,
    });
    const openPreparedTransfer = (accountId: string) => open({
      flow: 'file_transfer',
      sourceMachineId: 'machine-source',
      targetMachineId: 'machine-target',
      async prepareAdmittedFiniteTransfer(ephemeralPublicKeyBase64Url) {
        const payload = {
          v: 2 as const,
          grantId: 'prepared-seed',
          accountId,
          machineId: 'machine-target',
          routeKind: 'iroh_peer' as const,
          flowKind: 'bounded_transfer' as const,
          endpointFingerprint: targetEndpointId,
          scope: { kind: 'bounded_transfer' as const, mode: 'carrier' as const },
          iat: 1_000,
          exp: 301_000,
          aud: 'happier-daemon-route-grant' as const,
          proofKind: 'ephemeral_ml_dsa_65' as const,
          ephemeralPublicKeyBase64Url,
          iroh: {
            initiator: { kind: 'machine' as const, machineId: 'machine-source', endpointId: localEndpointId },
            target: { machineId: 'machine-target', endpointId: targetEndpointId },
            operationKind: 'finite_transfer' as const,
          },
        };
        return { endpoint, grant: { payload, signature: {
          keyId: 'key-1',
          alg: 'ml-dsa-65' as const,
          valueBase64Url: base64url(signMlDsa65(
            Buffer.from(createDirectRouteGrantSigningInputV2(payload), 'utf8'),
            signingKeyPair.secretKey,
          )),
        } } };
      },
    });

    try {
      await expect(openPreparedTransfer('writer-account')).resolves.toMatchObject({ localPort: 48123 });
      await expect(openPreparedTransfer('foreign-account')).rejects.toMatchObject({ status: 403 });
      expect(readTargetMachine).not.toHaveBeenCalled();
      expect(mintGrant).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });

  it.each(['plain', 'installation key', 'restricted installation key'] as const)('materializes fresh scheduled files using %s', async mode => {
    const { clock, directory, sourceLifecycle, admissions, openFor, admitCopy, trustRoots, stop } = await twoMachines();
    const sourcePath = join(directory, 'project');
    const registry = createTestGitScmBackendRegistry();
    const recipient = mode === 'plain' ? undefined : await createFiniteTransferRecipient();
    try {
      await mkdir(sourcePath);
      await writeFile(join(sourcePath, 'workspace.txt'), 'original');
      runGit(sourcePath, ['init', '--initial-branch=main']);
      runGit(sourcePath, ['add', 'workspace.txt']);
      runGit(sourcePath, ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-m', 'Initial']);
      let openTunnel = openFor('source-account');
      if (mode === 'restricted installation key') {
        const claims = {
          sub: 'source-account', sid: 'installed-sign-in',
          provenance: { v: 1, kind: 'restricted_machine', authority: 'account_automation' },
          restrictedMachine: { v: 1, homeId: 'srv_eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee', machineId: 'machine-copying', installationId: 'installation' },
        };
        const token = `header.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.signature`;
        const publicFeatures = { features: {}, capabilities: { serverIdentity: { serverIdentityId: 'srv_eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee' },
          machines: { peerMediation: { grantSigningKeys: trustRoots } } } };
        vi.stubGlobal('fetch', async (request: Parameters<typeof fetch>[0], init?: RequestInit) => {
          const url = new URL(String(request));
          if (url.pathname === '/v1/features' && !new Headers(init?.headers).has('Authorization')) {
            return Response.json(publicFeatures);
          }
          // The installed restricted sign-in cannot read the full authenticated projection.
          if (url.pathname === '/v1/features/authenticated') return new Response(null, { status: 403 });
          throw new Error('Unexpected Home request');
        });
        const features = createServerUrlServerFeaturesSnapshotStore({ serverUrl: 'https://restricted-copy-home.test', token });
        try {
          await features.refresh();
        } finally {
          vi.unstubAllGlobals();
        }
        openTunnel = openFor('source-account', () => [...resolvePeerMediationTrustRoots(features.getSnapshot(), clock.nowMs, token)]);
      }
      const copy = async (runId: string) => {
        const operationId = `copy-${runId}`;
        return await receiveScheduledProjectFiles({
          runId, operationId, activeServerDir: directory, sourceMachineId: 'machine-source',
          receiverMachineId: 'machine-copying', openTunnel, recipient, registry,
          request: async publicKey => ({
            result: await publishAdmittedScheduledProjectFiles({
              source: { serverId: 'home-1', machineId: 'machine-source', source: { kind: 'folder', path: sourcePath },
                materialization: { kind: 'attach' } },
              operationId, activeServerDir: directory, lifecycle: sourceLifecycle, registry,
              recipientPublicKeyBase64: recipient?.recipientPublicKeyBase64,
            }),
            carrier: await admitCopy(publicKey),
          }),
        });
      };
      const first = await copy('first');
      expect(await readFile(join(first, 'workspace.txt'), 'utf8')).toBe('original');
      await writeFile(join(sourcePath, 'workspace.txt'), 'changed');
      const second = await copy('second');
      expect(await readFile(join(second, 'workspace.txt'), 'utf8')).toBe('changed');
      expect(await readFile(join(first, 'workspace.txt'), 'utf8')).toBe('original');
      expect(runGit(second, ['rev-parse', '--show-toplevel']).trim()).toBe(second);
      expect(runGit(second, ['status', '--short']).trim()).toBe('M workspace.txt');
      expect(admissions.length).toBeGreaterThan(0);
      expect(admissions.every(admission => admission.status === 204)).toBe(true);
    } finally { await stop(); }
  });

  it('leaves no receiver folder when stopped during its admitted transfer', async () => {
    const controller = new AbortController();
    const stopped = new Error('Stopped by the person');
    const { directory, sourceLifecycle, admissions, openFor, admitCopy, stop } = await twoMachines('home-1',
      () => controller.abort(stopped));
    const sourcePath = join(directory, 'project');
    const runId = 'stopped-run';
    const operationId = 'stopped-copy';
    const registry = createTestGitScmBackendRegistry();
    const target = createManagedSessionDirectories({ activeServerDir: directory }).prepareForCreation({
      sessionCreationTag: JSON.stringify(['workflow-project-files', runId]),
    });
    try {
      await mkdir(sourcePath);
      await writeFile(join(sourcePath, 'workspace.txt'), 'original');
      await expect(receiveScheduledProjectFiles({
        runId, operationId, activeServerDir: directory, sourceMachineId: 'machine-source',
        receiverMachineId: 'machine-copying', openTunnel: openFor('source-account'), signal: controller.signal, registry,
        request: async publicKey => ({
          result: await publishAdmittedScheduledProjectFiles({
            source: { serverId: 'home-1', machineId: 'machine-source', source: { kind: 'folder', path: sourcePath },
              materialization: { kind: 'attach' } },
            operationId, activeServerDir: directory, lifecycle: sourceLifecycle, registry,
          }),
          carrier: await admitCopy(publicKey),
        }),
      })).rejects.toThrow();
      expect(controller.signal.reason).toBe(stopped);
      expect(admissions).toContainEqual({ accountId: 'source-account', status: 204 });
      await expect(access(target.directory)).rejects.toMatchObject({ code: 'ENOENT' });
      expect(await readFile(join(sourcePath, 'workspace.txt'), 'utf8')).toBe('original');
    } finally { await stop(); }
  });

  it('copies scheduled files from a Full source to a hosted V2 receiver using the admitted finite carrier', async () => {
    const homeId = 'srv_copy_source';
    const { directory, copyingEndpointId, sourceLifecycle, admissions, openFor, admitCopy, stop } = await twoMachines(homeId);
    const env = createEnvKeyScope(['HAPPIER_HOME_DIR']);
    let plugins: Awaited<ReturnType<typeof createAdmittedPluginRuntimeFixture>> | undefined;
    try {
      env.patch({ HAPPIER_HOME_DIR: join(directory, 'receiver-home') });
      reloadConfiguration();
      plugins = await createAdmittedPluginRuntimeFixture({ happyHomeDir: configuration.happyHomeDir,
        controller: pluginReloadController, runtimeOptions: { pluginIds: [] } });
      const receiver = await readOrCreateInstallationIdentity();
      const source = await readOrCreateInstallationIdentity(join(directory, 'source-installation.json'));
      const receiverXWing = await readInstallationXWingPublicKey(receiver);
      const sourceRecipient = { machineId: 'machine-source', installationId: source.installationId,
        installationMlDsa65PublicKey: readInstallationMlDsa65PublicKey(source), installationXWingPublicKey: await readInstallationXWingPublicKey(
          source, join(directory, 'source-installation.json')) };
      const accountId = 'source-account';
      const receiverMachineId = 'machine-copying';
      const runId = 'run';
      const managedId = 'managed';
      const sourcePath = join(directory, 'source-project');
      await mkdir(sourcePath);
      await writeFile(join(sourcePath, 'project.txt'), 'from the Full computer');

      const recoverySecret = randomBytes(32);
      const accountMlDsa65Pk = base64url(await deriveAccountMlDsa65PublicKey(deriveAccountSigningSeedV2(recoverySecret)));
      const delegateSigningSeed = randomBytes(32);
      const actionKeySeed = randomBytes(32);
      const projectFiles = { kind: 'copy_once' } as const;
      const sourceInput = { serverId: homeId, machineId: sourceRecipient.machineId,
        source: { kind: 'folder', path: sourcePath }, materialization: { kind: 'attach' } } as const;
      const scope = {
        v: 1 as const, homeId, accountId, automationId: 'schedule', templateVersion: 1,
        armingGrantId: '00000000-0000-4000-8000-000000000001', presetId: 'preset', resources: [],
        capability: 'restrictedEnrollmentAndFirstRun' as const,
        delegate: { kind: 'home' as const, keyId: 'arm', mlDsa65Pk: base64url(await deriveAccountMlDsa65PublicKey(delegateSigningSeed)) },
      };
      const commitment = commitArmedActionOperandV1(scope, SESSION_PROJECT_FILES_OPEN_CHILDREN_V1.source.action,
        deriveArmedWorkflowProjectFilesCopySourceKeyV1(actionKeySeed), { input: sourceInput, projectFiles });
      const delegation = await signRestrictedArmingDelegationV1({
        scope: { ...scope, actionCommitments: [commitment] }, recoverySecret, accountMlDsa65Pk, randomBytes,
      });
      if (!delegation) throw new Error('Expected the signed Workflow delegation');
      const binding = await signMachineInstallationBindingV2({
        delegation, delegateSigningSeed, randomBytes,
        scope: { homeId, accountId, automationId: scope.automationId, templateVersion: scope.templateVersion,
          armingGrantId: scope.armingGrantId, runId, automationRunId: runId, managedId, machineId: receiverMachineId,
          installationId: receiver.installationId, installationMlDsa65Pk: readInstallationMlDsa65PublicKey(receiver), installationXWingPk: receiverXWing },
      });
      if (!binding) throw new Error('Expected the hosted installation binding');

      const token = `header.${base64url(Buffer.from(JSON.stringify({ sub: accountId })))}.signature`;
      const restrictedToken = `header.${base64url(Buffer.from(JSON.stringify({ sub: accountId, sid: 'installed-sign-in',
        provenance: { v: 1, kind: 'restricted_machine', authority: 'account_automation' },
        restrictedMachine: { v: 1, homeId, machineId: receiverMachineId, installationId: receiver.installationId },
      })))}.signature`;
      const fullCredentials = { token, encryption: { type: 'legacy', secret: recoverySecret } } as const;
      const hostedEndpoint = { endpointId: copyingEndpointId };
      const ordinaryRead = () => readExpectedMachineEndpoint({
        id: receiverMachineId, accountMode: 'e2ee', access: undefined,
        installation: { installationId: receiver.installationId, installationMlDsa65PublicKey: readInstallationMlDsa65PublicKey(receiver),
          installationXWingPublicKey: receiverXWing },
        opened: { encryptionMode: 'e2ee', daemonState: { status: 'running', peerMediation: { iroh: {
          endpoint: hostedEndpoint, endpointProof: createMachineEndpointProof(
            { accountId, machineId: receiverMachineId, endpointId: copyingEndpointId }, undefined, () => receiver.privateKey),
        } } } },
        operationProtocolCapabilities: undefined, operationProtocolCapabilitiesRevision: undefined,
      }, accountId, { credentials: fullCredentials, activeKeys: fullCredentials, homeId });
      expect(ordinaryRead).toThrow(expect.objectContaining({ code: MACHINE_ENDPOINT_PROOF_REQUIRED }));

      const openTunnel = openFor(accountId, undefined, {
        readTargetMachine: async () => { throw new Error('Scheduled copy used the ordinary Machine lookup'); },
        mintGrant: async () => { throw new Error('Scheduled copy used the ordinary grant route'); },
      });
      let carrierFailure: unknown;
      async function observeOpenTunnel(
        request: Extract<WorkspaceSyncMachineTunnelOpenInput, { flow: 'file_transfer' }>,
      ): Promise<FiniteTransferMachineTunnel>;
      async function observeOpenTunnel(
        request: Extract<WorkspaceSyncMachineTunnelOpenInput, { flow: 'workspace_sync' }>,
      ): Promise<WorkspaceSyncMachineTunnel>;
      async function observeOpenTunnel(request: WorkspaceSyncMachineTunnelOpenInput) {
        try {
          return request.flow === 'file_transfer' ? await openTunnel(request) : await openTunnel(request);
        } catch (error) {
          carrierFailure = error;
          throw error;
        }
      }
      const copy = createScheduledProjectWorkspaceCopy({
        homeId, accountId, machineId: receiverMachineId, installation: receiver,
        openTunnel: observeOpenTunnel,
        runCredentials: { kind: 'requester', credentials: { token: restrictedToken, encryption: null },
          attribution: { serverId: homeId, accountId, machineId: receiverMachineId, installationId: receiver.installationId } },
        hosted: { binding, managedId, launchFacts: { actionKeySeed: encodeBase64(actionKeySeed, 'base64'),
          projectFilesCopySourceRecipient: sourceRecipient, policy: DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1,
          workDepthLimit: 3, allowLists: DEFAULT_SESSION_AGENT_START_ALLOW_LISTS_V1 } },
        client: {
          readOwnScheduledProjectFilesSource: async () => { throw new Error('Expected a hosted request'); },
          // Replace the Home/socket relay. The source verifier, export, finite ingress and file reader are real.
          async callScheduledProjectFilesCopy({ encrypted, receiver: admitted, route }) {
            const request = encrypted?.request;
            if (!request || typeof request !== 'object' || !('kind' in request) || request.kind !== 'hosted'
              || !('actionKey' in request) || typeof request.actionKey !== 'string'
              || !('operand' in request) || !('binding' in request) || !admitted.receiverManagedId) {
              throw new Error('Expected the hosted Workflow copy request');
            }
            const operand = SocketRpcWorkflowProjectFilesCopyOperandV1Schema.parse(request.operand);
            const verified = await verifyArmedWorkflowProjectFilesCopySourceV1({
              arm: { launchFacts: { projectFilesCopySourceRecipient: sourceRecipient } },
              actionKey: decodeBase64(request.actionKey, 'base64'),
              binding: MachineInstallationBindingV2Schema.parse(request.binding), accountMlDsa65Pk,
              operand: { input: operand.source, projectFiles },
              expected: { homeId, accountId, sourceRecipient, runId: route.runId, managedId: admitted.receiverManagedId,
                receiverMachineId: admitted.receiverMachineId, receiverInstallationId: admitted.receiverInstallationId },
            });
            expect(verified).toMatchObject({ kind: 'verified' });
            if (verified.kind !== 'verified' || !route.carrierPublicKey) throw new Error('Expected admitted hosted copy');
            return {
              result: await publishAdmittedScheduledProjectFiles({
                ...operand, activeServerDir: directory, operationId: route.operationId, lifecycle: sourceLifecycle,
                recipientPublicKeyBase64: encodeBase64(verified.receiverXWingPublicKey, 'base64'),
              }),
              carrier: await admitCopy(route.carrierPublicKey),
            };
          },
        },
      });
      const result = await copy({ runId, attempt: 1, expectedRevision: 1,
        accountCurrentness: { mode: 'e2ee', version: 1, contentKeyFingerprint: 'active' } }, {
        placement: { kind: 'preset', homeId, presetId: scope.presetId, projectFiles,
          projectFilesSource: { target: { serverId: homeId, machineId: sourceRecipient.machineId }, directory: sourcePath } },
        executionTarget: { serverId: homeId, machineId: receiverMachineId }, projectFiles,
      });
      if (!result.ok) throw new Error(result.code, { cause: carrierFailure });
      expect(await readFile(join(result.directory, 'project.txt'), 'utf8')).toBe('from the Full computer');
      expect(admissions).toContainEqual({ accountId, status: 204 });
    } finally {
      try { await plugins?.dispose(); }
      finally {
        env.restore();
        reloadConfiguration();
        await stop();
      }
    }
  });

  it('moves a first copy between two Machines of one Account and refuses a Machine of another Account', async () => {
    const { directory, sourceLifecycle, copyingLifecycle, admissions, openFor, stop } = await twoMachines();
    try {
      const payloadSource = createBufferTransferPayloadSource(Buffer.from('first copy bytes'));
      const published = await sourceLifecycle.publishTransferWhenReady({ transferId: 'first-copy', payloadSource });
      const prepared = { transferId: 'first-copy', sizeBytes: payloadSource.payload.length,
        manifestHash: await resolveTransferPayloadManifestHash(payloadSource), sourceCandidate: published.endpointCandidates[0]! };
      const copyAs = async (accountId: string) => {
        const copy = createDirectTransferCopy({ sourceCandidate: prepared.sourceCandidate, localMachineId: 'machine-copying',
          sourceMachineId: 'machine-source', openCarrier: openFor(accountId) });
        try {
          return await fetchDirectTransferPayloadViaCarrier({ copy, prepared, transferId: 'first-copy',
            destinationPath: join(directory, accountId), fetchPayloadFile: copyingLifecycle.requestPayloadFile });
        } finally { await copy.close(); }
      };

      await expect(copyAs('other-account')).rejects.toThrow();
      expect(admissions.length).toBeGreaterThan(0);
      expect(admissions.every(admission => admission.status === 403)).toBe(true);
      await expect(access(join(directory, 'other-account'))).rejects.toMatchObject({ code: 'ENOENT' });
      await copyAs('source-account');
      expect(await readFile(join(directory, 'source-account'), 'utf8')).toBe('first copy bytes');
      expect(admissions.some(admission => admission.accountId === 'source-account' && admission.status === 204)).toBe(true);
    } finally {
      await stop();
    }
  });

  it('asks for one permission per copy, and once more when the connection breaks inside a file', async () => {
    const { clock, directory, sourceLifecycle, copyingLifecycle, admissions, grants, tunnels, openFor, stop } = await twoMachines();
    try {
      const files = new Map(Array.from({ length: 6 }, (_, index): [string, Buffer] => [`first-copy:${index}`, Buffer.from(`file ${index}`)]));
      const payloadSource = createBufferTransferPayloadSource(Buffer.from('the list'));
      const published = await sourceLifecycle.publishTransferWhenReady({ transferId: 'first-copy', payloadSource, onDemandScope: {
        allowTransferId: transferId => files.has(transferId),
        resolvePayloadSourceOnOpen: async ({ transferId }) => createBufferTransferPayloadSource(files.get(transferId)!) } });
      const prepared = { transferId: 'first-copy', sizeBytes: payloadSource.payload.length,
        manifestHash: await resolveTransferPayloadManifestHash(payloadSource), sourceCandidate: published.endpointCandidates[0]! };
      const copy = createDirectTransferCopy({ sourceCandidate: prepared.sourceCandidate, localMachineId: 'machine-copying',
        sourceMachineId: 'machine-source', openCarrier: openFor('source-account') });
      let breakInside: string | undefined;
      const fetchFile = async (transferId: string) => {
        const destinationPath = join(directory, transferId.replace(':', '-'));
        await fetchDirectTransferPayloadViaCarrier({ copy, prepared, transferId, destinationPath,
          fetchPayloadFile: request => copyingLifecycle.requestPayloadFile({ ...request, fetchFn: async (url, init) => {
            if (breakInside === transferId && String(url).includes('/chunks/')) {
              breakInside = undefined;
              // The first permission has ended too, so the old connection can't simply be opened again.
              clock.nowMs += 300_000;
              await tunnels[0]!.close();
            }
            return await fetch(url, init);
          } }) });
        return await readFile(destinationPath, 'utf8');
      };

      expect(await fetchFile('first-copy')).toBe('the list');
      expect(await Promise.all(['first-copy:0', 'first-copy:1'].map(fetchFile))).toEqual(['file 0', 'file 1']);
      expect(await fetchFile('first-copy:2')).toBe('file 2');
      expect(grants).toHaveLength(1);

      breakInside = 'first-copy:3';
      expect(await fetchFile('first-copy:3')).toBe('file 3');
      expect(await fetchFile('first-copy:4')).toBe('file 4');
      expect(await fetchFile('first-copy:5')).toBe('file 5');
      expect(grants).toHaveLength(2);
      expect(tunnels).toHaveLength(2);
      expect(admissions.every(admission => admission.status === 204)).toBe(true);
      await expect(fetchFile('first-copy:not-on-the-list')).rejects.toThrow('status 401');
      expect(grants).toHaveLength(2);
      await copy.close();
    } finally {
      await stop();
    }
  });

  it('uses current capability authority despite stale diagnostic state and returns only the native tunnel lifecycle', async () => {
    const signingKeyPair = { publicKey: deriveMlDsa65PublicKey(new Uint8Array(32).fill(104)), secretKey: new Uint8Array(32).fill(104) };
    const localEndpointId = 'a'.repeat(64);
    const targetEndpointId = 'b'.repeat(64);
    const target = {
      id: 'machine-target',
      operationProtocolCapabilitiesRevision: 7,
      operationProtocolCapabilities: { irohMachineEndpoint: {
        protocolVersions: [1], endpointId: targetEndpointId, directAddresses: ['10.0.0.2:7777'],
      } },
      daemonStateVersion: 7,
      daemonState: { peerMediation: { iroh: { endpoint: { endpointId: 'c'.repeat(64), directAddresses: ['10.0.0.9:9999'] } } } },
    };
    const readTargetMachine = vi.fn(async () => target);
    const mintGrant = vi.fn(async (request: DirectRouteGrantRequestV2) => {
      const { kind, ttlMs: _ttlMs, ...binding } = request;
      const payload = {
        ...binding,
        grantId: 'grant-1',
        accountId: 'account-1',
        iat: 1_000,
        exp: 301_000,
        aud: 'happier-daemon-route-grant' as const,
        proofKind: kind,
      };
      return {
        payload,
        signature: {
          keyId: 'key-1',
          alg: 'ml-dsa-65' as const,
          valueBase64Url: base64url(signMlDsa65(
            Buffer.from(createDirectRouteGrantSigningInputV2(payload), 'utf8'),
            signingKeyPair.secretKey,
          )),
        },
      };
    });
    const close = vi.fn(async () => undefined);
    const openTunnel = vi.fn(async () => ({
      localPort: 48123,
      localCapability: 'd'.repeat(64),
      remoteEndpointId: targetEndpointId,
      observedPath: 'direct' as const,
      close,
    }));
    const openHttpTunnel = vi.fn(async () => ({
      localPort: 48124,
      localCapability: 'e'.repeat(64),
      remoteEndpointId: targetEndpointId,
      observedPath: 'relay' as const,
      close,
    }));
    const open = createWorkspaceMachineCarrierTunnelOpen({
      accountId: 'account-1',
      localMachineId: 'machine-source',
      runtime: { available: true, endpoint: { endpointId: localEndpointId }, openTunnel, openHttpTunnel } as never,
      resolveTrustRoots: () => [{ keyId: 'key-1', publicKey: base64url(signingKeyPair.publicKey) }],
      resolveVerifiedHomeId: async () => 'home-1',
      readTargetMachine,
      mintGrant,
      nowMs: () => 2_000,
    });

    const tunnel = await open({
      operationId: 'operation-1', sourceMachineId: 'machine-source', targetMachineId: 'machine-target', flow: 'workspace_sync',
    });
    expect(mintGrant).toHaveBeenCalledWith(expect.objectContaining({
      v: 2,
      machineId: 'machine-target',
      flowKind: 'machine_rpc',
      routeKind: 'iroh_peer',
      endpointFingerprint: targetEndpointId,
      scope: expect.objectContaining({ rpcScopeId: 'operation-1', highRiskSingleUseMethods: ['workspace.sync'] }),
      iroh: {
        initiator: { kind: 'machine', machineId: 'machine-source', endpointId: localEndpointId },
        target: { machineId: 'machine-target', endpointId: targetEndpointId },
        operationKind: 'workspace_sync',
      },
    }));
    expect(readTargetMachine).toHaveBeenCalledTimes(2);
    expect(openTunnel).toHaveBeenCalledWith(
      expect.objectContaining({
        handshake: expect.objectContaining({
          initiator: { kind: 'machine', machineId: 'machine-source', endpointId: localEndpointId },
          target: { machineId: 'machine-target', endpointId: targetEndpointId },
          operationId: 'operation-1',
          proof: expect.any(Object),
        }),
      }),
      { endpointId: targetEndpointId, directAddresses: ['10.0.0.2:7777'] },
    );
    expect(tunnel).toEqual({
      localPort: 48123,
      localCapability: 'd'.repeat(64),
      observedPath: 'direct',
      close,
    });

    const finiteTunnel = await open({
      sourceMachineId: 'machine-source', targetMachineId: 'machine-target', flow: 'file_transfer',
    });
    expect(openTunnel).toHaveBeenLastCalledWith(
      expect.objectContaining({
        flow: 'finite_transfer',
        handshake: expect.objectContaining({ flow: 'finite_transfer' }),
      }),
      { endpointId: targetEndpointId, directAddresses: ['10.0.0.2:7777'] },
    );
    expect(openHttpTunnel).not.toHaveBeenCalled();
    expect(openTunnel).toHaveBeenCalledTimes(2);
    expect(finiteTunnel).toEqual({
      localPort: 48123,
      observedPath: 'direct',
      finiteAdmission: { homeId: 'home-1', accountId: 'account-1', grantId: 'grant-1' },
      close,
    });
    await open({ operationId: 'operation-2', sourceMachineId: 'machine-source',
      targetMachineId: 'machine-target', flow: 'workspace_sync' });
    expect(mintGrant).toHaveBeenCalledTimes(3);
    expect(mintGrant).toHaveBeenLastCalledWith(expect.objectContaining({
      scope: expect.objectContaining({ rpcScopeId: 'operation-2', allowedMethods: ['workspace.sync'],
        highRiskSingleUseMethods: ['workspace.sync'] }),
    }));
    expect(mintGrant.mock.calls[1]?.[0].scope).toEqual({ kind: 'bounded_transfer', mode: 'carrier' });
  });

  it('consumes server-returned targetEndpoint from POST /route-grants to avoid a 2nd readTargetMachine GET', async () => {
    const signingKeyPair = { publicKey: deriveMlDsa65PublicKey(new Uint8Array(32).fill(103)), secretKey: new Uint8Array(32).fill(103) };
    const localEndpointId = 'a'.repeat(64);
    const targetEndpointId = 'b'.repeat(64);
    const target = {
      id: 'machine-target',
      operationProtocolCapabilitiesRevision: 7,
      operationProtocolCapabilities: { irohMachineEndpoint: {
        protocolVersions: [1], endpointId: targetEndpointId, directAddresses: ['10.0.0.2:7777'],
      } },
    };
    const readTargetMachine = vi.fn(async () => target);
    const mintGrant = vi.fn(async (request: DirectRouteGrantRequestV2) => {
      const { kind, ttlMs: _ttlMs, ...binding } = request;
      const payload = {
        ...binding,
        grantId: 'grant-1',
        accountId: 'account-1',
        iat: 1_000,
        exp: 301_000,
        aud: 'happier-daemon-route-grant' as const,
        proofKind: kind,
      };
      return {
        grant: {
          payload,
          signature: {
            keyId: 'key-1',
            alg: 'ml-dsa-65' as const,
            valueBase64Url: base64url(signMlDsa65(
              Buffer.from(createDirectRouteGrantSigningInputV2(payload), 'utf8'),
              signingKeyPair.secretKey,
            )),
          },
        },
        targetEndpoint: {
          endpointId: targetEndpointId,
          directAddresses: ['10.0.0.2:8888'],
        },
      };
    });
    const openTunnel = vi.fn(async () => ({
      localPort: 48123,
      localCapability: 'd'.repeat(64),
      remoteEndpointId: targetEndpointId,
      observedPath: 'direct' as const,
      close: async () => undefined,
    }));
    const open = createWorkspaceMachineCarrierTunnelOpen({
      accountId: 'account-1',
      localMachineId: 'machine-source',
      runtime: { available: true, endpoint: { endpointId: localEndpointId }, openTunnel } as never,
      resolveTrustRoots: () => [{ keyId: 'key-1', publicKey: base64url(signingKeyPair.publicKey) }],
      resolveVerifiedHomeId: async () => 'home-1',
      readTargetMachine,
      mintGrant,
      nowMs: () => 2_000,
    });

    await expect(open({
      operationId: 'operation-1', sourceMachineId: 'machine-source', targetMachineId: 'machine-target', flow: 'workspace_sync',
    })).resolves.toMatchObject({ localPort: 48123, observedPath: 'direct' });
    expect(readTargetMachine).toHaveBeenCalledTimes(1);
    expect(openTunnel).toHaveBeenCalledWith(
      expect.anything(),
      { endpointId: targetEndpointId, directAddresses: ['10.0.0.2:8888'] },
    );
  });

  function createDialFixture(openTunnel: () => Promise<unknown>, relayUrls?: readonly string[],
    expectedRemoteEndpointId?: string | null, retainedCustodianAccountId?: string) {
    const signingKeyPair = { publicKey: deriveMlDsa65PublicKey(new Uint8Array(32).fill(102)), secretKey: new Uint8Array(32).fill(102) };
    const localEndpointId = 'a'.repeat(64);
    const targetEndpointId = 'b'.repeat(64);
    const target = {
      id: 'machine-target',
      expectedRemoteEndpointId,
      operationProtocolCapabilitiesRevision: 7,
      operationProtocolCapabilities: { irohMachineEndpoint: {
        protocolVersions: [1], endpointId: targetEndpointId, ...(relayUrls ? { relayUrls } : {}),
      } },
    };
    const mintGrant = vi.fn(async (request: DirectRouteGrantRequestV2) => {
      const { kind, ttlMs: _ttlMs, ...binding } = request;
      const payload = {
        ...binding,
        grantId: 'grant-dial', accountId: 'account-1', iat: 1_000, exp: 301_000,
        aud: 'happier-daemon-route-grant' as const, proofKind: kind,
      };
      return {
        payload,
        signature: {
          keyId: 'key-1', alg: 'ml-dsa-65' as const,
          valueBase64Url: base64url(signMlDsa65(
            Buffer.from(createDirectRouteGrantSigningInputV2(payload), 'utf8'),
            signingKeyPair.secretKey,
          )),
        },
      };
    });
    const open = createWorkspaceMachineCarrierTunnelOpen({
      accountId: 'account-1', localMachineId: 'machine-source',
      runtime: { available: true, endpoint: { endpointId: localEndpointId }, openTunnel } as never,
      resolveTrustRoots: () => [{ keyId: 'key-1', publicKey: base64url(signingKeyPair.publicKey) }],
      resolveVerifiedHomeId: async () => 'home-1',
      readTargetMachine: async () => target,
      readWorkspaceSyncTargetMachine: async (_id, _signal, custodianAccountId) => (
        retainedCustodianAccountId === undefined || custodianAccountId === retainedCustodianAccountId
          ? target : { ...target, expectedRemoteEndpointId: undefined }
      ),
      mintGrant,
      nowMs: () => 2_000,
    });
    return { open, targetEndpointId };
  }

  it.each([undefined, 'retained-owner'])('waits for its own encrypted destination to publish an endpoint before dialing (custodian %s)', async targetCustodianAccountId => {
    const openTunnel = vi.fn(async () => ({
      localPort: 48123, localCapability: 'd'.repeat(64), remoteEndpointId: 'b'.repeat(64),
      observedPath: 'direct' as const, close: async () => undefined,
    }));
    const { open } = createDialFixture(openTunnel, undefined, null, targetCustodianAccountId);
    await expect(open({ operationId: 'operation-dial', sourceMachineId: 'machine-source',
      targetMachineId: 'machine-target', flow: 'workspace_sync', targetCustodianAccountId })).rejects.toMatchObject({ code: 'transport_identity_mismatch' });
    expect(openTunnel).not.toHaveBeenCalled();
  });

  it.each([
    { matching: true, expectedTargetEndpointId: 'b'.repeat(64) },
    { matching: false, expectedTargetEndpointId: 'c'.repeat(64) },
  ])('uses the requester’s prepared endpoint before dialing (matches: $matching)', async ({ matching, expectedTargetEndpointId }) => {
    const openTunnel = vi.fn(async () => ({
      localPort: 48123, localCapability: 'd'.repeat(64), remoteEndpointId: 'b'.repeat(64),
      observedPath: 'direct' as const, close: async () => undefined,
    }));
    const { open } = createDialFixture(openTunnel, undefined, null);
    const opened = open({ operationId: 'operation-dial', sourceMachineId: 'machine-source',
      targetMachineId: 'machine-target', flow: 'workspace_sync', expectedTargetEndpointId });
    if (matching) {
      await expect(opened).resolves.toMatchObject({ localPort: 48123 });
    } else {
      await expect(opened).rejects.toMatchObject({ code: 'transport_identity_mismatch' });
      expect(openTunnel).not.toHaveBeenCalled();
    }
  });

  it('settles promptly on cancellation while a native dial is pending and closes a late tunnel handle', async () => {
    let settleDial!: (value: {
      localPort: number;
      localCapability: string;
      remoteEndpointId: string;
      observedPath: 'relay';
      close: () => Promise<void>;
    }) => void;
    const pendingDial = new Promise<Parameters<typeof settleDial>[0]>((resolve) => {
      settleDial = resolve;
    });
    const close = vi.fn(async () => undefined);
    const openTunnel = vi.fn(() => pendingDial);
    const { open, targetEndpointId } = createDialFixture(openTunnel, ['https://relay.example.test']);
    const controller = new AbortController();
    const reason = new Error('broker closed');
    const opening = open({
      operationId: 'operation-cancel', sourceMachineId: 'machine-source',
      targetMachineId: 'machine-target', flow: 'workspace_sync', signal: controller.signal,
    });
    await vi.waitFor(() => expect(openTunnel).toHaveBeenCalledTimes(1));

    controller.abort(reason);
    await expect(opening).rejects.toBe(reason);
    expect(close).not.toHaveBeenCalled();

    settleDial({
      localPort: 48123, localCapability: 'd'.repeat(64), remoteEndpointId: targetEndpointId,
      observedPath: 'relay', close,
    });
    await vi.waitFor(() => expect(close).toHaveBeenCalledTimes(1));
  });

  it.each([
    { relay: 'with a relay', relayUrls: ['https://relay.example.test'], code: 'machines_unreachable' },
    { relay: 'without a relay', relayUrls: undefined, code: 'machines_unreachable_no_relay' },
  ])('says that the Machines cannot reach each other when no connection comes up in time, $relay', async ({ relayUrls, code }) => {
    const openTunnel = vi.fn(() => new Promise<never>(() => undefined));
    const { open } = createDialFixture(openTunnel, relayUrls);
    const controller = new AbortController();
    const outcome = expect(open({
      operationId: 'operation-deadline', sourceMachineId: 'machine-source',
      targetMachineId: 'machine-target', flow: 'workspace_sync', signal: controller.signal,
    })).rejects.toMatchObject({ code });
    await vi.waitFor(() => expect(openTunnel).toHaveBeenCalledTimes(1));
    controller.abort(new BrokerProtocolError('expired_request', 'external stream open timed out'));
    await outcome;
  });

  it.each([
    { nativeCode: 'transport_timeout', code: 'machines_unreachable_no_relay' },
    { nativeCode: 'home_unreachable', code: 'machines_unreachable_no_relay' },
    { nativeCode: 'transport_closed', code: 'transport_closed' },
  ] as const)('reads the native $nativeCode of a dial as $code', async ({ nativeCode, code }) => {
    const { open } = createDialFixture(async () => { throw new IrohError(nativeCode, 'native dial failed'); });
    await expect(open({
      operationId: 'operation-native', sourceMachineId: 'machine-source',
      targetMachineId: 'machine-target', flow: 'workspace_sync',
    })).rejects.toMatchObject({ code });
  });

  it('settles promptly when target-machine control-plane read is hung and never admits a native tunnel', async () => {
    const openTunnel = vi.fn();
    const readTargetMachine = vi.fn(() => new Promise<never>(() => undefined));
    const mintGrant = vi.fn();
    const open = createWorkspaceMachineCarrierTunnelOpen({
      accountId: 'account-1', localMachineId: 'machine-source',
      runtime: { available: true, endpoint: { endpointId: 'a'.repeat(64) }, openTunnel } as never,
      resolveTrustRoots: () => [], readTargetMachine, mintGrant,
      resolveVerifiedHomeId: async () => 'home-1',
    });
    const controller = new AbortController();
    const reason = new Error('broker closed');
    const opening = open({
      operationId: 'operation-hung-read', sourceMachineId: 'machine-source',
      targetMachineId: 'machine-target', flow: 'workspace_sync', signal: controller.signal,
    });

    await vi.waitFor(() => expect(readTargetMachine).toHaveBeenCalledTimes(1));
    controller.abort(reason);
    const settled = await Promise.race([
      opening.then(() => 'resolved', () => 'rejected'),
      new Promise<'timed_out'>((resolve) => setTimeout(() => resolve('timed_out'), 100)),
    ]);
    expect(settled).toBe('rejected');
    await expect(opening).rejects.toBe(reason);
    expect(readTargetMachine).toHaveBeenCalledWith('machine-target', expect.any(AbortSignal));
    expect(mintGrant).not.toHaveBeenCalled();
    expect(openTunnel).not.toHaveBeenCalled();
  });

  it('fails closed without a stable exact descriptor revision and never opens a native tunnel', async () => {
    const openTunnel = vi.fn();
    const open = createWorkspaceMachineCarrierTunnelOpen({
      accountId: 'account-1', localMachineId: 'machine-source',
      runtime: { available: true, endpoint: { endpointId: 'a'.repeat(64) }, openTunnel } as never,
      resolveTrustRoots: () => [], readTargetMachine: async () => null, mintGrant: vi.fn(),
      resolveVerifiedHomeId: async () => 'home-1',
    });
    await expect(open({ operationId: 'operation-1', sourceMachineId: 'machine-source', targetMachineId: 'missing', flow: 'workspace_sync' }))
      .rejects.toMatchObject({ code: 'machine_carrier_unavailable', reason: 'target_endpoint_unavailable' });
    expect(openTunnel).not.toHaveBeenCalled();
  });

  it('names which computer or connection was missing when it cannot open', async () => {
    const readTargetMachine = vi.fn(async () => null);
    const withoutConnection = createWorkspaceMachineCarrierTunnelOpen({
      accountId: 'account-1', localMachineId: 'machine-source', resolveTrustRoots: () => [],
      readTargetMachine, mintGrant: vi.fn(), resolveVerifiedHomeId: async () => 'home-1',
    });
    const request = { operationId: 'operation-1', sourceMachineId: 'machine-source', targetMachineId: 'machine-target', flow: 'workspace_sync' } as const;
    const withoutRuntime = await withoutConnection(request).catch((error: unknown) => error);
    const otherSource = await withoutConnection({ ...request, sourceMachineId: 'machine-other' }).catch((error: unknown) => error);

    expect(withoutRuntime).toMatchObject({ code: 'machine_carrier_unavailable', reason: 'local_runtime_unavailable' });
    expect(otherSource).toMatchObject({ code: 'machine_carrier_unavailable', reason: 'source_machine_mismatch' });
    // The daemon log prints the message, so the reason has to be readable there.
    expect(String(withoutRuntime)).toContain('local_runtime_unavailable');
    expect(readTargetMachine).not.toHaveBeenCalled();
  });

  it('refuses withdrawn capability authority even when diagnostic state advertises an endpoint', async () => {
    const openTunnel = vi.fn();
    const mintGrant = vi.fn();
    const open = createWorkspaceMachineCarrierTunnelOpen({
      accountId: 'account-1', localMachineId: 'machine-source',
      runtime: { available: true, endpoint: { endpointId: 'a'.repeat(64) }, openTunnel } as never,
      resolveTrustRoots: () => [],
      resolveVerifiedHomeId: async () => 'home-1',
      readTargetMachine: async () => ({
        id: 'machine-target', operationProtocolCapabilities: {}, operationProtocolCapabilitiesRevision: 8,
        daemonState: { peerMediation: { iroh: { endpoint: { endpointId: 'b'.repeat(64) } } } },
        daemonStateVersion: 7,
      }),
      mintGrant,
    });
    await expect(open({
      operationId: 'operation-1', sourceMachineId: 'machine-source', targetMachineId: 'machine-target', flow: 'workspace_sync',
    })).rejects.toMatchObject({ code: 'machine_carrier_unavailable', reason: 'target_endpoint_unavailable' });
    expect(mintGrant).not.toHaveBeenCalled();
    expect(openTunnel).not.toHaveBeenCalled();
  });

  it.each(['current', 'withdrawn', 'replaced'] as const)('rechecks capability authority after minting and fences the signed target EndpointId (%s)', async (currentness) => {
    const signingKeyPair = { publicKey: deriveMlDsa65PublicKey(new Uint8Array(32).fill(101)), secretKey: new Uint8Array(32).fill(101) };
    const targetEndpointId = 'b'.repeat(64);
    let readCount = 0;
    const readTargetMachine = vi.fn(async () => ({
      id: 'machine-target',
      operationProtocolCapabilitiesRevision: ++readCount,
      operationProtocolCapabilities: currentness === 'withdrawn' && readCount > 1 ? {} : { irohMachineEndpoint: {
        protocolVersions: [1],
        endpointId: currentness === 'replaced' && readCount > 1 ? 'c'.repeat(64) : targetEndpointId,
        directAddresses: [readCount === 1 ? '10.0.0.2:7777' : '10.0.0.3:8888'],
      } },
    }));
    const mintGrant = vi.fn(async (request: DirectRouteGrantRequestV2) => {
      const { kind, ttlMs: _ttlMs, ...binding } = request;
      const payload = {
        ...binding,
        grantId: 'grant-rotated', accountId: 'account-1', iat: 1_000, exp: 301_000,
        aud: 'happier-daemon-route-grant' as const, proofKind: kind,
      };
      return {
        payload,
        signature: {
          keyId: 'key-current', alg: 'ml-dsa-65' as const,
          valueBase64Url: base64url(signMlDsa65(
            Buffer.from(createDirectRouteGrantSigningInputV2(payload), 'utf8'),
            signingKeyPair.secretKey,
          )),
        },
      };
    });
    const openTunnel = vi.fn(async () => ({
      localPort: 48123, localCapability: 'd'.repeat(64), remoteEndpointId: targetEndpointId,
      observedPath: 'direct' as const, close: async () => undefined,
    }));
    const open = createWorkspaceMachineCarrierTunnelOpen({
      accountId: 'account-1', localMachineId: 'machine-source',
      runtime: { available: true, endpoint: { endpointId: 'a'.repeat(64) }, openTunnel } as never,
      resolveTrustRoots: () => [{ keyId: 'key-current', publicKey: base64url(signingKeyPair.publicKey) }],
      resolveVerifiedHomeId: async () => 'home-1',
      readTargetMachine, mintGrant, nowMs: () => 2_000,
    });

    const opening = open({
      operationId: 'operation-1', sourceMachineId: 'machine-source',
      targetMachineId: 'machine-target', flow: 'workspace_sync',
    });
    if (currentness === 'current') {
      await expect(opening).resolves.toMatchObject({ localPort: 48123 });
      expect(openTunnel).toHaveBeenCalledWith(expect.any(Object), {
        endpointId: targetEndpointId,
        directAddresses: ['10.0.0.3:8888'],
      });
    } else {
      await expect(opening).rejects.toMatchObject({
        code: 'machine_carrier_unavailable',
        reason: currentness === 'withdrawn' ? 'target_endpoint_unavailable' : 'target_endpoint_changed',
      });
      expect(openTunnel).not.toHaveBeenCalled();
    }
  });
});
