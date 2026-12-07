import { PLUGIN_HOST_ACCESS_CAPABILITY_CATALOG_V2, PluginHostAccessRequestV2Schema } from '@happier-dev/protocol/plugins/manifest/v2';
import type { PluginHostAccessRequestV2 } from '@happier-dev/protocol';
import { qualifyHostAccessContributionReference } from '@happier-dev/cli-common/connectedAccounts';

import {
    createDefaultPluginAccessScopeRegistry,
    type PluginAccessSelection,
} from '@/plugins/store/install/accessScopeRegistry';

const HOST_RESOURCE_SELECTION_CAPABILITIES = new Set<string>(
    PLUGIN_HOST_ACCESS_CAPABILITY_CATALOG_V2
        .filter(({ authorizationClass }) => authorizationClass === 'hostResourceSelection')
        .map(({ capability }) => capability),
);
const HOST_ACCESS_SCOPE_REGISTRY = createDefaultPluginAccessScopeRegistry();

function qualifyNetworkTargetReference(
    ownerPluginId: string,
    target: Extract<PluginHostAccessRequestV2, {
        capability: 'network' | 'network.client';
    }>['scope']['targets'][number],
) {
    switch (target.kind) {
        // Both carry their whole meaning inline: there is no contribution
        // reference to qualify against the owning plugin.
        case 'fixedOrigin':
        case 'httpsHostSuffix':
            return target;
        case 'connectedAccountOrigin':
            return {
                ...target,
                service: qualifyHostAccessContributionReference(ownerPluginId, target.service),
            };
        case 'scmProviderOrigin':
            return {
                ...target,
                provider: qualifyHostAccessContributionReference(ownerPluginId, target.provider),
            };
    }
}

function qualifyHostAccessRequestReferences(
    ownerPluginId: string,
    request: PluginHostAccessRequestV2,
): PluginHostAccessRequestV2 {
    switch (request.capability) {
        case 'network':
            return {
                ...request,
                scope: {
                    ...request.scope,
                    targets: request.scope.targets.map((target) =>
                        qualifyNetworkTargetReference(ownerPluginId, target)),
                },
            };
        case 'network.client':
            return {
                ...request,
                scope: {
                    ...request.scope,
                    targets: request.scope.targets.map((target) =>
                        qualifyNetworkTargetReference(ownerPluginId, target)),
                },
            };
        case 'connectedAccounts':
            return {
                ...request,
                scope: {
                    ...request.scope,
                    serviceRefs: request.scope.serviceRefs.map((reference) =>
                        qualifyHostAccessContributionReference(ownerPluginId, reference)),
                },
            };
        case 'mcp':
            return {
                ...request,
                scope: {
                    ...request.scope,
                    serverRefs: request.scope.serverRefs.map((reference) =>
                        qualifyHostAccessContributionReference(ownerPluginId, reference)),
                    discoverySourceRefs: request.scope.discoverySourceRefs.map((reference) =>
                        qualifyHostAccessContributionReference(ownerPluginId, reference)),
                },
            };
        default:
            return request;
    }
}

export function haveMatchingPluginHostAccessScopes(
    candidatePluginId: string,
    candidate: PluginHostAccessRequestV2,
    grantedPluginId: string,
    granted: PluginHostAccessRequestV2,
): boolean {
    return candidate.capability === granted.capability && HOST_ACCESS_SCOPE_REGISTRY.scopesEqual(
        candidate.capability,
        qualifyHostAccessRequestReferences(candidatePluginId, candidate).scope,
        qualifyHostAccessRequestReferences(grantedPluginId, granted).scope,
    );
}

export function pluginAccessSelectionMatchesRequest(
    pluginId: string,
    declaration: PluginHostAccessRequestV2,
    selection: PluginAccessSelection,
): boolean {
    if (selection.pluginId !== pluginId || selection.capability !== declaration.capability) return false;
    const granted = PluginHostAccessRequestV2Schema.safeParse({ ...declaration, scope: selection.normalizedScope });
    return granted.success && haveMatchingPluginHostAccessScopes(pluginId, declaration, pluginId, granted.data);
}

export function isPluginHostAccessRequestAuthorizedBySelection(input: Readonly<{
    pluginId: string;
    request: PluginHostAccessRequestV2;
    required: boolean;
    optionalAccess: readonly PluginAccessSelection[];
}>): boolean {
    if (input.required) return true;
    if (!HOST_RESOURCE_SELECTION_CAPABILITIES.has(input.request.capability)) return false;
    const matchingSelections = input.optionalAccess.filter((selection) => (
        selection.pluginId === input.pluginId
        && selection.accessId === input.request.id
        && selection.capability === input.request.capability
        && HOST_ACCESS_SCOPE_REGISTRY.validateSelection(selection)
    ));
    return matchingSelections.length === 1
        && pluginAccessSelectionMatchesRequest(input.pluginId, input.request, matchingSelections[0]!);
}
