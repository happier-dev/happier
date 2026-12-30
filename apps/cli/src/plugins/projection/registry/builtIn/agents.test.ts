import { readFileSync } from 'node:fs';

import {
    getAgentCliRuntimeSpec,
    getAllAgentDefinitionContracts,
    isBundledAgentId,
} from '@happier-dev/agents';
import { createPluginContributionIdentity } from '@happier-dev/protocol';
import { buildQualifiedPluginContributionKey, qualifyPluginContributionReferenceV1 } from '@happier-dev/protocol/plugins/contribution-identity';
import { describe, expect, it } from 'vitest';

import { readSuppressedConnectedServiceKeys } from '@/providers/spawn/authorize';

import * as builtInAgentProjection from './agents';
import { projectBuiltInAgents } from './agents';
import type { ResolvedAgentContribution } from '../types';
import { projectAgentCliSessionCommandCatalogEntry } from '../agentCliSessionCommandCatalogEntry';
import { projectManifestAgentContribution } from '../projectManifestAgentContribution';
import { PLUGIN_MANIFEST as CUSTOM_ACP_MANIFEST } from '../../../../../../../packages/plugins/custom-acp/src/manifest';
import { PLUGIN_MANIFEST as QWEN_MANIFEST } from '../../../../../../../packages/plugins/qwen/src/manifest';
import { BUNDLED_FIRST_PARTY_PLUGIN_LOCATORS } from '../sources/generatedBundledPluginManifests';
import { loadBundledPluginLocatorResult } from './locators';
import { BUNDLED_FIRST_PARTY_AGENT_REGISTRATION_BINDINGS } from '../sources/generatedBundledPlugins';
import { normalizePluginManifestV2 } from '../../../manifest/normalize';
import { projectLoadedPluginContributes } from '../fullProjection';

function manifestAgents(): readonly ResolvedAgentContribution[] {
    return getAllAgentDefinitionContracts().map((definition) => {
        if (!isBundledAgentId(definition.id)) {
            throw new Error(`Unexpected non-canonical built-in Agent '${definition.id}'`);
        }
        return {
            id: definition.id,
            provenance: 'first_party',
            source: { kind: 'bundled' },
            definition: { kindVersion: 1, id: definition.id, ownedBackendIds: [] },
            runtimeSpec: getAgentCliRuntimeSpec(definition.id),
            catalogEntry: {
                id: definition.id,
                cliSubcommand: definition.id,
                vendorResumeSupport: 'unsupported',
            },
            richDefinition: {
                provenance: 'first_party',
                definition: {
                    id: definition.id,
                    title: definition.id,
                    runtime: { kind: 'custom' },
                    primary: 'sessions',
                    capabilities: {
                        sessions: {
                            open: ['create'],
                            delivery: ['newTurn'],
                            cancel: true,
                        },
                    },
                },
            },
            pluginId: `happier.agent.${definition.id.toLowerCase()}`,
            manifestPath: `bundled:happier.agent.${definition.id.toLowerCase()}`,
            daemonEntryPath: `@happier-dev/plugins-${definition.id.toLowerCase()}`,
            sourceSpec: {
                kind: 'bundled',
                locator: `@happier-dev/plugins-${definition.id.toLowerCase()}`,
                trustPolicy: 'local_trusted',
                installPolicy: 'link',
            },
        };
    });
}

describe('built-in Agent projection overlays', () => {
    it('binds declared native Agent CLIs to their system tools rather than a separate PATH lookup', () => {
        const bundled = loadBundledPluginLocatorResult(BUNDLED_FIRST_PARTY_PLUGIN_LOCATORS, [], BUNDLED_FIRST_PARTY_AGENT_REGISTRATION_BINDINGS);
        const missingBindings = bundled.loadedPlugins.flatMap(plugin => plugin.manifest.contributes.agents.flatMap(agent => {
            const binaryName = agent.cli?.executable.binaryName;
            if (!binaryName) return [];
            const tools = plugin.manifest.contributes.systemTools.filter(tool => tool.executableNames.includes(binaryName));
            if (tools.length === 0) return [];
            return tools.some(tool => tool.id === agent.catalog?.agentCliSystemTool?.toolId)
                ? [] : [`${plugin.pluginId}/${agent.id}`];
        }));
        expect(missingBindings).toEqual([]);
    });

    it('suppresses bundled Agent model accounts while keeping independent accounts available', () => {
        const bundled = loadBundledPluginLocatorResult(BUNDLED_FIRST_PARTY_PLUGIN_LOCATORS, [], BUNDLED_FIRST_PARTY_AGENT_REGISTRATION_BINDINGS);
        const retainedAccounts = bundled.loadedPlugins.flatMap(({ pluginId, manifest }) =>
            manifest.contributes.agents.flatMap(agent => {
                if (!agent.providerRequirements) return [];
                const suppressed = readSuppressedConnectedServiceKeys(agent.providerRequirements.authIsolation.suppressConnectedServiceIds);
                return (agent.connectedAccounts ?? []).flatMap(({ purpose, service }) => {
                    const serviceKey = buildQualifiedPluginContributionKey(qualifyPluginContributionReferenceV1(service, pluginId));
                    return suppressed.has(serviceKey) ? [] : [`${pluginId}/${agent.id}: ${purpose}`];
                });
            }));
        expect(retainedAccounts.sort()).toEqual([
            'happier.agent.copilot/copilot: github-copilot', // GitHub sign-in is also used with custom Providers.
            'happier.agent.kilo/kilo: kilo-cloud', // Connects to cloud Sessions.
        ]);
    });

    it('projects admitted generated manifest Agents against their generated registration bindings', () => {
        const bundled = loadBundledPluginLocatorResult(BUNDLED_FIRST_PARTY_PLUGIN_LOCATORS, [], BUNDLED_FIRST_PARTY_AGENT_REGISTRATION_BINDINGS);
        const manifests = projectLoadedPluginContributes({
            loadResult: { loadedPlugins: bundled.loadedPlugins, diagnosticsByPluginId: {} },
            provenance: 'first_party', admittedGraph: bundled.admittedGraph,
        }).agents ?? [];
        const projected = projectBuiltInAgents({
            manifestAgents: manifests,
            registrationBindings: BUNDLED_FIRST_PARTY_AGENT_REGISTRATION_BINDINGS,
        });
        expect(projected.find((agent) => agent.id === 'antigravity')).toMatchObject({
            identity: { pluginId: 'happier.agent.antigravity', localId: 'antigravity' },
            runtimeSpec: { binaryName: 'agy' },
        });
        expect(projected.map((agent) => agent.id)).toEqual(
            BUNDLED_FIRST_PARTY_AGENT_REGISTRATION_BINDINGS
                .filter((binding) => binding.registrationFamily === 'agents'
                    && bundled.loadedPlugins.some(plugin => plugin.pluginId === binding.identity.pluginId))
                .map((binding) => binding.implementationOwnerId),
        );
    });
    it('keeps a declared bundled Agent without native CLI metadata alongside native CLI Agents', () => {
        const manifestAgents = [CUSTOM_ACP_MANIFEST, QWEN_MANIFEST].map((manifest) => projectManifestAgentContribution({
            definition: normalizePluginManifestV2(manifest).contributes.agents![0]!,
            pluginId: manifest.id,
            provenance: 'first_party',
            source: { kind: 'bundled' },
        }));
        const projected = projectBuiltInAgents({ manifestAgents, registrationBindings: [] });
        expect(projected.find(agent => agent.identity?.pluginId === CUSTOM_ACP_MANIFEST.id)).toMatchObject({
            runtimeSpec: null,
            cliMetadata: null,
            catalogEntry: { cliSubcommand: 'custom-acp' },
        });
        expect(projected.find(agent => agent.identity?.pluginId === QWEN_MANIFEST.id)?.runtimeSpec?.binaryName).toBe('qwen');
    });
    it('does not publish a parallel built-in Agent runtime projection', () => {
        expect(builtInAgentProjection).not.toHaveProperty('projectBuiltInAgentRuntimes');
    });

    it('builds the bundled session command through the canonical catalog-entry hook owner', () => {
        const source = readFileSync(new URL('./agents.ts', import.meta.url), 'utf8');

        expect(source).not.toMatch(/createAgentRuntimeCatalogEntryHooks/);
        expect(source).not.toMatch(/runBackendSessionCliCommand/);
        expect(source).not.toMatch(/getAllAgentCatalogDefinitions/);
        expect(source).not.toMatch(/core\.cliSubcommand/);
        expect(source).not.toMatch(/core\.resume\.vendorResume/);
    });

    it('uses registration bindings only to join manifest identity to canonical Agent identity', () => {
        const manifests = manifestAgents();
        const pi = manifests.find((entry) => entry.id === 'pi')!;
        const agents = projectBuiltInAgents({
            manifestAgents: manifests,
            registrationBindings: [{
                identity: createPluginContributionIdentity({
                    pluginId: pi.pluginId!,
                    localId: pi.id,
                }),
                implementationOwnerId: pi.id,
                registrationFamily: 'agents',
            }],
        });

        expect(agents.find((entry) => entry.id === 'pi')).toMatchObject({
            pluginId: pi.pluginId,
            richDefinition: { provenance: 'first_party' },
        });
        expect(agents.find((entry) => entry.id === 'pi')?.catalogEntry)
            .not.toHaveProperty('verifyResumeReachable');
    });

    it('keeps a bundled public manifest Agent even when no private compatibility contract names it', () => {
        const manifests = manifestAgents();
        const template = manifests[0]!;
        const manifestOnly: ResolvedAgentContribution = {
            ...template,
            id: 'manifest-only',
            identity: createPluginContributionIdentity({
                pluginId: 'happier.agent.manifest-only',
                localId: 'manifest-only',
            }),
            pluginId: 'happier.agent.manifest-only',
            definition: {
                kindVersion: 1,
                id: 'manifest-only',
                ownedBackendIds: [],
            },
            runtimeSpec: {
                ...template.runtimeSpec!,
                id: 'manifest-only',
            },
            catalogEntry: {
                ...template.catalogEntry!,
                id: 'manifest-only',
                cliSubcommand: 'manifest-only',
            },
            richDefinition: {
                provenance: 'first_party',
                definition: {
                    ...template.richDefinition!.definition,
                    id: 'manifest-only',
                    title: 'Manifest-only Agent',
                },
            },
        };

        const agents = projectBuiltInAgents({
            manifestAgents: [...manifests, manifestOnly],
            registrationBindings: [{
                identity: manifestOnly.identity!,
                implementationOwnerId: 'manifest-only',
                registrationFamily: 'agents',
            }],
        });

        expect(agents.find((entry) => entry.id === 'manifest-only')).toMatchObject({
            pluginId: 'happier.agent.manifest-only',
            provenance: 'first_party',
            richDefinition: {
                provenance: 'first_party',
                definition: { id: 'manifest-only' },
            },
        });
    });

    it('joins host identity facts without replacing public manifest catalog facts', () => {
        const manifests = manifestAgents();
        const first = manifests[0]!;
        const authored = {
            ...first,
            catalogEntry: {
                ...first.catalogEntry!,
                cliSubcommand: 'manifest-authored-command',
                vendorResumeSupport: 'experimental' as const,
                ...projectAgentCliSessionCommandCatalogEntry({
                    agentId: first.id,
                    cliSubcommand: 'manifest-authored-command',
                }),
            },
        };
        const agents = projectBuiltInAgents({
            manifestAgents: [authored, ...manifests.slice(1)],
            registrationBindings: [{
                identity: createPluginContributionIdentity({
                    pluginId: authored.pluginId!,
                    localId: authored.id,
                }),
                implementationOwnerId: authored.id,
                registrationFamily: 'agents',
            }],
        });
        expect(agents.map((entry) => entry.id)).toEqual(
            getAllAgentDefinitionContracts().map((entry) => entry.id),
        );
        expect(agents[0]).toMatchObject({
            pluginId: authored.pluginId,
            provenance: 'first_party',
            source: { kind: 'bundled' },
            richDefinition: { provenance: 'first_party' },
            catalogEntry: {
                cliSubcommand: 'manifest-authored-command',
                vendorResumeSupport: 'experimental',
            },
        });
        expect(agents[0]?.catalogEntry?.getCliCommandHandler).toBeTypeOf('function');
    });

    it('does not synthesize a bundled Agent from a private compatibility contract', () => {
        const manifests = manifestAgents().slice(1);
        expect(projectBuiltInAgents({
            manifestAgents: manifests,
            registrationBindings: [],
        }).map((agent) => agent.id)).toEqual(manifests.map((agent) => agent.id));
    });

    it('does not resurrect an excluded manifest from its executable bundled registration', () => {
        const manifests = manifestAgents();
        const missing = manifests[0]!;
        expect(projectBuiltInAgents({
            manifestAgents: manifests.slice(1),
            registrationBindings: [{
                identity: createPluginContributionIdentity({
                    pluginId: missing.pluginId!,
                    localId: missing.id,
                }),
                implementationOwnerId: missing.id,
                registrationFamily: 'agents',
            }],
        }).map(agent => agent.id)).toEqual(manifests.slice(1).map(agent => agent.id));
    });

    it('fails closed when a bundled manifest owner lacks projected CLI metadata', () => {
        const first = projectManifestAgentContribution({
            definition: normalizePluginManifestV2(QWEN_MANIFEST).contributes.agents![0]!, pluginId: QWEN_MANIFEST.id,
            provenance: 'first_party', source: { kind: 'bundled' },
        });
        expect(() => projectBuiltInAgents({
            manifestAgents: [{
                ...first,
                runtimeSpec: null,
            }],
            registrationBindings: [],
        })).toThrow(/Missing bundled manifest CLI metadata/);
    });

    it('fails closed when a bundled manifest owner lacks its catalog projection', () => {
        const manifests = manifestAgents();
        const first = manifests[0]!;
        expect(() => projectBuiltInAgents({
            manifestAgents: [{
                ...first,
                catalogEntry: null,
            }, ...manifests.slice(1)],
            registrationBindings: [],
        })).toThrow(/Missing bundled manifest catalog projection/);
    });

    it('maps a manifest-local Agent id to its canonical implementation owner', () => {
        const manifests = manifestAgents().map((manifest) => manifest.id === 'ohMyPi'
            ? {
                ...manifest,
                id: 'ohmypi',
                definition: { ...manifest.definition, id: 'ohmypi' },
                catalogEntry: manifest.catalogEntry
                    ? { ...manifest.catalogEntry, id: 'ohmypi', cliSubcommand: 'ohmypi' }
                    : null,
            }
            : manifest);
        const owner = manifests.find((manifest) => manifest.id === 'ohmypi')!;

        const agents = projectBuiltInAgents({
            manifestAgents: manifests,
            registrationBindings: [{
                identity: createPluginContributionIdentity({
                    pluginId: owner.pluginId!,
                    localId: 'ohmypi',
                }),
                implementationOwnerId: 'ohMyPi',
                registrationFamily: 'agents',
            }],
        });
        const projectedOwner = agents.find((agent) => agent.id === 'ohMyPi');

        expect(projectedOwner).toMatchObject({
            id: 'ohMyPi',
            pluginId: owner.pluginId,
            definition: { id: 'ohMyPi' },
            catalogEntry: { id: 'ohMyPi', cliSubcommand: 'ohmypi' },
        });
        expect(projectedOwner?.richDefinition?.definition.id).toBe('ohMyPi');
    });
});
