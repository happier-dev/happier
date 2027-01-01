import * as React from 'react';
import type { TeamCredentialResourceCatalogEntryV1 } from '@happier-dev/protocol/teams';

import { isTeamCredentialSourceUnobserved } from '@/sync/domains/teams/teamCredentialResourceStatus';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup, type ItemGroupProps } from '@/components/ui/lists/ItemGroup';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { SurfaceFreshnessLine } from '@/components/ui/surfaces/SurfaceFreshnessLine';
import { useLockedTeamLabel } from '../useLockedTeamLabel';
import { teamsUnavailableHomeReason } from '../teamsDirectoryViewState';
import type { HomeTeamCredentialModelCatalog } from '@/hooks/teams/useHomeTeamCredentialModelCatalog';
import { TeamSignInRequiredLines } from '@/components/teams/entry/TeamSignInRequiredLines';
import { t } from '@/text';
import { teamCredentialCatalogConfidenceLabel } from './catalogConfidencePresentation';
import { teamCredentialCatalogStatusLabel } from './catalogStatusPresentation';

import {
    deliveryModeLabel,
    recipientDeliveryMode,
    resourceSharerLabel,
    resourceSourceLabel,
    teamCredentialRecoveryLabel,
    teamCredentialRecoveryPresentation,
} from './teamCredentialPresentation';
import { resourceCauseLabel } from './readinessPresentation';
import { teamCredentialStatusPresentation } from './credentialStatusPresentation';
import { CollectionListGroupLabel, collectionListStyles } from '@/components/ui/lists/collection/CollectionList';

export const TeamCredentialCatalogSettingsGroup = React.memo(function TeamCredentialCatalogSettingsGroup(props: Readonly<{
    title: string;
    /** A page section's sentence above its rows (Credentials and Providers say what is shared with you). */
    description?: string;
    /** Each resource's identity mark (its service or provider), drawn by the page that knows its marks. */
    renderMark?: (resource: TeamCredentialResourceCatalogEntryV1) => React.ReactNode;
    /** `group`: a titled section of a page. `rail`: a labelled group of rows in a collection rail. */
    variant?: 'group' | 'rail';
    /** The page section's material: an index of entities is flat (`none`), as the page around it. */
    surface?: ItemGroupProps['surface'];
    sourceKind: 'connected_service' | 'provider';
    catalog: HomeTeamCredentialModelCatalog;
    onOpen: (resource: TeamCredentialResourceCatalogEntryV1) => void;
    /** Re-read the retained catalog through the canonical Team directory owner. */
    onRetry?: () => void | Promise<void>;
}>) {
    const resources = React.useMemo(() => {
        const unique = new Map<string, TeamCredentialResourceCatalogEntryV1>();
        for (const resource of props.catalog.resources) {
            if (resource.sourcePresentation?.kind !== props.sourceKind) continue;
            unique.set(`${resource.teamId}:${resource.id}`, resource);
        }
        return [...unique.values()];
    }, [props.catalog.resources, props.sourceKind]);
    const displayNames = props.catalog.displayNames;
    const lockedLabel = useLockedTeamLabel(props.catalog.scope, resources.map(resource => resource.displayName));
    const orderedResources = React.useMemo(() => [...resources].sort((left, right) => {
        const leftName = displayNames[left.id];
        const rightName = displayNames[right.id];
        // A recipient projection without a current key cannot establish a sort
        // order. Retain a deterministic non-content order until it opens.
        return leftName !== null && leftName !== undefined && rightName !== null && rightName !== undefined
            ? leftName.localeCompare(rightName) || left.id.localeCompare(right.id)
            : left.id.localeCompare(right.id);
    }), [displayNames, resources]);

    // Last-known is truthful only when there are retained rows. Disabled and
    // current-empty catalogs stay absent; cold loads and failures name their state.
    if (orderedResources.length === 0 && !props.catalog.condition) return null;
    const rail = props.variant === 'rail';
    const condition = props.catalog.condition;
    const retry = props.onRetry && condition?.retryable !== false ? {
        testID: `team-credential-catalog-retry:${props.sourceKind}`,
        label: t('common.retry'),
        onPress: () => Promise.resolve(props.onRetry?.()).catch(() => undefined),
    } : undefined;
    const teamSignIns = props.catalog.probe?.teamSignIns ?? [];
    const signInLines = teamSignIns.length > 0
        ? <TeamSignInRequiredLines testIDPrefix={`team-credential-catalog:${props.sourceKind}`} signIns={teamSignIns} /> : null;
    // The Teams that wait for their sign-in say so themselves; what the others share is current.
    const state = !props.catalog.current && !(signInLines && condition?.reason === 'sign_in_required') ? orderedResources.length > 0 ? (
        <SurfaceFreshnessLine
            testID={`team-credential-catalog-stale:${props.sourceKind}`}
            reason={[t('teams.stale.label'), condition && condition.reason !== 'loading' ? teamsUnavailableHomeReason(condition) : null].filter(Boolean).join(' ')}
            busy={condition?.reason === 'loading'}
            action={retry}
        />
    ) : condition ? (
        <SurfaceStateCard
            testID={`team-credential-catalog-state:${props.sourceKind}`}
            size={rail ? 'line' : undefined}
            kind={condition.reason === 'loading' ? 'loading' : 'unavailable'}
            title={condition.reason === 'loading' ? t('teams.directory.loading') : t('teams.unavailable.title')}
            reason={condition.reason === 'loading' ? undefined : teamsUnavailableHomeReason(condition)}
            action={retry}
        />
    ) : null : null;

    const rows = orderedResources.map((resource) => {
        const displayName = displayNames[resource.id] ?? lockedLabel(resource.displayName)?.title ?? t('teams.credentials.title');
        const status = props.catalog.resourceStatusByKey.get(`${resource.teamId}:${resource.id}`) ?? { kind: 'pending' as const };
        const resourceCurrent = status.kind === 'current';
        // The catalog row never decides who may repair a resource: every
        // navigable recovery opens the exact resource's own Settings, which
        // applies the Home's viewer decision. Recoveries without a
        // destination here — owner handoff, app update, choosing another
        // resource — keep the row visible and say what to do instead.
        const recovery = isTeamCredentialSourceUnobserved(resource) ? null : teamCredentialRecoveryPresentation(resource.recoveryAction);
        const canOpen = resourceCurrent && resource.teamId !== null;
        const teamName = resource.teamId === null ? null : props.catalog.teamNameById[resource.teamId] ?? t('teams.title');
        const state = teamCredentialCatalogStatusLabel(status)
            // A list asks no computer, so a connection nobody was asked about has no state to report.
            ?? (isTeamCredentialSourceUnobserved(resource) ? null : resourceCauseLabel(resource));
        // A disabled row must still say why it cannot open and what its
        // recovery is; an openable row's destination is the recovery, so
        // the state alone is enough.
        const recoveryLabel = resourceCurrent && recovery !== null
            ? teamCredentialStatusPresentation(resource).handoff ?? teamCredentialRecoveryLabel(recovery)
            : null;
        const mode = recipientDeliveryMode(resource);
        const delivery = mode ? deliveryModeLabel(mode) : null;
        const confidence = resource.providerModels.some(row => row.confidence === 'account_unverified')
            ? teamCredentialCatalogConfidenceLabel({ confidence: 'account_unverified' }) : null;
        const sharer = resource.teamId === null || displayNames[resource.id] === null ? resourceSharerLabel(resource) : null;
        // One message per state: a recovery its state sentence already says is not said twice.
        const subtitle = [teamName, sharer, delivery, state, confidence, recoveryLabel && state?.includes(recoveryLabel) ? null : recoveryLabel]
            .filter((part): part is string => Boolean(part)).join(' · ');
        return (
            <Item
                rowRole="catalogRow"
                key={`${resource.teamId}:${resource.id}`}
                density={rail ? 'compact' : undefined}
                pressableStyle={rail ? collectionListStyles.row : undefined}
                showChevron={rail ? false : undefined}
                testID={`team-credential-catalog-resource:${resource.teamId}:${resource.id}`}
                title={displayName}
                subtitle={subtitle}
                // On a page the line carries a repair in words: it wraps rather than stopping mid-sentence.
                subtitleLines={rail ? undefined : 0}
                icon={props.renderMark?.(resource)}
                accessibilityLabel={[
                    displayName,
                    teamName,
                    sharer,
                    resourceSourceLabel(resource),
                    delivery,
                    state,
                    confidence,
                    recoveryLabel,
                ].filter((part): part is string => Boolean(part)).join(', ')}
                disabled={!resourceCurrent}
                onPress={canOpen ? () => props.onOpen(resource) : undefined}
            />
        );
    });

    if (rail) {
        return (
            <>
                <CollectionListGroupLabel
                    title={props.title}
                    count={props.catalog.current || orderedResources.length > 0 ? orderedResources.length : undefined}
                />
                {rows}
                {signInLines}
                {state}
            </>
        );
    }
    return (
        <ItemGroup title={props.title} description={props.description} surface={props.surface}>
            {rows}
            {signInLines}
            {state}
        </ItemGroup>
    );
});
