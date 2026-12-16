import * as React from 'react';
import { useShallow } from 'zustand/react/shallow';
import { deriveDeploymentEnvironmentApprovalSubjectKeyV1, readApprovalArtifactHeaderListFactsV1 } from '@happier-dev/protocol/approvals/approvalArtifactHeaderV1';
import { approvalArtifactSubjectIndexedKindV1 } from '@happier-dev/protocol/approvals/approvalArtifactKindV1';
import { useInPlaceApprovalReview } from '@/components/approvals/ApprovalReviewInPlace';
import { useArtifactInventoryRead } from '@/components/artifacts/useArtifactInventoryRead';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { doesArtifactInventorySelectionMatchHeader } from '@/sync/domains/artifacts/artifactInventory';
import { areServerAccountScopesEqual } from '@/sync/domains/scope/serverAccountScope';
import { useStorage } from '@/sync/domains/state/storageStore';
import type { StorageSubscriptionScope } from '@/sync/domains/state/storageSubscriptions';
import { selectArtifactInventoryIds, selectArtifactInventoryRows } from '@/sync/store/domains/artifactInventoryIndex';
import { useAccountSettingsScope } from '@/sync/store/settingsWriters';
import type { AccountSettingsScope } from '@/sync/domains/settings/scope/accountSettingsScope';
import { t } from '@/text';

/** List the Environment's indexed summaries. Review opens and admits each request by ID. */
export function DeploymentSecretRequests(props: Readonly<{ environmentId: string; scope: AccountSettingsScope | null; active: boolean }>) {
    const scope = useAccountSettingsScope();
    return props.scope && props.active && areServerAccountScopesEqual(scope, props.scope)
        ? <Requests environmentId={props.environmentId} scope={props.scope} /> : null;
}

const EMPTY_SECRET_REQUEST_ARTIFACTS: readonly ReturnType<typeof selectArtifactInventoryRows>[string][] = Object.freeze([]);
const EMPTY_SECRET_REQUEST_IDS: readonly string[] = Object.freeze([]);
const SECRET_REQUEST_INDEX_SCOPE: StorageSubscriptionScope = Object.freeze({
    profileScope: true,
    artifactInventoryIndex: true,
});

function Requests(props: Readonly<{ environmentId: string; scope: AccountSettingsScope }>) {
    const selection = React.useMemo(() => ({
        kinds: [approvalArtifactSubjectIndexedKindV1(deriveDeploymentEnvironmentApprovalSubjectKeyV1({ environmentId: props.environmentId }))],
        approvalStates: ['open'] as const,
    }), [props.environmentId]);
    const { failed, retry } = useArtifactInventoryRead(true, selection);
    const candidateIds = useStorage(useShallow(state =>
        areServerAccountScopesEqual(state.profileScope, props.scope)
            ? selectArtifactInventoryIds(state.artifactInventoryIndex, selection)
            : EMPTY_SECRET_REQUEST_IDS,
    ), SECRET_REQUEST_INDEX_SCOPE);
    const candidateScope = React.useMemo<StorageSubscriptionScope>(() => ({
        profileScope: true,
        artifacts: candidateIds,
        artifactInboxEntries: candidateIds,
    }), [candidateIds]);
    const candidates = useStorage(useShallow(state => {
        if (!areServerAccountScopesEqual(state.profileScope, props.scope) || candidateIds.length === 0) return EMPTY_SECRET_REQUEST_ARTIFACTS;
        const matched = [];
        for (const id of candidateIds) {
            const artifact = state.artifacts[id];
            if (!artifact || !doesArtifactInventorySelectionMatchHeader(selection, artifact.rawHeader ?? artifact.header ?? {})) continue;
            if (state.artifactInboxEntries[artifact.id]?.listedApproval
                && artifact.sourceServerId === props.scope.serverId && artifact.ownerAccountId === props.scope.accountId
                && readApprovalArtifactHeaderListFactsV1(artifact.header)?.environmentSecretRequest === props.environmentId) {
                matched.push(artifact);
            }
        }
        return matched.length === 0 ? EMPTY_SECRET_REQUEST_ARTIFACTS : matched.sort((a, b) => b.updatedAt - a.updatedAt);
    }), candidateScope);
    return <>
        {failed ? <SurfaceStateCard size="line"
            testID="project-deployments.environment.secret-requests.state"
            kind="error" title={t('common.unavailable')}
            action={{ label: t('common.retry'), onPress: retry }} /> : null}
        {candidates.map(artifact => <Request key={`${props.scope.serverId}\0${props.scope.accountId}\0${artifact.id}`}
            artifactId={artifact.id} serverId={props.scope.serverId} title={artifact.title ?? t('approvals.review')} />)}
    </>;
}

function Request(props: Readonly<{ artifactId: string; serverId: string; title: string }>) {
    const [opened, setOpened] = React.useState(false);
    const review = useInPlaceApprovalReview({ approvalId: opened ? props.artifactId : null,
        approvalPending: true, serverId: props.serverId });
    return <SurfaceStateCard testID={`project-deployments.environment.secret-request.${props.artifactId}`}
        size="line" kind="warning" title={props.title}
        action={{ testID: `project-deployments.environment.secret-request.${props.artifactId}.review`, label: t('approvals.review'), onPress: () => { setOpened(true); review.reopen(); } }} />;
}
