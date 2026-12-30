import type { WorkspaceTransferEntry, WorkspaceTransferResult } from '@happier-dev/plugin-sdk/scm/backend';

export type ScmWorkspaceIntegrationWorkspaceTransferIncludeIgnoredMode = 'exclude' | 'include_selected';
export type ScmWorkspaceIntegrationWorkspaceTransferConflictPolicy = 'create_sibling_copy' | 'replace_existing';
export type ScmWorkspaceIntegrationWorkspaceTransferStrategy = 'transfer_snapshot';

export const DEFAULT_SCM_WORKSPACE_INTEGRATION_WORKSPACE_TRANSFER_STRATEGY: ScmWorkspaceIntegrationWorkspaceTransferStrategy = 'transfer_snapshot';

export type ScmWorkspaceIntegrationWorkspaceTransferRequest = Readonly<{
  strategy: ScmWorkspaceIntegrationWorkspaceTransferStrategy;
  includeIgnoredMode: ScmWorkspaceIntegrationWorkspaceTransferIncludeIgnoredMode;
  ignoredIncludeGlobs: readonly string[];
  exclusionCandidates?: readonly string[];
}>;

export type ScmWorkspaceIntegrationWorkspaceTransferEntry = WorkspaceTransferEntry & Readonly<{
  disposeSource?: () => Promise<void> | void;
}>;

export type ScmWorkspaceIntegrationWorkspaceTransferMetadata = Readonly<Record<string, unknown>>;

export type ScmWorkspaceIntegrationWorkspaceTransferResult = Omit<WorkspaceTransferResult, 'entries'> & Readonly<{
  entries: readonly ScmWorkspaceIntegrationWorkspaceTransferEntry[];
}>;

export function createScmWorkspaceIntegrationWorkspaceTransferEntry(
  input: ScmWorkspaceIntegrationWorkspaceTransferEntry,
): ScmWorkspaceIntegrationWorkspaceTransferEntry {
  return {
    relativePath: input.relativePath,
    sourcePath: input.sourcePath,
    ...(input.generatedArtifact ? { generatedArtifact: true } : {}),
    ...(input.disposeSource ? { disposeSource: input.disposeSource } : {}),
  };
}

export function createScmWorkspaceIntegrationWorkspaceTransferResult(
  input: ScmWorkspaceIntegrationWorkspaceTransferResult,
): ScmWorkspaceIntegrationWorkspaceTransferResult {
  return {
    entries: input.entries.map(createScmWorkspaceIntegrationWorkspaceTransferEntry),
    ...(input.excludedPaths ? { excludedPaths: [...input.excludedPaths] } : {}),
    ...(input.emptyAfterUnreadableSkips ? { emptyAfterUnreadableSkips: true } : {}),
    metadata: input.metadata ?? null,
  };
}
