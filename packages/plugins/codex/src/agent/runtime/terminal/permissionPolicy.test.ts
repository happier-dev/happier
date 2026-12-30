import { describe, expect, it } from 'vitest';

import { resolveCodexTerminalPermissionPolicy } from './permissionPolicy.js';

describe('Codex terminal permission policy', () => {
  it.each([
    ['default', 'untrusted', 'user'], ['safe-yolo', 'on-request', 'auto_review'],
    ['yolo', 'never', undefined], ['read-only', 'untrusted', 'user'],
  ] as const)('disables the sandbox independently of %s approvals', (mode, approvalPolicy, approvalsReviewer) => {
    expect(resolveCodexTerminalPermissionPolicy(mode, undefined, undefined, 'off')).toEqual({
      approvalPolicy, sandbox: 'danger-full-access', ...(approvalsReviewer ? { approvalsReviewer } : {}),
    });
  });

  it('retains the admitted write and tool ceilings when the sandbox preference is off', () => {
    expect(resolveCodexTerminalPermissionPolicy('yolo', 'deny', undefined, 'off')).toEqual({
      approvalPolicy: 'never', sandbox: 'read-only',
    });
    expect(resolveCodexTerminalPermissionPolicy('yolo', undefined, 'deny', 'off')).toEqual({
      approvalPolicy: 'never', sandbox: 'read-only',
    });
    expect(resolveCodexTerminalPermissionPolicy('safe-yolo', 'deny', undefined, 'off')).toEqual({
      approvalPolicy: 'never', sandbox: 'read-only', approvalsReviewer: 'auto_review',
    });
  });

  it('enables the sandbox without changing hands-off approvals', () => {
    expect(resolveCodexTerminalPermissionPolicy('yolo', undefined, undefined, 'on')).toEqual({
      approvalPolicy: 'never', sandbox: 'workspace-write',
    });
  });
  it('keeps native write and escalation tools unavailable under an exclusive tool recipe', () => {
    expect(resolveCodexTerminalPermissionPolicy('yolo', undefined, 'deny')).toEqual({
      approvalPolicy: 'never', sandbox: 'read-only',
    });
  });
  it('keeps Happier coordination available with a read-only native sandbox under hands-off YOLO', () => {
    expect(resolveCodexTerminalPermissionPolicy('yolo', 'deny')).toEqual({
      approvalPolicy: 'never', sandbox: 'read-only',
    });
  });

  it.each([
    {
      mode: 'read_only',
      expected: { approvalPolicy: 'never', sandbox: 'read-only', approvalsReviewer: 'user' },
    },
    {
      mode: 'no_tools',
      expected: { approvalPolicy: 'never', sandbox: 'read-only', approvalsReviewer: 'user' },
    },
    {
      mode: 'workspace_write',
      expected: { approvalPolicy: 'on-request', sandbox: 'workspace-write', approvalsReviewer: 'auto_review' },
    },
  ])('accepts public protocol permission alias $mode', ({ mode, expected }) => {
    expect(resolveCodexTerminalPermissionPolicy(mode)).toEqual(expected);
  });

  it('maps safe-yolo to prompting workspace-write permissions', () => {
    expect(resolveCodexTerminalPermissionPolicy('safe-yolo')).toEqual({
      approvalPolicy: 'on-request',
      sandbox: 'workspace-write',
      approvalsReviewer: 'auto_review',
    });
  });

  it('keeps yolo as full auto-approval with no sandbox', () => {
    expect(resolveCodexTerminalPermissionPolicy('yolo')).toEqual({
      approvalPolicy: 'never',
      sandbox: 'danger-full-access',
    });
  });
});
