import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { afterEach, describe, expect, it } from 'vitest';

import {
  CONNECTED_ACCOUNT_REQUEST_AUTH_CAPABILITY_PATH_ENV,
} from '@happier-dev/plugin-sdk/connected-accounts';

import { buildPiRequestAuthExtensionAssetSource } from './assets.js';
import {
  buildPiRequestAuthExtensionSource,
  type PiRequestAuthPurposeMap,
} from './source.js';
import { PI_REQUEST_AUTH_PROVIDER_MATERIALIZATIONS } from './purposes.js';

type TestEvent = Readonly<Record<string, unknown> & { type: string }>;

type TestStreamOptions = Readonly<{
  apiKey?: string;
  headers?: Readonly<Record<string, string | null>>;
  maxRetries?: number;
  onPayload?: (payload: unknown, model: unknown) => unknown | Promise<unknown>;
  onResponse?: (
    response: Readonly<{ status: number; headers: Readonly<Record<string, string>> }>,
    model: unknown,
  ) => void | Promise<void>;
  signal?: AbortSignal;
  transport?: string;
}>;

type TestProvider = Readonly<{
  id: string;
  baseUrl: string;
  auth: Readonly<Record<string, unknown>>;
  stream: (
    model: Readonly<Record<string, unknown>>,
    context: Readonly<Record<string, unknown>>,
    options?: TestStreamOptions,
  ) => AsyncIterable<TestEvent>;
  streamSimple: (
    model: Readonly<Record<string, unknown>>,
    context: Readonly<Record<string, unknown>>,
    options?: TestStreamOptions,
  ) => AsyncIterable<TestEvent>;
}>;

type TestRequestAuthClient = Readonly<{
  lookup: (input: Readonly<{ purpose: unknown; signal?: AbortSignal }>) => Promise<Readonly<{
    headers: Readonly<Record<string, string>>;
    facts: Readonly<Record<string, string | number | boolean>>;
    credentialContext: Readonly<Record<string, unknown>>;
  }>>;
  reportAuth: (input: Readonly<Record<string, unknown>>) => Promise<Readonly<{ status: string }>>;
  reportQuota: (input: Readonly<Record<string, unknown>>) => Promise<Readonly<{ status: string }>>;
}>;

type PiGeneratedTestState = {
  providers: readonly TestProvider[];
  requestAuth: TestRequestAuthClient;
};

declare global {
  // Test-only system-boundary state consumed by the generated extension fixtures.
  // eslint-disable-next-line no-var
  var __happierPiRequestAuthTest: PiGeneratedTestState | undefined;
}

const PURPOSES: PiRequestAuthPurposeMap = {
  anthropic: {
    consumer: { pluginId: 'happier.agent.pi', localId: 'pi' },
    purpose: 'anthropic-upstream',
  },
  'openai-codex': {
    consumer: { pluginId: 'happier.agent.pi', localId: 'pi' },
    purpose: 'openai-codex-upstream',
  },
};

const requestAuthProviders = ['anthropic', 'openai-codex'] as const;

const TEST_CLIENT_SOURCE = `
async function lookupConnectedAccountRequestAuth(input) {
  return globalThis.__happierPiRequestAuthTest.requestAuth.lookup(input);
}
async function reportConnectedAccountAuthFailure(input) {
  return globalThis.__happierPiRequestAuthTest.requestAuth.reportAuth(input);
}
async function reportConnectedAccountQuotaFailure(input) {
  return globalThis.__happierPiRequestAuthTest.requestAuth.reportQuota(input);
}
`;

function message(provider: string, stopReason: string, errorMessage?: string): Readonly<Record<string, unknown>> {
  return {
    role: 'assistant',
    content: [],
    api: provider === 'anthropic' ? 'anthropic-messages' : 'openai-codex-responses',
    provider,
    model: 'test-model',
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason,
    ...(errorMessage ? { errorMessage } : {}),
    timestamp: 1,
  };
}

function events(provider: string, values: readonly TestEvent[]): TestProvider['stream'] {
  return () => (async function* streamEvents() {
    yield* values;
  }());
}

function provider(
  id: string,
  stream: TestProvider['stream'],
  streamSimple: TestProvider['stream'] = stream,
): TestProvider {
  const providerId = id as keyof typeof PI_REQUEST_AUTH_PROVIDER_MATERIALIZATIONS;
  return {
    id,
    name: id,
    baseUrl: PI_REQUEST_AUTH_PROVIDER_MATERIALIZATIONS[providerId].origin,
    auth: { oauth: { name: 'ambient-must-not-survive' } },
    getModels: () => [],
    stream,
    streamSimple,
  } as unknown as TestProvider;
}

function testModel(
  providerId: keyof typeof PI_REQUEST_AUTH_PROVIDER_MATERIALIZATIONS,
): Readonly<Record<string, unknown>> {
  return {
    provider: providerId,
    id: 'test-model',
    baseUrl: PI_REQUEST_AUTH_PROVIDER_MATERIALIZATIONS[providerId].origin,
  };
}

function defaultRequestAuth(overrides: Partial<TestRequestAuthClient> = {}): TestRequestAuthClient {
  return {
    lookup: async () => ({
      headers: { authorization: 'Bearer lease-token' },
      facts: {},
      credentialContext: {
        account: {
          service: { pluginId: 'happier.connected-accounts', localId: 'service' },
          accountId: 'profile-1',
        },
        credentialRevision: 'revision-1',
      },
    }),
    reportAuth: async () => ({ status: 'current_unchanged' }),
    reportQuota: async () => ({ status: 'current_unchanged' }),
    ...overrides,
  };
}

async function writePiAiFixture(root: string): Promise<void> {
  const packageDir = join(root, 'node_modules', '@earendil-works', 'pi-ai');
  await mkdir(join(packageDir, 'providers'), { recursive: true });
  await writeFile(join(packageDir, 'package.json'), JSON.stringify({
    name: '@earendil-works/pi-ai',
    type: 'module',
    exports: {
      '.': './index.js',
      './providers/all': './providers/all.js',
    },
  }), 'utf8');
  await writeFile(join(packageDir, 'index.js'), `
export class AssistantMessageEventStream {
  constructor() {
    this.queue = [];
    this.waiters = [];
    this.done = false;
  }
  push(event) {
    if (this.done) return;
    if (event.type === "done" || event.type === "error") this.done = true;
    const waiter = this.waiters.shift();
    if (waiter) waiter({ value: event, done: false });
    else this.queue.push(event);
  }
  end() {
    this.done = true;
    for (const waiter of this.waiters.splice(0)) waiter({ value: undefined, done: true });
  }
  async *[Symbol.asyncIterator]() {
    while (true) {
      if (this.queue.length > 0) yield this.queue.shift();
      else if (this.done) return;
      else {
        const item = await new Promise((resolve) => this.waiters.push(resolve));
        if (item.done) return;
        yield item.value;
      }
    }
  }
}
export function createAssistantMessageEventStream() {
  return new AssistantMessageEventStream();
}
`, 'utf8');
  await writeFile(join(packageDir, 'providers', 'all.js'), `
export function builtinProviders() {
  return globalThis.__happierPiRequestAuthTest.providers;
}
`, 'utf8');
}

async function loadExtension(params: Readonly<{
  providers: readonly TestProvider[];
  requestAuth?: TestRequestAuthClient;
  purposes?: PiRequestAuthPurposeMap;
}>): Promise<readonly TestProvider[]> {
  const root = await mkdtemp(join(tmpdir(), 'happier-pi-request-auth-'));
  await writePiAiFixture(root);
  const extensionPath = join(root, 'extension.mjs');
  await writeFile(extensionPath, buildPiRequestAuthExtensionSource({
    purposes: params.purposes ?? PURPOSES,
    requestAuthClientSource: TEST_CLIENT_SOURCE,
  }), 'utf8');
  globalThis.__happierPiRequestAuthTest = {
    providers: params.providers,
    requestAuth: params.requestAuth ?? defaultRequestAuth(),
  };
  const extension = await import(`${pathToFileURL(extensionPath).href}?${Math.random()}`);
  const registered: TestProvider[] = [];
  await extension.default({
    registerProvider(candidate: TestProvider) {
      registered.push(candidate);
    },
  });
  return registered;
}

async function collect(stream: AsyncIterable<TestEvent>): Promise<TestEvent[]> {
  const result: TestEvent[] = [];
  for await (const event of stream) result.push(event);
  return result;
}

afterEach(() => {
  delete globalThis.__happierPiRequestAuthTest;
});

describe('buildPiRequestAuthExtensionSource', () => {
  it('executes the assembled asset through its file-backed request-auth transport', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-pi-request-auth-asset-'));
    const capabilityPath = join(root, 'request-auth-capability.json');
    const capability = 'a'.repeat(43);
    const previousCapabilityPath =
      process.env[CONNECTED_ACCOUNT_REQUEST_AUTH_CAPABILITY_PATH_ENV];
    const previousFetch = globalThis.fetch;
    try {
      await writePiAiFixture(root);
      await writeFile(capabilityPath, JSON.stringify({
        v: 2,
        materializationId: 'asset-runtime-test',
        subjectScopeDigest: 'd'.repeat(64),
        capability,
        httpPort: 43210,
      }), 'utf8');
      process.env[CONNECTED_ACCOUNT_REQUEST_AUTH_CAPABILITY_PATH_ENV] = capabilityPath;

      const upstreamOptions: TestStreamOptions[] = [];
      const successfulStream: TestProvider['stream'] = (
        _model,
        _context,
        options,
      ) => (async function* success() {
        upstreamOptions.push(options ?? {});
        yield {
          type: 'done',
          reason: 'stop',
          message: message('anthropic', 'stop'),
        };
      }());
      globalThis.__happierPiRequestAuthTest = {
        providers: [
          provider('anthropic', successfulStream),
          provider('openai-codex', events('openai-codex', [])),
        ],
        requestAuth: defaultRequestAuth(),
      };
      const requestAuthCalls: Array<Readonly<{
        url: string;
        headers: Readonly<Record<string, string>>;
      }>> = [];
      globalThis.fetch = async (input, init) => {
        requestAuthCalls.push({
          url: String(input),
          headers: init?.headers as Readonly<Record<string, string>>,
        });
        return new Response(JSON.stringify({
          ok: true,
          value: {
            headers: { authorization: 'Bearer asset-lease-token' },
            facts: {},
            credentialContext: {
              account: {
                service: {
                  pluginId: 'happier.agent.claude',
                  localId: 'claude-subscription',
                },
                accountId: 'work',
              },
              credentialRevision: 'csr_abcdefghijklmnopqrstuv',
            },
          },
        }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      };

      const extensionPath = join(root, 'extension.mjs');
      await writeFile(
        extensionPath,
        buildPiRequestAuthExtensionAssetSource(PURPOSES),
        'utf8',
      );
      const extension = await import(
        `${pathToFileURL(extensionPath).href}?${Math.random()}`
      );
      const registered: TestProvider[] = [];
      await extension.default({
        registerProvider(candidate: TestProvider) {
          registered.push(candidate);
        },
      });
      const anthropic = registered.find((candidate) => candidate.id === 'anthropic');
      expect(anthropic).toBeDefined();
      if (!anthropic) return;

      await expect(collect(anthropic.stream(
        testModel('anthropic'),
        { messages: [] },
      ))).resolves.toEqual([
        expect.objectContaining({ type: 'done' }),
      ]);
      expect(requestAuthCalls).toEqual([
        expect.objectContaining({
          url: expect.stringContaining('/connected-accounts/request-auth/lookup'),
          headers: expect.objectContaining({
            'x-happier-connected-account-capability': capability,
          }),
        }),
      ]);
      expect(upstreamOptions).toEqual([
        expect.objectContaining({
          apiKey: 'asset-lease-token',
          headers: { authorization: 'Bearer asset-lease-token' },
          maxRetries: 0,
        }),
      ]);
    } finally {
      globalThis.fetch = previousFetch;
      if (previousCapabilityPath === undefined) {
        delete process.env[CONNECTED_ACCOUNT_REQUEST_AUTH_CAPABILITY_PATH_ENV];
      } else {
        process.env[CONNECTED_ACCOUNT_REQUEST_AUTH_CAPABILITY_PATH_ENV] =
          previousCapabilityPath;
      }
      await rm(root, { recursive: true, force: true });
    }
  });

  it('registers complete providers with request-auth-only configuration', async () => {
    const registered = await loadExtension({
      providers: [
        provider('anthropic', events('anthropic', [])),
        provider('openai-codex', events('openai-codex', [])),
      ],
    });

    expect(registered.map((item) => item.id)).toEqual(['anthropic', 'openai-codex']);
    for (const item of registered) {
      expect(item.auth).toEqual({
        apiKey: expect.objectContaining({
          name: 'Happier connected account',
          check: expect.any(Function),
          resolve: expect.any(Function),
        }),
      });
      expect(item.auth).not.toHaveProperty('oauth');
    }
  });

  it.each([
    ['anthropic', 'https://not-anthropic.example'],
    ['openai-codex', 'https://api.openai.com'],
  ] as const)(
    'refuses a mismatched %s model origin before credential lookup or upstream execution',
    async (providerId, mismatchedBaseUrl) => {
      let lookupCount = 0;
      let upstreamCount = 0;
      const base = provider(providerId, () => {
        upstreamCount += 1;
        return (async function* unexpectedUpstream() {
          yield {
            type: 'done',
            reason: 'stop',
            message: message(providerId, 'stop'),
          };
        }());
      });
      const registered = await loadExtension({
        providers: [base],
        purposes: { [providerId]: PURPOSES[providerId] },
        requestAuth: defaultRequestAuth({
          lookup: async (input) => {
            lookupCount += 1;
            return await defaultRequestAuth().lookup(input);
          },
        }),
      });

      const output = await collect(registered[0].stream(
        { provider: providerId, id: 'test-model', baseUrl: mismatchedBaseUrl },
        { messages: [] },
      ));

      expect(output).toEqual([
        expect.objectContaining({
          type: 'error',
          error: expect.objectContaining({
            errorMessage: `happier_pi_request_auth_provider_origin_mismatch:${providerId}`,
          }),
        }),
      ]);
      expect(lookupCount).toBe(0);
      expect(upstreamCount).toBe(0);
    },
  );

  it('refuses non-Bearer material before invoking a native token provider', async () => {
    const attempts: TestStreamOptions[] = [];
    const base = provider('anthropic', (_model, _context, options) => {
      attempts.push(options ?? {});
      return events('anthropic', [])(_model, _context, options);
    });
    const registered = await loadExtension({
      providers: [base],
      purposes: { anthropic: PURPOSES.anthropic },
      requestAuth: defaultRequestAuth({
        lookup: async () => ({
          ...(await defaultRequestAuth().lookup({ purpose: PURPOSES.anthropic })),
          headers: { authorization: 'Basic fixture' },
        }),
      }),
    });

    const result = await collect(registered[0].stream(testModel('anthropic'), { messages: [] }));
    expect(attempts).toEqual([]);
    expect(result).toMatchObject([{
      type: 'error',
      error: { errorMessage: 'happier_pi_request_auth_bearer_unavailable' },
    }]);
  });

  it('looks up the next current lease independently for every upstream attempt', async () => {
    const seenTokens: string[] = [];
    let lookupCount = 0;
    const base = provider('anthropic', (_model, _context, options) => {
      seenTokens.push(options?.apiKey ?? '');
      const done = { type: 'done', reason: 'stop', message: message('anthropic', 'stop') };
      return (async function* doneEvents() { yield done; }());
    });
    const registered = await loadExtension({
      providers: [base],
      purposes: { anthropic: PURPOSES.anthropic },
      requestAuth: defaultRequestAuth({
        lookup: async () => {
          lookupCount += 1;
          return {
            headers: { authorization: `Bearer lease-${lookupCount}` },
            facts: {},
            credentialContext: {
              account: {
                service: { pluginId: 'happier.connected-accounts', localId: 'anthropic' },
                accountId: `profile-${lookupCount}`,
              },
              credentialRevision: `revision-${lookupCount}`,
            },
          };
        },
      }),
    });
    const wrapped = registered[0];

    await collect(wrapped.stream(testModel('anthropic'), { messages: [] }));
    await collect(wrapped.stream(testModel('anthropic'), { messages: [] }));

    expect(lookupCount).toBe(2);
    expect(seenTokens).toEqual(['lease-1', 'lease-2']);
  });

  it('enforces authoritative headers case-insensitively and disables provider-native retries', async () => {
    const attempts: TestStreamOptions[] = [];
    const base = provider('anthropic', (_model, _context, options) => {
      attempts.push(options ?? {});
      const done = { type: 'done', reason: 'stop', message: message('anthropic', 'stop') };
      return (async function* doneEvents() { yield done; }());
    });
    const registered = await loadExtension({
      providers: [base],
      purposes: { anthropic: PURPOSES.anthropic },
      requestAuth: defaultRequestAuth({
        lookup: async () => ({
          headers: {
            authorization: 'Bearer current-token',
            'X-Account-Identity': 'current-account',
          },
          facts: {},
          credentialContext: {
            account: {
              service: { pluginId: 'happier.connected-accounts', localId: 'anthropic' },
              accountId: 'profile-current',
            },
            credentialRevision: 'revision-current',
          },
        }),
      }),
    });

    await collect(registered[0].stream(
      testModel('anthropic'),
      { messages: [] },
      {
        apiKey: 'ambient-token-must-not-survive',
        headers: {
          'x-account-identity': 'stale-account',
          Authorization: 'Bearer ambient-token-must-not-survive',
          'X-aPi-KeY': 'ambient-token-must-not-survive',
          'X-Unrelated': 'preserved',
        },
        maxRetries: 9,
      },
    ));

    expect(attempts).toEqual([expect.objectContaining({
      apiKey: 'current-token',
      maxRetries: 0,
      headers: {
        'X-Unrelated': 'preserved',
        authorization: 'Bearer current-token',
        'X-Account-Identity': 'current-account',
      },
    })]);
  });

  it.each(requestAuthProviders.flatMap((providerId) => [
    { scenario: 'renewed token', roles: ['user'], renew: true, expectedAttempts: 2, expectedLookups: 2 },
    { scenario: 'after a tool result', roles: ['assistant', 'toolResult'], renew: true, expectedAttempts: 2, expectedLookups: 2 },
    { scenario: 'after steering during tool use', roles: ['assistant', 'toolResult', 'user'], renew: true, expectedAttempts: 2, expectedLookups: 2 },
    { scenario: 'a fresh prompt after tool use', roles: ['toolResult', 'assistant', 'user'], renew: true, expectedAttempts: 2, expectedLookups: 2 },
    { scenario: 'unchanged token', roles: ['user'], renew: false, expectedAttempts: 1, expectedLookups: 2 },
  ].map((scenario) => ({ providerId, ...scenario }))))('$providerId reports 401 with $scenario', async ({ providerId, roles, renew, expectedAttempts, expectedLookups }) => {
    const attempts: TestStreamOptions[] = [];
    let payloadHookCalls = 0;
    let lookupCount = 0;
    const reportInputs: Readonly<Record<string, unknown>>[] = [];
    const base = provider(providerId, (_model, _context, options) => {
      attempts.push(options ?? {});
      const attempt = attempts.length;
      return (async function* attemptEvents() {
        await options?.onPayload?.({ stable: true }, { provider: providerId });
        await options?.onResponse?.(
          { status: attempt === 1 ? 401 : 200, headers: {} },
          { provider: providerId },
        );
        if (attempt === 1) {
          yield {
            type: 'error',
            reason: 'error',
            error: message(providerId, 'error', 'unauthorized'),
          };
          return;
        }
        yield { type: 'start', partial: message(providerId, 'stop') };
        yield { type: 'done', reason: 'stop', message: message(providerId, 'stop') };
      }());
    });
    const registered = await loadExtension({
      providers: [base],
      purposes: { [providerId]: PURPOSES[providerId] },
      requestAuth: defaultRequestAuth({
        lookup: async () => {
          lookupCount += 1;
          return {
            headers: providerId === 'anthropic' ? {
              authorization: `Bearer sk-ant-oat-test-${renew ? lookupCount : 1}`,
            } : {
              authorization: `Bearer header.${btoa(JSON.stringify({
                'https://api.openai.com/auth': { chatgpt_account_id: 'account-current' },
              }))}.signature-${renew ? lookupCount : 1}`,
              'ChatGPT-Account-ID': 'account-current',
            },
            facts: {},
            credentialContext: {
              account: {
                service: { pluginId: 'happier.connected-accounts', localId: providerId },
                accountId: 'profile',
              },
              credentialRevision: `revision-${lookupCount}`,
            },
          };
        },
        reportAuth: async (input) => {
          reportInputs.push(input);
          return { status: 'current_changed' };
        },
      }),
    });

    const output = await collect(registered[0].stream(
      testModel(providerId),
      { messages: roles.map((role) => ({ role })) },
      {
        onPayload: async (payload) => {
          payloadHookCalls += 1;
          return payload;
        },
      },
    ));

    expect(output.map((event) => event.type)).toEqual(
      expectedAttempts === 2 ? ['start', 'done'] : ['error'],
    );
    expect(lookupCount).toBe(expectedLookups);
    expect(attempts).toHaveLength(expectedAttempts);
    expect(attempts.every((options) => options.maxRetries === 0)).toBe(true);
    if (providerId === 'openai-codex') {
      expect(attempts.every((options) => options.transport === 'sse')).toBe(true);
    }
    expect(payloadHookCalls).toBe(1);
    expect(reportInputs).toEqual([expect.objectContaining({
      normalizedFailure: {
        class: 'authentication',
        evidence: {
          httpStatus: 401,
          limitCategory: 'auth_invalid',
          quotaScope: 'unknown',
          evidenceSource: { kind: 'structured' },
        },
      },
    })]);
  });

  it.each(requestAuthProviders.flatMap((providerId) => [
    { scenario: 'initial request', roles: ['user'] },
    { scenario: 'after a tool result', roles: ['assistant', 'toolResult'] },
    { scenario: 'after steering during tool use', roles: ['assistant', 'toolResult', 'user'] },
  ].map((scenario) => ({ providerId, ...scenario }))))('$providerId replays an exact account limit once for $scenario', async ({ providerId, roles }) => {
    let lookupCount = 0;
    let attemptCount = 0;
    const reportInputs: Readonly<Record<string, unknown>>[] = [];
    const base = provider(providerId, (_model, _context, options) => {
      attemptCount += 1;
      const attempt = attemptCount;
      return (async function* quotaEvents() {
        await options?.onPayload?.({ stable: true }, { provider: providerId });
        await options?.onResponse?.(
          { status: attempt === 1 ? 429 : 200, headers: {} },
          { provider: providerId },
        );
        if (attempt === 1) {
          yield {
            type: 'error',
            reason: 'error',
            error: message(
              providerId,
              'error',
              providerId === 'anthropic'
                ? '429 {"type":"error","error":{"type":"insufficient_quota","message":"quota exceeded"}}'
                : 'You have hit your ChatGPT usage limit.',
            ),
          };
          return;
        }
        yield { type: 'done', reason: 'stop', message: message(providerId, 'stop') };
      }());
    });
    const registered = await loadExtension({
      providers: [base],
      purposes: { [providerId]: PURPOSES[providerId] },
      requestAuth: defaultRequestAuth({
        lookup: async () => {
          lookupCount += 1;
          return {
            headers: { authorization: `Bearer lease-${lookupCount}` },
            facts: {},
            credentialContext: {
              account: {
                service: { pluginId: 'happier.connected-accounts', localId: providerId },
                accountId: `profile-${lookupCount}`,
              },
              credentialRevision: `revision-${lookupCount}`,
            },
          };
        },
        reportQuota: async (input) => {
          reportInputs.push(input);
          return { status: 'current_changed' };
        },
      }),
    });

    const output = await collect(registered[0].stream(
      testModel(providerId),
      { messages: roles.map((role) => ({ role })) },
    ));

    expect(output.map((event) => event.type)).toEqual(['done']);
    expect(attemptCount).toBe(2);
    expect(lookupCount).toBe(2);
    expect(reportInputs).toEqual([
      expect.objectContaining({
        normalizedFailure: {
          class: 'quota',
          evidence: expect.objectContaining({
            httpStatus: 429,
            limitCategory: 'usage_limit',
            quotaScope: 'account',
            evidenceSource: { kind: 'structured' },
          }),
        },
      }),
    ]);
  });

  it('preserves the final Provider diagnostic when the one leaf replay is exhausted', async () => {
    let attemptCount = 0;
    let lookupCount = 0;
    let reportCount = 0;
    const exactDiagnostic = 'You have hit your ChatGPT usage limit.';
    const base = provider('openai-codex', (_model, _context, options) => {
      attemptCount += 1;
      return (async function* quotaEvents() {
        await options?.onPayload?.({ stable: true }, { provider: 'openai-codex' });
        await options?.onResponse?.({ status: 429, headers: {} }, { provider: 'openai-codex' });
        yield {
          type: 'error',
          reason: 'error',
          error: message('openai-codex', 'error', exactDiagnostic),
        };
      }());
    });
    const registered = await loadExtension({
      providers: [base],
      purposes: { 'openai-codex': PURPOSES['openai-codex'] },
      requestAuth: defaultRequestAuth({
        lookup: async () => {
          lookupCount += 1;
          const accountId = `account-${lookupCount}`;
          return {
            headers: {
              authorization: `Bearer header.${btoa(JSON.stringify({
                'https://api.openai.com/auth': { chatgpt_account_id: accountId },
              }))}.signature`,
              'ChatGPT-Account-ID': accountId,
            },
            facts: {},
            credentialContext: {
              account: {
                service: { pluginId: 'happier.connected-accounts', localId: 'openai-codex' },
                accountId: accountId,
              },
              credentialRevision: `revision-${lookupCount}`,
            },
          };
        },
        reportQuota: async () => {
          reportCount += 1;
          return { status: 'current_changed' };
        },
      }),
    });

    const output = await collect(registered[0].stream(
      testModel('openai-codex'),
      { messages: [] },
    ));

    expect(attemptCount).toBe(2);
    expect(lookupCount).toBe(2);
    expect(reportCount).toBe(2);
    expect(output).toEqual([expect.objectContaining({
      type: 'error',
      error: expect.objectContaining({
        errorMessage: exactDiagnostic,
      }),
    })]);
  });

  it.each(['lookup_denied', 'codex_header_mismatch'] as const)(
    'restores the withheld Provider diagnostic when leaf replay setup fails: %s',
    async (setupFailure) => {
      let lookupCount = 0;
      let upstreamCount = 0;
      const exactDiagnostic = 'You have hit your ChatGPT usage limit.';
      const base = provider('openai-codex', (_model, _context, options) => {
        upstreamCount += 1;
        return (async function* quotaEvents() {
          await options?.onPayload?.({ stable: true }, { provider: 'openai-codex' });
          await options?.onResponse?.({ status: 429, headers: {} }, { provider: 'openai-codex' });
          yield {
            type: 'error',
            reason: 'error',
            error: message('openai-codex', 'error', exactDiagnostic),
          };
        }());
      });
      const registered = await loadExtension({
        providers: [base],
        purposes: { 'openai-codex': PURPOSES['openai-codex'] },
        requestAuth: defaultRequestAuth({
          lookup: async () => {
            lookupCount += 1;
            if (lookupCount === 2 && setupFailure === 'lookup_denied') {
              throw new Error('request_auth_binding_unavailable');
            }
            const tokenAccountId = `account-${lookupCount}`;
            const projectedAccountId = lookupCount === 2
              && setupFailure === 'codex_header_mismatch'
              ? 'different-account'
              : tokenAccountId;
            return {
              headers: {
                authorization: `Bearer header.${btoa(JSON.stringify({
                  'https://api.openai.com/auth': { chatgpt_account_id: tokenAccountId },
                }))}.signature`,
                'ChatGPT-Account-ID': projectedAccountId,
              },
              facts: {},
              credentialContext: {
                account: {
                  service: { pluginId: 'happier.connected-accounts', localId: 'openai-codex' },
                  accountId: tokenAccountId,
                },
                credentialRevision: `revision-${lookupCount}`,
              },
            };
          },
          reportQuota: async () => ({ status: 'current_changed' }),
        }),
      });

      const output = await collect(registered[0].stream(
        testModel('openai-codex'),
        { messages: [] },
      ));

      expect(lookupCount).toBe(2);
      expect(upstreamCount).toBe(1);
      expect(output).toEqual([expect.objectContaining({
        type: 'error',
        error: expect.objectContaining({
          errorMessage: exactDiagnostic,
        }),
      })]);
    },
  );

  it('does not retry when exact failure reporting says the credential is still current', async () => {
    let lookupCount = 0;
    const base = provider('openai-codex', (_model, _context, options) => (async function* authEvents() {
      await options?.onPayload?.({ stable: true }, { provider: 'openai-codex' });
      await options?.onResponse?.({ status: 401, headers: {} }, { provider: 'openai-codex' });
      yield {
        type: 'error',
        reason: 'error',
        error: message('openai-codex', 'error', 'unauthorized'),
      };
    }()));
    const registered = await loadExtension({
      providers: [base],
      purposes: { 'openai-codex': PURPOSES['openai-codex'] },
      requestAuth: defaultRequestAuth({
        lookup: async () => {
          lookupCount += 1;
          return {
            headers: { authorization: `Bearer lease-${lookupCount}` },
            facts: {},
            credentialContext: {
              account: {
                service: { pluginId: 'happier.connected-accounts', localId: 'openai-codex' },
                accountId: 'profile-current',
              },
              credentialRevision: 'revision-current',
            },
          };
        },
        reportAuth: async () => ({ status: 'current_unchanged' }),
      }),
    });

    const output = await collect(registered[0].stream(
      testModel('openai-codex'),
      { messages: [] },
    ));

    expect(output.map((event) => event.type)).toEqual(['error']);
    expect(lookupCount).toBe(1);
  });

  it('reports an exact response even when the caller response observer rejects', async () => {
    let reportCount = 0;
    const base = provider('openai-codex', (_model, _context, options) => (async function* authEvents() {
      await options?.onPayload?.({ stable: true }, { provider: 'openai-codex' });
      try {
        await options?.onResponse?.({ status: 401, headers: {} }, { provider: 'openai-codex' });
      } catch {
        yield {
          type: 'error',
          reason: 'error',
          error: message('openai-codex', 'error', 'response observer failed'),
        };
      }
    }()));
    const registered = await loadExtension({
      providers: [base],
      purposes: { 'openai-codex': PURPOSES['openai-codex'] },
      requestAuth: defaultRequestAuth({
        reportAuth: async () => {
          reportCount += 1;
          return { status: 'current_unchanged' };
        },
      }),
    });

    const output = await collect(registered[0].stream(
      testModel('openai-codex'),
      { messages: [] },
      {
        onResponse: async () => {
          throw new Error('caller observer failed');
        },
      },
    ));

    expect(output.map((event) => event.type)).toEqual(['error']);
    expect(reportCount).toBe(1);
  });

  it('does not report or retry after any response event escaped', async () => {
    let lookupCount = 0;
    let reportCount = 0;
    const base = provider('openai-codex', (_model, _context, options) => (async function* responseEvents() {
      await options?.onResponse?.({ status: 401, headers: {} }, { provider: 'openai-codex' });
      yield { type: 'start', partial: message('openai-codex', 'stop') };
      yield {
        type: 'text_delta',
        contentIndex: 0,
        delta: 'partial',
        partial: message('openai-codex', 'stop'),
      };
      yield {
        type: 'error',
        reason: 'error',
        error: message('openai-codex', 'error', 'late unauthorized'),
      };
    }()));
    const registered = await loadExtension({
      providers: [base],
      purposes: { 'openai-codex': PURPOSES['openai-codex'] },
      requestAuth: defaultRequestAuth({
        lookup: async () => {
          lookupCount += 1;
          return {
            headers: { authorization: 'Bearer header.eyJodHRwczovL2FwaS5vcGVuYWkuY29tL2F1dGgiOnsiY2hhdGdwdF9hY2NvdW50X2lkIjoiYSJ9fQ.signature' },
            facts: {},
            credentialContext: {
              account: {
                service: { pluginId: 'happier.connected-accounts', localId: 'openai-codex' },
                accountId: 'profile-1',
              },
              credentialRevision: 'revision-1',
            },
          };
        },
        reportAuth: async () => {
          reportCount += 1;
          return { status: 'current_changed' };
        },
      }),
    });

    const output = await collect(registered[0].stream(
      testModel('openai-codex'),
      { messages: [] },
    ));

    expect(output.map((event) => event.type)).toEqual(['start', 'text_delta', 'error']);
    expect(reportCount).toBe(0);
    expect(lookupCount).toBe(1);
  });

  it('admits exact Anthropic terminal rate evidence without leaf replay', async () => {
    const reportInputs: Readonly<Record<string, unknown>>[] = [];
    let lookupCount = 0;
    const base = provider('anthropic', (_model, _context, options) => (async function* rateEvents() {
      await options?.onPayload?.({ stable: true }, { provider: 'anthropic' });
      yield {
        type: 'error',
        reason: 'error',
        error: message(
          'anthropic',
          'error',
          '429 {"type":"error","error":{"type":"rate_limit_error","message":"rate limit exceeded"}}',
        ),
      };
    }()));
    const registered = await loadExtension({
      providers: [base],
      purposes: { anthropic: PURPOSES.anthropic },
      requestAuth: defaultRequestAuth({
        lookup: async (input) => {
          lookupCount += 1;
          return defaultRequestAuth().lookup(input);
        },
        reportQuota: async (input) => {
          reportInputs.push(input);
          return { status: 'current_changed' };
        },
      }),
    });

    const output = await collect(registered[0].stream(
      testModel('anthropic'),
      { messages: [] },
    ));

    expect(output.map((event) => event.type)).toEqual(['error']);
    expect(lookupCount).toBe(1);
    expect(output[0]?.error).toMatchObject({
      errorMessage:
        '429 {"type":"error","error":{"type":"rate_limit_error","message":"rate limit exceeded"}}',
    });
    expect(reportInputs).toEqual([expect.objectContaining({
      normalizedFailure: {
        class: 'quota',
        evidence: {
          httpStatus: 429,
          limitCategory: 'rate_limit',
          quotaScope: 'unknown',
          evidenceSource: { kind: 'structured' },
        },
      },
    })]);
  });

  it.each([
    {
      status: 503,
      providerType: 'api_error',
      providerMessage: 'service unavailable',

      expectedProviderCode: undefined,
    },
    {
      status: 501,
      providerType: 'api_error',
      providerMessage: 'unmapped upstream failure',

      expectedProviderCode: undefined,
    },
    {
      status: 529,
      providerType: 'overloaded_error',
      providerMessage: 'Overloaded',

      expectedProviderCode: 'overloaded_error',
    },
  ])(
    'reports exact structured $status capacity evidence without inferring Provider scope',
    async ({
      status,
      providerType,
      providerMessage,
      expectedProviderCode,
    }) => {
      const reportInputs: Readonly<Record<string, unknown>>[] = [];
      const exactDiagnostic = `${status} ${JSON.stringify({
        type: 'error',
        error: { type: providerType, message: providerMessage },
      })}`;
      const base = provider(
        'anthropic',
        (_model, _context, options) => (async function* capacityEvents() {
          await options?.onPayload?.({ stable: true }, { provider: 'anthropic' });
          await options?.onResponse?.(
            { status, headers: {} },
            { provider: 'anthropic' },
          );
          yield {
            type: 'error',
            reason: 'error',
            error: message('anthropic', 'error', exactDiagnostic),
          };
        }()),
      );
      const registered = await loadExtension({
        providers: [base],
        purposes: { anthropic: PURPOSES.anthropic },
        requestAuth: defaultRequestAuth({
          reportQuota: async (input) => {
            reportInputs.push(input);
            return { status: 'current_unchanged' };
          },
        }),
      });

      const output = await collect(registered[0].stream(
        testModel('anthropic'),
        { messages: [] },
      ));

      expect(reportInputs).toEqual([expect.objectContaining({
        normalizedFailure: {
          class: 'quota',
          evidence: {
            httpStatus: status,
            limitCategory: 'capacity',
            quotaScope: 'unknown',
            ...(expectedProviderCode
              ? { providerCode: expectedProviderCode }
              : {}),
            evidenceSource: { kind: 'structured' },
          },
        },
      })]);
      expect(output).toHaveLength(1);
      expect(output[0]?.error).toMatchObject({
        errorMessage: exactDiagnostic,
      });
    },
  );

  it('reports retained exact 503 transient evidence when Pi omits onResponse', async () => {
    const reportInputs: Readonly<Record<string, unknown>>[] = [];
    const exactDiagnostic =
      '503 {"type":"error","error":{"type":"api_error","message":"service unavailable"}}';
    const base = provider('anthropic', (_model, _context, options) => (
      async function* transientEvents() {
        await options?.onPayload?.({ stable: true }, { provider: 'anthropic' });
        yield {
          type: 'error',
          reason: 'error',
          error: message('anthropic', 'error', exactDiagnostic),
        };
      }()
    ));
    const registered = await loadExtension({
      providers: [base],
      purposes: { anthropic: PURPOSES.anthropic },
      requestAuth: defaultRequestAuth({
        reportQuota: async (input) => {
          reportInputs.push(input);
          return { status: 'current_unchanged' };
        },
      }),
    });

    const output = await collect(registered[0].stream(
      testModel('anthropic'),
      { messages: [] },
    ));

    expect(reportInputs).toEqual([expect.objectContaining({
      normalizedFailure: {
        class: 'quota',
        evidence: {
          httpStatus: 503,
          limitCategory: 'capacity',
          quotaScope: 'unknown',
          evidenceSource: { kind: 'structured' },
        },
      },
    })]);
    expect(output[0]?.error).toMatchObject({
      errorMessage: exactDiagnostic,
    });
  });

  it.each([
    {
      status: 400,
      providerType: 'api_error',
      providerMessage: 'invalid request',
      expectedCategory: 'validation_failed',
      expectedProviderCode: undefined,
    },
    {
      status: 402,
      providerType: 'api_error',
      providerMessage: 'payment required',
      expectedCategory: 'plan_invalid',
      expectedProviderCode: undefined,
    },
    {
      status: 403,
      providerType: 'account_disabled',
      providerMessage: 'account disabled',
      expectedCategory: 'disabled',
      expectedProviderCode: 'account_disabled',
    },
    {
      status: 403,
      providerType: 'not_entitled',
      providerMessage: 'not entitled',
      expectedCategory: 'plan_invalid',
      expectedProviderCode: 'not_entitled',
    },
  ])(
    'reports canonical Level-A $status/$providerType evidence once',
    async ({
      status,
      providerType,
      providerMessage,
      expectedCategory,
      expectedProviderCode,
    }) => {
      const reportInputs: Readonly<Record<string, unknown>>[] = [];
      const exactDiagnostic = `${status} ${JSON.stringify({
        type: 'error',
        error: { type: providerType, message: providerMessage },
      })}`;
      const base = provider(
        'anthropic',
        (_model, _context, options) => (async function* structuredEvents() {
          await options?.onPayload?.({ stable: true }, { provider: 'anthropic' });
          await options?.onResponse?.(
            { status, headers: {} },
            { provider: 'anthropic' },
          );
          yield {
            type: 'error',
            reason: 'error',
            error: message('anthropic', 'error', exactDiagnostic),
          };
        }()),
      );
      const registered = await loadExtension({
        providers: [base],
        purposes: { anthropic: PURPOSES.anthropic },
        requestAuth: defaultRequestAuth({
          reportQuota: async (input) => {
            reportInputs.push(input);
            return { status: 'current_unchanged' };
          },
        }),
      });

      const output = await collect(registered[0].stream(
        testModel('anthropic'),
        { messages: [] },
      ));

      expect(reportInputs).toEqual([expect.objectContaining({
        normalizedFailure: {
          class: 'quota',
          evidence: {
            httpStatus: status,
            limitCategory: expectedCategory,
            quotaScope: 'unknown',
            ...(expectedProviderCode
              ? { providerCode: expectedProviderCode }
              : {}),
            evidenceSource: { kind: 'structured' },
          },
        },
      })]);
      expect(output[0]?.error).toMatchObject({
        errorMessage: exactDiagnostic,
      });
    },
  );

  it('does not promote an unretained terminal-only Provider code to Level-A evidence', async () => {
    const reportInputs: Readonly<Record<string, unknown>>[] = [];
    const exactDiagnostic =
      '403 {"type":"error","error":{"type":"account_disabled","message":"account disabled"}}';
    const base = provider('anthropic', events('anthropic', [{
      type: 'error',
      reason: 'error',
      error: message('anthropic', 'error', exactDiagnostic),
    }]));
    const registered = await loadExtension({
      providers: [base],
      purposes: { anthropic: PURPOSES.anthropic },
      requestAuth: defaultRequestAuth({
        reportAuth: async (input) => {
          reportInputs.push(input);
          return { status: 'current_changed' };
        },
        reportQuota: async (input) => {
          reportInputs.push(input);
          return { status: 'current_changed' };
        },
      }),
    });

    const output = await collect(registered[0].stream(
      testModel('anthropic'),
      { messages: [] },
    ));

    expect(reportInputs).toEqual([]);
    expect(output[0]?.error).toMatchObject({
      errorMessage: exactDiagnostic,
    });
  });

  it('does not treat a bare 403 response as authentication evidence', async () => {
    const reportInputs: Readonly<Record<string, unknown>>[] = [];
    const exactDiagnostic =
      '403 {"type":"error","error":{"type":"api_error","message":"request rejected"}}';
    const base = provider(
      'anthropic',
      (_model, _context, options) => (async function* forbiddenEvents() {
        await options?.onPayload?.({ stable: true }, { provider: 'anthropic' });
        await options?.onResponse?.(
          { status: 403, headers: {} },
          { provider: 'anthropic' },
        );
        yield {
          type: 'error',
          reason: 'error',
          error: message('anthropic', 'error', exactDiagnostic),
        };
      }()),
    );
    const registered = await loadExtension({
      providers: [base],
      purposes: { anthropic: PURPOSES.anthropic },
      requestAuth: defaultRequestAuth({
        reportAuth: async (input) => {
          reportInputs.push(input);
          return { status: 'current_changed' };
        },
        reportQuota: async (input) => {
          reportInputs.push(input);
          return { status: 'current_changed' };
        },
      }),
    });

    const output = await collect(registered[0].stream(
      testModel('anthropic'),
      { messages: [] },
    ));

    expect(reportInputs).toEqual([]);
    expect(output[0]?.error).toMatchObject({
      errorMessage: exactDiagnostic,
    });
  });

  it('leaf-replays exact Anthropic account exhaustion with fresh auth', async () => {
    let lookupCount = 0;
    let attemptCount = 0;
    const reportInputs: Readonly<Record<string, unknown>>[] = [];
    const base = provider('anthropic', (_model, _context, options) => {
      attemptCount += 1;
      const attempt = attemptCount;
      return (async function* quotaEvents() {
        await options?.onPayload?.({ stable: true }, { provider: 'anthropic' });
        if (attempt === 1) {
          yield {
            type: 'error',
            reason: 'error',
            error: message(
              'anthropic',
              'error',
              '429 {"type":"error","error":{"type":"insufficient_quota","message":"quota exceeded"}}',
            ),
          };
          return;
        }
        yield { type: 'done', reason: 'stop', message: message('anthropic', 'stop') };
      }());
    });
    const registered = await loadExtension({
      providers: [base],
      purposes: { anthropic: PURPOSES.anthropic },
      requestAuth: defaultRequestAuth({
        lookup: async () => {
          lookupCount += 1;
          return {
            headers: { authorization: `Bearer lease-${lookupCount}` },
            facts: {},
            credentialContext: {
              account: {
                service: { pluginId: 'happier.connected-accounts', localId: 'anthropic' },
                accountId: `profile-${lookupCount}`,
              },
              credentialRevision: `revision-${lookupCount}`,
            },
          };
        },
        reportQuota: async (input) => {
          reportInputs.push(input);
          return { status: 'current_changed' };
        },
      }),
    });

    const output = await collect(registered[0].stream(
      testModel('anthropic'),
      { messages: [] },
    ));

    expect(output.map((event) => event.type)).toEqual(['done']);
    expect(attemptCount).toBe(2);
    expect(lookupCount).toBe(2);
    expect(reportInputs).toEqual([expect.objectContaining({
      normalizedFailure: {
        class: 'quota',
        evidence: expect.objectContaining({
          limitCategory: 'usage_limit',
          quotaScope: 'account',
                    evidenceSource: { kind: 'structured' },
        }),
      },
    })]);
  });

  it('does not infer Anthropic recovery from incidental terminal error text', async () => {
    let reportCount = 0;
    let lookupCount = 0;
    const base = provider('anthropic', events('anthropic', [{
      type: 'error',
      reason: 'error',
      error: message('anthropic', 'error', '401 invalid bearer'),
    }]));
    const registered = await loadExtension({
      providers: [base],
      purposes: { anthropic: PURPOSES.anthropic },
      requestAuth: defaultRequestAuth({
        lookup: async (input) => {
          lookupCount += 1;
          return defaultRequestAuth().lookup(input);
        },
        reportAuth: async () => {
          reportCount += 1;
          return { status: 'current_changed' };
        },
      }),
    });

    const output = await collect(registered[0].stream(
      testModel('anthropic'),
      { messages: [] },
    ));

    expect(output.map((event) => event.type)).toEqual(['error']);
    expect(lookupCount).toBe(1);
    expect(reportCount).toBe(0);
    expect(output[0]?.error).toMatchObject({
      errorMessage: '401 invalid bearer',
    });
  });

  it('passes ambiguous terminal text through without reporting account evidence', async () => {
    const reportInputs: Readonly<Record<string, unknown>>[] = [];
    const base = provider('anthropic', events('anthropic', [{
      type: 'error',
      reason: 'error',
      error: message(
        'anthropic',
        'error',
        '400 {"type":"error","error":{"type":"invalid_request_error","message":"rate limit maybe; contact support"}}',
      ),
    }]));
    const registered = await loadExtension({
      providers: [base],
      purposes: { anthropic: PURPOSES.anthropic },
      requestAuth: defaultRequestAuth({
        reportAuth: async (input) => {
          reportInputs.push(input);
          return { status: 'current_changed' };
        },
        reportQuota: async (input) => {
          reportInputs.push(input);
          return { status: 'current_changed' };
        },
      }),
    });

    const output = await collect(registered[0].stream(
      testModel('anthropic'),
      { messages: [] },
    ));

    expect(reportInputs).toEqual([]);
    expect(output[0]?.error).toMatchObject({
      errorMessage:
        '400 {"type":"error","error":{"type":"invalid_request_error","message":"rate limit maybe; contact support"}}',
    });
  });


  it('passes the original terminal error through after partial output', async () => {
    const reportInputs: Readonly<Record<string, unknown>>[] = [];
    const base = provider('anthropic', events('anthropic', [
      { type: 'start', partial: message('anthropic', 'stop') },
      {
        type: 'text_delta',
        contentIndex: 0,
        delta: 'partial output',
        partial: message('anthropic', 'stop'),
      },
      {
        type: 'error',
        reason: 'error',
        error: message(
          'anthropic',
          'error',
          '{"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}',
        ),
      },
    ]));
    const registered = await loadExtension({
      providers: [base],
      purposes: { anthropic: PURPOSES.anthropic },
      requestAuth: defaultRequestAuth({
        reportQuota: async (input) => {
          reportInputs.push(input);
          return { status: 'current_changed' };
        },
      }),
    });

    const output = await collect(registered[0].stream(
      testModel('anthropic'),
      { messages: [] },
    ));

    expect(output.map((event) => event.type)).toEqual(['start', 'text_delta', 'error']);
    expect(reportInputs).toEqual([]);
    expect(output[2]?.error).toMatchObject({
      errorMessage:
        '{"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}',
    });
  });

  it('preserves the message and emits cancellation after Stop during reporting', async () => {
    const controller = new AbortController();
    let upstreamCalls = 0;
    let reportStarted!: () => void;
    const reporting = new Promise<void>((resolve) => {
      reportStarted = resolve;
    });
    let releaseReport!: () => void;
    const reportRelease = new Promise<void>((resolve) => {
      releaseReport = resolve;
    });
    const base = provider('anthropic', (_model, _context, options) => {
      upstreamCalls += 1;
      return (async function* rateLimitEvents() {
        await options?.onPayload?.({ stable: true }, { provider: 'anthropic' });
        await options?.onResponse?.({ status: 429, headers: {} }, { provider: 'anthropic' });
        yield {
          type: 'error',
          reason: 'error',
          error: message(
            'anthropic',
            'error',
            '429 {"type":"error","error":{"type":"rate_limit_error","message":"rate limit exceeded"}}',
          ),
        };
      }());
    });
    const registered = await loadExtension({
      providers: [base],
      purposes: { anthropic: PURPOSES.anthropic },
      requestAuth: defaultRequestAuth({
        reportQuota: async () => {
          reportStarted();
          await reportRelease;
          return { status: 'current_unchanged' };
        },
      }),
    });

    const outputPromise = collect(registered[0].stream(
      testModel('anthropic'),
      { messages: [] },
      { signal: controller.signal },
    ));
    await reporting;
    controller.abort();
    releaseReport();
    const output = await outputPromise;

    expect(upstreamCalls).toBe(1);
    expect(output).toEqual([expect.objectContaining({
      type: 'error',
      reason: 'aborted',
      error: expect.objectContaining({
        stopReason: 'aborted',
        errorMessage:
          '429 {"type":"error","error":{"type":"rate_limit_error","message":"rate limit exceeded"}}',
      }),
    })]);
  });

  it.each(['before lookup', 'during lookup'] as const)('preserves cancellation %s and prevents the upstream attempt', async (when) => {
    const controller = new AbortController();
    if (when === 'before lookup') controller.abort();
    const lookupSignals: (AbortSignal | undefined)[] = [];
    let upstreamCalls = 0;
    const base = provider('anthropic', () => {
      upstreamCalls += 1;
      return (async function* empty() {})();
    });
    const registered = await loadExtension({
      providers: [base],
      purposes: { anthropic: PURPOSES.anthropic },
      requestAuth: defaultRequestAuth({
        lookup: async ({ signal }) => {
          lookupSignals.push(signal);
          controller.abort();
          throw signal?.reason ?? new DOMException('aborted', 'AbortError');
        },
      }),
    });

    const output = await collect(registered[0].stream(
      testModel('anthropic'),
      { messages: [] },
      { signal: controller.signal },
    ));

    expect(output).toEqual([expect.objectContaining({
      type: 'error',
      reason: 'aborted',
      error: expect.objectContaining({ stopReason: 'aborted' }),
    })]);
    expect(upstreamCalls).toBe(0);
    expect(lookupSignals).toHaveLength(when === 'before lookup' ? 0 : 1);
    if (when === 'during lookup') expect(lookupSignals[0]).toBe(controller.signal);
  });
});
