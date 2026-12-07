import { afterEach, describe, expect, it } from 'vitest';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import { delimiter, join, resolve } from 'node:path';
import { StopSessionResultSchema } from '@happier-dev/protocol';

import { upsertEncryptedAccountSettingsV2 } from '../../src/testkit/accountSettings';
import { createTestAuth } from '../../src/testkit/auth';
import { seedCliAuthForServer } from '../../src/testkit/cliAuth';
import { daemonControlPostJson } from '../../src/testkit/daemon/controlServerClient';
import { startTestDaemon, type StartedDaemon } from '../../src/testkit/daemon/daemon';
import { fakeClaudeFixturePath, readFakeClaudeLogEvents } from '../../src/testkit/fakeClaude';
import { decryptLegacyBase64 } from '../../src/testkit/messageCrypto';
import { listPendingQueueV2 } from '../../src/testkit/pendingQueueV2';
import { repoRootDir } from '../../src/testkit/paths';
import { startServerLight, type StartedServer } from '../../src/testkit/process/serverLight';
import { enqueueSessionPromptForScenario, waitForAssistantMessageContaining } from '../../src/testkit/providers/scenarios/sessionRuntime';
import { createRunDirs } from '../../src/testkit/runDir';
import { fetchAllMessages, fetchSessionV2, type SessionMessageRow } from '../../src/testkit/sessions';
import { waitFor } from '../../src/testkit/timing';
import { enqueueEncryptedUiTextMessage } from '../../src/testkit/uiMessages';
import { runCliJson } from '../../src/testkit/uiE2e/cliJson';

import { resolveAcpSdkTestRuntime } from "../../src/testkit/providers/acpSdkTestRuntime";

const run = createRunDirs({ runLabel: 'core' });

type WakeSubmitPath = 'pending_queue' | 'direct_commit';
type FakeClaudePromptEventType = 'sdk_stdin' | 'local_stdin_turn_completed';

type WakeProviderCase = Readonly<{
  backend: 'fake-claude' | 'fake-gemini-acp';
  agentId: 'claude' | 'gemini';
  submitPath: WakeSubmitPath;
  supportsServerPending: boolean;
  assistantSubstring: string;
}>;

const WAKE_PROVIDER_CASES = [
  {
    backend: 'fake-claude',
    agentId: 'claude',
    submitPath: 'pending_queue',
    supportsServerPending: true,
    assistantSubstring: 'FAKE_CLAUDE_OK_',
  },
  {
    backend: 'fake-claude',
    agentId: 'claude',
    submitPath: 'direct_commit',
    supportsServerPending: false,
    assistantSubstring: 'FAKE_CLAUDE_OK_',
  },
  {
    backend: 'fake-gemini-acp',
    agentId: 'gemini',
    submitPath: 'pending_queue',
    supportsServerPending: true,
    assistantSubstring: 'FAKE_GEMINI_OK_',
  },
] as const satisfies readonly WakeProviderCase[];

// Extension point: add new fake backend adapters here once they can spawn deterministically in core e2e.

type RunningWakeHarness = Readonly<{
  authToken: string;
  daemon: StartedDaemon;
  daemonHomeDir: string;
  fakeBinDir: string;
  fakeClaudeLogPath: string;
  fakeClaudePath: string;
  fakeGeminiLogPath: string;
  fakeGeminiPath: string;
  secret: Uint8Array;
  server: StartedServer;
  workspaceDir: string;
}>;

type DecryptedMessage = Readonly<{ row: SessionMessageRow; value: unknown }>;
type ProviderEnvParams = Readonly<{
  daemonHomeDir: string;
  fakeBinDir: string;
  fakeClaudeLogPath: string;
  fakeClaudePath: string;
  fakeGeminiLogPath: string;
  fakeGeminiPath: string;
  serverBaseUrl: string;
}>;

type FakeGeminiEvent =
  | Readonly<{ kind: 'newSession'; ts: number; sessionId: string }>
  | Readonly<{ kind: 'loadSession'; ts: number; sessionId: string }>
  | Readonly<{ kind: 'prompt'; ts: number; text: string }>
  | Readonly<{ kind: 'promptReturn'; ts: number; marker: string; stopReason: string }>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function readUserText(value: unknown): string | null {
  if (!isRecord(value) || value.role !== 'user') return null;
  const content = value.content;
  if (!isRecord(content) || content.type !== 'text') return null;
  return typeof content.text === 'string' ? content.text : null;
}

function sha256Text(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

async function readJsonlEvents(path: string): Promise<unknown[]> {
  if (!existsSync(path)) return [];
  const raw = await readFile(path, 'utf8').catch(() => '');
  return raw
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .flatMap((line) => {
      try {
        return [JSON.parse(line) as unknown];
      } catch {
        return [];
      }
    });
}

async function countFakeClaudeUserTextOccurrences(
  logPath: string,
  text: string,
  opts?: { eventType?: FakeClaudePromptEventType },
): Promise<number> {
  const events = await readJsonlEvents(logPath);
  const digest = sha256Text(text);
  return events.filter((event) => {
    if (!isRecord(event)) return false;
    const type = typeof event.type === 'string' ? event.type : '';
    if (opts?.eventType && type !== opts.eventType) return false;
    if (!opts?.eventType && type !== 'sdk_stdin' && type !== 'local_stdin_turn_completed') return false;
    if (type === 'sdk_stdin' && event.hasUserText !== true) return false;
    return event.userTextSha256 === digest;
  }).length;
}

async function waitForFakeClaudeUserTextSha256(
  logPath: string,
  text: string,
  opts?: { timeoutMs?: number; pollMs?: number; eventType?: FakeClaudePromptEventType },
): Promise<void> {
  const timeoutMs = opts?.timeoutMs ?? 60_000;
  const pollMs = opts?.pollMs ?? 150;
  const startedAt = Date.now();

  while (Date.now() - startedAt < timeoutMs) {
    const count = await countFakeClaudeUserTextOccurrences(logPath, text, { eventType: opts?.eventType });
    if (count > 0) return;
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }

  throw new Error(`Timed out waiting for fake Claude prompt digest in ${logPath}`);
}

async function readFakeGeminiEvents(path: string): Promise<FakeGeminiEvent[]> {
  return (await readJsonlEvents(path)).filter((event): event is FakeGeminiEvent => {
    if (!isRecord(event) || typeof event.kind !== 'string') return false;
    if (event.kind === 'newSession' || event.kind === 'loadSession') {
      return typeof event.sessionId === 'string';
    }
    if (event.kind === 'prompt') {
      return typeof event.text === 'string';
    }
    if (event.kind === 'promptReturn') {
      return typeof event.marker === 'string' && typeof event.stopReason === 'string';
    }
    return false;
  });
}

async function waitForFakeGeminiPromptText(
  logPath: string,
  predicate: (text: string) => boolean,
  opts?: { timeoutMs?: number; pollMs?: number },
): Promise<string> {
  const timeoutMs = opts?.timeoutMs ?? 60_000;
  const pollMs = opts?.pollMs ?? 100;
  const startedAt = Date.now();

  while (Date.now() - startedAt < timeoutMs) {
    const events = await readFakeGeminiEvents(logPath);
    for (const event of events) {
      if (event.kind !== 'prompt') continue;
      if (predicate(event.text)) return event.text;
    }
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }

  throw new Error(`Timed out waiting for fake Gemini prompt text in ${logPath}`);
}

async function countFakeGeminiPromptTextOccurrences(logPath: string, text: string): Promise<number> {
  const events = await readFakeGeminiEvents(logPath);
  return events.filter((event) => event.kind === 'prompt' && event.text.includes(text)).length;
}

async function readDecryptedMessages(params: {
  baseUrl: string;
  token: string;
  sessionId: string;
  secret: Uint8Array;
}): Promise<DecryptedMessage[]> {
  const rows = await fetchAllMessages(params.baseUrl, params.token, params.sessionId);
  return rows.flatMap((row) => {
    const value = decryptLegacyBase64(row.content.c, params.secret);
    return value === null ? [] : [{ row, value }];
  });
}

async function readTranscriptUserTextMatches(params: {
  baseUrl: string;
  token: string;
  sessionId: string;
  secret: Uint8Array;
  text: string;
}): Promise<DecryptedMessage[]> {
  const rows = await readDecryptedMessages(params);
  return rows.filter(({ value }) => readUserText(value) === params.text);
}

async function writeFakeGeminiAcpCli(params: {
  fakeGeminiLogPath: string;
  fakeGeminiPath: string;
}): Promise<void> {
  const { sdkEntry: acpSdkEntry, agentAppAdapterEntry } = resolveAcpSdkTestRuntime(repoRootDir());
  await writeFile(
    params.fakeGeminiPath,
    `#!/usr/bin/env node
import { appendFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { pathToFileURL } from "node:url";
import { Readable, Writable } from "node:stream";

if (process.argv.includes("--help")) {
  process.stdout.write("fake gemini usage --acp\\n");
  process.exit(0);
}

function log(line) {
  const p = process.env.HAPPIER_E2E_GEMINI_LOG;
  if (p) appendFileSync(p, JSON.stringify({ ts: Date.now(), ...line }) + "\\n", "utf8");
}

function promptText(blocks) {
  return Array.isArray(blocks)
    ? blocks.map((b) => b && typeof b === "object" && b.type === "text" ? String(b.text || "") : "").join("\\n")
    : "";
}

const acp = await import(pathToFileURL(${JSON.stringify(acpSdkEntry)}).href);
const adapterEntry = process.env.HAPPIER_E2E_ACP_AGENT_APP_ADAPTER_ENTRY ?? ${JSON.stringify(agentAppAdapterEntry)};
if (!adapterEntry) throw new Error("Missing HAPPIER_E2E_ACP_AGENT_APP_ADAPTER_ENTRY");
const { connectAcpTestAgentApp } = await import(pathToFileURL(adapterEntry).href);

class FakeGeminiAgent {
  connection;
  constructor(connection) { this.connection = connection; }

  async initialize(_params) {
    return {
      protocolVersion: acp.PROTOCOL_VERSION,
      agentCapabilities: { loadSession: true },
      authMethods: [{ id: "oauth-personal" }, { id: "gemini-api-key" }],
    };
  }

  async authenticate(_params) { return {}; }

  async newSession(_params) {
    const sessionId = randomUUID();
    log({ kind: "newSession", sessionId });
    return { sessionId };
  }

  async loadSession(params) {
    const sessionId = String(params?.sessionId || "");
    log({ kind: "loadSession", sessionId });
    return {};
  }

  async prompt(params) {
    const text = promptText(params.prompt);
    log({ kind: "prompt", text });
    await this.connection.sessionUpdate({
      sessionId: params.sessionId,
      update: {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: "FAKE_GEMINI_OK_" + Date.now() },
      },
    });
    log({ kind: "promptReturn", marker: "FAKE_GEMINI_OK", stopReason: "end_turn" });
    return { stopReason: "end_turn" };
  }

  async cancel(_params) {}
}

const stream = acp.ndJsonStream(Writable.toWeb(process.stdout), Readable.toWeb(process.stdin));
const connection = connectAcpTestAgentApp({ acp, stream, createAgent: (client) => new FakeGeminiAgent(client) });
await connection.closed;
`,
    'utf8',
  );
  await chmod(params.fakeGeminiPath, 0o755);
}

function createProviderEnv(params: ProviderEnvParams): Record<string, string> {
  return {
    CI: '1',
    HAPPIER_VARIANT: 'dev',
    HAPPIER_DISABLE_CAFFEINATE: '1',
    HAPPIER_HOME_DIR: params.daemonHomeDir,
    HAPPIER_SERVER_URL: params.serverBaseUrl,
    HAPPIER_WEBAPP_URL: params.serverBaseUrl,
    HAPPIER_CLAUDE_PATH: params.fakeClaudePath,
    HAPPIER_E2E_FAKE_CLAUDE_LOG: params.fakeClaudeLogPath,
    HAPPIER_GEMINI_PATH: params.fakeGeminiPath,
    HAPPIER_E2E_GEMINI_LOG: params.fakeGeminiLogPath,
    GEMINI_API_KEY: 'e2e-fake-gemini-api-key',
    PATH: `${params.fakeBinDir}${delimiter}${process.env.PATH ?? ''}`,
  };
}

function createDaemonEnv(params: ProviderEnvParams): NodeJS.ProcessEnv {
  return {
    ...process.env,
    ...createProviderEnv(params),
    HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT: '1',
  };
}

async function startWakeHarness(params: {
  testDir: string;
  accountSettings?: Readonly<Record<string, unknown>>;
}): Promise<RunningWakeHarness> {
  const server = await startServerLight({ testDir: params.testDir, dbProvider: 'sqlite' });
  const auth = await createTestAuth(server.baseUrl);

  const daemonHomeDir = resolve(join(params.testDir, 'daemon-home'));
  const workspaceDir = resolve(join(params.testDir, 'workspace'));
  const fakeBinDir = resolve(join(params.testDir, 'fake-bin'));
  await mkdir(daemonHomeDir, { recursive: true });
  await mkdir(workspaceDir, { recursive: true });
  await mkdir(fakeBinDir, { recursive: true });

  const secret = Uint8Array.from(randomBytes(32));
  await seedCliAuthForServer({ cliHome: daemonHomeDir, serverUrl: server.baseUrl, token: auth.token, secret });
  if (params.accountSettings) {
    await upsertEncryptedAccountSettingsV2({
      baseUrl: server.baseUrl,
      token: auth.token,
      secret,
      settings: params.accountSettings,
    });
  }

  const fakeClaudePath = fakeClaudeFixturePath();
  const fakeClaudeLogPath = resolve(join(params.testDir, 'fake-claude.jsonl'));
  const fakeGeminiPath = resolve(join(fakeBinDir, 'gemini'));
  const fakeGeminiLogPath = resolve(join(params.testDir, 'fake-gemini.jsonl'));
  await writeFakeGeminiAcpCli({ fakeGeminiPath, fakeGeminiLogPath });
  const daemon = await startTestDaemon({
    testDir: params.testDir,
    happyHomeDir: daemonHomeDir,
    env: createDaemonEnv({
      daemonHomeDir,
      fakeBinDir,
      fakeClaudePath,
      fakeClaudeLogPath,
      fakeGeminiPath,
      fakeGeminiLogPath,
      serverBaseUrl: server.baseUrl,
    }),
    snapshotDir: resolve(join(params.testDir, 'daemon-cli-snapshot')),
  });

  return {
    authToken: auth.token,
    daemon,
    daemonHomeDir,
    fakeBinDir,
    fakeClaudeLogPath,
    fakeClaudePath,
    fakeGeminiLogPath,
    fakeGeminiPath,
    secret,
    server,
    workspaceDir,
  };
}

async function spawnProviderSession(params: {
  harness: RunningWakeHarness;
  agentId: WakeProviderCase['agentId'];
  existingSessionId?: string;
  initialTranscriptAfterSeq?: number;
}): Promise<string> {
  const { harness } = params;
  const res = await daemonControlPostJson<{ success: boolean; sessionId?: string }>({
    port: harness.daemon.state.httpPort,
    path: '/spawn-session',
    controlToken: harness.daemon.state.controlToken,
    body: {
      directory: harness.workspaceDir,
      ...(params.existingSessionId ? { existingSessionId: params.existingSessionId } : {}),
      ...(typeof params.initialTranscriptAfterSeq === 'number'
        ? { initialTranscriptAfterSeq: params.initialTranscriptAfterSeq }
        : {}),
      backendTarget: { kind: 'builtInAgent', agentId: params.agentId },
      terminal: { mode: 'plain' },
      environmentVariables: createProviderEnv({
        daemonHomeDir: harness.daemonHomeDir,
        fakeBinDir: harness.fakeBinDir,
        fakeClaudePath: harness.fakeClaudePath,
        fakeClaudeLogPath: harness.fakeClaudeLogPath,
        fakeGeminiPath: harness.fakeGeminiPath,
        fakeGeminiLogPath: harness.fakeGeminiLogPath,
        serverBaseUrl: harness.server.baseUrl,
      }),
    },
  });
  expect(res.status).toBe(200);
  expect(res.data.success).toBe(true);
  expect(typeof res.data.sessionId).toBe('string');
  if (typeof res.data.sessionId !== 'string' || res.data.sessionId.length === 0) {
    throw new Error('Missing sessionId from daemon spawn-session');
  }
  return res.data.sessionId;
}

async function stopSession(params: { harness: RunningWakeHarness; sessionId: string }): Promise<void> {
  const res = await daemonControlPostJson<unknown>({
    port: params.harness.daemon.state.httpPort,
    path: '/stop-session',
    controlToken: params.harness.daemon.state.controlToken,
    body: { sessionId: params.sessionId },
  });
  expect(res.status).toBe(200);
  expect(['stopped', 'requested']).toContain(StopSessionResultSchema.parse(res.data).status);

  await waitFor(async () => {
    const snap = await fetchSessionV2(params.harness.server.baseUrl, params.harness.authToken, params.sessionId);
    return snap.active === false;
  }, { timeoutMs: 30_000, context: 'session inactive after stop-session' });
}

async function waitForProviderPromptText(params: {
  harness: RunningWakeHarness;
  providerCase: WakeProviderCase;
  prompt: string;
  timeoutMs: number;
  fakeClaudeEventType?: FakeClaudePromptEventType;
}): Promise<void> {
  if (params.providerCase.backend === 'fake-claude') {
    await waitForFakeClaudeUserTextSha256(params.harness.fakeClaudeLogPath, params.prompt, {
      timeoutMs: params.timeoutMs,
      pollMs: 150,
      eventType: params.fakeClaudeEventType,
    });
    return;
  }

  await waitForFakeGeminiPromptText(params.harness.fakeGeminiLogPath, (text) => text.includes(params.prompt), {
    timeoutMs: params.timeoutMs,
    pollMs: 150,
  });
}

async function countProviderPromptTextOccurrences(params: {
  harness: RunningWakeHarness;
  providerCase: WakeProviderCase;
  prompt: string;
  fakeClaudeEventType?: FakeClaudePromptEventType;
}): Promise<number> {
  if (params.providerCase.backend === 'fake-claude') {
    return await countFakeClaudeUserTextOccurrences(params.harness.fakeClaudeLogPath, params.prompt, {
      eventType: params.fakeClaudeEventType,
    });
  }

  return await countFakeGeminiPromptTextOccurrences(params.harness.fakeGeminiLogPath, params.prompt);
}

async function seedBaselineTurn(params: {
  harness: RunningWakeHarness;
  providerCase: WakeProviderCase;
  sessionId: string;
  prompt: string;
}): Promise<void> {
  await enqueueSessionPromptForScenario({
    baseUrl: params.harness.server.baseUrl,
    token: params.harness.authToken,
    sessionId: params.sessionId,
    secret: params.harness.secret,
    text: params.prompt,
  });
  await waitForProviderPromptText({
    harness: params.harness,
    providerCase: params.providerCase,
    prompt: params.prompt,
    timeoutMs: 60_000,
  });
  await waitForAssistantMessageContaining({
    baseUrl: params.harness.server.baseUrl,
    token: params.harness.authToken,
    sessionId: params.sessionId,
    secret: params.harness.secret,
    requiredSubstring: params.providerCase.assistantSubstring,
    timeoutMs: 120_000,
  });
}

async function enqueueWakePrompt(params: {
  harness: RunningWakeHarness;
  sessionId: string;
  prompt: string;
  submitPath: WakeSubmitPath;
  meta?: Record<string, unknown>;
}): Promise<number | undefined> {
  if (params.submitPath === 'pending_queue') {
    await enqueueSessionPromptForScenario({
      baseUrl: params.harness.server.baseUrl,
      token: params.harness.authToken,
      sessionId: params.sessionId,
      secret: params.harness.secret,
      text: params.prompt,
      meta: params.meta,
    });
    await waitFor(async () => {
      const pending = await listPendingQueueV2({
        baseUrl: params.harness.server.baseUrl,
        token: params.harness.authToken,
        sessionId: params.sessionId,
      });
      return pending.status === 200 && pending.data.pending?.some((item) => item.localId) === true;
    }, { timeoutMs: 30_000, context: 'wake prompt queued in pending queue' });
    return undefined;
  }

  await enqueueEncryptedUiTextMessage({
    baseUrl: params.harness.server.baseUrl,
    token: params.harness.authToken,
    sessionId: params.sessionId,
    secret: params.harness.secret,
    text: params.prompt,
    timeoutMs: 20_000,
  });
  await waitFor(async () => {
    const matches = await readTranscriptUserTextMatches({
      baseUrl: params.harness.server.baseUrl,
      token: params.harness.authToken,
      sessionId: params.sessionId,
      secret: params.harness.secret,
      text: params.prompt,
    });
    return matches.length === 1;
  }, { timeoutMs: 30_000, context: 'direct-commit wake prompt committed once' });

  const pending = await listPendingQueueV2({
    baseUrl: params.harness.server.baseUrl,
    token: params.harness.authToken,
    sessionId: params.sessionId,
  });
  expect(pending.status).toBe(200);
  expect(pending.data.pending ?? []).toHaveLength(0);

  const matches = await readTranscriptUserTextMatches({
    baseUrl: params.harness.server.baseUrl,
    token: params.harness.authToken,
    sessionId: params.sessionId,
    secret: params.harness.secret,
    text: params.prompt,
  });
  expect(matches).toHaveLength(1);
  const wakeSeq = matches[0]!.row.seq;
  return Math.max(0, wakeSeq - 1);
}

async function assertWakePromptProcessedExactlyOnce(params: {
  harness: RunningWakeHarness;
  providerCase: WakeProviderCase;
  sessionId: string;
  prompt: string;
  afterSeqStart: number;
  fakeClaudeEventType?: FakeClaudePromptEventType;
}): Promise<void> {
  await assertWakePromptProcessedOccurrenceCount({
    ...params,
    expectedOccurrences: 1,
  });
}

async function assertWakePromptProcessedOccurrenceCount(params: {
  harness: RunningWakeHarness;
  providerCase: WakeProviderCase;
  sessionId: string;
  prompt: string;
  afterSeqStart: number;
  expectedOccurrences: number;
  fakeClaudeEventType?: FakeClaudePromptEventType;
}): Promise<void> {
  await waitForProviderPromptText({
    harness: params.harness,
    providerCase: params.providerCase,
    prompt: params.prompt,
    timeoutMs: 90_000,
    fakeClaudeEventType: params.fakeClaudeEventType,
  });
  await waitForAssistantMessageContaining({
    baseUrl: params.harness.server.baseUrl,
    token: params.harness.authToken,
    sessionId: params.sessionId,
    secret: params.harness.secret,
    requiredSubstring: params.providerCase.assistantSubstring,
    afterSeqStart: params.afterSeqStart,
    timeoutMs: 120_000,
  });

  await waitFor(async () => {
    const count = await countProviderPromptTextOccurrences(params);
    return count >= params.expectedOccurrences;
  }, { timeoutMs: 10_000, context: `${params.providerCase.backend} observed wake prompt ${params.expectedOccurrences} time(s)` });

  const fakeOccurrences = await countProviderPromptTextOccurrences(params);
  expect(fakeOccurrences).toBe(params.expectedOccurrences);

  const transcriptOccurrences = await readTranscriptUserTextMatches({
    baseUrl: params.harness.server.baseUrl,
    token: params.harness.authToken,
    sessionId: params.sessionId,
    secret: params.harness.secret,
    text: params.prompt,
  });
  expect(transcriptOccurrences).toHaveLength(params.expectedOccurrences);

  const pending = await listPendingQueueV2({
    baseUrl: params.harness.server.baseUrl,
    token: params.harness.authToken,
    sessionId: params.sessionId,
  });
  expect(pending.status).toBe(200);
  expect(pending.data.pending ?? []).toHaveLength(0);
}

describe('wake/resume: first message processed', () => {
  let server: StartedServer | null = null;
  let daemon: StartedDaemon | null = null;

  afterEach(async () => {
    await daemon?.stop().catch(() => {});
    daemon = null;
    await server?.stop().catch(() => {});
    server = null;
  });

  it.each(['id', 'display name'] as const)('applies a saved profile before the first prompt when selected by %s', async (selection) => {
    const testDir = run.testDir(selection === 'id' ? 'fresh-first-message-with-saved-profile-id' : 'fresh-first-message-with-saved-profile-name');
    const profileId = 'claude-config-profile';
    const profileName = 'Claude test configuration';
    const claudeConfigDir = resolve(testDir, 'profile-claude-config');
    await mkdir(claudeConfigDir, { recursive: true });
    const harness = await startWakeHarness({
      testDir,
      accountSettings: {
        profiles: [{
          id: profileId,
          name: profileName,
          compatibilityByTargetKey: { 'agent:claude': true },
          environmentVariables: [{ name: 'CLAUDE_CONFIG_DIR', value: claudeConfigDir }],
          createdAt: 0,
          updatedAt: 0,
        }],
      },
    });
    server = harness.server;
    daemon = harness.daemon;

    const spawn = await runCliJson({
      testDir,
      cliHomeDir: harness.daemonHomeDir,
      serverUrl: server.baseUrl,
      webappUrl: server.baseUrl,
      env: process.env,
      label: 'session-create-profile',
      args: [
        'session', 'create', '--path', harness.workspaceDir, '--backend', 'claude',
        '--launch-profile', selection === 'id' ? profileId : profileName, '--terminal-json', '{"mode":"plain"}', '--json',
      ],
    });
    expect(spawn).toMatchObject({ ok: true, kind: 'session_create', data: { session: { id: expect.any(String) } } });
    const sessionId = isRecord(spawn.data) && isRecord(spawn.data.session) ? spawn.data.session.id : null;
    if (typeof sessionId !== 'string' || !sessionId) throw new Error('Missing session ID from session create');

    const prompt = `E2E_PROFILE_FIRST_PROMPT_${randomBytes(8).toString('hex')}`;
    await seedBaselineTurn({ harness, providerCase: WAKE_PROVIDER_CASES[0], sessionId, prompt });
    const events = await readFakeClaudeLogEvents(harness.fakeClaudeLogPath);
    expect(events).toContainEqual(expect.objectContaining({ type: 'invocation', claudeConfigDir }));
  }, 240_000);

  it.each(WAKE_PROVIDER_CASES)(
    'processes the first wake prompt exactly once through $backend ($submitPath, supportsServerPending=$supportsServerPending)',
    async (caseItem) => {
      const testDir = run.testDir(`wake-first-message-${caseItem.backend}-${caseItem.submitPath}`);
      const harness = await startWakeHarness({ testDir });
      server = harness.server;
      daemon = harness.daemon;

      const sessionId = await spawnProviderSession({ harness, agentId: caseItem.agentId });
      const baselinePrompt = `E2E_WAKE_BASELINE_${caseItem.submitPath}_${randomBytes(8).toString('hex')}`;
      await seedBaselineTurn({ harness, providerCase: caseItem, sessionId, prompt: baselinePrompt });

      await stopSession({ harness, sessionId });

      const beforeWakeRows = await fetchAllMessages(harness.server.baseUrl, harness.authToken, sessionId);
      const beforeWakeSeq = beforeWakeRows.length > 0
        ? Math.max(...beforeWakeRows.map((row) => row.seq))
        : 0;
      const wakePrompt = `E2E_WAKE_FIRST_ONCE_${caseItem.submitPath}_${randomBytes(8).toString('hex')}`;
      const initialTranscriptAfterSeq = await enqueueWakePrompt({
        harness,
        sessionId,
        prompt: wakePrompt,
        submitPath: caseItem.submitPath,
      });

      const resumedSessionId = await spawnProviderSession({
        harness,
        agentId: caseItem.agentId,
        existingSessionId: sessionId,
        initialTranscriptAfterSeq,
      });
      expect(resumedSessionId).toBe(sessionId);

      await assertWakePromptProcessedExactlyOnce({
        harness,
        providerCase: caseItem,
        sessionId,
        prompt: wakePrompt,
        afterSeqStart: beforeWakeSeq,
      });
    },
    360_000,
  );

  it('processes a multiline attachment-scaffold wake prompt exactly once through fake Claude', async () => {
    const testDir = run.testDir('wake-first-message-fake-claude-multiline-attachment-scaffold');
    const accountSettings = {
      claudeRemoteAgentSdkEnabled: false,
      claudeUnifiedTerminalEnabled: true,
      claudeUnifiedTerminalHost: 'auto',
      claudeUnifiedTerminalResumeChoice: 'resume_full_session',
    } as const;
    const harness = await startWakeHarness({ testDir, accountSettings });
    server = harness.server;
    daemon = harness.daemon;

    const baseProviderCase = WAKE_PROVIDER_CASES.find((item) =>
      item.backend === 'fake-claude' && item.submitPath === 'pending_queue'
    );
    if (!baseProviderCase) throw new Error('Missing fake Claude pending-queue wake provider case');
    const providerCase = { ...baseProviderCase, assistantSubstring: 'FAKE_CLAUDE_LOCAL_OK_' };

    const sessionId = await spawnProviderSession({ harness, agentId: 'claude' });
    const baselinePrompt = `E2E_WAKE_BASELINE_MULTILINE_${randomBytes(8).toString('hex')}`;
    await seedBaselineTurn({ harness, providerCase, sessionId, prompt: baselinePrompt });

    await stopSession({ harness, sessionId });

    const beforeWakeRows = await fetchAllMessages(harness.server.baseUrl, harness.authToken, sessionId);
    const beforeWakeSeq = beforeWakeRows.length > 0
      ? Math.max(...beforeWakeRows.map((row) => row.seq))
      : 0;
    const sentinel = `E2E_WAKE_MULTILINE_ATTACHMENT_${randomBytes(8).toString('hex')}`;
    const filler = Array.from({ length: 24 }, (_, index) =>
      `detail line ${String(index + 1).padStart(2, '0')} ${sentinel} ${'x'.repeat(72)}`
    );
    const wakePrompt = [
      `${sentinel}: please continue from the current implementation state.`,
      '',
      'This prompt intentionally spans several lines to match the incident-shaped payload.',
      'It also includes a textual Happier attachment scaffold at the end.',
      ...filler,
      '',
      '[attachments]',
      `- .happier/uploads/messages/${sentinel}/parallax_block.png (parallax_block.png, image/png, 262290 bytes)`,
      '[/attachments]',
    ].join('\n');
    expect(wakePrompt.length).toBeGreaterThan(2_000);

    await enqueueWakePrompt({
      harness,
      sessionId,
      prompt: wakePrompt,
      submitPath: 'pending_queue',
      meta: accountSettings,
    });

    const resumedSessionId = await spawnProviderSession({
      harness,
      agentId: 'claude',
      existingSessionId: sessionId,
    });
    expect(resumedSessionId).toBe(sessionId);

    await assertWakePromptProcessedExactlyOnce({
      harness,
      providerCase,
      sessionId,
      prompt: wakePrompt,
      afterSeqStart: beforeWakeSeq,
      fakeClaudeEventType: 'local_stdin_turn_completed',
    });

    await stopSession({ harness, sessionId });

    const beforeSecondRows = await fetchAllMessages(harness.server.baseUrl, harness.authToken, sessionId);
    const beforeSecondSeq = beforeSecondRows.length > 0
      ? Math.max(...beforeSecondRows.map((row) => row.seq))
      : 0;
    await enqueueWakePrompt({
      harness,
      sessionId,
      prompt: wakePrompt,
      submitPath: 'pending_queue',
      meta: accountSettings,
    });

    const resumedAgainSessionId = await spawnProviderSession({
      harness,
      agentId: 'claude',
      existingSessionId: sessionId,
    });
    expect(resumedAgainSessionId).toBe(sessionId);

    await assertWakePromptProcessedOccurrenceCount({
      harness,
      providerCase,
      sessionId,
      prompt: wakePrompt,
      afterSeqStart: beforeSecondSeq,
      expectedOccurrences: 2,
      fakeClaudeEventType: 'local_stdin_turn_completed',
    });
  }, 900_000);
});
