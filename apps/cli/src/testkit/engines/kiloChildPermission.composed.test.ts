import { describe, expect, it } from 'vitest';

import { withRecordedKiloEngine } from './acp';
import { openSession, startRun } from './host';
import recording from './recordings/kilo-child-permission.json';

const withKilo = withRecordedKiloEngine(env => {
  const config = JSON.parse(env.KILO_CONFIG_CONTENT ?? '{}');
  // Select the wire trace observed with the policy that reached the subprocess.
  return config.experimental?.primary_tools?.includes('bash') ? recording['child-deny'] : recording.baseline;
});

describe('Kilo child permission', () => {
  it.each([['Session', openSession], ['Run', startRun]] as const)(
    'reports the child shell refusal and finishes the %s after the parent task is approved',
    (_surface, open) => withKilo(async engine => {
      const conversation = await open(engine, recording.prompt);
      try {
        await conversation.answer('approved');
        expect(await conversation.outcome()).toEqual({ status: 'completed', reason: '' });
        expect(conversation.shown()).toContain('bash tool was not available');
        expect(conversation.asked).toBe(1);
        expect(conversation.openAsks).toBe(0);
      } finally {
        await conversation.dispose();
      }
    }),
  );
});
