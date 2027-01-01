import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { resolveBuiltInContributions } from '../resolveBuiltInContributions';
import { projectPublishedTargetSchemas } from '@happier-dev/cli-common/plugins/registration';
import { createResolvedContributionRegistry } from '../createResolvedContributionRegistry';
import { BUNDLED_FIRST_PARTY_PLUGIN_LOCATORS } from '../sources/generatedBundledPluginManifests';
import { BUNDLED_FIRST_PARTY_AGENT_REGISTRATION_BINDINGS } from '../sources/generatedBundledPlugins';
import { loadBundledPluginLocatorResult } from './locators';
import { hasDefaultBundledPluginPublication } from './publication';
import {
    PACKAGED_REGISTRY_FIELDS_PATH, PACKAGED_REGISTRY_PATH, restorePackagedRegistry,
    type PackagedRegistryData, type PackagedRegistryFile,
} from './packagedRegistry';
import { readPackagedRegistryInputs } from './packagedBundledAsset';
import { encodePackagedRegistryGraph, packRegistryRows } from './packagedRegistryGraph';

function encode(data: PackagedRegistryData, runtimeRoot: string, publish = false) {
    const executable = new Map<object, ReadonlySet<string>>([
        [data.registry, new Set(['resolveActionContribution'])],
    ]);
    for (const agent of data.registry.agents) {
        if (agent.catalogEntry) executable.set(agent.catalogEntry, new Set(['getCliAuthSpec', 'getCliCommandHandler']));
    }
    for (const plugin of new Set([...data.bundled.loadedPlugins, ...data.registry.pluginDeclarations ?? []])) {
        if (plugin.readCompiledAccountResourceIds) executable.set(plugin, new Set(['readCompiledAccountResourceIds']));
    }
    const schemas = publish ? projectPublishedTargetSchemas(
        data.registry.pluginContributionPoints ?? [], data.registry.targetedPluginContributions ?? [],
    ) : undefined;
    return encodePackagedRegistryGraph(data, runtimeRoot, executable, schemas);
}

export function writePackagedRegistry(
    runtimeRoot: string,
    locators = BUNDLED_FIRST_PARTY_PLUGIN_LOCATORS,
): void {
    // The staged package can hold fewer plugins than this checkout.
    const pluginIds = new Set(locators.map(({ pluginId }) => pluginId));
    const bindings = BUNDLED_FIRST_PARTY_AGENT_REGISTRATION_BINDINGS
        .filter(({ identity }) => pluginIds.has(identity.pluginId));
    // A package with a different publication closure keeps the existing live path.
    if (!hasDefaultBundledPluginPublication(runtimeRoot)) return;
    const inputs = readPackagedRegistryInputs(runtimeRoot, locators, bindings);
    assert(inputs, 'Packaged contribution registry requires a CLI build manifest');
    const bundled = loadBundledPluginLocatorResult(locators, [], bindings, undefined, undefined, undefined, runtimeRoot);
    assert.deepStrictEqual(bundled.pluginFailures, [], 'Cannot package a different bundled declaration closure');
    // Live occurrence admission creates its own reader when the runtime assigns occurrences.
    const { readAdmittedTargetedContributions: _liveAdmission, ...declarations } =
        createResolvedContributionRegistry(resolveBuiltInContributions(undefined, bundled));
    const registry = Object.freeze(declarations);
    const compiledAccountResourceIds = new Map(bundled.loadedPlugins.flatMap(plugin =>
        plugin.readCompiledAccountResourceIds ? [[plugin.pluginId, plugin.readCompiledAccountResourceIds()] as const] : []));
    const graph = encode({ bundled, registry, compiledAccountResourceIds }, runtimeRoot, true);
    const path = join(runtimeRoot, PACKAGED_REGISTRY_PATH);
    let offset = 0;
    const fieldRanges = graph.deferred.map(field => {
        const length = Buffer.byteLength(field);
        const range = [offset, length] as const;
        offset += length + 1;
        return range;
    });
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(join(runtimeRoot, PACKAGED_REGISTRY_FIELDS_PATH), graph.deferred.join('\n'));
    writeFileSync(path, JSON.stringify([inputs, {
        ...packRegistryRows(graph), fieldRanges,
    }] satisfies PackagedRegistryFile));
    const [storedInputs, storedGraph] = JSON.parse(readFileSync(path, 'utf8')) as PackagedRegistryFile;
    assert.equal(storedInputs, inputs);
    const restored = restorePackagedRegistry(storedGraph, runtimeRoot);
    assert.deepStrictEqual(encode(restored, runtimeRoot), graph, 'Packaged declaration graph differs from its builders');
    for (const agent of registry.agents) {
        const loaded = restored.registry.catalogEntriesById[agent.id];
        assert.equal(typeof loaded?.getCliAuthSpec, typeof agent.catalogEntry?.getCliAuthSpec);
        assert.equal(typeof loaded?.getCliCommandHandler, typeof agent.catalogEntry?.getCliCommandHandler);
    }
    for (const plugin of restored.registry.pluginDeclarations ?? []) {
        assert.equal(typeof plugin.readCompiledAccountResourceIds,
            compiledAccountResourceIds.has(plugin.pluginId) ? 'function' : 'undefined');
        assert.deepStrictEqual(plugin.readCompiledAccountResourceIds?.(), compiledAccountResourceIds.get(plugin.pluginId));
    }
    for (const action of registry.actions ?? []) {
        assert(action.identity, 'Packaged action has no identity');
        assert.equal(restored.registry.resolveActionContribution?.(action.identity).status, 'available');
    }
}
