import { describe, expect, it } from 'vitest';

import { permissionModeForExecutionRunPolicy } from './permissionModeForExecutionRunPolicy';

describe('permissionModeForExecutionRunPolicy', () => {
  it('maps execution-run policies to PermissionMode', () => {
    expect(permissionModeForExecutionRunPolicy('read_only')).toBe('read-only');
    expect(permissionModeForExecutionRunPolicy('no_tools')).toBe('read-only');
    expect(permissionModeForExecutionRunPolicy('workspace_write')).toBe('safe-yolo');
    expect(permissionModeForExecutionRunPolicy('full_access')).toBe('yolo');
    expect(permissionModeForExecutionRunPolicy('full-access')).toBe('yolo');
  });

  it('passes through canonical PermissionMode tokens', () => {
    expect(permissionModeForExecutionRunPolicy('read-only')).toBe('read-only');
    expect(permissionModeForExecutionRunPolicy('safe-yolo')).toBe('safe-yolo');
    expect(permissionModeForExecutionRunPolicy('yolo')).toBe('yolo');
    expect(permissionModeForExecutionRunPolicy('default')).toBe('default');
    expect(permissionModeForExecutionRunPolicy('acceptEdits')).toBe('acceptEdits');
    expect(permissionModeForExecutionRunPolicy('bypassPermissions')).toBe('bypassPermissions');
  });

  it('falls back to default for unknown values', () => {
    expect(permissionModeForExecutionRunPolicy('')).toBe('default');
    expect(permissionModeForExecutionRunPolicy('not-a-mode')).toBe('default');
  });
});
