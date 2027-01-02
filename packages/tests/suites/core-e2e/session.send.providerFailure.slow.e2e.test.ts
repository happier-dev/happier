import { randomUUID } from 'node:crypto';
import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ExecutionRunGetResponseSchema, ExecutionRunStartResponseSchema } from '@happier-dev/protocol/execution/runs/responseSchemas';

import {
  EXECUTION_RUN_GET_ACTION_ID_V1,
  EXECUTION_RUN_START_ACTION_ID_V1,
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
import { waitFor } from '../../src/testkit/timing';
import { fetchAllSidechainMessages } from '../../src/testkit/sessions';
import { readSessionMessageReply } from '../../../../apps/cli/src/session/services/sessionMessageReply';
import { runWithServerHttpBaseUrl } from '../../../../apps/cli/src/api/client/serverHttpBaseUrl';

const run = createRunDirs({ runLabel: 'core' });
const modelId = 'fixture/rate-limited-model';
const agentTarget = { kind: 'agent', identity: { pluginId: 'happier.agent.opencode', localId: 'opencode' } };
const failureMessage = 'Use the provider limit for this exact input.';
const issue = {
  code: 'provider_endpoint_rate_limited',
  failureCause: { phase: 'turn', failureReason: 'rate_limit', httpStatus: 429 },
};

describe('signed Send observes a terminal native OpenCode refusal', () => {
  let testDir: string;
  let owner: Awaited<ReturnType<FinJourneyFixture['createAccount']>>;
  let fixture: FinJourneyFixture | undefined;
  let machine: Awaited<ReturnType<FinJourneyFixture['enrollDaemon']>>;
  let bin: string;

  beforeAll(async () => {
    testDir = run.testDir('signed-send-opencode-provider-failure');
    bin = join(testDir, 'bin');
    await mkdir(bin, { recursive: true });
    await writeOpenCodeResponsesBoundary(bin, { nativeReply: { modelId, text: 'Ready.' },
      rateLimitedModelId: modelId, rateLimitedPrompt: failureMessage });
    console.info('[OPUS_F1_FIXTURE] start_home');
    fixture = await startFinJourneyFixture({ testDir, serverEnv: { HAPPIER_FEATURE_EXECUTION_RUNS__ENABLED: '1' } });
    console.info('[OPUS_F1_FIXTURE] enroll_account');
    owner = await fixture.createAccount('signed-sender');
    console.info('[OPUS_F1_FIXTURE] enroll_machine');
    machine = await fixture.enrollDaemon(owner, {
      recoverMachineContentRoot: true,
      env: {
        HAPPIER_OPENCODE_BACKEND_MODE: 'server',
        HAPPIER_OPENCODE_PATH: join(bin, process.platform === 'win32' ? 'opencode.cmd' : 'opencode'),
      },
    });
    console.info('[OPUS_F1_FIXTURE] machine_ready');
  });

  afterAll(async () => {
    if (testDir && !machine) {
      for (const [component, file] of [
        ['home', join(testDir, 'server.attempt-1.stderr.log')],
        ['daemon', join(testDir, 'signed-sender', 'daemon.stderr.log')],
      ]) {
        const log = await readFile(file, 'utf8').catch(() => undefined);
        const codes = [...new Set(log?.match(/\b(?:ECONNREFUSED|ECONNRESET|ETIMEDOUT|EACCES|EADDRINUSE|ERR_MODULE_NOT_FOUND|ERR_PNPM_NO_IMPORTER_MANIFEST_FOUND|source_bundle_unavailable|metadata_privacy_upgrade_required)\b/gu) ?? [])];
        console.info('[OPUS_F1_FIXTURE]', { component, observed: log !== undefined, codes });
      }
    }
    await fixture?.stop();
  });

  const start = async () => {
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
    return { invoke, sessionId: launched.sessionId };
  };

  it('reports the saved native failure on the original input instead of a replied status', async () => {
    const { invoke, sessionId } = await start();
    const localId = randomUUID();
    const message = failureMessage;
    const sent = await invoke('send', SESSION_MESSAGE_SEND_ACTION_ID_V1, {
      sessionId, localId, message, reply: 'wait',
    }, [1]);
    const saved = await invoke('saved-reply', SESSION_INPUT_RESULT_GET_ACTION_ID_V1, {
      sessionId, localId, projection: 'reply',
    });
    const settledInput = await invoke('settled-input', SESSION_INPUT_RESULT_GET_ACTION_ID_V1, {
      sessionId, localId,
    });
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

  it('preserves the rate-limit cause from the admitted native Run input in signed Send', async () => {
    const { invoke, sessionId } = await start();
    const firstInput = randomUUID();
    const started = await invoke('start-opencode-run', EXECUTION_RUN_START_ACTION_ID_V1, {
      sessionId, intent: 'agent', backendTarget: { kind: 'builtInAgent', agentId: 'opencode' },
      instructions: 'Complete an initial control turn.', localInputId: firstInput,
      permissionMode: 'default', connectedServices: 'native', modelId,
      retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'request_response',
      capabilitySelection: { mcp: { managedServersEnabled: false, happierToolsEnabled: false,
        forceIncludeServerIds: [], forceExcludeServerIds: [] },
        skills: { v: 1, forceIncludeSkillIds: [], forceExcludeSkillIds: ['happier:happier'] } },
    });
    if (!started.ok) throw new Error('The signed OpenCode Run Start was refused');
    const { runId, sidechainId } = ExecutionRunStartResponseSchema.parse(started.data);
    await waitFor(async () => {
      const observed = await invoke('read-opencode-run', EXECUTION_RUN_GET_ACTION_ID_V1, { sessionId, runId });
      if (!observed.ok) return false;
      const { run } = ExecutionRunGetResponseSchema.parse(observed.data);
      if (run.status === 'failed') throw new Error(`The OpenCode Run settled before its follow-up (${run.error?.code})`);
      const last = run.inputTurns?.last;
      return last?.state === 'completed' && last.inputIds.includes(firstInput);
    }, { timeoutMs: 60_000, failFast: true, context: 'the initial native Run control turns idle' });

    const localId = randomUUID();
    const message = `${failureMessage} ${localId}`;
    const sent = await invoke('send-opencode-run', SESSION_MESSAGE_SEND_ACTION_ID_V1, {
      sessionId, localId, message, reply: 'wait', timeoutSeconds: 30, recipient: { kind: 'execution_run', runId },
    }, [1]);
    const nativePrompts = (await readFile(join(bin, 'native-opencode-rate-limit.log'), 'utf8')).trim()
      .split('\n').map(line => JSON.parse(line));
    expect(nativePrompts.filter(entry => entry.input.includes(localId))).toEqual([
      expect.objectContaining({ selectedModelId: modelId, input: expect.stringContaining(message) }),
    ]);
    const observed = await invoke('read-failed-opencode-run', EXECUTION_RUN_GET_ACTION_ID_V1, { sessionId, runId });
    expect(observed.ok).toBe(true);
    const { run } = ExecutionRunGetResponseSchema.parse(observed.data);
    expect(run.inputTurns?.last).toMatchObject({ state: 'failed', inputIds: [localId], error: { runtimeIssueV1: issue } });
    const turnId = run.inputTurns!.last!.turnId;
    const baseUrl = fixture!.actionServerApiUrl;
    const custody = await runWithServerHttpBaseUrl(baseUrl, () =>
      readSessionMessageReply({ sessionId, localId, credentials: owner.credentials }));
    const rows = await fetchAllSidechainMessages({ baseUrl, token: owner.auth.token, sessionId, sidechainId });
    const inputRow = rows.find(row => row.localId === localId);
    expect(inputRow).toBeDefined();
    expect(rows.filter(row => row.seq > inputRow!.seq && row.localId?.endsWith(':turn_failed'))).toHaveLength(1);
    expect(custody).toMatchObject({ status: 'available', progress: { acceptedTurnId: turnId, outcome: { kind: 'failed' } } });
    const failure = { status: 'failed', localId, runtimeIssueV1: issue };
    const code = 'session_input_turn_failed';
    if (sent.ok) expect(sent.data).toMatchObject({ ...failure, code });
    else expect(sent.error).toMatchObject({ code, details: failure });
  }, 240_000);
});
