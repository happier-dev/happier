import { createServer } from 'node:http';
import { afterEach, expect, it } from 'vitest';
import { configuration } from '@/configuration';
import { formatCliActionFailureText, normalizeActionExecuteResult } from '@/cli/commands/session/shared/normalizeActionExecuteResult';
import { deliverExternalActionRequest } from './externalActionExecutionAuthorization';
import { formatOfflineActionMachineMessage } from './machine/resolveCurrentAccountMachineTarget';
import { ACTION_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';

const originalBudget = configuration.sessionControlHttpTimeoutMs;
afterEach(() => Object.assign(configuration, { sessionControlHttpTimeoutMs: originalBudget }));

it.each([
  { receiverName: undefined, expected: 'The computer' },
  { receiverName: 'Office Linux', expected: 'Office Linux' },
])('explains a Home delivery refusal for an offline computer on another Action as $expected', async ({ receiverName, expected }) => {
  const envelope = { v: 1 as const, requestId: 'offline-action-receiver', input: {} };
  const diagnostic = { reason: 'machine_offline', requiredFact: 'machine_online', remedy: 'reconnect_machine' };
  const server = createServer((_request, response) => {
    response.writeHead(409, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify({ error: 'invalid_request', code: 'target_unavailable', requestId: envelope.requestId, diagnostic }));
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing test listener');
  try {
    const result = await deliverExternalActionRequest({
      actionId: ACTION_INVOKE_ACTION_ID_V1,
      serverHttpBaseUrl: `http://127.0.0.1:${address.port}`,
      headers: {}, body: envelope, envelope, isCurrent: async () => true,
      ...(receiverName ? { describeOfflineReceiver: async () => formatOfflineActionMachineMessage(receiverName) } : {}),
    });
    const failure = normalizeActionExecuteResult(result);
    expect(failure).toMatchObject({ ok: false, errorCode: 'target_unavailable', details: diagnostic });
    if (failure.ok) throw new Error('Expected the Home to refuse delivery');
    expect(formatCliActionFailureText(undefined, failure)).toContain(`${expected} isn’t answering. Try again once it’s back online.`);
  } finally {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

it('ends an issued contributed Action wait when Home closes the original response', async () => {
  let dispatches = 0;
  let received!: () => void;
  const dispatched = new Promise<void>(resolve => { received = resolve; });
  const server = createServer(() => { dispatches++; received(); });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing test listener');
  const envelope = { v: 1 as const, requestId: 'contributed-action-home-restart', input: {} };
  try {
    const pending = deliverExternalActionRequest({ actionId: ACTION_INVOKE_ACTION_ID_V1,
      serverHttpBaseUrl: `http://127.0.0.1:${address.port}`, headers: {}, body: envelope, envelope,
      isCurrent: async () => true });
    await dispatched;
    server.closeAllConnections();
    await expect(pending).resolves.toMatchObject({ ok: false, errorCode: 'outcome_unknown' });
    expect(dispatches).toBe(1);
  } finally {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

it.each(['silent', 'streaming'] as const)('settles a %s Saved Secret response at the existing CLI HTTP deadline without replaying', async mode => {
  Object.assign(configuration, { sessionControlHttpTimeoutMs: 1_000 });
  let requests = 0;
  const intervals: ReturnType<typeof setInterval>[] = [];
  const server = createServer((_request, response) => {
    requests++;
    if (mode === 'streaming') {
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.write(' ');
      intervals.push(setInterval(() => response.write(' '), 100));
    }
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing test listener');
  const caller = new AbortController();
  const envelope = { v: 1 as const, requestId: 'secret-create-timeout',
    target: { kind: 'machine' as const, machineId: 'fixture-machine' }, input: {} };
  let observation: ReturnType<typeof setTimeout> | undefined;
  const pending = deliverExternalActionRequest({ actionId: 'secrets.create',
    serverHttpBaseUrl: `http://127.0.0.1:${address.port}`, headers: {}, body: envelope, envelope,
    signal: caller.signal, isCurrent: async () => true });
  try {
    const result = await Promise.race([pending, new Promise<'still_pending'>(resolve => {
      observation = setTimeout(() => resolve('still_pending'), 1_700);
    })]);
    expect(result).toMatchObject({ ok: false, errorCode: 'outcome_unknown',
      details: { category: 'transport_timeout' } });
    expect(requests).toBe(1);
    expect(caller.signal.aborted).toBe(false);
  } finally {
    if (observation) clearTimeout(observation);
    caller.abort();
    await pending;
    for (const interval of intervals) clearInterval(interval);
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

it.each([
  { actionId: 'secrets.create', delay: 800 },
  { actionId: 'workflow.run.start', delay: 1_200 },
])('preserves a successful $actionId response after $delay ms', async ({ actionId, delay }) => {
  Object.assign(configuration, { sessionControlHttpTimeoutMs: 1_000 });
  const envelope = { v: 1 as const, requestId: 'successful-delivery', input: {} };
  let completion: ReturnType<typeof setTimeout> | undefined;
  const server = createServer((_request, response) => {
    completion = setTimeout(() => {
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify({ v: 1, actionId, requestId: envelope.requestId,
        execution: { ok: true, result: { delivered: true } } }));
    }, delay);
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing test listener');
  try {
    const result = await deliverExternalActionRequest({ actionId,
      serverHttpBaseUrl: `http://127.0.0.1:${address.port}`, headers: {}, body: envelope, envelope,
      isCurrent: async () => true });
    expect(result).toEqual({ ok: true, result: { delivered: true } });
  } finally {
    if (completion) clearTimeout(completion);
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

it('preserves caller cancellation without reporting the delivery deadline', async () => {
  Object.assign(configuration, { sessionControlHttpTimeoutMs: 1_000 });
  const caller = new AbortController();
  const server = createServer(() => caller.abort());
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing test listener');
  const envelope = { v: 1 as const, requestId: 'cancelled-delivery', input: {} };
  try {
    const result = await deliverExternalActionRequest({ actionId: 'secrets.create',
      serverHttpBaseUrl: `http://127.0.0.1:${address.port}`, headers: {}, body: envelope, envelope,
      signal: caller.signal, isCurrent: async () => true });
    expect(result).toEqual({ ok: false, errorCode: 'outcome_unknown', error: 'outcome_unknown' });
  } finally {
    caller.abort();
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

it.each([
  { status: 431, body: '', expectedCode: 'request_headers_too_large' },
  { status: 524, body: '<html>Cloudflare 524 Origin Timeout</html>', expectedCode: 'outcome_unknown' },
  { status: 504, body: '<html>504 Gateway Time-out</html>', expectedCode: 'outcome_unknown' },
  { status: 502, body: '', expectedCode: 'outcome_unknown' },
  { status: 502, body: 'malformed-response', expectedCode: 'project_transport_unavailable' },
  { status: 503, body: '', expectedCode: 'project_transport_unavailable' },
] as const)('preserves httpStatus and typed cause on unrecognized HTTP $status ($expectedCode)', async ({ status, body, expectedCode }) => {
  const server = createServer((_request, response) => {
    response.writeHead(status, { 'Content-Type': 'text/html' });
    response.end(body);
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing test listener');
  const envelope = { v: 1 as const, requestId: `http-${status}`, input: {} };
  try {
    const result = await deliverExternalActionRequest({ actionId: 'session.spawn_new',
      serverHttpBaseUrl: `http://127.0.0.1:${address.port}`, headers: {}, body: envelope, envelope,
      isCurrent: async () => true });
    expect(result).toEqual({
      ok: false,
      errorCode: expectedCode,
      error: expectedCode,
      failureCause: {
        phase: 'dispatch.delivery',
        errorClass: 'HttpStatusError',
        errorCode: expectedCode,
        httpStatus: status,
      },
    });
  } finally {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});
