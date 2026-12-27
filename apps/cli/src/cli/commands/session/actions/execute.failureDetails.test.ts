import { createServer } from 'node:http';
import { expect, it, vi } from 'vitest';
import { projectActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { withConfiguredDaemonTestHome } from '@/daemon/testkit/fakeDaemonLifecycle.testkit';
import { captureStdout } from '@/testkit/logger/captureOutput';
import * as persistence from '@/persistence';
import { handleSessionCliCommand } from '../index';
import { formatSessionCommandError } from '../sessionCommandErrorPresentation';

it.each([true, false])('preserves refused Action diagnostics when supplied: %s', async (withCause) => {
  const failureCause = { phase: 'execution_authorization', errorClass: 'Error',
    errorCode: 'custodian_only', httpStatus: 409, nativeErrorReason: 'machine_admission_refused' } as const;
  const requestId = '5a562b47-3f68-497b-bd73-3a8799f71125';
  const ownerMessage = 'Wait for the selected machine to reconnect before resuming the request.';
  const details = { accepted: true, spawnNonce: 'recorded-spawn' };
  const failure = projectActionExecuteFailure({ ok: false, errorCode: 'target_unavailable',
    error: withCause ? ownerMessage : 'target_unavailable',
    ...(withCause ? { failureCause, requestId, effectAttempted: false, details } : {}) });
  // Only Home HTTP is replaced; parsing, credential transport and CLI presentation stay real.
  const server = createServer(async (request, response) => {
    let body = '';
    for await (const chunk of request) body += String(chunk);
    const input = JSON.parse(body) as { requestId: string };
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ v: 1, actionId: 'session.status.get', requestId: input.requestId, execution: failure }));
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Expected fixture Home');
  const url = `http://127.0.0.1:${address.port}`;
  const previousExitCode = process.exitCode;
  try {
    await withConfiguredDaemonTestHome({ prefix: 'actions-execute-cause-', env: {
      HAPPIER_SERVER_URL: url, HAPPIER_WEBAPP_URL: url,
    } }, async () => {
      const deps = { readCredentialsFn: async () => ({
        token: 'hap_v1_11111111-1111-4111-8111-111111111111_' + 'A'.repeat(43),
        encryption: null, credentialProvenance: 'api_token' as const,
      }) };
      const argv = ['actions', 'execute', 'cmwt2olu5025agbmcwgbp5g3a', 'session.status.get', '--action-request-id', requestId];
      const stdout = captureStdout();
      const stderr = vi.spyOn(console, 'error').mockImplementation(() => {});
      const stderrText = () => stderr.mock.calls.flat().join('\n');
      const signIn = vi.spyOn(persistence, 'readStoredCredentials').mockImplementation(deps.readCredentialsFn);
      const exit = vi.spyOn(process, 'exit').mockImplementation(code => {
        expect(code).toBe(1);
        throw new Error('CLI exited');
      });
      const dispatch = (...flags: string[]) => {
        const args = ['session', ...argv, ...flags];
        return handleSessionCliCommand({ args, rawArgv: args, terminalRuntime: null });
      };
      try {
        await dispatch('--json');
        const envelope = JSON.parse(stdout.text());
        expect(envelope).toMatchObject({ ok: false, kind: 'session_actions_execute', error: {
          code: 'target_unavailable', message: withCause ? ownerMessage : 'target_unavailable', requestId,
          ...(withCause ? { failureCause, effectAttempted: false, details, actionRequestId: requestId } : {}),
        } });
        expect(stderrText()).toBe('');
        if (!withCause) expect(envelope.error).not.toHaveProperty('failureCause');
        await expect(dispatch()).rejects.toThrow('CLI exited');
        if (withCause) {
          for (const diagnostic of [ownerMessage, failureCause.phase, failureCause.errorCode, 'HTTP 409',
            failureCause.nativeErrorReason, 'No effect attempted',
            `Retry with --action-request-id ${requestId} --resume-action-request.`]) {
            expect(stderrText()).toContain(diagnostic);
          }
        } else {
          expect(stderrText()).toContain(`requestId: ${requestId}`);
        }
      } finally { exit.mockRestore(); signIn.mockRestore(); stderr.mockRestore(); stdout.restore(); }
    });
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    process.exitCode = previousExitCode;
  }
});

it('gives a connection hint for a bare unavailable target', () => {
  expect(formatSessionCommandError(new Error('target_unavailable')))
    .toContain('Check its connection and try again.');
});
