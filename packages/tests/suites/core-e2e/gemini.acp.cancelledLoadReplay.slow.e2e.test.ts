import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import { delimiter, join, resolve } from 'node:path';

import { writeTestManifestForServer } from '../../src/testkit/manifestForServer';
import { enqueuePendingQueueV2 } from '../../src/testkit/pendingQueueV2';
import { repoRootDir } from '../../src/testkit/paths';
import { createRunDirs } from '../../src/testkit/runDir';
import { fetchAllMessages, fetchSessionV2 } from '../../src/testkit/sessions';
import { waitFor } from '../../src/testkit/timing';

import { resolveAcpSdkTestRuntime } from "../../src/testkit/providers/acpSdkTestRuntime";

import {
  ENROLLED_DAEMON_SETUP_TIMEOUT_MS,
  startCliEnrolledDaemonFixture,
  startFixtureForegroundSession,
  type CliEnrolledDaemonFixture,
} from '../../src/testkit/daemon/cliEnrolledDaemonFixture';
import { readEncryptedSessionFixture } from '../../src/testkit/encryptedSessionFixture';
import { SESSION_TURN_CANCEL_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';

import { SessionTurnsProjectionV1Schema } from '@happier-dev/protocol/sessions/turns/sessionTurnV1';
import { fetchJson } from '../../src/testkit/http';

const run = createRunDirs({ runLabel: 'core' });

type FakeGeminiEvent =
  | { kind: 'loadSession'; ts: number; sessionId: string; mcpServerNames: string[] }
  | { kind: 'loadReplayUpdate'; ts: number; marker: string }
  | { kind: 'prompt'; ts: number; text: string }
  | { kind: 'promptReturn'; ts: number; marker: string; stopReason: string };

async function readFakeGeminiEvents(path: string): Promise<FakeGeminiEvent[]> {
  const raw = await readFile(path, 'utf8').catch(() => '');
  return raw
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .flatMap((line) => {
      try {
        return [JSON.parse(line) as FakeGeminiEvent];
      } catch {
        return [];
      }
    });
}

function decodedMessagesContain(decodedMessages: unknown[], predicate: (record: Record<string, unknown>) => boolean): boolean {
  const stack = [...decodedMessages];
  while (stack.length > 0) {
    const value = stack.pop();
    if (!value || typeof value !== 'object') continue;
    if (Array.isArray(value)) {
      stack.push(...value);
      continue;
    }
    const record = value as Record<string, unknown>;
    if (predicate(record)) return true;
    stack.push(...Object.values(record));
  }
  return false;
}

async function decryptSessionMessages(params: {
  baseUrl: string;
  token: string;
  sessionId: string;
  decrypt: (ciphertext: string) => unknown;
}): Promise<unknown[]> {
  const rows = await fetchAllMessages(params.baseUrl, params.token, params.sessionId);
  return rows.flatMap((row) => {
    try {
      return [params.decrypt(row.content.c)];
    } catch {
      return [];
    }
  });
}

function messageTreeContainsText(messages: unknown[], text: string): boolean {
  return decodedMessagesContain(messages, (record) =>
    Object.values(record).some((value) => typeof value === 'string' && value.includes(text)),
  );
}

function messageTreeContainsTaskComplete(messages: unknown[]): boolean {
  return decodedMessagesContain(messages, (record) => record.type === 'task_complete');
}

function messageTreeContainsTurnCancelled(messages: unknown[]): boolean {
  return decodedMessagesContain(messages, (record) => record.type === 'turn_cancelled');
}

describe('core e2e: Gemini ACP cancelled stopReason and load replay', () => {
  let enrolled: CliEnrolledDaemonFixture | undefined;
  let foreground: Awaited<ReturnType<typeof startFixtureForegroundSession>> | undefined;
  let setup: {
    sessionId: string;
    cipher: Awaited<ReturnType<typeof readEncryptedSessionFixture>>;
    fakeGeminiLog: string;
    execute: Awaited<ReturnType<CliEnrolledDaemonFixture['fixture']['resolveSessionControlExecute']>>;
  };

  beforeEach(async () => {
    const testDir = run.testDir('gemini-acp-cancelled-load-replay');
    const startedAt = new Date();
    const fakeBinDir = resolve(join(testDir, 'fake-bin'));
    await mkdir(fakeBinDir, { recursive: true });

    const fakeGeminiPath = resolve(join(fakeBinDir, 'gemini'));
    const fakeGeminiLog = resolve(join(testDir, 'fake-gemini.jsonl'));
    const { sdkEntry: acpSdkEntry, agentAppAdapterEntry } = resolveAcpSdkTestRuntime(repoRootDir());

    await writeFile(
      fakeGeminiPath,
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
  finishCancelledPrompt;
  constructor(connection) { this.connection = connection; }

  async initialize(_params) {
    return {
      protocolVersion: acp.PROTOCOL_VERSION,
      agentCapabilities: { loadSession: true },
      authMethods: [{ id: "oauth-personal" }, { id: "gemini-api-key" }],
    };
  }

  async authenticate(_params) { return {}; }

  async newSession(_params) { return { sessionId: randomUUID() }; }

  async loadSession(params) {
    const servers = Array.isArray(params?.mcpServers) ? params.mcpServers : [];
    log({
      kind: "loadSession",
      sessionId: String(params?.sessionId || ""),
      mcpServerNames: servers.map((server) => server && typeof server === "object" ? String(server.name || "") : ""),
    });
    await this.connection.sessionUpdate({
      sessionId: params.sessionId,
      update: { sessionUpdate: "user_message_chunk", content: { type: "text", text: "REMOTE_REPLAY_USER_T25" } },
    });
    await this.connection.sessionUpdate({
      sessionId: params.sessionId,
      update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "REMOTE_REPLAY_AGENT_T25" } },
    });
    log({ kind: "loadReplayUpdate", marker: "REMOTE_REPLAY_AGENT_T25" });
    return {};
  }

  async prompt(params) {
    const text = promptText(params.prompt);
    const shouldWaitForStop = text.includes("GEMINI_ACP_CANCELLED_T5");
    const stopped = shouldWaitForStop ? new Promise((resolve) => { this.finishCancelledPrompt = resolve; }) : null;
    log({ kind: "prompt", text });
    if (stopped) {
      await stopped;
      log({ kind: "promptReturn", marker: "GEMINI_ACP_CANCELLED_T5", stopReason: "cancelled" });
      return { stopReason: "cancelled" };
    }
    if (text.includes("GEMINI_ACP_AFTER_LOAD_OK_T25")) {
      await this.connection.sessionUpdate({
        sessionId: params.sessionId,
        update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "after load replay response" } },
      });
      log({ kind: "promptReturn", marker: "GEMINI_ACP_AFTER_LOAD_OK_T25", stopReason: "end_turn" });
      return { stopReason: "end_turn" };
    }
    return { stopReason: "end_turn" };
  }

  async cancel(_params) {
    this.finishCancelledPrompt?.();
    this.finishCancelledPrompt = undefined;
  }
}

const stream = acp.ndJsonStream(Writable.toWeb(process.stdout), Readable.toWeb(process.stdin));
const connection = connectAcpTestAgentApp({ acp, stream, createAgent: (client) => new FakeGeminiAgent(client) });
await connection.closed;
`,
      'utf8',
    );
    await chmod(fakeGeminiPath, 0o755);

    const daemonEnv = {
      HAPPIER_GEMINI_PATH: fakeGeminiPath,
      GEMINI_API_KEY: 'e2e-fake-gemini-api-key',
      PATH: `${fakeBinDir}${delimiter}${process.env.PATH ?? ''}`,
      HAPPIER_E2E_GEMINI_LOG: fakeGeminiLog,
    };
    enrolled = await startCliEnrolledDaemonFixture({ testDir, accountName: 'gemini-acp-cancelled-load-replay', daemonEnv });
    const { server, account } = enrolled;
    const execute = await enrolled.fixture.resolveSessionControlExecute(account, enrolled.machine);
    foreground = await startFixtureForegroundSession({ enrolled, testDir, args: ['gemini', '--resume', 'gemini-resume-remote-1', '--happy-starting-mode', 'remote'] });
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
      testName: 'gemini-acp-cancelled-load-replay',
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

  it('loads replayed Gemini ACP history, surfaces cancelled turns, and resumes later turns', async () => {
    const { server, account } = enrolled!;
    const { auth } = account;
    const readTurns = async () => {
      const response = await fetchJson<unknown>(`${server.baseUrl}/v1/sessions/${encodeURIComponent(sessionId)}/turns`, {
        headers: { Authorization: `Bearer ${auth.token}` },
      });
      expect(response.status).toBe(200);
      return SessionTurnsProjectionV1Schema.parse(response.data);
    };
    const { sessionId, cipher, fakeGeminiLog, execute } = setup;

    const cancelledLocalId = `pending-${randomUUID()}`;
    const cancelledCiphertext = cipher.encrypt({
        role: 'user',
        content: { type: 'text', text: 'GEMINI_ACP_CANCELLED_T5' },
        localId: cancelledLocalId,
        meta: { source: 'ui', sentFrom: 'e2e' },
      });
    expect((await enqueuePendingQueueV2({
      baseUrl: server.baseUrl,
      token: auth.token,
      sessionId,
      localId: cancelledLocalId,
      ciphertext: cancelledCiphertext,
      timeoutMs: 20_000,
    })).status).toBe(200);

    await waitFor(async () => {
      const events = await readFakeGeminiEvents(fakeGeminiLog);
      return events.some((event) => event.kind === 'loadSession' && event.sessionId === 'gemini-resume-remote-1');
    }, { timeoutMs: 45_000, intervalMs: 250, context: 'Gemini ACP session/load called' });

    const loadEvents = await readFakeGeminiEvents(fakeGeminiLog);
    const loaded = loadEvents.find((event) => event.kind === 'loadSession');
    expect(loaded?.mcpServerNames.filter((name) => name === 'happier')).toHaveLength(1);
    expect(new Set(loaded?.mcpServerNames ?? []).size).toBe(loaded?.mcpServerNames.length ?? 0);

    await waitFor(async () => {
      const messages = await decryptSessionMessages({ baseUrl: server.baseUrl, token: auth.token, sessionId, decrypt: cipher.decrypt });
      return messageTreeContainsText(messages, 'REMOTE_REPLAY_USER_T25')
        && messageTreeContainsText(messages, 'REMOTE_REPLAY_AGENT_T25');
    }, { timeoutMs: 60_000, intervalMs: 500, context: 'Gemini load replay imported' });

    await waitFor(async () => {
      const events = await readFakeGeminiEvents(fakeGeminiLog);
      return events.some((event) => event.kind === 'prompt' && event.text.includes('GEMINI_ACP_CANCELLED_T5'));
    }, { timeoutMs: 60_000, intervalMs: 250, context: 'Gemini prompt waiting for Stop' });
    const stopped = await execute(SESSION_TURN_CANCEL_ACTION_ID_V1, { sessionId });
    expect(stopped).toMatchObject({ ok: true });

    await waitFor(async () => {
      const events = await readFakeGeminiEvents(fakeGeminiLog);
      return events.some((event) =>
        event.kind === 'promptReturn'
        && event.marker === 'GEMINI_ACP_CANCELLED_T5'
        && event.stopReason === 'cancelled',
      );
    }, { timeoutMs: 60_000, intervalMs: 250, context: 'Gemini cancelled stopReason returned' });

    await waitFor(async () => {
      const snap = await fetchSessionV2(server.baseUrl, auth.token, sessionId);
      return snap.latestTurnStatus === 'cancelled' && snap.lastRuntimeIssue === null;
    }, { timeoutMs: 60_000, intervalMs: 500, context: 'cancelled Gemini turn surfaced' });

    const cancelled = await readTurns();
    expect(cancelled.turns.find(turn => turn.turnId === cancelled.latestTurnId)?.status).toBe('cancelled');
    const afterCancelledMessages = await decryptSessionMessages({ baseUrl: server.baseUrl, token: auth.token, sessionId, decrypt: cipher.decrypt });
    expect(messageTreeContainsTurnCancelled(afterCancelledMessages)).toBe(true);
    expect(messageTreeContainsTaskComplete(afterCancelledMessages)).toBe(false);

    const followupLocalId = `pending-${randomUUID()}`;
    const followupCiphertext = cipher.encrypt({
        role: 'user',
        content: { type: 'text', text: 'GEMINI_ACP_AFTER_LOAD_OK_T25' },
        localId: followupLocalId,
        meta: { source: 'ui', sentFrom: 'e2e' },
      });
    expect((await enqueuePendingQueueV2({
      baseUrl: server.baseUrl,
      token: auth.token,
      sessionId,
      localId: followupLocalId,
      ciphertext: followupCiphertext,
      timeoutMs: 20_000,
    })).status).toBe(200);

    await waitFor(async () => {
      const snap = await fetchSessionV2(server.baseUrl, auth.token, sessionId);
      return snap.latestTurnStatus === 'completed' && snap.lastRuntimeIssue === null;
    }, { timeoutMs: 60_000, intervalMs: 500, context: 'post-load follow-up turn completed' });

    const finalMessages = await decryptSessionMessages({ baseUrl: server.baseUrl, token: auth.token, sessionId, decrypt: cipher.decrypt });
    expect(messageTreeContainsText(finalMessages, 'after load replay response')).toBe(true);
    const completed = await readTurns();
    expect(completed.latestTurnId).not.toBe(cancelled.latestTurnId);
    const turn = completed.turns.find(item => item.turnId === completed.latestTurnId);
    expect(turn).toMatchObject({ status: 'completed', terminalAt: expect.any(Number) });
    const answer = (await fetchAllMessages(server.baseUrl, auth.token, sessionId))
      .find(row => row.seq === turn?.transcriptAnchors?.finalAssistantMessageSeq);
    if (!answer) throw new Error('The completed turn has no committed assistant answer');
    expect(messageTreeContainsText([cipher.decrypt(answer.content.c)], 'after load replay response')).toBe(true);
  }, 240_000);
});
