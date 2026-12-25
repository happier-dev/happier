import type { ScmWorkspaceIntegrationWorkspaceTransferMetadata } from '../types.js';

export type ScmWorkspaceIntegrationCheckoutMaterializationRequest = Readonly<{
  targetPath: string;
  sourcePath?: string;
  previousTargetPath?: string;
  workspaceIntegrationMetadata?: ScmWorkspaceIntegrationWorkspaceTransferMetadata;
}>;

export function createScmWorkspaceIntegrationCheckoutMaterializationRequest(
  input: ScmWorkspaceIntegrationCheckoutMaterializationRequest,
): ScmWorkspaceIntegrationCheckoutMaterializationRequest {
  return {
    targetPath: input.targetPath,
    sourcePath: input.sourcePath,
    previousTargetPath: input.previousTargetPath,
    workspaceIntegrationMetadata: input.workspaceIntegrationMetadata,
  };
}

export function resolveScmWorkspaceIntegrationCheckoutMaterializationPreviousTargetPath(
  input: ScmWorkspaceIntegrationCheckoutMaterializationRequest,
): string | undefined {
  return input.previousTargetPath;
}
