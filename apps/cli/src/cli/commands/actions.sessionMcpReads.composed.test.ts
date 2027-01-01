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
import { handleSessionCommand } from './session/handleSessionCommand';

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

it.each([
  ['plain', 'actions'], ['e2ee', 'actions'], ['plain', 'providers'], ['e2ee', 'providers'],
] as const)('guides a guest enabling a Provider from a restricted %s Session using %s', async (mode, command) => {
  await withTempDir('happier-session-mcp-provider-', async directory => {
    const { readRestrictedRequesterAccountRefusalV1 } = await import('@happier-dev/protocol/auth/restrictedMachineCredentialScope');
    const operations: string[] = [];
    const daemon = await createSessionDaemonAuthorityFixture({
      sessionId: 'code-mode-session',
      execute: async operation => {
        operations.push(operation.actionId);
        return readRestrictedRequesterAccountRefusalV1({ accountEncryptionMode: mode, restrictedTarget: true }, 'account_credentials')!;
      },
    });
    let fixture: Awaited<ReturnType<typeof openCodeModeMcpFixture>> | undefined;
    try {
      fixture = await openCodeModeMcpFixture({ servers: [] });
      const contextPath = join(directory, 'context.json');
      await writeFile(contextPath, JSON.stringify(fixture.profile.sessionMcpContext), { mode: 0o600 });
      vi.stubEnv(SESSION_MCP_CONTEXT_FILE_ENV, contextPath);
      const readCredentialsFn = vi.fn(async () => null);
      const output = captureStdout();
      try {
        const input = { action: 'setEnabled', scope: 'machine', connectionId: 'pc_saved', enabled: true };
        if (command === 'providers') {
          const { handleProvidersCliCommand } = await import('@/cli/commands/providers');
          const argv = ['providers', 'enable', 'pc_saved', '--machine', 'fixture-machine', '--json'];
          await handleProvidersCliCommand({ args: argv, rawArgv: argv, terminalRuntime: null }, async () => {
            throw new Error('The restricted Session must use its own Action transport');
          });
          expect(operations).toEqual(['providers.connections.describe']);
        } else {
          await handleActionsCommand(['invoke', 'providers.connections.enabled.set', '--machine-id', 'fixture-machine',
            '--input-json', JSON.stringify(input), '--json'], { readCredentialsFn });
          expect(operations).toEqual(['providers.connections.enabled.set']);
          expect(readCredentialsFn).not.toHaveBeenCalled();
        }
        expect(JSON.parse(output.text())).toMatchObject({ ok: false, error: {
          code: 'requester_account_material_unavailable',
          ...(command === 'actions' ? { failureCause: { nativeErrorReason: 'session_runs_without_requester_sign_in' } } : {}),
          message: expect.stringMatching(/Settings > Providers.*your own computer/),
        } });
      } finally { output.restore(); }
    } finally {
      try { await fixture?.close(); } finally { await daemon.close(); }
    }
  });
});

it('creates and reads a child through the inherited Session connection without signing in', async () => {
  await withTempDir('happier-session-mcp-child-', async directory => {
    const childId = 'guest-child';
    const localId = 'saved-first-input';
    const firstInput = { status: 'accepted' as const, localId };
    const seen: string[] = [];
    const daemon = await createSessionDaemonAuthorityFixture({
      sessionId: 'code-mode-session',
      execute: async operation => {
        seen.push(operation.actionId);
        switch (operation.actionId) {
          case 'session.spawn_new':
            expect(operation.input).toMatchObject({
              directory: { kind: 'path', path: directory },
              initialInput: { text: 'Child prompt' },
            });
            return { ok: true, result: { type: 'success', sessionId: childId, disposition: 'created',
              executionTarget: { serverId: 'code-mode-home', machineId: 'fixture-machine' },
              organizationPlacement: { sectionId: null, tagIds: [] }, initialInput: firstInput } };
          case 'session.input.result.get':
            expect(operation.input).toMatchObject({ sessionId: childId, localId, timeoutSeconds: 30 });
            return { ok: true, result: { ok: true, sessionId: childId, localId, result: { kind: 'final_text', text: 'Child answer' } } };
          case 'session.transcript.get':
            expect(operation.input).toMatchObject({ sessionId: childId });
            return { ok: true, result: { sessionId: childId, items: [{ id: 'answer', kind: 'text', role: 'assistant', text: 'Child answer' }] } };
          default:
            throw new Error(`Unexpected Action: ${operation.actionId}`);
        }
      },
    });
    let fixture: Awaited<ReturnType<typeof openCodeModeMcpFixture>> | undefined;
    try {
      fixture = await openCodeModeMcpFixture({ servers: [] });
      const contextPath = join(directory, 'context.json');
      await writeFile(contextPath, JSON.stringify(fixture.profile.sessionMcpContext), { mode: 0o600 });
      vi.stubEnv(SESSION_MCP_CONTEXT_FILE_ENV, contextPath);
      const readCredentialsFn = vi.fn(async () => null);
      const invoke = async (args: string[]) => {
        process.exitCode = undefined;
        const output = captureStdout();
        try {
          await handleSessionCommand([...args, '--json'], { readCredentialsFn });
          return JSON.parse(output.text());
        } finally { output.restore(); }
      };
      expect(await invoke(['create', '--path', directory, '--agent', 'opencode',
        '--prompt', 'Child prompt', '--wait', '--timeout', '30'])).toEqual({
        v: 1, ok: true, kind: 'session_create', data: {
          created: true,
          session: { id: childId },
          initialInput: firstInput,
          initialTurn: { kind: 'final_text', text: 'Child answer' },
        },
      });
      expect(await invoke(['history', childId])).toMatchObject({
        ok: true, kind: 'session_history', data: { sessionId: childId, messages: [expect.objectContaining({ text: 'Child answer' })] },
      });
      expect(await invoke(['history', childId, '--machine-id', 'another-computer'])).toMatchObject({
        ok: false, error: { code: 'invalid_arguments', message: expect.stringContaining('--machine-id') },
      });
      expect(seen).toEqual(['session.spawn_new', 'session.input.result.get', 'session.transcript.get']);
      expect(readCredentialsFn).not.toHaveBeenCalled();
    } finally {
      try { await fixture?.close(); } finally { await daemon.close(); }
    }
  });
});
