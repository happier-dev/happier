import { isDeepStrictEqual } from 'node:util';

import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { createPluginContributionIdentity } from '@happier-dev/protocol/plugins/contribution-identity';
import { readContributedProviderCatalogParserIds } from '@happier-dev/protocol/plugins/contributions/catalog';
import { readContributedProviderUsageParserIds } from '@happier-dev/protocol/plugins/contributions/catalog';
import { resolveProviderManagedRuntimeFromContributionV1 } from '@happier-dev/protocol/providers/contributions';
import type { PluginContributionIdentityV1 } from '@happier-dev/protocol';

import type {
    ResolvedActivationTarget,
    ResolvedManagedProviderRuntime,
    ResolvedProviderCatalogParsers,
    ResolvedProviderUsageParsers,
    ResolvedProviderRequestCostParser,
    ResolvedProviderBatch,
    ResolvedProviderContribution,
} from '@/plugins/projection/registry/types';
import type { PluginCompatibilityDiagnostic } from '@/plugins/validation/diagnostics/types';
import type { PluginSourceCustody } from '@/plugins/runtime/sourceAuthority';
import type { ContributionRuntimeRegistration } from '../../api/registrationRightsHost';
import { deriveActivationTargetRegistrationRights } from '../activation/targets';

type TargetRegistration = Readonly<{
    pluginId: string;
    occurrenceId: string;
    registration: ContributionRuntimeRegistration;
}>;

export type ProjectedTargetProviderRuntimes = Readonly<{
    providers: readonly ResolvedProviderContribution[];
    /**
     * Author-actionable refusals, keyed by the plugin that owns the refused
     * registration. A refused Provider contribution projects no managed runtime
     * and no catalog parsers; every other plugin's Provider still projects.
     */
    diagnosticsByPluginId: Readonly<Record<string, readonly PluginCompatibilityDiagnostic[]>>;
}>;

function declaredContributedCatalogParserIds(
    definition: ResolvedProviderContribution['definition'],
): readonly string[] {
    return readContributedProviderCatalogParserIds(
        definition as unknown as Readonly<Record<string, unknown>>,
    );
}

/**
 * Joins activation-owned public Provider registrations onto the canonical
 * resolved declaration. Retained registrations remain owned by their retained
 * activation lease and must never alias onto the desired/current declaration.
 *
 * A registration that does not match its own declaration is a defect in exactly
 * one plugin, so it fails that Provider contribution closed with the same
 * `plugin_activation_failed` diagnostic the activation owner uses to isolate a
 * throwing `activate()`. It must never take the whole projection — and with it
 * every correctly-authored Provider — down.
 */
export function projectTargetProviderRuntimes(input: Readonly<{
    providers: readonly ResolvedProviderContribution[];
    activationTargets?: readonly ResolvedActivationTarget[];
    targetRegistrations: readonly TargetRegistration[];
    sourceCustodiesByPluginId: ReadonlyMap<string, PluginSourceCustody>;
    isRegistrationCurrent(registration: TargetRegistration): boolean;
}>): ProjectedTargetProviderRuntimes {
    const providersByKey = new Map(input.providers.map((provider) => [
        buildQualifiedPluginContributionKey(provider.identity),
        provider,
    ]));
    const activationTargets = input.activationTargets ?? [];
    const runtimesByKey = new Map<string, ResolvedManagedProviderRuntime>();
    const catalogParsersByKey = new Map<string, ResolvedProviderCatalogParsers>();
    const usageParsersByKey = new Map<string, ResolvedProviderUsageParsers>();
    const costParsersByKey = new Map<string, ResolvedProviderRequestCostParser>();
    const batchByKey = new Map<string, ResolvedProviderBatch>();
    const refusedKeys = new Set<string>();
    const diagnosticsByPluginId: Record<string, readonly PluginCompatibilityDiagnostic[]> = {};

    /**
     * Fails one Provider contribution closed. The key is retired for the whole
     * projection so an earlier-accepted arm of the same contribution — or a
     * duplicate registration — can never leave a half-projected Provider.
     */
    function refuse(
        key: string,
        identity: PluginContributionIdentityV1,
        message: string,
    ): void {
        refusedKeys.add(key);
        const diagnostic: PluginCompatibilityDiagnostic = Object.freeze({
            code: 'plugin_activation_failed',
            message,
            contribution: identity,
        });
        const existing = diagnosticsByPluginId[identity.pluginId] ?? [];
        if (existing.some((entry) => (
            entry.code === diagnostic.code && entry.message === diagnostic.message
        ))) return;
        diagnosticsByPluginId[identity.pluginId] = Object.freeze([...existing, diagnostic]);
    }

    for (const entry of input.targetRegistrations) {
        if (entry.registration.family !== 'providers' || !input.isRegistrationCurrent(entry)) {
            continue;
        }
        const identity = createPluginContributionIdentity({
            pluginId: entry.pluginId,
            localId: entry.registration.localId,
        });
        const key = buildQualifiedPluginContributionKey(identity);
        const provider = providersByKey.get(key);
        if (!provider) {
            refuse(key, identity, `Provider runtime registration '${key}' has no matching Provider declaration`);
            continue;
        }
        const targets = activationTargets.filter((target) => (
            target.pluginId === entry.pluginId
            && (!target.account || deriveActivationTargetRegistrationRights(target).some((right) => (
                right.family === 'providers' && right.localId === entry.registration.localId
            )))
        ));
        if (targets.length !== 1) {
            refuse(key, identity, `Provider runtime registration '${key}' has no exact current activation target`);
            continue;
        }
        const target = targets[0]!;
        const targetProvider = target.manifest.contributes.providers.find(
            (candidate) => candidate.id === entry.registration.localId,
        );
        if (!targetProvider) {
            refuse(key, identity, `Provider runtime registration '${key}' has no matching current activation target declaration`);
            continue;
        }
        const sourceCustody = input.sourceCustodiesByPluginId.get(entry.pluginId);
        if (!sourceCustody) {
            refuse(key, identity, `Provider runtime registration '${key}' has no source custody`);
            continue;
        }
        const registered = entry.registration.value;
        // Account artifacts register catalog and usage parsers. The daemon owns Batch and request cost.
        if (!target.account && provider.definition.batch !== undefined) {
            if (!registered.batch || !isDeepStrictEqual(provider.definition.batch, targetProvider.batch) || batchByKey.has(key)) {
                refuse(key, identity, `Provider Batch registration '${key}' does not match its current declaration`);
                continue;
            }
            batchByKey.set(key, Object.freeze({ run: registered.batch,
                endpointTemplateId: provider.definition.batch.endpointTemplateId,
                isCurrent: () => input.isRegistrationCurrent(entry),
            }));
        }
        if (!target.account && (registered.requestCostParser !== undefined || provider.definition.requestCost !== undefined)) {
            if (!registered.requestCostParser || !provider.definition.requestCost
                || !isDeepStrictEqual(provider.definition.requestCost, targetProvider.requestCost)
                || costParsersByKey.has(key)) {
                refuse(key, identity, `Provider request cost parser registration '${key}' does not match its current declaration`);
                continue;
            }
            costParsersByKey.set(key, Object.freeze({
                parse: registered.requestCostParser,
                endpointTemplateIds: provider.definition.requestCost.endpointTemplateIds,
                activationOccurrenceId: entry.occurrenceId, sourceCustody,
                isCurrent: () => input.isRegistrationCurrent(entry),
            }));
        }

        if (registered.managedRuntime !== undefined) {
            if (provider.definition.managedRuntime?.kind !== 'managed') {
                refuse(key, identity, `Managed Provider runtime registration '${key}' has no matching managed declaration`);
                continue;
            }
            if (targetProvider.managedRuntime?.kind !== 'managed') {
                refuse(key, identity, `Managed Provider runtime registration '${key}' has no matching current activation target declaration`);
                continue;
            }
            const declaration = resolveProviderManagedRuntimeFromContributionV1({
                implementationIdentity: provider.identity,
                definition: { ...provider.definition, managedRuntime: provider.definition.managedRuntime },
                connectedAccountDeclarations: provider.connectedAccountDeclarations,
            });
            const targetDeclaration = resolveProviderManagedRuntimeFromContributionV1({
                implementationIdentity: provider.identity,
                definition: { ...targetProvider, managedRuntime: targetProvider.managedRuntime },
            });
            if (!isDeepStrictEqual(declaration, targetDeclaration)) {
                refuse(key, identity, `Managed Provider runtime registration '${key}' does not match the current activation target declaration`);
                continue;
            }
            if (runtimesByKey.has(key)) {
                refuse(key, identity, `Duplicate managed Provider runtime registration '${key}'`);
                continue;
            }
            runtimesByKey.set(key, Object.freeze({
                runtime: registered.managedRuntime,
                activationOccurrenceId: entry.occurrenceId,
                sourceCustody,
                isCurrent: () => input.isRegistrationCurrent(entry),
            }));
        }

        const registeredFormats = Object.keys(registered.catalogParsers ?? {}).sort();
        const registeredUsage = Object.keys(registered.usageParsers ?? {}).sort();
        const declaredUsage = readContributedProviderUsageParserIds(provider.definition as unknown as Readonly<Record<string, unknown>>);
        if (registeredUsage.length > 0 || declaredUsage.length > 0) {
            if (!isDeepStrictEqual(provider.definition.usageSources, targetProvider.usageSources)
                || !isDeepStrictEqual(registeredUsage, [...declaredUsage]) || usageParsersByKey.has(key)) {
                refuse(key, identity, `Provider usage parser registration '${key}' does not match its current declared usage sources`);
                continue;
            }
            usageParsersByKey.set(key, Object.freeze({
                parsersByFormat: registered.usageParsers!, activationOccurrenceId: entry.occurrenceId,
                sourceCustody, isCurrent: () => input.isRegistrationCurrent(entry),
            }));
        }
        if (registeredFormats.length > 0) {
            const declaredFormats = declaredContributedCatalogParserIds(provider.definition);
            const targetFormats = declaredContributedCatalogParserIds(
                targetProvider as unknown as ResolvedProviderContribution['definition'],
            );
            if (!isDeepStrictEqual(declaredFormats, targetFormats)) {
                refuse(key, identity, `Provider catalog format registration '${key}' does not match the current activation target declaration`);
                continue;
            }
            if (!isDeepStrictEqual(registeredFormats, [...declaredFormats])) {
                refuse(
                    key,
                    identity,
                    `Provider catalog format registration '${key}' does not implement its declared catalog formats: `
                    + `declared [${declaredFormats.join(', ')}], registered [${registeredFormats.join(', ')}]`,
                );
                continue;
            }
            if (catalogParsersByKey.has(key)) {
                refuse(key, identity, `Duplicate Provider catalog format registration '${key}'`);
                continue;
            }
            catalogParsersByKey.set(key, Object.freeze({
                parsersByFormat: registered.catalogParsers!,
                activationOccurrenceId: entry.occurrenceId,
                sourceCustody,
                isCurrent: () => input.isRegistrationCurrent(entry),
            }));
        }
    }

    for (const key of refusedKeys) {
        runtimesByKey.delete(key);
        catalogParsersByKey.delete(key);
        usageParsersByKey.delete(key);
        costParsersByKey.delete(key);
        batchByKey.delete(key);
    }

    const diagnostics = Object.freeze({ ...diagnosticsByPluginId });
    if (runtimesByKey.size === 0 && catalogParsersByKey.size === 0 && usageParsersByKey.size === 0 && costParsersByKey.size === 0 && batchByKey.size === 0) {
        return Object.freeze({ providers: input.providers, diagnosticsByPluginId: diagnostics });
    }

    return Object.freeze({
        providers: Object.freeze(input.providers.map((provider) => {
            const key = buildQualifiedPluginContributionKey(provider.identity);
            const managedRuntime = runtimesByKey.get(key);
            const catalogParsers = catalogParsersByKey.get(key);
            const usageParsers = usageParsersByKey.get(key);
            const requestCostParser = costParsersByKey.get(key);
            const batch = batchByKey.get(key);
            if (!managedRuntime && !catalogParsers && !usageParsers && !requestCostParser && !batch) return provider;
            return Object.freeze({
                ...provider,
                ...(managedRuntime ? { managedRuntime } : {}),
                ...(catalogParsers ? { catalogParsers } : {}),
                ...(usageParsers ? { usageParsers } : {}),
                ...(requestCostParser ? { requestCostParser } : {}),
                ...(batch ? { batch } : {}),
            });
        })),
        diagnosticsByPluginId: diagnostics,
    });
}
