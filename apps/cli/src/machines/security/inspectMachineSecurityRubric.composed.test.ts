import axios from 'axios';
import { expect, it, vi } from 'vitest';
import type { MachineSetupNativeCommand } from '@happier-dev/cli-common/machineSetup';
import { MachineSecurityInspectResultV1Schema } from '@happier-dev/protocol/machines/security/machineSecurityInspectV1';
import { LOCAL_SERVICE_PUBLIC_PREVIEW_REVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { createNativeSoftwareInstallFixture } from '@/testkit/machines/nativeSoftwareInstall';
import { observeMachineAdminAccess } from '../adminAccess/observeMachineAdminAccess';
import { inspectMachineSecurityHost } from './inspectMachineSecurityHost';
import type { MachineSecurityPrivateRoutes } from './projectMachineSecurity';

const tcpListener = 'LISTEN 0 128 10.1.0.10:22 0.0.0.0:* users:(("sshd",pid=42,fd=3))';
const loopbackListener = 'LISTEN 0 128 127.0.0.1:8080 0.0.0.0:* users:(("app",pid=43,fd=3))';
const ok = (stdout = '') => ({ code: 0, stdout, stderr: '' });
const nftMatch = (left: unknown, right: unknown) => ({ match: { op: '==', left, right } });
const identity = { family: 'inet', table: 'happier' };
const rule = (...expr: readonly unknown[]) => ({ rule: { ...identity, chain: 'input', expr } });
const rules = JSON.stringify({ nftables: [
  { chain: { ...identity, name: 'input', hook: 'input', type: 'filter', policy: 'accept' } },
  rule(nftMatch({ ct: { key: 'state' } }, ['established', 'related']), { accept: null }),
  rule(nftMatch({ meta: { key: 'iifname' } }, 'lo'), { accept: null }),
  rule(nftMatch({ meta: { key: 'iifname' } }, 'eth0'),
    nftMatch({ payload: { protocol: 'ip', field: 'saddr' } }, '10.1.0.11'),
    nftMatch({ payload: { protocol: 'tcp', field: 'dport' } }, 22), { accept: null }),
  rule(nftMatch({ meta: { key: 'iifname' } }, 'eth0'),
    nftMatch({ payload: { protocol: 'ip', field: 'saddr' } }, '10.1.0.12'),
    nftMatch({ payload: { protocol: 'tcp', field: 'dport' } }, 22), { accept: null }),
  rule(nftMatch({ ct: { key: 'state' } }, 'new'), { drop: null }),
] });

it('uses one passwordless sudo probe for a preauthorized non-root Security observation', async () => {
  const execFile = vi.fn(async (executable: string, args: readonly string[]) => ({
    stdout: executable === 'id' && args[0] === '-u' ? '1000' : '',
  }));
  const administrator = {
    readPolicy: async () => ({ version: 1, mode: 'preauthorized' } as const),
    observe: () => observeMachineAdminAccess({ platform: 'linux', execFile, fileSystem: {
      lstat: async () => { throw Object.assign(new Error('Missing fixture file'), { code: 'ENOENT' }); },
      readFile: async () => '',
    } }),
  };
  const commands: MachineSetupNativeCommand[] = [];
  const result = await inspectMachineSecurityHost({
    administrator,
    signal: new AbortController().signal,
    native: { platform: 'linux', getEffectiveUid: () => 1000, readFile: async () => '',
      run: async command => {
        commands.push(command);
        return command.args.includes('/usr/sbin/nft') ? ok(rules) : ok();
      } },
  });
  expect({
    sudoChecks: commands.filter(command => command.executable === '/usr/bin/sudo' && command.args.includes('true')).length,
    administratorCommands: execFile.mock.calls.length,
    firewall: result.kind === 'observed' ? result.firewall.kind : result.kind,
  }).toEqual({ sudoChecks: 1, administratorCommands: 0, firewall: 'effective' });
});

it.skipIf(process.platform !== 'linux')('projects live SSH and firewall evidence, then consumes current route facts with zero extra native probes', async () => {
  let routes: MachineSecurityPrivateRoutes = { coverage: 'complete', routes: [{ kind: 'gated' }] };
  let listenerUnread = false;
  let conditionalPolicy = false;
  let rootKeyAllowed = false;
  let activeProbes = 0, peakProbes = 0;
  const readExecutable = vi.fn(async (pid: number) => pid === 42 ? '/usr/sbin/sshd' : '/usr/bin/app');
  const run = vi.fn(async (command: MachineSetupNativeCommand) => {
    activeProbes++;
    peakProbes = Math.max(peakProbes, activeProbes);
    await Promise.resolve();
    activeProbes--;
    switch (command.executable) {
      case '/usr/bin/ss': return command.args.includes('-ltnp') && command.args.includes('-4')
        ? listenerUnread ? { code: 1, stdout: '', stderr: '' } : ok(`${tcpListener}\n${loopbackListener}`) : ok();
      case '/usr/sbin/nft': return ok(rules);
      case '/usr/sbin/sshd': return conditionalPolicy
        ? { ...ok('permitrootlogin no\npasswordauthentication no\nauthenticationmethods any\n'),
          stderr: "debug3: checking match for 'User operator' user root" }
        : rootKeyAllowed
          ? ok('permitrootlogin prohibit-password\npasswordauthentication no\nkbdinteractiveauthentication no\npubkeyauthentication yes\nauthenticationmethods publickey\n')
          : ok('permitrootlogin no\npasswordauthentication yes\nauthenticationmethods any\n');
      default: throw new Error(`Unexpected native probe ${command.executable}`);
    }
  });
  const fixture = await createNativeSoftwareInstallFixture({
    scenario: 'apt',
    machineSecurity: {
      readMachineSecurityAgentUse: () => false,
      readMachineSecurityPrivateRoutes: admission => admission.role === 'manage'
        ? routes : { coverage: 'complete', routes: [{ kind: 'restricted' }] },
      machineSecurityNative: {
        platform: 'linux', getEffectiveUid: () => 0, run,
        readFile: async () => '', readExecutable, assertExecutable: async () => {},
        readInterfaces: () => ({ eth0: [{ address: '10.1.0.10', family: 'IPv4', cidr: '10.1.0.10/24',
          internal: false, netmask: '255.255.255.0', mac: '00:00:00:00:00:00' }] }),
      },
    },
  });
  const context = fixture.context('machines.setup.plan');
  if (!context.machineAdmission) throw new Error('Expected test admission');
  const request = { machineId: fixture.machine.id };
  const inspect = async (settled = false, use = false) => MachineSecurityInspectResultV1Schema.parse(
    await fixture.client.invokeLocalMachineAction(RPC_METHODS.MACHINES_SECURITY_INSPECT,
      { ...request, ...(settled ? { observation: 'settled' } : {}) }, {
        rpcContext: use ? { ...context, machineAdmission: { ...context.machineAdmission!, actorAccountId: 'other', role: 'use' } } : context,
      }),
  );
  await fixture.client.publishMachineSetupUpdates({ status: 'drifted', pendingAll: 1, pendingSecurity: 1, rebootNeeded: false });
  const homeReads = vi.mocked(axios.get).mock.calls.length;
  const first = await inspect(true);
  expect({
    peakProbes,
    executableReads: readExecutable.mock.calls.map(([pid]) => pid),
    policyProbes: run.mock.calls.filter(([command]) => command.executable === '/usr/sbin/sshd').length,
  }).toEqual({ peakProbes: 5, executableReads: [42], policyProbes: 1 });
  expect((await fixture.readInstalled()).updatesChecks ?? 0).toBe(0);
  expect(first.updates).toMatchObject({ pendingAll: 1, pendingSecurity: 1 });
  expect(run.mock.calls.find(([command]) => command.executable === '/usr/sbin/sshd')?.[0].args)
    .toContain('user=root,host=10.1.0.11,addr=10.1.0.11,laddr=10.1.0.10,lport=22');
  expect(first.rows).toEqual(expect.arrayContaining([
    expect.objectContaining({ check: 'sshRootCredential', state: 'pass' }),
    expect.objectContaining({ check: 'sshPassword', state: 'fail' }),
    { check: 'firewall', state: 'pass' },
    { check: 'privateExposure', state: 'pass' },
  ]));
  const repair = { actionId: LOCAL_SERVICE_PUBLIC_PREVIEW_REVOKE_ACTION_ID_V1,
    target: { ...request, sessionId: 'dev-session', previewId: 'preview', exposureId: 'exposure' } } as const;
  routes = { coverage: 'complete', routes: [{ kind: 'unrestricted', repair }] };
  const nativeCalls = run.mock.calls.length;
  const updated = await inspect(true);
  expect(updated.grade).toEqual({ kind: 'graded', band: 'F' });
  expect(updated.rows).toContainEqual({ check: 'privateExposure', state: 'fail', risk: 'direct', repair });
  expect((await inspect(true, true)).rows).toContainEqual({
    check: 'privateExposure', state: 'unread', reason: 'private_routes_restricted',
  });
  expect(run).toHaveBeenCalledTimes(nativeCalls);
  rootKeyAllowed = true;
  expect((await inspect()).rows).toEqual(expect.arrayContaining([
    expect.objectContaining({ check: 'sshRootCredential', state: 'fail' }),
    expect.objectContaining({ check: 'sshPassword', state: 'pass' }),
  ]));
  conditionalPolicy = true;
  const beforeConditional = run.mock.calls.length;
  expect((await inspect()).rows).toContainEqual({ check: 'sshPassword', state: 'unread', reason: 'ssh_policy_unobserved' });
  expect(run.mock.calls.slice(beforeConditional).filter(([command]) => command.executable === '/usr/sbin/sshd')).toHaveLength(2);
  listenerUnread = true;
  const reread = await inspect();
  expect(reread.grade).toEqual({ kind: 'graded', band: 'F' });
  expect(reread.rows).toContainEqual({ check: 'sshRootCredential', state: 'unread', reason: 'ssh_reachability_unobserved' });
  expect(vi.mocked(axios.get).mock.calls).toHaveLength(homeReads);
});

it.skipIf(process.platform !== 'linux')('keeps ask-mode passive and returns admin recovery for an unread policy', async () => {
  const run = vi.fn(async (command: MachineSetupNativeCommand) => {
    expect(command.executable).toBe('/usr/bin/ss');
    expect(command.args).not.toContain('-ltnp');
    return ok(command.args.includes('-ltn') && command.args.includes('-4') ? tcpListener.split(' users:')[0] : '');
  });
  const fixture = await createNativeSoftwareInstallFixture({
    scenario: 'apt', adminAccessMode: 'ask',
    machineSecurity: { machineSecurityNative: { platform: 'linux', getEffectiveUid: () => 1000, run } },
  });
  const target = { machineId: fixture.machine.id };
  const result = MachineSecurityInspectResultV1Schema.parse(await fixture.client.invokeLocalMachineAction(
    RPC_METHODS.MACHINES_SECURITY_INSPECT, target, { rpcContext: fixture.context('machines.setup.plan') },
  ));
  expect(result.rows).toContainEqual({
    check: 'sshPassword', state: 'unread', reason: 'needs_admin_to_check', recovery: { actionId: 'machines.setup.adminAccess.set', target },
  });
  expect(run).toHaveBeenCalledTimes(4);
  expect(fixture.rootLaunches).toEqual([]);
});
