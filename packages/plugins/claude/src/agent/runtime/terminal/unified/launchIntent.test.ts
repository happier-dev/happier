import { describe, expect, it } from 'vitest';

import { createClaudeNativeLaunchArgs } from './launchIntent.js';

describe('Claude native launch options', () => {
  it('uses conversation selectors on the first launch and leaves them out of relaunches', () => {
    const argv = [
      '--model', 'claude-opus-4-6',
      '--continue', '--continue=other', '-c', '-c=other',
      '--resume', 'old', '-r', 'old', '--resume=old', '-r=old',
      '--session-id', '-stale-id', '--session-id=old',
      '--fork-session', '--fork-session=true', '--from-pr', '123', '--from-pr=123',
      '--permission-mode', 'default',
    ];
    const options = createClaudeNativeLaunchArgs(argv);
    expect(options.read(false)).toEqual(argv);
    options.consumeStartupSelectors();
    expect(() => options.read(false)).toThrow(expect.objectContaining({
      code: 'agent_startup_transport_failed',
      retryable: false,
    }));
    expect(options.read(true)).toEqual(['--model', 'claude-opus-4-6', '--permission-mode', 'default']);
  });

  it('filters competing selectors even on the first launch when the runtime owns an identity', () => {
    const options = createClaudeNativeLaunchArgs([
      '--system-prompt', '--resume', '--debug-file', '--continue',
      '--resume', '--fork-session', '--', '--session-id',
    ]);
    expect(options.read(true)).toEqual([
      '--system-prompt', '--resume', '--debug-file', '--continue', '--', '--session-id',
    ]);
  });
});
