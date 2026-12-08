import { readBuiltInLegacyConnectedAccountServiceKeyIngress } from '@happier-dev/protocol/connect/connected-service-bindings';
import { MultiProviderPoolPinV1Schema } from '@happier-dev/protocol/connect/multiProviderPoolV1';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import type { ConnectedAccountServiceKey } from '@happier-dev/protocol';

import { readConnectedServiceChildSelectionsFromEnv } from '../connectedServiceChildEnvironment';
import {
    parseConnectedServiceBindingSelections,
    type ConnectedServiceBindingSelection,
} from '../parseConnectedServicesBindings';
import type { ConnectedServiceRuntimeFailureClassification } from './types';

export function readPinnedTeamPoolRecoverySelection(
    metadata: Readonly<Record<string, unknown>>,
    serviceId: ConnectedAccountServiceKey,
) {
    const pin = MultiProviderPoolPinV1Schema.safeParse(metadata.multiProviderPoolPinV1);
    if (!pin.success) return null;
    const leg = pin.data.pool.legs[pin.data.activeLegIndex];
    if (!leg || buildQualifiedPluginContributionKey(leg.group.service) !== serviceId) return null;
    const binding = parseConnectedServiceBindingSelections(metadata.connectedServices)
        .find(candidate => candidate.serviceId === serviceId);
    if (binding?.kind !== 'team_resource') return null;
    return { kind: 'pinned_team_group' as const, serviceId, groupId: leg.group.groupId, binding };
}

export type PinnedTeamPoolRecoverySelection = NonNullable<ReturnType<typeof readPinnedTeamPoolRecoverySelection>>;

export type RuntimeRecoverySelection =
    | Readonly<{
        kind: 'profile';
        serviceId: ConnectedAccountServiceKey;
        profileId: string;
    }>
    | Readonly<{
        kind: 'group';
        serviceId: ConnectedAccountServiceKey;
        groupId: string;
        activeProfileId?: string;
        fallbackProfileId?: string;
    }>;

export type ConnectedServiceRuntimeAuthRecoverySelectionSource =
    | 'child_env'
    | 'tracked_spawn_options'
    | 'session_metadata'
    | 'classification';

type ResolvedRuntimeRecoverySelection = Readonly<{
    selection: RuntimeRecoverySelection | null;
    source: ConnectedServiceRuntimeAuthRecoverySelectionSource | null;
}>;

function normalizeNonEmptyString(value: unknown): string {
    return typeof value === 'string' ? value.trim() : '';
}

function parseConnectedServiceId(value: unknown): ConnectedAccountServiceKey | null {
    // Canonical qualified keys pass through; released bundled scalars normalize
    // through the sole legacy ingress normalizer; everything else rejects.
    return readBuiltInLegacyConnectedAccountServiceKeyIngress(value);
}

function mapParsedBindingSelectionToRuntimeRecoverySelection(
    selection: ConnectedServiceBindingSelection | null,
    failedProfileId?: string,
): RuntimeRecoverySelection | null {
    if (selection?.kind === 'team_resource') return null;
    if (selection?.kind === 'group' && failedProfileId) {
        return {
            ...selection,
            fallbackProfileId: failedProfileId,
        };
    }
    return selection;
}

function matchesReportedGroupId(
    selection: RuntimeRecoverySelection | null,
    reportedGroupId: string,
): boolean {
    return selection?.kind === 'group' && selection.groupId === reportedGroupId;
}

export function isGroupRuntimeRecoverySelection(
    selection: RuntimeRecoverySelection,
): selection is Extract<RuntimeRecoverySelection, Readonly<{ kind: 'group' }>> {
    return selection.kind === 'group';
}

export function resolveConnectedServiceRuntimeAuthRecoverySelection(input: Readonly<{
    classification: ConnectedServiceRuntimeFailureClassification;
    trackedConnectedServices?: unknown;
    sessionMetadataConnectedServices?: unknown;
    environmentVariables?: Readonly<Record<string, string | undefined>> | null;
}>): ResolvedRuntimeRecoverySelection {
    const serviceId = parseConnectedServiceId(input.classification.serviceId);
    if (!serviceId) return { selection: null, source: null };

    const reportedProfileId = normalizeNonEmptyString(input.classification.profileId);
    const reportedGroupId = normalizeNonEmptyString(input.classification.groupId);
    const preferDurableGroup = Boolean(reportedProfileId);

    const childEnvSelection = readConnectedServiceChildSelectionsFromEnv(
        input.environmentVariables ?? {},
    )?.get(serviceId) ?? null;
    if (
        childEnvSelection
        && (
            !preferDurableGroup
            || (
                childEnvSelection.kind === 'group'
                && (!reportedGroupId || matchesReportedGroupId(childEnvSelection, reportedGroupId))
            )
        )
    ) {
        if (childEnvSelection.kind === 'profile') {
            return {
                source: 'child_env',
                selection: {
                    kind: 'profile',
                    serviceId: childEnvSelection.serviceId,
                    profileId: childEnvSelection.profileId,
                },
            };
        }
        return {
            source: 'child_env',
            selection: {
                kind: 'group',
                serviceId: childEnvSelection.serviceId,
                groupId: childEnvSelection.groupId,
                activeProfileId: childEnvSelection.activeProfileId,
                fallbackProfileId: reportedProfileId || childEnvSelection.fallbackProfileId,
            },
        };
    }

    const trackedSelection = parseConnectedServiceBindingSelections(
        input.trackedConnectedServices,
    ).find((candidate) => candidate.serviceId === serviceId) ?? null;
    if (
        trackedSelection
        && (
            !preferDurableGroup
            || (
                trackedSelection.kind === 'group'
                && (!reportedGroupId || matchesReportedGroupId(trackedSelection, reportedGroupId))
            )
        )
    ) {
        const selection = mapParsedBindingSelectionToRuntimeRecoverySelection(
            trackedSelection,
            reportedProfileId,
        );
        if (!selection) return { selection: null, source: null };
        return {
            source: 'tracked_spawn_options',
            selection,
        };
    }

    const metadataSelection = parseConnectedServiceBindingSelections(
        input.sessionMetadataConnectedServices,
    ).find((candidate) => candidate.serviceId === serviceId) ?? null;
    if (
        metadataSelection
        && (
            !preferDurableGroup
            || (
                metadataSelection.kind === 'group'
                && (!reportedGroupId || matchesReportedGroupId(metadataSelection, reportedGroupId))
            )
        )
    ) {
        const selection = mapParsedBindingSelectionToRuntimeRecoverySelection(
            metadataSelection,
            reportedProfileId,
        );
        if (!selection) return { selection: null, source: null };
        return {
            source: 'session_metadata',
            selection,
        };
    }

    if (reportedProfileId) {
        if (reportedGroupId) {
            return {
                source: 'classification',
                selection: {
                    kind: 'group',
                    serviceId,
                    groupId: reportedGroupId,
                    fallbackProfileId: reportedProfileId,
                },
            };
        }
        return {
            source: 'classification',
            selection: {
                kind: 'profile',
                serviceId,
                profileId: reportedProfileId,
            },
        };
    }

    return { selection: null, source: null };
}
