import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createServer } from 'node:https';
import { gunzipSync, zstdDecompressSync } from 'node:zlib';

export const poolClaudeScopes = [
  'user:inference', 'user:profile', 'user:sessions:claude_code', 'user:mcp_servers', 'user:file_upload',
];

export function fakePoolIdentity(account: string) {
  return { accountId: `acct-${account}`, email: `${account}@example.test` };
}

export function fakePoolOAuthValues(backend: 'claude' | 'codex', account: string): Record<string, string> & { accessToken: string } {
  const identity = fakePoolIdentity(account);
  const expiresAt = Math.floor(Date.now() / 1000) + 3600;
  const shared = {
    providerAccountId: identity.accountId, providerEmail: identity.email, expiresAtMs: String(expiresAt * 1000),
    refreshToken: `fixture-refresh-${account}`,
  };
  if (backend === 'claude') return {
    ...shared, accessToken: `sk-ant-oat01-fixture-${account}`, tokenType: 'Bearer',
    organizationUuid: `org-${account}`, scopes: JSON.stringify(poolClaudeScopes),
  };
  const claims = {
    jti: account, exp: expiresAt, iat: expiresAt - 3600, iss: 'https://auth.openai.com', email: identity.email,
    'https://api.openai.com/auth': {
      chatgpt_account_id: identity.accountId, chatgpt_user_id: `user-${account}`,
      user_id: `user-${account}`, chatgpt_plan_type: 'plus',
    },
    'https://api.openai.com/profile': { email: identity.email, email_verified: true },
  };
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const token = (body: object) => `${encode({ alg: 'RS256', typ: 'JWT' })}.${encode(body)}.Zml4dHVyZQ`;
  return { ...shared, accessToken: token(claims), idToken: token({ ...claims, aud: ['app_EMoamEEZ73f0CkXaXp7hrann'] }) };
}

function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : {};
}

function claudeConversation(body: Record<string, unknown>, request: IncomingMessage): string | undefined {
  const header = request.headers['x-claude-code-session-id'];
  if (typeof header === 'string') return header;
  const user = record(body.metadata).user_id;
  if (typeof user !== 'string') return undefined;
  if (!user.startsWith('{')) return user.match(/_session_([a-f0-9-]+)$/i)?.[1];
  const id = record(JSON.parse(user)).session_id;
  return typeof id === 'string' ? id : undefined;
}

async function readBody(request: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(Buffer.from(chunk));
  const raw = Buffer.concat(chunks);
  if (!raw.length) return {};
  const encoding = request.headers['content-encoding'];
  const body = encoding === 'zstd' ? zstdDecompressSync(raw) : encoding === 'gzip' ? gunzipSync(raw) : raw;
  return record(JSON.parse(body.toString()));
}

function json(response: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) {
  response.writeHead(status, { 'content-type': 'application/json', 'request-id': randomUUID(), ...headers });
  response.end(JSON.stringify(body));
}

function streamReply(response: ServerResponse, model: string, text: string, claude: boolean, stream: boolean) {
  const id = randomUUID();
  if (stream) response.writeHead(200, {
    'content-type': 'text/event-stream', 'cache-control': 'no-cache', 'request-id': id,
  });
  const send = (type: string, fields: object = {}) => {
    if (stream) response.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...fields })}\n\n`);
  };
  if (claude) {
    const usage = { input_tokens: 100, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 1 };
    const message = {
      id: `msg_${id}`, type: 'message', role: 'assistant', model, content: [], stop_reason: null, stop_sequence: null, usage,
    };
    send('message_start', { message });
    send('content_block_start', { index: 0, content_block: { type: 'text', text: '' } });
    send('content_block_delta', { index: 0, delta: { type: 'text_delta', text } });
    send('content_block_stop', { index: 0 });
    send('message_delta', { delta: { stop_reason: 'end_turn', stop_sequence: null }, usage });
    send('message_stop');
    if (!stream) return json(response, 200, { ...message, content: [{ type: 'text', text }], stop_reason: 'end_turn' });
  } else {
    const initial = {
      id: `resp_${id}`, object: 'response', created_at: Math.floor(Date.now() / 1000),
      status: 'in_progress', model, output: [],
    };
    const part = { type: 'output_text', text, annotations: [] };
    const item = { type: 'message', id: `msg_${id}`, role: 'assistant', content: [part] };
    const position = { item_id: item.id, output_index: 0, content_index: 0 };
    const usage = {
      input_tokens: 100, input_tokens_details: { cached_tokens: 0 },
      output_tokens: 1, output_tokens_details: { reasoning_tokens: 0 }, total_tokens: 101,
    };
    const completed = { ...initial, status: 'completed', output: [item], usage };
    send('response.created', { response: initial });
    send('response.output_item.added', { output_index: 0, item: { ...item, content: [] } });
    send('response.content_part.added', { ...position, part: { ...part, text: '' } });
    send('response.output_text.delta', { ...position, delta: text });
    send('response.output_item.done', { output_index: 0, item });
    send('response.completed', { response: completed });
    if (!stream) return json(response, 200, completed);
  }
  response.end();
}

export async function startConnectedServicesPoolVendor(tls: { key: Buffer; cert: Buffer }) {
  const accountByToken = new Map<string, string>();
  const exhaustedApiKeys = new Set<string>();
  const modelGates = new Map<string, { matchesInput: (input: string) => boolean; arrived: () => void; released: Promise<void> }[]>();
  const quotaResets = new Map<string, number>();
  const turns: Array<{ account: string; input: string; status: number; model?: string; conversation?: string }> = [];
  const requests: Array<{ path: string; account: string | undefined; status: number }> = [];
  const server = createServer(tls, (request, response) => {
    response.once('finish', () => {
      requests.push({ path: request.url?.split('?')[0] ?? '', account: accountByToken.get(readToken(request)), status: response.statusCode });
    });
    void handle(request, response).catch((error: unknown) => {
      if (!response.headersSent) json(response, 400, { error: { message: 'Invalid fixture request' } });
      else response.destroy(error instanceof Error ? error : undefined);
    });
  });
  function readToken(request: IncomingMessage) {
    return request.headers.authorization?.replace(/^Bearer /i, '') ?? String(request.headers['x-api-key'] ?? '');
  }
  async function handle(request: IncomingMessage, response: ServerResponse) {
    const path = request.url?.split('?')[0] ?? '';
    const account = accountByToken.get(readToken(request));
    if (/\/api\/hello$|event_logging|server-urls/.test(path)) return json(response, 200, {});
    if (!account) return json(response, 401, { error: { type: 'authentication_error', message: 'Unknown fixture account' } });
    const identity = fakePoolIdentity(account);
    const now = Math.floor(Date.now() / 1000);
    const reset = quotaResets.get(account) ?? now;
    const limited = reset > now;
    if (request.method === 'POST' && /\/(messages|responses)$/.test(path)) {
      const claude = path.endsWith('/messages');
      const body = await readBody(request);
      const messages = body.messages ?? body.input;
      const input = JSON.stringify(Array.isArray(messages)
        ? messages.map(record).filter(message => message.role === 'user').map(message => message.content)
        : messages ?? '');
      const usesTools = (Array.isArray(body.tools) && body.tools.length > 0) ||
        (Array.isArray(messages) && messages.map(record).some(message => message.type === 'additional_tools'));
      if (usesTools) {
        const gate = modelGates.get(account)?.find(gate => gate.matchesInput(input));
        if (gate) {
          gate.arrived();
          await gate.released;
        }
      }
      const reset = quotaResets.get(account) ?? now;
      const limited = reset > now;
      const exhausted = exhaustedApiKeys.has(account);
      const status = exhausted && claude ? 400 : limited || exhausted ? 429 : 200;
      if (usesTools) turns.push({
        account, input, status, ...(typeof body.model === 'string' ? { model: body.model } : {}), ...(claude ? { conversation: claudeConversation(body, request) } : {}),
      });
      if (exhausted && claude) return json(response, 400, {
        type: 'error', error: { type: 'invalid_request_error', message: 'Your credit balance is too low to access the Anthropic API.' },
      });
      if (exhausted) return json(response, 429, {
        error: {
          message: 'You exceeded your current quota, please check your plan and billing details.',
          type: 'insufficient_quota', param: null, code: 'insufficient_quota',
        },
      });
      if (limited) {
        if (claude) return json(response, 429, {
          type: 'error', error: { type: 'rate_limit_error', message: "This request would exceed your account's rate limit. Please try again later." },
        }, {
          'retry-after': String(reset - now), 'x-should-retry': 'true',
          'anthropic-ratelimit-unified-status': 'rejected', 'anthropic-ratelimit-unified-reset': String(reset),
          'anthropic-ratelimit-unified-representative-claim': 'five_hour',
          'anthropic-ratelimit-unified-5h-status': 'rejected', 'anthropic-ratelimit-unified-5h-reset': String(reset),
          'anthropic-ratelimit-unified-5h-utilization': '1.0',
        });
        return json(response, 429, {
          error: { type: 'usage_limit_reached', message: 'The usage limit has been reached',
            plan_type: 'plus', resets_at: reset, resets_in_seconds: reset - now },
        }, {
          'x-codex-primary-used-percent': '100', 'x-codex-primary-window-minutes': '300',
          'x-codex-primary-reset-at': String(reset), 'x-codex-plan-type': 'plus',
        });
      }
      return streamReply(response, typeof body.model === 'string' ? body.model : 'fixture-model',
        `Answer from ${account}.`, claude, body.stream === true);
    }
    if (request.headers.host === 'openrouter.ai') {
      if (request.method === 'GET' && path === '/api/v1/key') {
        return json(response, 200, { data: { usage: 0, limit: 100 } });
      }
      if (request.method === 'GET' && (path === '/api/v1/models' || path === '/api/v1/models/user')) {
        return json(response, 200, { data: [{ id: 'openai/gpt-5.4', name: 'Gateway fixture', context_length: 128000 }] });
      }
      if (request.method === 'POST' && path === '/api/v1/chat/completions') {
        const body = await readBody(request);
        const messages = Array.isArray(body.messages) ? body.messages.map(record) : [];
        const input = JSON.stringify(messages.filter(message => message.role === 'user').map(message => message.content));
        turns.push({ account, input, status: 200 });
        response.writeHead(200, { 'content-type': 'text/event-stream' });
        const id = randomUUID();
        for (const [delta, finish] of [[{ role: 'assistant', content: `Answer from ${account}.` }, null], [{}, 'stop']]) {
          response.write('data: ' + JSON.stringify({
            id, created: now, model: body.model, object: 'chat.completion.chunk',
            choices: [{ index: 0, delta, finish_reason: finish }],
          }) + '\n\n');
        }
        response.end('data: [DONE]\n\n');
        return;
      }
    }
    if (path.endsWith('/wham/usage')) return json(response, 200, {
      user_id: `user-${account}`, account_id: identity.accountId, email: identity.email, plan_type: 'plus',
      rate_limit: {
        allowed: !limited, limit_reached: limited,
        primary_window: { used_percent: limited ? 100 : 10, limit_window_seconds: 18000,
          reset_after_seconds: limited ? reset - now : 9000, reset_at: limited ? reset : now + 9000 },
        secondary_window: { used_percent: 30, limit_window_seconds: 604800, reset_after_seconds: 400000, reset_at: now + 400000 },
      },
      credits: { has_credits: false, unlimited: false, balance: '0' },
    });
    if (path.includes('/wham/accounts/check')) return json(response, 200, {
      accounts: [{ id: identity.accountId, account_id: identity.accountId, name: account,
        structure: 'personal', plan_type: 'plus', can_access_with_session: true, is_deactivated: false,
        is_fedramp_compliant_workspace: false,
        workspace_backend_origin: 'https://chatgpt.com', backend_origin: 'https://chatgpt.com',
        chatgpt_backend_origin: 'https://chatgpt.com', profile_picture_url: null, sso_connection_name: null,
        routing: { backend_origin: 'https://chatgpt.com' }, account_routing_override: 'NO_CONSTRAINT' }],
      account_ordering: [identity.accountId],
    });
    if (path.endsWith('/oauth/usage')) return json(response, 200, {
      five_hour: { utilization: limited ? 100 : 10, resets_at: new Date((limited ? reset : now + 9000) * 1000).toISOString() },
      seven_day: { utilization: 30, resets_at: new Date((now + 400000) * 1000).toISOString() },
      extra_usage: { is_enabled: false, monthly_limit: null, used_credits: null, utilization: null },
    });
    if (path.endsWith('/oauth/profile')) return json(response, 200, {
      account: { uuid: identity.accountId, full_name: account, display_name: account,
        email: identity.email, email_address: identity.email, has_claude_max: true, has_claude_pro: false },
      organization: { uuid: `org-${account}`, name: account, organization_type: 'claude_max',
        rate_limit_tier: 'default_claude_max_20x', billing_type: 'stripe_subscription', subscription_status: 'active' },
    });
    if (path.endsWith('/v1/models')) return json(response, 200, {
      data: [{ id: 'claude-opus-5-5', type: 'model', display_name: 'Claude Opus 5.5', created_at: '2026-10-01T00:00:00Z' }],
      has_more: false, first_id: null, last_id: null,
    });
    if (path.endsWith('/count_tokens')) return json(response, 200, { input_tokens: 100 });
    json(response, 404, { error: { type: 'not_found_error', message: 'Unknown fixture route' } });
  }
  server.on('upgrade', (request, socket) => {
    requests.push({ path: `UPGRADE ${request.url?.split('?')[0] ?? ''}`, account: accountByToken.get(readToken(request)), status: 426 });
    socket.end('HTTP/1.1 426 Upgrade Required\r\ncontent-length: 0\r\n\r\n');
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(443, '160.79.104.10', resolve);
  });
  return {
    requests,
    turns,
    addAccount(account: string, accessToken: string) { accountByToken.set(accessToken, account); },
    limit(account: string, resetAtMs: number) { quotaResets.set(account, Math.floor(resetAtMs / 1000)); },
    exhaustApiKey(account: string) { exhaustedApiKeys.add(account); },
    restoreApiKey(account: string) { exhaustedApiKeys.delete(account); },
    holdModelResponse(account: string, matchesInput: (input: string) => boolean) {
      const arrived = Promise.withResolvers<void>();
      const released = Promise.withResolvers<void>();
      const gates = modelGates.get(account) ?? [];
      gates.push({ matchesInput, arrived: arrived.resolve, released: released.promise });
      modelGates.set(account, gates);
      return { arrived: arrived.promise, release: released.resolve };
    },
    close() {
      server.closeAllConnections();
      return new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    },
  };
}
