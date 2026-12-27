import { describe, expect, it } from 'vitest';

import { normalizeOpenCodeV2Message } from '../../../runtime/server/openCodeV2Wire.js';
import { createOpenCodeTranscriptProjectionMapper } from '../../../runtime/server/transcript/indexedTranscript.js';
import {
  mapOpenCodeMessageToExternalSessionItems,
  projectOpenCodeExternalSessionMessage,
  projectOpenCodeExternalSessionMessageForContentSearch,
} from './messages.js';

function mapOpenCodeMessageToExternalSessionItem(message: unknown, providerSessionId: string) {
  return mapOpenCodeMessageToExternalSessionItems(message, providerSessionId).at(0) ?? null;
}

describe('OpenCode external-session transcript messages', () => {
  it('maps current OpenCode server message info envelopes', () => {
    const user = mapOpenCodeMessageToExternalSessionItem({
      info: {
        id: 'msg-user',
        role: 'user',
        sessionID: 'sess-1',
        time: { created: 1_779_095_233_468 },
        model: { providerID: 'openai', modelID: 'gpt-5.4' },
      },
      parts: [{ type: 'text', text: 'hello from user', id: 'prt-user', sessionID: 'sess-1', messageID: 'msg-user' }],
    }, 'sess-1');
    const assistant = mapOpenCodeMessageToExternalSessionItem({
      info: {
        id: 'msg-assistant',
        parentID: 'msg-user',
        role: 'assistant',
        sessionID: 'sess-1',
        time: { created: 1_779_095_233_767, completed: 1_779_095_235_639 },
        providerID: 'openai',
        modelID: 'gpt-5.4',
      },
      parts: [{ type: 'text', text: 'hello from assistant', id: 'prt-assistant', sessionID: 'sess-1', messageID: 'msg-assistant' }],
    }, 'sess-1');

    expect(user).toMatchObject({
      id: 'opencode:sess-1:msg-user',
      localId: 'opencode:sess-1:msg-user',
      createdAtMs: 1_779_095_233_468,
      raw: {
        role: 'user',
        content: { type: 'text', text: 'hello from user' },
      },
    });
    // The server's external message DTO has a stable native id, but does not
    // carry the owned-runtime correlation needed to distinguish a terminal
    // user row from a Happier prompt echo.
    expect(user).not.toHaveProperty('userProjection');
    expect(assistant).toMatchObject({
      id: 'opencode:sess-1:msg-assistant',
      localId: 'opencode:sess-1:msg-assistant',
      createdAtMs: 1_779_095_233_767,
      raw: {
        role: 'agent',
        content: { type: 'acp', agentId: 'opencode', data: { type: 'message', message: 'hello from assistant' } },
      },
    });
  });

  it('imports the picture in a native OpenCode v2 export and names files it cannot import', () => {
    const nativeUserMessage = {
      "id": "msg_2b6820eca001RslwIC32hHJNzE",
      "type": "user",
      "time": {
        "created": 1798358307009
      },
      "text": "BR-P5-PICTURE-PROMPT",
      "files": [
        {
          "data": "iVBORw0KGgoAAAANSUhEUgAAAGAAAABACAIAAABqVuVZAAABT0lEQVR4nO3asQkDQQxEUfXixO26Axfm2HU4P/ZutJz5aGBA8eOjeOr7emzd8/3ZOne/rOsBf+NBA+sBv/ugmfWA33rQ2HrA1w+aXA/44kHD6wH/6kHz6wH/9EEW9YC/fpBLPeAvHmRUD/jHB3nVA35Z1wN+WdcDflnXA35Z1wN+WdcD/t6DptUD/saDBtYDfvdBM+sBv/WgsfWArx80uR7wxYOG1wP+1YPm1wP+6YMs6gF//SCXesBfPMioHvCPD/KqB/yyrgf8sq4H/LKuB/yyrgf8vfnLtHrAzz5I+NkHCT/7IOFnHyT87IOEn32Q8LMPEn72QcLPPkj42QdlH3TPzz6o/SDHesDPPqjxIN96wM8+6K8PmlYP+NkHCT/7IOFnHyT87IOEn32Q8LMPEn72QcLPPkj42QdlH3TPzz6o/SDHesDPPqjxIN96wP8BW3DqOyjfM4EAAAAASUVORK5CYII=",
          "mime": "image/png",
          "source": {
            "type": "inline"
          },
          "name": "BR-P5-PROBE.png"
        }
      ]
    };
    const providerSessionId = 'ses_d497df150ffe7YwoI7QkST9I9O';
    const message = normalizeOpenCodeV2Message({
      raw: {
        ...nativeUserMessage,
        files: [
          ...nativeUserMessage.files,
          { mime: 'application/pdf', name: 'notes.pdf', data: 'JVBERi0=', source: { type: 'inline' } },
        ],
      },
      sessionId: providerSessionId,
      precedingUserMessageId: null,
    });

    const text = 'BR-P5-PICTURE-PROMPT\n\nFile not imported: notes.pdf';
    const id = `opencode:${providerSessionId}:${nativeUserMessage.id}`;
    expect(projectOpenCodeExternalSessionMessage(message, providerSessionId)).toMatchObject({
      disposition: 'mapped',
      items: [{
        id,
        raw: {
          role: 'user',
          content: { type: 'text', text },
          media: [{ type: 'image', mimeType: 'image/png', data: nativeUserMessage.files[0]!.data }],
        },
      }],
    });
    expect(projectOpenCodeExternalSessionMessageForContentSearch(message, providerSessionId)).toEqual({
      disposition: 'mapped',
      items: [{ id, text }],
    });

    const pictureOnly = normalizeOpenCodeV2Message({
      raw: { ...nativeUserMessage, text: '' },
      sessionId: providerSessionId,
      precedingUserMessageId: null,
    });
    expect(projectOpenCodeExternalSessionMessage(pictureOnly, providerSessionId)).toMatchObject({
      disposition: 'mapped',
      items: [{
        id,
        raw: { media: [{ type: 'image', mimeType: 'image/png', data: nativeUserMessage.files[0]!.data }] },
      }],
    });
  });

  it('uses the shared OpenCode projection leaf to filter internal messages and project visible text', () => {
    expect(mapOpenCodeMessageToExternalSessionItem({
      info: {
        id: 'msg-compaction',
        role: 'assistant',
        summary: true,
        time: { created: 10 },
      },
      parts: [{ type: 'text', text: 'hidden summary' }],
    }, 'sess-1')).toBeNull();

    expect(mapOpenCodeMessageToExternalSessionItem({
      info: {
        id: 'msg-agent',
        role: 'assistant',
        time: { created: 20 },
      },
      parts: [
        { type: 'reasoning', text: 'hidden reasoning' },
        { type: 'text', text: ' visible answer ' },
      ],
    }, 'sess-1')).toMatchObject({
      id: 'opencode:sess-1:msg-agent',
      raw: {
        role: 'agent',
        content: {
          type: 'acp',
          agentId: 'opencode',
          data: { type: 'message', message: 'visible answer' },
        },
      },
    });
  });

  it('keeps reasoning hidden while faithfully projecting every supported tool call and result', () => {
    const items = mapOpenCodeMessageToExternalSessionItems({
      info: {
        id: 'msg-visible',
        role: 'assistant',
        time: { created: 1_779_095_233_468 },
      },
      parts: [
        { type: 'reasoning', text: 'hidden reasoning' },
        {
          id: 'part-read',
          type: 'tool',
          sessionID: 'sess-1',
          messageID: 'msg-visible',
          callID: 'call-read',
          tool: 'read',
          state: {
            status: 'completed',
            input: { path: 'README.md' },
            output: { text: 'contents' },
          },
        },
        {
          id: 'part-bash',
          type: 'tool',
          sessionID: 'sess-1',
          messageID: 'msg-visible',
          callID: 'call-bash',
          tool: 'bash',
          state: {
            status: 'error',
            input: { command: 'false' },
            output: 'command failed',
          },
        },
        { type: 'step', text: 'visible step' },
        { type: 'text', text: ' visible text' },
      ],
    }, 'sess-1');

    expect(items.map((item) => ({
      id: item.id,
      messageRole: item.messageRole,
      data: (item.raw.content as Readonly<{ data: unknown }>).data,
    }))).toEqual([
      {
        id: 'opencode:sess-1:msg-visible',
        messageRole: 'agent',
        data: { type: 'message', message: 'visible step\n\n visible text' },
      },
      {
        id: expect.stringMatching(/:tool-call:/u),
        messageRole: 'event',
        data: {
          type: 'tool-call',
          id: expect.stringMatching(/:tool-call:/u),
          callId: 'call-read',
          name: 'read',
          input: { path: 'README.md' },
        },
      },
      {
        id: expect.stringMatching(/:tool-result:/u),
        messageRole: 'event',
        data: {
          type: 'tool-result',
          id: expect.stringMatching(/:tool-result:/u),
          callId: 'call-read',
          output: { text: 'contents' },
        },
      },
      {
        id: expect.stringMatching(/:tool-call:/u),
        messageRole: 'event',
        data: {
          type: 'tool-call',
          id: expect.stringMatching(/:tool-call:/u),
          callId: 'call-bash',
          name: 'bash',
          input: { command: 'false' },
        },
      },
      {
        id: expect.stringMatching(/:tool-result:/u),
        messageRole: 'event',
        data: {
          type: 'tool-result',
          id: expect.stringMatching(/:tool-result:/u),
          callId: 'call-bash',
          output: 'command failed',
          isError: true,
        },
      },
    ]);
    expect(JSON.stringify(items)).not.toContain('hidden reasoning');

    expect(mapOpenCodeMessageToExternalSessionItem({
      info: {
        id: 'msg-system',
        role: 'system',
        time: { created: 1_779_095_233_468 },
      },
      parts: [{ type: 'text', text: 'system output' }],
    }, 'sess-1')).toBeNull();
  });

  it.each([
    { name: 'the step markers around an answer', extra: [{ type: 'step-start' }, { type: 'step-finish', reason: 'stop', cost: 0 }], disposition: 'mapped', text: 'the answer' },
    { name: 'an inaccessible picture', extra: [{ type: 'file', mime: 'image/png', filename: 'picture.png', url: 'file:///tmp/picture.png' }], disposition: 'mapped', text: 'the answer\n\nPicture not imported: picture.png' },
    { name: 'a part of a later OpenCode', extra: [{ type: 'part-of-a-later-version' }], disposition: 'unsupported', text: 'the answer' },
  ])('keeps the text of a message with $name', ({ extra, disposition, text }) => {
    const message = {
      info: { id: 'msg-text', role: 'assistant', time: { created: 20 } },
      parts: [...extra, { type: 'text', text: 'the answer' }],
    };
    expect(projectOpenCodeExternalSessionMessage(message, 'sess-1')).toMatchObject({
      disposition, items: [{ raw: { content: { data: { message: text } } } }],
    });
    expect(projectOpenCodeExternalSessionMessageForContentSearch(message, 'sess-1')).toMatchObject({
      disposition, items: [{ text }],
    });
  });

  it('keeps a nonterminal tool as a call until its source result exists', () => {
    const items = mapOpenCodeMessageToExternalSessionItems({
      info: { id: 'msg-running-tool', role: 'assistant', time: { created: 20 } },
      parts: [{
        type: 'tool',
        sessionID: 'sess-1',
        messageID: 'msg-running-tool',
        callID: 'call-running',
        tool: 'bash',
        state: { status: 'running', input: { command: 'pwd' } },
      }],
    }, 'sess-1');

    expect(items.map((item) => (item.raw.content as Readonly<{ data: unknown }>).data)).toEqual([
      {
        type: 'tool-call',
        id: expect.stringMatching(/:tool-call:/u),
        callId: 'call-running',
        name: 'bash',
        input: { command: 'pwd' },
      },
    ]);
  });

  it('projects a Happier filing receipt in the same envelope as the live tool result', () => {
    const operand = { actionId: 'session.folder.set', input: { sessionIds: ['session-last'], folderId: 'hotfixes' } };
    const output = JSON.stringify({
      results: [{ sessionId: 'session-last', ok: true, folderId: 'hotfixes', previousFolderId: null }],
    });
    const metadata = { truncated: false };
    const items = mapOpenCodeMessageToExternalSessionItems({
      info: { id: 'msg-file', role: 'assistant', time: { created: 20 } },
      parts: ['happier_action_execute', 'another_action_execute'].map((tool) => ({
        type: 'tool',
        sessionID: 'sess-1',
        messageID: 'msg-file',
        callID: tool,
        tool,
        state: { status: 'completed', input: operand, output, metadata },
      })),
    }, 'sess-1');

    expect(items.map((item) => item.raw.content)).toMatchObject([
      { data: { type: 'tool-call', name: 'happier_action_execute', input: operand } },
      { data: { type: 'tool-result', output: { content: [{ type: 'text', text: output }], metadata } } },
      { data: { type: 'tool-call', name: 'another_action_execute', input: operand } },
      { data: { type: 'tool-result', output: { output, metadata } } },
    ]);
  });

  it('omits transcript messages whose projected visible text is empty', () => {
    expect(mapOpenCodeMessageToExternalSessionItem({
      info: {
        id: 'msg-empty-content',
        role: 'assistant',
        time: { created: 1_779_095_233_468 },
      },
      content: '',
      parts: [{ type: 'text', text: 'fallback should not be skipped' }],
    }, 'sess-1')).toMatchObject({
      raw: {
        content: {
          data: { message: 'fallback should not be skipped' },
        },
      },
    });

    expect(mapOpenCodeMessageToExternalSessionItem({
      info: {
        id: 'msg-empty',
        role: 'assistant',
        time: { created: 1_779_095_233_468 },
      },
      parts: [{ type: 'reasoning', text: 'hidden only' }],
    }, 'sess-1')).toBeNull();
  });

  it('keeps plain external rows while allowing callers to suppress Happier-authored continuations', () => {
    const messages = [
      {
        info: { id: 'msg-user-external', role: 'user', time: { created: 10 } },
        parts: [{ type: 'text', text: 'external user' }],
      },
      {
        info: { id: 'msg-agent-external', role: 'assistant', time: { created: 20 } },
        parts: [{ type: 'text', text: 'external answer' }],
      },
      {
        info: { id: 'msg-user-happier', role: 'user', time: { created: 30 } },
        parts: [{ type: 'text', text: 'happier prompt' }],
      },
      {
        info: { id: 'msg-agent-late', role: 'assistant', time: { created: 40 } },
        parts: [{ type: 'text', text: 'late provider answer' }],
      },
    ];
    const mapper = createOpenCodeTranscriptProjectionMapper({
      messages,
      providerSessionId: 'sess-1',
      options: {
        isHappierAuthoredProviderUserMessageId: (messageId) => messageId === 'msg-user-happier',
      },
    });

    expect(messages.map((message, index) => mapper(message, index)?.id ?? null)).toEqual([
      'opencode:sess-1:msg-user-external',
      'opencode:sess-1:msg-agent-external',
      null,
      null,
    ]);
    expect(messages.map((message) => mapOpenCodeMessageToExternalSessionItem(message, 'sess-1')?.id ?? null)).toEqual([
      'opencode:sess-1:msg-user-external',
      'opencode:sess-1:msg-agent-external',
      'opencode:sess-1:msg-user-happier',
      'opencode:sess-1:msg-agent-late',
    ]);
  });
});
