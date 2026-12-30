import { DROID_CLOUD_UI } from '../../ui/cloud.js';
import { describe, expect, it, vi } from 'vitest';
import type { AgentSessionRuntimeContext, AgentSessionRuntimeEvent } from '@happier-dev/plugin-sdk/agents/runtime';
import type { HttpService } from '@happier-dev/plugin-sdk/http';
import { createForegroundPurposeOwnerFixture } from '@/daemon/agentRuntime/prepareForegroundAdmission.connectedServices.testkit';
import { createStablePluginConnectedAccountsHost } from '@/plugins/runtime/invocation/services/connectedAccounts';

import { prepareCloudTranscriptProjection } from '../../../../../agent-session-host/src/cloudTranscriptObservation.js';
import { createNativeAgentSessionOperations } from '../../../../../agent-session-host/src/nativeSessionOperations.js';
import { normalizeHostProviderInputOutcome, projectSessionProviderInputRuntimeIssue } from '../../../../../agent-session-host/src/providerInputOutcome.js';
import { createFetchPluginHttpRuntime } from '../../../../../cli-common/src/plugins/http/fetchTransport.js';
import { cloudProviderConformance } from '../../../../../plugin-sdk/src/testing/cloudProviderConformance.js';

import { createDroidAgentRuntime } from './factory.js';
import { FACTORY_CLOUD_ORIGIN, FACTORY_CLOUD_QUALIFIED_PURPOSE } from '../../connectedAccounts/cloudIdentity.js';

const signal = new AbortController().signal;
const account = { service: { pluginId: 'happier.agent.droid', localId: 'factory-cloud' }, accountId: 'factory' };
const materialize = () => Promise.resolve({ kind: 'httpHeaders', headers: { authorization: 'Bearer synthetic-factory-key' } });
const input = { inputIds: ['first'] as [string], input: { text: 'Review this repository' }, delivery: { kind: 'newTurn', turnId: 'turn-one' } as const };

function submittedPrompts(request: ReturnType<typeof fixture>['request']): string[] {
  return request.mock.calls.flatMap(([call]) => call.method === 'POST' && call.body
    ? [JSON.parse(new TextDecoder().decode(call.body)).prompt] : []);
}

function factoryMessage(id: string, role: 'user' | 'assistant', text: string, createdAt: number) {
  return { id, role, createdAt, updatedAt: createdAt, content: [{ type: 'text', text }] };
}

function requestedMessageCursors(request: ReturnType<typeof fixture>['request']) {
  return request.mock.calls.flatMap(([call]) => {
    const url = new URL(call.url);
    return url.pathname.endsWith('/messages') ? [url.searchParams.get('cursor')] : [];
  });
}

function fixture() {
  let pending = true;
  let awaitingInput = true;
  let status: 'idle' | 'pending' | 'running' = 'idle';
  /** When Factory wrote its own row about the end of a turn without an answer (recorded 2026-12-26; it sends no completion time). */
  let endedAt: number | undefined;
  let pageEndNote = false;
  let messagePages: ReadonlyArray<ReadonlyArray<ReturnType<typeof factoryMessage>>> | undefined;
  let messagesGate: Promise<void> | undefined;
  let failedCursor: string | undefined;
  let heldPage: { cursor: string; started: () => void; wait: Promise<void> } | undefined;
  const messagesStarted = Promise.withResolvers<void>();
  const started = { status: 0, messages: 0, elicitations: 0 };
  /** Factory's answer to a Stop. */
  let interrupt: { status: number; body: unknown } = { status: 200, body: { status: 'running' } };
  const request = vi.fn<HttpService['request']>(async (request, options) => {
    const url = new URL(request.url);
    expect(url.origin).toBe(FACTORY_CLOUD_ORIGIN);
    expect(request.headers?.authorization).toBe('Bearer synthetic-factory-key');
    const body = request.body ? JSON.parse(new TextDecoder().decode(request.body)) : null;
    const reply = (status: number, value: unknown) => ({ status, headers: {}, body: new TextEncoder().encode(JSON.stringify(value)), finalUrl: request.url });
    if (url.pathname === '/api/v0/droid/execute') {
      expect(body.target).toEqual(body.prompt === input.input.text ? { kind: 'environment', environmentId: 'env-one' } : { kind: 'session', sessionId: 'factory-session' });
      const messageId = body.prompt === input.input.text ? 'message-one' : 'message-two';
      return reply(202, { sessionId: 'factory-session', computerId: 'factory-computer', messageId });
    }
    if (url.pathname === '/api/v0/sessions/factory-session/interrupt') {
      expect(request.method).toBe('POST');
      return reply(interrupt.status, interrupt.body);
    }
    if (url.pathname.endsWith('/elicitations')) {
      started.elicitations += 1;
      return reply(200, { elicitations: awaitingInput ? [{ kind: 'permission', requestId: 'request-one' }] : [] });
    }
    if (url.pathname.endsWith('/messages')) {
      started.messages += 1;
      messagesStarted.resolve();
      await messagesGate;
      if (heldPage && url.searchParams.get('cursor') === heldPage.cursor) {
        const { started, wait } = heldPage;
        const requestSignal = options?.signal;
        const { promise: aborted, reject } = Promise.withResolvers<never>();
        const abort = () => reject(requestSignal?.reason);
        requestSignal?.throwIfAborted();
        requestSignal?.addEventListener('abort', abort, { once: true });
        started();
        try { await Promise.race([wait, aborted]); }
        finally { requestSignal?.removeEventListener('abort', abort); }
      }
      if (failedCursor !== undefined && url.searchParams.get('cursor') === failedCursor) {
        failedCursor = undefined;
        return reply(503, {});
      }
      if (messagePages) {
        const page = Number(url.searchParams.get('cursor') ?? 0);
        const hasMore = page + 1 < messagePages.length;
        return reply(200, { messages: messagePages[page], pagination: { hasMore, nextCursor: hasMore ? String(page + 1) : null } });
      }
      const endNote = endedAt === undefined ? [] : [
        { ...factoryMessage('factory-note', 'user', 'Request interrupted by user', endedAt), visibility: 'llm_only' },
      ];
      if (pageEndNote && !url.searchParams.has('cursor')) {
        return reply(200, { messages: endNote, pagination: { hasMore: true, nextCursor: 'older-page' } });
      }
      return reply(200, { messages: [factoryMessage('message-one', 'user', input.input.text, 2), factoryMessage('older', 'assistant', 'A previous response', 1),
        ...(pageEndNote ? [] : endNote),
        ...(pending ? [] : [factoryMessage('reply-one', 'assistant', 'Review ready', 3)])], pagination: { hasMore: false, nextCursor: null } });
    }
    expect(url.pathname).toBe('/api/v0/sessions/factory-session');
    started.status += 1;
    return reply(200, { sessionId: 'factory-session', computerId: 'factory-computer', status,
      createdAt: 1, updatedAt: 2, messageCount: pending ? 2 : 3,
      artifacts: pending ? [] : [{ kind: 'pull_request', id: 'review-one', url: 'https://github.com/example/project/pull/42' }] });
  });
  const runtime = createDroidAgentRuntime({ plugin: { id: 'happier.agent.droid', version: '0.0.0' }, agent: { id: 'droid' }, signal });
  const context = { signal, agent: { id: 'droid' }, session: { id: 'session' }, services: { http: { request }, connectedAccounts: { materialize } } } as unknown as AgentSessionRuntimeContext;
  return { runtime, context, request, started, messagesStarted: messagesStarted.promise,
    holdMessages(until: Promise<void>) { messagesGate = until; },
    failMessagesOnce(cursor: string) { failedCursor = cursor; },
    holdMessagePage(cursor: string) {
      const started = Promise.withResolvers<void>();
      const wait = Promise.withResolvers<void>();
      heldPage = { cursor, started: started.resolve, wait: wait.promise };
      return { started: started.promise, release: () => { heldPage = undefined; wait.resolve(); } };
    },
    holdVendorQuestion() { awaitingInput = true; }, finishVendorQuestion() { awaitingInput = false; },
    setPending() { status = 'pending'; }, setRunning() { status = 'running'; }, setIdle() { status = 'idle'; },
    answerInterrupt(status: number, body: unknown) { interrupt = { status, body }; },
    finishWithoutReply(at: number) { status = 'idle'; endedAt = at; },
    paginateEndNote() { pageEndNote = true; },
    setMessagePages(pages: NonNullable<typeof messagePages>) { messagePages = pages; },
    recordReply() { pending = false; status = 'idle'; } };
}

function submittedExecuteBodies(request: ReturnType<typeof fixture>['request']): unknown[] {
  return request.mock.calls.flatMap(([call]) =>
    call.method === 'POST' && call.body
      ? [JSON.parse(new TextDecoder().decode(call.body))]
      : []);
}

describe('Factory hosted Droid Session', () => {
  it('refuses another requester’s selected Factory Account before opening credentials or making HTTPS requests', async () => {
    const factory = fixture();
    const materializeAccount = vi.fn(materialize);
    const { consumer, purpose } = FACTORY_CLOUD_QUALIFIED_PURPOSE;
    const { owner } = createForegroundPurposeOwnerFixture({ consumer, purpose,
      service: account.service, accountId: 'requester-factory-account', materializeAccount });
    const host = createStablePluginConnectedAccountsHost(owner);
    const bound = host.bind({
      plugin: { id: consumer.pluginId, version: '0.0.0' }, contribution: { id: consumer.localId, qualifiedId: `${consumer.pluginId}/agents/${consumer.localId}` },
      occurrenceId: 'factory-fixture', correlationId: 'factory-foreign-account', surface: 'cli', signal,
      retirementSignal: signal, isOccurrenceCurrent: () => true,
    }, [{ purpose, serviceRefs: [account.service], operations: ['use'], materializationKinds: ['httpHeaders'] }]);
    const descriptor = factory.runtime.sessions.resolveCloudSourceDescriptor?.({ kind: 'environment', selection: { savedEnvironmentId: 'computer:own-computer' } });
    try {
      await expect(factory.runtime.sessions.open({ kind: 'create', sessionId: 'happier-session', cwd: '/managed', sessionDirectoryKind: 'managed',
        runtimeDescriptorV1: descriptor ?? undefined, connectedAccounts: [{ purpose, account }] }, {
        ...factory.context, services: { ...factory.context.services, connectedAccounts: bound },
      })).rejects.toMatchObject({ code: 'plugin_host_access_resource_not_selected' });
      expect(materializeAccount).not.toHaveBeenCalled();
      expect(factory.request).not.toHaveBeenCalled();
      expect(await bound.materialize(purpose, { kind: 'httpHeaders', origin: FACTORY_CLOUD_ORIGIN, headerNames: ['authorization'] }, {
        expectedAccount: { ...account, accountId: 'requester-factory-account' },
      })).toEqual(await materialize());
    } finally {
      host.retire();
    }
  });

  it('rejects the first prompt when the admitted account loses selection before Execute', async () => {
    const factory = fixture();
    const { consumer, purpose } = FACTORY_CLOUD_QUALIFIED_PURPOSE;
    const { owner, store } = createForegroundPurposeOwnerFixture({
      consumer, purpose, service: account.service, accountId: account.accountId, materializeAccount: materialize,
    });
    const host = createStablePluginConnectedAccountsHost(owner);
    const bound = host.bind({
      plugin: { id: consumer.pluginId, version: '0.0.0' },
      contribution: { id: consumer.localId, qualifiedId: `${consumer.pluginId}/agents/${consumer.localId}` },
      occurrenceId: 'factory-fixture', correlationId: 'factory-initial-prompt', surface: 'cli', signal,
      retirementSignal: signal, isOccurrenceCurrent: () => true,
    }, [{ purpose, serviceRefs: [account.service], operations: ['use'], materializationKinds: ['httpHeaders'] }]);
    const context = { ...factory.context, services: { ...factory.context.services, connectedAccounts: bound } };
    const descriptor = factory.runtime.sessions.resolveCloudSourceDescriptor?.({
      kind: 'environment', selection: { savedEnvironmentId: 'environment:env-one' },
    });
    try {
      const session = await factory.runtime.sessions.open({
        kind: 'create', sessionId: 'happier-session', cwd: '/managed', sessionDirectoryKind: 'managed',
        runtimeDescriptorV1: descriptor ?? undefined, connectedAccounts: [{ purpose, account }],
      }, context);
      const { operations } = createNativeAgentSessionOperations({
        host: { logger: { debug() {}, warn() {}, infoFile() {} }, classifyRuntimeIssue() { throw new Error('Unexpected runtime exit'); } },
        session, expectedSessionId: 'happier-session',
        directFacets: {
          context, cwd: '/managed', connectedAccounts: [],
          capabilities: { open: ['create'], delivery: ['newTurn'] },
          cancellation: { declared: false }, configuration: { declared: false }, compaction: { capability: null },
        },
      });
      const outcomes: unknown[] = [];
      operations.setOnPromptDeliveryOutcome?.(evidence => {
        const outcome = normalizeHostProviderInputOutcome(evidence);
        if (outcome) outcomes.push(outcome);
      });
      try {
        await store.update(current => ({ ...current, bindings: [] }));
        await operations.sendTurnPrompt(input.input.text, { localId: 'first', turnId: 'turn-one' }).catch(() => undefined);
        expect(factory.request).not.toHaveBeenCalled();
        expect(outcomes).toMatchObject([{
          kind: 'rejected_before_effect', diagnostic: { code: 'plugin_host_access_resource_not_selected' },
        }]);
      } finally {
        await operations.resetOrDisposeRuntime('runtime_recovery');
      }
    } finally {
      host.retire();
    }
  });

  it('starts with a pool and uses the member the pool has moved on to for the next turn', async () => {
    const factory = fixture();
    let member: string | null = 'first-key';
    const used: unknown[] = [];
    const descriptor = factory.runtime.sessions.resolveCloudSourceDescriptor?.({ kind: 'environment', selection: { savedEnvironmentId: 'environment:env-one' } });
    const services = { ...factory.context.services, connectedAccounts: {
      getBinding: async (purpose: string) => member ? { purpose, service: account.service, account: { ...account, accountId: member },
        target: { kind: 'group', displayName: 'Factory keys' } } : null,
      materialize: async (_purpose: string, _request: unknown, options: { expectedAccount: typeof account }) => {
        used.push(options.expectedAccount.accountId);
        return materialize();
      },
    } };
    // The host names no account for a pool.
    const session = await factory.runtime.sessions.open({ kind: 'create', sessionId: 'happier-session', cwd: '/managed', sessionDirectoryKind: 'managed',
      runtimeDescriptorV1: descriptor ?? undefined, connectedAccounts: [] }, { ...factory.context, services } as unknown as AgentSessionRuntimeContext);
    try {
      await expect(session.send(input)).resolves.toEqual({ status: 'admitted' });
      member = 'second-key';
      factory.finishVendorQuestion(); factory.recordReply();
      await expect(session.readCloudTranscript!({ after: null, signal })).resolves.toMatchObject({ terminalTurn: { kind: 'turn-complete' } });
      expect(used).toEqual(['first-key', 'first-key', 'second-key']);
      member = null;
      await expect(session.send({ ...input, inputIds: ['next'], delivery: { kind: 'newTurn', turnId: 'turn-two' } }))
        .resolves.toMatchObject({ status: 'rejected', diagnostic: { code: 'connected_account_required' } });
      expect(submittedPrompts(factory.request)).toEqual([input.input.text]);
    } finally { await session.dispose(); }
  });

  /** Factory behind a pool of two keys: a stand-in that keeps each Session with the key that started it. */
  async function openOnPool(options: Readonly<{ providerSessionId?: string }> = {}) {
    const factory = fixture();
    let current = 'first-key';
    let generation = 1;
    let refusal: Readonly<{ key: string; status: number; body?: unknown }> | null = null;
    const accepted: string[] = [];
    let sessionOwner: string | null = options.providerSessionId ? 'first-key' : null;
    const answer = factory.request.getMockImplementation()!;
    factory.request.mockImplementation(async (request, requestOptions) => {
      const key = request.headers!.authorization!;
      const reply = (status: number, body: unknown) => ({ status, headers: {}, body: new TextEncoder().encode(JSON.stringify(body)), finalUrl: request.url });
      if (refusal?.key === key) return reply(refusal.status, refusal.body ?? {});
      if (sessionOwner && sessionOwner !== key) return reply(404, { status: 404, title: 'Not found', detail: 'No such session' });
      if (request.method === 'POST') { accepted.push(key); sessionOwner = key; }
      return await answer({ ...request, headers: { ...request.headers, authorization: 'Bearer synthetic-factory-key' } }, requestOptions);
    });
    // The Session's own process tells the daemon, which moves the pool.
    const refreshRuntimeAuth = vi.fn(async (_request: unknown) => {
      if (current === 'first-key') { current = 'second-key'; generation += 1; }
      return { status: 'unavailable', reason: 'runtime_auth_adapter_unavailable' };
    });
    const context = { ...factory.context, session: { id: 'session', services: { auth: { services: { refreshRuntimeAuth } } } },
      services: { ...factory.context.services, connectedAccounts: {
        getBinding: async (purpose: string, request?: { observation?: true }) => ({ purpose, service: account.service, account: { ...account, accountId: current },
          target: { kind: 'group', displayName: 'Factory keys' },
          ...(request?.observation ? { group: { groupId: 'factory-keys', generation }, credentialRevision: `revision-of-${current}` } : {}) }),
        materialize: async (_purpose: string, _request: unknown, { expectedAccount }: { expectedAccount: typeof account }) =>
          ({ kind: 'httpHeaders', headers: { authorization: expectedAccount.accountId } }),
      } } } as unknown as AgentSessionRuntimeContext;
    const target = { sessionId: 'happier-session', cwd: '/managed', sessionDirectoryKind: 'managed' as const, connectedAccounts: [] };
    const descriptor = (selection: Parameters<NonNullable<typeof factory.runtime.sessions.resolveCloudSourceDescriptor>>[0]) =>
      factory.runtime.sessions.resolveCloudSourceDescriptor?.(selection) ?? undefined;
    const session = await factory.runtime.sessions.open(options.providerSessionId
      ? { ...target, kind: 'resume', providerSessionId: options.providerSessionId, runtimeDescriptorV1: descriptor({ kind: 'resume', providerSessionId: options.providerSessionId }) }
      : { ...target, kind: 'create', runtimeDescriptorV1: descriptor({ kind: 'environment', selection: { savedEnvironmentId: 'environment:env-one' } }) }, context);
    return { factory, session, accepted, refreshRuntimeAuth, refuse: (key: string, status: number, body?: unknown) => { refusal = { key, status, body }; } };
  }

  it.each([
    ['is used up', 402, { status: 402, title: 'Payment required' }, { kind: 'usage_limit', quotaScope: 'account' }, 'provider_usage_limit'],
    ['is refused', 401, { status: 401, title: 'Unauthorized' }, { kind: 'auth_expired' }, 'provider_endpoint_auth_required'],
  ] as const)('starts with the next account of the pool after the current one %s, and sends the message once', async (_name, status, body, classification, code) => {
    const { session, accepted, refreshRuntimeAuth, refuse } = await openOnPool();
    const events: AgentSessionRuntimeEvent[] = [];
    session.watch(event => events.push(event));
    try {
      refuse('first-key', status, body);
      await expect(session.send(input)).resolves.toMatchObject({ status: 'rejected', diagnostic: { code } });
      expect(events.map(event => event.kind)).toEqual(['input-rejected']);
      expect(refreshRuntimeAuth).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ serviceId: 'happier.agent.droid/factory-cloud',
        classification: expect.objectContaining({ ...classification, serviceId: 'happier.agent.droid/factory-cloud', profileId: 'first-key',
          groupId: 'factory-keys', groupGeneration: 1, expectedCredentialRevision: 'revision-of-first-key' }) }), expect.anything());
      expect(accepted).toEqual([]);
      await expect(session.send({ ...input, inputIds: ['again'], delivery: { kind: 'newTurn', turnId: 'turn-two' } })).resolves.toEqual({ status: 'admitted' });
      expect(accepted).toEqual(['second-key']);
    } finally { await session.dispose(); }
  });

  it.each([
    ['is used up', 402], ['is refused', 401],
  ] as const)('ends a running turn and offers a new Session when its account %s, because Factory keeps the Session with that account', async (_name, status) => {
    const { session, accepted, refreshRuntimeAuth, refuse } = await openOnPool();
    try {
      await expect(session.send(input)).resolves.toEqual({ status: 'admitted' });
      refuse('first-key', status);
      const refused = await session.readCloudTranscript!({ after: null, signal });
      // A refused sign-in stops the reading until somebody looks; here the pool's next account goes on.
      expect(refused).toMatchObject({ status: 'unavailable', diagnostic: { code: 'connected_account_refused' } });
      const ended = await session.readCloudTranscript!({ after: null, signal });
      expect(ended).toMatchObject({ status: 'replay', events: [], terminalTurn: { kind: 'turn-failed', turnId: 'turn-one',
        diagnostic: { code: 'AGENT_RESUME_PROVIDER_STATE_MISSING', message: expect.stringContaining('Start a new Session') } } });
      expect(refreshRuntimeAuth).toHaveBeenCalledOnce();
      await expect(session.send({ ...input, inputIds: ['next'], input: { text: 'Go on' }, delivery: { kind: 'newTurn', turnId: 'turn-two' } }))
        .resolves.toMatchObject({ status: 'rejected', diagnostic: { code: 'AGENT_RESUME_PROVIDER_STATE_MISSING', message: expect.stringContaining('Start a new Session') } });
      expect(accepted).toEqual(['first-key']);
    } finally { await session.dispose(); }
  });

  it('moves the pool when Factory refuses the key during Stop', async () => {
    const { factory, session, refreshRuntimeAuth } = await openOnPool();
    try {
      await expect(session.send(input)).resolves.toEqual({ status: 'admitted' });
      factory.answerInterrupt(401, { status: 401, title: 'Unauthorized' });
      await expect(session.cancel!({ turnId: 'turn-one', reason: 'user' }))
        .resolves.toMatchObject({ status: 'unavailable', diagnostic: { code: 'factory_cloud_http_401' } });
      expect(refreshRuntimeAuth).toHaveBeenCalledWith(expect.objectContaining({
        classification: expect.objectContaining({ kind: 'auth_expired', profileId: 'first-key' }),
      }), expect.anything());
    } finally { await session.dispose(); }
  });

  it('offers a new Session when Factory has deleted the retained task', async () => {
    const { session, factory, refuse } = await openOnPool();
    try {
      await expect(session.send(input)).resolves.toEqual({ status: 'admitted' });
      factory.finishVendorQuestion(); factory.recordReply();
      await expect(session.readCloudTranscript!({ after: null, signal })).resolves.toMatchObject({ terminalTurn: { kind: 'turn-complete' } });
      refuse('first-key', 404);
      await expect(session.send({ ...input, inputIds: ['next'], delivery: { kind: 'newTurn', turnId: 'turn-two' } })).resolves.toMatchObject({
        status: 'rejected', retryable: false, diagnostic: { code: 'AGENT_RESUME_PROVIDER_STATE_MISSING' },
      });
    } finally { await session.dispose(); }
  });

  it('tells the pool once while Factory keeps refusing the same account', async () => {
    const { session, refreshRuntimeAuth, refuse } = await openOnPool({ providerSessionId: 'factory-session' });
    try {
      // Nobody else is left in the pool.
      refreshRuntimeAuth.mockImplementation(async () => ({ status: 'unavailable', reason: 'runtime_auth_adapter_unavailable' }));
      refuse('first-key', 401);
      for (const code of ['connected_account_refused', 'credential_unavailable', 'credential_unavailable']) {
        await expect(session.readCloudTranscript!({ after: null, signal })).resolves.toMatchObject({ status: 'unavailable', diagnostic: { code } });
      }
      expect(refreshRuntimeAuth).toHaveBeenCalledOnce();
    } finally { await session.dispose(); }
  });

  it.each([
    [404, { code: 'cloud_target_not_found' }],
    [401, { code: 'provider_endpoint_auth_required', details: { source: 'auth_error' } }],
    [409, { code: 'factory_cloud_http_409' }],
  ])('names what the person can change when Factory refuses the first message with %i', async (status, diagnostic) => {
    const factory = fixture();
    factory.request.mockImplementationOnce(async request => ({ status, headers: {}, body: new Uint8Array(), finalUrl: request.url }));
    const descriptor = factory.runtime.sessions.resolveCloudSourceDescriptor?.({ kind: 'environment', selection: { savedEnvironmentId: 'environment:env-one' } });
    const session = await factory.runtime.sessions.open({ kind: 'create', sessionId: 'happier-session', cwd: '/managed', sessionDirectoryKind: 'managed',
      runtimeDescriptorV1: descriptor ?? undefined, connectedAccounts: [{ purpose: 'factory-cloud', account }] }, factory.context);
    try {
      await expect(session.send(input)).resolves.toMatchObject({ status: 'rejected', diagnostic });
    } finally {
      await session.dispose();
    }
  });

  it('keeps the accepted factory session and a vendor-held elicitation through requested history', async () => {
    const factory = fixture();
    const descriptor = factory.runtime.sessions.resolveCloudSourceDescriptor?.({ kind: 'environment', selection: { savedEnvironmentId: 'environment:env-one' } });
    expect(descriptor).toMatchObject({ agentId: 'droid', agent: { source: 'cloud', savedEnvironmentId: 'environment:env-one' } });
    const session = await factory.runtime.sessions.open({ kind: 'create', sessionId: 'happier-session', cwd: '/managed', sessionDirectoryKind: 'managed',
      runtimeDescriptorV1: descriptor ?? undefined, connectedAccounts: [{ purpose: 'factory-cloud', account }] }, factory.context);
    const events: AgentSessionRuntimeEvent[] = [];
    session.watch(event => events.push(event));
    try {
      expect(factory.request).not.toHaveBeenCalled();
      await expect(session.send({ ...input, causalPermissionAuthority: {
        kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'default',
      } })).resolves.toEqual({ status: 'admitted' });
      cloudProviderConformance.admittedPrompt(events, submittedPrompts(factory.request), 'first', input.input.text);
      cloudProviderConformance.providerThread(events, 'factory-session');
      const waiting = await session.readCloudTranscript!({ after: null, signal });
      if (waiting.status !== 'replay') throw new Error('Expected Factory elicitation replay');
      cloudProviderConformance.actionNeeded([...waiting.events, ...(waiting.terminalTurn ? [waiting.terminalTurn] : [])], { messageId: 'factory-input:request-one' });
      cloudProviderConformance.noPromptEcho(waiting.events, input.input.text);
      expect(factory.request.mock.calls.map(([call]) => new URL(call.url).pathname)).toContain('/api/v0/sessions/factory-session/elicitations');
      expect(events).not.toContainEqual(expect.objectContaining({ kind: 'turn-complete' }));
      factory.finishVendorQuestion();
      const stale = await session.readCloudTranscript?.({ after: null, signal });
      expect(stale).toMatchObject({ status: 'replay' });
      expect(stale).not.toHaveProperty('terminalTurn');
      factory.setRunning();
      const running = await session.readCloudTranscript?.({ after: null, signal });
      expect(running).toMatchObject({
        status: 'replay', events: [{ messageId: 'older', text: 'A previous response' }],
      });
      expect(running).not.toHaveProperty('terminalTurn');
      factory.recordReply();
      const completion = expect.objectContaining({ kind: 'turn-complete', turnId: 'turn-one', sessionId: 'happier-session' });
      const finished = await session.readCloudTranscript!({ after: null, signal });
      expect(finished).toMatchObject({
        status: 'replay', terminalTurn: completion, events: expect.arrayContaining([
          expect.objectContaining({ messageId: 'reply-one', text: 'Review ready' }),
          expect.objectContaining({ messageId: 'factory-review:review-one', text: expect.stringContaining('https://github.com/example/project/pull/42') }),
        ]),
      });
      // Reusing the same cursor represents a failed durable replay. The adapter leaves completion to the host.
      const replay = await session.readCloudTranscript!({ after: null, signal });
      expect(replay).toMatchObject({ status: 'replay', terminalTurn: completion });
      if (finished.status !== 'replay' || replay.status !== 'replay') throw new Error('Expected Factory terminal replay');
      cloudProviderConformance.stableReplay(finished.events, replay.events, 'reply-one');
      cloudProviderConformance.terminal(replay.terminalTurn ? [replay.terminalTurn] : [], 'turn-one', 'turn-complete');
      expect(events).not.toContainEqual(completion);
      await expect(session.send({ ...input, inputIds: ['next'], input: { text: 'Check the logs' }, delivery: { kind: 'newTurn', turnId: 'turn-two' } })).resolves.toEqual({ status: 'admitted' });
      expect(submittedExecuteBodies(factory.request)).toEqual([
        { target: { kind: 'environment', environmentId: 'env-one' }, prompt: input.input.text },
        { target: { kind: 'session', sessionId: 'factory-session' }, prompt: 'Check the logs' },
      ]);
      factory.setMessagePages([[acceptedPrompt, ownReply, laterPrompt]]);
      for (const markVendorBusy of [factory.setPending, factory.setRunning]) {
        markVendorBusy();
        const busy = await session.readCloudTranscript!({ after: null, signal });
        expect(busy).toMatchObject({ status: 'replay', events: [
          { messageId: ownReply.id, text: 'Review ready' },
          { messageId: 'factory-review:review-one' },
        ] });
        expect(busy).not.toHaveProperty('terminalTurn');
      }
      factory.setMessagePages([[acceptedPrompt, ownReply, laterPrompt, laterReply]]);
      factory.setIdle();
      expect(await session.readCloudTranscript!({ after: null, signal })).toMatchObject({
        status: 'replay', terminalTurn: { kind: 'turn-complete', turnId: 'turn-two' },
        events: expect.arrayContaining([
          expect.objectContaining({ messageId: laterReply.id, text: 'The logs are clear', turnId: 'turn-two' }),
        ]),
      });
    } finally {
      await session.dispose();
    }
  });

  async function openRunningTurn() {
    const factory = fixture();
    const descriptor = factory.runtime.sessions.resolveCloudSourceDescriptor?.({ kind: 'environment', selection: { savedEnvironmentId: 'environment:env-one' } });
    const session = await factory.runtime.sessions.open({ kind: 'create', sessionId: 'happier-session', cwd: '/managed', sessionDirectoryKind: 'managed',
      runtimeDescriptorV1: descriptor ?? undefined, connectedAccounts: [{ purpose: 'factory-cloud', account }] }, factory.context);
    const events: AgentSessionRuntimeEvent[] = [];
    session.watch(event => events.push(event));
    await expect(session.send(input)).resolves.toEqual({ status: 'admitted' });
    factory.finishVendorQuestion();
    return { factory, session, events, read: () => session.readCloudTranscript!({ after: null, signal }) };
  }

  it('ends a turn that Factory finished without an answer, but not on the idle status from before the turn', async () => {
    const { factory, session, read } = await openRunningTurn();
    try {
      for (let reading = 0; reading < 5; reading += 1) expect(await read()).not.toHaveProperty('terminalTurn');
      factory.setRunning();
      expect(await read()).not.toHaveProperty('terminalTurn');
      factory.setIdle();
      expect(await read()).toMatchObject({ terminalTurn: { kind: 'turn-failed', turnId: 'turn-one', diagnostic: {
        code: 'factory_cloud_turn_without_answer', message: expect.stringContaining('Factory') } } });
      // An answer that Factory shows later still reaches the person.
      factory.recordReply();
      expect(await read()).toMatchObject({ events: expect.arrayContaining([expect.objectContaining({ messageId: 'reply-one', text: 'Review ready' })]) });
    } finally { await session.dispose(); }
  });

  it('stops the turn at Factory and ends it once Factory is idle', async () => {
    const { factory, session, events, read } = await openRunningTurn();
    try {
      expect(session.explicitTurnCancellationSupported).toBeUndefined();
      factory.setRunning();
      await read();
      await expect(session.cancel!({ turnId: 'another-turn', reason: 'user' })).resolves.toEqual({ status: 'notRunning' });
      await expect(session.cancel!({ turnId: 'turn-one', reason: 'sessionDispose' })).resolves.toEqual({ status: 'unsupported' });
      await expect(session.cancel!({ turnId: 'turn-one', reason: 'user' }))
        .resolves.toEqual({ status: 'requested', turnId: 'turn-one', providerStopAccepted: true });
      expect(await read()).not.toHaveProperty('terminalTurn');
      expect(events.map(event => event.kind)).not.toContain('turn-cancelled');
      factory.setIdle();
      expect(await read()).toMatchObject({ terminalTurn: { kind: 'turn-cancelled', turnId: 'turn-one', cause: 'user' } });
      await expect(session.send({ ...input, inputIds: ['next'], input: { text: 'Go on' }, delivery: { kind: 'newTurn', turnId: 'turn-two' } }))
        .resolves.toEqual({ status: 'admitted' });
    } finally { await session.dispose(); }
  });

  it('ends the turn at once when Factory answers the Stop with idle', async () => {
    const { factory, session, events, read } = await openRunningTurn();
    try {
      factory.answerInterrupt(200, { status: 'idle' });
      await expect(session.cancel!({ turnId: 'turn-one', reason: 'user' }))
        .resolves.toEqual({ status: 'requested', turnId: 'turn-one', providerStopAccepted: true });
      cloudProviderConformance.terminal(events, 'turn-one', 'turn-cancelled');
      expect(await read()).not.toHaveProperty('terminalTurn');
    } finally { await session.dispose(); }
  });

  it.each([403, 503])('returns Factory’s refusal without ending the turn (%i)', async status => {
    const { factory, session, events } = await openRunningTurn();
    try {
      factory.answerInterrupt(status, { title: 'Access denied', detail: 'Only admins can interrupt this session.' });
      await expect(session.cancel!({ turnId: 'turn-one', reason: 'user' })).resolves.toMatchObject({
        status: 'unavailable', diagnostic: {
          code: `factory_cloud_http_${status}`, details: { status },
          ...(status === 403 ? { message: 'Only admins can interrupt this session.' } : {}),
        },
      });
      expect(events.map(event => event.kind)).not.toContain('turn-cancelled');
      expect(events.map(event => event.kind)).not.toContain('transcript-message-committed');
    } finally { await session.dispose(); }
  });

  it.each(['answered an earlier turn', 'never answered and the person pressed Stop'] as const)('ends the turn when the Factory Session is gone after it %s', async before => {
    const factory = fixture();
    const answer = factory.request.getMockImplementation()!;
    let gone = false;
    factory.request.mockImplementation(async (request, options) => gone && !request.url.endsWith('/droid/execute')
      ? { status: 404, headers: {}, body: new Uint8Array(), finalUrl: request.url } : answer(request, options));
    const descriptor = factory.runtime.sessions.resolveCloudSourceDescriptor?.({ kind: 'environment', selection: { savedEnvironmentId: 'environment:env-one' } });
    const session = await factory.runtime.sessions.open({ kind: 'create', sessionId: 'happier-session', cwd: '/managed', sessionDirectoryKind: 'managed',
      runtimeDescriptorV1: descriptor ?? undefined, connectedAccounts: [{ purpose: FACTORY_CLOUD_QUALIFIED_PURPOSE.purpose, account }] }, factory.context);
    const events: AgentSessionRuntimeEvent[] = [];
    session.watch(event => events.push(event));
    const next = { ...input, inputIds: ['next'] as [string], input: { text: 'Go on' }, delivery: { kind: 'newTurn', turnId: 'turn-two' } as const };
    try {
      await session.send(input);
      let turnId = 'turn-one';
      if (before === 'answered an earlier turn') {
        factory.finishVendorQuestion(); factory.recordReply();
        await expect(session.readCloudTranscript!({ after: null, signal })).resolves.toMatchObject({ terminalTurn: { kind: 'turn-complete' } });
        await expect(session.send(next)).resolves.toEqual({ status: 'admitted' });
        turnId = 'turn-two';
        gone = true;
      } else {
        // Factory may answer 404 just after accepting a first turn.
        gone = true;
        await session.readCloudTranscript!({ after: null, signal });
        expect(events.map(event => event.kind)).not.toContain('turn-failed');
        await session.cancel!({ turnId, reason: 'user' });
      }
      await expect(session.readCloudTranscript!({ after: null, signal })).resolves.toMatchObject({ status: 'unavailable', diagnostic: { code: 'cloud_task_gone' } });
      expect(events).toContainEqual(expect.objectContaining({ kind: 'turn-failed', turnId, diagnostic: expect.objectContaining({ code: 'cloud_task_gone' }) }));
    } finally { await session.dispose(); }
  });

  it('goes on with a turn that another process started and ends it only with the answer to its own message', async () => {
    const factory = fixture();
    const descriptor = factory.runtime.sessions.resolveCloudSourceDescriptor?.({ kind: 'environment', selection: { savedEnvironmentId: 'environment:env-one' } });
    const session = await factory.runtime.sessions.open({ kind: 'resume', providerSessionId: 'factory-session', sessionId: 'session', cwd: '/managed',
      sessionDirectoryKind: 'managed', runtimeDescriptorV1: descriptor ?? undefined, connectedAccounts: [{ purpose: 'factory-cloud', account }] }, factory.context);
    const events: AgentSessionRuntimeEvent[] = [];
    session.watch(event => { events.push(event); });
    session.takeUpCloudTurn?.({ turnId: 'turn-one', agentTurnId: 'message-one' });
    expect(events).toMatchObject([{ kind: 'turn-start', turnId: 'turn-one', agentTurnId: 'message-one' }]);
    factory.finishVendorQuestion();
    expect(await session.readCloudTranscript!({ after: null, signal })).not.toHaveProperty('terminalTurn');
    factory.recordReply();
    expect(await session.readCloudTranscript!({ after: null, signal })).toMatchObject({ terminalTurn: { kind: 'turn-complete', turnId: 'turn-one' } });
    expect(submittedPrompts(factory.request)).toEqual([]);
  });

  const acceptedPrompt = factoryMessage('message-one', 'user', input.input.text, 2);
  const ownReply = factoryMessage('reply-one', 'assistant', 'Review ready', 3);
  const laterPrompt = factoryMessage('message-two', 'user', 'Check the logs', 4);
  const laterReply = factoryMessage('reply-two', 'assistant', 'The logs are clear', 5);

  async function openObservedFactory(
    factory: ReturnType<typeof fixture>,
    published: AgentSessionRuntimeEvent[],
    kind: 'create' | 'resume',
    committed = new Map<string, number>(),
  ) {
    const source = kind === 'create'
      ? { kind: 'environment' as const, selection: { savedEnvironmentId: 'environment:env-one' } }
      : { kind: 'resume' as const, providerSessionId: 'factory-session' };
    const session = await factory.runtime.sessions.open({
      ...source, sessionId: 'happier-session', cwd: '/managed', sessionDirectoryKind: 'managed',
      runtimeDescriptorV1: factory.runtime.sessions.resolveCloudSourceDescriptor?.(source) ?? undefined,
      connectedAccounts: [{ purpose: 'factory-cloud', account }],
    }, factory.context);
    const projection = prepareCloudTranscriptProjection({
      session: {
        sessionId: 'happier-session',
        async enqueueAgentMessageCommitted(_provider, _body, { localId }) {
          const committedSequence = committed.size + 1;
          committed.set(localId, committedSequence);
          return { committedSequence, persisted: true, delivered: true };
        },
        async readCommittedCloudReplySequence(localId) { return committed.get(localId); },
      },
      provider: 'droid',
      loadCommittedLocalIds: async () => ({ complete: true, localIds: new Set(committed.keys()) }),
      onReplyCommitted() {},
    });
    const { operations } = createNativeAgentSessionOperations({
      host: { logger: { debug() {}, warn() {}, infoFile() {} }, classifyRuntimeIssue() { throw new Error('Unexpected runtime exit'); } },
      session, expectedSessionId: 'happier-session',
      directFacets: {
        context: factory.context, cwd: '/managed', connectedAccounts: [],
        capabilities: { open: ['create', 'resume'], delivery: ['newTurn'] },
        cancellation: { declared: true, cancel: session.cancel!.bind(session) }, configuration: { declared: false }, compaction: { capability: null },
        createCloudTranscriptProjection: () => ({ ...projection,
          async projectReplayEvent(event, signal) {
            const count = committed.size;
            const projected = await projection.projectReplayEvent(event, signal);
            if (committed.size > count) published.push(event);
            return projected;
          } }),
      },
    });
    operations.subscribeRuntimeEvents(event => published.push(event));
    return operations;
  }

  it.each([3, 10])('drains %i pages in one observation, then reads only the growing tail', async pageCount => {
    const factory = fixture();
    const published: AgentSessionRuntimeEvent[] = [];
    factory.finishVendorQuestion();
    factory.setRunning();
    const operations = await openObservedFactory(factory, published, 'create');
    const pages = Array.from({ length: pageCount - 1 }, (_, page) =>
      Array.from({ length: 100 }, (_, index) => factoryMessage(
        `old-${page}-${index}`, 'assistant', 'Previous answer', -1000 + page * 100 + index,
      )),
    );
    pages.at(-1)!.splice(99, 1, acceptedPrompt);
    const tailCursor = String(pageCount - 1);
    try {
      await operations.sendTurnPrompt(input.input.text, { localId: 'first', turnId: 'turn-one' });
      factory.setMessagePages([...pages, [ownReply]]);
      expect(await operations.observeCloudTranscript!()).toEqual({ status: 'observed' });
      expect(requestedMessageCursors(factory.request)).toEqual([null, ...pages.map((_, page) => String(page + 1))]);
      expect(published).toContainEqual(expect.objectContaining({ messageId: ownReply.id, turnId: 'turn-one' }));
      expect(published).not.toContainEqual(expect.objectContaining({ kind: 'turn-complete' }));

      factory.setMessagePages([...pages, [ownReply, factoryMessage('reply-final', 'assistant', 'Final answer', 4)]]);
      factory.setIdle();
      expect(await operations.observeCloudTranscript!()).toEqual({ status: 'observed' });
      expect(requestedMessageCursors(factory.request).slice(pageCount)).toEqual([tailCursor]);
      expect(published.filter(event => 'messageId' in event && event.messageId === ownReply.id)).toHaveLength(1);
      expect(published).toContainEqual(expect.objectContaining({ messageId: 'reply-final', turnId: 'turn-one' }));
      expect(published).toContainEqual(expect.objectContaining({ kind: 'turn-complete', turnId: 'turn-one' }));
    } finally { await operations.resetOrDisposeRuntime('runtime_recovery'); }
  });

  it('resumes a failed middle page and publishes the answer once', async () => {
    const factory = fixture();
    const published: AgentSessionRuntimeEvent[] = [];
    factory.finishVendorQuestion();
    factory.setMessagePages([[acceptedPrompt], [], [ownReply]]);
    const operations = await openObservedFactory(factory, published, 'create');
    try {
      await operations.sendTurnPrompt(input.input.text, { localId: 'first', turnId: 'turn-one' });
      factory.failMessagesOnce('1');
      expect(await operations.observeCloudTranscript!()).toEqual({ status: 'unavailable', code: 'factory_cloud_http_503' });
      expect(requestedMessageCursors(factory.request)).toEqual([null, '1']);
      expect(published).not.toContainEqual(expect.objectContaining({ kind: 'turn-complete' }));

      expect(await operations.observeCloudTranscript!()).toEqual({ status: 'observed' });
      expect(requestedMessageCursors(factory.request)).toEqual([null, '1', '1', '2']);
      expect(published.filter(event => 'messageId' in event && event.messageId === ownReply.id))
        .toEqual([expect.objectContaining({ messageId: ownReply.id, turnId: 'turn-one' })]);
      expect(published.filter(event => event.kind === 'turn-complete')).toHaveLength(1);
      expect(submittedPrompts(factory.request)).toEqual([input.input.text]);
    } finally { await operations.resetOrDisposeRuntime('runtime_recovery'); }
  });

  it('stops a Factory turn while a transcript page is pending', async () => {
    const factory = fixture();
    const published: AgentSessionRuntimeEvent[] = [];
    factory.finishVendorQuestion();
    factory.setRunning();
    factory.setMessagePages([[acceptedPrompt], [], [ownReply]]);
    const middle = factory.holdMessagePage('1');
    const operations = await openObservedFactory(factory, published, 'create');
    try {
      await operations.sendTurnPrompt(input.input.text, { localId: 'first', turnId: 'turn-one' });
      const reading = operations.observeCloudTranscript!();
      await Promise.race([middle.started, reading.then(() => {
        throw new Error('The transcript read finished before requesting the middle page');
      })]);

      factory.setIdle();
      factory.answerInterrupt(200, { status: 'idle' });
      await operations.cancelTurn();
      expect(published).toContainEqual(expect.objectContaining({ kind: 'turn-cancelled', turnId: 'turn-one' }));

      middle.release();
      expect(await reading).toEqual({ status: 'observed' });
      expect(published.filter(event => event.kind === 'turn-complete' || event.kind === 'turn-cancelled'))
        .toEqual([expect.objectContaining({ kind: 'turn-cancelled', turnId: 'turn-one' })]);
    } finally {
      middle.release();
      await operations.resetOrDisposeRuntime('runtime_recovery');
    }
  });

  it('restarts during a middle page and projects only messages that are missing', async () => {
    const factory = fixture();
    const published: AgentSessionRuntimeEvent[] = [];
    const committed = new Map<string, number>();
    factory.finishVendorQuestion();
    factory.setRunning();
    factory.setMessagePages([[acceptedPrompt, ownReply]]);
    let operations = await openObservedFactory(factory, published, 'create', committed);
    const middle = factory.holdMessagePage('1');
    try {
      await operations.sendTurnPrompt(input.input.text, { localId: 'first', turnId: 'turn-one' });
      expect(await operations.observeCloudTranscript!()).toEqual({ status: 'observed' });
      expect(committed.has(ownReply.id)).toBe(true);
      const started = published.find(event => event.kind === 'turn-start');
      if (started?.kind !== 'turn-start' || !started.agentTurnId) throw new Error('Expected the accepted Factory turn');

      const finalReply = factoryMessage('reply-final', 'assistant', 'Final answer', 4);
      factory.setMessagePages([[acceptedPrompt, ownReply], [], [finalReply]]);
      const reading = operations.observeCloudTranscript!();
      await middle.started;
      await operations.resetOrDisposeRuntime('runtime_recovery');
      expect(await reading).toMatchObject({ status: 'unavailable' });
      middle.release();
      expect(requestedMessageCursors(factory.request)).toEqual([null, null, '1']);
      expect(published).not.toContainEqual(expect.objectContaining({ kind: 'turn-complete' }));

      factory.setIdle();
      operations = await openObservedFactory(factory, published, 'resume', committed);
      operations.takeUpCloudTurn!({ turnId: started.turnId, agentTurnId: started.agentTurnId });
      expect(await operations.observeCloudTranscript!()).toEqual({ status: 'observed' });
      expect(requestedMessageCursors(factory.request).slice(3)).toEqual([null, '1', '2']);
      expect(published.filter(event => 'messageId' in event && event.messageId === ownReply.id)).toHaveLength(1);
      expect(published).toContainEqual(expect.objectContaining({ messageId: finalReply.id, turnId: 'turn-one' }));
      expect(published.filter(event => event.kind === 'turn-complete')).toHaveLength(1);
      expect(submittedPrompts(factory.request)).toEqual([input.input.text]);
    } finally {
      middle.release();
      await operations.resetOrDisposeRuntime('runtime_recovery');
    }
  });

  it.each([
    { when: 'with only a later reply', outcome: 'turn-failed', pages: [[acceptedPrompt, laterPrompt, laterReply]] },
    { when: 'with both replies in one page', outcome: 'turn-complete', pages: [[acceptedPrompt, ownReply, laterPrompt, laterReply]] },
    { when: 'with replies on different pages', outcome: 'turn-complete', pages: [[laterPrompt, laterReply], [acceptedPrompt, ownReply]] },
    { when: 'with the later prompt on a subsequent page', outcome: 'turn-failed', pages: [[acceptedPrompt, laterReply], [laterPrompt]] },
    { when: 'with the accepted prompt on a subsequent page', outcome: 'turn-complete', pages: [[ownReply, laterPrompt, laterReply], [acceptedPrompt]] },
    { when: 'between readings', outcome: 'turn-failed' },
    { when: 'across restart', outcome: 'turn-failed' },
    { when: 'across a paged restart', outcome: 'turn-failed' },
    { when: 'after reopening mid-turn', outcome: 'turn-failed' },
    { when: 'with a reply between readings', outcome: 'turn-complete' },
    { when: 'after Stop', outcome: 'turn-cancelled' },
  ] as const)('publishes Factory $outcome $when and accepts the next message', async scenario => {
      const { when, outcome } = scenario;
      const factory = fixture();
      factory.finishVendorQuestion();
      const published: AgentSessionRuntimeEvent[] = [];
      let operations = await openObservedFactory(factory, published, 'create');
      const terminal = () => published.filter(event => event.kind === 'turn-complete' || event.kind === 'turn-failed' || event.kind === 'turn-cancelled');
      const observe = () => expect(operations.observeCloudTranscript!()).resolves.toEqual({ status: 'observed' });
      try {
        await operations.sendTurnPrompt(input.input.text, { localId: 'first', turnId: 'turn-one' });
        const started = published.find(event => event.kind === 'turn-start');
        expect(started).toMatchObject({ turnId: 'turn-one', agentTurnId: 'message-one' });
        if (started?.kind !== 'turn-start' || !started.agentTurnId) throw new Error('Expected the accepted Factory turn');

        if (when === 'after reopening mid-turn') factory.setRunning();
        else factory.finishWithoutReply(1);
        await observe();
        expect(terminal()).toEqual([]);
        if (when === 'across restart' || when === 'across a paged restart' || when === 'after reopening mid-turn') {
          await operations.resetOrDisposeRuntime('runtime_recovery');
          operations = await openObservedFactory(factory, published, 'resume');
          operations.takeUpCloudTurn!({ turnId: started.turnId, agentTurnId: started.agentTurnId });
        }
        if (when === 'across restart') {
          // A restarted host can still see the prior idle snapshot after the new prompt appears in history.
          await observe();
          expect(terminal()).toEqual([]);
          // The person may still be answering a question in Factory.
          factory.finishWithoutReply(4);
          factory.holdVendorQuestion();
          await observe();
          expect(terminal()).toEqual([]);
          expect(published).toContainEqual(expect.objectContaining({ messageId: 'factory-input:request-one' }));
          factory.finishVendorQuestion();
        }
        if ('pages' in scenario) {
          factory.setMessagePages(scenario.pages);
        } else if (outcome === 'turn-complete') factory.recordReply();
        else {
          if (outcome === 'turn-cancelled') {
            factory.setRunning();
            await operations.cancelTurn();
            await observe();
            expect(terminal()).toEqual([]);
          }
          factory.finishWithoutReply(4);
        }
        if (when === 'across a paged restart') factory.paginateEndNote();
        await observe();
        expect(terminal()).toMatchObject([{
          kind: outcome, turnId: 'turn-one',
          ...(outcome === 'turn-failed' ? { diagnostic: { code: 'factory_cloud_turn_without_answer' } } : {}),
        }]);
        if (outcome === 'turn-complete') expect(published).toContainEqual(expect.objectContaining({
          messageId: 'reply-one', text: 'Review ready', turnId: 'turn-one',
        }));
        if ('pages' in scenario) {
          const laterEvent = published.find(event => 'messageId' in event && event.messageId === 'reply-two');
          expect(laterEvent).toMatchObject({ text: 'The logs are clear' });
          expect(laterEvent).not.toHaveProperty('turnId');
        }
        await operations.sendTurnPrompt('Go on', { localId: 'next', turnId: 'turn-two' });
        expect(submittedPrompts(factory.request)).toEqual([input.input.text, 'Go on']);
      } finally { await operations.resetOrDisposeRuntime('runtime_recovery'); }
    },
  );

  it('reads pending elicitations while loading history after reading session status', async () => {
    const factory = fixture();
    const descriptor = factory.runtime.sessions.resolveCloudSourceDescriptor?.({
      kind: 'environment', selection: { savedEnvironmentId: 'environment:env-one' },
    });
    const session = await factory.runtime.sessions.open({
      kind: 'create', sessionId: 'happier-session', cwd: '/managed', sessionDirectoryKind: 'managed',
      runtimeDescriptorV1: descriptor ?? undefined, connectedAccounts: [{ purpose: 'factory-cloud', account }],
    }, factory.context);
    const messages = Promise.withResolvers<void>();
    try {
      await expect(session.send(input)).resolves.toEqual({ status: 'admitted' });
      factory.finishVendorQuestion();
      factory.recordReply();
      factory.holdMessages(messages.promise);
      const replay = session.readCloudTranscript!({ after: null, signal });
      await factory.messagesStarted;
      const requestsBeforeHistoryResponds = { ...factory.started };
      messages.resolve();
      expect(await replay).toMatchObject({
        status: 'replay', terminalTurn: { kind: 'turn-complete', turnId: 'turn-one' },
        events: expect.arrayContaining([expect.objectContaining({ messageId: 'reply-one' })]),
      });
      expect(requestsBeforeHistoryResponds).toEqual({ status: 1, messages: 1, elicitations: 1 });
      expect(factory.started).toEqual({ status: 1, messages: 1, elicitations: 1 });
      for (const [call] of factory.request.mock.calls.filter(([call]) => call.url.includes('?'))) {
        expect(new URL(call.url).searchParams.get('computerId')).toBe('factory-computer');
      }
    } finally {
      messages.resolve();
      await session.dispose();
    }
  });

  it('sends the explicitly selected model on Factory Start and omits it from the retained Session', async () => {
    const factory = fixture();
    const descriptor = factory.runtime.sessions.resolveCloudSourceDescriptor?.({
      kind: 'environment', selection: { savedEnvironmentId: 'environment:env-one' },
    });
    const session = await factory.runtime.sessions.open({
      kind: 'create', sessionId: 'happier-session', cwd: '/managed', sessionDirectoryKind: 'managed',
      runtimeDescriptorV1: descriptor ?? undefined, connectedAccounts: [{ purpose: 'factory-cloud', account }],
      configuration: {
        mode: { value: null, updatedAtMs: 0 },
        model: { value: 'glm-5.3-flash', selectionSource: 'explicit', updatedAtMs: 0 },
        permissionIntent: { value: 'yolo', updatedAtMs: 0 },
        options: {},
      },
    }, factory.context);
    try {
      await expect(session.send(input)).resolves.toEqual({ status: 'admitted' });
      factory.finishVendorQuestion();
      factory.recordReply();
      await session.readCloudTranscript?.({ after: null, signal });
      await expect(session.send({
        ...input, inputIds: ['next'], input: { text: 'Continue the review' }, delivery: { kind: 'newTurn', turnId: 'turn-two' },
      })).resolves.toEqual({ status: 'admitted' });

      const executeBodies = submittedExecuteBodies(factory.request);
      expect(executeBodies).toEqual([
        { target: { kind: 'environment', environmentId: 'env-one' }, prompt: input.input.text, model: 'glm-5.3-flash' },
        { target: { kind: 'session', sessionId: 'factory-session' }, prompt: 'Continue the review' },
      ]);
    } finally {
      await session.dispose();
    }
  });


  it.each([
    { workspaceWrites: 'deny' },
    { unlistedTools: 'deny' },
    { unlistedTools: 'ask' },
  ] as const)('refuses unenforceable Cloud configuration %j before a Factory request', async restriction => {
    const factory = fixture();
    const descriptor = factory.runtime.sessions.resolveCloudSourceDescriptor?.({
      kind: 'environment', selection: { savedEnvironmentId: 'environment:env-one' },
    });
    const configuration = {
      mode: { value: null, updatedAtMs: 0 },
      model: { value: null, updatedAtMs: 0 },
      permissionIntent: { value: 'yolo' as const, updatedAtMs: 0 },
      options: {},
    };
    const request = {
      kind: 'create' as const, sessionId: 'happier-session', cwd: '/managed', sessionDirectoryKind: 'managed' as const,
      runtimeDescriptorV1: descriptor ?? undefined, connectedAccounts: [{ purpose: 'factory-cloud', account }],
    };

    await expect(factory.runtime.sessions.open({
      ...request, configuration: { ...configuration, ...restriction },
    }, factory.context)).rejects.toMatchObject({
      code: 'cloud_permission_policy_unsupported', data: { effectAttempted: false }, retryable: false,
    });
    expect(factory.request).not.toHaveBeenCalled();

    const unrestricted = await factory.runtime.sessions.open({
      ...request, configuration: { ...configuration, workspaceWrites: 'allow' },
    }, factory.context);
    try {
      await expect(unrestricted.send(input)).resolves.toEqual({ status: 'admitted' });
      expect(factory.request).toHaveBeenCalledTimes(1);
    } finally {
      await unrestricted.dispose();
    }
  });

  it.each(['refused send', 'interrupted send', 'interrupted read'] as const)('reports a Factory %s through Fetch', async failure => {
    const factory = fixture();
    const descriptor = factory.runtime.sessions.resolveCloudSourceDescriptor?.({ kind: 'environment', selection: { savedEnvironmentId: 'environment:env-one' } });
    const fetch = vi.fn(async () => Response.json({
      sessionId: 'factory-session', computerId: 'factory-computer', messageId: 'message-one',
    }, { status: 202 }));
    const { request } = createFetchPluginHttpRuntime(fetch);
    const session = await factory.runtime.sessions.open({ kind: 'create', sessionId: 'happier-session', cwd: '/managed',
      sessionDirectoryKind: 'managed', runtimeDescriptorV1: descriptor ?? undefined, connectedAccounts: [{ purpose: 'factory-cloud', account }] }, {
      ...factory.context, services: { ...factory.context.services, http: { ...factory.context.services.http, request } },
    });
    const events: AgentSessionRuntimeEvent[] = [];
    session.watch(event => events.push(event));
    const socketError = new TypeError('fetch failed', { cause: Object.assign(new Error('Connection failed'), {
      code: failure === 'refused send' ? 'ECONNREFUSED' : 'ECONNRESET',
    }) });
    try {
      if (failure === 'interrupted read') {
        await expect(session.send(input)).resolves.toEqual({ status: 'admitted' });
        fetch.mockRejectedValueOnce(socketError);
        await expect(session.readCloudTranscript!({ after: null, signal })).resolves.toMatchObject({ status: 'unavailable' });
        expect(events).toContainEqual(expect.objectContaining({
          kind: 'turn-progress', turnId: 'turn-one', retry: { reason: 'connection_failed' },
        }));
      } else {
        fetch.mockRejectedValueOnce(socketError);
        if (failure === 'refused send') {
          await expect(session.send(input)).resolves.toMatchObject({ status: 'rejected', diagnostic: { code: 'cloud_agent_unreachable' } });
          await expect(session.send(input)).resolves.toEqual({ status: 'admitted' });
        } else {
          await expect(session.send(input)).resolves.toEqual({ status: 'admitted' });
          expect(events).toContainEqual(expect.objectContaining({
            kind: 'input-custody-unknown', issue: expect.objectContaining({ code: 'input_custody_unknown' }),
          }));
          expect(fetch).toHaveBeenCalledTimes(1);
        }
      }
    } finally {
      await session.dispose();
    }
  });

  it.each(['create', 'resume'] as const)('sends a new message after losing a %s receipt without resending the first', async (kind) => {
    const factory = fixture();
    const { purpose } = FACTORY_CLOUD_QUALIFIED_PURPOSE;
    const source = kind === 'create'
      ? { kind: 'environment' as const, selection: { savedEnvironmentId: 'environment:env-one' } }
      : { kind: 'resume' as const, providerSessionId: 'factory-session' };
    const descriptor = factory.runtime.sessions.resolveCloudSourceDescriptor?.(source);
    expect(DROID_CLOUD_UI).toHaveProperty('cloudResumeById', true);
    const session = await factory.runtime.sessions.open({
      kind, sessionId: 'happier-session', cwd: '/managed', sessionDirectoryKind: 'managed',
      ...(source.kind === 'resume' ? { providerSessionId: source.providerSessionId } : {}),
      runtimeDescriptorV1: descriptor ?? undefined, connectedAccounts: [{ purpose, account }],
    }, factory.context);
    const { operations } = createNativeAgentSessionOperations({
      host: {
        logger: { debug() {}, warn() {}, infoFile() {} },
        classifyRuntimeIssue() { throw new Error('Unexpected runtime exit'); },
      },
      session,
      expectedSessionId: 'happier-session',
      directFacets: {
        context: factory.context, cwd: '/managed', connectedAccounts: [],
        capabilities: { open: ['create', 'resume'], delivery: ['newTurn'] },
        cancellation: { declared: false }, configuration: { declared: false }, compaction: { capability: null },
      },
    });
    const events: AgentSessionRuntimeEvent[] = [];
    operations.subscribeRuntimeEvents(event => events.push(event));
    const pendingIssues: unknown[] = [];
    operations.setOnPromptDeliveryOutcome?.(evidence => {
      const outcome = normalizeHostProviderInputOutcome(evidence);
      if (outcome) pendingIssues.push(projectSessionProviderInputRuntimeIssue(outcome, 1));
    });
    try {
      expect(factory.request).not.toHaveBeenCalled();
      factory.request.mockRejectedValueOnce(new Error('Connection lost after request body'));
      const original = { localId: 'first', turnId: 'turn-one' };
      await operations.sendTurnPrompt(input.input.text, original);
      await operations.waitForTurnCompletion();
      expect(events).toContainEqual(expect.objectContaining({
        kind: 'input-custody-unknown',
        issue: expect.objectContaining({ code: 'input_custody_unknown', message: expect.stringContaining('Check Factory') }),
      }));
      const uncertain = events.find(event => event.kind === 'input-custody-unknown');
      expect(uncertain?.issue.message?.includes('second conversation')).toBe(kind === 'create');
      expect(pendingIssues).toEqual([kind === 'create' ? {
        v: 1, scope: 'primary_session', status: 'failed', source: 'agent_session_error',
        occurredAt: 1, code: 'cloud_initial_receipt_unknown',
      } : undefined]);
      cloudProviderConformance.ambiguousSubmit(events, submittedPrompts(factory.request), 'first', input.input.text);
      await expect(operations.sendTurnPrompt(input.input.text, original)).rejects.toThrow();
      expect(factory.request).toHaveBeenCalledTimes(1);

      factory.request.mockImplementationOnce(async request => ({
        status: 202, headers: {}, finalUrl: request.url,
        body: new TextEncoder().encode(JSON.stringify({
          sessionId: 'factory-session', computerId: 'factory-computer', messageId: 'message-two',
        })),
      }));
      await operations.sendTurnPrompt('Check a different file', { localId: 'second', turnId: 'turn-two' });
      const target = kind === 'create'
        ? { kind: 'environment', environmentId: 'env-one' }
        : { kind: 'session', sessionId: 'factory-session' };
      expect(submittedExecuteBodies(factory.request)).toEqual([
        { target, prompt: input.input.text },
        { target, prompt: 'Check a different file' },
      ]);
      expect(events).toContainEqual(expect.objectContaining({ kind: 'turn-start', startingInputId: 'second' }));
    } finally {
      await operations.resetOrDisposeRuntime('runtime_recovery');
    }
  });
});
