import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import { delimiter, join, resolve } from 'node:path';

import { createRunDirs } from '../../src/testkit/runDir';
import { fetchSessionV2 } from '../../src/testkit/sessions';
import { repoRootDir } from '../../src/testkit/paths';
import { waitFor } from '../../src/testkit/timing';
import { writeTestManifestForServer } from '../../src/testkit/manifestForServer';
import { enqueuePendingQueueV2 } from '../../src/testkit/pendingQueueV2';

import { resolveAcpSdkTestRuntime } from "../../src/testkit/providers/acpSdkTestRuntime";

import {
  ENROLLED_DAEMON_SETUP_TIMEOUT_MS,
  startCliEnrolledDaemonFixture,
  startFixtureForegroundSession,
  type CliEnrolledDaemonFixture,
} from '../../src/testkit/daemon/cliEnrolledDaemonFixture';
import { readEncryptedSessionFixture } from '../../src/testkit/encryptedSessionFixture';
import { SESSION_MODEL_SET_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';

const run = createRunDirs({ runLabel: 'core' });

describe('core e2e: ACP model override applies without a user message (OpenCode)', () => {
  describe.each([
    { modelMethod: 'set_model', description: 'sets the ACP model while idle' },
    { modelMethod: 'set_config_option', description: 'sets the ACP model through its advertised config option while idle' },
  ] as const)('$modelMethod', ({ modelMethod, description }) => {
    let enrolled: CliEnrolledDaemonFixture | undefined;
    let foreground: Awaited<ReturnType<typeof startFixtureForegroundSession>> | undefined;
    let setup: {
      sessionId: string;
      cipher: Awaited<ReturnType<typeof readEncryptedSessionFixture>>;
      modelLogPath: string;
      promptLogPath: string;
      execute: Awaited<ReturnType<CliEnrolledDaemonFixture['fixture']['resolveSessionControlExecute']>>;
    };

    beforeEach(async () => {
      const testDir = run.testDir(`opencode-acp-model-override-${modelMethod}`);
      const startedAt = new Date();
      const fakeBinDir = resolve(join(testDir, 'fake-bin'));
      await mkdir(fakeBinDir, { recursive: true });
      const fakeOpenCodePath = resolve(join(fakeBinDir, 'opencode'));

      const modelLogPath = resolve(join(testDir, 'model-log.jsonl'));
      const promptLogPath = resolve(join(testDir, 'prompt-log.jsonl'));
      const { sdkEntry, agentAppAdapterEntry } = resolveAcpSdkTestRuntime(repoRootDir());

      await writeFile(
        fakeOpenCodePath,
      `#!/usr/bin/env node
import { Readable, Writable } from "node:stream";
import { appendFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { pathToFileURL } from "node:url";

const sdkPath = process.env.HAPPIER_E2E_ACP_SDK_ENTRY;
if (!sdkPath) throw new Error("Missing HAPPIER_E2E_ACP_SDK_ENTRY");
const acp = await import(pathToFileURL(sdkPath).href);
const adapterEntry = process.env.HAPPIER_E2E_ACP_AGENT_APP_ADAPTER_ENTRY ?? ${JSON.stringify(agentAppAdapterEntry)};
if (!adapterEntry) throw new Error("Missing HAPPIER_E2E_ACP_AGENT_APP_ADAPTER_ENTRY");
const { connectAcpTestAgentApp } = await import(pathToFileURL(adapterEntry).href);

const modelLog = process.env.HAPPIER_E2E_MODEL_LOG;
const promptLog = process.env.HAPPIER_E2E_PROMPT_LOG;

const modelMethod = ${JSON.stringify(modelMethod)};

class FakeAgent {
  connection;
  sessions;
  constructor(connection) {
    this.connection = connection;
    this.sessions = new Map();
  }
  async initialize() {
    return { protocolVersion: acp.PROTOCOL_VERSION, agentCapabilities: { loadSession: false } };
  }
  modelOptions(currentValue) {
    return [{
      id: "model", name: "Model", category: "model", type: "select", currentValue,
      options: [{ value: "model-a", name: "Model A" }, { value: "model-b", name: "Model B" }],
    }];
  }
  async newSession() {
    const sessionId = randomUUID();
    this.sessions.set(sessionId, { modelId: "model-a" });
    if (modelMethod === "set_config_option") {
      return { sessionId, configOptions: this.modelOptions("model-a") };
    }
    return {
      sessionId,
      models: {
        currentModelId: "model-a",
        availableModels: [
          { modelId: "model-a", name: "Model A" },
          { modelId: "model-b", name: "Model B" },
        ],
      },
    };
  }
  async authenticate() { return {}; }
  async setSessionModel(params) {
    if (modelMethod !== "set_model") throw acp.RequestError.methodNotFound("session/set_model");
    const s = this.sessions.get(params.sessionId);
    if (s) s.modelId = params.modelId;
    if (modelLog) appendFileSync(modelLog, JSON.stringify({ method: "set_model", sessionId: params.sessionId, modelId: params.modelId }) + "\\n", "utf8");
    return {};
  }
  async setSessionConfigOption(params) {
    const s = this.sessions.get(params.sessionId);
    if (s && params.configId === "model") s.modelId = params.value;
    if (modelLog) appendFileSync(modelLog, JSON.stringify({ method: "set_config_option", sessionId: params.sessionId, configId: params.configId, modelId: params.value }) + "\\n", "utf8");
    return { configOptions: this.modelOptions(params.value) };
  }
  async prompt(params) {
    if (promptLog) appendFileSync(promptLog, JSON.stringify({ sessionId: params.sessionId, at: Date.now() }) + "\\n", "utf8");
    await this.connection.sessionUpdate({
      sessionId: params.sessionId,
      update: {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: "OK" },
      },
    });
    return { stopReason: "end_turn" };
  }
  async cancel() {}
}

const stream = acp.ndJsonStream(Writable.toWeb(process.stdout), Readable.toWeb(process.stdin));
const connection = connectAcpTestAgentApp({ acp, stream, createAgent: (client) => new FakeAgent(client) });
await connection.closed;
`,
        'utf8',
      );
      await chmod(fakeOpenCodePath, 0o755);

      const daemonEnv = {
        HAPPIER_OPENCODE_BACKEND_MODE: 'acp',
        HAPPIER_E2E_ACP_SDK_ENTRY: sdkEntry,
        HAPPIER_E2E_ACP_AGENT_APP_ADAPTER_ENTRY: agentAppAdapterEntry,
        HAPPIER_E2E_MODEL_LOG: modelLogPath,
        HAPPIER_E2E_PROMPT_LOG: promptLogPath,
        PATH: `${fakeBinDir}${delimiter}${process.env.PATH ?? ''}`,
      };
      enrolled = await startCliEnrolledDaemonFixture({ testDir, accountName: 'opencode-acp-model-override', daemonEnv });
      const { server, account } = enrolled;
      const execute = await enrolled.fixture.resolveSessionControlExecute(account, enrolled.machine);
      foreground = await startFixtureForegroundSession({ enrolled, testDir, args: ['opencode'] });
      const sessionId = await foreground.waitForSession(ENROLLED_DAEMON_SETUP_TIMEOUT_MS - (Date.now() - startedAt.getTime()));
      const cipher = await readEncryptedSessionFixture({
        baseUrl: server.baseUrl, auth: account.auth, sessionId, credentials: account.credentials,
      });
      setup = { sessionId, cipher, modelLogPath, promptLogPath, execute };

      writeTestManifestForServer({
        testDir,
        server,
        startedAt: startedAt.toISOString(),
        runId: run.runId,
        testName: 'opencode-acp-model-override',
        sessionIds: [sessionId],
        env: {},
      });
    }, ENROLLED_DAEMON_SETUP_TIMEOUT_MS);

    afterEach(async ({ task }) => {
      try {
        try { await foreground?.stop(); }
        finally { await enrolled?.stop(); }
      } finally {
        if (task.result?.state === 'fail') await foreground?.reportFailureLogs();
      }
    });

    it(description, async () => {
      const { server, account } = enrolled!;
      const { auth } = account;
      const serverBaseUrl = server.baseUrl;
      const { sessionId, cipher, modelLogPath, promptLogPath, execute } = setup;

      const baseline = await fetchSessionV2(serverBaseUrl, auth.token, sessionId);
      const baselineAgentStateVersion = baseline.agentStateVersion;
      const baselineSeq = baseline.seq;

      // Wait until the CLI has attached (keepalive / state updates) before enqueueing messages.
      await waitFor(async () => {
        const snap = await fetchSessionV2(server.baseUrl, auth.token, sessionId);
        return snap.active === true || (typeof snap.agentStateVersion === 'number' && snap.agentStateVersion > baselineAgentStateVersion);
      }, { timeoutMs: 45_000 });

      // Kick off the first prompt so the ACP runtime is started.
      const localId = `pending-${randomUUID()}`;
      const pendingMsg = {
        role: 'user',
        content: { type: 'text', text: 'START' },
        localId,
        meta: { source: 'ui', sentFrom: 'e2e' },
      };
      const pendingCiphertext = cipher.encrypt(pendingMsg);
      const enqueue = await enqueuePendingQueueV2({
        baseUrl: serverBaseUrl,
        token: auth.token,
        sessionId,
        localId,
        ciphertext: pendingCiphertext,
        timeoutMs: 20_000,
      });
      expect(enqueue.status).toBe(200);

      await waitFor(async () => {
        const raw = await readFile(promptLogPath, 'utf8').catch(() => '');
        return raw.trim().length > 0;
      }, { timeoutMs: 120_000 });

      await waitFor(async () => {
        const snap = await fetchSessionV2(serverBaseUrl, auth.token, sessionId);
        return snap.seq > baselineSeq && snap.latestTurnStatus === 'completed';
      }, { timeoutMs: 120_000 });

      const changed = await execute(SESSION_MODEL_SET_ACTION_ID_V1, { sessionId, modelId: 'model-b', applyTiming: 'immediate' });
      if (!changed.ok) throw new Error(`Session control refused (${changed.errorCode})`);

      await waitFor(async () => {
        const raw = await readFile(modelLogPath, 'utf8').catch(() => '');
        const lines = raw
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter(Boolean);
        return lines.some((line) => {
          try {
            const parsed = JSON.parse(line);
            return parsed && parsed.modelId === 'model-b' && parsed.method === modelMethod;
          } catch {
            return false;
          }
        });
      }, { timeoutMs: 180_000 });

      const raw = await readFile(modelLogPath, 'utf8');
      expect(raw).toMatch(/\"modelId\":\"model-b\"/);
      expect(raw).toContain(`"method":"${modelMethod}"`);
      expect((await readFile(promptLogPath, 'utf8')).trim().split('\n')).toHaveLength(1);
    }, 360_000);
  });
});
