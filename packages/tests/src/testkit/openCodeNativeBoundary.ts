import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { writeExecutableShimSync } from '../../../../apps/cli/src/testkit/fs/executableShim';
import { OPENCODE_CONFIG_CONTENT_ENV_KEY, OPENCODE_PROVIDER_OWNED_ENV_KEYS } from '../../../../packages/plugins/opencode/src/agent/providerBinding/adapter';

/** Synthetic OpenCode process for journeys that need the owned serve launch. */
export async function writeOpenCodeResponsesBoundary(directory: string, options?: {
  dialect?: 'v2';
  auditNativeSessions?: boolean;
  nativeReply?: { modelId: string; text: string };
  /** Routes a native model to a test vendor using the API key OpenCode received. */
  nativeVendor?: { modelId: string; url: string };
  rateLimitedModelId?: string;
  rateLimitedPrompt?: string;
  accountLimit?: { exhaustedPrompts: readonly string[]; message: string; retryAfterMs?: number };
  /** Answers every message with its own words, streams them, and keeps the conversations in a file across restarts. */
  echo?: boolean | { advertiseModel: true };
  /** With `echo`: a message containing `words` is answered after `ms`. */
  slowAnswer?: { words: string; ms: number };
  /** With `echo`: a message containing `words` makes the Agent ask this question and answer with the chosen option. */
  asks?: { words: string; question: string; options: readonly string[]; callId?: string };
  /** Exposes gates for native request withdrawal, abort acknowledgement and the next reply. */
  stopOpenRequest?: boolean;
  /** Keeps the conversations in a file across restarts, as `echo` does. */
  keepConversations?: boolean;
  /** Routes a configured HTTPS Provider to the closed-network test vendor. */
  responsesFixture?: { baseUrl: string; url: string };
}): Promise<void> {
  const script = join(directory, 'fake-opencode-native.mjs');
  const version = options?.dialect === 'v2' ? '2.6.7' : options?.accountLimit ? '1.19.6' : '1.2.27';
  await writeFile(script, String.raw`
import { randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createInterface } from 'node:readline';

if (process.argv.includes('--version')) {
  console.log('${version}');
  process.exit(0);
}
const config = JSON.parse(process.env.OPENCODE_CONFIG_CONTENT ?? '{}');
const v2 = ${options?.dialect === 'v2'};
const echo = ${Boolean(options?.echo)};
const keeps = echo || ${options?.keepConversations === true};
const store = new URL('./native-opencode-store.json', import.meta.url);
const sessions = new Map();
// Conversations this process is writing to. As with OpenCode's database, every process sees what another one kept.
const writing = new Map();
const load = (updatedId) => {
  if (!keeps || !existsSync(store)) return;
  for (const [id, kept] of JSON.parse(readFileSync(store, 'utf8'))) if (id !== updatedId && !writing.get(id)) sessions.set(id, kept);
};
load();
// The daemon's ACP reachability probe reads the same persisted conversations as serve.
if (process.argv.includes('acp')) {
  for await (const line of createInterface({ input: process.stdin })) {
    const { id, method, params } = JSON.parse(line);
    if (id === undefined) continue;
    const outcome = method === 'initialize'
      ? { result: { protocolVersion: 1, authMethods: [], agentCapabilities: { loadSession: true } } }
      : method !== 'session/load'
        ? { error: { code: -32601, message: 'Method not found' } }
        : sessions.has(params?.sessionId)
          ? { result: {} }
          : { error: { code: -32602, message: 'Session not found' } };
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, ...outcome }) + '\n');
  }
  process.exit(0);
}
const portAt = process.argv.indexOf('--port');
if (!process.argv.includes('serve') || portAt < 0) process.exit(1);
const port = Number(process.argv[portAt + 1]);

const save = (updatedId) => {
  if (!keeps) return;
  load(updatedId);
  const next = new URL('./native-opencode-store.' + process.pid + '.json', import.meta.url);
  writeFileSync(next, JSON.stringify([...sessions]));
  renameSync(next, store);
};
const frame = (type, data) => v2
  ? { type, id: 'evt_' + randomUUID(), ...(type === 'server.connected' ? {} : { created: Date.now() }), data }
  : { type, properties: data };
const publish = (type, data) => {
  for (const subscriber of subscribers) subscriber.write('data: ' + JSON.stringify(frame(type, data)) + '\n\n');
};
const v2Row = ({ info, parts }) => {
  const identity = { id: info.id, type: info.role, time: info.time };
  if (info.role === 'user') return { ...identity, text: parts.map(part => part.text).join('\n') };
  if (info.role === 'idle') return { ...identity, outcome: info.outcome, error: info.error };
  return { ...identity, agent: 'build', model: { id: info.modelID, providerID: info.providerID },
    finish: info.finish, error: info.error, tokens: info.tokens, cost: 0,
    content: parts.map(({ type, text }) => ({ type, text })) };
};
const running = new Set();
const subscribers = new Set();
const rateLimitedModelId = ${JSON.stringify(options?.rateLimitedModelId ?? null)};
const rateLimitedPrompt = ${JSON.stringify(options?.rateLimitedPrompt ?? null)};
const accountLimit = ${JSON.stringify(options?.accountLimit ?? null)};
const auditNativeSessions = ${options?.auditNativeSessions === true};
const nativeReply = ${JSON.stringify(options?.nativeReply ?? null)};
const nativeVendor = ${JSON.stringify(options?.nativeVendor ?? null)};
const declaredModel = nativeReply?.modelId ?? nativeVendor?.modelId ?? rateLimitedModelId${typeof options?.echo === 'object' ? " ?? 'fixture/echo'" : ''};
const nativeModelSeparator = declaredModel?.indexOf('/') ?? -1;
const nativeProviderId = declaredModel?.slice(0, nativeModelSeparator);
const nativeModelId = declaredModel?.slice(nativeModelSeparator + 1);
const providerCredentialKeys = ${JSON.stringify(OPENCODE_PROVIDER_OWNED_ENV_KEYS.filter(key => key !== OPENCODE_CONFIG_CONTENT_ENV_KEY))};
const expandEnvironment = value => value?.replace(/\{env:([^}]+)\}/g, (_match, key) => process.env[key] ?? '');
const slowAnswer = ${JSON.stringify(options?.slowAnswer ?? null)};
const asks = ${JSON.stringify(options?.asks ?? null)};
const stopOpenRequest = ${options?.stopOpenRequest === true};
const questions = new Map();
const permissions = new Map();
const gates = new Map();
const aborts = new Set();
const audit = (event, details) => appendFileSync(new URL('./native-opencode-stop.log', import.meta.url),
  JSON.stringify({ event, port, pid: process.pid, ...details }) + '\n');
const hold = key => new Promise(resolve => gates.set(key, resolve));
const withdraw = (sessionID, kind, pending) => {
  for (const [requestID, entry] of pending) {
    if (entry.request.sessionID !== sessionID) continue;
    pending.delete(requestID);
    audit(kind + ' withdrawn', { sessionId: sessionID });
    publish(kind === 'question' ? 'question.rejected' : 'permission.replied',
      { sessionID, requestID, ...(kind === 'permission' ? { reply: 'reject' } : {}) });
    entry.resolve(null);
  }
};
// As OpenCode does: its question tool runs in the conversation until somebody answers.
const ask = async (sessionID, opened) => {
  const input = { questions: [{ question: asks.question, header: 'Choice', options: asks.options.map(label => ({ label, description: 'Use ' + label })) }] };
  const start = Date.now();
  const part = { id: 'prt_' + randomUUID(), sessionID, messageID: opened.info.id, type: 'tool', tool: 'question', callID: asks.callId ?? 'call_' + randomUUID(),
    state: { status: 'running', input, time: { start } } };
  const tell = () => { save(); publish('message.part.updated', { part }); };
  opened.parts.push(part);
  tell();
  const request = { id: 'que_' + randomUUID(), sessionID, questions: input.questions, tool: { messageID: opened.info.id, callID: part.callID } };
  const answers = await new Promise(resolve => {
    questions.set(request.id, { request, resolve });
    publish('question.asked', request);
  });
  if (answers === null) return null;
  part.state = { status: 'completed', input, output: 'Answered', title: 'Asked 1 question', metadata: { answers }, time: { start, end: Date.now() } };
  tell();
  return { providerId: 'fixture', model: 'echo', text: 'Chosen ' + (answers[0]?.[0] ?? 'nothing') };
};
const responsesFixture = ${JSON.stringify(options?.responsesFixture ?? null)};
const vendorReply = async (input, requestedModel) => {
  if (slowAnswer && input.includes(slowAnswer.words)) await new Promise(resolve => setTimeout(resolve, slowAnswer.ms));
  if (echo) return { providerId: 'fixture', model: 'echo', text: 'Answer to ' + input };
  const slash = config.model?.indexOf('/') ?? -1;
  const providerId = requestedModel?.providerID ?? config.model?.slice(0, slash) ?? (nativeVendor ? nativeProviderId : undefined);
  const model = requestedModel?.modelID ?? config.model?.slice(slash + 1) ?? (nativeVendor ? nativeModelId : undefined);
  const provider = config.provider?.[providerId];
  if (nativeVendor && providerId + '/' + model === nativeVendor.modelId) {
    const response = await fetch(nativeVendor.url, { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ input, apiKey: expandEnvironment(provider?.options?.apiKey) || null }) });
    if (response.status === 401) {
      return { providerId, model, text: '', error: { name: 'APIError', data: {
        statusCode: 401, message: 'Unauthorized', responseBody: await response.text(), isRetryable: false,
      } } };
    }
    if (!response.ok) throw new Error('Synthetic upstream refused with status ' + response.status);
    return { providerId, model, text: (await response.json()).output[0].content[0].text };
  }
  if (nativeReply && providerId + '/' + model === nativeReply.modelId) {
    const providerEnvironmentPresent = Object.keys(config.provider ?? {}).length > 0
      || providerCredentialKeys.some(key => Object.hasOwn(process.env, key));
    appendFileSync(new URL('./native-opencode-isolation.log', import.meta.url),
      JSON.stringify({ modelId: nativeReply.modelId, providerEnvironmentPresent }) + '\n');
    return { providerId, model, text: nativeReply.text };
  }
  if (!provider?.options?.baseURL || !model) throw new Error('Missing selected native Provider configuration');
  const chat = provider.npm === '@ai-sdk/openai-compatible';
  const headers = { 'content-type': 'application/json' };
  if (provider.options.apiKey) headers.authorization = 'Bearer ' + expandEnvironment(provider.options.apiKey);
  for (const [name, value] of Object.entries(provider.options.headers ?? {})) {
    headers[name] = expandEnvironment(value);
  }
  if (responsesFixture && provider.options.baseURL !== responsesFixture.baseUrl) {
    throw new Error('Configured Provider address differs from the selected fixture address');
  }
  const request = await fetch(responsesFixture?.url ?? provider.options.baseURL.replace(/\/$/, '') + (chat ? '/chat/completions' : '/responses'), {
    method: 'POST', headers,
    body: JSON.stringify(chat ? { model, messages: [{ role: 'user', content: input }] } : { model, input }),
  });
  if (!request.ok) throw new Error('Synthetic upstream refused with status ' + request.status);
  const reply = await request.json().catch(() => { throw new Error('Synthetic upstream response is not JSON'); });
  const text = chat ? reply.choices?.[0]?.message?.content : reply.output?.[0]?.content?.[0]?.text;
  if (typeof text !== 'string') throw new Error('Synthetic upstream response lacks the selected protocol text');
  return { providerId, model, text };
};
createServer(async (request, response) => {
  const path = new URL(request.url, 'http://localhost').pathname.replace(v2 ? /^\/api(?=\/)/ : /^$/, '');
  if (path.startsWith('/session')) load();
  const reply = (value, status = 200) => response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(value));
  const payload = async () => {
    let body = '';
    for await (const chunk of request) body += chunk;
    return JSON.parse(body);
  };
  if (stopOpenRequest && request.method === 'POST' && path.startsWith('/fixture/')) {
    const { sessionId } = await payload();
    const gate = path.slice('/fixture/'.length);
    if (gate === 'withdraw') {
      withdraw(sessionId, 'question', questions);
      withdraw(sessionId, 'permission', permissions);
    } else {
      const key = gate + ':' + sessionId;
      const release = gates.get(key);
      if (!release) return reply(false, 404);
      gates.delete(key);
      release();
    }
    return reply(true);
  }
  const location = { directory: process.cwd() };
  if (v2 && path === '/info') return reply({ version: '${version}', pid: process.pid,
    urls: ['http://127.0.0.1:' + port], paths: { config: process.cwd() } });
  if (v2 && path === '/session/active') return reply({ data: Object.fromEntries([...running].map(id => [id, { type: 'running' }])) });
  if (v2 && path === '/model/default') return reply({ location, data: { id: nativeModelId, providerID: nativeProviderId } });
  if (v2 && path === '/provider') return reply({ location, data: [{ id: nativeProviderId }] });
  if (v2 && path === '/model') return reply({ location, data: [{
    id: nativeModelId, providerID: nativeProviderId, name: nativeModelId,
  }] });
  if (v2 && path === '/plugin') return reply({ location, data: [{ id: 'models-dev' }] });
  if (v2 && ['/permission/request', '/form', '/agent', '/command', '/skill'].includes(path)) {
    return reply({ location, data: [] });
  }
  if (v2 && request.method === 'POST' && path === '/fixture/vendor/responses') {
    const { input: text } = await payload();
    const account = request.headers.authorization?.replace(/^Bearer /, '');
    const sessionId = request.headers['x-fixture-session'];
    appendFileSync(new URL('./native-opencode-account-wire.log', import.meta.url), JSON.stringify({ sessionId, account, text }) + '\n');
    if (accountLimit.exhaustedPrompts.some(prompt => text.trimEnd().endsWith(prompt))) {
      if (accountLimit.retryAfterMs !== undefined) {
        response.setHeader('retry-after', accountLimit.retryAfterMs / 1000);
        return reply({ error: { message: accountLimit.message, code: 'rate_limit_exceeded' } }, 429);
      }
      return reply({ error: { message: accountLimit.message, code: 'insufficient_quota' } }, 429);
    }
    return reply({ text: nativeReply.text });
  }
  if (path === '/global/health') return reply({ healthy: true, version: '${version}' });
  if (path === '/event' || path === '/global/event') {
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    response.write('data: ' + JSON.stringify(frame('server.connected', {})) + '\n\n');
    subscribers.add(response);
    response.once('close', () => subscribers.delete(response));
    return;
  }
  if (request.method === 'POST' && path === '/session') {
    const now = Date.now();
    const session = { id: 'ses_' + randomUUID(), projectID: 'fixture', directory: process.cwd(),
      title: 'Synthetic OpenCode Session', version: '1.2.27', time: { created: now, updated: now } };
    sessions.set(session.id, { session, messages: [] });
    save();
    if (auditNativeSessions) {
      const separator = config.model?.indexOf('/') ?? -1;
      const provider = separator < 0 ? undefined : config.provider?.[config.model.slice(0, separator)];
      appendFileSync(new URL('./native-opencode-sessions.log', import.meta.url), JSON.stringify({
        modelId: separator < 0 ? null : config.model.slice(separator + 1), baseUrl: provider?.options?.baseURL ?? null,
      }) + '\n');
    }
    return reply(v2 ? { data: { id: session.id, location } } : session);
  }
  if (path === '/session/status' || path === '/global/config') return reply({});
  if (path === '/provider') {
    if (!nativeProviderId || !nativeModelId) return reply({ all: [], connected: [], default: {} });
    return reply({
      all: [{ id: nativeProviderId, models: { [nativeModelId]: { id: nativeModelId } } }],
      connected: [nativeProviderId],
      default: { [nativeProviderId]: nativeModelId },
    });
  }
  if (path === '/session') return reply(v2
    ? { data: [...sessions.keys()].map(id => ({ id, location })) }
    : [...sessions.values()].map(item => item.session));
  if (path === '/mcp' && request.method === 'POST') return reply({ [(await payload()).name]: { status: 'connected' } });
  if (path.endsWith('/disconnect')) return reply(true);
  if (v2 && path.endsWith('/interrupt')) {
    const sessionID = path.split('/')[2];
    const interrupted = running.delete(sessionID);
    if (interrupted) publish('session.execution.interrupted', { sessionID, reason: 'user' });
    return reply({ interrupted });
  }
  if (path.endsWith('/abort')) {
    const sessionId = path.split('/')[2];
    const retryKey = 'retry:' + sessionId;
    gates.get(retryKey)?.(null);
    gates.delete(retryKey);
    if (stopOpenRequest) {
      audit('abort', { sessionId });
      if (!aborts.has(sessionId)) {
        aborts.add(sessionId);
        await hold('abort:' + sessionId);
      }
      audit('abort acknowledged', { sessionId });
    }
    return reply(true);
  }
  if (path === '/question') return reply([...questions.values()].map(open => open.request));
  if (stopOpenRequest && path === '/permission') return reply([...permissions.values()].map(open => open.request));
  if (stopOpenRequest && ['/agent', '/command', '/skill'].includes(path)) return reply([]);
  const [, questionId, decision] = /^\/question\/([^/]+)\/(reply|reject)$/.exec(path) ?? [];
  if (questionId) {
    const open = questions.get(questionId);
    if (!open) return reply({}, 404);
    const response = await payload();
    const answers = decision === 'reply' ? response.answers : [];
    if (stopOpenRequest) audit('request response', { path, sessionId: open.request.sessionID });
    questions.delete(questionId);
    publish(decision === 'reply' ? 'question.replied' : 'question.rejected', { sessionID: open.request.sessionID, requestID: questionId, answers });
    open.resolve(answers);
    return reply(true);
  }
  const [, permissionId, permissionDecision] = /^\/permission\/([^/]+)\/(reply|reject)$/.exec(path) ?? [];
  if (permissionId) {
    const open = permissions.get(permissionId);
    if (!open) return reply({}, 404);
    const response = await payload();
    const nativeReply = typeof response.reply === 'string' ? response.reply : null;
    if (stopOpenRequest) audit('request response', { path, sessionId: open.request.sessionID, reply: nativeReply });
    permissions.delete(permissionId);
    publish(permissionDecision === 'reply' ? 'permission.replied' : 'permission.rejected', {
      sessionID: open.request.sessionID, requestID: permissionId, reply: nativeReply,
    });
    open.resolve({ providerId: 'fixture', model: 'echo', text: nativeReply === 'once' ? 'Permission allowed' : 'Permission rejected' });
    return reply(true);
  }
  const [, sessionId, operation, messageIdFromPath] = /^\/session\/([^/]+)(?:\/([^/]+)(?:\/([^/]+))?)?$/.exec(path) ?? [];
  const active = sessions.get(sessionId);
  if (!active) return reply({}, 404);
  if (!operation) {
    if (v2 && request.method === 'PATCH') return response.writeHead(204).end();
    return reply(v2 ? { data: { id: sessionId, location, model: active.model } } : active.session);
  }
  if (v2 && operation === 'model' && request.method === 'POST') {
    active.model = (await payload()).model;
    save(sessionId);
    return response.writeHead(204).end();
  }
  if (v2 && operation === 'agent' && request.method === 'POST') return response.writeHead(204).end();
  if (operation === 'todo' || operation === 'children') return reply([]);
  if (operation === 'message' && request.method === 'GET') {
    if (!messageIdFromPath) {
      reply(v2 ? { data: active.messages.map(v2Row) } : active.messages);
      const terminalKey = 'terminal:' + sessionId;
      gates.get(terminalKey)?.();
      gates.delete(terminalKey);
      return;
    }
    const message = active.messages.find(row => row.info.id === decodeURIComponent(messageIdFromPath));
    return message ? reply(v2 ? { data: v2Row(message) } : message) : reply({}, 404);
  }
  if (operation !== (v2 ? 'prompt' : 'message')) return reply({}, 404);
  writing.set(sessionId, (writing.get(sessionId) ?? 0) + 1);
  const body = await payload();
  const prompt = v2 ? { messageID: body.id, parts: [{ type: 'text', text: body.text }],
    model: active.model && { modelID: active.model.id, providerID: active.model.providerID } } : body;
  const text = prompt.parts.filter(part => part.type === 'text').map(part => part.text).join('\n');
  if (stopOpenRequest) audit('prompt', { sessionId, text });
  if (accountLimit && !v2) {
    const account = expandEnvironment(config.provider?.[nativeProviderId]?.options?.apiKey);
    appendFileSync(new URL('./native-opencode-account-wire.log', import.meta.url), JSON.stringify({ sessionId, account, text }) + '\n');
  }
  // As OpenCode does: the question and the still empty answer are in the conversation from the start.
  const begin = (providerID, modelID) => {
    const now = Date.now();
    const userId = prompt.messageID ?? 'msg_' + randomUUID();
    active.messages.push({ info: { id: userId, sessionID: sessionId, role: 'user',
      time: { created: now }, agent: 'build', model: { providerID, modelID } },
      parts: prompt.parts.map(part => ({ ...part, id: 'prt_' + randomUUID(), messageID: userId, sessionID: sessionId })) });
    const opened = { info: { id: 'msg_' + randomUUID(), sessionID: sessionId, parentID: userId, role: 'assistant',
      time: { created: now }, modelID, providerID, mode: 'build', path: { cwd: process.cwd(), root: process.cwd() }, cost: 0,
      tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } } }, parts: [] };
    active.messages.push(opened);
    return opened;
  };
  try {
    if (v2) {
      const sessionID = sessionId;
      const { providerID = nativeProviderId, modelID = nativeModelId } = prompt.model ?? {};
      const { info, parts } = begin(providerID, modelID);
      const assistantMessageID = info.id;
      const user = active.messages.find(message => message.info.id === info.parentID);
      const inbox = { id: user.info.id, sessionID, time: user.info.time, type: 'user', payload: { text }, delivery: 'steer' };
      reply({ data: inbox });
      running.add(sessionID);
      publish('session.execution.started', { sessionID });
      publish('session.inbox.delivered', { sessionID, inboxID: inbox.id });
      publish('session.step.started', { sessionID, assistantMessageID, agent: 'build',
        model: { id: modelID, providerID }, started: Date.now() });
      save();
      const account = expandEnvironment(config.provider?.[providerID]?.options?.apiKey);
      const vendor = await fetch('http://127.0.0.1:' + port + '/fixture/vendor/responses', {
        method: 'POST',
        headers: { authorization: 'Bearer ' + account, 'content-type': 'application/json', 'x-fixture-session': sessionID },
        body: JSON.stringify({ model: modelID, input: text }),
      });
      const result = await vendor.json();
      if (vendor.status === 429) {
        const retryAfter = vendor.headers.get('retry-after');
        if (retryAfter === null) {
          const error = { type: 'api', message: result.error.message, status: vendor.status,
            responseBodyPreview: JSON.stringify(result) };
          info.finish = 'error';
          info.error = error;
          info.time.completed = Date.now();
          active.messages.push({ info: { id: 'msg_' + randomUUID(), role: 'idle',
            time: { created: Date.now() }, outcome: 'failed', error }, parts: [] });
          running.delete(sessionID);
          save();
          publish('session.step.failed', { sessionID, assistantMessageID, error });
          publish('session.execution.failed', { sessionID, error });
        } else {
          const retryAfterMs = Number(retryAfter) * 1000;
          const error = { type: 'provider.rate-limit', message: result.error.message, status: vendor.status,
            retryAfterMs, response: { body: JSON.stringify(result) } };
          // The failed step enters a retry. The execution and its assistant are still open.
          publish('session.step.failed', { sessionID, assistantMessageID, error });
          publish('session.retry.scheduled', { sessionID, assistantMessageID,
            error, attempt: 2, at: Date.now() + retryAfterMs });
        }
      } else {
        info.finish = 'stop';
        info.time.completed = Date.now();
        parts.push({ type: 'text', text: result.text });
        active.messages.push({ info: { id: 'msg_' + randomUUID(), role: 'idle',
          time: { created: Date.now() }, outcome: 'succeeded' }, parts: [] });
        running.delete(sessionID);
        save();
        publish('session.execution.succeeded', { sessionID });
      }
      return;
    }
    const opened = echo ? begin('fixture', 'echo') : null;
    if (opened) {
      save();
      // It also tells its listeners at once that it works, long before there is an answer.
      publish('message.updated', { info: active.messages.find(message => message.info.id === opened.info.parentID).info });
      publish('session.status', { sessionID: sessionId, status: { type: 'busy' } });
      publish('message.updated', { info: opened.info });
    }
    const selectedModelId = prompt.model && prompt.model.providerID + '/' + prompt.model.modelID;
    const exhausted = accountLimit !== null && accountLimit.exhaustedPrompts.some(prompt => text.trimEnd().endsWith(prompt));
    const rateLimited = exhausted || (rateLimitedModelId !== null && selectedModelId === rateLimitedModelId
      && (rateLimitedPrompt === null || text.includes(rateLimitedPrompt)));
    // Permission and question occurrences have different V1 withdrawal events in OpenCode 1.19.6.
    const askPermission = async () => {
      const input = { command: 'printf native_probe' };
      const id = 'per_' + randomUUID();
      const callID = 'call_' + randomUUID();
      const start = Date.now();
      const part = { id: 'prt_' + randomUUID(), sessionID: sessionId, messageID: opened.info.id, type: 'tool', tool: 'bash',
        callID, state: { status: 'running', input, time: { start } } };
      opened.parts.push(part);
      save();
      publish('message.part.updated', { part });
      const request = { id, sessionID: sessionId, permission: 'bash', always: ['printf *'], patterns: [input.command],
        metadata: input, tool: { messageID: opened.info.id, callID } };
      const answer = await new Promise(resolve => {
        permissions.set(id, { request, resolve });
        publish('permission.asked', request);
      });
      if (answer === null) return null;
      const time = { start, end: Date.now() };
      part.state = answer.text === 'Permission allowed'
        ? { status: 'completed', input, time, output: 'native_probe', title: 'Run native probe', metadata: {} }
        : { status: 'error', input, time, error: 'The user rejected this tool call.' };
      save();
      publish('message.part.updated', { part });
      return answer;
    };
    if (stopOpenRequest && text.includes('next reply')) await hold('answer:' + sessionId);
    const answer = rateLimited
      ? { providerId: nativeProviderId, model: nativeModelId, text: '' }
      : opened && stopOpenRequest && text.includes('open permission') ? await askPermission()
      : opened && asks && text.includes(asks.words) ? await ask(sessionId, opened)
      : await vendorReply(text, prompt.model);
    if (answer === null) {
      // The aborted HTTP prompt no longer belongs to the new turn.
      return reply(opened);
    }
    const { info } = opened ?? begin(answer.providerId, answer.model);
    const { id: messageId, parentID: userId } = info;
    if (exhausted) {
      save();
      publish('message.updated', { info: active.messages.find(message => message.info.id === userId).info });
      // OpenCode 1.19.6 emits the vendor text alone while retrying. The terminal assistant supplies providerID.
      publish('session.status', { sessionID: sessionId,
        status: { type: 'retry', attempt: accountLimit.retryAfterMs ? 2 : 1,
          next: Date.now() + (accountLimit.retryAfterMs ?? 2000), message: accountLimit.message } });
      if (accountLimit.retryAfterMs) {
        await hold('retry:' + sessionId);
        return reply({ info, parts: [] });
      }
    }
    const error = { name: 'APIError', data: { statusCode: 429, isRetryable: true,
      ...(exhausted ? { message: accountLimit.message,
        responseBody: JSON.stringify({ error: { code: 'insufficient_quota', message: accountLimit.message } }) } : {}) } };
    if (exhausted) {
      // In V1 the error and idle event may precede the terminal assistant write. Let the
      // host see that incomplete inventory once, then persist and announce the assistant.
      const inventoryRead = hold('terminal:' + sessionId);
      publish('session.error', { sessionID: sessionId, error });
      publish('session.idle', { sessionID: sessionId });
      await inventoryRead;
    }
    const now = Date.now();
    const assistant = { info: { id: messageId, sessionID: sessionId, parentID: userId, role: 'assistant',
      time: { created: info.time.created, completed: now }, modelID: answer.model, providerID: answer.providerId,
      mode: 'build', path: { cwd: process.cwd(), root: process.cwd() }, cost: 0,
      tokens: { input: 1, output: 1, reasoning: 0, cache: { read: 0, write: 0 } },
      ...(rateLimited || answer.error ? { error: answer.error ?? error } : { finish: 'stop' }) },
      parts: rateLimited || answer.error ? [] : [...(opened?.parts ?? []), { id: 'prt_' + randomUUID(), sessionID: sessionId, messageID: messageId, type: 'text', text: answer.text }] };
    active.messages[active.messages.findIndex(message => message.info.id === messageId)] = assistant;
    save();
    if (stopOpenRequest && !rateLimited) audit('answer', { sessionId, text: answer.text });
    if (echo) {
      appendFileSync(new URL('./native-opencode-prompts.log', import.meta.url), JSON.stringify({ sessionId, text }) + '\n');
      save();
      publish('message.part.updated', { part: assistant.parts.at(-1) });
      publish('message.updated', { info: assistant.info });
      publish('session.idle', { sessionID: sessionId });
    }
    if (nativeVendor) {
      if (answer.error) publish('session.error', { sessionID: sessionId, error: answer.error });
      else publish('message.part.updated', { part: assistant.parts.at(-1) });
      publish('message.updated', { info: assistant.info });
      publish('session.idle', { sessionID: sessionId });
    }
    if (rateLimited) {
      if (exhausted) publish('message.updated', { info: assistant.info });
      else {
        publish('session.error', { sessionID: sessionId, error });
        publish('session.idle', { sessionID: sessionId });
      }
      appendFileSync(new URL('./native-opencode-rate-limit.log', import.meta.url),
        JSON.stringify({ sessionId, userId, selectedModelId, input: text }) + '\n');
    }
    return reply(assistant);
  } catch (error) {
    const reason = error.message === 'Missing selected native Provider configuration' ? 'missing_provider'
      : /^Synthetic upstream (?:refused with status \d{3}|response is not JSON|response lacks the selected protocol text)$/.test(error.message) ? error.message
      : error.message === 'fetch failed' ? 'fetch_failed' : 'provider_response_unavailable';
    appendFileSync(new URL('./native-opencode-failures.log', import.meta.url), reason + '\n');
    if (response.headersSent) {
      publish('session.execution.failed', { sessionID: sessionId, error: { message: error.message } });
      return;
    }
    return reply({ error: error.message }, 502);
  } finally {
    writing.set(sessionId, writing.get(sessionId) - 1);
  }
}).listen(port, '127.0.0.1');
`);
  const quote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";
  writeExecutableShimSync({ dir: directory, fileName: process.platform === 'win32' ? 'opencode.cmd' : 'opencode',
    contents: process.platform === 'win32' ? `@echo off\r\n"${process.execPath}" "${script}" %*\r\n`
      : `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(script)} "$@"\n` });
}
