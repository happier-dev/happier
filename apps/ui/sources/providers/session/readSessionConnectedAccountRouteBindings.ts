import { projectConnectedServiceBindingsToQualifiedPurposeBindingSnapshot } from '@happier-dev/cli-common/connectedAccounts';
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
    const selection = input.selection;
    if (!selection || !('source' in selection) || selection.source !== 'connected_account') return NO_BINDINGS;
    const bindings = readSessionConnectedServiceBindings({ metadata: input.metadata, agentId: input.agentId ?? '' });
    if (!bindings) return NO_BINDINGS;
    const { consumer, purpose } = selection.purpose;
    // Naming the account must not wait for the Machine: bundled declarations answer until its projection does.
    const declarations = readAccountProviderDeclaration(buildQualifiedPluginContributionKey(consumer),
        { kind: 'account', projection: input.projection })?.definition.connectedAccounts?.filter(declaration => declaration.purpose === purpose) ?? [];
    return projectConnectedServiceBindingsToQualifiedPurposeBindingSnapshot({ consumer, declarations, bindings }).bindings;
}
