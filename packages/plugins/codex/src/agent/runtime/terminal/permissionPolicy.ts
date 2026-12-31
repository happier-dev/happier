import { type RoleWorkspaceWritesV1 } from '@happier-dev/protocol/prompts/roles/roleWorkspaceWritesV1';
import { normalizeAcpPermissionIntent } from '@happier-dev/plugin-sdk/agents/runtime';

import type { CodexTerminalPermissionPolicy } from './invocation.js';

export type CodexTerminalPermissionMode =
  | 'default'
  | 'read-only'
  | 'safe-yolo'
  | 'yolo'
  | 'bypassPermissions'
  | 'acceptEdits'
  | 'plan';

export function resolveCodexTerminalPermissionPolicy(
  permissionMode: CodexTerminalPermissionMode | string,
  workspaceWrites?: RoleWorkspaceWritesV1,
  unlistedTools?: 'ask' | 'deny',
  nativeSandbox?: 'on' | 'off',
): CodexTerminalPermissionPolicy {
  const mode = normalizeAcpPermissionIntent(permissionMode);
  if (workspaceWrites === 'deny' || unlistedTools === 'deny') {
    const approvalsReviewer = mode === 'safe-yolo' ? 'auto_review' : 'user';
    return { approvalPolicy: 'never', sandbox: 'read-only', ...(mode === 'yolo' ? {} : { approvalsReviewer }) };
  }
  if (workspaceWrites === 'ask') {
    // The writable sandbox would let commands write without an approval offer.
    return { approvalPolicy: mode === 'read-only' || mode === 'plan' ? 'never' : 'on-request',
      sandbox: 'read-only', approvalsReviewer: 'user' };
  }
  const writableSandbox = nativeSandbox === 'off' ? 'danger-full-access' : 'workspace-write';
  switch (mode) {
    case 'read-only':
      return nativeSandbox === 'off'
        ? { approvalPolicy: 'untrusted', sandbox: 'danger-full-access', approvalsReviewer: 'user' }
        : { approvalPolicy: 'never', sandbox: 'read-only', approvalsReviewer: 'user' };
    case 'safe-yolo':
      return { approvalPolicy: 'on-request', sandbox: writableSandbox, approvalsReviewer: 'auto_review' };
    case 'yolo':
      return { approvalPolicy: 'never', sandbox: nativeSandbox === 'on' ? 'workspace-write' : 'danger-full-access' };
    case 'plan':
    case 'default':
    default:
      return { approvalPolicy: 'untrusted', sandbox: writableSandbox, approvalsReviewer: 'user' };
  }
}
