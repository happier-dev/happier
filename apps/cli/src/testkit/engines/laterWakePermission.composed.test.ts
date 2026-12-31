import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { createProtectedFirstInputHomeHarness } from '@/testkit/backends/protectedFirstInputHome.composed.testkit';

import { BACKGROUND_WAKES } from './backgroundWake';
import { openSession } from './host';

const LAUNCH = 'Launch a background command';

describe.each(BACKGROUND_WAKES)('$agent goes on by itself after a background command and asks to write', ({ agent, withWake }) => {
  it.each(['approved', 'denied'] as const)('shows it to an owner who stopped a turn earlier: %s', answer => withWake(async (engine, { wakeAndAsk }) => {
    const session = await openSession({ ...engine, nativePendingPresentOwner: true }, null);
    const marker = join(engine.cwd, 'made.txt');
    try {
      await session.send('Answer first');
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
      await session.stop();
      expect(await session.outcome()).toMatchObject({ status: 'cancelled' });
      await session.send(LAUNCH);
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(2));
      const { reply } = await wakeAndAsk(session, () => writeFile(marker, 'made\n'));
      expect(await Promise.race([vi.waitFor(() => expect(session.openAsks).toBe(1)).then(() => 'asked'), reply])).toBe('asked');
      await expect(readFile(marker, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
      await session.answer(answer);
      expect(await reply).toBe(answer === 'approved' ? 'allowed' : 'refused');
      if (answer === 'approved') await expect(readFile(marker, 'utf8')).resolves.toBe('made\n');
      else await expect(readFile(marker, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
      await session.dispose();
    }
  }), 30_000);

  it.each(['read-only', 'stop'] as const)('does not write after an earlier Stop: %s', now => withWake(async (engine, { wakeAndAsk }) => {
    const session = await openSession({ ...engine, nativePendingPresentOwner: true }, null);
    const marker = join(engine.cwd, 'made.txt');
    try {
      await session.send('Answer first');
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
      await session.stop();
      expect(await session.outcome()).toMatchObject({ status: 'cancelled' });
      await session.send(LAUNCH, now === 'read-only' ? 'read-only' : undefined);
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(2));
      const { reply } = await wakeAndAsk(session, () => writeFile(marker, 'made\n'));
      if (now === 'read-only') {
        expect(await reply).toBe('refused');
        expect(session.asked).toBe(0);
      } else {
        void reply.catch(() => undefined);
        await vi.waitFor(() => expect(session.openAsks).toBe(1));
        await session.stop();
        await vi.waitFor(() => expect(session.openAsks).toBe(0));
      }
      await expect(readFile(marker, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
      await session.dispose();
    }
  }), 30_000);

  describe('with the Session’s messages in Home', () => {
    let home: Awaited<ReturnType<typeof createProtectedFirstInputHomeHarness>>;
    beforeAll(async () => { home = await createProtectedFirstInputHomeHarness(); }, 60_000);
    afterAll(async () => { await home?.close(); });

    it.each([
      { first: 'the owner', reopen: true, launcher: 'the owner', shown: true, answer: 'approved' },
      { first: 'the owner', reopen: true, launcher: 'the owner', shown: true, answer: 'denied' },
      { first: 'the owner, in Read only,', reopen: false, launcher: 'the owner', shown: true, answer: 'approved' },
      { first: 'the owner, in Read only,', reopen: false, launcher: 'the owner', shown: true, answer: 'denied' },
      { first: 'the owner, limited to reading,', reopen: false, launcher: 'the owner', shown: true, answer: 'approved' },
      // Kimi names the command behind its question: it counts as asked in the turn that launched it, whoever sent that.
      { first: 'another person', reopen: false, launcher: 'the owner', shown: agent === 'Kimi', answer: 'denied' },
      { first: 'another person', reopen: true, launcher: 'the owner', shown: agent === 'Kimi', answer: 'denied' },
      { first: 'the owner', reopen: false, launcher: 'another person', shown: agent === 'Kimi', answer: 'denied' },
    ])('$first wrote first, reopened: $reopen, $launcher launched it, shown: $shown, $answer', ({ first, reopen, launcher, shown, answer }) => withWake(async (engine, { wakeAndAsk }) => {
      const stored = await home.createSession('Answer first', {
        enqueueViaAccountHttp: true, enqueueImmediately: false,
        metadata: { path: engine.cwd, flavor: agent === 'OpenCode 2' ? 'opencode' : agent.toLowerCase() },
      });
      const marker = join(engine.cwd, 'made.txt');
      const asked = new Set<string>();
      const open = (metadata?: Parameters<typeof openSession>[2]) => openSession({ ...engine, onAgentState: state => {
        for (const id of Object.keys(state.requests ?? {})) asked.add(id);
      } }, null, metadata, undefined, stored);
      const readTurns = async () => (await stored.client.readSessionTurnsProjection())?.turns ?? [];
      const outcome = async (count: number) => {
        await vi.waitFor(async () => expect((await readTurns()).filter(turn => turn.status === 'completed')).toHaveLength(count), { timeout: 10_000 });
        return { status: 'completed' as const, reason: '' };
      };
      try {
        if (first === 'the owner, in Read only,') await stored.enqueueOwnerInput('Answer first', undefined, { permissionMode: 'read-only' });
        else if (first === 'the owner, limited to reading,') await stored.enqueueOwnerInput('Answer first', 'read-only');
        else if (first === 'the owner') await stored.enqueueOwnerInput('Answer first');
        else await stored.enqueueSharedInput('Answer first');
        let session = await open();
        try {
          await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1), { timeout: 5_000 });
          await engine.vendor.say('Done.');
          await engine.vendor.finishTurn();
          await outcome(1);
          if (reopen) {
            const metadata = session.readMetadata()!;
            await session.dispose();
            await stored.restartPublisher({ retireBeforeDispatch: true });
            session = await open(metadata);
          }
          if (launcher === 'the owner') await stored.enqueueOwnerInput(LAUNCH, undefined, { permissionMode: 'default' });
          else await stored.enqueueSharedInput(LAUNCH);
          await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(2), { timeout: 5_000 });
          const { reply } = await wakeAndAsk({
            outcome: () => outcome(2),
            get working() { return readTurns().then(turns => turns.some(turn => turn.status === 'in_progress')); },
          }, () => writeFile(marker, 'made\n'));
          expect(await Promise.race([vi.waitFor(() => expect(session.openAsks).toBe(1), { timeout: 5_000 }).then(() => 'asked'), reply]))
            .toBe(shown ? 'asked' : 'refused');
          expect(asked.size).toBe(shown ? 1 : 0);
          await expect(readFile(marker, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
          if (shown) await session.answer(answer as 'approved' | 'denied');
          expect(await reply).toBe(shown && answer === 'approved' ? 'allowed' : 'refused');
          if (shown && answer === 'approved') await expect(readFile(marker, 'utf8')).resolves.toBe('made\n');
          else await expect(readFile(marker, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
        } finally {
          await session.dispose();
        }
      } finally {
        await stored.close();
      }
    }), 60_000);
  });
});
