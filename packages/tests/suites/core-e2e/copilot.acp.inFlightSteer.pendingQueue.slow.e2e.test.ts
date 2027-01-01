import { afterEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import { delimiter, join, resolve } from 'node:path';
import { resolveAgentCliOverrideEnvKey } from '@happier-dev/cli-common/agents/resolution';
import { SessionRuntimeFailureCauseV1Schema } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { SpawnSessionErrorCodeSchema } from '@happier-dev/protocol/sessions/spawnSession';
import { SessionTurnsProjectionV1Schema } from '@happier-dev/protocol/sessions/turns/sessionTurnV1';

import { createCliActionExecutorFromCredentials } from '../../../../apps/cli/src/session/actions/createCliActionExecutorFromCredentials';

import { createRunDirs } from '../../src/testkit/runDir';
import { createTempDirHandle, type TempDirHandle } from '../../src/testkit/fs/tempDir';
import { startServerLight, type StartedServer } from '../../src/testkit/process/serverLight';
import { createTestAuth } from '../../src/testkit/auth';
import { fetchMessagesSince, fetchSessionV2 } from '../../src/testkit/sessions';
import { repoRootDir } from '../../src/testkit/paths';
import { encryptDataKeyBase64, decryptDataKeyBase64 } from '../../src/testkit/rpcCrypto';
import { waitFor } from '../../src/testkit/timing';
import { writeTestManifestForServer } from '../../src/testkit/manifestForServer';
import { seedCliAuthForTestAccount } from '../../src/testkit/cliAuth';
import { daemonControlPostJson } from '../../src/testkit/daemon/controlServerClient';
import { readDaemonDiagnostics, startTestDaemon, type StartedDaemon } from '../../src/testkit/daemon/daemon';
import { fetchJson } from '../../src/testkit/http';
import { enqueuePendingQueueV2, listPendingQueueV2 } from '../../src/testkit/pendingQueueV2';
import { readDecryptedSessionMetadataV2 } from '../../src/testkit/sessionHandoffMetadata';

import { resolveAcpSdkTestRuntime } from "../../src/testkit/providers/acpSdkTestRuntime";

const run = createRunDirs({ runLabel: 'core' });
const peerStartupEvents = ['peer_started', 'peer_sdk_loaded', 'peer_initialized', 'peer_session_opened'] as const;

function classifyRunnerOutput(line: string): string | null {
  const plain = line.replace(/\u001b\[[0-9;]*m/g, '').trim();
  // The runner writes its typed cause on stderr; retain only closed, content-free fields.
  const prefix = 'happier-session-runner-failure-cause:';
  if (plain.startsWith(prefix)) {
    try {
      const cause = SessionRuntimeFailureCauseV1Schema.safeParse(JSON.parse(plain.slice(prefix.length)));
      if (cause.success) return `runner_failure:${cause.data.phase}:${cause.data.failureReason}`;
    } catch { /* No raw runner output belongs in the worker summary. */ }
    return 'invalid_runner_failure_record';
  }
  if (/ERR_MODULE_NOT_FOUND|Cannot find (?:package|module)|ERR_PACKAGE_PATH_NOT_EXPORTED/i.test(plain)) return 'module_load_failed';
  if (/sign in|authenticate|not authenticated|authentication required/i.test(plain)) return 'authentication_message';
  if (/attach|terminal follow|daemon.*required|daemon.*not running/i.test(plain)) return 'attachment_or_daemon_message';
  if (/\bACP\b.*(?:error|failed|timeout|closed|unavailable)|(?:error|failed).*\bACP\b/i.test(plain)) return 'acp_startup_message';
  if (/\bError:/i.test(plain)) return 'runner_error_message';
  return null;
}

function readSteerFacts(state: unknown) {
  const root = state as { controlledByUser?: unknown; capabilities?: {
    inFlightSteer?: unknown; inFlightSteerSupported?: unknown; inFlightSteerAvailable?: unknown;
  } } | null;
  const flag = (value: unknown) => typeof value === 'boolean' ? value : null;
  return {
    controlledByUser: flag(root?.controlledByUser),
    steerSupported: flag(root?.capabilities?.inFlightSteerSupported ?? root?.capabilities?.inFlightSteer),
    publishedSteerSupported: flag(root?.capabilities?.inFlightSteerSupported),
    steerAvailable: flag(root?.capabilities?.inFlightSteerAvailable),
  };
}

describe('core e2e: ACP in-flight steer (mid-turn)', () => {
  let server: StartedServer | null = null;
  let daemon: StartedDaemon | null = null;
  let workspace: TempDirHandle | null = null;

  afterEach(async () => {
    try { await daemon?.stop(); } finally {
      daemon = null;
      try { await server?.stop(); } finally {
        server = null;
        await workspace?.cleanup();
        workspace = null;
      }
    }
  });

  it.each([
    { name: 'delivers a refused conditional steer once in a distinct turn', steerSupported: true },
    { name: 'refuses a known unsupported steer at Action admission and delivers the following message', steerSupported: false },
  ])('$name', async ({ steerSupported }) => {
    const agent = 'copilot';
    const testName = `${agent}-acp-in-flight-steer-pending-queue-${steerSupported}`;
    const testDir = run.testDir(testName);
    const startedAt = new Date().toISOString();

    const home = await startServerLight({ testDir, dbProvider: 'sqlite' });
    server = home;
    const serverBaseUrl = home.baseUrl;
    const auth = await createTestAuth(serverBaseUrl);

    const cliHome = resolve(join(testDir, 'cli-home'));
    // The first ACP prompt awaits a checkpoint. Do not checkpoint the checkout containing the run logs.
    workspace = await createTempDirHandle({ prefix: 'happier-e2e-acp-steer-' });
    await mkdir(cliHome, { recursive: true });

    await seedCliAuthForTestAccount({ cliHome, serverUrl: serverBaseUrl, auth, mode: 'legacy' });

    const { sdkEntry } = resolveAcpSdkTestRuntime(repoRootDir());
    const fakeBinDir = resolve(join(testDir, 'fake-bin'));
    await mkdir(fakeBinDir, { recursive: true });

    const fakeAgentPath = resolve(join(fakeBinDir, agent));
    const promptLogPath = resolve(join(testDir, 'prompt-log.jsonl'));
    const releaseFile = 'release-primary';
    const releasePath = join(testDir, releaseFile);
    const readPromptLog = async (): Promise<{ kind: string; text?: string }[]> =>
      (await readFile(promptLogPath, 'utf8').catch(() => '')).trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
    await writeFile(
      fakeAgentPath,
      `#!/usr/bin/env node
import { Readable, Writable } from "node:stream";
import { appendFileSync, watch } from "node:fs";
import { randomUUID } from "node:crypto";
import { pathToFileURL } from "node:url";

if (process.argv.includes('--version')) {
  console.log('1.0.129');
  process.exit(0);
}
const promptLogPath = ${JSON.stringify(promptLogPath)};
function log(obj) {
  if (!promptLogPath) return;
  try { appendFileSync(promptLogPath, JSON.stringify({ at: Date.now(), ...obj }) + "\\n", "utf8"); } catch {}
}
log({ kind: "peer_started" });
const sdkEntry = ${JSON.stringify(sdkEntry)};
const acp = await import(pathToFileURL(sdkEntry).href);
log({ kind: "peer_sdk_loaded" });
let primary = "";
let promptCount = 0;
const primaryHold = Promise.withResolvers();
if (!${steerSupported}) {
  const watcher = watch(${JSON.stringify(testDir)}, (_event, fileName) => {
    if (fileName !== ${JSON.stringify(releaseFile)}) return;
    watcher.close();
    primaryHold.resolve();
  });
}

class FakeAgent {
  connection;
  constructor(connection) { this.connection = connection; }
  async initialize() {
    log({ kind: "peer_initialized" });
    return { protocolVersion: acp.PROTOCOL_VERSION, agentCapabilities: { loadSession: false } };
  }
  async authenticate() { return {}; }
  async newSession() {
    log({ kind: "peer_session_opened" });
    return { sessionId: randomUUID() };
  }
  async prompt(params) {
    const blocks = params?.prompt;
    const text = Array.isArray(blocks) && blocks[0] && typeof blocks[0].text === "string" ? blocks[0].text : "";
    if (promptCount === 0) {
      primary = text;
      promptCount = 1;
      log({ kind: "primary_prompt_received", text });
      // ACP output acknowledges the first input and opens the turn to steering.
      await this.connection.sessionUpdate({
        sessionId: params.sessionId,
        update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Working. " } },
      });
      // The test releases the first prompt independently of worker speed.
      await primaryHold.promise;
      const primaryContainsHello = primary.includes("hello");
      await this.connection.sessionUpdate({
        sessionId: params.sessionId,
        update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "primaryContainsHello=" + primaryContainsHello + "; steer=" } },
      });
      log({ kind: "primary_prompt_finished" });
      return { stopReason: "end_turn" };
    }
    log({ kind: "next_turn_prompt_received", text });
    await this.connection.sessionUpdate({
      sessionId: params.sessionId,
      update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "separate-answer: " + text } },
    });
    return { stopReason: "end_turn" };
  }
  async cancel() {}
}

const stream = acp.ndJsonStream(Writable.toWeb(process.stdout), Readable.toWeb(process.stdin));
let agent;
const connection = acp.agent({ name: 'e2e-copilot-steering-refusal' })
  .onConnect(({ client }) => { agent = new FakeAgent({ sessionUpdate: params => client.notify('session/update', params) }); })
  .onRequest('initialize', async () => ({ ...await agent.initialize(), authMethods: [], _meta: { steering: { supported: ${steerSupported} } } }))
  .onRequest('authenticate', ({ params }) => agent.authenticate(params))
  .onRequest('session/new', ({ params }) => agent.newSession(params))
  .onRequest('session/prompt', ({ params }) => agent.prompt(params))
  .onRequest('_session/steering', { parse: value => value }, ({ params }) => {
    if (params._meta?.steering?.idleBehavior !== 'promptRequired' || params.prompt?.[0]?.type !== 'text') {
      throw acp.RequestError.invalidParams();
    }
    log({ kind: 'steer_refused', text: params.prompt[0].text });
    // Return the native refusal before releasing the held prompt.
    setImmediate(primaryHold.resolve);
    return { outcome: 'promptRequired', reason: 'noRunningTurn' };
  })
  .onNotification('session/cancel', () => agent.cancel())
  .connect(stream);
await connection.closed;
`,
      'utf8',
    );
    await chmod(fakeAgentPath, 0o755);

    const peerEnv = { [resolveAgentCliOverrideEnvKey(agent)]: fakeAgentPath, COPILOT_HOME: resolve(testDir, 'copilot-home') };
    const stageEnv: NodeJS.ProcessEnv = {
      ...process.env,
      ...peerEnv,
      CI: '1',
      HAPPIER_VARIANT: 'dev',
      HAPPIER_DISABLE_CAFFEINATE: '1',
      HAPPIER_HOME_DIR: cliHome,
      HAPPIER_SERVER_URL: serverBaseUrl,
      HAPPIER_WEBAPP_URL: serverBaseUrl,
      HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT: '1',
      HAPPIER_E2E_CLI_SNAPSHOT_NODE_MODULES_MODE: undefined,
      PATH: `${fakeBinDir}${delimiter}${process.env.PATH ?? ''}`,
    };

    let stage = 'private daemon admission';
    let lastReadiness: null | (ReturnType<typeof readSteerFacts> & {
      active: boolean; agentStatePublished: boolean; issueSource: string | null;
      pendingCount: number | null; pendingVersion: number | null; latestTurnStatus: string | null;
    }) = null;
    let spawnOutcome: { status: number; errorCode: string | null } | null = null;

    try {
      // The daemon creates the Session and its launch-scoped attach capability. A raw
      // Home row plus an ambient attach file does not admit a 0.3 foreground runner.
      const owner = await startTestDaemon({ testDir, happyHomeDir: cliHome, env: stageEnv });
      daemon = owner;
      stage = 'daemon Session spawn';
      const spawned = await daemonControlPostJson<{ success: boolean; sessionId?: string; errorCode?: unknown }>({
        port: owner.state.httpPort,
        controlToken: owner.state.controlToken,
        path: '/spawn-session',
        body: {
          directory: workspace.path,
          terminal: { mode: 'plain' },
          backendTarget: { kind: 'builtInAgent', agentId: agent },
          environmentVariables: peerEnv,
        },
      });
      spawnOutcome = { status: spawned.status, errorCode: SpawnSessionErrorCodeSchema.safeParse(spawned.data?.errorCode).data ?? null };
      expect(spawned.status).toBe(200);
      expect(spawned.data?.success).toBe(true);
      const sessionId = spawned.data.sessionId;
      if (!sessionId) throw new Error('Missing admitted Session');
      const pendingTarget = { baseUrl: serverBaseUrl, token: auth.token, sessionId };
      writeTestManifestForServer({ testDir, server: home, startedAt, runId: run.runId, testName, sessionIds: [sessionId], env: {} });

      stage = 'admitted Session content and attachment';
      const { sessionBefore: baseline, selectedSecret: secret, selectedUsesDataKeyVariant } = await readDecryptedSessionMetadataV2({
        ...pendingTarget,
        credentials: { token: auth.token, encryption: { type: 'legacy', secret: auth.accountSigningSeed } },
      });
      if (!secret || !selectedUsesDataKeyVariant) throw new Error('Expected the admitted Session to have a content key');
      const childExited = new Error('Private daemon exited before the expected Session outcome');
      const waitWhileRunning = (predicate: () => Promise<boolean>, timeoutMs: number) => waitFor(async () => {
        if (owner.proc.child.exitCode !== null || owner.proc.child.signalCode !== null) throw childExited;
        return await predicate();
      }, { timeoutMs, context: stage, shouldRetryOnError: error => error !== childExited });
      const readReadiness = async () => {
        const snap = await fetchSessionV2(serverBaseUrl, auth.token, sessionId);
        lastReadiness = {
          active: snap.active,
          agentStatePublished: snap.agentState !== null,
          issueSource: snap.lastRuntimeIssue?.source ?? null,
          pendingCount: snap.pendingCount ?? null,
          pendingVersion: snap.pendingVersion ?? null,
          latestTurnStatus: snap.latestTurnStatus,
          ...readSteerFacts(snap.agentState ? decryptDataKeyBase64(snap.agentState, secret) : null),
        };
        return lastReadiness;
      };
      // Attachment is observable at Home independently of an ACP turn being steerable.
      await waitWhileRunning(async () => {
        const state = await readReadiness();
        return state.active && state.agentStatePublished && state.controlledByUser === false;
      }, 45_000);

      const localIdPrimary = `msg-${randomUUID()}`;
      const msgPrimary = {
        role: 'user',
        content: { type: 'text', text: 'hello' },
        localId: localIdPrimary,
        meta: { source: 'ui', sentFrom: 'e2e' },
      };
      const ciphertextPrimary = encryptDataKeyBase64(msgPrimary, secret);
      {
        const enqueue = await enqueuePendingQueueV2({
          baseUrl: serverBaseUrl,
          token: auth.token,
          sessionId,
          localId: localIdPrimary,
          ciphertext: ciphertextPrimary,
          messageRole: 'user',
          requestedAction: { v: 1, kind: 'send_now' },
          timeoutMs: 20_000,
        });
        expect(enqueue.status).toBe(200);
      }

      stage = 'ACP prompt held and steering capability published';
      await waitWhileRunning(async () => {
        const peerEvents = await readPromptLog();
        const state = await readReadiness();
        return peerEvents.some(entry => entry.kind === 'primary_prompt_received')
          && !peerEvents.some(entry => entry.kind === 'primary_prompt_finished')
          && (steerSupported
            ? state.steerSupported === true && state.steerAvailable === true
            : state.latestTurnStatus === 'in_progress' && state.publishedSteerSupported === false);
      }, 30_000);

      if (!steerSupported) {
        stage = 'explicit steer refused at Action admission';
        const serverId = 'acp-steer-test-home';
        const executor = createCliActionExecutorFromCredentials({
          credentials: {
            token: auth.token,
            encryption: { type: 'legacy', secret: auth.accountSigningSeed },
            credentialProvenance: 'stored_session',
          },
          serverId,
          serverApiUrl: serverBaseUrl,
        });
        const rejectedLocalId = `msg-${randomUUID()}`;
        const result = await executor.execute('session.message.send', {
          sessionId,
          localId: rejectedLocalId,
          message: 'must not enter pending',
          reply: 'none',
          requestedAction: { v: 1, kind: 'steer_now' },
        }, { surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' }, serverId });
        const pending = await listPendingQueueV2(pendingTarget);
        expect(pending.status).toBe(200);
        expect(result).toMatchObject({
          ok: true,
          result: {
            status: 'rejected',
            code: 'session_input_invalid',
            effectAttempted: false,
            failureCause: { errorCode: 'unsupported_action', nativeErrorCode: 'steering_unavailable' },
          },
        });
        expect(pending.data.pending).toEqual([]);
      }

      const localIdSteer = `msg-${randomUUID()}`;
      const msgSteer = {
        role: 'user',
        content: { type: 'text', text: 'steer-now' },
        localId: localIdSteer,
        meta: { source: 'ui', sentFrom: 'e2e' },
      };
      const ciphertextSteer = encryptDataKeyBase64(msgSteer, secret);
      stage = 'conditional submission and native steer refusal';
      const enqueued = await enqueuePendingQueueV2({
        ...pendingTarget, localId: localIdSteer, ciphertext: ciphertextSteer, messageRole: 'user',
        requestedAction: { v: 1, kind: 'steer_if_active' },
      });
      expect(enqueued.status).toBe(200);
      if (steerSupported) {
        await waitWhileRunning(async () => (await readPromptLog()).some(entry => entry.kind === 'steer_refused'), 30_000);
      } else {
        const pending = await listPendingQueueV2(pendingTarget);
        expect(pending.status).toBe(200);
        expect(pending.data.pending?.map(row => row.localId)).toEqual([localIdSteer]);
        await writeFile(releasePath, '');
      }

      const readTurns = async () => {
        const response = await fetchJson<unknown>(`${serverBaseUrl}/v1/sessions/${sessionId}/turns`, {
          headers: { Authorization: `Bearer ${auth.token}` },
        });
        expect(response.status).toBe(200);
        return SessionTurnsProjectionV1Schema.parse(response.data).turns;
      };
      stage = 'original input finished its own turn without resubmission';
      await waitWhileRunning(async () => (await readTurns()).filter(turn => turn.status === 'completed').length >= 2, 90_000);

      const rows = await fetchMessagesSince({ ...pendingTarget, afterSeq: baseline.seq ?? 0 });
      const primary = rows.filter(row => row.localId === localIdPrimary);
      const following = rows.filter(row => row.localId === localIdSteer);
      expect(primary).toHaveLength(1);
      expect(following).toHaveLength(1);
      expect(decryptDataKeyBase64(following[0]!.content.c, secret)).toMatchObject(msgSteer);
      const turns = await readTurns();
      expect(turns).toHaveLength(2);
      expect(new Set(turns.map(turn => turn.turnId)).size).toBe(2);
      expect(turns).toEqual(expect.arrayContaining([primary[0]!.seq, following[0]!.seq].map(seq =>
        expect.objectContaining({ status: 'completed', transcriptAnchors: expect.objectContaining({
          userMessageSeqs: [seq],
        }) }),
      )));
      const pending = await listPendingQueueV2(pendingTarget);
      expect(pending.status).toBe(200);
      expect(pending.data.pending).toEqual([]);
      const trace = await readPromptLog();
      expect(trace.map(entry => entry.kind)).toEqual(expect.arrayContaining([...peerStartupEvents]));
      expect(trace.filter(entry => !peerStartupEvents.some(kind => kind === entry.kind))).toEqual([
        { kind: 'primary_prompt_received', text: expect.stringContaining('hello'), at: expect.any(Number) },
        ...(steerSupported ? [{ kind: 'steer_refused', text: expect.stringContaining('steer-now'), at: expect.any(Number) }] : []),
        { kind: 'primary_prompt_finished', at: expect.any(Number) },
        { kind: 'next_turn_prompt_received', text: expect.stringContaining('steer-now'), at: expect.any(Number) },
      ]);
    } catch (error) {
      const names = new Set((await readPromptLog().catch(() => [])).map(entry => entry.kind));
      const diagnostics = await (daemon ? readDaemonDiagnostics(daemon).catch(() => null) : null);
      const startupClasses = new Set(Object.values(diagnostics ?? {}).flatMap(text =>
        (text ?? '').split('\n').map(classifyRunnerOutput).filter(category => category !== null)));
      console.error('[ACP steer E2E readiness]', JSON.stringify({
        agent, stage, spawnOutcome,
        daemonExit: daemon ? { code: daemon.proc.child.exitCode, signal: daemon.proc.child.signalCode } : null,
        startupClasses: [...startupClasses].slice(0, 12),
        home: lastReadiness,
        peer: [...peerStartupEvents, 'primary_prompt_received', 'steer_refused', 'primary_prompt_finished',
          'next_turn_prompt_received'].filter(name => names.has(name)),
      }));
      throw error;
    }
  });
});
