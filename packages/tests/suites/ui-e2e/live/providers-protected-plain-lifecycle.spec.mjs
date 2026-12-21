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

// From the repository root, pass the limited disposable PAT on stdin. The two
// Session IDs must already be freshly opened on the signed requester's Machine.
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const { values } = parseArgs({ options: {
    home: { type: 'string' }, 'cli-entry': { type: 'string' }, 'cli-home': { type: 'string' },
    'outsider-cli-home': { type: 'string' }, machine: { type: 'string' },
    'sdk-session': { type: 'string' }, 'pat-session': { type: 'string' }, 'token-id': { type: 'string' },
    'check-config': { type: 'boolean' }, journey: { type: 'string', default: 'lifecycle' },
  } });
  if (values['check-config']) console.log('providers-protected-plain-lifecycle');
  else await runFromCli(values);
}

async function runFromCli(values) {
  assert.ok(['lifecycle', 'first-retained'].includes(values.journey));
  const runJourney = values.journey === 'first-retained' ? runProtectedPlainFirstAndRetained : runProtectedPlainLifecycle;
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
      await runJourney({ endpoint: endpoint.origin, token, surface, sessionId, machineId,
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
