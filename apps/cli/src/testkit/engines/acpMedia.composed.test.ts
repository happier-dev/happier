import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { SessionMediaMessageMetaV1Schema } from '@happier-dev/protocol/sessions/messages/sessionMediaV1';
import { createReducer, projectSidechainMessages, reducer } from '@happier-dev/session-core/reducer';
import { expect, it, vi } from 'vitest';

import { createOneBitGrayscalePng } from '@/testkit/media/pngFixtures';

import { withDroidEngine } from './acp';
import { createRunParentSession, openSession, startRun, type EngineConversation } from './host';

function readMessages(conversation: EngineConversation) {
  const { rows, agentState, sidechainId } = conversation.readAppTranscriptSources();
  const state = createReducer();
  const { messages } = reducer(state, rows, agentState, [], { mainHistoryStartLoaded: true });
  return sidechainId ? projectSidechainMessages(state, sidechainId) : messages;
}

function readMedia(conversation: EngineConversation) {
  return readMessages(conversation).flatMap(message => {
    const meta = SessionMediaMessageMetaV1Schema.safeParse(message.meta?.happier);
    return meta.success ? [{ message, images: meta.data.payload.media }] : [];
  });
}

it.each(['Session', 'Run'] as const)('shows a captioned ACP image and a tool image in a %s transcript', surface => withDroidEngine(async engine => {
  const { vendor } = engine;
  const session = surface === 'Session' ? await openSession(engine, 'Say hello') : undefined;
  const conversation = session ?? await startRun(engine, 'Say hello', { attached: createRunParentSession(engine) });
  let reopened: EngineConversation | undefined;
  const notify = (update: Record<string, unknown>) => vendor.acp!.notify('session/update', update);
  const prompt = (count: number) => vi.waitFor(() => expect(vendor.prompts).toHaveLength(count), { timeout: 5_000 });
  const finish = async () => {
    await vendor.finishTurn();
    expect(await conversation.outcome()).toMatchObject({ status: 'completed' });
  };
  const png = createOneBitGrayscalePng(1, 1);
  const image = { type: 'image', data: png.toString('base64'), mimeType: 'image/png' };
  const caption = 'The requested diagram';
  const captioned = { message: { kind: 'agent-text', text: caption }, images: [{ mediaKind: 'image', category: 'generated', origin: { source: 'acp-content' } }] };
  const toolImage = { images: [{ mediaKind: 'image', category: 'tool-artifact', origin: { source: 'mcp-content', toolCallId: 'diagram-tool' } }] };
  try {
    await prompt(1);
    await vendor.say('Hello from ACP');
    if (session) await vi.waitFor(() => expect(session.shown()).toContain('Hello from ACP'));
    await finish();
    expect(conversation.shown()).toContain('Hello from ACP');
    expect(readMedia(conversation)).toEqual([]);

    await conversation.send('Draw a diagram');
    await prompt(2);
    notify({ sessionUpdate: 'agent_message_chunk', content: { ...image, text: caption } });
    await vi.waitFor(() => expect(readMedia(conversation)).toMatchObject([captioned]), { timeout: 5_000 });
    await finish();

    await conversation.send('Fetch the tool diagram');
    await prompt(3);
    notify({ sessionUpdate: 'tool_call', toolCallId: 'diagram-tool', title: 'Fetch diagram', name: 'mcp__diagrams__fetch', kind: 'other', status: 'in_progress', rawInput: {} });
    const result = {
      sessionUpdate: 'tool_call_update', toolCallId: 'diagram-tool', status: 'completed',
      rawOutput: { content: [{ type: 'text', text: 'Tool returned a diagram' }, image] },
    };
    notify(result);
    notify(result);
    await finish();

    const assertTranscript = async (target: EngineConversation) => {
      const media = readMedia(target);
      expect(media).toMatchObject([captioned, toolImage]);
      expect(readMessages(target)).toContainEqual(expect.objectContaining({
        kind: 'tool-call', tool: expect.objectContaining({ result: expect.anything() }),
      }));
      for (const { images } of media) {
        expect(images).toHaveLength(1);
        const [descriptor] = images;
        if (!descriptor) throw new Error('Expected a stored image');
        expect(await readFile(join(engine.cwd, descriptor.path))).toEqual(png);
      }
    };
    await assertTranscript(conversation);
    if (session) {
      reopened = await session.reopen('Continue');
      await prompt(4);
      await assertTranscript(reopened);
      await vendor.finishTurn();
      expect(await reopened.outcome()).toMatchObject({ status: 'completed' });
    }
  } finally {
    await (reopened ?? conversation).dispose();
  }
}));
