import { readFile, writeFile } from 'node:fs/promises';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { dirname, join } from 'node:path';
import axios from 'axios';
import { describe, expect, it, vi } from 'vitest';
import { MachineSecurityInspectResultV1Schema } from '@happier-dev/protocol/machines/security/machineSecurityInspectV1';
import { MachinePublishedMetadataV1Schema } from '@happier-dev/protocol/machines/machinePublishedContentV1';
import { encodePlainMachineStoredContent } from '@happier-dev/protocol/machines/machineStoredContent';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { createInstalledMachineRpcDatabaseBoundary, createInstalledMachineRpcRelay } from '@/daemon/testkit/installedMachineRpcRelay.testkit';
import { createNativeSoftwareInstallFixture } from '@/testkit/machines/nativeSoftwareInstall';
import { packageOs } from '@/testkit/machines/nativeSoftwareOs';
import { createAgentIsolationEffectsBoundary } from '@/daemon/agentIsolation/agentIsolationEffects.testkit';
import { projectMachineSecurity } from './projectMachineSecurity';

const homeDatabase = vi.hoisted(() => ({ current: null as ReturnType<typeof createInstalledMachineRpcDatabaseBoundary> | null }));
const unsupportedHostSecurity = { machineSecurityNative: { platform: 'darwin' } } as const;
vi.mock('../../../../server/sources/storage/db', () => ({
  db: {
    machine: {
      findFirst: (...args: Parameters<ReturnType<typeof createInstalledMachineRpcDatabaseBoundary>['db']['machine']['findFirst']>) => homeDatabase.current!.db.machine.findFirst(...args),
      findUnique: (...args: Parameters<ReturnType<typeof createInstalledMachineRpcDatabaseBoundary>['db']['machine']['findUnique']>) => homeDatabase.current!.db.machine.findUnique(...args),
      findMany: (...args: Parameters<ReturnType<typeof createInstalledMachineRpcDatabaseBoundary>['db']['machine']['findMany']>) => homeDatabase.current!.db.machine.findMany(...args),
    },
    $transaction: <T>(operation: (tx: ReturnType<typeof createInstalledMachineRpcDatabaseBoundary>['db']) => Promise<T>) => homeDatabase.current!.db.$transaction(operation),
  },
  getDbProviderFromEnv: () => 'postgres',
}));

describe('Machine Security inspection', () => {
  it.skipIf(process.platform !== 'linux')('reports newly exposed Tailscale LocalAPI from a normal Security read of an isolated Machine', async () => {
    let mode = 'drwxr-x---';
    const run = vi.fn(async (command: string) => {
      expect(command).toBe('/usr/bin/ls');
      return { stderr: '', stdout: `${mode} 2 0 ${process.getgid?.()} 60 /run/tailscale\nsrw-rw-rw- 1 0 0 0 /run/tailscale/tailscaled.sock\n` };
    });
    const fixture = await createNativeSoftwareInstallFixture({ scenario: 'apt', adminAccessMode: 'preauthorized', machineRuntimeId: 'live-runtime',
      agentIsolation: { read: () => undefined }, machineSecurity: { readMachineSecurityAgentUse: () => true,
        machineSecurityNative: { platform: 'linux', getEffectiveUid: () => 1000,
          run: async () => ({ code: 0, stdout: '', stderr: '' }) } } });
    const { effects } = createAgentIsolationEffectsBoundary({ installationId: fixture.installation.installationId,
      installedCli: '/opt/happier/cli/current/happier', readRoots: () => [], readSessionsToReplace: () => 0,
      publishStatus: async () => {} });
    fixture.client.registerMachineAgentIsolationRoutes({ ...effects, nativeReadiness: { privateRoots: [], system: { run } } });
    await fixture.client.publishAgentIsolationStatus({ kind: 'effective', platform: 'linux', agentUser: 'happier-agent' });
    const input = { machineId: fixture.machine.id };
    const inspect = async () => MachineSecurityInspectResultV1Schema.parse(await fixture.client.invokeLocalMachineAction(
      RPC_METHODS.MACHINES_SECURITY_INSPECT, input, { rpcContext: fixture.context('machines.setup.plan') }));
    const socketPath = join(dirname(fixture.statePath), 'tailscaled.sock');
    const socket = createServer().listen(socketPath);
    await once(socket, 'listening');
    packageOs.tailscaleSocketPath = socketPath;
    try {
      expect((await inspect()).rows).toContainEqual({ check: 'isolation', state: 'pass' });
      expect(run).toHaveBeenCalledTimes(1);
      mode = 'drwxr-xr-x';
      expect((await inspect()).rows.find(row => row.check === 'isolation')).toMatchObject({
        state: 'fail', reason: 'local_admin_api_accessible',
      });
      mode = 'drwxr-x---+';
      expect((await inspect()).rows.find(row => row.check === 'isolation')).toMatchObject({
        state: 'unread', reason: 'local_admin_api_containment_unavailable',
      });
      expect(run).toHaveBeenCalledTimes(3);
      expect(fixture.client.getAgentIsolationSnapshot()).toMatchObject({ enabled: true });
      fixture.machine.metadata = null;
      expect(fixture.client.getAgentIsolationSnapshot().status).toMatchObject({ code: 'metadata_unavailable' });
      mode = 'drwxr-xr-x';
      expect((await inspect()).rows).toContainEqual({ check: 'isolation', state: 'unread', reason: 'isolation_unobserved' });
      expect(run).toHaveBeenCalledTimes(3);
      expect(fixture.rootLaunches).toEqual([]);
    } finally {
      packageOs.tailscaleSocketPath = '';
      await socket[Symbol.asyncDispose]();
    }
  });

  it.skipIf(process.platform !== 'linux')('reads a failing update and its review target, then refuses to grade stale evidence', async () => {
    const fixture = await createNativeSoftwareInstallFixture({ scenario: 'apt', machineSecurity: unsupportedHostSecurity });
    const input = { machineId: fixture.machine.id };
    const requester = fixture.context('machines.setup.plan');
    const invoke = (settled?: 'settled') => fixture.client.invokeLocalMachineAction(RPC_METHODS.MACHINES_SECURITY_INSPECT, {
      ...input, ...(settled ? { observation: settled } : {}),
    }, {
      rpcContext: requester,
    });
    const homeReads = vi.mocked(axios.get).mock.calls.length;
    const homeWrites = vi.spyOn(axios, 'post').mockRejectedValue(new Error('Unexpected Home POST during Security inspection'));
    await expect(fixture.client.invokeLocalMachineAction(RPC_METHODS.MACHINES_SECURITY_INSPECT, input))
      .resolves.toMatchObject({ ok: false, errorCode: 'machine_access_denied' });
    const result = MachineSecurityInspectResultV1Schema.parse(await invoke());
    expect(result).toMatchObject({
      grade: { kind: 'incomplete', lowerBand: 'C', upperBand: 'F' },
      rows: expect.arrayContaining([
        { check: 'osUpdates', state: 'fail', risk: 'gap', evidence: { pendingAll: 1, pendingSecurity: 1 },
          repair: { actionId: 'machines.setup.plan', target: input, inputHints: { scope: 'security' } } },
        { check: 'rebootRequired', state: 'pass', evidence: { rebootNeeded: false } },
      ]),
    });
    const settled = MachineSecurityInspectResultV1Schema.parse(await invoke('settled'));
    expect(settled).toMatchObject({ grade: result.grade, rows: result.rows });
    expect(JSON.parse(await readFile(fixture.statePath, 'utf8'))).toMatchObject({ updatesChecks: 1, effects: [] });
    const bin = join(dirname(fixture.statePath), 'bin');
    // The fixture still lists jq as upgradable; only the authoritative dpkg hold changes.
    await writeFile(join(bin, 'dpkg-query'), "#!/bin/sh\nprintf 'jq\\thold ok installed\\t0.5\\tamd64\\n'\n");
    const held = MachineSecurityInspectResultV1Schema.parse(await invoke());
    expect(held).toMatchObject({
      grade: { kind: 'incomplete', lowerBand: 'A', upperBand: 'F' },
      rows: expect.arrayContaining([{ check: 'osUpdates', state: 'pass', evidence: { pendingAll: 0, pendingSecurity: 0 } }]),
      updates: { heldPackages: ['jq'] },
    });
    const manageAdmission = requester.machineAdmission;
    if (!manageAdmission) throw new Error('Expected installed Machine test admission');
    const readOnly = MachineSecurityInspectResultV1Schema.parse(await fixture.client.invokeLocalMachineAction(
      RPC_METHODS.MACHINES_SECURITY_INSPECT, { ...input, observation: 'settled' },
      { rpcContext: { ...requester, machineAdmission: { ...manageAdmission, actorAccountId: 'bob', role: 'use' } } },
    ));
    expect(readOnly.rows).toEqual(held.rows);
    expect(readOnly.updates).not.toHaveProperty('heldPackages');
    // apt-get answers its version and the simulated upgrade; nothing else is asked of it here.
    const aptGet = (simulation: string) => writeFile(join(bin, 'apt-get'), `#!/bin/sh\n[ "$1" = -s ] || { echo apt 2.6; exit 0; }\n${simulation}\n`);
    await aptGet("printf '1 upgraded, \\nInst hello [0.9] (1.0 Debian:12.9/stable [amd64])\\n'");
    const ordinary = MachineSecurityInspectResultV1Schema.parse(await invoke());
    expect.soft(ordinary.grade).toEqual({ kind: 'incomplete', lowerBand: 'A', upperBand: 'F' });
    expect.soft(ordinary.rows.find(row => row.check === 'osUpdates')).toEqual({
      check: 'osUpdates', state: 'pass', evidence: { pendingAll: 1, pendingSecurity: 0 },
    });
    expect.soft(ordinary.rows.filter(row => row.state === 'unread')).toEqual([
      { check: 'sshRootCredential', state: 'unread', reason: 'ssh_reachability_unobserved' },
      { check: 'sshPassword', state: 'unread', reason: 'ssh_reachability_unobserved' },
      { check: 'privateExposure', state: 'unread', reason: 'private_routes_unobserved' },
      { check: 'firewall', state: 'unread', reason: 'firewall_unobserved' },
      { check: 'isolation', state: 'unread', reason: 'isolation_unobserved' },
    ]);
    await aptGet('exit 1');
    expect(MachineSecurityInspectResultV1Schema.parse(await invoke())).toMatchObject({
      grade: { kind: 'incomplete', lowerBand: 'A', upperBand: 'F' },
      rows: expect.arrayContaining([{
        check: 'osUpdates', state: 'unread', reason: 'updates_observation_unavailable',
        recovery: { actionId: 'machines.security.inspect', target: input },
      }]),
    });
    expect(vi.mocked(axios.get).mock.calls).toHaveLength(homeReads);
    expect(homeWrites).not.toHaveBeenCalled();
    expect(fixture.rootLaunches).toEqual([]);
  });

  it('offers the administrator review only to Manage when the native read needs access', () => {
    const target = { machineId: 'machine' };
    const updates = { status: 'unavailable', reason: 'needs_admin_to_check' } as const;
    for (const check of ['osUpdates', 'rebootRequired'] as const) {
      const manage = projectMachineSecurity({ ...target, canManage: true, updates });
      const use = projectMachineSecurity({ ...target, canManage: false, updates });
      expect.soft(manage.rows.find(row => row.check === check)).toEqual({
        check, state: 'unread', reason: 'needs_admin_to_check',
        recovery: { actionId: 'machines.setup.adminAccess.set', target },
      });
      expect.soft(use.rows.find(row => row.check === check)).toEqual({
        check, state: 'unread', reason: 'needs_admin_to_check',
      });
    }
  });

  it('distinguishes unsupported updates from a missing classification or reboot fact', () => {
    const target = { machineId: 'machine' };
    const unsupported = projectMachineSecurity({ ...target, canManage: true, updates: { status: 'unsupported' } });
    expect.soft(unsupported.rows.slice(-2)).toEqual([
      { check: 'osUpdates', state: 'unread', reason: 'updates_unsupported' },
      { check: 'rebootRequired', state: 'unread', reason: 'updates_unsupported' },
    ]);
    const partial = projectMachineSecurity({ ...target, canManage: true, updates: { status: 'drifted', pendingAll: 1 } });
    expect.soft(partial.rows.slice(-2)).toEqual([
      { check: 'osUpdates', state: 'unread', reason: 'security_updates_unclassified', evidence: { pendingAll: 1 } },
      { check: 'rebootRequired', state: 'unread', reason: 'reboot_status_unreported' },
    ]);
  });

  it.skipIf(process.platform !== 'linux')('admits a different Account through Home and refuses an ungranted Account before native work', async () => {
    const fixture = await createNativeSoftwareInstallFixture({ scenario: 'apt', machineSecurity: unsupportedHostSecurity });
    const manager: unknown = Reflect.get(fixture.client, 'rpcHandlerManager');
    if (!(manager instanceof RpcHandlerManager)) throw new Error('Expected installed daemon RPC owner');
    const machineId = fixture.machine.id;
    const installation = { version: 1 as const, installationId: fixture.installation.installationId,
      createdAt: Date.now(), privateKey: Buffer.from(fixture.pair.secretKey).toString('base64url'),
      publicKey: Buffer.from(fixture.pair.publicKey).toString('base64url') };
    homeDatabase.current = createInstalledMachineRpcDatabaseBoundary({ machineId, installation, ownerAccountId: 'alice',
      members: [{ accountId: 'bob', accessLevel: 'view' }] });
    homeDatabase.current.machine.metadata = encodePlainMachineStoredContent(MachinePublishedMetadataV1Schema.parse({
      host: 'security-observation', platform: 'linux', happyCliVersion: 'test',
      homeDir: '/home/fixture', happyHomeDir: '/home/fixture/.happier',
    }));
    const method = RPC_METHODS.MACHINES_SECURITY_INSPECT;
    const relay = await createInstalledMachineRpcRelay({ manager, machineId, transportOwnerAccountId: 'alice',
      methods: [method], authenticatedHomeReceiver: true, ui: { installation } });
    try {
      expect(await fixture.client.resolveAuthenticatedAccountId()).toBe('alice');
      const homeReads = vi.mocked(axios.get).mock.calls.length;
      const raw = await relay.invokeUi(method, { machineId }, { actorAccountId: 'bob' });
      if (raw && typeof raw === 'object' && 'errorCode' in raw) throw new Error(`Shared Security read refused: ${JSON.stringify(raw)}`);
      const result = MachineSecurityInspectResultV1Schema.parse(raw);
      expect(result.grade).toEqual({ kind: 'incomplete', lowerBand: 'C', upperBand: 'F' });
      expect(result.rows.find(row => row.check === 'osUpdates')).toEqual({ check: 'osUpdates', state: 'fail', risk: 'gap',
        evidence: { pendingAll: 1, pendingSecurity: 1 } });
      expect(await relay.invokeUiRaw(method, { machineId }, { actorAccountId: 'charlie' }))
        .toMatchObject({ ok: false, errorCode: RPC_ERROR_CODES.FORBIDDEN });
      expect(JSON.parse(await readFile(fixture.statePath, 'utf8'))).toMatchObject({ updatesChecks: 1, effects: [] });
      expect(vi.mocked(axios.get).mock.calls).toHaveLength(homeReads);
    } finally {
      await relay.close();
      homeDatabase.current = null;
    }
  });
});
