import { afterEach, beforeEach, describe, expect, it, onTestFinished } from 'vitest';
import { installPersonFirstUseAnswerBoundary } from '@happier-tests/ui-action-client';
import { randomUUID } from 'node:crypto';
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import { delimiter, join, resolve } from 'node:path';

import { writeTestManifestForServer } from '../../src/testkit/manifestForServer';
import { enqueuePendingQueueV2 } from '../../src/testkit/pendingQueueV2';
import { repoRootDir } from '../../src/testkit/paths';
import { createRunDirs } from '../../src/testkit/runDir';
import { fetchSessionV2 } from '../../src/testkit/sessions';
import { waitFor } from '../../src/testkit/timing';

import { resolveAcpSdkTestRuntime } from "../../src/testkit/providers/acpSdkTestRuntime";

import {
  ENROLLED_DAEMON_SETUP_TIMEOUT_MS,
  startCliEnrolledDaemonFixture,
  startFixtureForegroundSession,
  type CliEnrolledDaemonFixture,
} from '../../src/testkit/daemon/cliEnrolledDaemonFixture';
import { readEncryptedSessionFixture } from '../../src/testkit/encryptedSessionFixture';
import { SESSION_PERMISSION_RESPOND_ACTION_ID_V1, SESSION_STATUS_GET_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { SessionStatusResultSchema } from '@happier-dev/protocol/sessions/control/contract';

import { SessionTurnsProjectionV1Schema } from '@happier-dev/protocol/sessions/turns/sessionTurnV1';
import { fetchJson } from '../../src/testkit/http';

const run = createRunDirs({ runLabel: 'core' });

type FakeGeminiEvent =
  | { kind: 'newSession'; ts: number; mcpServerNames: string[]; mcpServerCount: number }
  | { kind: 'prompt'; ts: number; text: string }
  | { kind: 'thinkingUpdate'; ts: number; marker: string }
  | { kind: 'promptReturn'; ts: number; marker: string }
  | { kind: 'permissionResult'; ts: number; outcome: unknown };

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

describe('core e2e: Gemini ACP incident contracts', () => {
  let enrolled: CliEnrolledDaemonFixture | undefined;
  let foreground: Awaited<ReturnType<typeof startFixtureForegroundSession>> | undefined;
  let setup: {
    sessionId: string;
    cipher: Awaited<ReturnType<typeof readEncryptedSessionFixture>>;
    fakeGeminiLog: string;
  };

  beforeEach(async () => {
    const testDir = run.testDir('gemini-acp-incident-contracts');
    const startedAt = new Date();
    const fakeBinDir = resolve(join(testDir, 'fake-bin'));
    await mkdir(fakeBinDir, { recursive: true });

    const fakeGeminiPath = resolve(join(fakeBinDir, 'gemini'));
    const titleCommandPath = join(testDir, 'permission-title.txt');
    const fakeGeminiLog = resolve(join(testDir, 'fake-gemini.jsonl'));
    const { sdkEntry: acpSdkEntry, agentAppAdapterEntry } = resolveAcpSdkTestRuntime(repoRootDir());

    await writeFile(
      fakeGeminiPath,
      `#!/usr/bin/env node
import { appendFileSync, readFileSync } from "node:fs";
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

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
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
      agentCapabilities: { loadSession: false },
      authMethods: [{ id: "oauth-personal" }, { id: "gemini-api-key" }],
    };
  }

  async authenticate(_params) { return {}; }

  async newSession(params) {
    const servers = Array.isArray(params?.mcpServers) ? params.mcpServers : [];
    log({
      kind: "newSession",
      mcpServerNames: servers.map((server) => server && typeof server === "object" ? String(server.name || "") : ""),
      mcpServerCount: servers.length,
    });
    return { sessionId: randomUUID() };
  }

  async prompt(params) {
    const text = promptText(params.prompt);
    log({ kind: "prompt", text });

    if (text.includes("GEMINI_ACP_THINKING_ONLY")) {
      await this.connection.sessionUpdate({
        sessionId: params.sessionId,
        update: {
          sessionUpdate: "agent_thought_chunk",
          content: { type: "text", text: "thinking without visible assistant output" },
        },
      });
      log({ kind: "thinkingUpdate", marker: "GEMINI_ACP_THINKING_ONLY" });
      await sleep(Number(process.env.HAPPIER_E2E_GEMINI_THINKING_SILENCE_MS || "3000"));
      log({ kind: "promptReturn", marker: "GEMINI_ACP_THINKING_ONLY" });
      return { stopReason: "end_turn" };
    }

    if (text.includes("GEMINI_ACP_PERMISSION_TITLE")) {
      const titleCommand = readFileSync(process.env.HAPPIER_E2E_PERMISSION_TITLE_COMMAND_FILE, "utf8");
      const resp = await this.connection.requestPermission({
        sessionId: params.sessionId,
        toolCall: {
          toolCallId: "execute-title-command-1",
          title: titleCommand,
          kind: "execute",
          rawInput: { command: titleCommand },
          status: "pending",
        },
        options: [
          { kind: "allow_once", name: "Allow for this session", optionId: "allow_once" },
          { kind: "reject_once", name: "Deny", optionId: "deny" },
        ],
      });
      log({ kind: "permissionResult", outcome: resp.outcome });
      return { stopReason: "end_turn" };
    }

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
    await chmod(fakeGeminiPath, 0o755);

    const daemonEnv = {
      HAPPIER_GEMINI_PATH: fakeGeminiPath,
      GEMINI_API_KEY: 'e2e-fake-gemini-api-key',
      PATH: `${fakeBinDir}${delimiter}${process.env.PATH ?? ''}`,
      HAPPIER_E2E_GEMINI_LOG: fakeGeminiLog,
      HAPPIER_E2E_GEMINI_THINKING_SILENCE_MS: '3000',
      HAPPIER_E2E_PERMISSION_TITLE_COMMAND_FILE: titleCommandPath,
    };
    enrolled = await startCliEnrolledDaemonFixture({ testDir, accountName: 'gemini-acp-incident-contracts', daemonEnv });
    const { server, account } = enrolled;
    foreground = await startFixtureForegroundSession({ enrolled, testDir, args: ['gemini', '--happy-starting-mode', 'remote'] });
    const sessionId = await foreground.waitForSession(ENROLLED_DAEMON_SETUP_TIMEOUT_MS - (Date.now() - startedAt.getTime()));
    const cipher = await readEncryptedSessionFixture({
      baseUrl: server.baseUrl, auth: account.auth, sessionId, credentials: account.credentials,
    });
    const titleCommand =
      `happier tools call --session-id "${sessionId}" --directory "${enrolled.machine.workspaceDir}" ` +
      `--source happier --tool change_title --args-json '{"title":"Gemini ACP Incident"}' --json`;
    await writeFile(titleCommandPath, titleCommand, 'utf8');
    setup = { sessionId, cipher, fakeGeminiLog };

    writeTestManifestForServer({
      testDir,
      server,
      startedAt: startedAt.toISOString(),
      runId: run.runId,
      testName: 'gemini-acp-incident-contracts',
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

  it('keeps a thinking-only turn open until stopReason and resolves an execute permission from its input', async () => {
    const { server, account } = enrolled!;
    const { auth } = account;
    const readTurns = async () => {
      const response = await fetchJson<unknown>(`${server.baseUrl}/v1/sessions/${encodeURIComponent(sessionId)}/turns`, {
        headers: { Authorization: `Bearer ${auth.token}` },
      });
      expect(response.status).toBe(200);
      return SessionTurnsProjectionV1Schema.parse(response.data);
    };
    const { sessionId, cipher, fakeGeminiLog } = setup;

    const baseline = await fetchSessionV2(server.baseUrl, auth.token, sessionId);
    const baselineAgentStateVersion = baseline.agentStateVersion;
    await waitFor(async () => {
      const snap = await fetchSessionV2(server.baseUrl, auth.token, sessionId);
      return snap.active === true || snap.agentStateVersion > baselineAgentStateVersion;
    }, { timeoutMs: 45_000, intervalMs: 250, context: 'Gemini CLI attached' });

    const thinkingLocalId = `pending-${randomUUID()}`;
    const thinkingCiphertext = cipher.encrypt({
        role: 'user',
        content: { type: 'text', text: 'GEMINI_ACP_THINKING_ONLY set title with change_title if needed' },
        localId: thinkingLocalId,
        meta: { source: 'ui', sentFrom: 'e2e' },
      });
    const enqueueThinking = await enqueuePendingQueueV2({
      baseUrl: server.baseUrl,
      token: auth.token,
      sessionId,
      localId: thinkingLocalId,
      ciphertext: thinkingCiphertext,
      timeoutMs: 20_000,
    });
    expect(enqueueThinking.status).toBe(200);

    await waitFor(async () => {
      const events = await readFakeGeminiEvents(fakeGeminiLog);
      return events.some((event) => event.kind === 'thinkingUpdate');
    }, { timeoutMs: 45_000, intervalMs: 250, context: 'thinking-only update' });

    const sessionEvents = await readFakeGeminiEvents(fakeGeminiLog);
    const newSessionEvents = sessionEvents.filter((event) => event.kind === 'newSession');
    expect(newSessionEvents).toHaveLength(1);
    const mcpNames = newSessionEvents[0]?.mcpServerNames ?? [];
    expect(mcpNames.filter((name) => name === 'happier')).toHaveLength(1);
    expect(new Set(mcpNames).size).toBe(mcpNames.length);

    await waitFor(async () => {
      const events = await readFakeGeminiEvents(fakeGeminiLog);
      return events.some((event) => event.kind === 'promptReturn');
    }, { timeoutMs: 20_000, intervalMs: 250, context: 'thinking-only prompt stopReason' });

    const completedThinkingEvents = await readFakeGeminiEvents(fakeGeminiLog);
    const thinkingUpdate = completedThinkingEvents.find((event) => event.kind === 'thinkingUpdate');
    const promptReturn = completedThinkingEvents.find((event) => event.kind === 'promptReturn');
    expect(thinkingUpdate?.ts).toEqual(expect.any(Number));
    expect(promptReturn?.ts).toEqual(expect.any(Number));
    expect((promptReturn?.ts ?? 0) - (thinkingUpdate?.ts ?? 0)).toBeGreaterThan(500);
    const readLatestTurn = async () => {
      const projection = await readTurns();
      return projection.turns.find(turn => turn.turnId === projection.latestTurnId);
    };
    await waitFor(async () => (await readLatestTurn())?.status === 'completed',
      { timeoutMs: 60_000, intervalMs: 500, context: 'thinking-only turn completed after ACP stopReason' });
    const thinkingTurn = await readLatestTurn();
    expect(thinkingTurn?.terminalAt).toBeGreaterThanOrEqual(promptReturn?.ts ?? Number.POSITIVE_INFINITY);

    onTestFinished(installPersonFirstUseAnswerBoundary());
    const answeredTurnId = await account.withPersonActionClient(async (execute, compose, openSession) => {
      const session = await openSession(sessionId);
      try {
        expect(await compose(sessionId, 'GEMINI_ACP_PERMISSION_TITLE request execute permission'))
          .toMatchObject({ type: 'success', persistence: 'pending' });
        const pendingPermission = async () => {
          const status = await execute(SESSION_STATUS_GET_ACTION_ID_V1, { sessionId });
          if (!status.ok) throw new Error(`Session status refused (${status.errorCode})`);
          return SessionStatusResultSchema.parse(status.result).pendingRequests?.find(item =>
            item.kind === 'permission');
        };
        await waitFor(async () => Boolean(await pendingPermission()),
          { timeoutMs: 60_000, intervalMs: 500, context: 'Gemini execute approval is open' });
        const request = await pendingPermission();
        const offer = request?.nativeChoices;
        const choice = offer?.choices.find(item => item.id === 'allow_once' && item.scope === 'once');
        if (!request?.turnId || !offer || !choice) throw new Error('Gemini did not offer to approve execution once');
        expect(choice.response.approved).toBe(true);
        const answer = await execute(SESSION_PERMISSION_RESPOND_ACTION_ID_V1, {
          sessionId, requestId: request.requestId, turnId: request.turnId,
          nativeChoice: { requirementId: offer.requirementId, choiceId: choice.id },
        });
        expect(answer).toMatchObject({ ok: true });
        return request.turnId;
      } finally {
        await session.close();
      }
    }, { surface: 'coreAction' });

    await waitFor(async () => {
      const events = await readFakeGeminiEvents(fakeGeminiLog);
      return events.some((event) => event.kind === 'permissionResult');
    }, { timeoutMs: 60_000, intervalMs: 250, context: 'Gemini execute permission result' });

    const finalEvents = await readFakeGeminiEvents(fakeGeminiLog);
    const promptTexts = finalEvents.flatMap((event) => event.kind === 'prompt' ? [event.text] : []);
    expect(promptTexts.some((text) => text.includes('GEMINI_ACP_THINKING_ONLY'))).toBe(true);
    expect(promptTexts.join('\n')).not.toContain('happier tools call --session-id');
    expect(promptTexts.join('\n')).not.toContain('Happier tools shell');

    const permissionResult = finalEvents.find((event) => event.kind === 'permissionResult');
    expect(permissionResult?.outcome).toEqual({ outcome: 'selected', optionId: 'allow_once' });

    await waitFor(async () => {
      const snap = await fetchSessionV2(server.baseUrl, auth.token, sessionId);
      const turn = await readLatestTurn();
      return snap.latestTurnStatus === 'completed' && snap.lastRuntimeIssue === null
        && turn?.status === 'completed' && turn.turnId === answeredTurnId;
    }, { timeoutMs: 60_000, intervalMs: 500, context: 'thinking-only turn completion' });

    const finalTurn = await readLatestTurn();
    expect(finalTurn?.turnId).not.toBe(thinkingTurn?.turnId);
    expect(finalTurn?.terminalAt).toEqual(expect.any(Number));
  }, 240_000);
});
