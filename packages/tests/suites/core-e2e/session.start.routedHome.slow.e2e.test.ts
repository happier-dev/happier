import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it, onTestFinished } from 'vitest';

import { SESSION_MESSAGE_SEND_ACTION_ID_V1, SESSION_SPAWN_NEW_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { SessionSpawnNewActionResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { readRequestOrigin, REQUEST_ORIGIN_HEADER } from '@happier-dev/protocol/telemetryRequestOrigin';

import { startFinJourneyFixture } from '../../src/testkit/finJourney';
import { readProjectDaemonHomeProfile } from '../../src/testkit/daemon/projectDaemon';
import { startHttpRequestRecordingProxy, type HttpRequestRecordingProxy } from '../../src/testkit/httpRequestRecordingProxy';
import { writeOpenCodeResponsesBoundary } from '../../src/testkit/openCodeNativeBoundary';
import { createRunDirs } from '../../src/testkit/runDir';
import { runCliJson } from '../../src/testkit/uiE2e/cliJson';

const run = createRunDirs({ runLabel: 'core' });

function readSessionHostTraffic(proxy: HttpRequestRecordingProxy) {
  return proxy.entries().filter(request => {
    const process = readRequestOrigin(request.headers[REQUEST_ORIGIN_HEADER])?.process;
    return process === 'session-host' || process === 'runner';
  }).map(request => ({ method: request.method, status: request.statusCode }));
}

it('starts the native runner through the same-Home route configured for the daemon', async () => {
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
  const route = await startHttpRequestRecordingProxy({ targetBaseUrl: home.actionServerApiUrl });
  onTestFinished(route.stop);
  const owner = await home.createAccount('routed-session-host-owner', { enrollPqRecovery: true });
  const machine = await home.enrollDaemon(owner, { recoverMachineContentRoot: true, env: {
    HAPPIER_PUBLIC_SERVER_URL: home.actionServerApiUrl,
    HAPPIER_LOCAL_SERVER_URL: route.baseUrl,
    HAPPIER_OPENCODE_BACKEND_MODE: 'server',
    HAPPIER_OPENCODE_PATH: join(bin, process.platform === 'win32' ? 'opencode.cmd' : 'opencode'),
  } });
  const profile = await readProjectDaemonHomeProfile(machine.homeDir, machine.cliServerId);
  expect(profile.descriptor?.homeServerIdentityId).toBe(home.serverId);

  home.requestProxy.clear();
  route.clear();
  const action = (actionId: string, input: unknown) => runCliJson({
    testDir, cliHomeDir: machine.homeDir, serverUrl: home.actionServerApiUrl, webappUrl: home.actionServerApiUrl,
    env: { ...process.env, NODE_OPTIONS: home.sourceOptions }, label: 'start-on-same-home-route',
    launchOptions: { preferSourceEntrypoint: true, skipSharedDepsBuild: true },
    args: ['actions', 'invoke', actionId, '--server-id', machine.cliServerId,
      '--machine-id', machine.target.machineId, '--request-id', randomUUID(), '--yes', '--json',
      '--input-json', JSON.stringify(input)],
  });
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
  const configured = readSessionHostTraffic(route);
  const advertised = readSessionHostTraffic(home.requestProxy);
  expect(advertised.length).toBeGreaterThan(0);
  expect({
    configured,
    // A configured request can also appear on the upstream advertised listener.
    advertisedDirect: advertised.length - configured.length,
  }).toEqual({ configured: expect.arrayContaining([expect.objectContaining({ status: 200 })]), advertisedDirect: 0 });
});
