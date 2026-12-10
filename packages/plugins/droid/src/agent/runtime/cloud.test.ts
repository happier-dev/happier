import { describe, expect, it, vi } from 'vitest';
import type { AgentSessionRuntimeContext, AgentSessionRuntimeEvent } from '@happier-dev/plugin-sdk/agents/runtime';
import type { HttpService } from '@happier-dev/plugin-sdk/http';
import { createForegroundPurposeOwnerFixture } from '@/daemon/agentRuntime/prepareForegroundAdmission.connectedServices.testkit';
import { createStablePluginConnectedAccountsHost } from '@/plugins/runtime/invocation/services/connectedAccounts';

import { createDroidAgentRuntime } from './factory.js';
import { FACTORY_CLOUD_ORIGIN, FACTORY_CLOUD_QUALIFIED_PURPOSE } from '../../connectedAccounts/cloudIdentity.js';

const signal = new AbortController().signal;
const account = { service: { pluginId: 'happier.agent.droid', localId: 'factory-cloud' }, accountId: 'factory' };
const materialize = () => Promise.resolve({ kind: 'httpHeaders', headers: { authorization: 'Bearer synthetic-factory-key' } });
const input = { inputIds: ['first'] as [string], input: { text: 'Review this repository' }, delivery: { kind: 'newTurn', turnId: 'turn-one' } as const };

function fixture() {
  let pending = true;
  let awaitingInput = true;
  let status: 'idle' | 'running' = 'idle';
  const request = vi.fn<HttpService['request']>(async request => {
    const url = new URL(request.url);
    expect(url.origin).toBe(FACTORY_CLOUD_ORIGIN);
    expect(request.headers?.authorization).toBe('Bearer synthetic-factory-key');
    const body = request.body ? JSON.parse(new TextDecoder().decode(request.body)) : null;
    const reply = (status: number, value: unknown) => ({ status, headers: {}, body: new TextEncoder().encode(JSON.stringify(value)), finalUrl: request.url });
    if (url.pathname === '/api/v0/droid/execute') {
      expect(body.target).toEqual(body.prompt === input.input.text ? { kind: 'environment', environmentId: 'env-one' } : { kind: 'session', sessionId: 'factory-session' });
      return reply(202, { sessionId: 'factory-session', computerId: 'factory-computer', messageId: 'message-one' });
    }
    if (url.pathname.endsWith('/elicitations')) {
      return reply(200, { elicitations: awaitingInput ? [{ kind: 'permission', requestId: 'request-one' }] : [] });
    }
    if (url.pathname.endsWith('/messages')) {
      const message = (id: string, role: string, text: string, createdAt: number) => ({ id, role, createdAt, content: [{ type: 'text', text }] });
      return reply(200, { messages: [message('message-one', 'user', input.input.text, 2), message('older', 'assistant', 'A previous response', 1),
        ...(pending ? [] : [message('reply-one', 'assistant', 'Review ready', 3)])], pagination: { hasMore: false, nextCursor: null } });
    }
    expect(url.pathname).toBe('/api/v0/sessions/factory-session');
    return reply(200, { sessionId: 'factory-session', computerId: 'factory-computer', status,
      artifacts: pending ? [] : [{ kind: 'pull_request', id: 'review-one', url: 'https://github.com/example/project/pull/42' }] });
  });
  const runtime = createDroidAgentRuntime({ plugin: { id: 'happier.agent.droid', version: '0.0.0' }, agent: { id: 'droid' }, signal });
  const context = { signal, services: { http: { request }, connectedAccounts: { materialize } } } as unknown as AgentSessionRuntimeContext;
  return { runtime, context, request, finishVendorQuestion() { awaitingInput = false; }, setRunning() { status = 'running'; },
    recordReply() { pending = false; status = 'idle'; } };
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
    const descriptor = factory.runtime.sessions.resolveRetainedSourceDescriptor?.({ kind: 'provider_session.v1', source: 'cloud', savedEnvironmentId: 'computer:own-computer' });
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

  it('keeps the accepted factory session and a vendor-held elicitation through requested history', async () => {
    const factory = fixture();
    const descriptor = factory.runtime.sessions.resolveRetainedSourceDescriptor?.({ kind: 'provider_session.v1', source: 'cloud', savedEnvironmentId: 'environment:env-one' });
    expect(descriptor).toMatchObject({ agentId: 'droid', agent: { source: 'cloud', savedEnvironmentId: 'environment:env-one' } });
    const session = await factory.runtime.sessions.open({ kind: 'create', sessionId: 'happier-session', cwd: '/managed', sessionDirectoryKind: 'managed',
      runtimeDescriptorV1: descriptor ?? undefined, connectedAccounts: [{ purpose: 'factory-cloud', account }] }, factory.context);
    const events: AgentSessionRuntimeEvent[] = [];
    session.watch(event => events.push(event));
    try {
      expect(factory.request).not.toHaveBeenCalled();
      await expect(session.send({ ...input, causalPermissionAuthority: {
        kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'default',
      } })).resolves.toMatchObject({
        status: 'rejected', diagnostic: { code: 'cloud_permission_policy_unsupported' }, retryable: false,
      });
      expect(factory.request).not.toHaveBeenCalled();
      await expect(session.send({ ...input, causalPermissionAuthority: {
        kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'yolo',
      } })).resolves.toEqual({ status: 'admitted' });
      expect(factory.request).toHaveBeenCalledTimes(1);
      expect(events).toContainEqual(expect.objectContaining({ kind: 'provider-session-id', providerSessionId: 'factory-session' }));
      await expect(session.readCloudTranscript?.({ after: null, signal })).resolves.toMatchObject({ status: 'replay',
        events: expect.arrayContaining([expect.objectContaining({ messageId: 'factory-input:request-one' })]) });
      expect(factory.request.mock.calls.map(([call]) => new URL(call.url).pathname)).toContain('/api/v0/sessions/factory-session/elicitations');
      expect(events).not.toContainEqual(expect.objectContaining({ kind: 'turn-complete' }));
      factory.finishVendorQuestion();
      const stale = await session.readCloudTranscript?.({ after: null, signal });
      expect(stale).toMatchObject({ status: 'replay' });
      expect(stale).not.toHaveProperty('terminalTurn');
      factory.setRunning();
      const running = await session.readCloudTranscript?.({ after: null, signal });
      expect(running).toMatchObject({ status: 'replay', events: expect.arrayContaining([expect.objectContaining({ messageId: 'factory-status:message-one:running' })]) });
      expect(running).not.toHaveProperty('terminalTurn');
      factory.recordReply();
      const completion = expect.objectContaining({ kind: 'turn-complete', turnId: 'turn-one', sessionId: 'happier-session' });
      await expect(session.readCloudTranscript?.({ after: null, signal })).resolves.toMatchObject({
        status: 'replay', terminalTurn: completion, events: expect.arrayContaining([
          expect.objectContaining({ messageId: 'reply-one', text: 'Review ready' }),
          expect.objectContaining({ messageId: 'factory-review:review-one', text: expect.stringContaining('https://github.com/example/project/pull/42') }),
        ]),
      });
      // Reusing the same cursor represents a failed durable replay. The adapter leaves completion to the host.
      await expect(session.readCloudTranscript?.({ after: null, signal })).resolves.toMatchObject({ status: 'replay', terminalTurn: completion });
      expect(events).not.toContainEqual(completion);
      await expect(session.send({ ...input, inputIds: ['next'], input: { text: 'Continue the review' }, delivery: { kind: 'newTurn', turnId: 'turn-two' } })).resolves.toEqual({ status: 'admitted' });
      expect(factory.request.mock.calls.filter(([call]) => call.method === 'POST')).toHaveLength(2);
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
    const descriptor = factory.runtime.sessions.resolveRetainedSourceDescriptor?.({
      kind: 'provider_session.v1', source: 'cloud', savedEnvironmentId: 'environment:env-one',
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

  it('resumes the retained Factory ID and declines to resubmit an unacknowledged turn', async () => {
    const factory = fixture();
    const { purpose } = FACTORY_CLOUD_QUALIFIED_PURPOSE;
    const descriptor = factory.runtime.sessions.resolveRetainedSourceDescriptor?.({ kind: 'provider_session.v1', source: 'cloud', providerSessionId: 'factory-session' });
    expect(descriptor).toMatchObject({ agent: { source: 'cloud', providerSessionId: 'factory-session' } });
    const session = await factory.runtime.sessions.open({ kind: 'resume', sessionId: 'happier-session', cwd: '/managed', sessionDirectoryKind: 'managed',
      providerSessionId: 'factory-session', runtimeDescriptorV1: descriptor ?? undefined, connectedAccounts: [{ purpose, account }] }, factory.context);
    const events: AgentSessionRuntimeEvent[] = [];
    session.watch(event => events.push(event));
    try {
      expect(factory.request).not.toHaveBeenCalled();
      factory.request.mockRejectedValueOnce(new Error('Connection lost after request body'));
      await expect(session.send(input)).resolves.toEqual({ status: 'admitted' });
      const request = factory.request.mock.calls[0]?.[0];
      expect(request?.method).toBe('POST');
      expect(JSON.parse(new TextDecoder().decode(request?.body))).toMatchObject({ target: { kind: 'session', sessionId: 'factory-session' } });
      expect(events).toContainEqual(expect.objectContaining({ kind: 'input-custody-unknown', issue: expect.objectContaining({ code: 'input_custody_unknown' }) }));
      await expect(session.send(input)).resolves.toMatchObject({ status: 'rejected' });
      expect(factory.request).toHaveBeenCalledTimes(1);
    } finally {
      await session.dispose();
    }
  });
});
