import { describe, expect, it } from 'vitest';

import { applyClaudeUnifiedTerminalLaunchIntent } from './launchIntent.js';

describe('applyClaudeUnifiedTerminalLaunchIntent', () => {
  it('preserves resume-shaped operands and the words after the option terminator', () => {
    expect(applyClaudeUnifiedTerminalLaunchIntent([
      '--system-prompt', '--resume', '--debug-file', '--continue', '--', '--fork-session',
    ], { kind: 'resume_native', providerSessionId: 'native-session' })).toEqual([
      '--system-prompt', '--resume', '--debug-file', '--continue', '--resume', 'native-session', '--', '--fork-session',
    ]);
  });

  it('replaces every conflicting continuation, session-id, and fork flag with one exact resume ID', () => {
    const args = applyClaudeUnifiedTerminalLaunchIntent([
      '--model', 'claude-opus-4-6',
      '--continue',
      '-c',
      '--resume', 'stale-long',
      '-r', 'stale-short',
      '--resume=stale-equals',
      '-r=stale-short-equals',
      '--session-id', 'stale-session',
      '--session-id=stale-session-equals',
      '--fork-session',
      '--fork-session=stale-fork',
      '--permission-mode', 'default',
    ], {
      kind: 'resume_native',
      providerSessionId: 'provider-session-exact',
    });

    expect(args).toEqual([
      '--model', 'claude-opus-4-6',
      '--permission-mode', 'default',
      '--resume', 'provider-session-exact',
    ]);
  });

  it('does not add a resume argument for a new session', () => {
    expect(applyClaudeUnifiedTerminalLaunchIntent([
      '--model', 'claude-sonnet-4-5',
      '--resume', 'stale-session',
      '--fork-session',
    ], {
      kind: 'new_session',
    })).toEqual(['--model', 'claude-sonnet-4-5']);
  });

  it('removes a required session-id value while leaving the flag after an optional resume intact', () => {
    expect(applyClaudeUnifiedTerminalLaunchIntent([
      '--session-id', '-stale-id',
      '--resume', '--permission-mode', 'default',
    ], {
      kind: 'resume_native',
      providerSessionId: 'provider-session-exact',
    })).toEqual(['--permission-mode', 'default', '--resume', 'provider-session-exact']);
  });
});
