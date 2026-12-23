import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { AgentSessionSendRequest } from '@happier-dev/plugin-sdk/agents/runtime';
import { describe, expect, it, vi } from 'vitest';

import { describeEngine } from './engineContract';
import { openSession, startRun } from './host';
import { withOpenCodeEngine } from './opencode';
import type { SimulatedEngine } from './types';

describeEngine('OpenCode', withOpenCodeEngine);

const COMPLETED = { status: 'completed', reason: '' };
const PICTURE = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

/** The same engine, whose message `text` brings an uploaded picture: `send` of the conversation takes only text. */
async function withPicture(engine: SimulatedEngine, text: string): Promise<SimulatedEngine> {
  const path = '.happier/uploads/messages/input/picture.png';
  await mkdir(dirname(join(engine.cwd, path)), { recursive: true });
  await writeFile(join(engine.cwd, path), PICTURE);
  const image = { id: 'picture', kind: 'localImage', path, mimeType: 'image/png', sizeBytes: PICTURE.byteLength,
    sha256: createHash('sha256').update(PICTURE).digest('hex'), provenance: { kind: 'sessionAttachmentUpload' } };
  const attach = <T extends AgentSessionSendRequest>(request: T): T => request.input.text.includes(text)
    ? { ...request, input: { ...request.input, structuredInput: { v: 1, imageInputs: [image] } } } : request;
  const sessions = engine.runtime.sessions!;
  const runs = sessions.executionRunContextV1!;
  return { ...engine, runtime: { ...engine.runtime, sessions: { ...sessions,
    open: async (...input) => {
      const session = await sessions.open(...input);
      return { ...session, send: (request, options) => session.send(attach(request), options) };
    },
    executionRunContextV1: { ...runs, openConversation: async (...input) => {
      const run = await runs.openConversation(...input);
      return { ...run, send: (request, options) => run.send(attach(request), options) };
    } },
  } } };
}

describe.each([['Session', openSession], ['background Run', startRun]] as const)('OpenCode as a %s', (surface, start) => {
  it('keeps the next message running when the end of the stopped turn is reported late', () => withOpenCodeEngine(async engine => {
    const { vendor } = engine;
    const conversation = await start(engine, 'First message');
    try {
      await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1), { timeout: 5_000 });
      await vendor.say('Half an answer');
      vendor.holdStopEvents();
      await conversation.stop();
      expect(await conversation.outcome()).toEqual({ ...COMPLETED, status: 'cancelled' });
      await conversation.send('Second message');
      await vi.waitFor(() => expect(vendor.prompts).toHaveLength(2));
      vendor.releaseStopEvents();
      await vendor.say('The second answer');
      await vendor.finishTurn();
      expect(await conversation.outcome()).toEqual(COMPLETED);
      expect(conversation.shown()).toContain('The second answer');
      expect(vendor.stops).toBe(1);
    } finally {
      await conversation.dispose();
    }
  }));

  for (const by of ['server', 'model'] as const) {
    // N20: the Session keeps waiting for the turn the server never started, so every later message stays in its queue.
    const openFault = surface === 'Session' && by === 'server';
    (openFault ? it.fails : it)(`takes plain messages after the ${by} refused one with a picture${openFault ? ' [open fault N20]' : ''}`, () => withOpenCodeEngine(async engine => {
      const { vendor } = engine;
      const conversation = await start(await withPicture(engine, 'Look at this'), 'First message');
      try {
        await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1), { timeout: 5_000 });
        await vendor.finishTurn();
        expect(await conversation.outcome()).toEqual(COMPLETED);
        vendor.refuseFiles(by);
        await conversation.send('Look at this').catch(() => undefined);
        expect((await conversation.outcome()).status).toBe('failed');
        expect(vendor.refusedFiles).toBe(1);
        await conversation.send('Without a picture');
        await vi.waitFor(() => expect(vendor.prompts.at(-1)!.text).toContain('Without a picture'), { timeout: 5_000 });
        await vendor.say('Works again');
        await vendor.finishTurn();
        expect(await conversation.outcome()).toEqual(COMPLETED);
        expect(conversation.shown()).toContain('Works again');
        expect(vendor.prompts.at(-1)!.conversation).toBe(vendor.prompts[0]!.conversation);
      } finally {
        await conversation.dispose();
      }
    }));
  }
});
