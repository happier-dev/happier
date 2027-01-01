import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';

import { BACKGROUND_WAKES } from './backgroundWake';
import { startRun } from './host';

/** A Run without a parent Session is answered through its own permission call, as the App does it. */
it.each(BACKGROUND_WAKES.flatMap(row => (['approved', 'denied', 'stop', 'read-only'] as const).map(end => ({ ...row, end }))))('$agent, background Run: a question it asks after it went on by itself settles as $end', ({ withWake, end }) => withWake(async (engine, { wakeAndAsk }) => {
  const run = await startRun(engine, 'Launch a background command', {
    provedStarter: true, ...(end === 'read-only' ? { permissionMode: 'read_only' } : {}),
  });
  const marker = join(engine.cwd, 'made.txt');
  try {
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1), { timeout: 15_000 });
    let replied = false;
    const permission = await wakeAndAsk(run, () => writeFile(marker, 'made\n'));
    void permission.reply.then(() => { replied = true; }, () => { replied = true; });
    await vi.waitFor(() => expect(replied || run.openAsks > 0).toBe(true), { timeout: 5_000 });
    if (end === 'read-only') {
      expect(run.asked).toBe(0);
      expect(await permission.reply).toBe('refused');
    } else {
      expect(run.openAsks).toBe(1);
      const requestId = Object.keys(run.pendingAsks)[0]!;
      expect((await run.readAppRun()).run.attention).toMatchObject({ kind: 'permission_required', requestIds: [requestId] });
      if (end === 'stop') {
        expect(await run.stopAppRun()).toMatchObject({ ok: true });
        await vi.waitFor(() => expect(run.readRun()?.status).toBe('cancelled'), { timeout: 5_000 });
      } else {
        await run.answer(end);
        expect(await permission.reply).toBe(end === 'approved' ? 'allowed' : 'refused');
      }
      await vi.waitFor(() => expect(run.openAsks).toBe(0));
    }
    if (end === 'approved') await expect(readFile(marker, 'utf8')).resolves.toBe('made\n');
    else await expect(readFile(marker, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
  } finally {
    await run.dispose();
  }
}), 30_000);
