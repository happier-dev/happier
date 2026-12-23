import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFile, rm } from 'node:fs/promises';
import { isAbsolute, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs, promisify } from 'node:util';

function createProtectedActionTransport({
  endpoint, token, surface, sessionId, connectSdk, parseExternalResponse, parseExternalError, externalActionPath, record,
}) {
  const sdk = surface === 'SDK' ? connectSdk({ endpoint, token }) : undefined;
  assert.ok(sdk || surface === 'HTTP/PAT');

  async function request(actionId, input, target, expectedRefusal) {
    const requestId = randomUUID();
    if (sdk) {
      try {
        const data = await sdk.actions.execute(actionId, input, { target, requestId });
        assert.equal(expectedRefusal, undefined, 'The scoped control must be refused');
        return { data, requestId };
      } catch (error) {
        if (!expectedRefusal || error.code !== expectedRefusal || error.status !== 403) throw error;
        return { requestId };
      }
    }
    const response = await fetch(new URL(externalActionPath + encodeURIComponent(actionId), endpoint), {
      method: 'POST',
      redirect: 'error',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ v: 1, requestId, target, input }),
    });
    const body = await response.json();
    if (expectedRefusal) {
      assert.equal(response.status, 403);
      assert.equal(parseExternalError(body).error, expectedRefusal);
      return { requestId };
    }
    assert.equal(response.status, 200);
    const envelope = parseExternalResponse(body);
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
  const sessionTarget = { kind: 'session', sessionId };
  return {
    invoke: (actionId, input, target = sessionTarget) => request(actionId, input, target),
    refuse: (actionId, input, expected) => request(actionId, input, sessionTarget, expected),
    close,
  };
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

async function withHeldNativePermission(input, exercise) {
  const { surface, sessionId, machineId, signedAction, outsiderAction, record } = input;
  const status = () => signedAction('session.status.get', { sessionId, live: true });
  let sending;
  let finished = false;
  let effectFile;
  try {
    const binding = await signedAction('providers.binding.status', { sessionId, machineId });
    assert.equal(binding.data.status, 'current');
    const refused = await outsiderAction('session.status.get', { sessionId, live: true });
    assert.equal(refused.ok, false);
    assert.ok(!refused.data?.session?.id &&
      ['session_not_found', 'access_denied', 'target_unavailable'].includes(refused.failure));
    record('protected-native-permission-outsider', { surface, sessionId, cause: refused.failure, requestId: refused.requestId });

    const marker = `QAPROTECTED${randomUUID().replaceAll('-', '').slice(0, 12).toUpperCase()}`;
    let message = `Use your shell tool to run exactly printf '${marker}'. Wait for an approval if requested and then report the outcome. Use no other tool.`;
    if (input.permissionEffectDirectory) {
      const file = resolve(input.permissionEffectDirectory, marker);
      assert.match(file, /^\/[A-Za-z0-9/._-]+$/u, 'Use a shell-safe disposable effect directory on the selected Machine');
      await assert.rejects(readFile(file), { code: 'ENOENT' });
      effectFile = file;
      message = `Use your shell tool to run exactly printf '${marker}' >> ${file}. Wait for an approval if requested and then reply with only ${marker} after the command succeeds. Use no other tool.`;
    }
    sending = signedAction('session.message.send', {
      sessionId, localId: randomUUID(), reply: 'wait', timeoutSeconds: 90,
      message,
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
    record('protected-native-permission-held', { surface, sessionId, turnId, permissionId, statusRequest: held.statusRequest });
    await exercise({ marker, turnId, permissionId, sending, status, effectFile });
  } finally {
    if (sending && !finished) {
      const [cleanup] = await Promise.allSettled([signedAction('session.stop', { sessionId })]);
      if (cleanup.status === 'rejected') record('protected-native-permission-cleanup-failed', { surface, sessionId });
      await Promise.allSettled([sending]);
    }
    if (effectFile) {
      const [cleanup] = await Promise.allSettled([rm(effectFile, { force: true })]);
      if (cleanup.status === 'rejected') record('protected-native-permission-file-cleanup-failed', { surface, sessionId });
    }
  }
}

export async function runProtectedPlainStop(input) {
  const { surface, sessionId, machineId, record } = input;
  const { invoke, close } = createProtectedActionTransport(input);
  try {
    await withHeldNativePermission(input, async ({ turnId, permissionId, sending, status }) => {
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
    });
  } finally {
    await close();
  }
}

export async function runProtectedPlainPermission(input) {
  const { surface, sessionId, machineId, serverId, signedAction, outsiderAction, controlToken, record } = input;
  const approved = createProtectedActionTransport(input);
  const control = createProtectedActionTransport({ ...input, token: controlToken });
  const actionId = 'session.permission.respond';
  try {
    await withHeldNativePermission(input, async ({ marker, turnId, permissionId, sending, status, effectFile }) => {
      const payload = { sessionId, turnId, requestId: permissionId, decision: 'approved' };
      const isHeld = current => current.data.pendingRequests?.some(item => item.requestId === permissionId);
      async function effects() {
        const events = await signedAction('session.events.get', {
          sessionId, limit: 80, format: 'raw', includeRaw: true, includeStructuredPayload: true, includeMeta: true,
        });
        const rows = events.data.items ?? events.data.events ?? [];
        const ids = rows.filter(row => row.kind === 'tool_result' &&
          (row.toolCallId ?? row.callId ?? row.meta?.toolCallId) === permissionId &&
          JSON.stringify(row).includes(marker) && !/(?:rejected|not executed|permission_denied)/iu.test(JSON.stringify(row)));
        return { count: ids.length, requestId: events.requestId };
      }

      const outsider = await outsiderAction(actionId, payload);
      assert.equal(outsider.ok, false);
      assert.equal(outsider.failure, 'session_not_found');
      assert.ok(isHeld(await status()));
      if (effectFile) await assert.rejects(readFile(effectFile), { code: 'ENOENT' });
      else assert.equal((await effects()).count, 0);
      const refused = await control.refuse(actionId, payload, 'credential_scope_denied');
      assert.ok(isHeld(await status()));
      if (effectFile) await assert.rejects(readFile(effectFile), { code: 'ENOENT' });
      else assert.equal((await effects()).count, 0);
      record('protected-permission-refusals', { surface, sessionId, permissionId, outsiderRequest: outsider.requestId,
        controlRequest: refused.requestId });

      const proposed = await approved.invoke(actionId, payload);
      assert.equal(proposed.data.kind, 'approval_request_created');
      const artifactId = proposed.data.artifactId;
      assert.ok(artifactId);
      assert.ok(isHeld(await status()));
      if (effectFile) await assert.rejects(readFile(effectFile), { code: 'ENOENT' });
      const decision = await signedAction('approval.request.decide', { artifactId, decision: 'approve', serverIdentityId: serverId });
      const stored = await signedAction('approval.request.get', { artifactId });
      assert.equal(stored.data.request?.execution?.ok, true);
      async function readback() {
        const current = await status();
        assert.equal(current.data.session.machineId, machineId);
        assert.ok(!isHeld(current));
        if (effectFile) {
          assert.equal(await readFile(effectFile, 'utf8'), marker, 'The permission must run the exact append once');
          record('protected-permission-file-effect', { surface, sessionId, turnId, permissionId, statusRequest: current.requestId });
          return { statusRequest: current.requestId };
        }
        const effect = await effects();
        assert.equal(effect.count, 1);
        return { statusRequest: current.requestId, eventRequest: effect.requestId };
      }
      let original;
      let permissionEffect;
      if (effectFile) {
        const [sendResult, readbackResult] = await Promise.allSettled([sending, sending.catch(() => undefined).then(readback)]);
        if (sendResult.status === 'rejected') throw sendResult.reason;
        original = sendResult.value;
        assert.equal(original.data.outcome?.kind, 'answer');
        if (readbackResult.status === 'rejected') throw readbackResult.reason;
        permissionEffect = readbackResult.value;
      } else {
        original = await sending;
        assert.equal(original.data.outcome?.kind, 'answer');
        permissionEffect = await readback();
      }
      record('protected-permission-effect', { surface, sessionId, turnId, permissionId, artifactId,
        proposalRequest: proposed.requestId, decisionRequest: decision.requestId, storedRequest: stored.requestId,
        sendRequest: original.requestId, ...permissionEffect });
    });
  } finally {
    await Promise.all([approved.close(), control.close()]);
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
    const results = rows.filter(row => row.kind === 'tool_result' && calls.some(call => callId(row) === callId(call)) &&
      [sessionId, machineId, modelId].every(value => JSON.stringify(row).includes(value)));
    assert.equal(results.length, 1, 'Expected one native status result with the selected Session, Machine and model');
    const [result] = results;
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

// From the repository root, pass the limited disposable PAT on stdin. For the
// permission journey, pass {token, controlToken} and both token IDs for revocation.
// For a native executor that does not publish matching tool events, pass a
// disposable directory shared by the test and the selected local Machine.
// The two Sessions must be freshly opened on the signed requester's Machine.
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const { values } = parseArgs({ options: {
    home: { type: 'string' }, 'cli-entry': { type: 'string' }, 'cli-home': { type: 'string' },
    'outsider-cli-home': { type: 'string' }, machine: { type: 'string' },
    'sdk-session': { type: 'string' }, 'pat-session': { type: 'string' }, 'token-id': { type: 'string' },
    'check-config': { type: 'boolean' }, journey: { type: 'string', default: 'lifecycle' }, model: { type: 'string' },
    'control-token-id': { type: 'string' }, 'permission-effect-directory': { type: 'string' },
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
    ['permission', runProtectedPlainPermission],
    ['agent-mcp', runProtectedPlainAgentMcp],
  ]).get(values.journey);
  assert.ok(runJourney, 'Choose a supported protected journey');
  const permissionEffectDirectory = values['permission-effect-directory'];
  if (permissionEffectDirectory) assert.ok(values.journey === 'permission' && isAbsolute(permissionEffectDirectory));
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
  const [{ connect }, { parseExternalActionResponseEnvelopeV1, ExternalActionHttpErrorSchema, EXTERNAL_ACTION_HTTP_PATH_PREFIX_V1 }] = await Promise.all([
    import(new URL('packages/sdk/src/index.public.ts', repo)),
    import(new URL('packages/protocol/src/actions/externalActionApi.ts', repo)),
  ]);
  const stdin = (await new Response(process.stdin).text()).trim();
  const { token, controlToken } = values.journey === 'permission' ? JSON.parse(stdin) : { token: stdin };
  assert.ok(token.startsWith('hap_'), 'Provide the disposable PAT on stdin');
  if (values.journey === 'permission') {
    assert.ok(controlToken?.startsWith('hap_') && token !== controlToken && values['control-token-id']);
    assert.notEqual(values['token-id'], values['control-token-id']);
  }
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
  for (const [surface, sessionId] of [['SDK', values['sdk-session']], ['HTTP/PAT', values['pat-session']]]) {
    try {
      await runJourney({ endpoint: endpoint.origin, token, controlToken, surface, sessionId, machineId, serverId, modelId: values.model,
        permissionEffectDirectory,
        signedAction: (id, input) => signed(values['cli-home'], id, input),
        outsiderAction: (id, input) => signed(values['outsider-cli-home'], id, input, true),
        retainChildForCleanup: child => owned.add(child), connectSdk: connect,
        parseExternalResponse: parseExternalActionResponseEnvelopeV1, parseExternalError: body => ExternalActionHttpErrorSchema.parse(body),
        externalActionPath: EXTERNAL_ACTION_HTTP_PATH_PREFIX_V1, record,
      });
    } catch (error) {
      primaryFailure ??= error;
      record('protected-lifecycle-surface-failed', { surface, sessionId, name: error.name, cause: error.code });
    }
  }
  const tokens = [[values['token-id'], token]];
  if (controlToken) tokens.push([values['control-token-id'], controlToken]);
  const cleanups = await Promise.allSettled([
    ...tokens.map(async ([tokenId, oldToken]) => {
      const revoked = await signed(values['cli-home'], 'account.apiTokens.revoke', { tokenId });
      const response = await fetch(new URL('/v1/account/profile', endpoint), {
        headers: { authorization: `Bearer ${oldToken}` }, redirect: 'error',
      });
      assert.equal(response.status, 401);
      record('protected-lifecycle-token-revoked', { requestId: revoked.requestId, oldStatus: response.status });
    }),
    (async () => {
      for (const sessionId of owned) await signed(values['cli-home'], 'session.stop', { sessionId });
    })(),
  ]);
  const cleanupFailures = cleanups.filter(result => result.status === 'rejected');
  if (cleanupFailures.length > 0) record('protected-lifecycle-cleanup-failed', { count: cleanupFailures.length });
  if (primaryFailure) throw primaryFailure;
  assert.equal(cleanupFailures.length, 0);
}
