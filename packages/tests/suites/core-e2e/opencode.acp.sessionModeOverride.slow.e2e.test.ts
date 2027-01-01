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
import { SESSION_MODE_SET_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';

const run = createRunDirs({ runLabel: 'core' });

describe('core e2e: ACP session mode override applies without a user message (OpenCode)', () => {
  let enrolled: CliEnrolledDaemonFixture | undefined;
  let foreground: Awaited<ReturnType<typeof startFixtureForegroundSession>> | undefined;
  let setup: {
    sessionId: string;
    cipher: Awaited<ReturnType<typeof readEncryptedSessionFixture>>;
    modeLogPath: string;
    promptLogPath: string;
    execute: Awaited<ReturnType<CliEnrolledDaemonFixture['fixture']['resolveSessionControlExecute']>>;
  };

  beforeEach(async () => {
    const testDir = run.testDir('opencode-acp-session-mode-override');
    const startedAt = new Date();
    const fakeBinDir = resolve(join(testDir, 'fake-bin'));
    await mkdir(fakeBinDir, { recursive: true });
    const fakeOpenCodePath = resolve(join(fakeBinDir, 'opencode'));

    const modeLogPath = resolve(join(testDir, 'mode-log.jsonl'));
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

const modeLog = process.env.HAPPIER_E2E_MODE_LOG;
const promptLog = process.env.HAPPIER_E2E_PROMPT_LOG;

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
  async newSession() {
    const sessionId = randomUUID();
    this.sessions.set(sessionId, { modeId: "build" });
    return {
      sessionId,
      modes: {
        currentModeId: "build",
        availableModes: [
          { id: "build", name: "Build" },
          { id: "plan", name: "Plan" },
        ],
      },
    };
  }
  async authenticate() { return {}; }
  async setSessionMode(params) {
    const s = this.sessions.get(params.sessionId);
    if (s) s.modeId = params.modeId;
    if (modeLog) appendFileSync(modeLog, JSON.stringify({ sessionId: params.sessionId, modeId: params.modeId }) + "\\n", "utf8");
    return {};
  }
  async prompt(params) {
    if (promptLog) appendFileSync(promptLog, JSON.stringify({ sessionId: params.sessionId, at: Date.now() }) + "\\n", "utf8");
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
      HAPPIER_E2E_MODE_LOG: modeLogPath,
      HAPPIER_E2E_PROMPT_LOG: promptLogPath,
      PATH: `${fakeBinDir}${delimiter}${process.env.PATH ?? ''}`,
    };
    enrolled = await startCliEnrolledDaemonFixture({ testDir, accountName: 'opencode-acp-session-mode-override', daemonEnv });
    const { server, account } = enrolled;
    const execute = await enrolled.fixture.resolveSessionControlExecute(account, enrolled.machine);
    foreground = await startFixtureForegroundSession({ enrolled, testDir, args: ['opencode'] });
    const sessionId = await foreground.waitForSession(ENROLLED_DAEMON_SETUP_TIMEOUT_MS - (Date.now() - startedAt.getTime()));
    const cipher = await readEncryptedSessionFixture({
      baseUrl: server.baseUrl, auth: account.auth, sessionId, credentials: account.credentials,
    });
    setup = { sessionId, cipher, modeLogPath, promptLogPath, execute };

    writeTestManifestForServer({
      testDir,
      server,
      startedAt: startedAt.toISOString(),
      runId: run.runId,
      testName: 'opencode-acp-session-mode-override',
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

  it('persists a mode override and applies ACP session/set_mode while idle', async () => {
    const { server, account } = enrolled!;
    const { auth } = account;
    const serverBaseUrl = server.baseUrl;
    const { sessionId, cipher, modeLogPath, promptLogPath, execute } = setup;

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
    }, { timeoutMs: 60_000 });

    // Wait for the session transcript to advance so we know we're back to an idle state.
    await waitFor(async () => {
      const snap = await fetchSessionV2(serverBaseUrl, auth.token, sessionId);
      return snap.seq > baselineSeq && snap.latestTurnStatus === 'completed';
    }, { timeoutMs: 60_000 });

    const changed = await execute(SESSION_MODE_SET_ACTION_ID_V1, { sessionId, modeId: 'plan' });
    if (!changed.ok) throw new Error(`Session control refused (${changed.errorCode})`);

    const metadata = await account.readSessionMetadata(sessionId);
    expect(metadata?.sessionModeOverrideV1).toMatchObject({ v: 1, updatedAt: expect.any(Number), modeId: 'plan' });

    await waitFor(async () => {
      const raw = await readFile(modeLogPath, 'utf8').catch(() => '');
      const lines = raw
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean);
      return lines.some((line) => {
        try {
          const parsed = JSON.parse(line);
          return parsed && parsed.modeId === 'plan';
        } catch {
          return false;
        }
      });
    }, { timeoutMs: 90_000 });

    const raw = await readFile(modeLogPath, 'utf8');
    expect(raw).toMatch(/\"modeId\":\"plan\"/);
  }, 240_000);
});
