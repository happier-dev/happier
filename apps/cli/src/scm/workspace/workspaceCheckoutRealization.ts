import type { WorkspaceCheckoutRealizationRequest, WorkspaceCheckoutRealizationResult } from '@happier-dev/plugin-sdk/scm/backend';
import {
    createScmWorkspaceIntegrationWorkspaceCheckoutCreationRequest,
    type ScmWorkspaceIntegrationWorkspaceCheckoutKind,
} from './workspaceCheckoutCreation';
import { createScmWorkspaceIntegrationWorkspaceCheckoutMaterializationRequest } from './workspaceCheckoutMaterialization';

export type ScmWorkspaceIntegrationWorkspaceCheckoutRealizationRequest = WorkspaceCheckoutRealizationRequest;

export type ScmWorkspaceIntegrationWorkspaceCheckoutRealizationResult = WorkspaceCheckoutRealizationResult;

export function createScmWorkspaceIntegrationWorkspaceCheckoutRealizationRequest(input: Readonly<{
    sourcePath: string;
    targetPath?: string;
    checkoutCreation: Readonly<{
        kind: ScmWorkspaceIntegrationWorkspaceCheckoutKind;
        displayName: string;
        baseRef?: string | null;
        branchMode: 'new' | 'existing';
        preferredDisplayName?: string;
        namedStartKey?: string;
    }>;
}>): ScmWorkspaceIntegrationWorkspaceCheckoutRealizationRequest {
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
        targetPath: input.targetPath ?? null,
    };
}

export function createScmWorkspaceIntegrationWorkspaceCheckoutCreationRequestFromRealization(
    input: ScmWorkspaceIntegrationWorkspaceCheckoutRealizationRequest,
) {
    return createScmWorkspaceIntegrationWorkspaceCheckoutCreationRequest({
        sourcePath: input.sourcePath,
        checkoutCreation: {
            kind: input.kind,
            displayName: input.displayName,
            baseRef: input.baseRef,
            branchMode: input.branchMode,
            preferredDisplayName: input.preferredDisplayName,
            namedStartKey: input.namedStartKey,
        },
    });
}

export function createScmWorkspaceIntegrationWorkspaceCheckoutMaterializationRequestFromRealization(
    input: ScmWorkspaceIntegrationWorkspaceCheckoutRealizationRequest,
) {
    if (!input.targetPath) {
        throw new Error('Workspace checkout realization target path is required for materialization');
    }

    return createScmWorkspaceIntegrationWorkspaceCheckoutMaterializationRequest({
        sourcePath: input.sourcePath,
        targetPath: input.targetPath,
        checkoutCreation: {
            kind: input.kind,
            displayName: input.displayName,
            baseRef: input.baseRef,
            branchMode: input.branchMode,
        },
    });
}

export function createScmWorkspaceIntegrationWorkspaceCheckoutRealizationResult(
    input: ScmWorkspaceIntegrationWorkspaceCheckoutRealizationResult,
): ScmWorkspaceIntegrationWorkspaceCheckoutRealizationResult {
    return {
        kind: input.kind,
        targetPath: input.targetPath,
        branchName: input.branchName,
        created: input.created,
        ...(input.worktreeInclude ? { worktreeInclude: input.worktreeInclude } : {}),
    };
}
