import * as React from 'react';
import { APPROVAL_ARTIFACT_KINDS_V1 } from '@happier-dev/protocol/approvals/approvalArtifactKindV1';
import { useShallow } from 'zustand/react/shallow';
import { useStorage } from '@/sync/domains/state/storageStore';
import { readOpenWorkflowPublicationApprovalId } from '@/sync/domains/artifacts/approvalArtifacts';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import { useInboxArtifactBodyHydration } from '@/sync/store/hooks';
import { sync } from '@/sync/sync';
import { useServerProfilesGeneration } from '@/hooks/server/useServerProfilesGeneration';
import { areServerAccountScopesEqual, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';

export type WorkflowRunPublicationRequest = Readonly<{
    artifactId: string;
    serverId: string;
}>;

const emptyArtifacts: readonly DecryptedArtifact[] = [];
const emptyArtifactRows: Readonly<Record<string, DecryptedArtifact>> = {};
const EMPTY_STORAGE_SCOPE = Object.freeze({});
const publicationSelection = { kinds: [APPROVAL_ARTIFACT_KINDS_V1.builtIn, APPROVAL_ARTIFACT_KINDS_V1.targetAction], approvalStates: ['open'] as const };

/** Projects the approval review targets from the canonical inventory. */
export function useWorkflowRunPublicationRequests(input: Readonly<{
    scope: ServerAccountScope | null;
    runId: string;
    active: boolean;
}>): readonly WorkflowRunPublicationRequest[] {
    const { scope, runId, active } = input;
    const serverId = scope?.serverId;
    const accountId = scope?.accountId;
    const publicationScope = React.useMemo(
        () => (active && runId && serverId && accountId
            ? {
                isDataReady: true as const,
                profileScope: true as const,
                artifactWorkflowPublicationArtifactsByRunId: [runId] as const,
                artifactUnclassifiedWorkflowPublicationArtifacts: true as const,
            }
            : EMPTY_STORAGE_SCOPE),
        [accountId, active, runId, serverId],
    );
    const { current, related, legacy } = useStorage(useShallow(state => {
        const current = active && Boolean(runId) && Boolean(serverId) && Boolean(accountId) && state.isDataReady
            && areServerAccountScopesEqual(state.profileScope, scope);
        return { current,
            related: current ? state.artifactWorkflowPublicationArtifactsByRunId[runId] ?? emptyArtifactRows : emptyArtifactRows,
            legacy: current ? state.artifactUnclassifiedWorkflowPublicationArtifacts : emptyArtifactRows };
    }), publicationScope);
    const artifacts = React.useMemo(() => current ? [...Object.values(related), ...Object.values(legacy)] : emptyArtifacts,
        [current, related, legacy]);
    const profilesGeneration = useServerProfilesGeneration();
    React.useEffect(() => {
        if (!current || !serverId || !accountId) return;
        return sync.observeArtifactInventory({ serverId, accountId }, publicationSelection, { refreshOnAdmission: true });
    }, [current, serverId, accountId]);
    useInboxArtifactBodyHydration(artifacts, current ? serverId : null, current ? accountId : null);
    return React.useMemo(() => !serverId ? [] : artifacts.flatMap(artifact => {
        const artifactId = readOpenWorkflowPublicationApprovalId(artifact, { serverId, runId });
        return artifactId === null ? [] : [{ artifactId, serverId }];
    }), [artifacts, runId, serverId, profilesGeneration]);
}
