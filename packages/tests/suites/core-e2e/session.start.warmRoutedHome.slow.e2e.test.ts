import { randomUUID } from 'node:crypto';
import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it, onTestFinished } from 'vitest';

import { SESSION_MESSAGE_SEND_ACTION_ID_V1, SESSION_SPAWN_NEW_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { MACHINE_RESOURCES_ACTION_IDS } from '@happier-dev/protocol/actions/specs/machineResourcesActionIdsV1';
import { MachineResourcesPolicyGetResultV1Schema, MachineResourcesPolicyMutationResultV1Schema } from '@happier-dev/protocol/machines/resources/machineResourcesPolicyV1';
import { SessionSpawnNewActionResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { readRequestOrigin, REQUEST_ORIGIN_HEADER } from '@happier-dev/protocol/telemetryRequestOrigin';

import { startFinJourneyFixture } from '../../src/testkit/finJourney';
import { readProjectDaemonHomeProfile } from '../../src/testkit/daemon/projectDaemon';
import { startHttpRequestRecordingProxy, type HttpRequestRecordingProxy } from '../../src/testkit/httpRequestRecordingProxy';
import { writeOpenCodeResponsesBoundary } from '../../src/testkit/openCodeNativeBoundary';
import { createRunDirs } from '../../src/testkit/runDir';
import { createEphemeralTlsServerFixture } from '../../src/testkit/tls/ephemeralTlsServerFixture.mjs';
import { runCliJson } from '../../src/testkit/uiE2e/cliJson';

const run = createRunDirs({ runLabel: 'core' });

function readHostedAccountSettings(proxy: HttpRequestRecordingProxy) {
  return proxy.entries().filter(request => {
    const origin = readRequestOrigin(request.headers[REQUEST_ORIGIN_HEADER]);
    return request.path === '/v2/account/settings' && origin?.process === 'session-host';
  }).map(request => ({
    method: request.method,
    status: request.statusCode,
    authenticated: Boolean(request.headers.authorization),
  }));
}

it('boots the warm Session Host runner by reading Account Settings over its configured TLS route', async () => {
  const testDir = run.testDir('routed-session-host');
  const bin = join(testDir, 'bin');
  const modelId = 'fixture/routed-local-model';
  await mkdir(bin, { recursive: true });
  await writeOpenCodeResponsesBoundary(bin, { nativeReply: { modelId, text: 'Ready.' } });

  // One real SQLite Home through two real HTTP listeners. The first is its advertised
  // origin. The second models an explicitly configured local or forwarded route.
  const home = await startFinJourneyFixture({ testDir, requestObservation: {} });
  onTestFinished(home.stop);
  if (!home.requestProxy) throw new Error('Expected advertised Home listener');
  const certificate = await createEphemeralTlsServerFixture();
  onTestFinished(certificate.cleanup);
  const route = await startHttpRequestRecordingProxy({
    targetBaseUrl: home.actionServerApiUrl,
    tls: {
      cert: await readFile(certificate.leafCertificatePath),
      key: await readFile(certificate.privateKeyPath),
    },
  });
  onTestFinished(route.stop);
  const owner = await home.createAccount('routed-session-host-owner', { enrollPqRecovery: true });
  const machine = await home.enrollDaemon(owner, { recoverMachineContentRoot: true, env: {
    HAPPIER_PUBLIC_SERVER_URL: home.actionServerApiUrl,
    HAPPIER_LOCAL_SERVER_URL: route.baseUrl,
    NODE_EXTRA_CA_CERTS: certificate.caCertificatePath,
    HAPPIER_LOG_LEVEL: 'debug',
    HAPPIER_OPENCODE_BACKEND_MODE: 'server',
    HAPPIER_OPENCODE_PATH: join(bin, process.platform === 'win32' ? 'opencode.cmd' : 'opencode'),
  } });
  const profile = await readProjectDaemonHomeProfile(machine.homeDir, machine.cliServerId);
  expect(profile.descriptor?.homeServerIdentityId).toBe(home.serverId);

  const action = (actionId: string, input: unknown) => runCliJson({
    testDir, cliHomeDir: machine.homeDir, serverUrl: home.actionServerApiUrl, webappUrl: home.actionServerApiUrl,
    env: { ...process.env, NODE_OPTIONS: home.sourceOptions }, label: 'start-on-same-home-route',
    launchOptions: { preferSourceEntrypoint: true, skipSharedDepsBuild: true },
    acceptedExitCodes: [1],
    args: ['actions', 'invoke', actionId, '--server-id', machine.cliServerId,
      '--machine-id', machine.target.machineId, '--request-id', randomUUID(), '--yes', '--json',
      '--input-json', JSON.stringify(input)],
  });
  const [readPolicy, writePolicy] = MACHINE_RESOURCES_ACTION_IDS;
  const policyResult = await action(readPolicy, { machineId: machine.target.machineId });
  if (!policyResult.ok) throw new Error('The disposable Machine resource policy could not be read');
  const policy = MachineResourcesPolicyGetResultV1Schema.parse(policyResult.data);
  if (policy.status !== 'ready') throw new Error('The disposable Machine resource policy was unavailable');
  const warmth = await action(writePolicy, { machineId: machine.target.machineId,
    expectedRevision: policy.revision, patch: { processes: { warmSessionHost: true } } });
  if (!warmth.ok) throw new Error('The disposable Machine refused the warm Session Host policy');
  const persistedPolicy = MachineResourcesPolicyMutationResultV1Schema.parse(warmth.data);
  expect(persistedPolicy).toMatchObject({ status: 'applied', policy: { processes: { warmSessionHost: true } } });

  const logPath = machine.daemon.state.daemonLogPath;
  if (!logPath) throw new Error('The enrolled daemon did not publish its local log path');
  const readHostLaunches = async () => {
    const log = await readFile(logPath, 'utf8');
    return log.split('\n').flatMap(line => {
      const match = /Session host launched .*"pid"\s*:\s*(\d+)/u.exec(line);
      return match ? [Number(match[1])] : [];
    });
  };
  await expect.poll(readHostLaunches, { timeout: 60_000 }).toHaveLength(1);
  const standby = await readHostLaunches();
  home.requestProxy.clear();
  route.clear();

  const started = await action(SESSION_SPAWN_NEW_ACTION_ID_V1, {
    executionTarget: machine.target, directory: { kind: 'path', path: machine.workspaceDir },
    agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.opencode', localId: 'opencode' } },
    permissionMode: 'default', connectedServices: { v: 2, bindingsByServiceId: {} },
    terminal: { mode: 'plain' }, creationKey: randomUUID(),
    modelSelection: { v: 2, updatedAt: Date.now(),
      ref: { source: 'native', agentTargetKey: 'agent:happier.agent.opencode/opencode', modelId } },
  });
  if (!started.ok) throw new Error('Signed Start was refused before runner readiness');
  const settlement = SessionSpawnNewActionResultV1Schema.parse(started.data);
  if (settlement.type !== 'success') throw new Error(`Start settled as ${settlement.type}`);
  const reply = await action(SESSION_MESSAGE_SEND_ACTION_ID_V1, { sessionId: settlement.sessionId,
    localId: randomUUID(), message: 'Acknowledge this Session.', reply: 'wait', timeoutSeconds: 100 });
  expect(reply).toMatchObject({ ok: true, data: { outcome: { text: 'Ready.' } } });
  expect(await readHostLaunches()).toEqual(standby);
  const configured = readHostedAccountSettings(route);
  expect(configured).toEqual(expect.arrayContaining([{ method: 'GET', status: 200, authenticated: true }]));
  // The configured TLS route forwards to the advertised listener. An extra
  // request there would mean the Session Host bypassed the selected TLS route.
  expect(readHostedAccountSettings(home.requestProxy)).toEqual(configured);
});
