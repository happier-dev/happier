import { describe, expect, it } from 'vitest';

import {
  EXECUTION_RUN_ACTION_PERMISSION_INPUTS,
  EXECUTION_RUN_ACTION_PERMISSION_MODE_DESCRIPTION,
  ExecutionRunActionPermissionModeSchema,
  executionRunActionPermissionPolicyV1,
} from './executionRunActionPermissionMode.js';
import { describeApprovalActionFields } from './actionApprovalPresentation.js';
import { getActionSpec } from './actionSpecs.js';

describe('ExecutionRunActionPermissionModeSchema', () => {
  it('accepts preferred permission intent spellings and projects the retained execution-run wire tokens', () => {
    expect(EXECUTION_RUN_ACTION_PERMISSION_INPUTS).toEqual(['read_only', 'default', 'auto', 'yolo']);
    expect(ExecutionRunActionPermissionModeSchema.parse('read_only')).toBe('read_only');
    expect(ExecutionRunActionPermissionModeSchema.parse('auto')).toBe('workspace_write');
  });

  it('preserves retained wire tokens, accepts compatibility aliases, and rejects unsupported plan mode', () => {
    expect(ExecutionRunActionPermissionModeSchema.parse('no_tools')).toBe('no_tools');
    expect(ExecutionRunActionPermissionModeSchema.parse('read-only')).toBe('read_only');
    expect(ExecutionRunActionPermissionModeSchema.parse('workspace_write')).toBe('workspace_write');
    expect(ExecutionRunActionPermissionModeSchema.parse('safe-yolo')).toBe('workspace_write');
    expect(ExecutionRunActionPermissionModeSchema.parse('acceptEdits')).toBe('workspace_write');
    expect(ExecutionRunActionPermissionModeSchema.parse('bypassPermissions')).toBe('yolo');
    expect(ExecutionRunActionPermissionModeSchema.safeParse('plan').success).toBe(false);
    expect(ExecutionRunActionPermissionModeSchema.safeParse('surprise-me').success).toBe(false);
  });

  it('advertises the preferred public vocabulary independently of retained wire tokens', () => {
    expect(EXECUTION_RUN_ACTION_PERMISSION_MODE_DESCRIPTION).toContain('read_only | default | auto | yolo');
  });
});

describe('a Run start that only reads', () => {
  it.each(['review.start', 'subagents.plan.start'] as const)('declares the permission %s stores, offering only what its policy allows', (actionId) => {
    const field = getActionSpec(actionId).inputHints?.fields?.find(candidate => candidate.path === 'permissionMode');
    expect(field?.options?.map(option => ExecutionRunActionPermissionModeSchema.parse(option.value)))
      .toEqual(executionRunActionPermissionPolicyV1(actionId).allowed);
    // Declared, so the request that stored one reads it back.
    const row = (actionArgs: Record<string, unknown>) => describeApprovalActionFields({ actionId, actionArgs }).rows
      .find(candidate => candidate.path === 'permissionMode');
    const args = { backendTargetKeys: ['agent:codex'], reviewers: [{ kind: 'engine', engineId: 'codex' }], instructions: 'Look at it' };
    expect(row({ ...args, permissionMode: 'read_only' })).toMatchObject({ kind: 'value', value: 'Read only' });
    expect(row(args)).toBeUndefined();
  });
});
