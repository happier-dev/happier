import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { isAbsolute, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs, promisify } from 'node:util';

function createProtectedActionTransport({
  endpoint, token, surface, sessionId, connectSdk, parseExternalResponse, externalActionPath, record,
}) {
  const sdk = surface === 'SDK' ? connectSdk({ endpoint, token }) : undefined;
  assert.ok(sdk || surface === 'HTTP/PAT');

  async function invoke(actionId, input, target = { kind: 'session', sessionId }) {
    const requestId = randomUUID();
    if (sdk) {
      const data = await sdk.actions.execute(actionId, input, { target, requestId });
      return { data, requestId };
    }
    const response = await fetch(new URL(externalActionPath + encodeURIComponent(actionId), endpoint), {
      method: 'POST',
      redirect: 'error',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ v: 1, requestId, target, input }),
    });
    assert.equal(response.status, 200);
    const envelope = parseExternalResponse(await response.json());
    assert.equal(envelope?.actionId, actionId);
    assert.equal(envelope?.requestId, requestId);
    assert.equal(envelope.execution.ok, true, actionId);
    return { data: envelope.execution.result, requestId };
  }
  async function close() {
    try {
      await sdk?.close();
    } catch (error) {
      record('protected-lifecycle-sdk-close-failed', { surface, sessionId, name: error.name });
    }
  }
  return { invoke, close };
}

const containsReply = (items, reply, expected) =>
  items.some(item => item.id === reply && item.text?.trim() === expected);

// The fixture supplies a disposable Plain Account, a narrow PAT with only
// session.open and session.fork, an independently authenticated outsider, and
// two fresh managed Sessions. It owns token revocation and Account cleanup.
export async function runProtectedPlainLifecycle(input) {
  const { surface, sessionId, machineId, signedAction, outsiderAction, retainChildForCleanup, record } = input;
  const { invoke, close } = createProtectedActionTransport(input);
  const marker = `QAPROTECTED${randomUUID().replaceAll('-', '').slice(0, 8).toUpperCase()}`;
  const status = () => signedAction('session.status.get', { sessionId, live: true });
  const history = id => signedAction('session.transcript.get', { sessionId: id, roles: ['assistant'] });

  async function exactSend(id, message, expected) {
    const send = await signedAction('session.message.send', {
      sessionId: id, localId: randomUUID(), message, reply: 'wait', timeoutSeconds: 90,
    });
    const readback = await history(id);
    const replyId = send.data.outcome?.messageRef?.messageId;
    assert.ok(replyId && containsReply(readback.data.items, replyId, expected), 'Join the exact new reply to signed history');
    return { replyId, sendRequest: send.requestId, historyRequest: readback.requestId };
  }

  try {
    assert.equal((await signedAction('providers.binding.status', { sessionId, machineId })).data.status, 'current');
    const seed = await exactSend(sessionId, `Reply only ${marker}. Use no tools.`, marker);
    const stopped = await signedAction('session.stop', { sessionId, stopIntent: 'lifecycle_control' });
    assert.equal((await status()).data.session.active, false);
    const refused = await outsiderAction('session.status.get', { sessionId, live: true });
    assert.equal(refused.ok, false);
    assert.ok(!refused.data?.session?.id &&
      ['session_not_found', 'access_denied', 'target_unavailable'].includes(refused.failure));
    record('protected-lifecycle-outsider', { surface, sessionId, cause: refused.failure, requestId: refused.requestId });

    const opened = await invoke('session.open', { sessionId, intent: 'resume' });
    assert.equal(opened.data.sessionId, sessionId);
    const live = await status();
    assert.equal(live.data.session.active, true);
    assert.equal(live.data.session.machineId, machineId);
    const next = await exactSend(sessionId, 'Append _NEXT to your first answer and reply with just that result.', marker + '_NEXT');
    assert.ok(containsReply((await history(sessionId)).data.items, seed.replyId, marker));
    record('protected-lifecycle-resume', { surface, sessionId, seed, next,
      stopRequest: stopped.requestId, resumeRequest: opened.requestId, statusRequest: live.requestId });

    const forked = await invoke('session.fork', { sessionId, strategy: 'replay', forkPoint: { type: 'latest' } });
    const child = forked.data.childSessionId;
    assert.ok(child);
    assert.notEqual(child, sessionId);
    retainChildForCleanup(child);
    const before = await history(child);
    const reply = await exactSend(child, 'Append _CHILD to the first reply in the conversation. Reply with just that result.',
      marker + '_CHILD');
    assert.ok(!before.data.items.some(item => item.id === reply.replyId));
    const parent = await history(sessionId);
    assert.ok(containsReply(parent.data.items, seed.replyId, marker));
    record('protected-lifecycle-replay', { surface, sessionId, child, seed, reply,
      forkRequest: forked.requestId, beforeRequest: before.requestId, parentRequest: parent.requestId });
  } finally {
    await close();
  }
}

// The token for this journey permits only session.message.send and session.transcript.get.
export async function runProtectedPlainFirstAndRetained(input) {
  const { surface, sessionId, machineId, signedAction, outsiderAction, record } = input;
  const { invoke, close } = createProtectedActionTransport(input);
  const marker = `QAFIRST${randomUUID().replaceAll('-', '').slice(0, 8).toUpperCase()}`;
  const historyInput = { sessionId, roles: ['assistant'] };

  try {
    const binding = await signedAction('providers.binding.status', { sessionId, machineId });
    assert.equal(binding.data.status, 'current');
    const before = await signedAction('session.transcript.get', historyInput);
    assert.deepEqual(before.data.items, []);
    const refused = await outsiderAction('session.transcript.get', historyInput);
    assert.equal(refused.ok, false);
    assert.ok(!refused.data?.items && ['session_not_found', 'access_denied', 'target_unavailable'].includes(refused.failure));
    record('protected-first-retained-outsider', { surface, sessionId, cause: refused.failure, requestId: refused.requestId });

    const sent = await invoke('session.message.send', {
      sessionId, localId: randomUUID(), message: `Reply only ${marker}. Use no tools.`, reply: 'wait', timeoutSeconds: 90,
    });
    const replyId = sent.data.outcome?.messageRef?.messageId;
    const saved = await signedAction('session.transcript.get', historyInput);
    assert.ok(replyId && containsReply(saved.data.items, replyId, marker));
    record('protected-first-reply', { surface, sessionId, replyId, beforeRequest: before.requestId,
      sendRequest: sent.requestId, signedRequest: saved.requestId });

    const stopped = await signedAction('session.stop', { sessionId, stopIntent: 'lifecycle_control' });
    const status = await signedAction('session.status.get', { sessionId, live: true });
    assert.equal(status.data.session.active, false);
    const read = await invoke('session.transcript.get', historyInput, { kind: 'machine', machineId });
    const signed = await signedAction('session.transcript.get', historyInput);
    assert.ok(containsReply(read.data.items, replyId, marker));
    assert.ok(containsReply(signed.data.items, replyId, marker));
    record('protected-retained-reply', { surface, sessionId, replyId, stopRequest: stopped.requestId,
      statusRequest: status.requestId, machineReadRequest: read.requestId, signedRequest: signed.requestId });
  } finally {
    await close();
  }
}

// The fixture supplies the exact managed model and a PAT limited to configuring the Session.
export async function runProtectedPlainEffort(input) {
  const { surface, sessionId, machineId, modelId, signedAction, outsiderAction, record } = input;
  const { invoke, close } = createProtectedActionTransport(input);
  const actionId = 'session.config_option.set';
  const status = () => signedAction('session.status.get', { sessionId, live: true });
  const binding = () => signedAction('providers.binding.status', { sessionId, machineId });
  const history = () => signedAction('session.transcript.get', { sessionId, roles: ['assistant'] });

  async function sendAndJoin() {
    const marker = `QAEFFORT${randomUUID().replaceAll('-', '').slice(0, 8).toUpperCase()}`;
    const send = await signedAction('session.message.send', {
      sessionId, localId: randomUUID(), message: `Reply only ${marker}. Use no tools.`, reply: 'wait', timeoutSeconds: 90,
    });
    const readback = await history();
    const replyId = send.data.outcome?.messageRef?.messageId;
    assert.ok(replyId && containsReply(readback.data.items, replyId, marker));
    return { replyId, sendRequest: send.requestId, historyRequest: readback.requestId };
  }

  try {
    assert.equal((await binding()).data.status, 'current');
    const refused = await outsiderAction('session.status.get', { sessionId, live: true });
    assert.equal(refused.ok, false);
    assert.ok(!refused.data?.session?.id &&
      ['session_not_found', 'access_denied', 'target_unavailable'].includes(refused.failure));
    record('protected-effort-outsider', { surface, sessionId, cause: refused.failure, requestId: refused.requestId });

    const seed = await sendAndJoin();
    const before = await status();
    const previous = before.data.observedControls?.model?.reasoningEffort;
    const resolveOptions = (fieldPath, optionsSourceId, draftInput = {}) => signedAction('action.options.resolve', {
      actionId, fieldPath, optionsSourceId, sessionId, draftInput,
    });
    const ids = await resolveOptions('configId', 'session.config_option.ids');
    const configId = ids.data.options.find(({ value }) => ['effort', 'reasoning_effort'].includes(value))?.value;
    assert.ok(configId, 'The managed Session must offer reasoning effort');
    const options = await resolveOptions('valueId', 'session.config_option.values', { configId });
    const valueId = options.data.options.find(({ value }) => ['low', 'high'].includes(value) && value !== previous)?.value;
    assert.ok(valueId, 'The managed Session must offer a distinct effort');
    const config = await invoke(actionId, { sessionId, configId, valueId });
    assert.equal(config.data.sessionId, sessionId);
    assert.equal(config.data.configId, configId);
    assert.equal(config.data.valueId, valueId);

    const next = await sendAndJoin();
    assert.notEqual(next.replyId, seed.replyId);
    const after = await status();
    assert.equal(after.data.session.active, true);
    assert.equal(after.data.session.machineId, machineId);
    assert.equal(after.data.observedControls?.model?.id, modelId);
    assert.equal(after.data.observedControls?.model?.reasoningEffort, valueId);
    const currentBinding = await binding();
    assert.equal(currentBinding.data.status, 'current');
    record('protected-effort', { surface, sessionId, modelId, previous, valueId, seed, next,
      configureRequest: config.requestId, beforeRequest: before.requestId, statusRequest: after.requestId,
      bindingRequest: currentBinding.requestId });
  } finally {
    await close();
  }
}

export async function runProtectedPlainStop(input) {
  const { surface, sessionId, machineId, signedAction, outsiderAction, record } = input;
  const { invoke, close } = createProtectedActionTransport(input);
  const status = () => signedAction('session.status.get', { sessionId, live: true });
  let sending;
  let finished = false;
  try {
    const binding = await signedAction('providers.binding.status', { sessionId, machineId });
    assert.equal(binding.data.status, 'current');
    const refused = await outsiderAction('session.status.get', { sessionId, live: true });
    assert.equal(refused.ok, false);
    assert.ok(!refused.data?.session?.id &&
      ['session_not_found', 'access_denied', 'target_unavailable'].includes(refused.failure));
    record('protected-stop-outsider', { surface, sessionId, cause: refused.failure, requestId: refused.requestId });

    const marker = `QAPROTECTEDSTOP${randomUUID().replaceAll('-', '').slice(0, 8).toUpperCase()}`;
    sending = signedAction('session.message.send', {
      sessionId, localId: randomUUID(), reply: 'wait', timeoutSeconds: 90,
      message: `Use your shell tool to run exactly printf '${marker}'. Wait for an approval if requested and then report the outcome. Use no other tool.`,
    });
    const ended = sending.then(() => { finished = true; }, () => { finished = true; });
    let held;
    while (!finished && !held) {
      const current = await status();
      const request = current.data.pendingRequests?.find(item => item.kind === 'permission' && item.turnId &&
        item.requestId && JSON.stringify(item.arguments ?? {}).includes(marker));
      if (request) held = { request, statusRequest: current.requestId };
      else await Promise.race([ended, new Promise(resolve => setTimeout(resolve, 3_000))]);
    }
    assert.ok(held && !finished, 'The original Send must be held on the exact native permission');
    const { turnId, requestId: permissionId } = held.request;
    record('protected-stop-native-permission', { surface, sessionId, turnId, permissionId, statusRequest: held.statusRequest });
    const stop = await invoke('session.stop', { sessionId });
    assert.ok(stop.data.ok === true || stop.data.success === true || stop.data.sessionId === sessionId);
    const original = await sending;
    assert.equal(original.data.outcome?.kind, 'cancelled');
    const after = await status();
    assert.equal(after.data.session.active, false);
    assert.equal(after.data.session.machineId, machineId);
    assert.ok(!after.data.pendingRequests?.some(item => item.requestId === permissionId));
    record('protected-stop-effect', { surface, sessionId, turnId, permissionId, stopRequest: stop.requestId,
      sendRequest: original.requestId, statusRequest: after.requestId, outcome: original.data.outcome.kind });
  } finally {
    if (sending && !finished) {
      const [cleanup] = await Promise.allSettled([signedAction('session.stop', { sessionId })]);
      if (cleanup.status === 'rejected') record('protected-stop-cleanup-failed', { surface, sessionId });
      await Promise.allSettled([sending]);
    }
    await close();
  }
}

// The token only supplies Session input. The Agent's MCP call runs inside that Session.
export async function runProtectedPlainAgentMcp(input) {
  const { surface, sessionId, machineId, modelId, signedAction, outsiderAction, record } = input;
  const { invoke, close } = createProtectedActionTransport(input);
  const statusInput = { sessionId, live: true };
  const historyInput = { sessionId, roles: ['user', 'assistant'] };
  const marker = `QAMCP${randomUUID().replaceAll('-', '').slice(0, 12).toUpperCase()}`;
  const prompt = `Use the Happier session_status_get MCP tool exactly once with ${JSON.stringify(statusInput)}. ` +
    `If the generic action_execute tool is available instead, pass exactly ${JSON.stringify({
      actionId: 'session.status.get', input: statusInput,
    })}. Use no shell, HTTP client, or file tools. If it succeeds, reply with only ${marker}.`;

  try {
    assert.equal((await signedAction('providers.binding.status', { sessionId, machineId })).data.status, 'current');
    assert.deepEqual((await signedAction('session.transcript.get', historyInput)).data.items, []);
    const refused = await outsiderAction('session.status.get', statusInput);
    assert.equal(refused.ok, false);
    assert.ok(!refused.data?.session?.id &&
      ['session_not_found', 'access_denied', 'target_unavailable'].includes(refused.failure));
    record('protected-agent-mcp-outsider', { surface, sessionId, cause: refused.failure, requestId: refused.requestId });

    const sent = await invoke('session.message.send', {
      sessionId, localId: randomUUID(), message: prompt, reply: 'wait', timeoutSeconds: 90,
    });
    const [history, events, current] = await Promise.all([
      signedAction('session.transcript.get', historyInput),
      signedAction('session.events.get', {
        sessionId, limit: 80, format: 'raw', includeRaw: true, includeStructuredPayload: true, includeMeta: true,
      }),
      signedAction('session.status.get', statusInput),
    ]);
    assert.equal(current.data.observedControls?.model?.id, modelId);
    const rows = events.data.items ?? events.data.events ?? [];
    const callId = row => row.toolCallId ?? row.callId ?? row.meta?.toolCallId;
    const calls = rows.filter(row => row.kind === 'tool_call' && callId(row) &&
      /session[._]status[._]get/u.test(JSON.stringify(row)) && JSON.stringify(row).includes(sessionId));
    assert.equal(calls.length, 1, 'Expected one native status tool call for this Session');
    const result = rows.find(row => row.kind === 'tool_result' && callId(row) === callId(calls[0]) &&
      [sessionId, machineId, modelId].every(value => JSON.stringify(row).includes(value)));
    assert.ok(result, 'The native result must contain the selected Session, Machine and model');
    const savedInput = history.data.items.find(row => row.semanticRole === 'user' && row.text?.trim() === prompt);
    const replyId = sent.data.outcome?.messageRef?.messageId;
    assert.ok(savedInput?.id && replyId && containsReply(history.data.items, replyId, marker));
    record('protected-agent-mcp-effect', { surface, sessionId, machineId, modelId, replyId, inputId: savedInput.id,
      toolCallId: callId(result), sendRequest: sent.requestId, historyRequest: history.requestId,
      eventRequest: events.requestId, statusRequest: current.requestId });
  } finally {
    await close();
  }
}

// From the repository root, pass the limited disposable PAT on stdin. The two
// Session IDs must already be freshly opened on the signed requester's Machine.
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const { values } = parseArgs({ options: {
    home: { type: 'string' }, 'cli-entry': { type: 'string' }, 'cli-home': { type: 'string' },
    'outsider-cli-home': { type: 'string' }, machine: { type: 'string' },
    'sdk-session': { type: 'string' }, 'pat-session': { type: 'string' }, 'token-id': { type: 'string' },
    'check-config': { type: 'boolean' }, journey: { type: 'string', default: 'lifecycle' }, model: { type: 'string' },
  } });
  if (values['check-config']) console.log('providers-protected-plain-lifecycle');
  else await runFromCli(values);
}

async function runFromCli(values) {
  const runJourney = new Map([
    ['lifecycle', runProtectedPlainLifecycle],
    ['first-retained', runProtectedPlainFirstAndRetained],
    ['effort', runProtectedPlainEffort],
    ['stop', runProtectedPlainStop],
    ['agent-mcp', runProtectedPlainAgentMcp],
  ]).get(values.journey);
  assert.ok(runJourney, 'Choose a supported protected journey');
  if (values.journey === 'effort' || values.journey === 'agent-mcp') {
    assert.ok(values.model, 'Provide the exact managed model');
  }
  const endpoint = new URL(values.home);
  assert.equal(endpoint.protocol, 'https:');
  assert.ok(isAbsolute(values['cli-entry']));
  assert.ok(isAbsolute(values['cli-home']) && isAbsolute(values['outsider-cli-home']));
  assert.notEqual(values['cli-home'], values['outsider-cli-home']);
  assert.ok(values.machine && values['sdk-session'] && values['pat-session'] && values['token-id']);
  assert.notEqual(values['sdk-session'], values['pat-session']);
  const featuresResponse = await fetch(new URL('/v1/features', endpoint), { redirect: 'error' });
  assert.equal(featuresResponse.status, 200);
  const features = await featuresResponse.json();
  assert.equal(features.capabilities?.encryption?.defaultAccountMode, 'plain');
  const { homeServerIdentityId: serverId, canonicalServerUrl: canonical } = features.homeConnectionDescriptor;
  assert.equal(new URL(canonical).origin, endpoint.origin);
  const repo = pathToFileURL(`${resolve('.')}/`);
  const [{ connect }, { parseExternalActionResponseEnvelopeV1, EXTERNAL_ACTION_HTTP_PATH_PREFIX_V1 }] = await Promise.all([
    import(new URL('packages/sdk/src/index.public.ts', repo)),
    import(new URL('packages/protocol/src/actions/externalActionApi.ts', repo)),
  ]);
  const token = (await new Response(process.stdin).text()).trim();
  assert.ok(token.startsWith('hap_'), 'Provide the disposable PAT on stdin');
  const machineId = values.machine;
  const invoke = promisify(execFile);
  const record = (step, details) => console.log(JSON.stringify({ step, serverId, ...details }));

  async function signed(cliHome, id, input, allowRefusal = false) {
    const requestId = randomUUID();
    let stdout;
    const args = ['--conditions=happier-source', values['cli-entry'], '--server-url', endpoint.origin,
      '--local-server-url', endpoint.origin, 'actions', 'invoke', id, '--server-id', serverId,
      '--request-id', requestId, '--input-json', JSON.stringify(input), '--machine-id', machineId, '--yes', '--json'];
    try {
      ({ stdout } = await invoke(process.execPath, args, {
        env: { PATH: process.env.PATH, HAPPIER_HOME_DIR: cliHome, HAPPIER_NO_BROWSER_OPEN: '1' },
      }));
    } catch (error) {
      // The product reports typed Action refusals on stdout even on a nonzero exit.
      stdout = error.stdout;
    }
    const envelope = JSON.parse(stdout?.trim().split('\n').at(-1) ?? 'null');
    const data = envelope?.data?.execution?.result ?? envelope?.data?.result?.result ?? envelope?.data?.result ?? envelope?.data;
    const failure = envelope?.error?.code ?? envelope?.errorCode ?? data?.code;
    if (!allowRefusal) assert.equal(envelope?.ok, true, `${id} must succeed (${failure ?? 'no result'})`);
    return { data, failure, ok: envelope?.ok ?? false, requestId };
  }

  const owned = new Set([values['sdk-session'], values['pat-session']]);
  let primaryFailure;
  try {
    for (const [surface, sessionId] of [['SDK', values['sdk-session']], ['HTTP/PAT', values['pat-session']]]) {
      await runJourney({ endpoint: endpoint.origin, token, surface, sessionId, machineId, modelId: values.model,
        signedAction: (id, input) => signed(values['cli-home'], id, input),
        outsiderAction: (id, input) => signed(values['outsider-cli-home'], id, input, true),
        retainChildForCleanup: child => owned.add(child), connectSdk: connect,
        parseExternalResponse: parseExternalActionResponseEnvelopeV1, externalActionPath: EXTERNAL_ACTION_HTTP_PATH_PREFIX_V1, record,
      });
    }
  } catch (error) {
    primaryFailure = error;
  }
  const cleanups = await Promise.allSettled([
    (async () => {
      const revoked = await signed(values['cli-home'], 'account.apiTokens.revoke', { tokenId: values['token-id'] });
      const response = await fetch(new URL('/v1/account/profile', endpoint), {
        headers: { authorization: `Bearer ${token}` }, redirect: 'error',
      });
      assert.equal(response.status, 401);
      record('protected-lifecycle-token-revoked', { requestId: revoked.requestId, oldStatus: response.status });
    })(),
    (async () => {
      for (const sessionId of owned) await signed(values['cli-home'], 'session.stop', { sessionId });
    })(),
  ]);
  const cleanupFailures = cleanups.filter(result => result.status === 'rejected');
  if (cleanupFailures.length > 0) record('protected-lifecycle-cleanup-failed', { count: cleanupFailures.length });
  if (primaryFailure) throw primaryFailure;
  assert.equal(cleanupFailures.length, 0);
}
