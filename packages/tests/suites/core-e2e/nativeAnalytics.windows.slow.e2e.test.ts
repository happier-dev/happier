import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { open } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { expect, it, onTestFinished } from 'vitest';

import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { TELEMETRY_EVENTS_OVERVIEW_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIdsDatabaseV1';
import { DEPLOYMENT_ENVIRONMENT_CREATE_ACTION_ID_V1, DEPLOYMENT_ENVIRONMENT_TELEMETRY_SET_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { DeploymentEnvironmentCreateResultV1Schema } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { DeploymentEnvironmentTelemetrySetSuccessV1Schema } from '@happier-dev/protocol/deployments/deploymentTelemetryV1';
import { DATABASE_TELEMETRY_MACHINE_ROLE_ID_V1, MachineRolesListResultV1Schema, MachineRolesMutationResultV1Schema } from '@happier-dev/protocol/machines/roles/machineRolesV1';
import { parseQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { ProjectSourcesCreateOutputV1Schema } from '@happier-dev/protocol/projects/sources/projectSourceV1';
import { resolvePluginStorePaths } from '../../../../apps/cli/src/plugins/store/paths';
import { startProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { applyTrustedLocalPluginFixture } from '../../src/testkit/externalSessionLiveLifecycleFixture';
import { repoRootDir } from '../../src/testkit/paths';
import { createRunDirs } from '../../src/testkit/runDir';
import { waitFor } from '../../src/testkit/timing';

const exec = promisify(execFile);

async function loopbackPorts(pid: number): Promise<number[]> {
  const { stdout } = await exec('netstat.exe', ['-ano', '-p', 'tcp'], { windowsHide: true });
  return stdout.split(/\r?\n/u).flatMap(line => {
    const [protocol, local, remote, , owner] = line.trim().split(/\s+/u);
    const match = /^127\.0\.0\.1:(\d+)$/u.exec(local ?? '');
    return protocol === 'TCP' && match && remote === '0.0.0.0:0' && owner === String(pid) ? [Number(match[1])] : [];
  });
}

it.runIf(process.platform === 'win32')('commits and reopens Analytics on the native Windows daemon default SQLite database', async () => {
  const action = parseQualifiedPluginActionId(TELEMETRY_EVENTS_OVERVIEW_ACTION_ID_V1);
  if (!action) throw new Error('Registered Telemetry Overview Action is missing');
  const qaHome = process.env.HAPPIER_HOME_DIR;
  if (!qaHome) throw new Error('Windows Analytics requires the native exact runner scratch Home');
  // Keep the fixture and SQLite WAL under the native runner's scratch directory.
  const testDir = createRunDirs({ logsDir: join(dirname(qaHome), '.windows-analytics'), runLabel: 'windows-analytics' }).testDir('collector');
  console.log('Windows Analytics native SQLite fixture path length', join(testDir, 'server', 'server-light-data', 'happier-server-light.sqlite').length);
  const home = await startProjectDaemonFixture({
    testDir, dbProvider: 'sqlite', personActionSurface: 'coreAction',
    serverEnv: { HAPPIER_FEATURE_DEPLOYMENTS__ENABLED: '1' },
    daemonEnv: {
      HAPPIER_JS_RUNTIME_PATH: undefined, HAPPIER_MANAGED_NODE_BIN: undefined, HAPPIER_NODE_PATH: undefined,
      HAPPIER_TELEMETRY_ANALYTICS_CLICKHOUSE_URL: '',
      HAPPIER_DEPLOYED_TELEMETRY_PORT: undefined,
    },
  });
  let token: string | undefined;
  onTestFinished(async () => {
    try {
      if (token) {
        const headers = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };
        const erased = await fetch(new URL('/v1/auth/account/delete', home.server.baseUrl), {
          method: 'POST', headers, body: JSON.stringify({ confirmation: 'DELETE' }),
        });
        const formerProfile = await fetch(new URL('/v1/account/profile', home.server.baseUrl), { headers });
        console.log('Windows Analytics Account teardown', erased.status, formerProfile.status);
        expect([erased.status, formerProfile.status]).toEqual([200, 401]);
      }
    } finally { await home.stop(); }
  });
  expect(new URL(home.server.baseUrl).hostname).toBe('127.0.0.1');
  const owner = await home.createAccount('windows-analytics-native-windows');
  token = owner.auth.token;
  const machine = await home.enrollDaemon(owner);
  const pid = machine.daemon.state.pid;
  const initialPorts = await loopbackPorts(pid);
  expect(initialPorts.includes(machine.daemon.state.httpPort), 'OS shows the daemon control listener on its live PID').toBe(true);
  console.log('Windows Analytics native Home and daemon ready', process.platform, process.arch);

  const { prepareSourceCliPluginUiArtifacts } = await import('../../../../apps/cli/scripts/prepareSourcePluginUiArtifacts.mjs');
  const prepared = await prepareSourceCliPluginUiArtifacts({ repoRoot: repoRootDir(), workspaceNames: ['plugins-telemetry'] });
  expect(prepared?.pluginFailures).toEqual([]);
  await applyTrustedLocalPluginFixture({
    daemonPort: machine.daemon.state.httpPort,
    controlToken: machine.daemon.state.controlToken,
    pluginRoot: join(repoRootDir(), 'packages/plugins/telemetry'),
    pluginId: action.pluginId,
    interactionId: 'native-analytics-install',
  });
  const { serverId } = home;
  const { machineId } = machine.target;
  const cli = await owner.actionsFromEnrolledCli(machine);
  const invoke = async (actionId: ActionId, input: unknown, review = false) => {
    const context = { externalActionTarget: { kind: 'machine' as const, machineId }, presentUserConfirmation: { actionId } };
    const execution = await (review ? cli.executeReviewed(actionId, input, context) : cli.execute(actionId, input, context));
    if (!execution.ok) {
      const missingModule = execution.errorCode === 'ERR_MODULE_NOT_FOUND'
        ? /Cannot find (?:module|package) '[^']+'/.exec(execution.error)?.[0]
        : undefined;
      throw new Error(`Windows Analytics ${actionId} refused (${execution.errorCode})${missingModule ? ` ${missingModule}` : ''}`);
    }
    return execution.result;
  };
  const readRoles = async () => MachineRolesListResultV1Schema.parse(await invoke('machines.roles.list', machine.target));
  const roleId = DATABASE_TELEMETRY_MACHINE_ROLE_ID_V1;
  await waitFor(async () => {
    const roles = await readRoles();
    return roles.status === 'ready' && roles.roles.some(role => role.id === roleId);
  }, { context: 'the enrolled daemon publishes its installed Telemetry role', failFast: true });
  const roles = await readRoles();
  if (roles.status !== 'ready') throw new Error(`Windows Analytics Machine roles unavailable (${roles.status})`);
  const role = roles.roles.find(candidate => candidate.id === roleId);
  if (!role) throw new Error('Windows Analytics daemon has no registered Telemetry role');
  if (!role.active) {
    const result = MachineRolesMutationResultV1Schema.parse(await invoke('machines.roles.set', {
      ...machine.target, expectedMetadataVersion: roles.metadataVersion, expectedPolicy: roles.policy,
      policy: { active: [...new Set([...roles.policy.active, role.id])] },
    }, true));
    expect(['applied', 'satisfied', 'unchanged']).toContain(result.status);
  }
  const isTelemetryActive = async () => {
    const roles = await readRoles();
    return roles.status === 'ready' && roles.roles.some(role => role.id === roleId && role.active);
  };
  await waitFor(isTelemetryActive, { context: 'the enrolled daemon activates its Telemetry role', failFast: true });
  console.log('Windows Analytics native Telemetry role listed and active');
  const project = ProjectSourcesCreateOutputV1Schema.parse(await invoke('projects.sources.create', {
    serverId, name: 'Windows Analytics Native Windows SQLite', requestKey: randomUUID(), defaultRef: 'main',
    repository: {
      provider: { id: 'happier.scm.forge.github/github', kind: 'github', displayName: 'Fixture repository',
        baseUrl: 'https://forge.example.invalid' },
      repository: { nameWithOwner: 'example/windows-sqlite',
        cloneUrl: 'https://forge.example.invalid/example/windows-sqlite.git', visibility: 'private' }, protocol: 'https',
    },
  }));
  if (!project.ok) throw new Error(`Windows Analytics Project creation refused (${project.error})`);
  const environment = DeploymentEnvironmentCreateResultV1Schema.parse(await invoke(DEPLOYMENT_ENVIRONMENT_CREATE_ACTION_ID_V1, {
    serverId, projectSourceId: project.source.id, requestKey: randomUUID(), name: 'Windows Analytics Analytics', controllerMachineId: machineId,
    definition: { from: 'repository', ref: 'main' }, retainPreviousDeployments: 1,
    purpose: 'standard', protection: 'nonProduction', deployerMode: 'managers',
  }, true));
  if (!environment.ok) throw new Error(`Windows Analytics Environment creation refused (${environment.error})`);
  const { environmentId } = environment;
  const before = new Set(await loopbackPorts(pid));
  const assignment = DeploymentEnvironmentTelemetrySetSuccessV1Schema.parse(await invoke(DEPLOYMENT_ENVIRONMENT_TELEMETRY_SET_ACTION_ID_V1, {
    serverId, environmentId, expectedRevision: environment.revision, collector: { machineId }, capabilities: { events: true },
  }, true));
  if (!('eventsPublicKey' in assignment) || !assignment.eventsPublicKey) throw new Error('Windows Analytics signed assignment did not issue an events key');
  let collectorPort: number | undefined;
  await waitFor(async () => {
    const arrivals = (await loopbackPorts(pid)).filter(port => !before.has(port));
    if (arrivals.length > 1) throw new Error('Windows Analytics found more than one new listener on the enrolled daemon');
    collectorPort = arrivals[0];
    return collectorPort !== undefined;
  }, { context: 'signed assignment opens the exact daemon loopback Collector', failFast: true });

  const at = Date.now();
  const events = ['$pageview', 'windows-analytics-signup'].map(name => ({ id: randomUUID(), name, at, path: '/windows-analytics', actorId: 'windows-analytics-disposable' }));
  const response = await fetch(`http://127.0.0.1:${collectorPort}/v1/analytics/events`, {
    method: 'POST', headers: { authorization: `Bearer ${assignment.eventsPublicKey}`, 'content-type': 'application/json' },
    body: JSON.stringify({ events }),
  });
  expect(response.status, 'Native Collector accepted this signed Environment key').toBe(200);
  expect(await response.json()).toMatchObject({ accepted: 2 });
  const readOverview = () => invoke('action.invoke', { action, input: {
    serverId, environmentId, since: at - 60_000, until: at + 60_000, bucketMs: 60_000, limit: 10,
  } });
  const expected = { trend: { totalEvents: 2 }, pageviews: { totalEvents: 1 } };
  expect(await readOverview()).toMatchObject(expected);
  const { storageDir } = resolvePluginStorePaths({ happyHomeDir: machine.homeDir });
  const database = await open(join(storageDir, action.pluginId, 'databases', 'analytics.sqlite'), 'r');
  try {
    const header = Buffer.alloc(16);
    expect((await database.read(header)).bytesRead).toBe(16);
    expect(header.toString('utf8')).toBe('SQLite format 3\u0000');
  } finally { await database.close(); }
  console.log('Windows Analytics native signed Overview and SQLite bytes verified', 2, 1);
  await machine.restart();
  expect(machine.daemon.state.pid).not.toBe(pid);
  await waitFor(isTelemetryActive, { context: 'the restarted daemon publishes its active Telemetry role', failFast: true });
  expect(await readOverview()).toMatchObject(expected);
  console.log('Windows Analytics native signed Overview after daemon restart', 2, 1);
});
