import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import axios from 'axios';
import { afterEach, expect, it, vi } from 'vitest';

import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { openCodeModeMcpFixture } from '@/mcp/runtime/codeModeMcp.testkit';
import { createSessionDaemonAuthorityFixture } from '@/mcp/runtime/sessionDaemonAuthority.testkit';
import { SESSION_MCP_CONTEXT_FILE_ENV } from '@/mcp/runtime/sessionMcpLocalContext';
import { createCliActionExecutorHarness } from '@/session/actions/createCliActionExecutorHarness';
import {
  createAccountEncryptionCurrentnessFixture,
  createSessionListResponseFixture,
  createSessionRecordFixture,
} from '@/testkit/backends/sessionFixtures';
import { withTempDir } from '@/testkit/fs/tempDir';
import { captureStdout } from '@/testkit/logger/captureOutput';
import { handleActionsCommand } from './actions';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  process.exitCode = undefined;
});

it.each([
  { actionId: 'session.transcript.get', fields: { messageId: 'exact' }, flags: ['--message-id', 'exact'],
    response: { items: [{ id: 'exact', text: 'Selected message' }] } },
  { actionId: 'session.activity.get', fields: {}, flags: [], response: { sessionId: 'code-mode-session' } },
] as const)('uses the Action session field through Session MCP for $actionId', async ({ actionId, fields, flags, response }) => {
  await withTempDir('happier-session-mcp-read-', async directory => {
    const sessionId = 'code-mode-session';
    const homeUrl = 'https://code-mode.example.test';
    const credentials = { token: 'code-mode-fixture', encryption: null };
    const session = createSessionRecordFixture({ id: sessionId, encryptionMode: 'plain', metadata: '{}' });
    const { executor } = createCliActionExecutorHarness({
      token: credentials.token, credentials, sessionId, ctx: null, mode: 'plain', serverHttpBaseUrl: homeUrl,
    });
    const daemon = await createSessionDaemonAuthorityFixture({
      sessionId,
      execute: async (operation, signal) => {
        expect(operation).toMatchObject({ actionId, input: { sessionId, ...fields } });
        return await runWithServerHttpBaseUrl(homeUrl, () => executor.execute(actionId, operation.input, {
          surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' }, bypassApprovals: true, signal,
        }));
      },
    });
    let fixture: Awaited<ReturnType<typeof openCodeModeMcpFixture>> | undefined;
    try {
      fixture = await openCodeModeMcpFixture({ servers: [] });
      const contextPath = join(directory, 'context.json');
      await writeFile(contextPath, JSON.stringify(fixture.profile.sessionMcpContext), { mode: 0o600 });
      vi.stubEnv(SESSION_MCP_CONTEXT_FILE_ENV, contextPath);
      const home = vi.spyOn(axios, 'get').mockImplementation(async url => {
        const request = new URL(String(url));
        if (request.pathname === '/v1/account/encryption/currentness') {
          return { status: 200, data: createAccountEncryptionCurrentnessFixture() };
        }
        if (request.pathname === '/v2/sessions') return { status: 200, data: createSessionListResponseFixture([session]) };
        if (request.pathname === `/v2/sessions/${sessionId}`) return { status: 200, data: { session } };
        if (request.pathname === `/v1/sessions/${sessionId}/messages`) {
          expect(request.searchParams.get('messageId')).toBe('exact');
          return { status: 200, data: { hasMore: false, nextBeforeSeq: null, nextAfterSeq: null,
            messages: [{ id: 'exact', seq: 1, createdAt: 1, messageRole: 'user',
              content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'Selected message' } } } }] } };
        }
        throw new Error(`Unexpected Home read: ${request.pathname}`);
      });
      const readCredentialsFn = vi.fn(async () => null);
      const invoke = async (args: readonly string[]) => {
        const output = captureStdout();
        try {
          await handleActionsCommand(['invoke', actionId, ...args, '--json'], { readCredentialsFn });
          return JSON.parse(output.text());
        } finally { output.restore(); }
      };
      expect(await invoke(['--input-json', JSON.stringify({ sessionId, ...fields })])).toMatchObject({ ok: true, data: response });
      const reads = home.mock.calls.length;
      expect(await invoke(['--input-json', JSON.stringify({ sessionId, ...fields }), '--server-id', 'another-home']))
        .toMatchObject({ ok: false, error: { code: 'invalid_arguments', message: expect.stringContaining('--server-id') } });
      expect(home.mock.calls).toHaveLength(reads);
      expect(await invoke(['--session-id', sessionId, ...flags])).toMatchObject({ ok: true, data: response });
      expect(readCredentialsFn).not.toHaveBeenCalled();
    } finally {
      try { await fixture?.close(); } finally { await daemon.close(); }
    }
  });
});
