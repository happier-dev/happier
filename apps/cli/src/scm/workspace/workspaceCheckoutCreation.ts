import type { WorkspaceCheckoutCreationRequest, WorkspaceCheckoutCreationResult } from '@happier-dev/plugin-sdk/scm/backend';
export type ScmWorkspaceIntegrationWorkspaceCheckoutKind = 'git_worktree';

export type ScmWorkspaceIntegrationWorkspaceCheckoutCreationRequest = WorkspaceCheckoutCreationRequest;

export type ScmWorkspaceIntegrationWorkspaceCheckoutCreationResult = WorkspaceCheckoutCreationResult;

export function createScmWorkspaceIntegrationWorkspaceCheckoutCreationRequest(input: Readonly<{
    sourcePath: string;
    checkoutCreation: Readonly<{
        kind: ScmWorkspaceIntegrationWorkspaceCheckoutKind;
        displayName: string;
        baseRef?: string | null;
        branchMode: 'new' | 'existing';
        preferredDisplayName?: string;
        namedStartKey?: string;
    }>;
}>): ScmWorkspaceIntegrationWorkspaceCheckoutCreationRequest {
    return {
        kind: input.checkoutCreation.kind,
        sourcePath: input.sourcePath,
        displayName: input.checkoutCreation.displayName,
        ...(input.checkoutCreation.namedStartKey === undefined ? {} : { namedStartKey: input.checkoutCreation.namedStartKey }),
        baseRef: input.checkoutCreation.baseRef ?? null,
        branchMode: input.checkoutCreation.branchMode,
        ...(input.checkoutCreation.preferredDisplayName === undefined ? {} : {
            preferredDisplayName: input.checkoutCreation.preferredDisplayName,
        }),
    };
}
