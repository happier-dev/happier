import { beforeEach, describe, expect, it, vi } from 'vitest';
import released from '@/testkit/releasedContinuityFixture.json';

const { loggerDebug } = vi.hoisted(() => ({
  loggerDebug: vi.fn(),
}));

vi.mock('@/ui/logger', () => ({
  logger: {
    debug: loggerDebug,
  },
}));

import { buildTurnChangeSetDiffInput } from '@/agent/tools/diff/buildTurnChangeSetDiffInput';
import { fetchTranscriptSemanticPage, type FetchTranscriptRawPage } from './fetchTranscriptSemanticPage';

import { normalizeTranscriptHistoryResult } from './transcriptHistoryRows';

const contentContext = { mode: 'plain', ctx: null } as const;

function createEmptyTurnDiffInput() {
  return buildTurnChangeSetDiffInput({
    turnChangeSet: {
      sessionId: 'session-1',
      turnId: 'turn-1',
      seqRange: { startSeqInclusive: 10, endSeqInclusive: 11 },
      status: 'completed',
      provider: 'codex',
      derivedAt: 100,
      files: [],
    },
    source: { protocol: 'acp', agent: { pluginId: 'happier.agent.codex', localId: 'codex' } },
    rawToolName: 'RepositoryCheckpointDiff',
  });
}

describe('fetchTranscriptSemanticPage', () => {
  beforeEach(() => {
    loggerDebug.mockReset();
  });

  it.each(released.histories)('opens released data-key history for $sessionId as raw and compact rows',
    async ({ sessionId, id, keyByte, value, ciphertext }) => {
      const fetchPage: FetchTranscriptRawPage = async () => ({
        messages: [{ id, seq: 1, createdAt: 100, messageRole: 'user', content: { t: 'encrypted', c: ciphertext } }],
        hasMore: false,
        nextBeforeSeq: null,
        nextAfterSeq: null,
      });
      const { items } = await fetchTranscriptSemanticPage({
        token: 'test',
        sessionId,
        contentContext: { mode: 'e2ee', ctx: { encryptionVariant: 'dataKey', encryptionKey: new Uint8Array(32).fill(keyByte) } },
        limit: 1,
        rawPageLimit: 1,
        maxRawRowsToScan: 1,
        direction: 'before',
        scope: 'main',
        mode: 'transcript',
        includeRaw: true,
        fetchPage,
      });

      const options = { includeMeta: false, includeStructuredPayload: false };
      expect(normalizeTranscriptHistoryResult({ sessionId, items }, 'raw', options)).toMatchObject({
        sessionId, format: 'raw', messages: [{ id, raw: value }],
      });
      expect(normalizeTranscriptHistoryResult({ sessionId, items }, 'compact', options)).toMatchObject({
        sessionId, format: 'compact', messages: [{ id, text: value.content.text }],
      });
    });

  it('resumes from the last consumed row when the semantic limit stops inside a raw page', async () => {
    const fetchPage = vi.fn<FetchTranscriptRawPage>().mockResolvedValueOnce({
      messages: [
        {
          id: 'm10', seq: 10,
          createdAt: 100,
          messageRole: 'user',
          content: {
            t: 'plain',
            v: { role: 'user', content: { type: 'text', text: 'first message' } },
          },
        },
        {
          id: 'm9', seq: 9,
          createdAt: 90,
          messageRole: 'user',
          content: {
            t: 'plain',
            v: { role: 'user', content: { type: 'text', text: 'second message' } },
          },
        },
      ],
      hasMore: false,
      nextBeforeSeq: null,
      nextAfterSeq: null,
    });

    const page = await fetchTranscriptSemanticPage({
      token: 'token',
      sessionId: 'session-1',
      contentContext,
      limit: 1,
      rawPageLimit: 20,
      maxRawRowsToScan: 20,
      direction: 'before',
      scope: 'main',
      serverRoles: ['user'],
      mode: 'transcript',
      transcriptRoles: ['user'],
      fetchPage,
    });

    expect(page.items).toEqual([
      expect.objectContaining({
        id: 'm10',
        role: 'user',
        text: 'first message',
      }),
    ]);
    expect(page.nextCursor).toBe('10');
    expect(page.hasMore).toBe(true);
  });

  it('keeps the cursor for the next event when a truncated event fills the page', async () => {
    const row = (seq: number, type: 'text' | 'tool-call') => ({
      id: `m${seq}`, seq, createdAt: seq,
      content: { t: 'plain' as const, v: { role: 'agent', content: { type: 'codex',
        data: type === 'tool-call' ? { type, name: 'Bash', input: { command: 'pwd' } } : { type, text: 'skip' },
      } } },
    });
    const fetchPage = vi.fn<FetchTranscriptRawPage>()
      .mockResolvedValueOnce({ messages: [row(12, 'text')], hasMore: true, nextBeforeSeq: 12, nextAfterSeq: null })
      .mockResolvedValueOnce({ messages: [row(11, 'tool-call'), row(10, 'tool-call')], hasMore: false, nextBeforeSeq: null, nextAfterSeq: null })
      .mockResolvedValueOnce({ messages: [row(10, 'tool-call')], hasMore: false, nextBeforeSeq: null, nextAfterSeq: null });
    const options = { token: 'token', sessionId: 'session-1', contentContext, limit: 1, rawPageLimit: 2, maxRawRowsToScan: 10,
      direction: 'before', scope: 'all', mode: 'events', eventKinds: ['tool_call'],
      includeRaw: true, maxTotalPayloadBytes: 1, fetchPage } as const;
    const page = await fetchTranscriptSemanticPage(options);
    expect(page).toMatchObject({ items: [{ id: 'm11', rawTruncated: true }], nextCursor: '11', hasMore: true });
    const next = await fetchTranscriptSemanticPage({ ...options, cursor: page.nextCursor });
    expect(next).toMatchObject({ items: [{ id: 'm10' }], hasMore: false });
  });

  it.each(['a', '界', '🙂'])('charges only complete UTF-8 characters in the raw page budget for %s', async character => {
    const stem = { role: 'agent', content: { type: 'acp', data: { type: 'tool-call', name: 'shell', input: { command: '' } } } };
    const prefix = JSON.stringify(stem).split('""')[0] + '"';
    const completeCharacters = character.repeat(Math.floor(5 / Buffer.byteLength(character)));
    const preview = prefix + completeCharacters;
    const value = { ...stem, content: { ...stem.content, data: { ...stem.content.data, input: { command: character.repeat(12) } } } };
    const fetchPage = vi.fn<FetchTranscriptRawPage>().mockResolvedValue({
      messages: [2, 1].map(seq => ({ id: `m${seq}`, seq, createdAt: seq, content: { t: 'plain', v: value } })),
      hasMore: false, nextBeforeSeq: null, nextAfterSeq: null,
    });
    const options = { token: 'token', sessionId: 'session-1', contentContext, limit: 2, rawPageLimit: 2, maxRawRowsToScan: 2,
      direction: 'before', scope: 'all', mode: 'events', includeRaw: true, fetchPage } as const;
    const page = await fetchTranscriptSemanticPage({ ...options,
      maxPayloadChars: Buffer.byteLength(prefix) + 5,
      maxTotalPayloadBytes: 2 * Buffer.byteLength(preview),
    });
    expect(page.items.map(({ raw, rawTruncated }) => ({ raw, rawTruncated }))).toEqual([
      { raw: preview, rawTruncated: true }, { raw: preview, rawTruncated: true },
    ]);

    const complete = await fetchTranscriptSemanticPage({ ...options, maxPayloadChars: null });
    expect(complete.items.map(item => item.raw)).toEqual([value, value]);
  });

  it('logs safe scan budget telemetry without transcript content', async () => {
    const fetchPage = vi.fn<FetchTranscriptRawPage>()
      .mockResolvedValueOnce({
        messages: [
          {
            id: 'm10', seq: 10,
            createdAt: 100,
            content: { t: 'plain', v: { role: 'agent', content: { type: 'codex', data: { type: 'token_count' } } } },
          },
          {
            id: 'm9', seq: 9,
            createdAt: 90,
            content: { t: 'plain', v: { role: 'agent', content: { type: 'codex', data: { type: 'token_count' } } } },
          },
        ],
        hasMore: true,
        nextBeforeSeq: 8,
        nextAfterSeq: null,
      });

    const page = await fetchTranscriptSemanticPage({
      token: 'token',
      sessionId: 'session-1',
      contentContext,
      limit: 1,
      rawPageLimit: 2,
      maxRawRowsToScan: 2,
      direction: 'before',
      scope: 'main',
      serverRoles: ['agent'],
      mode: 'transcript',
      transcriptRoles: ['assistant'],
      fetchPage,
    });

    expect(page.diagnostics.scanLimitReached).toBe(true);
    expect(loggerDebug).toHaveBeenCalledWith('session_transcript_scan_budget_exhausted', {
      direction: 'before',
      limit: 1,
      maxRawRowsToScan: 2,
      mode: 'transcript',
      pagesFetched: 1,
      rawRowsScanned: 2,
      scope: 'main',
      sessionId: 'session-1',
    });
  });

  it('logs safe raw payload truncation telemetry without transcript content', async () => {
    const fetchPage = vi.fn<FetchTranscriptRawPage>().mockResolvedValueOnce({
      messages: [
        {
          id: 'm10', seq: 10,
          createdAt: 100,
          content: {
            t: 'plain',
            v: {
              role: 'agent',
              content: {
                type: 'codex',
                data: { type: 'tool-call', name: 'Bash', input: { command: 'secret'.repeat(100) } },
              },
            },
          },
        },
      ],
      hasMore: false,
      nextBeforeSeq: null,
      nextAfterSeq: null,
    });

    const page = await fetchTranscriptSemanticPage({
      token: 'token',
      sessionId: 'session-1',
      contentContext,
      limit: 1,
      rawPageLimit: 1,
      maxRawRowsToScan: 1,
      direction: 'before',
      scope: 'all',
      mode: 'events',
      includeRaw: true,
      maxPayloadChars: 32,
      fetchPage,
    });

    expect(page.diagnostics.payloadTruncations).toBe(1);
    expect(loggerDebug).toHaveBeenCalledWith('session_events_payload_truncated', {
      limit: 1,
      maxPayloadChars: 32,
      maxTotalPayloadBytes: 262144,
      mode: 'events',
      pagesFetched: 1,
      payloadTruncations: 1,
      rawRowsScanned: 1,
      sessionId: 'session-1',
    });
    const payload = loggerDebug.mock.calls.at(-1)?.[1];
    expect(JSON.stringify(payload)).not.toContain('secret');
  });

  it('applies event kind filters before total raw payload budget truncation', async () => {
    const fetchPage = vi.fn<FetchTranscriptRawPage>().mockResolvedValueOnce({
      messages: [
        {
          id: 'm10', seq: 10,
          createdAt: 100,
          content: {
            t: 'plain',
            v: {
              role: 'agent',
              content: {
                type: 'codex',
                data: { type: 'tool-call', name: 'Bash', input: { command: 'x'.repeat(200) } },
              },
            },
          },
        },
        {
          id: 'm9', seq: 9,
          createdAt: 90,
          content: {
            t: 'plain',
            v: {
              role: 'agent',
              content: { type: 'codex', data: { type: 'token_count' } },
            },
          },
        },
      ],
      hasMore: false,
      nextBeforeSeq: null,
      nextAfterSeq: null,
    });

    const page = await fetchTranscriptSemanticPage({
      token: 'token',
      sessionId: 'session-1',
      contentContext,
      limit: 1,
      rawPageLimit: 2,
      maxRawRowsToScan: 2,
      direction: 'before',
      scope: 'all',
      mode: 'events',
      includeRaw: true,
      eventKinds: ['usage'],
      maxTotalPayloadBytes: 1,
      fetchPage,
    });

    expect(page.items).toEqual([
      expect.objectContaining({
        id: 'm9',
        kind: 'usage',
      }),
    ]);
  });

  it('suppresses empty canonical turn diff tool-call/result pairs', async () => {
    const turnDiffInput = createEmptyTurnDiffInput();
    const fetchPage = vi.fn<FetchTranscriptRawPage>().mockResolvedValueOnce({
      messages: [
        {
          id: 'm10', seq: 10,
          createdAt: 100,
          messageRole: 'agent',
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
          id: 'm11', seq: 11,
          createdAt: 101,
          messageRole: 'agent',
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
      ],
      hasMore: false,
      nextBeforeSeq: null,
      nextAfterSeq: null,
    });

    const page = await fetchTranscriptSemanticPage({
      token: 'token',
      sessionId: 'session-1',
      contentContext,
      limit: 10,
      rawPageLimit: 10,
      maxRawRowsToScan: 10,
      direction: 'before',
      scope: 'all',
      mode: 'transcript',
      includeTools: true,
      includeRaw: true,
      fetchPage,
    });

    expect(page.items).toEqual([]);
  });

  it('keeps a standalone empty canonical turn diff completion when result metadata is present', async () => {
    const turnDiffResult = { ...createEmptyTurnDiffInput(), status: 'completed' };
    const fetchPage = vi.fn<FetchTranscriptRawPage>().mockResolvedValueOnce({
      messages: [
        {
          id: 'm11', seq: 11,
          createdAt: 101,
          messageRole: 'agent',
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
                  output: turnDiffResult,
                },
              },
            },
          },
        },
      ],
      hasMore: false,
      nextBeforeSeq: null,
      nextAfterSeq: null,
    });

    const page = await fetchTranscriptSemanticPage({
      token: 'token',
      sessionId: 'session-1',
      contentContext,
      limit: 10,
      rawPageLimit: 10,
      maxRawRowsToScan: 10,
      direction: 'before',
      scope: 'all',
      mode: 'transcript',
      includeTools: true,
      includeRaw: true,
      fetchPage,
    });

    expect(page.items).toEqual([expect.objectContaining({ id: 'm11', kind: 'tool_result', callId: 'diff-empty-1' })]);
  });

  it('keeps a standalone empty v2 canonical Diff completion without evidence', async () => {
    const fetchPage = vi.fn<FetchTranscriptRawPage>().mockResolvedValueOnce({
      messages: [
        {
          id: 'm11', seq: 11,
          createdAt: 101,
          messageRole: 'agent',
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
                  output: {
                    status: 'completed',
                    _happier: {
                      v: 2,
                      protocol: 'acp',
                      provider: 'codex',
                      rawToolName: 'Diff',
                      canonicalToolName: 'Diff',
                    },
                    _raw: { status: 'completed' },
                    _acp: {},
                  },
                },
              },
            },
          },
        },
      ],
      hasMore: false,
      nextBeforeSeq: null,
      nextAfterSeq: null,
    });

    const page = await fetchTranscriptSemanticPage({
      token: 'token',
      sessionId: 'session-1',
      contentContext,
      limit: 10,
      rawPageLimit: 10,
      maxRawRowsToScan: 10,
      direction: 'before',
      scope: 'all',
      mode: 'transcript',
      includeTools: true,
      includeRaw: true,
      fetchPage,
    });

    expect(page.items).toEqual([expect.objectContaining({ id: 'm11', kind: 'tool_result', callId: 'diff-empty-1' })]);
  });
});
