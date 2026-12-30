import { describe, it, expect } from 'vitest';
import axios, { type AxiosResponse } from 'axios';

import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { fetchRecentTranscriptTextItemsForAcpImportFromServer } from '@/api/session/transcriptQueries';

import { importAcpReplayHistoryV1 } from '../importAcpReplayHistory';
import { bindAcpReplaySessionToolSource, type AcpReplayHistorySessionClient } from '@/agent/acp/sessionClient';
import type { TranscriptSessionPort } from '@/api/session/transcriptPort';
import type { Metadata } from '@/api/types';
import { CHANGE_TITLE_INSTRUCTION } from '@/agent/runtime/changeTitleInstruction';
import { buildPromptPlanV1, renderSessionInputPromptPlanV1 } from '@happier-dev/protocol/prompts/promptPlanV1';
import { buildHappierBaseSystemPromptV1 } from '@happier-dev/protocol/prompts/systemPromptBaseV1';
import { AcpReplayCapture } from '../acpReplayCapture';
import { createExternalSessionsInvocationFixture } from '@/testkit/backends/externalSessionFixtures';
import { pageExternalAcpReplay, readAfterExternalAcpReplay } from '../externalAcpReplayPage';
import { createAcpTransportHandlerFromDefinition } from '../../runtime/definition/transport';
import { buildGeminiAcpToolNameResolver } from '../../../../../../../packages/plugins/gemini/src/agent/acp/toolNames';
import { vi } from 'vitest';

function createFakeSession(params?: {
  existing?: Array<{ role: 'user' | 'agent'; text: string }>;
  onAgentCommitted?: (body: unknown) => void;
  userAdmission?: () => Promise<Readonly<{ persisted: boolean; delivered: boolean }>>;
  agentAdmission?: (
    body: unknown,
    opts: Parameters<NonNullable<TranscriptSessionPort['enqueueAgentMessageCommitted']>>[2],
  ) => Promise<Readonly<{ persisted: boolean; delivered: boolean }>>;
}) {
  const calls = {
    fetch: 0,
    sendUser: 0,
    enqueueAgent: 0,
    updateMetadata: 0,
    agentCommitted: [] as any[],
    agentAdmissionOptions: [] as Array<Parameters<NonNullable<TranscriptSessionPort['enqueueAgentMessageCommitted']>>[2]>,
  };

  const baseMetadata: Metadata = {
    path: '/tmp',
    host: 'host',
    homeDir: '/home',
    happyHomeDir: '/happy',
    happyLibDir: '/lib',
    happyToolsDir: '/tools',
  };
  let metadata = baseMetadata;

  const session: AcpReplayHistorySessionClient = {
    async fetchRecentTranscriptTextItemsForAcpImport() {
      calls.fetch += 1;
      return params?.existing ?? [];
    },
    async enqueueUserTextMessageCommitted(_text, _opts) {
      calls.sendUser += 1;
      return await params?.userAdmission?.() ?? { persisted: true, delivered: false };
    },
    async enqueueAgentMessageCommitted(_provider, body, opts) {
      calls.enqueueAgent += 1;
      calls.agentCommitted.push(body);
      calls.agentAdmissionOptions.push(opts);
      params?.onAgentCommitted?.(body);
      return await params?.agentAdmission?.(body, opts) ?? { persisted: true, delivered: false };
    },
    updateMetadata(fn) {
      calls.updateMetadata += 1;
      metadata = fn(metadata);
    },
  };

  return { session, calls };
}


it('publishes the selected ACP terminal output in import and External Sessions with stable import ids', async () => {
  const { session, calls } = createFakeSession();
  const capture = new AcpReplayCapture();
  const terminal = [{ type: 'output', data: 'terminal fallback' }];
  const content = [{ type: 'content', content: { type: 'text', text: 'ordinary content' } }];
  for (const [index, fields] of [
    { output: '', rawInput: terminal },
    { content },
    { rawOutput: 'actual output', content },
  ].entries()) {
    const toolCallId = `tool-${index}`;
    capture.handleUpdate({ sessionUpdate: 'tool_call', toolCallId, kind: 'execute' });
    capture.handleUpdate({ sessionUpdate: 'tool_call_update', toolCallId, status: 'completed', ...fields });
  }
  const replay = capture.finalize();
  const options = {
    session, provider: 'gemini' as const, remoteSessionId: 'terminal-history',
    permissionHandler: { handleToolCall: async () => ({ decision: 'denied' as const }) },
  };
  // Older import input kept the original output and treated the rawInput fallback as absent.
  const baseline = [
    { type: 'tool_call', toolCallId: 'tool-0', kind: 'execute' },
    { type: 'tool_result', toolCallId: 'tool-0', status: 'completed' },
  ] as const;
  await importAcpReplayHistoryV1({ ...options, replay: [...baseline] });
  const resultLocalId = calls.agentAdmissionOptions[1]?.localId;
  await importAcpReplayHistoryV1({ ...options, replay });
  expect(calls.agentAdmissionOptions[3]?.localId).toBe(resultLocalId);
  const expected = [terminal, content, 'actual output'].map((output, index) =>
    expect.objectContaining({ type: 'tool-result', callId: `tool-${index}`, output }));
  const importedResults = calls.agentCommitted.slice(2).filter(body => body.type === 'tool-result');
  expect(importedResults).toEqual(expected);
  const page = await pageExternalAcpReplay('gemini', 'terminal-history', replay, {
    ...createExternalSessionsInvocationFixture(new AbortController().signal), source: { kind: 'fixtureAcpSessions' }, remoteSessionId: 'terminal-history',
    direction: 'newer', maxItems: 10, maxSerializedBytes: 100_000,
  });
  if (!page.ok) throw new Error('Expected the replay page');
  expect(page.value.items.filter(item => item.messageRole === 'event').map(item => item.raw?.content)).toEqual(
    [terminal, content, 'actual output'].flatMap((output, index) => [
      expect.objectContaining({ data: expect.objectContaining({ type: 'tool-call', callId: `tool-${index}` }) }),
      expect.objectContaining({ data: expect.objectContaining({ type: 'tool-result', callId: `tool-${index}`, output }) }),
    ]),
  );
});

it.each([{}, { _meta: { observed: true } }])('replays Gemini title-only execute commands (%j)', async metadata => {
  const { session, calls } = createFakeSession();
  const capture = new AcpReplayCapture();
  const transport = createAcpTransportHandlerFromDefinition({
    backendId: 'gemini', callbacks: { toolNameResolver: buildGeminiAcpToolNameResolver({}) },
  });
  const update = { sessionUpdate: 'tool_call', toolCallId: 'shell', kind: 'execute', title: 'echo hello', ...metadata };
  capture.handleUpdate(update, transport);
  capture.handleUpdate({ ...update, toolCallId: 'older-shell', title: 'echo older [in /workspace]' }, transport);
  const replay = capture.finalize();
  const options = {
    session, provider: 'gemini' as const, remoteSessionId: 'command-history',
    permissionHandler: { handleToolCall: async () => ({ decision: 'denied' as const }) },
  };
  await importAcpReplayHistoryV1({ ...options, replay: [{ type: 'tool_call', toolCallId: 'shell', kind: 'execute', title: 'echo hello' }] });
  await importAcpReplayHistoryV1({ ...options, replay });
  expect(calls.agentAdmissionOptions[1]?.localId).toBe(calls.agentAdmissionOptions[0]?.localId);
  const expected = [
    expect.objectContaining({ name: 'execute', callId: 'shell', input: { command: 'echo hello' } }),
    expect.objectContaining({ name: 'execute', callId: 'older-shell', input: {} }),
  ];
  expect(calls.agentCommitted.slice(1)).toEqual(expected);
  const page = await pageExternalAcpReplay('gemini', 'command-history', replay, {
    ...createExternalSessionsInvocationFixture(new AbortController().signal), source: { kind: 'fixtureAcpSessions' }, remoteSessionId: 'command-history',
    direction: 'newer', maxItems: 10, maxSerializedBytes: 100_000,
  });
  if (!page.ok) throw new Error('Expected the replay page');
  expect(page.value.items.map(item => item.raw?.content)).toEqual(expected.map(data => expect.objectContaining({ data })));
});

it.each(['older', 'newer'] as const)('pages one ACP record at a time toward %s even with media', async direction => {
  const capture = new AcpReplayCapture();
  const media = { type: 'image', mimeType: 'image/png', data: 'aW1hZ2U=' };
  capture.handleUpdate({ sessionUpdate: 'user_message_chunk', content: media });
  capture.handleUpdate({ sessionUpdate: 'agent_message_chunk', content: [
    { type: 'text', text: 'mixed message' }, media,
  ] });
  const replay = capture.finalize();
  const request = {
    ...createExternalSessionsInvocationFixture(new AbortController().signal), source: { kind: 'fixtureAcpSessions' }, remoteSessionId: 'media-history',
    direction, maxItems: 1, maxSerializedBytes: 100_000,
  };
  const page = await pageExternalAcpReplay('gemini', 'media-history', replay, request);
  if (!page.ok || !page.value.nextCursor) throw new Error('Expected the adjacent page cursor');
  const adjacent = await pageExternalAcpReplay('gemini', 'media-history', replay, { ...request, cursor: page.value.nextCursor });
  const [mixedPage, mediaPage] = direction === 'older' ? [page, adjacent] : [adjacent, page];
  if (!mixedPage.ok || !mediaPage.ok) throw new Error('Expected both replay pages');
  expect(mixedPage.value.items).toHaveLength(1);
  expect(mediaPage.value.items).toHaveLength(1);
  const diagnostics = [{ code: 'unsupported_native_record', count: 1 }];
  expect(mixedPage).toMatchObject({ ok: true, value: {
    items: [{ raw: { content: { data: { message: 'mixed message' } } } }], diagnostics,
  } });
  expect(mediaPage).toMatchObject({ ok: true, value: { items: [{ messageRole: 'agent' }], diagnostics } });
});

it('reads an appended mixed ACP record and continues from its cursor without skipping the next record', async () => {
  const capture = new AcpReplayCapture();
  capture.handleUpdate({ sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'first' } });
  const original = capture.finalize();
  const request = {
    ...createExternalSessionsInvocationFixture(new AbortController().signal), source: { kind: 'fixtureAcpSessions' }, remoteSessionId: 'media-delta',
    direction: 'newer' as const, maxItems: 1, maxSerializedBytes: 100_000,
  };
  const page = await pageExternalAcpReplay('gemini', 'media-delta', original, request);
  if (!page.ok || !page.value.tailCursor) throw new Error('Expected the initial tail cursor');
  capture.handleUpdate({ sessionUpdate: 'agent_message_chunk', content: [
    { type: 'text', text: 'mixed message' }, { type: 'image', mimeType: 'image/png', data: 'aW1hZ2U=' },
  ] });
  capture.handleUpdate({ sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'next' } });
  const replay = capture.finalize();
  const delta = await readAfterExternalAcpReplay('gemini', 'media-delta', replay, { ...request, cursor: page.value.tailCursor });
  if (!delta.ok || delta.value.outcome !== 'advanced') throw new Error('Expected the next delta cursor');
  expect(delta.value.items).toHaveLength(1);
  expect(delta).toMatchObject({ ok: true, value: {
    outcome: 'advanced', hasMore: true, items: [{ raw: { content: { data: { message: 'mixed message' } } } }],
    diagnostics: [{ code: 'unsupported_native_record', count: 1 }],
  } });
  await expect(readAfterExternalAcpReplay('gemini', 'media-delta', replay, { ...request, cursor: delta.value.nextCursor }))
    .resolves.toMatchObject({ ok: true, value: {
      outcome: 'advanced', hasMore: false, items: [{ raw: { content: { text: 'next' } } }],
    } });
});

describe('importAcpReplayHistoryV1', () => {
  it('recognizes replay overlap when committed turns share a timestamp', async () => {
    const replay = [
      { type: 'message', role: 'user', text: 'Inspect the report' },
      { type: 'message', role: 'agent', text: 'The report is ready' },
    ] as const;
    const get = vi.spyOn(axios, 'get').mockResolvedValueOnce({
      status: 200,
      data: { messages: replay.map(({ role, text }, index) => ({
        id: `message-${index}`, seq: index + 1, createdAt: 123, localId: `live-turn-${index}`,
        content: { t: 'plain', v: { role, content: { type: 'text', text } } },
      })).reverse() },
    } as AxiosResponse);
    const { session, calls } = createFakeSession();
    const handleToolCall = vi.fn(async () => ({ decision: 'denied' as const }));
    try {
      await importAcpReplayHistoryV1({
        session: {
          ...session,
          fetchRecentTranscriptTextItemsForAcpImport: opts => runWithServerHttpBaseUrl('http://example.test',
            () => fetchRecentTranscriptTextItemsForAcpImportFromServer({
              token: 't', sessionId: 's1', encryptionMode: 'plain', take: opts?.take,
            })),
        },
        provider: 'opencode', remoteSessionId: 'overlapping-history', replay,
        permissionHandler: { handleToolCall },
      });
      expect(calls.sendUser).toBe(0);
      expect(calls.agentCommitted).toEqual([]);
      expect(handleToolCall).not.toHaveBeenCalled();
    } finally {
      get.mockRestore();
    }
  });


  // A native fork's Agent replays the parent's conversation too, which the Session shows from its parent. Replay
  // carries no times, but every message of a person has a row here before the Agent gets it.
  it.each([
    ['a native fork without rows of its own', 'provider_native', [], []],
    ['a native fork with rows of its own', 'provider_native', ['question here'], ['answer here']],
    ['an imported conversation', 'external_native_import', [], ['old answer', 'answer here']],
    ['a replay fork', 'replay', [], ['old answer', 'answer here']],
    ['an ordinary Session', null, [], ['old answer', 'answer here']],
  ] as const)('imports for %s only what its parent does not show', async (_label, strategy, own, expected) => {
    const { session, calls } = createFakeSession({ existing: own.map(text => ({ role: 'user' as const, text })) });
    const metadata: Metadata = {
      path: '/tmp', host: 'host', homeDir: '/home', happyHomeDir: '/happy', happyLibDir: '/lib', happyToolsDir: '/tools',
      ...(strategy ? { forkV1: { v: 1, parentSessionId: 'parent', parentCutoffSeqInclusive: 2, createdAtMs: 5, strategy } } : {}),
    };
    await importAcpReplayHistoryV1({
      session: bindAcpReplaySessionToolSource({
        session: { ...session, getMetadataSnapshot: () => metadata },
        source: { protocol: 'acp', agent: { pluginId: 'acme', localId: 'agent' } },
      }),
      provider: 'opencode', remoteSessionId: 'forked-child',
      replay: [
        { type: 'message', role: 'user', text: 'old question' }, { type: 'message', role: 'agent', text: 'old answer' },
        { type: 'message', role: 'user', text: 'question here' }, { type: 'message', role: 'agent', text: 'answer here' },
      ].slice(0, expected.length === 0 ? 2 : 4),
      permissionHandler: { handleToolCall: async () => ({ decision: 'denied' }) },
    });
    expect(calls.agentCommitted).toEqual(expected.map(message => ({ type: 'message', message })));
    expect(calls.sendUser).toBe(expected.length === 2 ? 2 : 0);
  });

  // Droid keeps what Happier put before the person's words; the Session's own row holds only the words.
  it.each(['written in Happier', 'imported earlier'])('continues after a message %s although the replay has Happier\'s frames before it', async written => {
    const framed = `<happier_input_context v="1">\nsource_kind="happierApp"\n</happier_input_context>\n\n${renderSessionInputPromptPlanV1(buildPromptPlanV1({
      modality: 'coding', blocks: [{ id: 'coding.base', scope: 'session', text: buildHappierBaseSystemPromptV1() },
        { id: 'skills.index', scope: 'user_prompt', text: 'deploy: Prepare a deployment' }],
    }))}\n\nReply with OWN`;
    const { session, calls } = createFakeSession({ existing: [{ role: 'user', text: written === 'imported earlier' ? framed : 'Reply with OWN' }] });
    await importAcpReplayHistoryV1({ session, provider: 'droid', remoteSessionId: 'resumed-by-id',
      replay: [{ type: 'message', role: 'user', text: framed }, { type: 'message', role: 'agent', text: 'OWN' }],
      permissionHandler: { handleToolCall: () => { throw new Error('No divergence'); } } as never });
    expect(calls.sendUser).toBe(0);
    expect(calls.agentCommitted).toEqual([{ type: 'message', message: 'OWN' }]);
  });

  it.each([false, true])('imports tool/media tails immediately after an existing text overlap (new reply: %s)', async reply => {
    const { session, calls } = createFakeSession({ existing: [{ role: 'user', text: 'inspect' }] });
    const sendAgentSessionMediaCommitted = vi.fn(async () => {});
    const capture = new AcpReplayCapture();
    capture.handleUpdate({ sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'inspect' } });
    capture.handleUpdate({ sessionUpdate: 'tool_call', toolCallId: 'read-image', title: 'Read image', kind: 'read', rawInput: {} });
    capture.handleUpdate({ sessionUpdate: 'tool_call_update', toolCallId: 'read-image', status: 'completed', content: [
      { type: 'content', content: { type: 'image', mimeType: 'image/png', data: 'aW1hZ2U=' } },
    ] });
    if (reply) capture.handleUpdate({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'done' } });
    await importAcpReplayHistoryV1({ session: { ...session, sendAgentSessionMediaCommitted }, provider: 'opencode', remoteSessionId: 'tail-images',
      replay: capture.finalize(), permissionHandler: { handleToolCall: () => { throw new Error('No divergence'); } } as never });
    expect(calls.sendUser).toBe(0);
    expect(calls.agentCommitted).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'tool-call', callId: 'read-image' }),
      expect.objectContaining({ type: 'tool-result', callId: 'read-image' }),
    ]));
    expect(sendAgentSessionMediaCommitted).toHaveBeenCalledTimes(1);
    expect(sendAgentSessionMediaCommitted).toHaveBeenCalledWith('opencode', expect.objectContaining({ category: 'tool-artifact' }));
  });

  it.each([true, false])('keeps standard tool images out of the text result with a user turn: %s', async includeUser => {
    const { session, calls } = createFakeSession();
    const sendAgentSessionMediaCommitted = vi.fn(async () => {});
    const data = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jP0cAAAAASUVORK5CYII=';
    const capture = new AcpReplayCapture();
    if (includeUser) capture.handleUpdate({ sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'inspect' } });
    capture.handleUpdate({ sessionUpdate: 'tool_call', toolCallId: 'read-image', title: 'Read image', kind: 'read', rawInput: {} });
    capture.handleUpdate({ sessionUpdate: 'tool_call_update', toolCallId: 'read-image', status: 'completed', content: [
      { type: 'content', content: { type: 'text', text: 'image result' } },
      { type: 'content', content: { type: 'image', mimeType: 'image/png', data } },
    ] });
    await importAcpReplayHistoryV1({ session: { ...session, sendAgentSessionMediaCommitted }, provider: 'opencode', remoteSessionId: 'tool-images',
      replay: capture.finalize(), permissionHandler: { handleToolCall: () => { throw new Error('No divergence'); } } as never });
    expect(JSON.stringify(calls.agentCommitted)).not.toContain(data);
    expect(JSON.stringify(calls.agentCommitted)).toContain('image result');
    expect(sendAgentSessionMediaCommitted).toHaveBeenCalledWith('opencode', expect.objectContaining({
      category: 'tool-artifact', media: [expect.objectContaining({ source: { kind: 'base64', data, mimeType: 'image/png' },
        origin: { source: 'tool-output', toolCallId: 'read-image' } })],
    }));
  });

  it('preserves unavailable resource images explicitly with partial item coverage', async () => {
    const { session } = createFakeSession();
    const sendAgentSessionMediaCommitted = vi.fn(async () => {});
    await importAcpReplayHistoryV1({ session: { ...session, sendAgentSessionMediaCommitted }, provider: 'opencode', remoteSessionId: 'missing-images',
      replay: [{ type: 'message', role: 'user', text: '', content: [{ type: 'resource_link', mimeType: 'image/png', uri: 'https://example.com/image.png' }] }],
      permissionHandler: { handleToolCall: () => { throw new Error('No divergence'); } } as never });
    expect(sendAgentSessionMediaCommitted).toHaveBeenCalledWith('opencode', expect.objectContaining({
      role: 'input', media: [], failures: [expect.objectContaining({ code: 'http_uri_unavailable' })],
      messageText: expect.stringMatching(/image unavailable/i), meta: expect.objectContaining({ importedHistoryCoverage: 'partial' }),
    }));
  });

  it('imports captured image-only and mixed user history through Session media custody', async () => {
    const { session, calls } = createFakeSession();
    const sendAgentSessionMediaCommitted = vi.fn(async () => {});
    const capture = new AcpReplayCapture();
    const data = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jP0cAAAAASUVORK5CYII=';
    capture.handleUpdate({ sessionUpdate: 'user_message_chunk', content: { type: 'image', mimeType: 'image/png', data } });
    capture.handleUpdate({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'first reply' } });
    capture.handleUpdate({ sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'inspect' } });
    capture.handleUpdate({ sessionUpdate: 'user_message_chunk', content: { type: 'image', mimeType: 'image/png', data } });
    await importAcpReplayHistoryV1({ session: { ...session, sendAgentSessionMediaCommitted }, provider: 'opencode', remoteSessionId: 'image-history',
      replay: capture.finalize(), permissionHandler: { handleToolCall: () => { throw new Error('No divergence'); } } as never });
    expect(sendAgentSessionMediaCommitted.mock.calls).toEqual([
      ['opencode', expect.objectContaining({ role: 'input', category: 'attachment', messageText: '', media: [expect.objectContaining({ source: { kind: 'base64', data, mimeType: 'image/png' } })] })],
      ['opencode', expect.objectContaining({ role: 'input', category: 'attachment', messageText: 'inspect' })],
    ]);
    expect(calls.sendUser).toBe(0);
    expect(calls.enqueueAgent).toBe(1);
  });

  it('does not prompt when Gemini replay includes the exact predecessor title suffix', async () => {
    // Captured from ../0.2 HEAD 37a6541578749067b49d4579be8c752c9591b8c8; independent of the current live producer.
    const legacySuffix = `Before you respond, call the change-title tool once to set (or update) a short, descriptive session title based on the user's message.

The tool may be exposed under different names depending on the provider. Prefer "mcp__happier__change_title" when available; otherwise use an equivalent alias (for example: change_title, session_title_set, change-title).

Never violate the user's explicit constraints on tool usage (for example: "exactly one tool call" or "do not use any other tools"). If the user has constrained tool usage for this turn, skip calling the change-title tool.

Call this tool again if the task changes significantly.`;
    const { session, calls } = createFakeSession({
      existing: [
        { role: 'user', text: 'hi' },
        { role: 'agent', text: 'hello' },
      ],
    });

    await importAcpReplayHistoryV1({
      session,
      provider: 'gemini',
      remoteSessionId: 'session-123',
      replay: [
        { type: 'message', role: 'user', text: `hi\n\n${legacySuffix}` },
        { type: 'message', role: 'agent', text: 'hello' },
      ] as any,
      permissionHandler: {
        handleToolCall: () => {
          throw new Error('permission handler should not be called for change-title divergence');
        },
      } as any,
    });

    expect(calls.fetch).toBe(1);
    expect(calls.sendUser).toBe(0);
    expect(calls.enqueueAgent).toBe(0);
    expect(calls.updateMetadata).toBe(0);
  });

  it('treats earlier change-title instruction text as part of the visible transcript', async () => {
    let permissionPrompted = false;
    const { session, calls } = createFakeSession({
      existing: [
        { role: 'user', text: `Please quote ${CHANGE_TITLE_INSTRUCTION} and say alpha` },
        { role: 'agent', text: 'hello' },
      ],
    });

    await importAcpReplayHistoryV1({
      session,
      provider: 'opencode',
      remoteSessionId: 'session-123',
      replay: [
        {
          type: 'message',
          role: 'user',
          text: `Please quote ${CHANGE_TITLE_INSTRUCTION} and say beta\n\n${CHANGE_TITLE_INSTRUCTION}`,
        },
        { type: 'message', role: 'agent', text: 'hello' },
      ] as any,
      permissionHandler: {
        handleToolCall: async () => {
          permissionPrompted = true;
          return { decision: 'denied' };
        },
      } as any,
    });

    expect(calls.fetch).toBe(1);
    expect(permissionPrompted).toBe(true);
    expect(calls.sendUser).toBe(0);
    expect(calls.enqueueAgent).toBe(0);
    expect(calls.updateMetadata).toBe(0);
  });

  it('fails closed when remoteSessionId contains path separators', async () => {
    const { session, calls } = createFakeSession();

    await importAcpReplayHistoryV1({
      session,
      provider: 'claude',
      remoteSessionId: 'foo/bar',
      replay: [
        { type: 'message', role: 'user', text: 'hi' },
        { type: 'message', role: 'agent', text: 'hello' },
      ] as any,
      permissionHandler: {
        handleToolCall: () => {
          throw new Error('permission handler should not be called for invalid ids');
        },
      } as any,
    });

    expect(calls.fetch).toBe(0);
    expect(calls.sendUser).toBe(0);
    expect(calls.enqueueAgent).toBe(0);
    expect(calls.updateMetadata).toBe(0);
  });

  it('imports new messages for valid remoteSessionId', async () => {
    const { session, calls } = createFakeSession();

    await importAcpReplayHistoryV1({
      session,
      provider: 'claude',
      remoteSessionId: 'session-123',
      replay: [
        { type: 'message', role: 'user', text: 'hi' },
        { type: 'message', role: 'agent', text: 'hello' },
      ] as any,
      permissionHandler: {
        handleToolCall: () => {
          throw new Error('permission handler should not be called when overlap is unambiguous');
        },
      } as any,
    });

    expect(calls.fetch).toBe(1);
    expect(calls.sendUser).toBe(1);
    expect(calls.enqueueAgent).toBe(1);
    expect(calls.updateMetadata).toBe(1);
  });

  it('durably admits replayed agent rows in order with stable history provenance and local ids', async () => {
    const { session, calls } = createFakeSession();
    const input = {
      session,
      provider: 'claude' as const,
      remoteSessionId: 'session-123',
      replay: [
        { type: 'message', role: 'agent', text: 'first' },
        { type: 'message', role: 'agent', text: 'second' },
      ],
      permissionHandler: {
        handleToolCall: () => {
          throw new Error('permission handler should not be called when overlap is unambiguous');
        },
      } as any,
    };

    await importAcpReplayHistoryV1(input);
    const firstRunOptions = calls.agentAdmissionOptions.map((opts) => ({ ...opts }));
    await importAcpReplayHistoryV1(input);

    expect(calls.agentCommitted).toEqual([
      { type: 'message', message: 'first' },
      { type: 'message', message: 'second' },
      { type: 'message', message: 'first' },
      { type: 'message', message: 'second' },
    ]);
    expect(firstRunOptions).toHaveLength(2);
    expect(calls.agentAdmissionOptions.slice(2)).toEqual(firstRunOptions);
    expect(firstRunOptions).toEqual([
      expect.objectContaining({
        localId: expect.stringMatching(/^acp-import:v1:claude:session-123:0:/),
        meta: { importedFrom: 'acp-history', remoteSessionId: 'session-123' },
        provenance: { kind: 'non_dependent', source: 'history' },
      }),
      expect.objectContaining({
        localId: expect.stringMatching(/^acp-import:v1:claude:session-123:1:/),
        meta: { importedFrom: 'acp-history', remoteSessionId: 'session-123' },
        provenance: { kind: 'non_dependent', source: 'history' },
      }),
    ]);
  });

  it('fails and stops before watermarking when durable custody rejects a replayed agent row', async () => {
    const { session, calls } = createFakeSession({
      agentAdmission: async () => ({ persisted: false, delivered: false }),
    });

    await expect(importAcpReplayHistoryV1({
      session,
      provider: 'claude',
      remoteSessionId: 'session-123',
      replay: [
        { type: 'message', role: 'agent', text: 'first' },
        { type: 'message', role: 'agent', text: 'must not be admitted' },
      ],
      permissionHandler: {
        handleToolCall: () => {
          throw new Error('permission handler should not be called when overlap is unambiguous');
        },
      } as any,
    })).rejects.toThrow(/durable custody/i);

    expect(calls.enqueueAgent).toBe(1);
    expect(calls.updateMetadata).toBe(0);
  });

  it('treats cancelled tool results as errors when importing full replay', async () => {
    let resolveToolResult: (() => void) | null = null;
    const toolResultCommitted = new Promise<void>((resolve) => {
      resolveToolResult = resolve;
    });
    const { session, calls } = createFakeSession({
      existing: [{ role: 'user', text: 'local message' }],
      onAgentCommitted: (body) => {
        if ((body as { type?: unknown })?.type === 'tool-result') {
          resolveToolResult?.();
        }
      },
    });

    await importAcpReplayHistoryV1({
      session,
      provider: 'claude',
      remoteSessionId: 'session-123',
      replay: [
        { type: 'message', role: 'user', text: 'remote message' },
        { type: 'tool_result', toolCallId: 't1', status: 'cancelled', rawOutput: { ok: false } },
      ] as any,
      permissionHandler: {
        handleToolCall: async () => ({ decision: 'approved' }),
      } as any,
    });

    await toolResultCommitted;
    const toolResult = calls.agentCommitted.find((b) => b?.type === 'tool-result');
    expect(toolResult?.isError).toBe(true);
  });

  it('handles circular tool_call input when importing full replay', async () => {
    let resolveToolCall: (() => void) | null = null;
    const toolCallCommitted = new Promise<void>((resolve) => {
      resolveToolCall = resolve;
    });
    const { session, calls } = createFakeSession({
      existing: [{ role: 'user', text: 'local message' }],
      onAgentCommitted: (body) => {
        if ((body as { type?: unknown })?.type === 'tool-call') {
          resolveToolCall?.();
        }
      },
    });

    const circularInput: Record<string, unknown> = { value: 1 };
    circularInput.self = circularInput;

    await expect(
      importAcpReplayHistoryV1({
        session,
        provider: 'claude',
        remoteSessionId: 'session-123',
        replay: [
          { type: 'message', role: 'user', text: 'remote message' },
          { type: 'tool_call', toolCallId: 'tc-1', kind: 'writeTextFile', rawInput: circularInput },
        ] as any,
        permissionHandler: {
          handleToolCall: async () => ({ decision: 'approved' }),
        } as any,
      }),
    ).resolves.toBeUndefined();

    await expect(
      Promise.race([
        toolCallCommitted,
        new Promise<void>((_, reject) =>
          setTimeout(() => reject(new Error('timed out waiting for imported tool_call')), 200),
        ),
      ]),
    ).resolves.toBeUndefined();

    const toolCall = calls.agentCommitted.find((body) => body?.type === 'tool-call');
    expect(toolCall).toBeTruthy();
  });

  it('imports think tool_call events as thinking messages (skips tool_result)', async () => {
    let resolveThinking: (() => void) | null = null;
    const thinkingCommitted = new Promise<void>((resolve) => {
      resolveThinking = resolve;
    });

    const { session, calls } = createFakeSession({
      existing: [{ role: 'user', text: 'local message' }],
      onAgentCommitted: (body) => {
        if ((body as { type?: unknown })?.type === 'thinking') {
          resolveThinking?.();
        }
      },
    });

    await importAcpReplayHistoryV1({
      session,
      provider: 'opencode',
      remoteSessionId: 'session-123',
      replay: [
        { type: 'message', role: 'agent', text: 'hello' },
        { type: 'tool_call', toolCallId: 't1', kind: 'think', rawInput: { thinking: 'Hello' } },
        { type: 'tool_result', toolCallId: 't1', status: 'success', rawOutput: { ok: true } },
      ] as any,
      permissionHandler: {
        handleToolCall: async () => ({ decision: 'approved' }),
      } as any,
    });

    await thinkingCommitted;
    expect(calls.enqueueAgent).toBe(2);
    expect(calls.agentCommitted).toEqual([
      { type: 'message', message: 'hello' },
      { type: 'thinking', text: 'Hello' },
    ]);
  });

  it('does not advance history import when durable user custody is rejected', async () => {
    const { session, calls } = createFakeSession({
      userAdmission: async () => ({ persisted: false, delivered: false }),
    });

    await expect(importAcpReplayHistoryV1({
      session,
      provider: 'opencode',
      remoteSessionId: 'session-123',
      replay: [{ type: 'message', role: 'user', text: 'history prompt' }] as any,
      permissionHandler: { handleToolCall: async () => ({ decision: 'approved' }) } as any,
    })).rejects.toThrow('durable transcript custody');

    expect(calls.sendUser).toBe(1);
    expect(calls.updateMetadata).toBe(0);
  });
});
