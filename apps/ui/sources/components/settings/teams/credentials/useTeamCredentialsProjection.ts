import * as React from 'react';
import type {
    TeamCredentialResourceCatalogEntryV1,
    TeamCredentialResourceListFilterV1,
    TeamCredentialResourceSummaryV1,
} from '@happier-dev/protocol/teams';

import type { LockedArtifactPresentation } from '@/components/artifacts/presentLockedArtifact';
import { useFeatureEnabled } from '@/hooks/server/useFeatureEnabled';
import {
    useTeamCredentialResourceCatalog,
    useTeamCredentialResources,
    type TeamCredentialResourcesProjection,
} from '@/hooks/teams/useTeamCredentialResources';
import type { HomeDomainFailure } from '@/sync/ops/teams/teamActionClient';

import type { TeamSectionContext } from '../teamSectionContext';
import { useLockedTeamLabel } from '../useLockedTeamLabel';
import { orderTeamCredentialResources } from './teamCredentialPresentation';
import { useOpenedTeamCredentialDisplayNames } from './teamCredentialPrivateLabels';

type TeamCredentialsProjection = Readonly<{
    featureEnabled: boolean;
    projection: TeamCredentialResourcesProjection;
    hasRows: boolean;
    rows: readonly (TeamCredentialResourceSummaryV1 | TeamCredentialResourceCatalogEntryV1)[];
    /** Opened only from already-loaded recipient projections, keyed by resource id. */
    displayNames: Readonly<Record<string, string | null>>;
    /** Why this Account can't open a row's name. */
    lockedName: (resource: Pick<TeamCredentialResourceCatalogEntryV1, 'displayName'>) => LockedArtifactPresentation | null;
    recipientPending: boolean;
    error: HomeDomainFailure | null;
    settled: boolean;
    totalCount: number | null;
    retry: () => Promise<void>;
}>;

/** The overview and list consume the same administered and entitled resources. */
export function useTeamCredentialsProjection(
    context: TeamSectionContext,
    search?: string,
    filter?: TeamCredentialResourceListFilterV1,
): TeamCredentialsProjection {
    const featureEnabled = useFeatureEnabled('teams.credentialResources', {
        scopeKind: 'spawn',
        serverId: context.scope.serverId,
    });
    const narrowed = filter !== undefined && filter !== 'all';
    const unfiltered = useTeamCredentialResources({
        scope: context.scope,
        address: context.address,
        enabled: featureEnabled && !narrowed,
    });
    const filtered = useTeamCredentialResources({
        scope: context.scope,
        address: context.address,
        enabled: featureEnabled && narrowed,
        filter,
    });
    const projection = narrowed ? filtered : unfiltered;
    // Administration is custodian-scoped for members. The recipient catalog owns
    // entitled shares and their readiness, including shares with no usable models.
    const needsRecipientCatalog = featureEnabled && projection.viewer?.manageCredentials === false;
    const catalog = useTeamCredentialResourceCatalog({
        scope: context.scope,
        address: context.address,
        enabled: needsRecipientCatalog,
    });
    const loadedRows = React.useMemo(() => {
        const byId = new Map<string, TeamCredentialResourceSummaryV1 | TeamCredentialResourceCatalogEntryV1>(
            projection.rows.map(resource => [resource.id, resource]),
        );
        if (needsRecipientCatalog) for (const resource of catalog.resources) {
            if (!byId.has(resource.id)) {
                byId.set(resource.id, resource);
            }
        }
        return [...byId.values()];
    }, [catalog.resources, needsRecipientCatalog, projection.rows]);
    const displayNames = useOpenedTeamCredentialDisplayNames({
        scope: context.scope,
        resources: loadedRows,
        enabled: featureEnabled,
    });
    const lockedLabel = useLockedTeamLabel(context.scope, loadedRows.map(resource => resource.displayName));
    const lockedName: TeamCredentialsProjection['lockedName'] = resource => lockedLabel(resource.displayName);
    const rows = React.useMemo(() => {
        const query = search?.trim().toLocaleLowerCase() ?? '';
        const isOpened = (resourceId: string) => Object.prototype.hasOwnProperty.call(displayNames, resourceId);
        const matching = query === '' ? loadedRows : loadedRows.filter((resource) => {
            // Keep a newly loaded row in place until its label opener settles;
            // a pending local decrypt must not masquerade as "no matches".
            if (!isOpened(resource.id)) return true;
            return displayNames[resource.id]?.toLocaleLowerCase().includes(query) === true;
        });
        return orderTeamCredentialResources(matching, displayNames);
    }, [displayNames, loadedRows, search]);
    const recipientPending = needsRecipientCatalog && !catalog.resolved && !catalog.error;
    const error = projection.error ?? (needsRecipientCatalog ? catalog.error : null);
    const settled = projection.status === 'ready' && !recipientPending && !error;
    // Partial or stale answers cannot establish a total, including zero.
    const totalCount = projection.isCurrent && !projection.hasMore
        && (!needsRecipientCatalog || catalog.isCurrent) ? rows.length : null;
    const retry = async () => {
        await Promise.all([projection.retry(), ...(needsRecipientCatalog ? [catalog.reload()] : [])]);
    };
    return { featureEnabled, projection, hasRows: loadedRows.length > 0,
        rows, displayNames, lockedName, recipientPending, error, settled, totalCount, retry };
}
