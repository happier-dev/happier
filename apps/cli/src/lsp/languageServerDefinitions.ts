import { posix } from 'node:path';
import type { ManagedExecutableRef } from '@happier-dev/protocol';
import { isExecutableManagedDependency } from '@/plugins/projection/registry/managedDependencyExecutables';
import { buildQualifiedPluginContributionKey, qualifyPluginContributionReferenceV1 } from '@happier-dev/protocol/plugins/contribution-identity';
import { readCurrentContributionRegistry } from '@/agent/catalog/snapshot';
import type { ResolvedContributionRegistry, ResolvedLanguageServerContribution } from '@/plugins/projection/registry/types';

export type LanguageServerDefinition = Readonly<Omit<ResolvedLanguageServerContribution['definition'], 'id' | 'languageIds' | 'filePatterns' | 'rootMarkers' | 'args'> & {
    id: string;
    pluginId: string;
    pluginVersion?: string;
    manifestPath: string;
    languageIds: Readonly<Record<string, string>>;
    filePatterns?: readonly string[];
    rootMarkers?: readonly string[];
    args: readonly string[];
}>;

export type LanguageServerDefinitions = Readonly<{
    readLanguageServerDefinitions(): readonly LanguageServerDefinition[];
    findDefinitionsForDocument(input: Readonly<{ languageId: string | null; path: string }>): readonly LanguageServerDefinition[];
}>;

export function resolveLanguageServerDocumentLanguageId(
    definition: Pick<LanguageServerDefinition, 'languageIds'>,
    languageId: string | null,
): string | null {
    if (languageId !== null && Object.hasOwn(definition.languageIds, languageId))
        return definition.languageIds[languageId];
    // File patterns admit languages unknown to the host's highlighter. A single
    // declared LSP id is authoritative; several different ids cannot be inferred.
    const languageIds = new Set(Object.values(definition.languageIds));
    return languageIds.size === 1 ? languageIds.values().next().value! : null;
}

/** Read declared PATH names without resolving or installing anything on this Machine. */
export function readLanguageServerCommandNames(
    registry: ResolvedContributionRegistry | null | undefined, pluginId: string, executable: ManagedExecutableRef,
): readonly string[] {
    if (executable.kind === 'packaged-runtime-binary') return [executable.executableBaseName];
    const key = buildQualifiedPluginContributionKey(qualifyPluginContributionReferenceV1(executable.id, pluginId));
    if (executable.kind === 'systemTool') return registry?.systemToolsById?.get(key)?.definition.executableNames ?? [];
    const dependency = registry?.managedDependenciesByKey?.get(key);
    if (!dependency) return [];
    if (isExecutableManagedDependency(dependency)) return dependency.definition.binary.commands;
    const command = 'executable' in dependency.definition ? dependency.definition.executable : undefined;
    return typeof command === 'string' ? [command] : [];
}

const EMPTY_LANGUAGE_SERVER_DEFINITIONS: readonly LanguageServerDefinition[] = Object.freeze([]);

export function createLanguageServerDefinitions(options: Readonly<{
    readCurrentContributionRegistry: () => ResolvedContributionRegistry | null | undefined;
}>): LanguageServerDefinitions {
    let cachedContributions: readonly ResolvedLanguageServerContribution[] | undefined;
    let cachedDefinitions: readonly LanguageServerDefinition[] = EMPTY_LANGUAGE_SERVER_DEFINITIONS;

    const readLanguageServerDefinitions = (): readonly LanguageServerDefinition[] => {
        const contributions = options.readCurrentContributionRegistry()?.languageServers;
        if (!contributions || contributions.length === 0) {
            cachedContributions = contributions;
            cachedDefinitions = EMPTY_LANGUAGE_SERVER_DEFINITIONS;
            return EMPTY_LANGUAGE_SERVER_DEFINITIONS;
        }
        if (contributions === cachedContributions) {
            return cachedDefinitions;
        }
        const definitions = Object.freeze(contributions.map(contribution => Object.freeze({
            ...contribution.definition,
            id: buildQualifiedPluginContributionKey(contribution.identity),
            pluginId: contribution.pluginId,
            ...(contribution.pluginVersion === undefined ? {} : { pluginVersion: contribution.pluginVersion }),
            manifestPath: contribution.manifestPath,
        })));
        cachedContributions = contributions;
        cachedDefinitions = definitions;
        return definitions;
    };
    const findDefinitionsForDocument = (input: Readonly<{ languageId: string | null; path: string }>): readonly LanguageServerDefinition[] => {
        const path = input.path.replace(/\\/gu, '/');
        return readLanguageServerDefinitions().filter(definition => (
            input.languageId !== null && Object.hasOwn(definition.languageIds, input.languageId)
            || definition.filePatterns?.some(pattern => posix.matchesGlob(path, pattern)
                || !pattern.includes('/') && posix.matchesGlob(posix.basename(path), pattern)))
            && resolveLanguageServerDocumentLanguageId(definition, input.languageId) !== null);
    };
    return { readLanguageServerDefinitions, findDefinitionsForDocument };
}

const currentDefinitions = createLanguageServerDefinitions({ readCurrentContributionRegistry });

export function readLanguageServerDefinitions(): readonly LanguageServerDefinition[] {
    return currentDefinitions.readLanguageServerDefinitions();
}

export function findDefinitionsForDocument(input: Readonly<{ languageId: string | null; path: string }>): readonly LanguageServerDefinition[] {
    return currentDefinitions.findDefinitionsForDocument(input);
}
