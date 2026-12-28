import { beforeEach, describe, expect, it, vi } from 'vitest';

const { fetchEncryptedTranscriptMessagesPageMock } = vi.hoisted(() => ({
  fetchEncryptedTranscriptMessagesPageMock: vi.fn(),
}));

vi.mock('@/session/replay/fetchEncryptedTranscriptMessages', () => ({
  fetchEncryptedTranscriptMessagesPage: fetchEncryptedTranscriptMessagesPageMock,
}));

import { createServerBackedSessionTranscriptStore, createSettledTranscriptHistoryFollow } from './createServerBackedSessionTranscriptStore';
import { createSessionTranscriptFollowLeaseRegistry, followSessionTranscript } from './followSessionTranscript';
import { normalizeTranscriptHistoryResult } from '@/session/services/transcript/transcriptHistoryRows';

describe('createServerBackedSessionTranscriptStore', () => {
  beforeEach(() => {
    fetchEncryptedTranscriptMessagesPageMock.mockReset();
  });

  it('describes tool use, cancelled results and usage in terminal follow', async () => {
    const bodies = [
      { type: 'tool-call', name: 'read', callId: 'call', input: { path: 'example.txt' } },
      { type: 'tool-result', callId: 'call', output: 'Cancelled', isError: true },
      { type: 'token_count' },
    ];
    fetchEncryptedTranscriptMessagesPageMock.mockResolvedValue({
      messages: bodies.map((data, index) => ({
        id: `row-${index}`, seq: index + 1, createdAt: 1,
        content: { t: 'plain', v: { role: 'agent', content: { type: 'acp', agentId: 'opencode', data } } },
      })),
      hasMore: false, nextAfterSeq: null,
    });
    const store = createServerBackedSessionTranscriptStore({
      token: 'token', sessionId: 'session', mode: 'plain', ctx: null,
      settledHistoryFollow: createSettledTranscriptHistoryFollow(),
    });
    const page = await store.readAfter({ cursor: '0' });
    const result = normalizeTranscriptHistoryResult(page, 'compact', { includeMeta: false, includeStructuredPayload: false });
    expect(result.messages).toMatchObject([
      { seq: 1, role: 'tool', kind: 'tool_call', text: expect.stringContaining('example.txt') },
      { seq: 2, role: 'tool', kind: 'tool_result', text: 'Tool result (error): Cancelled' },
      { seq: 3, role: 'event', kind: 'usage', text: 'Token count' },
    ]);
  });

  it('uses the newest returned sequence as the tail cursor when the server omits nextAfterSeq', async () => {
    fetchEncryptedTranscriptMessagesPageMock.mockResolvedValue({
      messages: [
        {
          seq: 41,
          createdAt: 1,
          content: { t: 'plain', v: { type: 'agent_message', text: 'historical' } },
        },
      ],
      hasMore: false,
      nextBeforeSeq: null,
      nextAfterSeq: null,
    });
    const store = createServerBackedSessionTranscriptStore({
      token: 'token',
      sessionId: 'session-1',
      mode: 'e2ee',
      ctx: { encryptionKey: new Uint8Array(32), encryptionVariant: 'legacy' },
    });

    await expect(store.readAfter({ cursor: 'tail', maxItems: 100, maxBytes: 64 * 1024 })).resolves.toEqual({
      items: [],
      nextCursor: '41',
      truncated: false,
    });
    expect(fetchEncryptedTranscriptMessagesPageMock).toHaveBeenCalledWith({
      token: 'token',
      sessionId: 'session-1',
      limit: 1,
    });
  });

  it("ends a wait when the running Session adds something to a conversation the Home doesn't keep", async () => {
    fetchEncryptedTranscriptMessagesPageMock.mockResolvedValue({ messages: [], hasMore: false, nextBeforeSeq: null, nextAfterSeq: null });
    const listeners = new Set<() => void>();
    const store = createServerBackedSessionTranscriptStore({ token: 'token', sessionId: 'session-1', mode: 'plain', ctx: null,
      observeOutsideContent: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; } });
    const registry = createSessionTranscriptFollowLeaseRegistry({ idleTtlMs: 600_000 });
    const wait = () => followSessionTranscript({ store, registry, sessionId: 'session-1', input: { cursor: 'tail', leaseId: 'page', waitForChanges: true } });
    const added = () => { for (const listener of listeners) listener(); };

    // A reader may have looked before this wait was accepted: the first one answers at once, so he looks again.
    added();
    await expect(wait()).resolves.toMatchObject({ ok: true, items: [], changes: [{ kind: 'append' }] });

    let ended = false;
    fetchEncryptedTranscriptMessagesPageMock.mockClear();
    const next = wait().finally(() => { ended = true; });
    await new Promise(resolve => setImmediate(resolve));
    expect(ended).toBe(false);
    expect(fetchEncryptedTranscriptMessagesPageMock).not.toHaveBeenCalled();
    added();
    await expect(next).resolves.toMatchObject({ ok: true, items: [], changes: [{ kind: 'append' }] });
    expect(fetchEncryptedTranscriptMessagesPageMock).toHaveBeenCalledTimes(1);

    // What comes while nobody waits is told at the next question.
    added();
    await expect(wait()).resolves.toMatchObject({ ok: true, changes: [{ kind: 'append' }] });
    await registry.dispose();
    expect(listeners.size).toBe(0);
  });

  it('follows a streaming row already at the tail until its completed revision', async () => {
    const row = (segmentState: 'streaming' | 'complete', text: string) => ({
      id: 'answer-row', seq: 4, createdAt: 1,
      content: { t: 'plain', v: {
        role: 'agent', content: { type: 'acp', agentId: 'opencode', data: { type: 'message', message: text } },
        meta: { happierStreamSegmentV1: { v: 1, segmentKind: 'assistant', segmentState } },
      } },
    });
    const page = (messages: ReturnType<typeof row>[]) => ({ messages, hasMore: false, nextAfterSeq: null });
    fetchEncryptedTranscriptMessagesPageMock.mockImplementation(async ({ messageId, afterSeq }) =>
      messageId === 'answer-row' ? page([row('complete', 'Completed answer')])
        : afterSeq === undefined ? page([row('streaming', 'Partial')]) : page([]));
    const follow = createSettledTranscriptHistoryFollow();
    const store = createServerBackedSessionTranscriptStore({
      token: 'token', sessionId: 'session', mode: 'plain', ctx: null, settledHistoryFollow: follow,
    });
    const tail = await store.readAfter({ cursor: 'tail' });
    expect(tail).toMatchObject({ items: [], nextCursor: '4' });
    follow.onChange({ kind: 'revision', messageId: 'answer-row', seq: 4 });
    const result = await store.readAfter({ cursor: tail.nextCursor });
    expect(normalizeTranscriptHistoryResult(result, 'compact', { includeMeta: false, includeStructuredPayload: false })
      .messages).toMatchObject([{ seq: 4, text: 'Completed answer' }]);
    expect(fetchEncryptedTranscriptMessagesPageMock.mock.calls.filter(([read]) => read.messageId === 'answer-row')).toHaveLength(1);
  });

  it('starts an empty tail at zero so a later row can be read after it', async () => {
    fetchEncryptedTranscriptMessagesPageMock
      .mockResolvedValueOnce({
        messages: [],
        hasMore: false,
        nextBeforeSeq: null,
        nextAfterSeq: null,
      })
      .mockResolvedValueOnce({
        messages: [
          {
            seq: 1,
            createdAt: 1,
            content: { t: 'plain', v: { type: 'agent_message', text: 'newly appended' } },
          },
        ],
        hasMore: false,
        nextBeforeSeq: null,
        nextAfterSeq: null,
      });
    const store = createServerBackedSessionTranscriptStore({
      token: 'token',
      sessionId: 'session-1',
      mode: 'e2ee',
      ctx: { encryptionKey: new Uint8Array(32), encryptionVariant: 'legacy' },
    });

    const tail = await store.readAfter({ cursor: 'tail', maxItems: 100, maxBytes: 64 * 1024 });

    expect(tail).toEqual({
      items: [],
      nextCursor: '0',
      truncated: false,
    });
    await expect(store.readAfter({ cursor: tail.nextCursor, maxItems: 100, maxBytes: 64 * 1024 })).resolves.toMatchObject({
      items: [expect.objectContaining({ seq: 1 })],
      nextCursor: '1',
      truncated: false,
    });
    expect(fetchEncryptedTranscriptMessagesPageMock).toHaveBeenLastCalledWith({
      token: 'token',
      sessionId: 'session-1',
      limit: 100,
      afterSeq: 0,
    });
  });

  it('uses cursor zero to retain rows written before spawn-follow admission and advances past them exactly once', async () => {
    fetchEncryptedTranscriptMessagesPageMock.mockImplementation(async ({ afterSeq }: { afterSeq?: number }) => {
      if (afterSeq === undefined || afterSeq === 0) {
        return {
          messages: [{
            seq: 1,
            createdAt: 1,
            content: { t: 'plain', v: { type: 'agent_message', text: 'written before follow attached' } },
          }],
          hasMore: false,
          nextBeforeSeq: null,
          nextAfterSeq: 1,
        };
      }
      return {
        messages: [],
        hasMore: false,
        nextBeforeSeq: null,
        nextAfterSeq: afterSeq,
      };
    });
    const store = createServerBackedSessionTranscriptStore({
      token: 'token',
      sessionId: 'session-1',
      mode: 'e2ee',
      ctx: { encryptionKey: new Uint8Array(32), encryptionVariant: 'legacy' },
    });

    await expect(store.readAfter({ cursor: 'tail', maxItems: 100, maxBytes: 64 * 1024 })).resolves.toEqual({
      items: [],
      nextCursor: '1',
      truncated: false,
    });

    const admitted = await store.readAfter({ cursor: '0', maxItems: 100, maxBytes: 64 * 1024 });
    expect(admitted).toMatchObject({
      items: [expect.objectContaining({ seq: 1 })],
      nextCursor: '1',
      truncated: false,
    });
    await expect(store.readAfter({ cursor: admitted.nextCursor, maxItems: 100, maxBytes: 64 * 1024 })).resolves.toMatchObject({
      items: [],
      nextCursor: '1',
      truncated: false,
    });
  });

  it('continues from the last emitted sequence when byte limiting a forward server page', async () => {
    const oversizedText = 'x'.repeat(64 * 1024);
    fetchEncryptedTranscriptMessagesPageMock.mockImplementation(async ({ afterSeq }: { afterSeq?: number }) => {
      if (afterSeq === 0) {
        return {
          messages: [
            {
              seq: 1,
              createdAt: 1,
              content: { t: 'plain', v: { type: 'agent_message', text: oversizedText } },
            },
            {
              seq: 2,
              createdAt: 2,
              content: { t: 'plain', v: { type: 'agent_message', text: oversizedText } },
            },
          ],
          hasMore: true,
          nextBeforeSeq: null,
          nextAfterSeq: 2,
        };
      }
      if (afterSeq === 1) {
        return {
          messages: [
            {
              seq: 2,
              createdAt: 2,
              content: { t: 'plain', v: { type: 'agent_message', text: oversizedText } },
            },
          ],
          hasMore: false,
          nextBeforeSeq: null,
          nextAfterSeq: null,
        };
      }
      return {
        messages: [],
        hasMore: false,
        nextBeforeSeq: null,
        nextAfterSeq: null,
      };
    });
    const store = createServerBackedSessionTranscriptStore({
      token: 'token',
      sessionId: 'session-1',
      mode: 'e2ee',
      ctx: { encryptionKey: new Uint8Array(32), encryptionVariant: 'legacy' },
    });

    const first = await store.readAfter({ cursor: '0', maxItems: 100, maxBytes: 64 * 1024 });

    expect(first).toMatchObject({
      items: [expect.objectContaining({ seq: 1 })],
      nextCursor: '1',
      truncated: true,
    });

    await expect(store.readAfter({ cursor: first.nextCursor, maxItems: 100, maxBytes: 64 * 1024 })).resolves.toMatchObject({
      items: [expect.objectContaining({ seq: 2 })],
      nextCursor: '2',
      truncated: false,
    });
    expect(fetchEncryptedTranscriptMessagesPageMock).toHaveBeenLastCalledWith({
      token: 'token',
      sessionId: 'session-1',
      limit: 100,
      afterSeq: 1,
    });
  });

  it('continues an older page from the last emitted sequence when byte limiting', async () => {
    const oversizedText = 'x'.repeat(64 * 1024);
    fetchEncryptedTranscriptMessagesPageMock.mockImplementation(async ({ beforeSeq }: { beforeSeq?: number }) => {
      if (beforeSeq === undefined) {
        return {
          messages: [
            {
              seq: 2,
              createdAt: 2,
              content: { t: 'plain', v: { type: 'agent_message', text: oversizedText } },
            },
            {
              seq: 1,
              createdAt: 1,
              content: { t: 'plain', v: { type: 'agent_message', text: oversizedText } },
            },
          ],
          hasMore: false,
          nextBeforeSeq: null,
          nextAfterSeq: null,
        };
      }
      if (beforeSeq === 2) {
        return {
          messages: [
            {
              seq: 1,
              createdAt: 1,
              content: { t: 'plain', v: { type: 'agent_message', text: oversizedText } },
            },
          ],
          hasMore: false,
          nextBeforeSeq: null,
          nextAfterSeq: null,
        };
      }
      return {
        messages: [],
        hasMore: false,
        nextBeforeSeq: null,
        nextAfterSeq: null,
      };
    });
    const store = createServerBackedSessionTranscriptStore({
      token: 'token',
      sessionId: 'session-1',
      mode: 'e2ee',
      ctx: { encryptionKey: new Uint8Array(32), encryptionVariant: 'legacy' },
    });

    const first = await store.pageOlder({ maxItems: 100, maxBytes: 64 * 1024 });

    expect(first).toMatchObject({
      items: [expect.objectContaining({ seq: 2 })],
      nextCursor: '2',
      hasMore: true,
      truncated: true,
    });

    await expect(store.pageOlder({ cursor: first.nextCursor, maxItems: 100, maxBytes: 64 * 1024 })).resolves.toMatchObject({
      items: [expect.objectContaining({ seq: 1 })],
      nextCursor: null,
      hasMore: false,
      truncated: false,
    });
    expect(fetchEncryptedTranscriptMessagesPageMock).toHaveBeenLastCalledWith({
      token: 'token',
      sessionId: 'session-1',
      limit: 100,
      beforeSeq: 2,
    });
  });

  it('suppresses empty canonical turn diff tool-call/result pairs for server-backed transcript actions', async () => {
    const turnDiffInput = {
      files: [],
      _happier: {
        v: 2,
        protocol: 'acp',
        rawToolName: 'Diff',
        canonicalToolName: 'Diff',
        sessionChangeScope: 'turn',
        turnId: 'turn-1',
        sessionId: 'session-1',
        provider: 'codex',
        source: 'scm_checkpoint',
        confidence: 'exact',
        turnStatus: 'completed',
        seqRange: {
          startSeqInclusive: 10,
          endSeqInclusive: 11,
        },
      },
    };
    const rows = [
      {
        seq: 10,
        createdAt: 100,
        content: {
          t: 'plain',
          v: {
            role: 'agent',
            content: {
              type: 'acp',
              agentId: 'codex',
              data: {
                type: 'tool-call',
                callId: 'diff-empty-1',
                name: 'Diff',
                input: JSON.stringify(turnDiffInput),
              },
            },
          },
        },
      },
      {
        seq: 11,
        createdAt: 101,
        content: {
          t: 'plain',
          v: {
            role: 'agent',
            content: {
              type: 'acp',
              agentId: 'codex',
              data: {
                type: 'tool-result',
                callId: 'diff-empty-1',
                output: JSON.stringify({ status: 'completed', files: [] }),
              },
            },
          },
        },
      },
      {
        seq: 12,
        createdAt: 102,
        content: {
          t: 'plain',
          v: {
            role: 'agent',
            content: {
              type: 'message',
              message: 'visible',
            },
          },
        },
      },
    ];
    fetchEncryptedTranscriptMessagesPageMock
      .mockResolvedValueOnce({
        messages: rows,
        hasMore: false,
        nextBeforeSeq: null,
        nextAfterSeq: 13,
      })
      .mockResolvedValueOnce({
        messages: rows,
        hasMore: false,
        nextBeforeSeq: null,
        nextAfterSeq: 13,
      });
    const store = createServerBackedSessionTranscriptStore({
      token: 'token',
      sessionId: 'session-1',
      mode: 'e2ee',
      ctx: { encryptionKey: new Uint8Array(32), encryptionVariant: 'legacy' },
    });

    await expect(store.pageOlder({ maxItems: 100, maxBytes: 64 * 1024 })).resolves.toMatchObject({
      items: [
        expect.objectContaining({
          seq: 12,
          text: 'visible',
        }),
      ],
    });
    await expect(store.readAfter({ cursor: '11', maxItems: 100, maxBytes: 64 * 1024 })).resolves.toMatchObject({
      items: [
        expect.objectContaining({
          seq: 12,
          text: 'visible',
        }),
      ],
    });
  });
});
