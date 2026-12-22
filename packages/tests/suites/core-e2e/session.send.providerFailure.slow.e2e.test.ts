import { randomUUID } from 'node:crypto';
import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  SESSION_INPUT_RESULT_GET_ACTION_ID_V1,
  SESSION_MESSAGE_SEND_ACTION_ID_V1,
  SESSION_SPAWN_NEW_ACTION_ID_V1,
  type ActionId,
} from '@happier-dev/protocol/actions/actionIds';
import { SessionSpawnNewActionResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';

import { startFinJourneyFixture, type FinJourneyFixture } from '../../src/testkit/finJourney';
import { writeOpenCodeResponsesBoundary } from '../../src/testkit/openCodeNativeBoundary';
import { createRunDirs } from '../../src/testkit/runDir';
import { runCliJson } from '../../src/testkit/uiE2e/cliJson';

const run = createRunDirs({ runLabel: 'core' });
const modelId = 'fixture/rate-limited-model';
const agentTarget = { kind: 'agent', identity: { pluginId: 'happier.agent.opencode', localId: 'opencode' } };

describe('signed Send observes a terminal native OpenCode refusal', () => {
  let testDir: string;
  let fixture: FinJourneyFixture | undefined;
  let machine: Awaited<ReturnType<FinJourneyFixture['enrollDaemon']>>;
  let bin: string;

  beforeAll(async () => {
    testDir = run.testDir('signed-send-opencode-provider-failure');
    bin = join(testDir, 'bin');
    await mkdir(bin, { recursive: true });
    await writeOpenCodeResponsesBoundary(bin, { rateLimitedModelId: modelId });
    fixture = await startFinJourneyFixture({ testDir });
    const owner = await fixture.createAccount('signed-sender');
    machine = await fixture.enrollDaemon(owner, { env: {
      HAPPIER_OPENCODE_BACKEND_MODE: 'server',
      HAPPIER_OPENCODE_PATH: join(bin, process.platform === 'win32' ? 'opencode.cmd' : 'opencode'),
    } });
  });

  afterAll(async () => { await fixture?.stop(); });

  it('reports the saved native failure on the original input instead of a replied status', async () => {
    const home = fixture;
    if (!home) throw new Error('Signed Send fixture did not start');
    const invoke = async (label: string, action: ActionId, input: unknown, acceptedExitCodes?: readonly number[]) => runCliJson({
      testDir, cliHomeDir: machine.homeDir, serverUrl: home.actionServerApiUrl, webappUrl: home.actionServerApiUrl,
      env: { ...process.env, NODE_OPTIONS: home.sourceOptions }, label,
      launchOptions: { preferSourceEntrypoint: true, skipSharedDepsBuild: true },
      ...(acceptedExitCodes ? { acceptedExitCodes } : {}),
      args: ['actions', 'invoke', action, '--server-id', machine.cliServerId,
        '--machine-id', machine.target.machineId, '--request-id', randomUUID(), '--yes', '--json',
        '--input-json', JSON.stringify(input)],
    });
    const started = await invoke('start-opencode', SESSION_SPAWN_NEW_ACTION_ID_V1, {
      executionTarget: machine.target, directory: { kind: 'path', path: machine.workspaceDir },
      agentTarget, permissionMode: 'default', connectedServices: { v: 2, bindingsByServiceId: {} },
      terminal: { mode: 'plain' }, creationKey: randomUUID(),
      modelSelection: { v: 2, updatedAt: Date.now(),
        ref: { source: 'native', agentTargetKey: 'agent:happier.agent.opencode/opencode', modelId } },
    });
    if (!started.ok) throw new Error(`OpenCode Start failed: ${JSON.stringify(started.error)}`);
    const launched = SessionSpawnNewActionResultV1Schema.parse(started.data);
    if (launched.type !== 'success') throw new Error(`OpenCode Start returned ${launched.type}`);
    const { sessionId } = launched;
    const localId = randomUUID();
    const message = 'Return an answer for this exact input.';
    const sent = await invoke('send', SESSION_MESSAGE_SEND_ACTION_ID_V1, {
      sessionId, localId, message, reply: 'wait',
    }, [1]);
    const saved = await invoke('saved-reply', SESSION_INPUT_RESULT_GET_ACTION_ID_V1, {
      sessionId, localId, projection: 'reply',
    });
    const settledInput = await invoke('settled-input', SESSION_INPUT_RESULT_GET_ACTION_ID_V1, {
      sessionId, localId,
    });
    const issue = {
      code: 'provider_endpoint_rate_limited',
      failureCause: { phase: 'turn', failureReason: 'rate_limit', httpStatus: 429 },
    };
    const nativePrompts = (await readFile(join(bin, 'native-opencode-rate-limit.log'), 'utf8')).trim()
      .split('\n').map(line => JSON.parse(line));
    expect(nativePrompts).toEqual([expect.objectContaining({ selectedModelId: modelId, input: expect.stringContaining(message) })]);
    expect(saved).toMatchObject({ ok: true, data: { ok: true, sessionId, localId,
      reply: { status: 'available', progress: { outcome: { kind: 'failed' } } },
    } });
    expect(settledInput).toMatchObject({ ok: true, data: { ok: true, sessionId, localId,
      result: { kind: 'failed', runtimeIssueV1: issue },
    } });
    // Older generic Action clients expose the result union directly.
    // Clients that classify failures expose the same result in error details.
    const failure = { status: 'failed', localId, runtimeIssueV1: issue };
    const code = 'session_input_turn_failed';
    if (sent.ok) {
      expect(sent.data).toMatchObject({ ...failure, code });
    } else {
      expect(sent.error).toMatchObject({ code, details: failure });
    }
  });
});
