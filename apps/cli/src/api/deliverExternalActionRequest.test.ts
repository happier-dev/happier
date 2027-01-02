import { createServer } from 'node:http';
import { afterEach, expect, it } from 'vitest';
import { configuration } from '@/configuration';
import { formatCliActionFailureText, normalizeActionExecuteResult } from '@/cli/commands/session/shared/normalizeActionExecuteResult';
import { deliverExternalActionRequest } from './externalActionExecutionAuthorization';
import { formatOfflineActionMachineMessage } from './machine/formatOfflineActionMachineMessage';
import { ACTION_INVOKE_ACTION_ID_V1, EXECUTION_RUN_GET_ACTION_ID_V1, type ActionId } from '@happier-dev/protocol/actions/actionIds';
import { EXTERNAL_ACTION_ENVELOPE_ADMISSION_PHASE_V1, type ActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionFailureCauseV1';
import type { ExternalActionHttpError } from '@happier-dev/protocol/actions/externalActionHttpError';
import { settleActionOutput } from '@happier-dev/protocol/actions/actionExecutor';
import { projectExternalActionMachineRuntimeDemandV1 } from '@happier-dev/protocol/actions/actionSpecs';
import {
  createExternalActionDaemonDispatchResponse, parseExternalActionDaemonDispatchResult,
  prepareExternalActionResponseEnvelopeV1,
} from '@happier-dev/protocol/actions/externalActionApi';
import { prepareExternalActionResponseV2, sealExternalActionRequestV2 } from '@happier-dev/protocol/actions/externalActionEncryption';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';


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

it('retains the Home Run refusal and its diagnostic through added reply fields', async () => {
  const envelope = { v: 1 as const, requestId: 'run-wait', input: {} };
  const failureCause = { phase: EXTERNAL_ACTION_ENVELOPE_ADMISSION_PHASE_V1, errorClass: 'Error',
    errorCode: 'invalid_encrypted_envelope', httpStatus: null } satisfies ActionFailureCauseV1;
  const refusal = { error: 'invalid_request', code: 'invalid_encrypted_envelope',
    requestId: envelope.requestId, failureCause: { ...failureCause, zzNewField: true }, zzNewField: true };
  let body: unknown = refusal;
  const server = createServer((_request, response) => {
    response.writeHead(400, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify(body));
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing test listener');
  const deliver = () => deliverExternalActionRequest({ actionId: EXECUTION_RUN_GET_ACTION_ID_V1,
    serverHttpBaseUrl: `http://127.0.0.1:${address.port}`, headers: {}, body: envelope, envelope,
    isCurrent: async () => true });
  try {
    expect.soft(await deliver()).toEqual({ ok: false, errorCode: refusal.code, error: refusal.code,
      requestId: envelope.requestId, failureCause });
    body = { ...refusal, requestId: 'another-run-wait' };
    expect.soft(await deliver()).toMatchObject({ ok: false, errorCode: 'invalid_action_output' });
    body = { ...refusal, code: 'unknown_refusal' };
    expect.soft(await deliver()).toMatchObject({ ok: false, errorCode: 'project_transport_unavailable' });
    const otherRefusals = [
      { error: 'invalid_request', code: 'action_outcome_unknown', diagnostic: { reason: 'managed_wake_unconfirmed' } },
      { error: 'invalid_request', code: 'machine_reach_denied', details: { rule: { kind: 'own_machine' } } },
      { error: 'invalid_request', code: 'target_not_local', phase: 'target_installation' },
      { error: 'invalid_request', code: 'target_unavailable',
        diagnostic: { reason: 'machine_offline', requiredFact: 'machine_online', remedy: 'reconnect_machine' } },
      { error: 'invalid_token', authorizationRefusal: 'principal' },
      { error: 'credential_scope_denied',
        diagnostic: { admissionStage: 'daemon_rpc', errorCode: 'RPC_FORBIDDEN', failureCause } },
      { error: 'present_user_required' },
    ] satisfies ExternalActionHttpError[];
    for (const exact of otherRefusals) {
      body = exact;
      const expected = await deliver();
      expect.soft(expected, JSON.stringify(exact)).toMatchObject({
        ok: false, errorCode: 'code' in exact ? exact.code : exact.error,
      });
      body = { ...exact, zzNewField: true };
      expect.soft(await deliver(), JSON.stringify(exact)).toEqual(expected);
    }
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

const spawnedSession = {
  type: 'success', disposition: 'created', sessionId: 'session-1',
  executionTarget: { serverId: 'srv_test', machineId: 'machine-1' },
  organizationPlacement: { sectionId: 'section-1', tagIds: [] },
  initialInput: { status: 'notRequested' },
};
const runSelection = { source: 'inherited' };
const runStarted = { runId: 'run-1', callId: 'call-1', sidechainId: 'sidechain-1', resolvedSelection: runSelection };
const runState = {
  ...runStarted, intent: 'task', backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
  permissionMode: 'read_only', retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response',
  status: 'running', startedAtMs: 1,
};
const sentMessage = { status: 'accepted', localId: 'input-1' };
const stoppedSession = { sessionId: 'session-1', stopped: true };
const routedAnswers: ReadonlyArray<{
  actionId: ActionId; current: object; newer: object; expected?: object; case: string;
}> = [
  { actionId: 'session.spawn_new', case: 'started Session', current: spawnedSession,
    newer: { ...spawnedSession, newerField: 'newer computer' }, expected: spawnedSession },
  { actionId: 'session.spawn_new', case: 'additive execution target field', current: spawnedSession,
    newer: { ...spawnedSession, executionTarget: { ...spawnedSession.executionTarget, newerIdentity: 'different' } },
    expected: spawnedSession },
  { actionId: 'session.spawn_new', case: 'invalid execution target identity value', current: spawnedSession,
    newer: { ...spawnedSession, executionTarget: { ...spawnedSession.executionTarget, machineId: 123 } } },
  { actionId: 'execution.run.start', case: 'started Run', current: runStarted,
    newer: { ...runStarted, resolvedSelection: { ...runSelection, newerField: true } }, expected: runStarted },
  { actionId: 'session.message.send', case: 'accepted input', current: sentMessage,
    newer: { ...sentMessage, newerField: true }, expected: sentMessage },
  { actionId: 'session.stop', case: 'open Stop receipt', current: stoppedSession,
    newer: { ...stoppedSession, newerField: true }, expected: { ...stoppedSession, newerField: true } },
  { actionId: 'execution.run.get', case: 'running Run', current: { run: runState },
    newer: { run: { ...runState, resolvedSelection: { ...runSelection, newerField: true } } }, expected: { run: runState } },
  { actionId: 'execution.run.get', case: 'unknown restriction value', current: { run: runState },
    newer: { run: { ...runState, retentionPolicy: 'new-policy' } } },
];

it.each(routedAnswers)('reads plain and sealed $actionId answers for $case after the Home relay', async ({ actionId, current, newer, expected }) => {
  const requestId = 'mixed-version-response';
  const binding = {
    serverIdentityId: 'srv_test', accountId: 'account-1',
    credentialId: '00000000-0000-4000-8000-000000000001', actionId, requestId,
    target: { kind: 'machine' as const, machineId: 'machine-1' },
  };
  const material = { type: 'dataKey' as const, machineKey: new Uint8Array(32).fill(9) };
  const options = { binding, material, randomBytes: (length: number) => new Uint8Array(length).fill(2) };
  const plainRequest = { v: 1 as const, requestId, target: binding.target, input: {} };
  const sealedRequest = sealExternalActionRequestV2({
    ...options, input: {}, writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
    projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
  });

  // Even an older Home accepts the relay framing and sends the exact prepared bytes.
  const bodies: string[] = [];
  for (const result of [current, newer]) {
    const execution = { ok: true, result };
    for (const prepared of [
      prepareExternalActionResponseEnvelopeV1({ v: 1, actionId, requestId, execution }),
      prepareExternalActionResponseV2({ ...options, request: sealedRequest, executedMachineId: binding.target.machineId, execution }),
    ]) {
      const relay = parseExternalActionDaemonDispatchResult(createExternalActionDaemonDispatchResponse(prepared));
      if (relay?.kind !== 'response') throw new Error('Home refused the daemon response');
      expect(relay.prepared.body).toBe(prepared.body);
      bodies.push(relay.prepared.body);
    }
  }

  const server = createServer((_request, response) => {
    response.writeHead(200, { 'Content-Type': 'application/json' });
    response.end(bodies.shift());
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing test listener');
  try {
    for (const expectedResult of [current, expected]) {
      for (const envelope of [plainRequest, sealedRequest]) {
        const received = await deliverExternalActionRequest({
          actionId, serverHttpBaseUrl: `http://127.0.0.1:${address.port}`, headers: {}, body: envelope, envelope,
          ...(envelope.v === 2 ? { binding, material } : {}), isCurrent: async () => true,
        });
        if (expectedResult) {
          expect(settleActionOutput(actionId, received, requestId)).toEqual({ ok: true, result: expectedResult });
          expect(received).toEqual({ ok: true, result: expectedResult });
        } else {
          expect(received).toMatchObject({ ok: false, errorCode: 'invalid_action_output' });
        }
      }
    }
  } finally {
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
