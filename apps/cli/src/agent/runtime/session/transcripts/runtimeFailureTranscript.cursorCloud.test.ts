import { describe, expect, it } from 'vitest';
import { AgentSessionRuntimeEventV1Schema } from '@happier-dev/protocol';
import { normalizeRawMessage } from '@happier-dev/session-core/raw';
import { createReducer, reducer } from '@happier-dev/session-core';
import type { AgentSessionRuntimeContext, AgentSessionRuntimeEvent } from '@happier-dev/plugin-sdk/agents/runtime';
import type { HttpResponse, HttpService } from '@happier-dev/plugin-sdk/http';

import { buildAcpAgentMessageEnvelope } from '@/api/session/acpMessageEnvelope';
import { createCursorAgentRuntime } from '../../../../../../../packages/plugins/cursor/src/agent/runtime/engine';
import { createRuntimeFailureTranscriptProjector } from './runtimeFailureTranscript';

it('writes the Agent stopped message when the Agent process exits during a turn', async () => {
  const sessionId = 'agent-process-exit';
  const rows: unknown[] = [];
  const project = createRuntimeFailureTranscriptProjector({ provider: 'pi', providerName: 'Pi', session: {
    sessionId,
    enqueueAgentMessageCommitted: async (_provider, body, options) => {
      rows.push({ body, meta: options.meta });
      return { persisted: true, delivered: true, committedSequence: rows.length };
    },
  } });
  await project(AgentSessionRuntimeEventV1Schema.parse({ sessionId, sequence: 1, emittedAtMs: 1,
    kind: 'turn-failed', turnId: 'sending', diagnostic: {
      code: 'pi_rpc_unexpected_exit', severity: 'error', details: { v: 1, source: 'agent_process_exit' },
    },
  }));
  expect(rows).toContainEqual(expect.objectContaining({
    body: { type: 'message', message: 'The agent stopped with an error.' },
    meta: expect.objectContaining({ runtimeIssueV1: expect.objectContaining({ source: 'agent_process_exit' }) }),
  }));
});

describe('Cursor Cloud refusal in the Session transcript', () => {
  it('keeps the typed usage-limit refusal and request ID, and gives the vendor\'s reason only to the reader of the row', async () => {
    const sessionId = 'cursor-cloud-refusal';
    const signal = new AbortController().signal;
    const vendorMessage = 'You have reached the Cursor Cloud Agent usage limit for this team.';
    const requestId = 'req-cursor-create-1219';
    const http = {
      async request(request): Promise<HttpResponse> {
        const path = new URL(request.url).pathname;
        if (request.method === 'GET' && path === '/v1/environments/cursor-environment') {
          return { status: 200, finalUrl: request.url, headers: {},
            body: new TextEncoder().encode(JSON.stringify({ id: 'cursor-environment', name: 'Named environment' })) };
        }
        expect(request.method).toBe('POST');
        expect(path).toBe('/v1/agents');
        expect(request.headers).toMatchObject({ authorization: 'Bearer fixture-key' });
        return {
          status: 400,
          finalUrl: request.url,
          headers: { 'x-request-id': requestId },
          body: new TextEncoder().encode(JSON.stringify({
            error: { code: 'usage_limit_exceeded', message: vendorMessage },
          })),
        };
      },
    } satisfies Pick<HttpService, 'request'>;
    const connectedAccounts = {
      materialize: async () => ({ kind: 'httpHeaders', headers: { authorization: 'Bearer fixture-key' } }),
    };
    const runtime = await createCursorAgentRuntime({
      plugin: { id: 'happier.agent.cursor', version: '0.0.0' }, agent: { id: 'cursor' }, signal,
    });
    const descriptor = await runtime.sessions?.resolveCloudSourceDescriptor?.({
      kind: 'environment', selection: { savedEnvironmentId: 'cursor-environment' },
    });
    if (!runtime.sessions || !descriptor) throw new Error('Expected the Cursor Cloud runtime');
    const modes: AgentSessionRuntimeContext['session']['services']['modes'] = { bind: () => ({ dispose() {} }) };
    const session = await runtime.sessions.open({ kind: 'create', sessionId, cwd: '/fixture', runtimeDescriptorV1: descriptor }, {
      signal, services: { http, connectedAccounts },
      session: { id: sessionId, services: { modes } },
    } as unknown as AgentSessionRuntimeContext);

    const stored: NonNullable<ReturnType<typeof normalizeRawMessage>>[] = [];
    const project = createRuntimeFailureTranscriptProjector({ provider: 'cursor', providerName: 'Cursor', session: {
      sessionId, enqueueAgentMessageCommitted: async (provider, body, options) => {
        const row = normalizeRawMessage(options.localId, options.localId, 1,
          buildAcpAgentMessageEnvelope({ provider, body, meta: options.meta }), { seq: 1 });
        if (row) stored.push(row);
        return { persisted: true, delivered: true, committedSequence: 1 };
      },
    } });
    const events: AgentSessionRuntimeEvent[] = [];
    const watcher = session.watch(event => events.push(event));
    try {
      const result = await session.send({
        inputIds: ['first'], input: { text: 'Start here' }, delivery: { kind: 'newTurn', turnId: 'first' },
      });
      expect(result).toMatchObject({ status: 'rejected', diagnostic: {
        details: { httpStatus: 400, vendorCode: 'usage_limit_exceeded', requestId,
          source: 'usage_limit', usageLimit: expect.objectContaining({ limitCategory: 'usage_limit', quotaScope: 'unknown' }) },
      } });
      for (const event of events) await project(AgentSessionRuntimeEventV1Schema.parse(event));
      const messages = reducer(createReducer(), stored, null).messages;
      expect(messages).toEqual([expect.objectContaining({ kind: 'agent-text', meta: expect.objectContaining({
        runtimeIssueV1: expect.objectContaining({ code: 'usage_limit' }),
      }) })]);
      expect(JSON.stringify(messages[0]!.meta)).not.toContain(vendorMessage);
      expect(messages[0]).toMatchObject({
        text: `Cursor input rejected: Usage limit reached: ${vendorMessage} (Cursor request ID ${requestId})`,
        meta: { runtimeIssueV1: {
          source: 'usage_limit',
          failureCause: { requestId },
        } },
      });
    } finally {
      watcher.dispose();
      await session.dispose();
    }
  });
});
