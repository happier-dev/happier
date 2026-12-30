import { describe, expect, it } from 'vitest';

import { getAgentSessionModeDescriptor, type AgentId } from '@happier-dev/agents';

import { captureConsoleText } from '@/testkit/logger/captureOutput';

import { applyDeprecatedSessionStartAliasesForAgent, parseSessionStartArgs } from './sessionStartArgs';

type ParseSessionStartArgsResult = ReturnType<typeof parseSessionStartArgs>;

function withProcessTrap<T>(fn: () => T): {
  value: T | null;
  error: unknown | null;
  stderr: string[];
} {
  const originalExit = process.exit;
  const output = captureConsoleText();

  try {
    process.exit = ((code?: number) => {
      throw new Error(`process.exit:${typeof code === 'number' ? code : 'unknown'}`);
    }) as typeof process.exit;
    return { value: fn(), error: null, stderr: output.lines };
  } catch (error) {
    return { value: null, error, stderr: output.lines };
  } finally {
    process.exit = originalExit;
    output.restore();
  }
}

function parseWithTrap(args: string[]): ParseSessionStartArgsResult {
  const trapped = withProcessTrap(() => parseSessionStartArgs(args));
  expect(trapped.error).toBeNull();
  if (trapped.error) {
    throw trapped.error;
  }
  return trapped.value as ParseSessionStartArgsResult;
}

describe('parseSessionStartArgs', () => {
  it('accepts permission mode aliases for read-only', () => {
    const parsed = parseWithTrap(['happier', '--permission-mode', 'readonly']);
    expect(parsed.permissionMode).toBe('read-only');
  });

  it('accepts permission mode aliases for yolo', () => {
    const parsed = parseWithTrap(['happier', '--permission-mode', 'full-access']);
    expect(parsed.permissionMode).toBe('yolo');
  });

  it('accepts bypass-permissions as bypassPermissions', () => {
    const parsed = parseWithTrap(['happier', '--permission-mode', 'bypass-permissions']);
    expect(parsed.permissionMode).toBe('yolo');
  });

  it('accepts accept-edits as acceptEdits', () => {
    const parsed = parseWithTrap(['happier', '--permission-mode', 'accept-edits']);
    expect(parsed.permissionMode).toBe('safe-yolo');
  });

  it('accepts ask as default', () => {
    const parsed = parseWithTrap(['happier', '--permission-mode', 'ask']);
    expect(parsed.permissionMode).toBe('default');
  });

  it('prints examples when an unknown --permission-mode value is provided', () => {
    const trapped = withProcessTrap(() => parseSessionStartArgs(['happier', '--permission-mode', 'nope']));
    expect(String(trapped.error)).toMatch(/process\.exit:1/);
    expect(trapped.stderr.join('\n')).toContain('Examples:');
  });

  it('parses --agent-mode as a raw ACP session mode id', () => {
    const parsed = parseWithTrap(['happier', '--agent-mode', 'plan']);
    expect(parsed.sessionModeId).toBe('plan');
  });

  it('parses --agent-mode-updated-at as unix ms', () => {
    const parsed = parseWithTrap(['happier', '--agent-mode', 'plan', '--agent-mode-updated-at', '123']);
    expect(parsed.sessionModeUpdatedAt).toBe(123);
  });

  it('parses --model as a raw model id', () => {
    const parsed = parseWithTrap(['happier', '--model', 'gpt-5-codex-high']);
    expect(parsed.modelId).toBe('gpt-5-codex-high');
  });

  it('parses --model-updated-at as unix ms', () => {
    const parsed = parseWithTrap(['happier', '--model', 'gpt-5-codex-high', '--model-updated-at', '123']);
    expect(parsed.modelUpdatedAt).toBe(123);
  });

  it('ignores obsolete child account settings version hints', () => {
    const parsed = parseWithTrap(['happier', '--account-settings-version-hint', '0']);
    expect(parsed).not.toHaveProperty('accountSettingsVersionHint');
  });

  const resolvePlan = (agentId: AgentId, args: string[] = [], start: Partial<Parameters<typeof applyDeprecatedSessionStartAliasesForAgent>[0]> = {}) => {
    const input = {
      ...parseSessionStartArgs(['happier', '--permission-mode', 'plan', ...args]),
      descriptor: getAgentSessionModeDescriptor(agentId),
      credentialProvenance: 'stored_session' as const,
      ...start,
    };
    return applyDeprecatedSessionStartAliasesForAgent(input);
  };

  it.each([
    ['opencode', 'plan'],
    ['kilo', 'plan'],
    ['claude', 'plan'],
    ['copilot', 'https://agentclientprotocol.com/protocol/session-modes#plan'],
  ] as const)('starts the owner in %s Plan using the Agent mode id', (agentId, modeId) => {
    expect(resolvePlan(agentId, ['--permission-mode-updated-at', '123'])).toMatchObject({
      sessionModeId: modeId,
      sessionModeUpdatedAt: 123,
      permissionMode: undefined,
      permissionModeUpdatedAt: undefined,
    });
  });

  it.each([
    ['Agent shell', { agentShell: true }],
    ['API token', { credentialProvenance: 'api_token' }],
    ['requester Session', { hasRequesterSessionCredentialScope: true }],
    ['daemon', { startedBy: 'daemon' }],
    ['resume', { resume: 'native-conversation' }],
    ['fork', { nativeFork: true }],
    ['existing Session', { existingSessionId: 'session' }],
    ['unknown credential provenance', { credentialProvenance: undefined }],
  ] as const)('preserves literal Plan for %s', (_label, start) => {
    expect(resolvePlan('claude', [], start)).toMatchObject({
      permissionMode: 'plan',
      sessionModeId: undefined,
    });
  });

  it('keeps the Plan permission limit when the owner chooses a different Agent mode', () => {
    expect(resolvePlan('claude', ['--agent-mode', 'build'])).toMatchObject({
      permissionMode: 'plan',
      sessionModeId: 'build',
    });
  });

  it('keeps literal Plan when the Agent has no Plan mode id', () => {
    expect(resolvePlan('claude', [], { descriptor: null })).toMatchObject({
      permissionMode: 'plan',
      sessionModeId: undefined,
    });
  });

  it('keeps the read-only permission selected by the owner', () => {
    expect(resolvePlan('claude', ['--permission-mode', 'read-only'])).toMatchObject({
      permissionMode: 'read-only',
      sessionModeId: undefined,
    });
  });
});
