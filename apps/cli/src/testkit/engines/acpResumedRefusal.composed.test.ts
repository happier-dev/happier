import { expect, it, vi } from 'vitest';

import { withGeminiEngine } from './acp';
import { startRun } from './host';

it.each(['reopened', 'already open'] as const)('settles an input refused before a turn starts (%s Run)', state =>
  withGeminiEngine(async engine => {
    const { vendor } = engine;
    const run = await startRun(engine, 'First input');
    try {
      await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1), { timeout: 5_000 });
      if (state === 'reopened') {
        await vendor.replay!([{ id: '$prompt', result: { stopReason: 'refusal' } }]);
        expect(await run.outcome()).toMatchObject({ status: 'failed' });
        await run.waitForRunTerminal();
      } else {
        await vendor.say('First answer.');
        await vendor.finishTurn();
        expect(await run.outcome()).toMatchObject({ status: 'completed' });
      }

      const refusal = 'This message was not accepted. Change it, then send again.';
      const refused = await run.sendAppRun('Refused follow-up input', state === 'reopened' ? true : undefined, {
        structuredInput: { v: 1, imageInputs: [{
          id: 'screenshot', kind: 'localImage', path: '.happier/uploads/messages/follow-up/screenshot.png', mimeType: 'image/png',
        }] },
      });
      expect(refused).toMatchObject({
        ok: false, errorCode: 'browser_media_unavailable', error: expect.stringContaining(refusal),
      });
      expect(vendor.prompts).toHaveLength(1);
      if (state === 'reopened') {
        expect(run.readRun()).toMatchObject({
          status: 'failed', error: { code: 'browser_media_unavailable', message: expect.stringContaining(refusal) },
        });
        await run.waitForRunTerminal();
      } else {
        await vi.waitFor(() => expect(run.readRun()).toMatchObject({ status: 'running', turnInFlight: false }));
        expect(await run.sendAppRun('Next input')).toMatchObject({ ok: true });
        await vi.waitFor(() => expect(vendor.prompts[1]?.text).toContain('Next input'));
        await vendor.say('Next answer.');
        await vendor.finishTurn();
        expect(await run.outcome()).toMatchObject({ status: 'completed' });
      }
    } finally { await run.dispose(); }
  }));
