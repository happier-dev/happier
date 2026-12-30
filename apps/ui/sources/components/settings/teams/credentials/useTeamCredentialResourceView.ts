import * as React from 'react';
import type {
    TeamCredentialResourceCatalogEntryV1,
    TeamCredentialResourceSummaryV1,
    TeamCredentialViewerCapabilitiesV1,
} from '@happier-dev/protocol/teams';

import type { LockedArtifactPresentation } from '@/components/artifacts/presentLockedArtifact';
import { useFeatureEnabled } from '@/hooks/server/useFeatureEnabled';
import {
    useTeamCredentialResource,
    useTeamCredentialResourceCatalog,
} from '@/hooks/teams/useTeamCredentialResources';
import { isTeamCredentialSourceUnobserved } from '@/sync/domains/teams/teamCredentialResourceStatus';
import type { TeamSectionContext } from '../teamSectionContext';
import { useLockedTeamLabel } from '../useLockedTeamLabel';
import { useTeamReadFailureAction } from '../useTeamReadFailureAction';
import { presentCredentialReadFailure } from './teamCredentialPresentation';
import { useOpenedTeamCredentialDisplayNames } from './teamCredentialPrivateLabels';

/**
 * One resource as the detail, editor, audience and activity destinations see it.
 *
 * They all read the same exact-resource observation rather than searching the
 * first page of the administration list. Read-only views can also request the exact row
 * from the independent recipient catalog. `resolved` distinguishes
 * "the Home has not answered yet" from "the Home answered and this resource is
 * not there", so a deep link cannot flash a not-found while the read is open.
 */
export type TeamCredentialResourceView = Readonly<{
    featureEnabled: boolean;
    resource: TeamCredentialResourceSummaryV1 | null;
    /** Least-privilege row for a recipient who has no administration row. */
    catalogResource: TeamCredentialResourceCatalogEntryV1 | null;
    /** The recipient row is shown while its owner's computer is still being asked about the connection. */
    catalogChecking: boolean;
    /** Locally opened resource label; unavailable E2EE material remains unlabeled. */
    displayName: string | null;
    /** The label is still being opened; once it settled, a `null` name stays closed to this Account. */
    nameOpening: boolean;
    /** Why this Account can't open the label. */
    lockedName: LockedArtifactPresentation | null;
    viewer: TeamCredentialViewerCapabilitiesV1 | null;
    resolved: boolean;
    /** Whether an ordinary resource write may be offered on this screen. */
    canManage: boolean;
    /**
     * The retained resource is stale, or a write is waiting on approval.
     *
     * This is deliberately separate from {@link canManage}: an unresolved
     * read or approval suspends writing, it does not withdraw the capability. Folding
     * the two would make every control vanish the moment someone used one, so
     * the person who is waiting loses both their draft and any explanation.
     */
    writesSuspended: boolean;
    refusal: ReturnType<typeof presentCredentialReadFailure> | null;
    reload: () => Promise<void>;
}>;

export function useTeamCredentialResourceView(params: Readonly<{
    context: TeamSectionContext;
    resourceId: string;
    failureTestIDPrefix: string;
    includeRecipient: boolean;
}>): TeamCredentialResourceView {
    const { context, resourceId, failureTestIDPrefix, includeRecipient } = params;
    const readFailureAction = useTeamReadFailureAction(context.address);
    const featureEnabled = useFeatureEnabled('teams.credentialResources', {
        scopeKind: 'spawn',
        serverId: context.scope.serverId,
    });
    const exact = useTeamCredentialResource({
        scope: context.scope,
        address: context.address,
        resourceId,
        enabled: featureEnabled,
    });
    const needsRecipientCatalog = featureEnabled && includeRecipient && exact.resource === null;
    const catalog = useTeamCredentialResourceCatalog({
        scope: context.scope,
        address: context.address,
        resourceId,
        enabled: needsRecipientCatalog,
    });

    const catalogResource = catalog.resources[0] ?? null;
    const labelCarrier = exact.resource ?? catalogResource;
    const openedDisplayNames = useOpenedTeamCredentialDisplayNames({
        scope: context.scope,
        resources: labelCarrier === null ? [] : [labelCarrier],
        enabled: featureEnabled,
    });
    const displayName = labelCarrier === null ? null : openedDisplayNames[labelCarrier.id] ?? null;
    const nameOpening = labelCarrier !== null && !Object.hasOwn(openedDisplayNames, labelCarrier.id);
    const label = labelCarrier?.displayName ?? null;
    const lockedLabel = useLockedTeamLabel(context.scope, [label]);
    const lockedName = React.useMemo(() => lockedLabel(label), [label, lockedLabel]);
    const managesResources = exact.resource !== null && (
        exact.resource.capabilities.manageAudience
        || exact.resource.capabilities.managePolicy
        || exact.resource.capabilities.manageLimits
    );
    const viewer = React.useMemo(() => exact.resource === null ? null : Object.freeze({
        manageCredentials: managesResources,
        offerOwnCredential: exact.resource.custodianAccountId === context.scope.accountId,
    }), [context.scope.accountId, exact.resource, managesResources]);
    const reload = React.useCallback(async () => {
        await Promise.all([exact.reload(), ...(needsRecipientCatalog ? [catalog.reload()] : [])]);
    }, [catalog.reload, exact.reload, needsRecipientCatalog]);
    // An opaque administration denial leaves recipient availability for the
    // catalog to answer. Other exact refusals, including Team sign-in, still
    // matter when there is a retained recipient row.
    const exactFailure = exact.error?.code === 'not_found_or_not_visible' ? null : exact.error;
    const failure = exactFailure ?? (exact.resource === null ? catalog.error : null);
    const refusal = React.useMemo(() => failure === null ? null : presentCredentialReadFailure(failure, () =>
        readFailureAction(failure, { onPress: () => void reload(), testIDPrefix: failureTestIDPrefix })),
    [failure, failureTestIDPrefix, readFailureAction, reload]);

    return React.useMemo(() => Object.freeze({
        featureEnabled,
        resource: exact.resource,
        catalogResource,
        catalogChecking: !catalog.isCurrent && catalog.error === null && catalogResource !== null
            && isTeamCredentialSourceUnobserved(catalogResource),
        displayName,
        nameOpening,
        lockedName,
        viewer,
        resolved: exact.resource !== null || (exact.resolved && (!includeRecipient || catalog.resolved)),
        canManage: context.mutationsAvailable
            && !context.archived
            && managesResources,
        writesSuspended: context.approvalPending || !exact.isCurrent,
        refusal,
        reload,
    }), [catalog.error, catalog.isCurrent, catalog.resolved, catalogResource, context.approvalPending, context.archived, context.mutationsAvailable, displayName, exact.isCurrent, exact.resolved, exact.resource, featureEnabled, includeRecipient, lockedName, managesResources, nameOpening, refusal, reload, viewer]);
}
