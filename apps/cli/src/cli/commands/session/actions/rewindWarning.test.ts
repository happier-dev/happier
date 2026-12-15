import { createServer } from 'node:http';
import { afterEach, expect, it, vi } from 'vitest';
import { SessionRollbackRpcResultSchema } from '@happier-dev/protocol/sessions/rollback';
import { withConfiguredDaemonTestHome } from '@/daemon/testkit/fakeDaemonLifecycle.testkit';
import { captureStderr, captureStdout } from '@/testkit/logger/captureOutput';
import { handleActionsCommand } from '../../actions';
import { cmdSessionActionsExecute } from './execute';

const SESSION_ID = 'cmwt2olu5025agbmcwgbp5g3a';
const REWOUND = SessionRollbackRpcResultSchema.parse({ ok: true, target: { type: 'latest_turn' } });
// The daemon's answer when the Agent went back but the transcript range could not be published.
const UNRECORDED = SessionRollbackRpcResultSchema.parse({ ...REWOUND,
  rangePublicationFailure: { code: 'session_rollback_range_not_recorded' } });
const credentials = {
  token: 'hap_v1_11111111-1111-4111-8111-111111111111_' + 'A'.repeat(43),
  encryption: null, credentialProvenance: 'api_token' as const,
};

afterEach(() => { process.exitCode = undefined; });

async function readOutput(run: () => Promise<void>) {
  const stdout = captureStdout();
  const stderr = captureStderr();
  // Vitest intercepts console methods before they reach the streams; keep each on the stream a person sees.
  const line = (chunks: string[]) => (...args: unknown[]) => { chunks.push(`${args.map(String).join(' ')}\n`); };
  const consoles = [vi.spyOn(console, 'log').mockImplementation(line(stdout.chunks)),
    vi.spyOn(console, 'warn').mockImplementation(line(stderr.chunks)),
    vi.spyOn(console, 'error').mockImplementation(line(stderr.chunks))];
  try {
    await run();
    return { stdout: stdout.text(), stderr: stderr.text() };
  } finally {
    for (const spy of consoles) spy.mockRestore();
    stderr.restore(); stdout.restore();
  }
}

async function executeThroughHome(result: unknown, flags: readonly string[]) {
  let rewinds = 0;
  // Only Home HTTP is replaced; parsing, credential transport and CLI presentation stay real.
  const server = createServer(async (request, response) => {
    let body = '';
    for await (const chunk of request) body += String(chunk);
    rewinds += 1;
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ v: 1, actionId: 'session.rollback',
      requestId: (JSON.parse(body) as { requestId: string }).requestId, execution: { ok: true, result } }));
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Expected fixture Home');
  const url = `http://127.0.0.1:${address.port}`;
  try {
    return await withConfiguredDaemonTestHome({ prefix: 'rewind-warning-', env: {
      HAPPIER_SERVER_URL: url, HAPPIER_WEBAPP_URL: url,
    } }, async () => ({ ...await readOutput(() => cmdSessionActionsExecute(
      ['actions', 'execute', SESSION_ID, 'session.rollback', ...flags], { readCredentialsFn: async () => credentials })), rewinds }));
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
}

async function invokeAction(actionId: string, input: unknown, result: unknown, flags: readonly string[]) {
  let rewinds = 0;
  const output = await readOutput(() => handleActionsCommand(
    ['invoke', actionId, '--input-json', JSON.stringify(input), ...flags], {
      readCredentialsFn: async () => credentials,
      createExecutorFn: () => ({
        execute: async () => { rewinds += 1; return { ok: true, result }; },
        resolveSessionTarget: async () => ({ ok: true, sessionId: SESSION_ID }),
      }),
    }));
  return { ...output, rewinds };
}

const decision = (result: unknown) => ({ ok: true, status: 'executed', execution: { executedAtMs: 1, ok: true, result } });
const routes = [
  { name: 'session actions execute', wrap: (result: unknown) => result, run: executeThroughHome,
    readJson: (envelope: { data: { result: unknown } }) => envelope.data.result },
  { name: 'actions invoke', wrap: (result: unknown) => result,
    run: (result: unknown, flags: readonly string[]) => invokeAction('session.rollback', { sessionId: SESSION_ID }, result, flags),
    readJson: (envelope: { data: unknown }) => envelope.data },
  { name: 'an approval decision', wrap: decision,
    run: (result: unknown, flags: readonly string[]) => invokeAction('approval.request.decide',
      { artifactId: 'held-rewind', decision: 'approve' }, result, flags),
    readJson: (envelope: { data: unknown }) => envelope.data },
];

it.each(routes)('tells a person when $name rewound without recording the range', async ({ wrap, run, readJson }) => {
  const human = await run(wrap(UNRECORDED), []);
  expect(human.stderr).toContain('session_rollback_range_not_recorded');
  expect(human.stderr.trim().split('\n')).toHaveLength(1);
  expect(human.stdout).toContain('"rangePublicationFailure"');
  expect(human.rewinds).toBe(1);
  expect(process.exitCode).toBeUndefined();

  const json = await run(wrap(UNRECORDED), ['--json']);
  expect(readJson(JSON.parse(json.stdout))).toEqual(wrap(UNRECORDED));
  expect(json.stderr).toBe('');

  expect((await run(wrap(REWOUND), [])).stderr).toBe('');
});
