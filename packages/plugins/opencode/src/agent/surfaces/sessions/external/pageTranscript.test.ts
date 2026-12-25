import { beforeEach, describe, expect, it, vi } from 'vitest';

import { pageOpenCodeTranscript } from './pageTranscript.js';

const sessionMessagesList = vi.hoisted(() => vi.fn());
const sessionGet = vi.hoisted(() => vi.fn());
const dispose = vi.hoisted(() => vi.fn(async () => {}));

vi.mock('./client.js', () => ({
  createOpenCodeExternalSessionClient: async () => ({
    sessionGet,
    sessionMessagesList,
    dispose,
  }),
}));

describe('pageOpenCodeTranscript', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    sessionGet.mockResolvedValue({
      id: 'sess-1',
      time: { created: 100, updated: 100 },
    });
  });

  it('advances backward pagination across pages that contain only filtered OpenCode messages', async () => {
    sessionMessagesList
      .mockResolvedValueOnce({
        items: [
          {
          info: { id: 'msg-hidden-1', role: 'assistant', summary: true, time: { created: 2 } },
          parts: [{ type: 'text', text: 'hidden summary one' }],
          },
          {
          info: { id: 'msg-hidden-2', role: 'assistant', summary: true, time: { created: 3 } },
          parts: [{ type: 'text', text: 'hidden summary two' }],
          },
        ],
        nextCursor: 'official-before-cursor',
      })
      .mockResolvedValueOnce({
        items: [{
          info: { id: 'msg-visible', role: 'assistant', time: { created: 1, completed: 1 } },
          parts: [{ type: 'text', text: 'visible' }],
        }],
        nextCursor: null,
      });

    const first = await pageOpenCodeTranscript({
      source: { kind: 'opencodeServer', baseUrl: 'http://127.0.0.1:4099' },
      dialect: 'v1',
      providerSessionId: 'sess-1',
      direction: 'older',
      maxBytes: 100_000,
      maxItems: 2,
    });

    expect(first.items).toEqual([]);
    expect(first.hasMore).toBe(true);
    expect(first.nextCursor).toEqual(expect.any(String));

    const second = await pageOpenCodeTranscript({
      source: { kind: 'opencodeServer', baseUrl: 'http://127.0.0.1:4099' },
      dialect: 'v1',
      providerSessionId: 'sess-1',
      direction: 'older',
      cursor: first.nextCursor ?? undefined,
      maxBytes: 100_000,
      maxItems: 2,
    });

    expect(second.items.map((item) => item.id)).toEqual(['opencode:sess-1:msg-visible']);
    expect(second.hasMore).toBe(false);
    expect(sessionMessagesList).toHaveBeenNthCalledWith(1, expect.objectContaining({
      sessionId: 'sess-1',
      limit: 2,
    }));
    expect(sessionMessagesList).toHaveBeenNthCalledWith(2, expect.objectContaining({
      sessionId: 'sess-1',
      limit: 2,
      before: 'official-before-cursor',
    }));
  });

  it('shows the beginning of a running answer and reads on from before it', async () => {
    sessionMessagesList.mockResolvedValue({ items: [
      { info: { id: 'msg-question', role: 'user', time: { created: 1 } }, parts: [{ type: 'text', text: 'Why?' }] },
      { info: { id: 'msg-answer', role: 'assistant', time: { created: 2 } }, parts: [{ type: 'text', text: 'Beca' }] },
    ], nextCursor: null });
    const page = await pageOpenCodeTranscript({ source: { kind: 'opencodeServer', baseUrl: 'http://127.0.0.1:4099' }, dialect: 'v1',
      providerSessionId: 'sess-1', direction: 'older', maxBytes: 100_000, maxItems: 10 });
    expect(page.items.map(item => item.id)).toEqual(['opencode:sess-1:msg-question', 'opencode:sess-1:msg-answer']);
    expect(JSON.parse(Buffer.from(page.tailCursor!, 'base64url').toString('utf8'))).toMatchObject({ messageId: 'msg-question' });
  });

  it('marks an oversized first visible item as truncated while advancing backward pagination', async () => {
    sessionMessagesList.mockResolvedValueOnce({
      items: [{
        info: { id: 'msg-long', role: 'assistant', time: { created: 1, completed: 1 } },
        parts: [{ type: 'text', text: 'x'.repeat(10_000) }],
      }],
      nextCursor: null,
    });

    const page = await pageOpenCodeTranscript({
      source: { kind: 'opencodeServer', baseUrl: 'http://127.0.0.1:4099' },
      dialect: 'v1',
      providerSessionId: 'sess-1',
      direction: 'older',
      maxBytes: 16,
      maxItems: 10,
    });

    expect(page.items.map((item) => item.id)).toEqual(['opencode:sess-1:msg-long']);
    expect(page.hasMore).toBe(false);
    expect(page.nextCursor).toBeNull();
    expect(page.truncated).toBe(true);
  });

  it('preserves every supported tool call and terminal result from one OpenCode message', async () => {
    sessionMessagesList.mockResolvedValueOnce({
      items: [{
        info: { id: 'msg-tools', role: 'assistant', time: { created: 1, completed: 1 } },
        parts: [
          {
            id: 'part-tools',
            type: 'tool',
            sessionID: 'sess-1',
            messageID: 'msg-tools',
            callID: 'call-tools',
            tool: 'bash',
            state: {
              status: 'completed',
              input: { command: 'pwd' },
              output: '/repo\\n',
            },
          },
        ],
      }],
      nextCursor: null,
    });

    const page = await pageOpenCodeTranscript({
      source: { kind: 'opencodeServer', baseUrl: 'http://127.0.0.1:4099' },
      dialect: 'v1',
      providerSessionId: 'sess-1',
      direction: 'older',
      maxBytes: 100_000,
      maxItems: 2,
    });

    expect(page.items.map((item) => ({
      messageRole: item.messageRole,
      data: (item.raw.content as Readonly<{ data: unknown }>).data,
    }))).toEqual([
      {
        messageRole: 'event',
        data: {
          type: 'tool-call',
          id: expect.stringMatching(/:tool-call:/u),
          callId: 'call-tools',
          name: 'bash',
          input: { command: 'pwd' },
        },
      },
      {
        messageRole: 'event',
        data: {
          type: 'tool-result',
          id: expect.stringMatching(/:tool-result:/u),
          callId: 'call-tools',
          output: '/repo\\n',
        },
      },
    ]);
  });

  it('continues inside a bounded server page when the byte budget stops before older items', async () => {
    const boundedPage = {
      items: [
        {
          info: { id: 'msg-older', role: 'user', time: { created: 1 } },
          parts: [{ type: 'text', text: 'older' }],
        },
        {
          info: { id: 'msg-newer', role: 'assistant', time: { created: 2, completed: 2 } },
          parts: [{ type: 'text', text: 'newer' }],
        },
      ],
      nextCursor: null,
    };
    sessionMessagesList
      .mockResolvedValueOnce(boundedPage)
      .mockResolvedValueOnce({
        items: [boundedPage.items[1]],
        nextCursor: 'after-newer',
      })
      .mockResolvedValueOnce({
        items: [boundedPage.items[0]],
        nextCursor: null,
      });

    const first = await pageOpenCodeTranscript({
      source: { kind: 'opencodeServer', baseUrl: 'http://127.0.0.1:4099' },
      dialect: 'v1',
      providerSessionId: 'sess-1',
      direction: 'older',
      maxBytes: 1,
      maxItems: 2,
    });
    expect(first.items.map((item) => item.id)).toEqual(['opencode:sess-1:msg-newer']);
    expect(first.nextCursor).toEqual(expect.any(String));
    expect(first.hasMore).toBe(true);
    expect(sessionMessagesList).toHaveBeenNthCalledWith(2, expect.objectContaining({
      limit: 1,
      sessionId: 'sess-1',
    }));

    const second = await pageOpenCodeTranscript({
      source: { kind: 'opencodeServer', baseUrl: 'http://127.0.0.1:4099' },
      dialect: 'v1',
      providerSessionId: 'sess-1',
      direction: 'older',
      cursor: first.nextCursor ?? undefined,
      maxBytes: 100_000,
      maxItems: 2,
    });
    expect(second.items.map((item) => item.id)).toEqual(['opencode:sess-1:msg-older']);
    expect(second.nextCursor).toBeNull();
    expect(sessionMessagesList).toHaveBeenNthCalledWith(3, expect.objectContaining({
      before: 'after-newer',
      limit: 2,
      sessionId: 'sess-1',
    }));
  });

  it('serves one semantic item per page inside one message with maxItems=1 and continues without loss', async () => {
    const toolsMessage = {
      info: { id: 'msg-tools', role: 'assistant', time: { created: 2, completed: 2 } },
      parts: [
        { type: 'text', text: 'hello' },
        {
          id: 'part-tools',
          type: 'tool',
          sessionID: 'sess-1',
          messageID: 'msg-tools',
          callID: 'call-tools',
          tool: 'bash',
          state: {
            status: 'completed',
            input: { command: 'pwd' },
            output: '/repo\\n',
          },
        },
      ],
    };
    const olderMessage = {
      info: { id: 'msg-older', role: 'user', time: { created: 1 } },
      parts: [{ type: 'text', text: 'older' }],
    };
    sessionMessagesList
      .mockResolvedValueOnce({ items: [toolsMessage], nextCursor: 'before-tools' })
      .mockResolvedValueOnce({ items: [toolsMessage], nextCursor: 'before-tools' })
      .mockResolvedValueOnce({ items: [toolsMessage], nextCursor: 'before-tools' })
      .mockResolvedValueOnce({ items: [olderMessage], nextCursor: null });

    const page = (cursor?: string) => pageOpenCodeTranscript({
      source: { kind: 'opencodeServer', baseUrl: 'http://127.0.0.1:4099' },
      dialect: 'v1',
      providerSessionId: 'sess-1',
      direction: 'older',
      ...(cursor ? { cursor } : {}),
      maxBytes: 100_000,
      maxItems: 1,
    });

    const first = await page();
    expect(first.items.map((item) => item.id)).toEqual([
      'opencode:sess-1:msg-tools:tool-result:call-tools',
    ]);
    expect(first.hasMore).toBe(true);
    expect(first.nextCursor).toEqual(expect.any(String));

    const second = await page(first.nextCursor ?? undefined);
    expect(second.items.map((item) => item.id)).toEqual([
      'opencode:sess-1:msg-tools:tool-call:call-tools',
    ]);
    expect(second.hasMore).toBe(true);

    const third = await page(second.nextCursor ?? undefined);
    expect(third.items.map((item) => item.id)).toEqual(['opencode:sess-1:msg-tools']);
    expect(third.hasMore).toBe(true);

    const fourth = await page(third.nextCursor ?? undefined);
    expect(fourth.items.map((item) => item.id)).toEqual(['opencode:sess-1:msg-older']);
    expect(fourth.hasMore).toBe(false);
    expect(fourth.nextCursor).toBeNull();
  });

  it('fences a backward-page continuation when OpenCode replaces the same session id', async () => {
    sessionGet
      .mockResolvedValueOnce({
        id: 'sess-1',
        time: { created: 100, updated: 100 },
      })
      .mockResolvedValueOnce({
        id: 'sess-1',
        time: { created: 100, updated: 101 },
      })
      .mockResolvedValueOnce({
        id: 'sess-1',
        time: { created: 200, updated: 200 },
      });
    sessionMessagesList
      .mockResolvedValueOnce({
        items: [{
          info: { id: 'msg-newer', role: 'assistant', time: { created: 2, completed: 2 } },
          parts: [{ type: 'text', text: 'newer source generation' }],
        }],
        nextCursor: 'official-before-cursor',
      })
      .mockResolvedValueOnce({
        items: [{
          info: { id: 'msg-replacement', role: 'user', time: { created: 1 } },
          parts: [{ type: 'text', text: 'replacement source generation' }],
        }],
        nextCursor: null,
      });

    const first = await pageOpenCodeTranscript({
      source: { kind: 'opencodeServer', baseUrl: 'http://127.0.0.1:4099' },
      dialect: 'v1',
      providerSessionId: 'sess-1',
      direction: 'older',
      maxBytes: 100_000,
      maxItems: 1,
    });
    expect(first.nextCursor).toEqual(expect.any(String));

    const replacement = await pageOpenCodeTranscript({
      source: { kind: 'opencodeServer', baseUrl: 'http://127.0.0.1:4099' },
      dialect: 'v1',
      providerSessionId: 'sess-1',
      direction: 'older',
      cursor: first.nextCursor ?? undefined,
      maxBytes: 100_000,
      maxItems: 1,
    });

    expect(replacement).toEqual({
      items: [],
      nextCursor: null,
      tailCursor: null,
      hasMore: false,
      truncated: true,
    });
    expect(sessionMessagesList).toHaveBeenCalledTimes(1);
  });

  it('applies zero page items when the source generation changes during the read', async () => {
    sessionGet
      .mockResolvedValueOnce({
        id: 'sess-1',
        time: { created: 100, updated: 100 },
      })
      .mockResolvedValueOnce({
        id: 'sess-1',
        time: { created: 200, updated: 200 },
      });
    sessionMessagesList.mockResolvedValueOnce({
      items: [{
        info: { id: 'msg-untrusted', role: 'assistant', time: { created: 2, completed: 2 } },
        parts: [{ type: 'text', text: 'must not escape the changed generation' }],
      }],
      nextCursor: null,
    });

    await expect(pageOpenCodeTranscript({
      source: { kind: 'opencodeServer', baseUrl: 'http://127.0.0.1:4099' },
      dialect: 'v1',
      providerSessionId: 'sess-1',
      direction: 'older',
      maxBytes: 100_000,
      maxItems: 1,
    })).resolves.toEqual({
      items: [],
      nextCursor: null,
      tailCursor: null,
      hasMore: false,
      truncated: true,
    });
  });

  it('rejects an unbound vendor cursor before reading the source', async () => {
    await expect(pageOpenCodeTranscript({
      source: { kind: 'opencodeServer', baseUrl: 'http://127.0.0.1:4099' },
      dialect: 'v1',
      providerSessionId: 'sess-1',
      direction: 'older',
      cursor: 'official-before-cursor',
      maxBytes: 100_000,
      maxItems: 1,
    })).resolves.toEqual({
      items: [],
      nextCursor: null,
      tailCursor: null,
      hasMore: false,
      truncated: true,
    });
    expect(sessionGet).not.toHaveBeenCalled();
    expect(sessionMessagesList).not.toHaveBeenCalled();
  });
});
