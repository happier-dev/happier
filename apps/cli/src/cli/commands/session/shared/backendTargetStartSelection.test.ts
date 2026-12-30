import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { ACCOUNT_API_TOKEN_SELF_HTTP_PATH_V1 } from '@happier-dev/protocol/auth/accountApiTokens';
import { expect, it } from 'vitest';

import { withConfiguredDaemonTestHome } from '@/daemon/testkit/fakeDaemonLifecycle.testkit';
import { captureConsoleJsonOutput } from '@/testkit/logger/captureOutput';
import { handleSessionCommand } from '../handleSessionCommand';

it.each([
  ['delegate', 'subagents.delegate.start'],
  ['plan', 'subagents.plan.start'],
  ['voice-agent', 'voice_agent.start'],
] as const)('resolves exact and friendly backend selections before %s dispatch', async (command, actionId) => {
  const sessionId = 'c123456789012345678901234';
  const available = 'agent:happier.agent.custom-acp/custom-acp:definition:available';
  const unavailable = 'agent:happier.agent.custom-acp/custom-acp:definition:removed';
  const starts: unknown[] = [];
  const server = createServer(async (request, response) => {
    if (request.method === 'GET' && request.url === ACCOUNT_API_TOKEN_SELF_HTTP_PATH_V1) {
      response.writeHead(404).end();
      return;
    }
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk);
    const { requestId, input } = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    const isOptionsRequest = request.url === '/v1/actions/action.options.resolve';
    if (!isOptionsRequest) starts.push(input.backendTargetKeys);
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({
      v: 1, actionId: isOptionsRequest ? 'action.options.resolve' : actionId, requestId,
      execution: {
        ok: true,
        result: isOptionsRequest ? {
          actionId, fieldPath: 'backendTargetKeys', optionsSourceId: 'execution.backends.enabled',
          options: [{ value: available, label: 'Available Agent' }],
        } : { sessionId, results: [{ key: available, ok: true, result: { runId: 'run-1' } }] },
      },
    }));
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const previousExitCode = process.exitCode;
  try {
    await withConfiguredDaemonTestHome({ prefix: 'start-target-selection-',
      env: { HAPPIER_SERVER_URL: url, HAPPIER_WEBAPP_URL: url } }, async () => {
      const output = captureConsoleJsonOutput();
      try {
        const start = async (selector: string) => {
          await handleSessionCommand([command, 'start', sessionId, '--machine-id', 'machine-a',
            '--backends', selector, '--instructions', 'Inspect the project.', '--json'], {
            readCredentialsFn: async () => ({
              token: 'hap_v1_11111111-1111-4111-8111-111111111111_' + 'A'.repeat(43),
              encryption: null,
              credentialProvenance: 'api_token',
            }),
          });
          return output.json();
        };

        expect(await start('available agent')).toMatchObject({ ok: true });
        expect(await start(available)).toMatchObject({ ok: true });
        expect.soft(await start('acpBackend:available')).toMatchObject({ ok: true });
        expect.soft(await start(`${available},${unavailable}`)).toMatchObject({
          ok: false, error: { code: 'invalid_arguments', message: expect.stringContaining(unavailable) },
        });
        expect(starts).toEqual([[available], [available], [available]]);
      } finally {
        output.restore();
      }
    });
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    process.exitCode = previousExitCode;
  }
});
