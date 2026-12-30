import type { WorkspaceCheckoutCreationRequest, WorkspaceCheckoutCreationResult } from '@happier-dev/plugin-sdk/scm/backend';
export type ScmWorkspaceIntegrationWorkspaceCheckoutKind = 'git_worktree';

export type ScmWorkspaceIntegrationWorkspaceCheckoutCreationRequest = WorkspaceCheckoutCreationRequest;

export type ScmWorkspaceIntegrationWorkspaceCheckoutCreationResult = WorkspaceCheckoutCreationResult;

export function resolveScmWorkspaceIntegrationWorkspaceCheckoutCreationKind(
  input: ScmWorkspaceIntegrationWorkspaceCheckoutCreationRequest,
): ScmWorkspaceIntegrationWorkspaceCheckoutKind {
  return input.kind;
}

export function resolveScmWorkspaceIntegrationWorkspaceCheckoutCreationSourcePath(
  input: ScmWorkspaceIntegrationWorkspaceCheckoutCreationRequest,
): string {
  return input.sourcePath;
}

export function resolveScmWorkspaceIntegrationWorkspaceCheckoutCreationDisplayName(
  input: ScmWorkspaceIntegrationWorkspaceCheckoutCreationRequest,
): string {
  return input.displayName;
}

export function resolveScmWorkspaceIntegrationWorkspaceCheckoutCreationBaseRef(
  input: ScmWorkspaceIntegrationWorkspaceCheckoutCreationRequest,
): string | null {
  return input.baseRef;
}

export function resolveScmWorkspaceIntegrationWorkspaceCheckoutCreationBranchMode(
  input: ScmWorkspaceIntegrationWorkspaceCheckoutCreationRequest,
): 'new' | 'existing' {
  return input.branchMode;
}
