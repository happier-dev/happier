import { afterEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';

import { createRunDirs } from '../../src/testkit/runDir';
import { fetchMessagesSince, fetchSessionV2 } from '../../src/testkit/sessions';
import { decryptLegacyBase64Normalized } from '../../src/testkit/decryptLegacyBase64Normalized';
import { encryptLegacyBase64 } from '../../src/testkit/messageCrypto';
import { waitFor } from '../../src/testkit/timing';
import { enqueuePendingQueueV2, listPendingQueueV2 } from '../../src/testkit/pendingQueueV2';
import {
  fakeCodexReconnectTurn,
  readFakeCodexAppServerRequestLog,
  startCodexAppServerRemoteHarness,
  type StartedCodexAppServerRemoteHarness,
} from '../../src/testkit/codexAppServerRemoteHarness';

const run = createRunDirs({ runLabel: 'core' });

describe('core e2e: Codex app-server remote smoke', () => {
  let harness: StartedCodexAppServerRemoteHarness | null = null;

  afterEach(async () => {
    await harness?.stop().catch(() => {});
    harness = null;
  });

  it('materializes a queued prompt, a Codex reconnect notice, and the recovered reply in the transcript', async () => {
    const testDir = run.testDir('codex-app-server-remote-smoke');
    harness = await startCodexAppServerRemoteHarness({
      testDir,
      runId: run.runId,
      testName: 'codex-app-server-remote-smoke',
      cliEnvOverrides: {
        HAPPIER_SESSION_AUTOSTART_DAEMON: '0',
        HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT: '0',
      },
    });
    const { auth, requestLogPath, secret, serverBaseUrl, sessionId } = harness;

    const baselineSeq = harness.readySession.seq ?? 0;

    const localId = `pending-${randomUUID()}`;
    const userText = fakeCodexReconnectTurn.prompt;
    const enqueue = await enqueuePendingQueueV2({
      baseUrl: serverBaseUrl,
      token: auth.token,
      sessionId,
      localId,
      ciphertext: encryptLegacyBase64(
        {
          role: 'user',
          content: { type: 'text', text: userText },
          localId,
          meta: { source: 'ui', sentFrom: 'e2e' },
        },
        secret,
      ),
      timeoutMs: 20_000,
    });
    expect(enqueue.status).toBe(200);

    await waitFor(async () => {
      const pending = await listPendingQueueV2({
        baseUrl: serverBaseUrl,
        token: auth.token,
        sessionId,
        timeoutMs: 20_000,
      });
      return pending.status === 200
        && Array.isArray(pending.data?.pending)
        && pending.data.pending.every((row) => row.localId !== localId);
    }, { timeoutMs: 45_000, context: 'codex app-server remote drains queued prompt' });

    await waitFor(async () => {
      const transcriptRows = await fetchMessagesSince({
        baseUrl: serverBaseUrl,
        token: auth.token,
        sessionId,
        afterSeq: baselineSeq,
      });
      const localRow = transcriptRows.find((row) => row.localId === localId) ?? null;
      expect(localRow && decryptLegacyBase64Normalized(localRow.content.c, secret), 'materialized user prompt').toMatchObject({
        role: 'user',
        content: { type: 'text', text: userText },
      });
      const transcript = transcriptRows.map((row) => decryptLegacyBase64Normalized(row.content.c, secret) as {
        role?: string;
        content?: { type?: string; data?: { type?: string; message?: string } };
      } | null);
      const retryIndex = transcript.findIndex((record) => record?.role === 'agent'
        && record.content?.type === 'event'
        && record.content.data?.type === 'message'
        && record.content.data.message?.includes('Reconnecting... 2/5')
        && record.content.data.message.includes('idle timeout waiting for websocket'));
      expect(retryIndex, 'Codex reconnect notice').toBeGreaterThanOrEqual(0);
      expect(transcript.slice(retryIndex + 1), 'assistant reply follows the reconnect notice').toContainEqual(
        expect.objectContaining({
          role: 'agent',
          content: expect.objectContaining({
            type: 'acp',
            data: expect.objectContaining({ type: 'message', message: fakeCodexReconnectTurn.reply }),
          }),
        }),
      );
      const snap = await fetchSessionV2(serverBaseUrl, auth.token, sessionId);
      expect(snap, 'recovered session turn').toMatchObject({ latestTurnStatus: 'completed', lastRuntimeIssue: null });
      return true;
    }, { timeoutMs: 45_000, context: 'codex app-server remote transcript shows the reconnect notice before the recovered reply' });

    const requests = await readFakeCodexAppServerRequestLog(requestLogPath);
    expect(requests).toEqual(expect.arrayContaining([
      expect.objectContaining({ method: 'thread/start' }),
      expect.objectContaining({
        method: 'turn/start',
        params: expect.objectContaining({
          threadId: expect.any(String),
          input: expect.arrayContaining([
            expect.objectContaining({
              type: 'text',
              text: expect.stringContaining(userText),
            }),
          ]),
        }),
      }),
    ]));
    expect(requests.some((entry) => entry.method === 'collaborationMode/list')).toBe(true);
    expect(requests.some((entry) => entry.method === 'model/list')).toBe(true);
  }, 240_000);
});
