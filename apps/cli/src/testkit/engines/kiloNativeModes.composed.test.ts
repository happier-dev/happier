import { expect, it } from 'vitest';

import { withRecordedKiloEngine } from './acp';
import { openSession } from './host';
import native from './recordings/kilo-native-modes.json';

it.each([
  ['plan', 'start in mode'],
  ['plan', 'switch from Code'],
  ['ask', 'start in mode'],
  ['ask', 'switch from Code'],
] as const)('uses native Default rules in Kilo %s when you %s', async (mode, entry) => {
  const withKilo = withRecordedKiloEngine((env, activeMode, prompt) => {
    if (activeMode === 'code') return [{ stopReason: 'end_turn' }];
    const config = JSON.parse(env.KILO_CONFIG_CONTENT ?? '{}');
    const permission = JSON.parse(env.KILO_PERMISSION ?? '{}');
    if (activeMode !== mode || config.agent?.[activeMode]?.permission?.bash === 'deny' || permission.bash === 'deny') {
      return native.unavailable;
    }
    // Kilo 7.11.3's traces allow git log and refuse touch in both modes.
    return prompt.includes('touch made.txt') ? native[`${mode}Write`] : native[mode];
  });

  await withKilo(async engine => {
    const switching = entry === 'switch from Code';
    const session = await openSession({ ...engine, acpSessionModeId: switching ? 'code' : mode },
      switching ? 'Start in Code' : 'Read the Git history');
    try {
      if (switching) {
        expect(await session.outcome()).toMatchObject({ status: 'completed' });
        await session.chooseMode(mode);
        await session.send('Read the Git history');
      }
      expect(await session.outcome()).toMatchObject({ status: 'completed' });
      expect(session.shown()).toContain('hello-commit');

      await session.send('Try to run touch made.txt');
      expect(await session.outcome()).toMatchObject({ status: 'completed' });
      expect(session.shown()).toContain('The user has specified a rule which prevents you from using this specific tool call.');
      expect(session.shown()).not.toContain('Here are some of the relevant rules');
      expect(session.asked).toBe(0);
    } finally {
      await session.dispose();
    }
  });
});
