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
import { SESSION_CONFIG_OPTION_SET_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { parseSessionConfigOptionsState } from '@happier-dev/agents';

const run = createRunDirs({ runLabel: 'core' });

describe('core e2e: ACP config option override applies without a user message (OpenCode)', () => {
  let enrolled: CliEnrolledDaemonFixture | undefined;
  let foreground: Awaited<ReturnType<typeof startFixtureForegroundSession>> | undefined;
  let setup: {
    sessionId: string;
    cipher: Awaited<ReturnType<typeof readEncryptedSessionFixture>>;
    configLogPath: string;
    execute: Awaited<ReturnType<CliEnrolledDaemonFixture['fixture']['resolveSessionControlExecute']>>;
  };

  beforeEach(async () => {
    const testDir = run.testDir('opencode-acp-config-options-override');
    const startedAt = new Date();
    const fakeBinDir = resolve(join(testDir, 'fake-bin'));
    await mkdir(fakeBinDir, { recursive: true });
    const fakeOpenCodePath = resolve(join(fakeBinDir, 'opencode'));

    const configLogPath = resolve(join(testDir, 'config-log.jsonl'));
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

const configLog = process.env.HAPPIER_E2E_CONFIG_LOG;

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
    this.sessions.set(sessionId, { allowEdits: false, profile: "safe" });
    return {
      sessionId,
      configOptions: [
        { id: "allowEdits", name: "Allow edits", type: "boolean", currentValue: "false" },
        {
          id: "profile",
          name: "Profile",
          type: "select",
          currentValue: "safe",
          options: [
            { value: "safe", name: "Safe" },
            { value: "fast", name: "Fast" },
          ],
        },
      ],
    };
  }
  async authenticate() { return {}; }
  async setSessionConfigOption(params) {
    const s = this.sessions.get(params.sessionId);
    if (s) {
      if (params.configId === "allowEdits") s.allowEdits = String(params.value) === "true";
      if (params.configId === "profile" && typeof params.value === "string") s.profile = params.value;
    }
    if (configLog) {
      appendFileSync(configLog, JSON.stringify({ sessionId: params.sessionId, configId: params.configId, value: params.value }) + "\\n", "utf8");
    }
    const next = s ?? { allowEdits: false, profile: "safe" };
    return {
      configOptions: [
        { id: "allowEdits", name: "Allow edits", type: "boolean", currentValue: next.allowEdits ? "true" : "false" },
        {
          id: "profile",
          name: "Profile",
          type: "select",
          currentValue: next.profile,
          options: [
            { value: "safe", name: "Safe" },
            { value: "fast", name: "Fast" },
          ],
        },
      ],
    };
  }
  async prompt(params) {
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
      HAPPIER_E2E_CONFIG_LOG: configLogPath,
      PATH: `${fakeBinDir}${delimiter}${process.env.PATH ?? ''}`,
    };
    enrolled = await startCliEnrolledDaemonFixture({ testDir, accountName: 'opencode-acp-config-options-override', daemonEnv });
    const { server, account } = enrolled;
    const execute = await enrolled.fixture.resolveSessionControlExecute(account, enrolled.machine);
    foreground = await startFixtureForegroundSession({ enrolled, testDir, args: ['opencode'] });
    const sessionId = await foreground.waitForSession(ENROLLED_DAEMON_SETUP_TIMEOUT_MS - (Date.now() - startedAt.getTime()));
    const cipher = await readEncryptedSessionFixture({
      baseUrl: server.baseUrl, auth: account.auth, sessionId, credentials: account.credentials,
    });
    setup = { sessionId, cipher, configLogPath, execute };

    writeTestManifestForServer({
      testDir,
      server,
      startedAt: startedAt.toISOString(),
      runId: run.runId,
      testName: 'opencode-acp-config-options-override',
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

  it('applies a config override via ACP session/set_config_option while idle', async () => {
    const { server, account } = enrolled!;
    const { auth } = account;
    const serverBaseUrl = server.baseUrl;
    const { sessionId, cipher, configLogPath, execute } = setup;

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
      const metadata = await account.readSessionMetadata(sessionId);
      return Boolean(parseSessionConfigOptionsState(metadata?.sessionConfigOptionsV1)?.configOptions.length);
    }, { timeoutMs: 60_000 });

    await waitFor(async () => {
      const snap = await fetchSessionV2(serverBaseUrl, auth.token, sessionId);
      return snap.seq > baselineSeq && snap.latestTurnStatus === 'completed';
    }, { timeoutMs: 60_000 });

    const changed = await execute(SESSION_CONFIG_OPTION_SET_ACTION_ID_V1, { sessionId, configId: 'allowEdits', valueId: 'true' });
    if (!changed.ok) throw new Error(`Session control refused (${changed.errorCode})`);

    await waitFor(async () => {
      const raw = await readFile(configLogPath, 'utf8').catch(() => '');
      const lines = raw
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean);
      return lines.some((line) => {
        try {
          const parsed = JSON.parse(line);
          return parsed && parsed.configId === 'allowEdits' && parsed.value === 'true';
        } catch {
          return false;
        }
      });
    }, { timeoutMs: 90_000 });

    await waitFor(async () => {
      const metadata = await account.readSessionMetadata(sessionId);
      const catalog = parseSessionConfigOptionsState(metadata?.sessionConfigOptionsV1);
      const allowEdits = catalog?.configOptions.find((option) => option.id === 'allowEdits');
      return allowEdits?.currentValue === 'true';
    }, { timeoutMs: 90_000 });
  }, 240_000);
});
