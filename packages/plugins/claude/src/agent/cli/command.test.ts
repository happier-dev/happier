import { describe, expect, it } from 'vitest';

import {
  claudeCliSessionCommandConfig,
  resolveClaudeCliSessionOptions,
} from './command.js';

describe('Claude CLI session command', () => {
  it('declares Claude-owned session command parsing options', () => {
    expect(claudeCliSessionCommandConfig).toEqual({
      sessionRuntimeId: 'claude',
      accountSettingsAgentId: 'claude',
      implicitResumeDelegation: {
        resumeFlags: ['--resume', '-r'],
      },
      directoryFlags: ['-C', '--cd'],
      forwardModelFlag: true,
      yoloAgentArgs: ['--dangerously-skip-permissions'],
      versionFlags: ['-v', '--version'],
    });
  });

  it('maps the starting mode and folder, and refuses an unknown mode', () => {
    expect(resolveClaudeCliSessionOptions({ parsed: { startingMode: 'local', directory: '/workspace' } }))
      .toEqual({ ok: true, options: { startingMode: 'terminal', directory: '/workspace' } });
    expect(resolveClaudeCliSessionOptions({ parsed: { startingMode: 'nope' } })).toMatchObject({ ok: false });
  });
});
