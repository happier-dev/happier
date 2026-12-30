import { projectConnectedServiceBindingsToQualifiedPurposeBindingSnapshot } from '@happier-dev/cli-common/connectedAccounts/sessionPurposeBindingProjection';
import type { ConnectedServiceBindingsV2 } from '@happier-dev/protocol/connect/connected-service-bindings';
import type { QualifiedConnectedAccountPurposeBindingV1 } from '@happier-dev/protocol/connect/connectedAccountPurposeBindings';
import type { PluginProjectionV2 } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';

import { readAccountProviderDeclaration } from '@/providers/catalog/accountProviderDeclarations';
import { readSessionConnectedServiceBindings } from '@/sync/domains/connectedServices/readSessionConnectedServiceBindings';

import type { RouteSelection } from './resolveSessionRoutePresentation';

const NO_BINDINGS: readonly QualifiedConnectedAccountPurposeBindingV1[] = Object.freeze([]);

/**
 * The account or pool behind a connected-account model, from the bindings the Session itself runs with.
 * Such a Session writes no Provider binding snapshot, so its model names a purpose and its bindings name the
 * account; the Provider's own declaration joins the two.
 */
export function readSessionConnectedAccountRouteBindings(input: Readonly<{
    selection: RouteSelection | undefined;
    metadata: unknown;
    agentId: string | null;
    projection: PluginProjectionV2 | null;
}>): readonly QualifiedConnectedAccountPurposeBindingV1[] {
    if (!isConnectedAccountSelection(input.selection)) return NO_BINDINGS;
    return readConnectedAccountRouteBindings({ selection: input.selection, projection: input.projection,
        bindings: readSessionConnectedServiceBindings({ metadata: input.metadata, agentId: input.agentId ?? '' }) });
}

function isConnectedAccountSelection(selection: RouteSelection | undefined): selection is Extract<NonNullable<RouteSelection>, { source: 'connected_account' }> {
    return Boolean(selection && 'source' in selection && selection.source === 'connected_account');
}

/** The same join for bindings that are not in a Session yet: the ones a New Session would start with. */
export function readConnectedAccountRouteBindings(input: Readonly<{
    selection: RouteSelection | undefined;
    bindings: ConnectedServiceBindingsV2 | null;
    projection: PluginProjectionV2 | null;
}>): readonly QualifiedConnectedAccountPurposeBindingV1[] {
    const { bindings, selection } = input;
    if (!isConnectedAccountSelection(selection) || !bindings) return NO_BINDINGS;
    const { consumer, purpose } = selection.purpose;
    // Naming the account must not wait for the Machine: bundled declarations answer until its projection does.
    const declarations = readAccountProviderDeclaration(buildQualifiedPluginContributionKey(consumer),
        { kind: 'account', projection: input.projection })?.definition.connectedAccounts?.filter(declaration => declaration.purpose === purpose) ?? [];
    return projectConnectedServiceBindingsToQualifiedPurposeBindingSnapshot({ consumer, declarations, bindings }).bindings;
}
