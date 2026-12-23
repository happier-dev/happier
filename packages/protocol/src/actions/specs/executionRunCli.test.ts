import { buildBackendTargetKeyV2 } from '../../backends/targets/backendTargetRefV2.js';
import { describe, expect, it } from 'vitest';
import { ExecutionRunStartCliInputSchema, bindExecutionRunStartCliInput, readExecutionRunCliBackendTarget } from './executionRunCli.js';
import { ExecutionRunStartRequestSchema } from '../../execution/runs/startRequest.js';
import { readActionCliDerivedDefault } from '../actionCliProjection.js';
import { actionInputValidationFailure } from '../executor/actionInputValidation.js';

describe('friendly execution Run target', () => {
  it('keeps npm first-party Agents qualified instead of inferring bundled routing from their namespace', () => {
    const key = buildBackendTargetKeyV2({ kind: 'agent', identity: { pluginId: 'happier.asciinema', localId: 'assistant' } });
    expect(readExecutionRunCliBackendTarget(key)).toMatchObject({ backendId: 'happier.asciinema/assistant' });
    expect(readExecutionRunCliBackendTarget(buildBackendTargetKeyV2({ kind: 'agent',
      identity: { pluginId: 'happier.agent.claude', localId: 'claude' } })))
      .toMatchObject({ backendId: 'claude' });
  });

  it('binds an authored cwd without a Session as explicitly detached and preserves Session selection', () => {
    const detached = ExecutionRunStartCliInputSchema.parse({ cwd: '/repo', intent: 'scm_commit_message', agent: 'codex' });
    const detachedInput = bindExecutionRunStartCliInput(detached);
    expect(detachedInput).toMatchObject({ cwd: '/repo', intent: 'scm_commit_message' });
    expect(readActionCliDerivedDefault(detachedInput.sessionId)).toEqual({ value: null });
    const attached = ExecutionRunStartCliInputSchema.parse({ sessionId: 'session-tag', intent: 'delegate', agent: 'codex' });
    expect(bindExecutionRunStartCliInput(attached)).toMatchObject({ sessionId: 'session-tag', intent: 'delegate' });
    const explicit = ExecutionRunStartCliInputSchema.parse({ sessionId: null, cwd: '/repo', intent: 'delegate', agent: 'codex' });
    expect(bindExecutionRunStartCliInput(explicit)).toMatchObject({ sessionId: null, cwd: '/repo' });
    expect(bindExecutionRunStartCliInput({})).toEqual({});
  });

  it('says what to correct for several Agents or an unknown permission mode, without echoing the value', () => {
    const parsed = ExecutionRunStartCliInputSchema.safeParse({ intent: 'review', agent: 'claude,codex', permissionMode: 'secret-mode' });
    if (parsed.success) throw new Error('Expected a refusal');
    const failure = actionInputValidationFailure(parsed.error);
    expect(failure.details.issues).toEqual([
      expect.objectContaining({ path: ['agent'], message: 'Agent must identify one concrete execution target' }),
      expect.objectContaining({ path: ['permissionMode'], message: 'Invalid execution run permission mode' }),
    ]);
    expect(JSON.stringify(failure)).not.toMatch(/claude,codex|secret-mode/);
  });

  it('says a delegate Run needs instructions', () => {
    const parsed = ExecutionRunStartRequestSchema.safeParse({ intent: 'delegate', permissionMode: 'read_only',
      retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response',
      backendTarget: { kind: 'backend', backendId: 'claude', sourceKind: 'built_in' } });
    if (parsed.success) throw new Error('Expected a refusal');
    expect(actionInputValidationFailure(parsed.error).details.issues).toEqual([
      expect.objectContaining({ path: ['instructions'], message: 'Delegate and plan runs require non-empty instructions' }),
    ]);
  });

  it('rejects invalid cwd and unknown friendly fields', () => {
    for (const input of [
      { cwd: ' ', intent: 'delegate', agent: 'codex' },
      { cwd: 1, intent: 'delegate', agent: 'codex' },
      { cwd: '/repo', intent: 'delegate', agent: 'codex', unknown: true },
    ]) expect(ExecutionRunStartCliInputSchema.safeParse(input).success).toBe(false);
  });
});
