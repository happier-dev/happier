import { computePluginManifestDigestV2 } from '@happier-dev/protocol/plugins/manifest/digest';
import type { LoadedPlugin } from '@/plugins/discovery/load/installed';
import { loadCurrentBundledPluginLocatorResult } from '@/plugins/projection/registry/builtIn/locators';
import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { projectLoadedPluginContributes } from '@/plugins/projection/registry/fullProjection';
import { admitPluginContributionGraph } from '@/plugins/projection/registry/normalize/admission';
import type { ResolvedContributionRegistry } from '@/plugins/projection/registry/types';
import { collectAccountActivationTargets, type ActivationTarget } from './lifecycle/activation/targets';

type SelectedDeclaration = Readonly<{ declaration: LoadedPlugin; custodyId: string }>;
type AccountContributionRegistry = ResolvedContributionRegistry & Readonly<{
    activationTargets: readonly ActivationTarget[];
}>;
const MAX_PROJECTIONS_PER_HOST = 32;
// Keep the current declaration projections alongside their host declaration generation.
// Request-owned custody, credentials and activation are resolved by the caller.
const currentProjectionByHost = new WeakMap<ResolvedContributionRegistry, Map<string, AccountContributionRegistry>>();
const bundledOnlyAccountProjectionByAdmittedGraph = new WeakMap<object, AccountContributionRegistry>();
const manifestDigestByManifest = new WeakMap<object, string>();

function readCachedManifestDigest(manifest: LoadedPlugin['manifest']): string {
    const cached = manifestDigestByManifest.get(manifest);
    if (cached !== undefined) return cached;
    const computed = computePluginManifestDigestV2(manifest);
    manifestDigestByManifest.set(manifest, computed);
    return computed;
}

export function projectAccountContributionRegistry(input: Readonly<{
    host: ResolvedContributionRegistry;
    accountScopeKey: string;
    selected: readonly SelectedDeclaration[];
}>): AccountContributionRegistry {
    const generation = JSON.stringify([input.accountScopeKey, input.selected.map(({ declaration, custodyId }) => [
        declaration.pluginId, custodyId, declaration.pluginRootPath,
        // Release custody already pins archive bytes. A bundled coordinate can
        // keep its version while its publisher-admitted declaration changes.
        declaration.sourceSpec.kind === 'bundled' ? readCachedManifestDigest(declaration.manifest) : null,
        // Portable releases can gain a compiler graph for an existing slot.
        declaration.generatedUiArtifactsManifest?.entries.map(entry => [entry.artifactId, entry.tier, entry.entry, entry.digest]),
    ])]);
    let projections = currentProjectionByHost.get(input.host);
    const cached = projections?.get(generation);
    if (cached) return cached;

    const bundled: LoadedPlugin[] = [];
    const portable: LoadedPlugin[] = [];
    for (const { declaration } of input.selected) {
        (declaration.sourceSpec.kind === 'bundled' ? bundled : portable).push(declaration);
    }
    const bundledLocator = loadCurrentBundledPluginLocatorResult();
    const hostAdmittedSet = new Set(bundledLocator.loadedPlugins);
    const allBundledMatchHostAdmitted = bundled.length === bundledLocator.loadedPlugins.length
        && bundled.every(declaration => hostAdmittedSet.has(declaration));
    const hostBundledCount = (input.host.pluginDeclarations ?? []).filter(plugin => plugin.sourceSpec.kind === 'bundled').length;
    const bundledReferenceGraph = bundled.length > 0 && bundled.length < hostBundledCount
        ? bundledLocator.admittedGraph
        : undefined;
    const bundledGraph = allBundledMatchHostAdmitted
        ? bundledLocator.admittedGraph
        : bundled.length > 0
            ? admitPluginContributionGraph({
                loadedPlugins: bundled,
                ...(bundledReferenceGraph ? { referenceGraph: bundledReferenceGraph } : {}),
            })
            : { loadedPlugins: [], diagnosticsByPluginId: {}, unavailablePlugins: [] };
    const portableGraph = portable.length > 0
        ? admitPluginContributionGraph({
            loadedPlugins: portable,
            referenceGraph: bundledLocator.admittedGraph,
        })
        : { loadedPlugins: [], diagnosticsByPluginId: {}, unavailablePlugins: [] };
    const bundledOnlyFullAdmitted = allBundledMatchHostAdmitted && portable.length === 0;
    let contributes = bundledOnlyFullAdmitted
        ? bundledOnlyAccountProjectionByAdmittedGraph.get(bundledLocator.admittedGraph)
        : undefined;
    if (!contributes) {
        // Bundled declarations stand on their own, while a portable declaration
        // can still reference the host's admitted bundled universe.
        const loadedPlugins = bundledOnlyFullAdmitted
            ? bundledGraph.loadedPlugins
            : [...bundledGraph.loadedPlugins, ...portableGraph.loadedPlugins];
        const registry = createResolvedContributionRegistry(projectLoadedPluginContributes(
            bundledOnlyFullAdmitted
                ? {
                    provenance: 'first_party',
                    loadResult: { loadedPlugins, diagnosticsByPluginId: {} },
                    admittedGraph: bundledGraph,
                }
                : {
                    provenance: plugin => plugin.sourceSpec.kind === 'bundled' ? 'first_party' : 'external',
                    loadResult: { loadedPlugins, diagnosticsByPluginId: {} },
                    admittedGraph: {
                        loadedPlugins,
                        diagnosticsByPluginId: { ...bundledGraph.diagnosticsByPluginId, ...portableGraph.diagnosticsByPluginId },
                        unavailablePlugins: [...(bundledGraph.unavailablePlugins ?? []), ...(portableGraph.unavailablePlugins ?? [])],
                    },
                },
        ));
        contributes = Object.freeze({
            ...registry,
            agents: Object.freeze([]),
            resources: Object.freeze(registry.resources.filter(resource => 'execution' in resource.definition
                && resource.definition.execution?.target === 'account')),
            activationTargets: collectAccountActivationTargets(registry),
        });
        if (bundledOnlyFullAdmitted) {
            bundledOnlyAccountProjectionByAdmittedGraph.set(bundledLocator.admittedGraph, contributes);
        }
    }
    if (!projections) {
        projections = new Map();
        currentProjectionByHost.set(input.host, projections);
    } else if (projections.size >= MAX_PROJECTIONS_PER_HOST) {
        const oldestKey = projections.keys().next().value;
        if (oldestKey !== undefined) projections.delete(oldestKey);
    }
    projections.set(generation, contributes);
    return contributes;
}
