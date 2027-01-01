import { accessSync, closeSync, openSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { resolveCliRuntimeRootPath } from '@/packagedRuntime/assets/resolveCliRuntimeAssetPath';
import { resolveAuthoritativeRuntimeAuthority } from '@/packagedRuntime/authoritativeRuntimeRoot';
import { logger } from '@/ui/logger';

import { createNativeAgentCliAuthLoader } from '../agentCliMetadata';
import { projectAgentCliSessionCommandCatalogEntry } from '../agentCliSessionCommandCatalogEntry';
import { bindResolvedActionContribution } from '../actions';
import type { ResolvedCatalogEntry, ResolvedContributionRegistry } from '../types';
import type { loadBundledPluginLocatorResult } from './locators';
import { decodePackagedRegistryGraph, readEncodedDeclarationField, type packRegistryRows } from './packagedRegistryGraph';
import { readBundledDeclarationUtf8Range } from './declarationAssetFormat.mjs';
import { readPackagedRegistryInputs } from './packagedBundledAsset';
import { hasDefaultBundledPluginPublication } from './publication';

export const PACKAGED_REGISTRY_PATH = 'assets/bundled-plugin-manifests/resolved-registry.v3.json';
export const PACKAGED_REGISTRY_FIELDS_PATH = 'assets/bundled-plugin-manifests/resolved-registry-fields.v2.jsonl';

export type ProcessRoleContributions = Pick<ResolvedContributionRegistry,
    'catalogEntriesById' | 'agentDefinitionsById' | 'systemToolsById' | 'managedDependenciesByKey' | 'mcpServers'>;

export type PackagedRegistryData = Readonly<{
    bundled: ReturnType<typeof loadBundledPluginLocatorResult>;
    registry: ResolvedContributionRegistry;
    compiledAccountResourceIds: ReadonlyMap<string, readonly string[] | null>;
}>;
type PackagedFieldRange = readonly [offset: number, length: number];
type PackagedRegistryIndex = ReturnType<typeof packRegistryRows> & Readonly<{
    fieldRanges: readonly PackagedFieldRange[];
}>;
export type PackagedRegistryFile = readonly [inputs: string, graph: PackagedRegistryIndex];

function readPackagedField(runtimeRoot: string, [offset, length]: PackagedFieldRange): unknown {
    const fd = openSync(join(runtimeRoot, PACKAGED_REGISTRY_FIELDS_PATH), 'r');
    try {
        return readEncodedDeclarationField(readBundledDeclarationUtf8Range(fd, offset, length), runtimeRoot);
    } finally {
        closeSync(fd);
    }
}

function createPackagedFieldReader(runtimeRoot: string, range: PackagedFieldRange): () => unknown {
    return () => readPackagedField(runtimeRoot, range);
}

// Runtime callbacks outlive decoding. Bind them in a scope that cannot reach the encoded rows.
function bindRestoredRegistry(raw: unknown): void {
    // The build checks round-trip equality before publishing this same-build asset.
    const { bundled, registry, compiledAccountResourceIds } = raw as PackagedRegistryData;
    Object.assign(registry, {
        resolveActionContribution: bindResolvedActionContribution(registry),
    });
    for (const plugin of new Set([...bundled.loadedPlugins, ...registry.pluginDeclarations ?? []])) {
        if (compiledAccountResourceIds.has(plugin.pluginId)) {
            const resourceIds = compiledAccountResourceIds.get(plugin.pluginId) ?? null;
            Object.assign(plugin, { readCompiledAccountResourceIds: () => resourceIds });
        }
    }
    for (const agent of registry.agents) {
        const entry = agent.catalogEntry;
        if (!entry) continue;
        const live: Partial<ResolvedCatalogEntry> = {
            ...(Object.hasOwn(entry, 'getCliAuthSpec') && agent.cliMetadata
                ? { getCliAuthSpec: createNativeAgentCliAuthLoader(agent.cliMetadata) }
                : {}),
            ...(Object.hasOwn(entry, 'getCliCommandHandler')
                ? projectAgentCliSessionCommandCatalogEntry({
                    agentId: agent.id, cliSubcommand: entry.cliSubcommand,
                    sessionFlags: agent.cliMetadata?.commandPolicy?.sessionFlags,
                })
                : {}),
        };
        Object.assign(entry, live);
    }
}

export function restorePackagedRegistry(graph: PackagedRegistryIndex, runtimeRoot: string): PackagedRegistryData {
    return decodePackagedRegistryGraph(graph, runtimeRoot, bindRestoredRegistry, index => {
        const range = graph.fieldRanges[index];
        if (!range) throw new Error('Missing packaged declaration field');
        return createPackagedFieldReader(runtimeRoot, range);
    }) as PackagedRegistryData;
}

function openPackagedRegistry(): PackagedRegistryData | undefined {
    const authority = resolveAuthoritativeRuntimeAuthority({ moduleUrl: import.meta.url });
    if (authority?.provenance === 'source-module' || authority?.provenance === 'source-snapshot') return;
    const runtimeRoot = resolveCliRuntimeRootPath();
    let bytes: string | undefined;
    try {
        bytes = readFileSync(join(runtimeRoot, PACKAGED_REGISTRY_PATH), 'utf8');
        const [inputs, graph] = JSON.parse(bytes) as PackagedRegistryFile;
        if (inputs !== readPackagedRegistryInputs(runtimeRoot) || !hasDefaultBundledPluginPublication()) return;
        accessSync(join(runtimeRoot, PACKAGED_REGISTRY_FIELDS_PATH));
        return restorePackagedRegistry(graph, runtimeRoot);
    } catch (error) {
        if (bytes === undefined && (error as NodeJS.ErrnoException).code === 'ENOENT') return;
        logger.debug('[plugins] Falling back to live bundled declarations');
        return undefined;
    }
}

let packaged: PackagedRegistryData | null | undefined;

/** The build, installed publication and bundled declarations are immutable for this process. */
export function readPackagedRegistryData(access: 'load' | 'loaded' = 'load'): PackagedRegistryData | undefined {
    if (packaged === undefined && access === 'load') packaged = openPackagedRegistry() ?? null;
    return packaged ?? undefined;
}

export function readPackagedContributionRegistry(): ResolvedContributionRegistry | undefined {
    return readPackagedRegistryData()?.registry;
}
