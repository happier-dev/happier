import { afterEach, expect, it, vi } from 'vitest';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { DaemonBrowserViewListResponseV1Schema } from '@happier-dev/protocol/browser/control/v1';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { captureStdoutJsonOutput } from '@/testkit/logger/captureOutput';
import { SESSION_MCP_CONTEXT_FILE_ENV } from '@/mcp/runtime/sessionMcpLocalContext';
import { handleActionsCommand } from './actions';

const priorExitCode = process.exitCode;
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  process.exitCode = priorExitCode;
});

it.each([
  { actionId: 'browser.view.list', input: { browserSessionId: 'browser-session' } },
  { actionId: 'browser.automation.status', input: { v: 1, automationRequestId: 'status-request',
    browserSessionId: 'browser-session', viewId: 'view', navigationGeneration: 1,
    requestedBy: 'agent', requesterRef: { kind: 'session', id: 'coding-session' },
    timeoutMs: 1_000, actionKind: 'getStatus' } },
  { actionId: 'browser.context.capturePage', input: { browserSessionId: 'browser-session', viewId: 'view' } },
] as const)('invokes $actionId through the CLI and preserves the daemon outcome', async ({ actionId, input }) => {
  vi.stubEnv(SESSION_MCP_CONTEXT_FILE_ENV, '');
  const parsedInput = getActionSpec(actionId).inputSchema.parse(input);
  const receipt = DaemonBrowserViewListResponseV1Schema.parse({ protocolVersion: 1, views: [] });
  const output = captureStdoutJsonOutput<unknown>();
  // The runtimeActionExecute port crosses into the browser daemon process.
  // Keep CLI parsing, surface admission and the Browser Action dispatcher real.
  const daemonRequests: unknown[] = [];
  const executor = createActionExecutor({
    ...createUnavailableActionTransportDeps(),
    runtimeActionExecute: async request => {
      daemonRequests.push({ actionId: request.actionId, input: request.input, surface: request.context.surface });
      return actionId === 'browser.view.list' ? receipt
        : { ok: false, errorCode: 'user_revoked', error: 'Browser control was withdrawn.' };
    },
  });
  await handleActionsCommand(['invoke', actionId, '--input-json', JSON.stringify(input), '--json'], {
    readCredentialsFn: async () => ({ token: 'browser-cli-fixture', encryption: null }),
    createExecutorFn: () => ({ ...executor, resolveSessionTarget: async () => {
      throw new Error('Browser identity must not resolve as a coding Session');
    } }),
  });
  expect(output.json(), output.chunks.join('')).toMatchObject(actionId === 'browser.view.list'
    ? { ok: true, kind: 'actions_invoke', data: receipt }
    : { ok: false, kind: 'actions_invoke', error: { code: 'user_revoked' } });
  expect(daemonRequests).toEqual([{ actionId, input: parsedInput, surface: 'cli' }]);
});

it('refuses competing Machine and Session selectors before dispatching a Browser HAR Action', async () => {
  vi.stubEnv(SESSION_MCP_CONTEXT_FILE_ENV, '');
  const output = captureStdoutJsonOutput<unknown>();
  const resolveSessionTarget = vi.fn(async () => ({ ok: true as const, sessionId: 'session' }));
  const execute = vi.fn(async () => ({ ok: true as const, result: { ok: true } }));
  await handleActionsCommand(['invoke', 'browser.har.record.start', '--machine-id', 'another-machine',
    '--session-id', 'session', '--input-json', JSON.stringify({
      browserSessionId: 'session', origins: ['https://example.test'],
    }), '--json'], {
    readCredentialsFn: async () => ({ token: 'browser-cli-fixture', encryption: null }),
    createExecutorFn: () => ({ execute, resolveSessionTarget }),
  });
  expect(output.json(), output.chunks.join('')).toMatchObject({ ok: false, error: { code: 'invalid_arguments' } });
  expect(execute).not.toHaveBeenCalled();
});

it('carries the exact Session target and caller context when starting HAR from the CLI', async () => {
  vi.stubEnv(SESSION_MCP_CONTEXT_FILE_ENV, '');
  const output = captureStdoutJsonOutput<unknown>();
  const input = { browserSessionId: 'session-exact', origins: ['https://example.test'] };
  const resolveSessionTarget = vi.fn(async () => ({ ok: true as const, sessionId: 'session-exact' }));
  const execute = vi.fn(async () => ({ ok: true as const, result: { ok: true } }));
  await handleActionsCommand(['invoke', 'browser.har.record.start', '--session-id', 'session-prefix',
    '--input-json', JSON.stringify(input), '--json'], {
    readCredentialsFn: async () => ({ token: 'browser-cli-fixture', encryption: null }),
    createExecutorFn: () => ({ execute, resolveSessionTarget }),
  });
  expect(output.json(), output.chunks.join('')).toMatchObject({ ok: true, data: { ok: true } });
  expect(resolveSessionTarget).toHaveBeenCalledWith('session-prefix');
  expect(execute).toHaveBeenCalledWith('browser.har.record.start', input, expect.objectContaining({
    defaultSessionId: 'session-exact',
    externalActionTarget: { kind: 'session', sessionId: 'session-exact' },
  }));
});
