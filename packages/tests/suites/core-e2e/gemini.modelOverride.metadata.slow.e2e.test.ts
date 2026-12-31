import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { SESSION_MODEL_SET_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { join, resolve } from 'node:path';

import { createRunDirs } from '../../src/testkit/runDir';
import { readEncryptedSessionFixture } from '../../src/testkit/encryptedSessionFixture';
import {
  ENROLLED_DAEMON_SETUP_TIMEOUT_MS,
  startCliEnrolledDaemonFixture,
  startFixtureForegroundSession,
  type CliEnrolledDaemonFixture,
} from '../../src/testkit/daemon/cliEnrolledDaemonFixture';
import { fetchSessionV2 } from '../../src/testkit/sessions';
import { repoRootDir } from '../../src/testkit/paths';
import { waitFor, waitForApi } from '../../src/testkit/timing';
import { writeTestManifestForServer } from '../../src/testkit/manifestForServer';
import { enqueuePendingQueueV2 } from '../../src/testkit/pendingQueueV2';

import { resolveAcpSdkTestRuntime } from "../../src/testkit/providers/acpSdkTestRuntime";

const run = createRunDirs({ runLabel: 'core' });

type FakeGeminiLogLine =
  | Readonly<{ kind: 'boot'; model: string | null }>
  | Readonly<{ kind: 'prompt'; sessionId: string; model: string | null; prompt: string; loadedHistory: string[] }>
  | Readonly<{ kind: 'error'; message: string }>;

function parseJsonl(raw: string): FakeGeminiLogLine[] {
  return raw
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .flatMap((line) => {
      try {
        return [JSON.parse(line) as FakeGeminiLogLine];
      } catch {
        return [];
      }
    });
}

describe('core e2e: Gemini saved model selection applies to the next prompt', () => {
  let enrolledFixture: CliEnrolledDaemonFixture | undefined;
  let foreground: Awaited<ReturnType<typeof startFixtureForegroundSession>> | undefined;
  let setup: {
    sessionId: string;
    cipher: Awaited<ReturnType<typeof readEncryptedSessionFixture>>;
    fakeGeminiLog: string;
    execute: Awaited<ReturnType<CliEnrolledDaemonFixture['fixture']['resolveSessionControlExecute']>>;
  };

  afterEach(async ({ task }) => {
    try {
      try {
        await foreground?.stop();
      } finally {
        await enrolledFixture?.stop();
      }
    } finally {
      if (task.result?.state === 'fail') await foreground?.reportFailureLogs();
    }
  });

  beforeEach(async () => {
    const testDir = run.testDir('gemini-modeloverride-metadata');
    const startedAt = new Date();
    const fakeBinDir = resolve(join(testDir, 'fake-bin'));
    await mkdir(fakeBinDir, { recursive: true });
    const fakeGeminiPath = resolve(join(fakeBinDir, 'gemini'));
    const fakeGeminiLog = resolve(join(testDir, 'fake-gemini.jsonl'));

    const { sdkEntry: acpSdkEntry, agentAppAdapterEntry } = resolveAcpSdkTestRuntime(repoRootDir());

    await writeFile(
      fakeGeminiPath,
      `#!/usr/bin/env node
import { appendFileSync, readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { pathToFileURL } from "node:url";
import { Readable, Writable } from "node:stream";

function log(line) {
  const p = process.env.HAPPIER_E2E_GEMINI_LOG;
  if (!p) return;
  appendFileSync(p, JSON.stringify(line) + "\\n", "utf8");
}

log({ kind: "boot", model: process.env.GEMINI_MODEL ?? null });

const sdkEntry = ${JSON.stringify(acpSdkEntry)};
const acp = await import(pathToFileURL(sdkEntry).href);
const adapterEntry = process.env.HAPPIER_E2E_ACP_AGENT_APP_ADAPTER_ENTRY ?? ${JSON.stringify(agentAppAdapterEntry)};
if (!adapterEntry) throw new Error("Missing HAPPIER_E2E_ACP_AGENT_APP_ADAPTER_ENTRY");
const { connectAcpTestAgentApp } = await import(pathToFileURL(adapterEntry).href);

const modelChoices = [
  { modelId: "gemini-2.5-pro", name: "Gemini 2.5 Pro" },
  { modelId: "gemini-2.5-flash", name: "Gemini 2.5 Flash" },
];

class FakeAgent {
  connection;
  models = new Map();
  loadedHistory = new Map();
  constructor(connection) { this.connection = connection; }
  async initialize(_params) {
    // Happier CLI's ACP client may request auth via a specific methodId. Real Gemini CLI
    // advertises auth methods during initialize, so mirror that here to avoid failing
    // the ACP handshake in e2e (and to keep the fake agent protocol-accurate).
    return {
      protocolVersion: acp.PROTOCOL_VERSION,
      agentCapabilities: { loadSession: true },
      authMethods: [{ id: "oauth-personal" }, { id: "gemini-api-key" }],
    };
  }
  async newSession(_params) {
    const sessionId = randomUUID();
    const currentModelId = process.env.GEMINI_MODEL ?? "gemini-2.5-pro";
    this.models.set(sessionId, currentModelId);
    return { sessionId, models: { currentModelId, availableModels: modelChoices } };
  }
  async authenticate(_params) { return {}; }
  async loadSession({ sessionId }) {
    const journal = readFileSync(process.env.HAPPIER_E2E_GEMINI_LOG, "utf8").trim().split("\\n").map((line) => JSON.parse(line));
    const history = journal.filter((event) => event.kind === "prompt" && event.sessionId === sessionId);
    if (!history.length) throw new Error("Cannot load an unknown Gemini conversation");
    this.loadedHistory.set(sessionId, history.map((event) => event.prompt));
    const currentModelId = history.at(-1).model;
    this.models.set(sessionId, currentModelId);
    return { models: { currentModelId, availableModels: modelChoices } };
  }
  async setSessionModel(params) {
    this.models.set(params.sessionId, params.modelId);
    return { models: { currentModelId: params.modelId, availableModels: modelChoices } };
  }
  async prompt(params) {
    const blocks = Array.isArray(params?.prompt) ? params.prompt : [];
    const prompt = blocks
      .map((b) => (b && typeof b === "object" && b.type === "text" && typeof b.text === "string" ? b.text : ""))
      .join("");
    if (!this.models.has(params.sessionId)) throw new Error("Prompt received for an unopened Gemini conversation");
    log({
      kind: "prompt",
      sessionId: params.sessionId,
      model: this.models.get(params.sessionId),
      prompt,
      loadedHistory: this.loadedHistory.get(params.sessionId) ?? [],
    });
    // Emit at least one session update so the client can observe idle and complete the turn.
    await this.connection.sessionUpdate({
      sessionId: params.sessionId,
      update: {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: "OK" },
      },
    });
    return { stopReason: "end_turn" };
  }
  async cancel(_params) {}
}

const stream = acp.ndJsonStream(Writable.toWeb(process.stdout), Readable.toWeb(process.stdin));
const connection = connectAcpTestAgentApp({ acp, stream, createAgent: (client) => new FakeAgent(client) });
await connection.closed;
`,
      'utf8',
    );
    await chmod(fakeGeminiPath, 0o755);

    const daemonEnv = {
      HAPPIER_GEMINI_PATH: fakeGeminiPath,
      GEMINI_API_KEY: 'e2e-fake-gemini-api-key',
      PATH: `${fakeBinDir}:${process.env.PATH ?? ''}`,
      HAPPIER_E2E_GEMINI_LOG: fakeGeminiLog,
    };
    enrolledFixture = await startCliEnrolledDaemonFixture({
      testDir,
      accountName: 'gemini-model-override',
      daemonEnv,
    });
    const { fixture, server, account, machine } = enrolledFixture;
    const execute = await fixture.resolveSessionControlExecute(account, machine);
    foreground = await startFixtureForegroundSession({
      enrolled: enrolledFixture, testDir,
      args: ['gemini', '--model', 'gemini-2.5-pro', '--happy-starting-mode', 'remote'],
    });
    const sessionId = await foreground.waitForSession(ENROLLED_DAEMON_SETUP_TIMEOUT_MS - (Date.now() - startedAt.getTime()));
    const cipher = await readEncryptedSessionFixture({
      baseUrl: server.baseUrl, auth: account.auth, sessionId, credentials: account.credentials,
    });
    setup = { sessionId, cipher, fakeGeminiLog, execute };

    writeTestManifestForServer({
      testDir,
      server,
      startedAt: startedAt.toISOString(),
      runId: run.runId,
      testName: 'gemini-modeloverride-metadata',
      sessionIds: [sessionId],
      env: {},
    });

  }, ENROLLED_DAEMON_SETUP_TIMEOUT_MS);

  it('uses the saved model for the next prompt, and preserves context on model change', async () => {
    if (!enrolledFixture) throw new Error('Enrolled CLI fixture did not start');
    const { server, account: { auth } } = enrolledFixture;
    const { sessionId, cipher, fakeGeminiLog, execute } = setup;
    const baseline = await fetchSessionV2(server.baseUrl, auth.token, sessionId);
    const baselineAgentStateVersion = baseline.agentStateVersion;

    await waitForApi(async () => {
      const snap = await fetchSessionV2(server.baseUrl, auth.token, sessionId);
      return snap.active === true || (
        typeof snap.agentStateVersion === 'number' &&
        snap.agentStateVersion > baselineAgentStateVersion
      );
    }, { timeoutMs: 45_000 });

    // First message should use the seeded model override (pro).
    const localId1 = `pending-${randomUUID()}`;
    const pending1 = {
      role: 'user',
      content: { type: 'text', text: 'FIRST' },
      localId: localId1,
      meta: { source: 'ui', sentFrom: 'e2e' },
    };
    const pendingCiphertext1 = cipher.encrypt(pending1);
    const enqueue1 = await enqueuePendingQueueV2({
      baseUrl: server.baseUrl,
      token: auth.token,
      sessionId,
      localId: localId1,
      ciphertext: pendingCiphertext1,
      timeoutMs: 20_000,
    });
    expect(enqueue1.status).toBe(200);

    await waitFor(async () => {
      if (!existsSync(fakeGeminiLog)) return false;
      const raw = await readFile(fakeGeminiLog, 'utf8').catch(() => '');
      const events = parseJsonl(raw);
      return events.some((e) => e.kind === 'prompt' && e.model === 'gemini-2.5-pro' && e.prompt.includes('FIRST'));
    }, { timeoutMs: 30_000 });

    const changed = await execute(SESSION_MODEL_SET_ACTION_ID_V1, {
      sessionId,
      modelId: 'gemini-2.5-flash',
      applyTiming: 'next_prompt',
    });
    if (!changed.ok) throw new Error(`Gemini model change refused (${changed.errorCode})`);

    // The replacement must reload the previous conversation and answer with Flash.
    const localId2 = `pending-${randomUUID()}`;
    const pending2 = {
      role: 'user',
      content: { type: 'text', text: 'SECOND' },
      localId: localId2,
      meta: { source: 'ui', sentFrom: 'e2e' },
    };
    const pendingCiphertext2 = cipher.encrypt(pending2);
    const enqueue2 = await enqueuePendingQueueV2({
      baseUrl: server.baseUrl,
      token: auth.token,
      sessionId,
      localId: localId2,
      ciphertext: pendingCiphertext2,
      timeoutMs: 20_000,
    });
    expect(enqueue2.status).toBe(200);

    await waitFor(async () => {
      if (!existsSync(fakeGeminiLog)) return false;
      const raw = await readFile(fakeGeminiLog, 'utf8').catch(() => '');
      const events = parseJsonl(raw);
      return events.some(
        (e) =>
          e.kind === 'prompt' &&
          e.model === 'gemini-2.5-flash' &&
          e.prompt.includes('SECOND') &&
          e.loadedHistory.some((prompt) => prompt.includes('FIRST')),
      );
    }, { timeoutMs: 45_000 });
  }, 240_000);
});
