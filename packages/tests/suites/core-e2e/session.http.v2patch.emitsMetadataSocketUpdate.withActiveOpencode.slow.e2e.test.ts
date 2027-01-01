import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

import { createRunDirs } from '../../src/testkit/runDir';
import { fetchAccountEncryptionCurrentness } from '../../../../apps/cli/src/api/client/accountEncryptionCurrentness';
import {
  prepareSessionMetadataTuplePatchForTransaction,
  readSessionMetadataEnvelopeTupleSnapshot,
} from '../../../../apps/cli/src/session/metadata/updateSessionMetadataWithRetry';
import { readEncryptedSessionFixture } from '../../src/testkit/encryptedSessionFixture';
import {
  ENROLLED_DAEMON_SETUP_TIMEOUT_MS,
  startCliEnrolledDaemonFixture,
  startFixtureForegroundSession,
  type CliEnrolledDaemonFixture,
} from '../../src/testkit/daemon/cliEnrolledDaemonFixture';
import { fetchSessionV2, patchSessionMetadataEnvelopeTupleV1 } from '../../src/testkit/sessions';
import { createSessionScopedSocketCollector, createUserScopedSocketCollector, type CapturedEvent } from '../../src/testkit/socketClient';
import { repoRootDir } from '../../src/testkit/paths';
import { waitFor } from '../../src/testkit/timing';
import { writeTestManifestForServer } from '../../src/testkit/manifestForServer';
import { enqueuePendingQueueV2 } from '../../src/testkit/pendingQueueV2';

import { resolveAcpSdkTestRuntime } from "../../src/testkit/providers/acpSdkTestRuntime";

const run = createRunDirs({ runLabel: 'core' });

function findMetadataUpdateEventByValue(
  events: CapturedEvent[],
  sessionId: string,
  patch: Awaited<ReturnType<typeof prepareSessionMetadataTuplePatchForTransaction>>,
) {
  for (const event of events) {
    if (event.kind !== 'update') continue;
    const body = event.payload.body;
    if (body?.t !== 'update-session' || body.id !== sessionId) continue;
    const metadata = body.metadata as { value?: unknown } | undefined;
    const ownerMetadata = body.ownerMetadata as { value?: unknown } | undefined;
    if (metadata?.value === patch.sharedMetadata.ciphertext
      && isDeepStrictEqual(ownerMetadata?.value, patch.ownerMetadata)) {
      return { metadata: metadata.value, ownerMetadata: ownerMetadata?.value };
    }
  }
  return null;
}

describe('core e2e: HTTP v2 session patch emits updated metadata ciphertext with active OpenCode session', () => {
  let enrolledFixture: CliEnrolledDaemonFixture | undefined;
  let foreground: Awaited<ReturnType<typeof startFixtureForegroundSession>> | undefined;
  let setup: {
    sessionId: string;
    cipher: Awaited<ReturnType<typeof readEncryptedSessionFixture>>;
    promptLogPath: string;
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
    const testDir = run.testDir('session-http-v2patch-emits-metadata-socket-update-active-opencode');
    const startedAt = new Date();
    const fakeBinDir = resolve(join(testDir, 'fake-bin'));
    await mkdir(fakeBinDir, { recursive: true });
    const fakeOpenCodePath = resolve(join(fakeBinDir, 'opencode'));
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
    const localSessionId = randomUUID();
    this.sessions.set(localSessionId, { modeId: "build" });
    return {
      sessionId: localSessionId,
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
  async setSessionMode() { return {}; }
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
      HAPPIER_E2E_PROMPT_LOG: promptLogPath,
      PATH: `${fakeBinDir}:${process.env.PATH ?? ''}`,
    };
    enrolledFixture = await startCliEnrolledDaemonFixture({
      testDir,
      accountName: 'opencode-active-patch',
      daemonEnv,
    });
    const { server, account } = enrolledFixture;
    foreground = await startFixtureForegroundSession({
      enrolled: enrolledFixture, testDir, args: ['opencode'],
    });
    const sessionId = await foreground.waitForSession(ENROLLED_DAEMON_SETUP_TIMEOUT_MS - (Date.now() - startedAt.getTime()));
    const cipher = await readEncryptedSessionFixture({
      baseUrl: server.baseUrl, auth: account.auth, sessionId, credentials: account.credentials,
    });
    setup = { sessionId, cipher, promptLogPath };

    writeTestManifestForServer({
      testDir,
      server,
      startedAt: startedAt.toISOString(),
      runId: run.runId,
      testName: 'session-http-v2patch-emits-metadata-socket-update-active-opencode',
      sessionIds: [sessionId],
      env: {},
    });

  }, ENROLLED_DAEMON_SETUP_TIMEOUT_MS);

  it('broadcasts the patched metadata ciphertext while OpenCode ACP is attached', async () => {
    if (!enrolledFixture) throw new Error('Enrolled CLI fixture did not start');
    const { server, account } = enrolledFixture;
    const { auth, credentials } = account;
    const { sessionId, cipher, promptLogPath } = setup;
    const serverBaseUrl = server.baseUrl;
    const baseline = await fetchSessionV2(serverBaseUrl, auth.token, sessionId);
    const baselineAgentStateVersion = baseline.agentStateVersion;
    const baselineSeq = baseline.seq;

    const socketOptions = { declareCurrentAccountStoredContentCompatibility: true };
    const userSocket = createUserScopedSocketCollector(server.baseUrl, auth.token, socketOptions);
    const sessionSocket = createSessionScopedSocketCollector(server.baseUrl, auth.token, sessionId, undefined, socketOptions);

    try {
      userSocket.connect();
      sessionSocket.connect();
      await waitFor(() => userSocket.isConnected() && sessionSocket.isConnected(), { timeoutMs: 20_000 });

      await waitFor(async () => {
        const snap = await fetchSessionV2(serverBaseUrl, auth.token, sessionId);
        return snap.active === true || (
          typeof snap.agentStateVersion === 'number' &&
          snap.agentStateVersion > baselineAgentStateVersion
        );
      }, { timeoutMs: 45_000 });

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

      await waitFor(async () => {
        const snap = await fetchSessionV2(serverBaseUrl, auth.token, sessionId);
        return snap.seq > baselineSeq;
      }, { timeoutMs: 60_000 });

      const accountEncryptionCurrentness = await fetchAccountEncryptionCurrentness({
        credentials, token: credentials.token, serverBaseUrl,
      });
      const before = await fetchSessionV2(serverBaseUrl, auth.token, sessionId);
      expect(before.metadataLayoutVersion).toBe(1);
      const override = { v: 1, updatedAt: 2000, modeId: 'plan' };
      let nextMetadata: Record<string, unknown> | undefined;
      const patch = await prepareSessionMetadataTuplePatchForTransaction({
        credentials, accountEncryptionCurrentness, rawSession: before,
        updater: metadata => (nextMetadata = { ...metadata, acpSessionModeOverrideV1: override }),
      });

      await patchSessionMetadataEnvelopeTupleV1({ baseUrl: serverBaseUrl, token: auth.token, sessionId, patch });

      // Correlate both events to our encrypted tuple while the CLI can publish its own updates.
      const userUpdate = () => findMetadataUpdateEventByValue(userSocket.getEvents(), sessionId, patch);
      const sessionUpdate = () => findMetadataUpdateEventByValue(sessionSocket.getEvents(), sessionId, patch);
      await waitFor(() => userUpdate() !== null && sessionUpdate() !== null, { timeoutMs: 30_000 });

      for (const event of [userUpdate(), sessionUpdate()]) {
        expect(event?.metadata).toBe(patch.sharedMetadata.ciphertext);
        expect(event?.ownerMetadata).toEqual(patch.ownerMetadata);
        const tuple = await readSessionMetadataEnvelopeTupleSnapshot({
          credentials, accountEncryptionCurrentness,
          rawSession: {
            ...before,
            metadata: String(event?.metadata),
            ownerMetadata: event?.ownerMetadata,
          },
        });
        expect(tuple.value.metadata).toEqual(nextMetadata);
      }

      expect((await account.readSessionMetadata(sessionId)).acpSessionModeOverrideV1).toEqual(override);
    } finally {
      userSocket.close();
      sessionSocket.close();
    }
  }, 180_000);
});
