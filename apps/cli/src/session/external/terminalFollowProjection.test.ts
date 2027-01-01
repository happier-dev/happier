import {
  AgentSessionRuntimeEventSchema,
  type AgentSessionRuntimeEvent,
} from '@happier-dev/protocol/runtime';
import { describe, expect, it, vi } from 'vitest';

import { projectRuntimeTranscriptEvent } from '@/agent/runtime/session/transcripts/projectRuntimeTranscriptEvent';
import type { CommittedTranscriptMessageOptions } from '@/api/session/transcriptPort';

import { createExternalSessionTerminalFollowProjector } from './terminalFollowProjection';

describe('createExternalSessionTerminalFollowProjector', () => {
  it('publishes an untimed Muse call through the runtime writer using host emission time', async () => {
    const writes: unknown[] = [];
    const session = { sessionId: 'session-1', enqueueAgentMessageCommitted: async (provider: string, body: unknown) => {
      writes.push({ provider, body }); return { persisted: true as const, delivered: true as const };
    } };
    const events: AgentSessionRuntimeEvent[] = [];
    const publish = createExternalSessionTerminalFollowProjector({ sessionId: session.sessionId, agentId: 'muse',
      projectRuntimeEvent: (event, admission) => {
        events.push(event);
        return projectRuntimeTranscriptEvent({ session, provider: 'muse', event, admission });
      },
    });
    const before = Date.now();
    await publish({ kind: 'data', fromCursor: null, nextCursor: 'next', items: [{
      id: 'native:tool-call', kind: 'event', data: { role: 'agent', content: {
        type: 'acp', agentId: 'muse', data: { type: 'tool-call', callId: 'call', name: 'search', input: {} },
      } },
    }] });
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ kind: 'tool-call', toolCallId: 'call' });
    expect(events[0].emittedAtMs).toBeGreaterThanOrEqual(before);
    expect(events[0].emittedAtMs).toBeLessThanOrEqual(Date.now());
    expect(writes).toEqual([expect.objectContaining({ provider: 'muse', body: expect.objectContaining({ type: 'tool-call', callId: 'call' }) })]);
  });
  it('retains opaque native user content through the real host transcript writer', async () => {
    const nativeContent = [{ type: 'audio', fileId: 'native-audio', runtimeTurnId: 'inert' }];
    const writes: unknown[] = [];
    const session = { sessionId: 'session-1', enqueueUserTextMessageCommitted: async (_text: string, options: unknown) => {
      writes.push(options); return { persisted: true as const, delivered: true as const };
    } };
    const publish = createExternalSessionTerminalFollowProjector({ sessionId: session.sessionId, agentId: 'codex',
      projectRuntimeEvent: (event, admission) => projectRuntimeTranscriptEvent({ session, event, admission }),
    });
    await publish({ kind: 'data', fromCursor: null, nextCursor: 'cursor-1', items: [{ id: 'native-user', localId: 'native-user',
      kind: 'user', userProjection: 'terminal_origin', timestampMs: 1,
      data: { role: 'user', content: { type: 'text', text: 'Inspect audio' }, meta: { nativeContent, runtimeTurnId: 'not authoritative' } },
    }] });
    expect(writes).toEqual([expect.objectContaining({ meta: {
      nativeContent, happierProvenanceV1: { v: 1, kind: 'host', producer: 'runtimeTranscript' },
    } })]);
  });

  it('leaves what was said before a conversation was linked with the Agent', async () => {
    const published: Array<string | undefined> = [];
    const materializeTranscriptMedia = vi.fn(async () => undefined);
    const observed: string[] = [];
    const publish = createExternalSessionTerminalFollowProjector({
      sessionId: 'session-1', agentId: 'claude', materializeTranscriptMedia,
      historyKeptByAgentBeforeMs: () => 100,
      observeSourceTranscript: async (input) => {
        observed.push(input.sourceId);
        for (const emittedAtMs of [99, 100]) await input.publishHistorical?.({ kind: 'transcript-message-committed',
          messageId: `${input.sourceId}:${emittedAtMs}`, role: 'assistant', text: 'answer', emittedAtMs });
      },
      projectRuntimeEvent: async (event) => {
        published.push(event.kind === 'transcript-message-committed' ? event.messageId : event.kind);
        return { projected: true as const };
      },
    });
    const image = (id: string, timestampMs?: number) => ({ id, ...(timestampMs === undefined ? {} : { timestampMs }), kind: 'event' as const,
      toolResultMedia: { sourceMessageId: id, toolCallId: id },
      data: { role: 'agent', content: { type: 'acp', agentId: 'claude', data: {
        type: 'tool-result', callId: id, output: [{ type: 'image' }] } } } });
    const source = { kind: 'claudeConfig', projectId: 'project' };
    await publish({ kind: 'data', phase: 'initial_replay', providerSessionId: 'native-1', source, fromCursor: null, nextCursor: 'cursor-1',
      items: [image('older', 99), image('undated'), { id: 'row', timestampMs: 100, kind: 'source_observation', data: {} }, image('since', 100)] });
    expect(observed).toEqual(['row']);
    expect(published).toEqual(['row:100', 'tool-result']);
    expect(materializeTranscriptMedia).toHaveBeenCalledOnce();
    expect(materializeTranscriptMedia).toHaveBeenCalledWith(expect.objectContaining({ itemId: 'since' }));
  });

  it('materializes image-bearing source rows only after their semantic item reaches durable admission', async () => {
    const order: string[] = [];
    const materializeTranscriptMedia = vi.fn(async () => { order.push('media'); });
    const publish = createExternalSessionTerminalFollowProjector({
      sessionId: 'session-1', agentId: 'claude', materializeTranscriptMedia,
      projectRuntimeEvent: async () => { order.push('tool'); return { projected: true as const }; },
    });
    const event = {
      kind: 'data', providerSessionId: 'native-1', source: { kind: 'claudeConfig', projectId: 'project' }, fromCursor: null, nextCursor: 'cursor-1',
      items: [{ id: 'claude:000000000000:tool_result:0', timestampMs: 10, kind: 'event',
        toolResultMedia: { sourceMessageId: 'claude-jsonl:main:user:image-1', toolCallId: 'read-1' },
        data: { role: 'agent', content: { type: 'acp', agentId: 'claude', data: {
          type: 'tool-result', callId: 'read-1', output: [{ type: 'image' }],
        } } },
      }],
    } satisfies Parameters<typeof publish>[0];
    await publish(event);
    expect(order).toEqual(['tool', 'media']);
    expect(materializeTranscriptMedia).toHaveBeenCalledWith(expect.objectContaining({
      remoteSessionId: 'native-1', itemId: 'claude:000000000000:tool_result:0',
      sourceMessageId: 'claude-jsonl:main:user:image-1', toolCallId: 'read-1', cursor: 'cursor-1',
    }));
    materializeTranscriptMedia.mockClear();
    const reject = createExternalSessionTerminalFollowProjector({
      sessionId: 'session-1', agentId: 'claude', materializeTranscriptMedia,
      projectRuntimeEvent: async () => ({ projected: false as const, reason: 'test-rejection' }),
    });
    await expect(reject(event)).rejects.toThrow('external_session_terminal_transcript_projection_rejected');
    expect(materializeTranscriptMedia).not.toHaveBeenCalled();
  });

  it('delivers historical source correlation in order while preserving only display projection', async () => {
    const order: string[] = [];
    const observed: unknown[] = [];
    const projected: AgentSessionRuntimeEvent[] = [];
    const publish = createExternalSessionTerminalFollowProjector({
      sessionId: 'session-1',
      agentId: 'claude',
      observeSourceTranscript: async ({ publishHistorical, ...input }) => {
        expect(publishHistorical).toBeTypeOf('function');
        observed.push(input);
        order.push(input.sourceId);
      },
      projectRuntimeEvent: async (event) => {
        projected.push(event);
        order.push('display');
        return { projected: true as const };
      },
    });
    const baselineRow = { type: 'queue-operation', operation: 'enqueue', content: 'old work' };
    await publish({
      kind: 'data', phase: 'initial_replay', providerSessionId: 'native-1',
      fromCursor: null, nextCursor: 'cursor-1',
      items: [
        { id: 'old-source', timestampMs: 10, kind: 'source_observation', data: baselineRow },
        { id: 'old-display', timestampMs: 11, kind: 'agent', data: {
          role: 'agent', content: { type: 'text', text: 'historical answer' },
        } },
        { id: 'old-stop', timestampMs: 12, kind: 'source_observation', data: { type: 'system', subtype: 'turn_duration' } },
      ],
    });
    await publish({
      kind: 'data', providerSessionId: 'native-1', fromCursor: 'cursor-1', nextCursor: 'cursor-2',
      items: [{ id: 'live-source', timestampMs: 13, kind: 'source_observation', data: { type: 'user' } }],
    });
    expect(order).toEqual(['old-source', 'display', 'old-stop', 'live-source']);
    expect(observed).toEqual([
      { providerSessionId: 'native-1', sourceId: 'old-source', row: baselineRow, phase: 'initial_replay' },
      { providerSessionId: 'native-1', sourceId: 'old-stop', row: { type: 'system', subtype: 'turn_duration' }, phase: 'initial_replay' },
      { providerSessionId: 'native-1', sourceId: 'live-source', row: { type: 'user' } },
    ]);
    expect(projected).toEqual([expect.objectContaining({
      kind: 'transcript-message-committed', sequence: 1, messageId: 'old-display', text: 'historical answer',
    })]);
  });

  it('admits initial replay with its original timestamp without waiting for Home, while fresh catch-up requires delivery', async () => {
    const enqueueAgentMessageCommitted = vi.fn(async (_provider: unknown, _body: unknown, options: CommittedTranscriptMessageOptions) => ({
      persisted: true,
      delivered: options.localId === 'fresh-agent',
    }));
    const session = { sessionId: 'session-1', enqueueAgentMessageCommitted };
    const sourceLifetime = new AbortController();
    const admissionLifetime = new AbortController();
    let publishDerived: import('@happier-dev/plugin-sdk/agents/runtime').AgentSourceTranscriptObservation['publishHistorical'];
    const publish = createExternalSessionTerminalFollowProjector({
      sessionId: session.sessionId,
      agentId: 'claude',
      observeSourceTranscript: async input => { publishDerived = input.publishHistorical; },
      projectRuntimeEvent: (event, admission, source) => projectRuntimeTranscriptEvent({
        session, provider: 'claude', event, admission, ...source,
      }),
    });
    const admission = { signal: admissionLifetime.signal, sourceLifetime: sourceLifetime.signal };

    await expect(publish({
      kind: 'data',
      phase: 'initial_replay',
      providerSessionId: 'native-1',
      fromCursor: null,
      nextCursor: 'cursor-1',
      items: [{
        id: 'historical-agent',
        timestampMs: 10,
        kind: 'agent',
        data: { role: 'agent', content: { type: 'text', text: 'durable output' } },
      }, {
        id: 'historical-source', timestampMs: 12, kind: 'source_observation', data: { type: 'system' },
      }],
    }, admission)).resolves.toBeUndefined();
    admissionLifetime.abort();
    if (!publishDerived) throw new Error('Expected the historical source publisher');
    const oldResult = { kind: 'tool-result', emittedAtMs: 12, toolCallId: 'old-child', output: 'finished' } as const;
    await publishDerived(oldResult);
    await publish({
      kind: 'data',
      fromCursor: 'cursor-1',
      nextCursor: 'cursor-2',
      items: [{
        id: 'fresh-agent', timestampMs: 20, kind: 'agent',
        data: { role: 'agent', content: { type: 'text', text: 'fresh output' } },
      }],
    }, { signal: sourceLifetime.signal, replay: true });

    expect(enqueueAgentMessageCommitted.mock.calls.map(([, , options]) => options)).toMatchObject([
      { localId: 'historical-agent', createdAt: 10, updatedAt: 10,
        provenance: { kind: 'non_dependent', source: 'history' } },
      { createdAt: 12, updatedAt: 12, provenance: { kind: 'non_dependent', source: 'history' },
        admission: { signal: sourceLifetime.signal, requireDelivery: false } },
      { localId: 'fresh-agent', createdAt: 20,
        provenance: { kind: 'non_dependent', source: 'external' }, admission: { requireDelivery: true } },
    ]);
    sourceLifetime.abort();
    await expect(publishDerived(oldResult)).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('stores the terminal question before its answer even when Home takes longer to store the question', async () => {
    const stored: string[] = [];
    let userDelivery: Promise<void> | undefined;
    const session = {
      sessionId: 'session-1',
      async enqueueUserTextMessageCommitted(_text: string, options: CommittedTranscriptMessageOptions) {
        userDelivery = new Promise<void>(resolve => setImmediate(() => {
          stored.push(options.localId);
          resolve();
        }));
        if (options.admission?.requireDelivery) {
          await userDelivery;
          return { persisted: true, delivered: true };
        }
        return { persisted: true, delivered: false };
      },
      async enqueueAgentMessageCommitted(_provider: unknown, _body: unknown, options: CommittedTranscriptMessageOptions) {
        stored.push(options.localId);
        return { persisted: true, delivered: true };
      },
    };
    const publish = createExternalSessionTerminalFollowProjector({
      sessionId: session.sessionId,
      agentId: 'claude',
      observeSourceTranscript: async ({ publishHistorical }) => {
        await publishHistorical?.({
          kind: 'transcript-message-committed', role: 'user', messageId: 'question',
          emittedAtMs: 20, text: 'What did you find?',
        });
      },
      projectRuntimeEvent: (event, admission, source) => projectRuntimeTranscriptEvent({
        session, provider: 'claude', event, admission, ...source,
      }),
    });
    await publish({
      kind: 'data', providerSessionId: 'native-1', fromCursor: 'history-end', nextCursor: 'new-turn',
      items: [
        { id: 'terminal-user', timestampMs: 20, kind: 'source_observation', data: { type: 'user' } },
        { id: 'answer', timestampMs: 21, kind: 'agent', data: {
          role: 'agent', content: { type: 'text', text: 'Three results.' },
        } },
      ],
    }, { signal: new AbortController().signal });
    await userDelivery;
    expect(stored).toEqual(['question', 'answer']);
  });

  it('projects canonical agent envelopes and suppresses explicitly classified host prompt echoes', async () => {
    const projected: AgentSessionRuntimeEvent[] = [];
    const projectRuntimeEvent = vi.fn(async (event: AgentSessionRuntimeEvent) => {
      projected.push(AgentSessionRuntimeEventSchema.parse(event));
      return { projected: true as const };
    });
    const publish = createExternalSessionTerminalFollowProjector({
      sessionId: 'session-1',
      agentId: 'antigravity',
      projectRuntimeEvent,
    });

    await publish({
      kind: 'data',
      fromCursor: 'cursor-1',
      nextCursor: 'cursor-2',
      items: [
        {
          id: 'user-echo-1',
          timestampMs: 10,
          kind: 'user',
          userProjection: 'host_prompt_echo',
          data: { role: 'user', content: { type: 'text', text: 'inspect this' } },
        },
        {
          id: 'agent-1',
          localId: 'provider-fact-agent-1',
          timestampMs: 11,
          kind: 'agent',
          data: { role: 'agent', content: { type: 'text', text: 'I will inspect it.' } },
        },
        {
          id: 'reasoning-1',
          timestampMs: 12,
          kind: 'event',
          data: { role: 'agent', content: {
              type: 'reasoning',
              message: 'I should inspect the repository first.',
            } },
        },
      ],
    });

    expect(projectRuntimeEvent).toHaveBeenCalledTimes(2);
    expect(projected).toEqual([
      {
        kind: 'transcript-message-committed',
        sequence: 1,
        sessionId: 'session-1',
        emittedAtMs: 11,
        messageId: 'provider-fact-agent-1',
        role: 'assistant',
        text: 'I will inspect it.',
      },
      {
        kind: 'transcript-message-committed',
        sequence: 2,
        sessionId: 'session-1',
        emittedAtMs: 12,
        messageId: 'reasoning-1',
        role: 'reasoning',
        text: 'I should inspect the repository first.',
      },
    ]);
  });

  it('projects canonical tool calls and results through the runtime tool-event contract', async () => {
    const projected: AgentSessionRuntimeEvent[] = [];
    const publish = createExternalSessionTerminalFollowProjector({
      sessionId: 'session-1',
      agentId: 'codex',
      projectRuntimeEvent: async (event) => {
        projected.push(AgentSessionRuntimeEventSchema.parse(event));
        return { projected: true as const };
      },
    });

    await publish({
      kind: 'data',
      fromCursor: 'cursor-1',
      nextCursor: 'cursor-2',
      items: [
        {
          id: 'tool-call-row-1',
          timestampMs: 11,
          kind: 'event',
          data: {
            role: 'agent',
            content: {
              type: 'codex',
              data: {
                type: 'tool-call',
                callId: 'tool-call-1',
                name: 'read_file',
                input: { path: '/workspace/file.ts' },
                sidechainId: 'sidechain-1',
              },
            },
          },
        },
        {
          id: 'tool-result-row-1',
          timestampMs: 12,
          kind: 'event',
          data: {
            role: 'agent',
            content: {
              type: 'codex',
              data: {
                type: 'tool-call-result',
                callId: 'tool-call-1',
                output: { error: 'permission denied' },
                isError: true,
                sidechainId: 'sidechain-1',
              },
            },
          },
        },
      ],
    });

    expect(projected).toEqual([
      {
        kind: 'tool-call',
        sequence: 1,
        sessionId: 'session-1',
        emittedAtMs: 11,
        turnId: 'tool-call-1',
        toolCallId: 'tool-call-1',
        toolName: 'read_file',
        input: { path: '/workspace/file.ts' },
        sidechainId: 'sidechain-1',
      },
      {
        kind: 'tool-result',
        sequence: 2,
        sessionId: 'session-1',
        emittedAtMs: 12,
        turnId: 'tool-call-1',
        toolCallId: 'tool-call-1',
        output: { error: 'permission denied' },
        isError: true,
        sidechainId: 'sidechain-1',
      },
    ]);
  });

  it('carries the top-level Protocol sidechainId across user, tool, and message projections', async () => {
    const projected: AgentSessionRuntimeEvent[] = [];
    const publish = createExternalSessionTerminalFollowProjector({
      sessionId: 'session-1',
      agentId: 'claude',
      projectRuntimeEvent: async (event) => {
        projected.push(AgentSessionRuntimeEventSchema.parse(event));
        return { projected: true as const };
      },
    });

    await publish({
      kind: 'data',
      phase: 'initial_replay',
      fromCursor: null,
      nextCursor: 'cursor-1',
      items: [
        {
          id: 'sidechain-user-row',
          localId: 'sidechain-user-fact',
          sidechainId: 'sidechain-top',
          userProjection: 'source_fact',
          timestampMs: 10,
          kind: 'user',
          data: {
            role: 'user',
            content: { type: 'text', text: 'sidechain prompt' },
          },
        },
        {
          id: 'sidechain-tool-row',
          sidechainId: 'sidechain-top',
          timestampMs: 11,
          kind: 'event',
          data: {
            role: 'agent',
            content: {
              type: 'codex',
              data: {
                type: 'tool-call',
                callId: 'tool-call-2',
                name: 'read_file',
                input: { path: '/workspace/file.ts' },
              },
            },
          },
        },
        {
          id: 'sidechain-message-row',
          sidechainId: 'sidechain-top',
          timestampMs: 12,
          kind: 'agent',
          data: {
            role: 'agent',
            content: {
              type: 'codex',
              data: { type: 'message', message: 'sidechain reply' },
            },
          },
        },
      ],
    });

    expect(projected).toEqual([
      expect.objectContaining({
        kind: 'transcript-message-committed',
        role: 'user',
        messageId: 'sidechain-user-fact',
        sidechainId: 'sidechain-top',
      }),
      expect.objectContaining({
        kind: 'tool-call',
        toolCallId: 'tool-call-2',
        sidechainId: 'sidechain-top',
      }),
      expect.objectContaining({
        kind: 'transcript-message-committed',
        role: 'assistant',
        text: 'sidechain reply',
        sidechainId: 'sidechain-top',
      }),
    ]);
  });

  it('carries the sender of peer-delivered agent text and ignores a malformed sender', async () => {
    const projected: AgentSessionRuntimeEvent[] = [];
    const publish = createExternalSessionTerminalFollowProjector({
      sessionId: 'session-1',
      agentId: 'claude',
      projectRuntimeEvent: async (event) => {
        projected.push(AgentSessionRuntimeEventSchema.parse(event));
        return { projected: true as const };
      },
    });
    const peerItem = (id: string, peer: Readonly<Record<string, string | number | boolean | null>>) => ({ id, localId: `${id}-fact`, timestampMs: 12, kind: 'agent' as const,
      data: { role: 'agent', content: { type: 'acp', agentId: 'claude', data: { type: 'message', message: 'Tests are blocked.', peer } } } });
    await publish({ kind: 'data', phase: 'initial_replay', fromCursor: null, nextCursor: 'cursor-1',
      items: [peerItem('teammate', { name: 'pr4', handback: false }), peerItem('malformed', { name: 7 })] });

    expect(projected).toEqual([
      expect.objectContaining({ kind: 'transcript-message-committed', role: 'assistant', messageId: 'teammate-fact',
        text: 'Tests are blocked.', peer: { name: 'pr4', handback: false } }),
      expect.not.objectContaining({ peer: expect.anything() }),
    ]);
  });

  it('prefers the top-level sidechainId over a nested provider body value', async () => {
    const projected: AgentSessionRuntimeEvent[] = [];
    const publish = createExternalSessionTerminalFollowProjector({
      sessionId: 'session-1',
      agentId: 'codex',
      projectRuntimeEvent: async (event) => {
        projected.push(AgentSessionRuntimeEventSchema.parse(event));
        return { projected: true as const };
      },
    });

    await publish({
      kind: 'data',
      fromCursor: 'cursor-1',
      nextCursor: 'cursor-2',
      items: [{
        id: 'sidechain-precedence-row',
        sidechainId: 'sidechain-top',
        timestampMs: 11,
        kind: 'event',
        data: {
          role: 'agent',
          content: {
            type: 'codex',
            data: {
              type: 'tool-call',
              callId: 'tool-call-3',
              name: 'read_file',
              input: {},
              sidechainId: 'sidechain-nested',
            },
          },
        },
      }],
    });

    expect(projected).toEqual([
      expect.objectContaining({
        kind: 'tool-call',
        toolCallId: 'tool-call-3',
        sidechainId: 'sidechain-top',
      }),
    ]);
  });

  it('persists terminal-followed tool calls and results through the canonical writer without a delta bridge', async () => {
    const enqueueAgentMessageCommitted = vi.fn(async () => ({
      persisted: true as const,
      delivered: true as const,
    }));
    const session = {
      sessionId: 'session-1',
      enqueueAgentMessageCommitted,
    };
    const publish = createExternalSessionTerminalFollowProjector({
      sessionId: session.sessionId,
      agentId: 'codex',
      projectRuntimeEvent: async (event, admission) => await projectRuntimeTranscriptEvent({
        session,
        provider: 'codex',
        event,
        ...(admission === undefined ? {} : { admission }),
      }),
    });
    const admission = {
      signal: new AbortController().signal,
      deadlineAtMs: Date.now() + 60_000,
    };

    await publish({
      kind: 'data',
      fromCursor: 'cursor-1',
      nextCursor: 'cursor-2',
      items: [
        {
          id: 'tool-call-row-1',
          timestampMs: 11,
          kind: 'event',
          data: {
            role: 'agent',
            content: {
              type: 'codex',
              data: {
                type: 'tool-call',
                callId: 'tool-call-1',
                name: 'read_file',
                input: { path: '/workspace/file.ts' },
              },
            },
          },
        },
        {
          id: 'tool-result-row-1',
          timestampMs: 12,
          kind: 'event',
          data: {
            role: 'agent',
            content: {
              type: 'codex',
              data: {
                type: 'tool-call-result',
                callId: 'tool-call-1',
                output: { ok: true },
                isError: false,
              },
            },
          },
        },
      ],
    }, admission);

    expect(enqueueAgentMessageCommitted).toHaveBeenCalledTimes(2);
    expect(enqueueAgentMessageCommitted).toHaveBeenNthCalledWith(
      1,
      'codex',
      expect.objectContaining({
        type: 'tool-call',
        callId: 'tool-call-1',
        name: 'read_file',
        input: { path: '/workspace/file.ts' },
      }),
      expect.objectContaining({
        provenance: { kind: 'non_dependent', source: 'external' },
        admission: { ...admission, requireDelivery: true },
      }),
    );
    expect(enqueueAgentMessageCommitted).toHaveBeenNthCalledWith(
      2,
      'codex',
      expect.objectContaining({
        type: 'tool-result',
        callId: 'tool-call-1',
        output: { ok: true },
        isError: false,
      }),
      expect.objectContaining({
        provenance: { kind: 'non_dependent', source: 'external' },
        admission: { ...admission, requireDelivery: true },
      }),
    );
  });

  it('imports an explicitly source-authoritative user fact only during initial replay', async () => {
    const projected: AgentSessionRuntimeEvent[] = [];
    const publish = createExternalSessionTerminalFollowProjector({
      sessionId: 'session-1',
      agentId: 'claude',
      projectRuntimeEvent: async (event) => {
        projected.push(AgentSessionRuntimeEventSchema.parse(event));
        return { projected: true as const };
      },
    });
    const item = {
      id: 'claude:session.jsonl:000000000042',
      localId: 'claude-jsonl:main:user:user-1',
      timestampMs: 10,
      kind: 'user' as const,
      userProjection: 'source_fact' as const,
      data: { role: 'user', content: { type: 'text', text: 'typed outside Happier' } },
    };

    await publish({
      kind: 'data',
      phase: 'initial_replay',
      fromCursor: null,
      nextCursor: 'cursor-1',
      items: [item],
    });
    await expect(publish({
      kind: 'data',
      fromCursor: 'cursor-1',
      nextCursor: 'cursor-2',
      items: [item],
    })).rejects.toThrow('external_session_terminal_transcript_item_invalid');

    expect(projected).toEqual([{
      kind: 'transcript-message-committed',
      sequence: 1,
      sessionId: 'session-1',
      emittedAtMs: 10,
      messageId: 'claude-jsonl:main:user:user-1',
      role: 'user',
      text: 'typed outside Happier',
    }]);
  });

  it('projects terminal-origin user rows in replay and live phases and rejects missing classification', async () => {
    const projected: AgentSessionRuntimeEvent[] = [];
    const publish = createExternalSessionTerminalFollowProjector({
      sessionId: 'session-1',
      agentId: 'claude',
      projectRuntimeEvent: async (event) => {
        projected.push(AgentSessionRuntimeEventSchema.parse(event));
        return { projected: true as const };
      },
    });
    const terminalItem = {
      id: 'terminal-user-1',
      localId: 'terminal-local-1',
      timestampMs: 10,
      kind: 'user' as const,
      userProjection: 'terminal_origin' as const,
      data: { role: 'user', content: { type: 'text', text: 'typed in terminal' } },
    };

    await publish({
      kind: 'data',
      phase: 'initial_replay',
      fromCursor: null,
      nextCursor: 'cursor-1',
      items: [terminalItem],
    });
    await publish({
      kind: 'data',
      fromCursor: 'cursor-1',
      nextCursor: 'cursor-2',
      items: [{ ...terminalItem, id: 'terminal-user-2', localId: 'terminal-local-2' }],
    });
    await expect(publish({
      kind: 'data',
      fromCursor: 'cursor-2',
      nextCursor: 'cursor-3',
      items: [{
        id: 'unclassified-user',
        timestampMs: 12,
        kind: 'user',
        data: { role: 'user', content: { type: 'text', text: 'unknown origin' } },
      }],
    })).rejects.toThrow('external_session_terminal_transcript_item_invalid');

    expect(projected.map((event) => event.kind === 'transcript-message-committed' ? event.role : null)).toEqual([
      'user',
      'user',
    ]);
  });

  it('suppresses host prompt echoes in replay and live phases without invoking the writer', async () => {
    const projectRuntimeEvent = vi.fn(async () => ({ projected: true as const }));
    const publish = createExternalSessionTerminalFollowProjector({
      sessionId: 'session-1',
      agentId: 'claude',
      projectRuntimeEvent,
    });
    const item = {
      id: 'echo-1',
      timestampMs: 10,
      kind: 'user' as const,
      userProjection: 'host_prompt_echo' as const,
      data: { role: 'user', content: { type: 'text', text: 'owned by Happier' } },
    };

    await publish({
      kind: 'data',
      phase: 'initial_replay',
      fromCursor: null,
      nextCursor: 'cursor-1',
      items: [item],
    });
    await publish({
      kind: 'data',
      fromCursor: 'cursor-1',
      nextCursor: 'cursor-2',
      items: [item],
    });

    expect(projectRuntimeEvent).not.toHaveBeenCalled();
  });

  it('does not manufacture transcript rows for resync or termination control events', async () => {
    const projectRuntimeEvent = vi.fn(async () => ({ projected: true as const }));
    const publish = createExternalSessionTerminalFollowProjector({
      sessionId: 'session-1',
      agentId: 'antigravity',
      projectRuntimeEvent,
    });

    await publish({
      kind: 'resyncRequired',
      reason: 'cursorDiscontinuity',
      cursor: 'cursor-1',
    });
    await publish({
      kind: 'terminated',
      reason: 'disposed',
      cursor: 'cursor-2',
    });

    expect(projectRuntimeEvent).not.toHaveBeenCalled();
  });

  it('rejects unsupported provider records instead of dropping them while the cursor advances', async () => {
    const projectRuntimeEvent = vi.fn(async () => ({ projected: true as const }));
    const publish = createExternalSessionTerminalFollowProjector({
      sessionId: 'session-1',
      agentId: 'antigravity',
      projectRuntimeEvent,
    });

    await expect(publish({
      kind: 'data',
      fromCursor: 'cursor-1',
      nextCursor: 'cursor-2',
      items: [{
        id: 'checkpoint-1',
        timestampMs: 10,
        kind: 'event',
        data: { role: 'agent', content: { type: 'antigravity_checkpoint', checkpointId: 'checkpoint-1' } },
      }],
    })).rejects.toThrow('external_session_terminal_transcript_item_invalid');

    expect(projectRuntimeEvent).not.toHaveBeenCalled();
  });

  it('reaches the canonical durable hosted transcript writer without duplicating the user echo', async () => {
    const enqueueAgentMessageCommitted = vi.fn(async () => ({
      persisted: true,
      delivered: true,
    }));
    const session = {
      sessionId: 'session-1',
      sendUserTextMessage: vi.fn(),
      sendAgentMessageCommitted: vi.fn(async () => undefined),
      enqueueAgentMessageCommitted,
    };
    const publish = createExternalSessionTerminalFollowProjector({
      sessionId: session.sessionId,
      agentId: 'antigravity',
      projectRuntimeEvent: (event, admission, source) => projectRuntimeTranscriptEvent({
        session,
        provider: 'antigravity',
        event,
        admission,
        ...source,
      }),
    });

    await publish({
      kind: 'data',
      phase: 'initial_replay',
      fromCursor: 'cursor-1',
      nextCursor: 'cursor-2',
      items: [
        {
          id: 'user-echo-1',
          timestampMs: 10,
          kind: 'user',
          userProjection: 'host_prompt_echo',
          data: { role: 'user', content: { type: 'text', text: 'inspect this' } },
        },
        {
          id: 'agent-1',
          localId: 'provider-fact-agent-1',
          timestampMs: 11,
          kind: 'agent',
          data: { role: 'agent', content: { type: 'text', text: 'I will inspect it.' } },
        },
      ],
    });

    expect(session.sendUserTextMessage).not.toHaveBeenCalled();
    expect(session.sendAgentMessageCommitted).not.toHaveBeenCalled();
    expect(enqueueAgentMessageCommitted).toHaveBeenCalledWith(
      'antigravity',
      { type: 'message', message: 'I will inspect it.' },
      {
        localId: 'provider-fact-agent-1',
        createdAt: 11,
        updatedAt: 11,
        provenance: { kind: 'non_dependent', source: 'history' },
        meta: { source: 'runtime', runtimeEventKind: 'transcript-message-committed' },
      },
    );
  });

  it('rejects a semantic body that cannot form a strict canonical runtime event before invoking the writer', async () => {
    const projectRuntimeEvent = vi.fn(async () => ({ projected: true as const }));
    const publish = createExternalSessionTerminalFollowProjector({
      sessionId: 'session-1',
      agentId: 'antigravity',
      projectRuntimeEvent,
    });

    await expect(publish({
      kind: 'data',
      fromCursor: 'cursor-1',
      nextCursor: 'cursor-2',
      items: [{
        id: 'reasoning-1',
        timestampMs: 11,
        kind: 'event',
        data: {
          role: 'agent',
          content: {
            type: 'reasoning',
            message: 'I should inspect the repository first.',
            sidechainId: 42,
          },
        },
      }],
    })).rejects.toThrow('external_session_terminal_transcript_item_invalid');

    expect(projectRuntimeEvent).not.toHaveBeenCalled();
  });

  it('fails the follow-local publication when an item cannot form a strict runtime transcript event', async () => {
    const projectRuntimeEvent = vi.fn(async () => ({ projected: true as const }));
    const publish = createExternalSessionTerminalFollowProjector({
      sessionId: 'session-1',
      agentId: 'antigravity',
      projectRuntimeEvent,
    });

    await expect(publish({
      kind: 'data',
      fromCursor: 'cursor-1',
      nextCursor: 'cursor-2',
      items: [{
        id: 'invalid-1',
        kind: 'agent',
        timestampMs: 1,
        data: { role: 'agent', content: { type: 'text' } },
      }],
    })).rejects.toThrow('external_session_terminal_transcript_item_invalid');
    expect(projectRuntimeEvent).not.toHaveBeenCalled();
  });

  it('fails when the canonical runtime projector rejects an otherwise valid item', async () => {
    const projectRuntimeEvent = vi.fn(async () => ({
      projected: false as const,
      reason: 'session_mismatch',
    }));
    const publish = createExternalSessionTerminalFollowProjector({
      sessionId: 'session-1',
      agentId: 'antigravity',
      projectRuntimeEvent,
    });

    await expect(publish({
      kind: 'data',
      fromCursor: 'cursor-1',
      nextCursor: 'cursor-2',
      items: [{
        id: 'agent-1',
        timestampMs: 11,
        kind: 'agent',
        data: { role: 'agent', content: { type: 'text', text: 'hello' } },
      }],
    })).rejects.toThrow('external_session_terminal_transcript_projection_rejected');
  });
});
