import axios from 'axios';
import { expect, it, vi } from 'vitest';
import type { MachineSetupNativeCommand } from '@happier-dev/cli-common/machineSetup';
import { MachineSetupPlanResultV1Schema } from '@happier-dev/protocol/machines/managed/actionsV1';
import { MachineSecurityInspectResultV1Schema } from '@happier-dev/protocol/machines/security/machineSecurityInspectV1';
import { LOCAL_SERVICE_PUBLIC_PREVIEW_REVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { createNativeSoftwareInstallFixture } from '@/testkit/machines/nativeSoftwareInstall';
import { packageOs } from '@/testkit/machines/nativeSoftwareOs';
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

it.skipIf(process.platform !== 'linux')('keeps Security entry and refresh unprivileged on a preauthorized non-root Machine', async () => {
  const run = vi.fn(async (command: MachineSetupNativeCommand) => {
    if (command.args.includes('/usr/sbin/nft')) return ok(rules);
    if (command.executable === '/usr/bin/ss' && command.args.includes('-ltn') && command.args.includes('-4')) {
      return ok(tcpListener.split(' users:')[0]);
    }
    return ok();
  });
  const fixture = await createNativeSoftwareInstallFixture({ scenario: 'apt', adminAccessMode: 'preauthorized',
    machineSecurity: { machineSecurityNative: { platform: 'linux', getEffectiveUid: () => 1000, readFile: async () => '', run } },
  });
  const machineId = fixture.machine.id;
  const rpcContext = fixture.context('machines.setup.plan');
  const observeSecurity = async (observation?: 'settled') => MachineSecurityInspectResultV1Schema.parse(
    await fixture.client.invokeLocalMachineAction(RPC_METHODS.MACHINES_SECURITY_INSPECT,
      { machineId, observation }, { rpcContext }),
  );
  const entry = await observeSecurity('settled');
  const refresh = await observeSecurity();
  const elevationCount = run.mock.calls.filter(([command]) => command.executable === '/usr/bin/sudo').length;
  const protectedFacts = (result: typeof entry) => result.rows.filter(row => row.check === 'firewall' || row.check === 'sshPassword');
  const firewall = { check: 'firewall', state: 'unread', reason: 'needs_admin_to_check',
    recovery: { actionId: 'machines.setup.adminAccess.set', target: { machineId } } };
  const ssh = { ...firewall, check: 'sshPassword' };
  expect({ elevationCount, entry: protectedFacts(entry), refresh: protectedFacts(refresh) }).toEqual({
    elevationCount: 0, entry: expect.arrayContaining([firewall, ssh]), refresh: expect.arrayContaining([firewall, ssh]),
  });
});

it('checks protected Security facts through one explicit Setup Plan', async () => {
  const fixture = await createNativeSoftwareInstallFixture({ scenario: 'apt', adminAccessMode: 'preauthorized',
    machineSecurity: { readMachineSecurityPrivateRoutes: () => ({ coverage: 'complete', routes: [{ kind: 'publicApplication' }] }) },
  });
  packageOs.emptyLegacyInputFirewall = true;
  packageOs.runNative = async command => {
    if (command.executable === '/usr/bin/ss') return ok();
    if (command.executable === '/usr/sbin/nft') return ok(rules);
    return null;
  };
  const input = { homeId: 'srv_home', machineId: fixture.machine.id, mode: 'check', checkAccess: 'administrator' };
  const result = await fixture.createExecutor(fixture.credentials).execute('machines.setup.plan', input,
    fixture.context('machines.setup.plan'));
  if (!result.ok) throw new Error(result.errorCode);
  const parsed = MachineSetupPlanResultV1Schema.parse(result.result);
  expect(parsed.security?.rows.find(row => row.check === 'firewall')).toEqual({ check: 'firewall', state: 'pass' });
  expect(fixture.rootLaunches).toHaveLength(1);
  expect(fixture.rootPlans).toEqual([]);
});

it.skipIf(process.platform !== 'linux')('checks a recipe with a daemon identity binding without probing sudo', async () => {
  const ref = { pluginId: 'com.example.daemon-identity', recipeId: 'inspect', revision: '1' };
  const fixture = await createNativeSoftwareInstallFixture({ scenario: 'apt', adminAccessMode: 'preauthorized',
    additionalPlugins: [{ files: {}, manifest: { schemaVersion: 2, id: ref.pluginId, version: '1.0.0',
      displayName: 'Daemon identity check', runtime: { apiVersion: 1 }, contributes: { machineRecipes: [{
        id: ref.recipeId, revision: ref.revision, title: 'Read daemon user',
        inputSchema: { type: 'object', properties: {}, additionalProperties: false },
        steps: [{ id: 'check-user', kind: 'command', executable: 'fixture-effect', args: [],
          check: { executable: 'fixture-check', args: [{ kind: 'targetFact', fact: 'daemon.username' }],
            unsatisfiedExitCodes: [1] } }],
      }] } } }],
  });
  packageOs.runNative = async command => {
    if (command.executable === 'sudo') return ok();
    if (command.executable === 'id' && command.args.length === 0)
      return ok('uid=1001(daemon-user) gid=1001(machine-group) groups=1001(machine-group)');
    if (command.executable === 'fixture-check' && command.args[0] === 'daemon-user') return ok();
    return null;
  };
  const result = await fixture.createExecutor(fixture.credentials).execute('machines.setup.plan', {
    homeId: 'srv_home', machineId: fixture.machine.id, mode: 'check', candidateCheckRecipes: [{ ref, inputs: {} }],
  }, fixture.context('machines.setup.plan'));
  expect(result).toMatchObject({ ok: true, result: { candidateCheckSupport: [{ ref, status: 'satisfied' }] } });
  expect(fixture.nativeCommands.filter(command => command.executable === 'sudo')).toEqual([]);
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

// Recorded on a hosted Debian 12 sandbox whose daemon runs as root, 2026-12-24: Debian's own empty nft table, socket
// SSH on every address, the provider's own program on 49983 and one link-local address towards the provider's host.
const hostedSandbox = {
  ruleset: '{"nftables": [{"metainfo": {"version": "1.0.6", "release_name": "Lester Gooch #5", "json_schema_version": 1}}, {"table": {"family": "inet", "name": "filter", "handle": 1}}, {"chain": {"family": "inet", "table": "filter", "name": "input", "handle": 1, "type": "filter", "hook": "input", "prio": 0, "policy": "accept"}}, {"chain": {"family": "inet", "table": "filter", "name": "forward", "handle": 2, "type": "filter", "hook": "forward", "prio": 0, "policy": "accept"}}, {"chain": {"family": "inet", "table": "filter", "name": "output", "handle": 3, "type": "filter", "hook": "output", "prio": 0, "policy": "accept"}}]}',
  tcp6: 'LISTEN 0      4096      *:22       *:* users:(("sshd",pid=343,fd=3),("systemd",pid=1,fd=52))\n'
    + 'LISTEN 0      4096      *:49983    *:* users:(("envd",pid=361,fd=11))\n',
  sockets: '[::]:22                      ssh.socket                      ssh.service\n',
  sshd: 'permitrootlogin yes\npubkeyauthentication yes\npasswordauthentication yes\nkbdinteractiveauthentication no\nauthenticationmethods any\n',
  hardened: 'permitrootlogin no\npubkeyauthentication yes\npasswordauthentication no\nkbdinteractiveauthentication no\nauthenticationmethods publickey\n',
};

it.skipIf(process.platform !== 'linux')('grades a root sandbox from what its own image can say', async () => {
  let hardened = false;
  let inputRules = hostedSandbox.ruleset;
  const run = async (command: MachineSetupNativeCommand) => {
    if (command.executable === '/usr/bin/ss') return ok(command.args.includes('-ltnp') && command.args.includes('-6') ? hostedSandbox.tcp6 : '');
    if (command.executable === '/usr/sbin/nft') return ok(inputRules);
    if (command.executable === '/usr/bin/systemctl') return ok(command.args[0] === 'list-sockets' ? hostedSandbox.sockets
      : 'ExecStart={ path=/usr/sbin/sshd ; argv[]=/usr/sbin/sshd -D $SSHD_OPTS ; ignore_errors=no }\n');
    if (command.executable === '/usr/sbin/sshd') return ok(hardened ? hostedSandbox.hardened : hostedSandbox.sshd);
    throw new Error(`Unexpected native probe ${command.executable}`);
  };
  const fixture = await createNativeSoftwareInstallFixture({ scenario: 'apt', machineSecurity: {
    readMachineSecurityAgentUse: () => false,
    readMachineSecurityPrivateRoutes: () => ({ coverage: 'local', routes: [] }),
    machineSecurityNative: { platform: 'linux', getEffectiveUid: () => 0, run, readFile: async () => '',
      readExecutable: async pid => pid === 361 ? '/usr/bin/envd' : pid === 1 ? '/usr/lib/systemd/systemd' : '/usr/sbin/sshd',
      assertExecutable: async () => {},
      readInterfaces: () => ({ eth0: [{ address: '169.254.0.21', family: 'IPv4', cidr: null, internal: false, netmask: '', mac: '02:fc:00:00:00:05' },
        { address: 'fe80::fc:ff:fe00:5', family: 'IPv6', scopeid: 2, cidr: null, internal: false, netmask: '', mac: '02:fc:00:00:00:05' }] }) },
  } });
  await fixture.client.publishMachineSetupUpdates({ status: 'unavailable', backend: 'apt', reason: 'package_lists_missing', rebootNeeded: false });
  const target = { machineId: fixture.machine.id };
  const inspect = async (observation?: 'settled') => MachineSecurityInspectResultV1Schema.parse(await fixture.client.invokeLocalMachineAction(
    RPC_METHODS.MACHINES_SECURITY_INSPECT, { ...target, ...(observation ? { observation } : {}) }, { rpcContext: fixture.context('machines.setup.plan') }));
  const before = await inspect('settled');
  expect(before.grade).toEqual({ kind: 'graded', band: 'F' });
  expect(before.rows).toEqual([
    expect.objectContaining({ check: 'sshRootCredential', state: 'fail', repair: expect.objectContaining({ target }) }),
    expect.objectContaining({ check: 'sshPassword', state: 'fail' }),
    { check: 'privateExposure', state: 'unread', reason: 'public_addresses_not_included' },
    { check: 'firewall', state: 'fail', risk: 'gap', repair: { actionId: 'machines.reachability.configure', target } },
    { check: 'isolation', state: 'inapplicable', reason: 'no_agent_sessions' },
    expect.objectContaining({ check: 'osUpdates', state: 'unread', reason: 'package_lists_missing' }),
    { check: 'rebootRequired', state: 'pass', evidence: { rebootNeeded: false } },
  ]);
  inputRules = rules.replaceAll('10.1.0.', '169.254.0.');
  expect((await inspect()).rows).toEqual(expect.arrayContaining([
    expect.objectContaining({ check: 'sshRootCredential', state: 'fail' }),
    expect.objectContaining({ check: 'sshPassword', state: 'fail' }),
  ]));
  inputRules = hostedSandbox.ruleset;
  hardened = true;
  const after = await inspect();
  expect(after.rows).toEqual(expect.arrayContaining([
    { check: 'sshRootCredential', state: 'pass' }, { check: 'sshPassword', state: 'pass' }]));
  // One finished point leaves the rest standing: with the lists present, waiting security updates count too.
  expect(after.rows.filter(row => row.state === 'fail').map(row => row.check)).toEqual(['firewall', 'osUpdates']);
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
