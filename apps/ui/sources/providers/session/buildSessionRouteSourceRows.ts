import type { ProviderDeclarationContext } from '@/providers/catalog/accountProviderDeclarations';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import type { QualifiedConnectedAccountPurposeBindingTargetV1 } from '@happier-dev/protocol/connect/connectedAccountPurposeBindings';
import type { DaemonProviderConnectionViewV1, DaemonProviderModelProjectionGroupV1 } from '@happier-dev/protocol/rpc';
import { resolveProviderConnectionIcon } from '@/components/settings/providers/collection/providerCollectionModel';
import { presentProviderError } from '@/providers/connection/errorPresentation';
import { presentProviderConnection, PROVIDER_CONNECTION_STATUS_KEY } from '@/providers/connection/presentation';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { t } from '@/text';

import { providerConnectionSourceLabel } from './resolveSessionRoutePresentation';

/** One Gateway or Provider the "Runs through" popover names for an Agent. It only browses; it never commits. */
export type SessionRouteSourceRow = Readonly<{
    connectionId: string;
    /** Set when the source is a connected account rather than a saved connection. */
    connectedAccountTarget?: QualifiedConnectedAccountPurposeBindingTargetV1;
    label: string;
    /** Already-admitted qualified identity for packaged artwork, absent for custom sources. */
    contributionKey: string | null;
    /** The Provider's contributed icon name, when it has one. */
    icon: string | null;
    /** Models this Agent can pick from it; null when it offers this Agent none. */
    modelCount: number | null;
    /** Switched off for the main picker, so browsing is the only way in. */
    hiddenFromPicker: boolean;
    /** Set when this Agent cannot use it: the Agents that can (never empty). */
    worksWith: readonly string[] | null;
    availability: 'available' | 'unavailable';
    unavailableReason: string | null;
}>;

/** The connected accounts whose models the picker lists as a source of their own, not as the Agent's sign-in. */
export type SessionRouteAccountSources = Readonly<{
    /** Each model once, as the picker lists them. */
    groups: readonly DaemonProviderModelProjectionGroupV1[];
    title: (group: DaemonProviderModelProjectionGroupV1) => string;
    /** Services whose accounts the surface already lists by themselves. */
    listedServiceIds: readonly string[];
}>;

/** The connection's own answer that this Agent cannot use it. */
export function isProviderConnectionIncompatibleWithAgent(
    view: Pick<DaemonProviderConnectionViewV1, 'compatibility'>, agentTargetKey: string,
): boolean {
    return view.compatibility.some(summary => summary.agentTargetKey === agentTargetKey && summary.status === 'incompatible');
}

/**
 * Joins three existing facts for one Agent and decides nothing itself: the picker projection's shown
 * and hidden sources (what can be browsed) and the connection's own "Works with" summaries (why a
 * source that offers this Agent nothing is still listed). Compatibility keeps
 * sources browseable when discovery has not produced rows yet.
 */
export function buildSessionRouteSourceRows(input: Readonly<{
    declarationContext: ProviderDeclarationContext;
    agentTargetKey: string;
    views: readonly DaemonProviderConnectionViewV1[];
    isGateway: (view: DaemonProviderConnectionViewV1) => boolean;
    shownSources: readonly Readonly<{ connectionId: string; rows: readonly unknown[] }>[];
    hiddenSources: readonly Readonly<{ connectionId: string; modelCount: number }>[];
    accountSources?: SessionRouteAccountSources;
}>): Readonly<{ gateways: readonly SessionRouteSourceRow[]; providers: readonly SessionRouteSourceRow[] }> {
    const gateways: SessionRouteSourceRow[] = [];
    const providers: SessionRouteSourceRow[] = [];
    for (const view of input.views) {
        const shown = input.shownSources.find(source => source.connectionId === view.connectionId);
        const hidden = input.hiddenSources.find(source => source.connectionId === view.connectionId);
        const compatible = view.compatibility.some(summary => summary.agentTargetKey === input.agentTargetKey && summary.status !== 'incompatible');
        const incompatible = !shown && !hidden && isProviderConnectionIncompatibleWithAgent(view, input.agentTargetKey);
        const worksWith = incompatible
            ? view.compatibility.filter(summary => summary.status !== 'incompatible').map(summary => summary.agentName)
            : [];
        if (!shown && !hidden && !compatible && worksWith.length === 0) continue;
        const presentation = presentProviderConnection(view);
        const available = view.authorized && !incompatible
            && (presentation.status === 'available' || presentation.status === 'partial' || presentation.status === 'notChecked');
        (input.isGateway(view) ? gateways : providers).push({
            connectionId: view.connectionId,
            contributionKey: view.contributionKey,
            label: providerConnectionSourceLabel({ providerName: view.providerName, connectionName: view.displayName,
                connectionRole: view.role, connectionDisplayNameMode: view.displayNameMode }),
            icon: resolveProviderConnectionIcon(view, input.declarationContext),
            // A hidden source can still show its favorites or the current model in the main picker,
            // so its rows there and the ones it withholds add up to what browsing it offers.
            modelCount: shown || hidden ? (shown?.rows.length ?? 0) + (hidden?.modelCount ?? 0) : null,
            hiddenFromPicker: hidden !== undefined,
            worksWith: worksWith.length > 0 ? worksWith : null,
            availability: available ? 'available' : 'unavailable',
            unavailableReason: available ? null
                : view.authorizationError ? t(presentProviderError(view.authorizationError).titleKey)
                    : incompatible ? t('connectedServices.authChip.worksWith', { agents: worksWith.join(', ') })
                        : t(PROVIDER_CONNECTION_STATUS_KEY[presentation.status]),
        });
    }
    for (const group of input.accountSources?.groups ?? []) {
        const target = group.connectedAccountTarget;
        if (!target || !group.rows.some(row => 'source' in row.ref)) continue;
        const service = buildQualifiedPluginContributionKey(target.kind === 'account' ? target.account.service : target.service);
        if (input.accountSources!.listedServiceIds.includes(service)) continue;
        const same = providers.findIndex(row => sameStrictJsonValue(row.connectedAccountTarget, target));
        if (same >= 0) {
            providers[same] = { ...providers[same]!, modelCount: (providers[same]!.modelCount ?? 0) + group.rows.length };
            continue;
        }
        providers.push({ connectionId: group.connectionId, connectedAccountTarget: target, label: input.accountSources!.title(group),
            contributionKey: null, icon: target.kind === 'account' ? 'user-circle' : 'stack', modelCount: group.rows.length,
            hiddenFromPicker: false, worksWith: null, availability: 'available', unavailableReason: null });
    }
    const byLabel = (left: SessionRouteSourceRow, right: SessionRouteSourceRow) =>
        Number(left.availability === 'unavailable') - Number(right.availability === 'unavailable')
        || left.label.localeCompare(right.label);
    return { gateways: gateways.sort(byLabel), providers: providers.sort(byLabel) };
}

/**
 * The one state a route source says beside its name, on every surface that lists route sources (the composer's
 * Runs through popover and the model picker's Runs through menu): why it cannot serve this Agent, else what
 * browsing it offers.
 */
export function presentSessionRouteSourceSubtitle(row: SessionRouteSourceRow): string {
    if (row.availability === 'unavailable' && row.unavailableReason) return row.unavailableReason;
    if (row.modelCount === null) return t('agentInput.model.browseSource', { source: row.label });
    const models = t('settingsProviders.detail.modelCount', { count: row.modelCount });
    // A hidden source carries one quiet mark (owner 2026-11-19), the same in every list of sources.
    return row.hiddenFromPicker ? `${models} · ${t('agentInput.model.sourceHidden')}` : models;
}
