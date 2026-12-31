import { realpath } from 'node:fs/promises';
import { join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { isRuntimeCheckedExperimentalVendorResume } from '@happier-dev/agents/manifest';
import { createNativeAgentCliAuthSpec } from '../../projection/registry/agentCliMetadata';

import type { AgentRuntimeFactory } from '@happier-dev/plugin-sdk/agents/runtime';
import type { ParsedPluginAgentContributionV2 } from '@happier-dev/protocol/plugins/contributions/agentContributionV2';
import type {
    AgentExternalSessionsContribution,
} from '@happier-dev/plugin-sdk/sessions/external';

import {
    normalizePluginDeclarativeAcpRuntime,
} from '@/agent/acp/runtime/definition/plugin';
import { defaultCanImportFirstPartyPluginSource } from '@/packagedRuntime/firstPartySourceRuntime';

import type { PluginStorePaths } from '../../store/paths';
import type { CanonicalPluginManifest } from '../../manifest/types';
import { resolvePluginDaemonEntryPath } from '../../manifest/daemonEntry';
import {
    resolveAgentContributionQualifiedId,
    resolveContributedAgentRoutingId,
} from '../../projection/registry/agentRoutingIdentity';
import {
    readValidatedAgentSessionRunnerFactories,
    assertContainedRegularGenerationFile,
} from '../../store/registry/generationStore';
import { loadVerifiedPluginModule, resolvePluginModuleLoadMode, type PluginModuleNamespace } from '../loadPluginModule';
import type { AgentCatalogEntry, VendorResumeSupportFn } from '@/agent/catalog/types';
import { projectManifestAgentContribution } from '../../projection/registry/projectManifestAgentContribution';
import { projectAgentConnectedAccountLaunchCatalogEntry, projectAgentExperimentalVendorResumeSupportCatalogEntry, projectAgentProviderCliAttachCatalogEntry, projectAgentRuntimeInputCapacityCatalogEntry, projectAgentTerminalPromptSubmitVerificationCatalogEntry } from '../../projection/registry/agentCatalogEntryHooks';
import { resolveAgentPluginSettingsFromService } from '../agentPluginSettings';
import { activateContributionModule } from '../lifecycle/activation/activateContributionModule';
import { resolvePluginAuthorStagingModule } from '../../authoring/sourceModule';
import {
    createAgentSessionRunnerFactoryBinding,
    createHostDeclarativeAcpRunnerBinding,
    isActivatedExecutionRunFactoryBinding,
    verifyAgentExecutionRunRunnerBindingV1,
    type AgentExecutionRunRunnerBindingV1,
    type ActivatedExecutionRunFactoryBindingV1,
} from './agentSessionRunnerFactoryBinding';
import {
    isPrimaryAgentContributionDefinition,
    readAgentPrimaryRuntime,
    readAgentSessionCapabilities,
} from '../../projection/registry/agentContributionDefinition';
import { assertValidAgentRuntime } from '../lifecycle/contributions/targetAgents';
import {
    createHostDeclarativeAcpAgentRuntimeFactory,
} from './createHostDeclarativeAcpAgentRuntimeFactory';
import {
    resolveAgentSessionRunnerExternalSessionsExport,
    resolveAgentSessionRunnerFactoryExport,
} from './resolveAgentSessionRunnerFactoryExport';
import {
    attestRetainedPluginSource,
    isRunnerPinnedDevelopmentAgentSource,
    readRetainedExternalDevelopmentSource,
    readRetainedAgentManifestError,
    readRetainedFirstPartyDevelopmentManifest,
    resolveRetainedFirstPartyDevelopmentRoot,
    resolveRetainedBundledPluginRoot,
} from '../retainedPluginSourceAttestation';
import { readRetainedBundledAgentFactory } from '../retainedBundledAgentFactory';
import { createBundledActivationSourceResolver } from '../bundledActivationSource';
import { BUNDLED_FIRST_PARTY_PLUGIN_LOCATORS } from '../../projection/registry/sources/generatedBundledPluginManifests';

async function readDevelopmentManifestAuthority(
    pluginId: string,
    registeredRoot: string,
): Promise<'external' | 'bundled_first_party'> {
    return await resolveRetainedFirstPartyDevelopmentRoot({ pluginId }) === registeredRoot
        ? 'bundled_first_party'
        : 'external';
}
export type RetainedAgentRuntimeLeaf = Readonly<{
    factory: AgentRuntimeFactory;
    externalSessions?: AgentExternalSessionsContribution;
    catalogEntry: AgentCatalogEntry | null;
    resolveConnectedAccountLaunchCatalogEntry?(): Promise<AgentCatalogEntry | null>;
    dispose(): Promise<void>;
}>;

export type RetainedAgentRuntimePreparation = Readonly<{
    startedAtMs: number;
    bindingProofMs: number;
    manifestProjectionMs: number;
} & (
    | { loadMode: 'host_declarative_acp_v1' }
    | {
        loadMode: Parameters<typeof loadVerifiedPluginModule>[0]['loadMode'];
        moduleResolutionMs: number;
        moduleLoadMs: number;
        catalogProjectionMs: number;
    }
)>;

/** Source proof shared by daemon services after exact runner admission. */
export type RetainedRunnerAgentServiceBinding = Pick<
    Awaited<ReturnType<typeof verifyRunnerAgentBindingAgainstGeneration>>,
    'binding' | 'sourceKind' | 'cacheIdentity' | 'manifest' | 'manifestAuthority' | 'declaredAgent' | 'assertStillAvailable'
>;

export async function loadAttestedRunnerAgentRuntimeLeaf(input: Readonly<{
    paths: PluginStorePaths;
    attested: RetainedRunnerAgentServiceBinding;
    runnerSnapshotIdentity?: string;
}>): Promise<RetainedAgentRuntimeLeaf> {
    const { paths, attested, runnerSnapshotIdentity } = input;
    return await loadRetainedAgentRuntimeLeaf({
        paths,
        binding: attested.binding,
        ...(attested.sourceKind === 'development' ? {
            developmentOccurrenceId: attested.cacheIdentity,
            ...(isRunnerPinnedDevelopmentAgentSource(attested.binding)
                ? { developmentRunnerSnapshotIdentity: runnerSnapshotIdentity }
                : {}),
        } : {}),
    });
}

export async function loadRetainedAgentRuntimeLeaf(params: Readonly<{
    paths: PluginStorePaths;
    binding: unknown;
    developmentOccurrenceId?: string;
    developmentRunnerSnapshotIdentity?: string;
    admittedBundledDevelopmentAgent?: ParsedPluginAgentContributionV2;
    resolveBundledPluginRoot?: typeof resolveRetainedBundledPluginRoot;
    onPreparationComplete?: (preparation: RetainedAgentRuntimePreparation) => void;
}>): Promise<RetainedAgentRuntimeLeaf> {
    const startedAtMs = Date.now();
    let lastCheckpoint = performance.now();
    const checkpoint = () => {
        const now = performance.now();
        const durationMs = Math.round(now - lastCheckpoint);
        lastCheckpoint = now;
        return durationMs;
    };
    const attested = await verifyRunnerAgentBindingAgainstGeneration(
        params,
    );
    const bindingProofMs = checkpoint();
    const declaredContribution = projectManifestAgentContribution({
        definition: attested.declaredAgent,
        provenance: attested.manifestAuthority === 'bundled_first_party' ? 'first_party' : 'external',
        source: { kind: attested.manifestAuthority === 'bundled_first_party' ? 'bundled' : 'package' },
        pluginId: attested.manifest.id,
        admittedAgentId: attested.binding.agentId,
        systemTools: attested.manifest.contributes.systemTools,
        hostAccess: attested.manifest.hostAccess,
    });
    const declaredEntry = declaredContribution.catalogEntry ?? null;
    const { runtimeSpec } = declaredContribution;
    const manifestProjectionMs = checkpoint();
    if (attested.bindingKind === 'host_declarative_acp_v1') {
        const factory = createHostDeclarativeAcpAgentRuntimeFactory(
            normalizePluginDeclarativeAcpRuntime(attested.runtime),
        );
        params.onPreparationComplete?.({
            startedAtMs, bindingProofMs, manifestProjectionMs, loadMode: attested.bindingKind,
        });
        return Object.freeze({
            catalogEntry: declaredEntry,
            dispose: async () => {},
            factory,
        });
    }
    const { binding } = attested;
    // A different retained source tree needs its own evaluator. The registered
    // workspace loader resolves all workspace imports against this process's tree.
    const useWorkspaceSourceLoader = attested.sourceKind === 'development'
        && attested.manifestAuthority === 'bundled_first_party'
        && defaultCanImportFirstPartyPluginSource()
        && (!params.developmentRunnerSnapshotIdentity || attested.rootPath === await resolveRetainedFirstPartyDevelopmentRoot({
            pluginId: binding.pluginId,
        }));
    const loadModule = (entryPath: string, loadMode: 'immutable-js' | 'source-ts' =
        attested.bindingKind === 'plugin_factory_v1' ? attested.fact.loadMode : 'immutable-js') => loadVerifiedPluginModule({
        entryPath,
        loadMode,
        generationScope: binding,
        cacheKey: `${attested.cacheIdentity}:${relative(attested.rootPath, resolve(entryPath)).split(sep).join('/')}`,
        nativeFileUrlMode: 'canonical',
        useWorkspaceSourceLoader,
    });
    if (attested.bindingKind === 'activated_execution_run_factory_v1') {
        let disposed = false;
        const catalog = await acquireRetainedAgentCatalogEntry({
            attested, declaredEntry, runtimeSpec, loadModule, isCurrent: () => !disposed,
        });
        const factory = catalog.factory!;
        return Object.freeze({
            catalogEntry: catalog.catalogEntry,
            async factory(context: Parameters<AgentRuntimeFactory>[0]) {
                return assertValidAgentRuntime(await factory(context), 'executionRuns');
            },
            async dispose() {
                if (disposed) return;
                disposed = true;
                await catalog.dispose();
            },
        });
    }
    const { fact } = attested;
    const modulePath = await realpath(join(attested.rootPath, ...fact.normalizedModulePath.split('/')));
    const moduleResolutionMs = checkpoint();
    const moduleNamespace = await loadModule(modulePath);
    const moduleLoadMs = checkpoint();
    const pluginFactory = resolveAgentSessionRunnerFactoryExport(moduleNamespace, fact.locator.export);
    const externalSessions = resolveAgentSessionRunnerExternalSessionsExport(moduleNamespace, fact.locator.externalSessionsExport);
    const catalog = await projectRetainedAgentCatalogEntry({
        attested, declaredEntry, runtimeSpec, loadModule,
    });
    const catalogProjectionMs = checkpoint();
    params.onPreparationComplete?.({
        startedAtMs, bindingProofMs, manifestProjectionMs, moduleResolutionMs, moduleLoadMs,
        catalogProjectionMs, loadMode: fact.loadMode,
    });
    const runtime = readAgentPrimaryRuntime(attested.declaredAgent);
    const runtimeFactory = runtime?.kind === 'acp' && runtime.cloud
        ? createHostDeclarativeAcpAgentRuntimeFactory(normalizePluginDeclarativeAcpRuntime(runtime), {
            cloudFactory: pluginFactory,
        })
        : pluginFactory;
    return Object.freeze({
        factory: runtimeFactory,
        ...(externalSessions === undefined ? {} : { externalSessions }),
        ...catalog,
    });
}

/** The retained source owns static launch facts, independently of the current daemon. */
async function projectRetainedAgentCatalogEntry(input: Readonly<{
    attested: Awaited<ReturnType<typeof verifyRunnerAgentBindingAgainstGeneration>>;
    declaredEntry: AgentCatalogEntry | null;
    runtimeSpec: ReturnType<typeof projectManifestAgentContribution>['runtimeSpec'];
    loadModule(entryPath: string, loadMode?: Parameters<typeof loadVerifiedPluginModule>[0]['loadMode']): Promise<PluginModuleNamespace>;
}>): Promise<Pick<RetainedAgentRuntimeLeaf, 'catalogEntry' | 'resolveConnectedAccountLaunchCatalogEntry' | 'dispose'>> {
    const { attested, declaredEntry } = input;
    if (!declaredEntry || attested.bindingKind !== 'plugin_factory_v1') {
        return {
            catalogEntry: declaredEntry,
            dispose: async () => {},
        };
    }
    let disposed = false;
    let acquisition: ReturnType<typeof acquireRetainedAgentCatalogEntry> | null = null;
    const acquire = async () => {
        if (disposed) return null;
        acquisition ??= acquireRetainedAgentCatalogEntry({ ...input, isCurrent: () => !disposed });
        const catalog = await acquisition;
        return disposed ? null : catalog;
    };
    const resolveConnectedAccountLaunchCatalogEntry = attested.declaredAgent.connectedAccounts?.length
        ? async () => (await acquire())?.catalogEntry ?? null
        : undefined;
    return Object.freeze({
        ...(resolveConnectedAccountLaunchCatalogEntry ? { resolveConnectedAccountLaunchCatalogEntry } : {}),
        catalogEntry: Object.freeze({ ...declaredEntry,
            ...(resolveConnectedAccountLaunchCatalogEntry ? { resolveConnectedAccountLaunchCatalogEntry } : {}),
            ...(declaredEntry.vendorResumeSupport === 'experimental' ? {
                getVendorResumeSupport: async (): Promise<VendorResumeSupportFn> => {
                    const catalog = await acquire();
                    const predicate = await catalog?.catalogEntry?.getVendorResumeSupport?.();
                    if (!predicate) {
                        return () => !disposed && isRuntimeCheckedExperimentalVendorResume(declaredEntry.id);
                    }
                    return (params: Parameters<VendorResumeSupportFn>[0]) => !disposed && predicate(params);
                },
            } : {}),
            ...(attested.declaredAgent.cli?.auth.credentialPaths?.length ? {
                getCliAuthSpec: async () => {
                    const catalog = await acquire();
                    const spec = await catalog?.catalogEntry?.getCliAuthSpec?.();
                    if (!spec) throw new Error('Retained Agent auth catalog is unavailable');
                    return spec;
                },
            } : {}),
            ...(attested.declaredAgent.capabilities.surfaces?.includes('terminal') ? {
                getTerminalPromptSubmitVerificationPolicy: async () => {
                    const catalog = await acquire();
                    const policy = await catalog?.catalogEntry?.getTerminalPromptSubmitVerificationPolicy?.();
                    return disposed ? null : policy ?? null;
                },
            } : {}),
            getConnectedServiceStateSharingDescriptor: async () => {
                const catalog = await acquire();
                const descriptor = await catalog?.catalogEntry?.getConnectedServiceStateSharingDescriptor?.();
                return disposed ? null : descriptor ?? null;
            },
            resolveHostAgentRuntimeSurfaces: async (input: Parameters<NonNullable<AgentCatalogEntry['resolveHostAgentRuntimeSurfaces']>>[0]) => {
                const catalog = await acquire();
                return await catalog?.catalogEntry?.resolveHostAgentRuntimeSurfaces?.(input) ?? {};
            },
            resolveRuntimeMaxInputUnicodeCharacters: async (input: Parameters<NonNullable<AgentCatalogEntry['resolveRuntimeMaxInputUnicodeCharacters']>>[0]) => {
                const catalog = await acquire();
                const limit = await catalog?.catalogEntry?.resolveRuntimeMaxInputUnicodeCharacters?.(input);
                return disposed ? null : limit ?? null;
            },
        }),
        async dispose() {
            if (disposed) return;
            disposed = true;
            const catalog = await acquisition?.catch(() => null);
            await catalog?.dispose();
        },
    });
}

async function acquireRetainedAgentCatalogEntry(input: Readonly<{
    attested: Awaited<ReturnType<typeof verifyRunnerAgentBindingAgainstGeneration>>;
    declaredEntry: AgentCatalogEntry | null;
    runtimeSpec: ReturnType<typeof projectManifestAgentContribution>['runtimeSpec'];
    loadModule(entryPath: string, loadMode?: Parameters<typeof loadVerifiedPluginModule>[0]['loadMode']): Promise<PluginModuleNamespace>;
    isCurrent(): boolean;
}>): Promise<Pick<RetainedAgentRuntimeLeaf, 'catalogEntry' | 'dispose'> & Readonly<{ factory?: AgentRuntimeFactory }>> {
    const { attested, declaredEntry, loadModule } = input;
    if (!declaredEntry || attested.bindingKind === 'host_declarative_acp_v1') {
        return { catalogEntry: declaredEntry, dispose: async () => {} };
    }
    const rootPath = attested.rootPath;
    let moduleNamespace: PluginModuleNamespace;
    let resolveRelativeModule: NonNullable<Parameters<typeof activateContributionModule>[0]['resolveRelativeModule']>;
    if (attested.sourceKind === 'development' && attested.manifestAuthority === 'bundled_first_party') {
        const locator = BUNDLED_FIRST_PARTY_PLUGIN_LOCATORS.find(candidate => candidate.pluginId === attested.binding.pluginId);
        if (!locator?.daemonEntryPath) throw new Error('Retained development Agent catalog has no bundled locator');
        const source = createBundledActivationSourceResolver({
            bundledPackageNames: [locator.daemonEntryPath],
            importModule: async (specifier, selection) => await loadModule(fileURLToPath(specifier), selection.loadMode),
            resolveDevelopmentSourceAuthority: () => null,
        })(locator);
        if (!source) throw new Error('Retained development Agent catalog source is unavailable');
        moduleNamespace = await source.load();
        resolveRelativeModule = source.resolveRelativeModule;
    } else {
        const daemon = await resolvePluginDaemonEntryPath({ pluginRootPath: rootPath, manifest: attested.manifest,
            resolveDevEntrypoint: attested.sourceKind === 'development' });
        const entryPath = daemon.ok && (daemon.devDaemonEntryPath ?? daemon.daemonEntryPath);
        if (!entryPath) throw new Error('Retained Agent catalog has no activation entrypoint');
        const loadMode = attested.bindingKind === 'plugin_factory_v1' ? attested.fact.loadMode
            : resolvePluginModuleLoadMode({ entryPath, useDevelopmentEntry: attested.sourceKind === 'development' });
        if (attested.bindingKind === 'activated_execution_run_factory_v1' && attested.managedFiles) {
            const relativePath = relative(rootPath, entryPath).split(sep).join('/');
            const file = attested.managedFiles.find(candidate => candidate.relativePath === relativePath);
            if (!file) throw new Error('Retained Agent activation entry is absent from its immutable generation');
            await assertContainedRegularGenerationFile(rootPath, relativePath, 'Retained Agent activation entry',
                { expectedByteLength: file.byteLength });
        }
        moduleNamespace = await loadModule(entryPath, loadMode);
        resolveRelativeModule = async module => {
            const resolved = await resolvePluginAuthorStagingModule({
                graph: { rootPath, entryPath, loadModule: path => loadModule(path, loadMode) }, module,
            });
            return { ...resolved, loadMode };
        };
    }
    const activation = await activateContributionModule({
        pluginId: attested.binding.pluginId, manifestAuthority: attested.manifestAuthority,
        occurrenceId: attested.cacheIdentity, manifest: attested.manifest,
        moduleNamespace, resolveRelativeModule, isOccurrenceCurrent: input.isCurrent,
    });
    try {
        const registration = activation.registrations.find(candidate => candidate.family === 'agents'
            && candidate.localId === attested.binding.localAgentId);
        if (activation.status !== 'active' || registration?.family !== 'agents'
            || (attested.bindingKind === 'activated_execution_run_factory_v1' && !registration.value.factory)) {
            throw new Error('Retained Agent catalog registration is unavailable');
        }
        const launch = registration.value.connectedAccountLaunch;
        const projected = launch ? projectAgentConnectedAccountLaunchCatalogEntry({
            pluginId: attested.binding.pluginId, agentId: declaredEntry.id,
            connectedAccountLaunch: launch, hostAccess: attested.manifest.hostAccess, isCurrent: () => true,
        }) : null;
        const cli = attested.declaredAgent.cli;
        const providerCliAttach = registration.value.providerCliAttach;
        return Object.freeze({
            ...(registration.value.factory ? { factory: registration.value.factory } : {}),
            catalogEntry: Object.freeze({ ...declaredEntry,
                ...(cli ? { getCliAuthSpec: async () => createNativeAgentCliAuthSpec(cli,
                    projected?.connectedAccountNativeHome) } : {}),
                ...(providerCliAttach ? {
                    resolveHostAgentRuntimeSurfaces: async (surfaces: Parameters<NonNullable<AgentCatalogEntry['resolveHostAgentRuntimeSurfaces']>>[0]) =>
                        await projectAgentProviderCliAttachCatalogEntry({
                            agentId: declaredEntry.id,
                            pluginId: attested.binding.pluginId,
                            localAgentId: attested.binding.localAgentId,
                            providerCliAttach,
                            runtimeSpec: input.runtimeSpec,
                            systemTools: attested.manifest.contributes.systemTools,
                            agentCliSystemTool: declaredEntry.agentCliSystemTool,
                            resolvePluginSettings: async () => await resolveAgentPluginSettingsFromService({
                                pluginId: attested.binding.pluginId,
                                localAgentId: attested.binding.localAgentId,
                                declarations: attested.manifest.contributes.settings.map(definition => ({
                                    pluginId: attested.binding.pluginId, definition,
                                })),
                                resolveSettingsService: () => surfaces?.settings ?? null,
                            }),
                        }).resolveHostAgentRuntimeSurfaces!(),
                } : {}),
                ...(registration.value.vendorResumeSupport
                    ? projectAgentExperimentalVendorResumeSupportCatalogEntry({
                        vendorResumeSupport: registration.value.vendorResumeSupport,
                        isCurrent: input.isCurrent,
                    }) : {}),
                ...(registration.value.terminalPromptSubmitVerification
                    ? projectAgentTerminalPromptSubmitVerificationCatalogEntry({
                        terminalPromptSubmitVerification: registration.value.terminalPromptSubmitVerification,
                        isCurrent: input.isCurrent,
                    }) : {}),
                ...(registration.value.preflightSessionControls
                    ? projectAgentRuntimeInputCapacityCatalogEntry({
                        preflightSessionControls: registration.value.preflightSessionControls,
                        isCurrent: input.isCurrent,
                    }) : {}),
                ...(projected ? {
                    connectedAccountNativeHome: projected.connectedAccountNativeHome,
                    getConnectedServiceStateSharingDescriptor: projected.getConnectedServiceStateSharingDescriptor,
                    connectedAccountRequestAuthUses: projected.connectedAccountRequestAuthUses,
                    connectedAccountFileEnvironmentUses: projected.connectedAccountFileEnvironmentUses,
                    connectedAccountEnvironmentUses: projected.connectedAccountEnvironmentUses,
                    connectedAccountEnvironmentUnsetUses: projected.connectedAccountEnvironmentUnsetUses,
                } : {}),
            }),
            async dispose() {
                await activation.dispose();
            },
        });
    } catch (error) {
        await activation.dispose();
        throw error;
    }
}

type ValidatedRunnerFactories = Awaited<
    ReturnType<typeof readValidatedAgentSessionRunnerFactories>
>;

async function readOptionalValidatedRunnerFactories(input: Readonly<{
    paths: PluginStorePaths;
    record: Parameters<
        typeof readValidatedAgentSessionRunnerFactories
    >[0]['record'];
}>): Promise<ValidatedRunnerFactories | null> {
    try {
        return await readValidatedAgentSessionRunnerFactories(input);
    } catch (error) {
        if ((error as NodeJS.ErrnoException | null)?.code === 'ENOENT') {
            return null;
        }
        throw error;
    }
}

export async function verifyRunnerAgentBindingAgainstGeneration(
    params: Readonly<{
        paths: PluginStorePaths;
        binding: unknown;
        developmentOccurrenceId?: string;
        developmentRunnerSnapshotIdentity?: string;
        admittedBundledDevelopmentAgent?: ParsedPluginAgentContributionV2;
        resolveBundledPluginRoot?: typeof resolveRetainedBundledPluginRoot;
    }>,
): Promise<Readonly<{
    binding: AgentExecutionRunRunnerBindingV1;
    sourceKind: 'managed' | 'bundled_first_party' | 'development';
    rootPath: string;
    cacheIdentity: string;
    assertStillAvailable(): Promise<void>;
    manifest: CanonicalPluginManifest;
    manifestAuthority: 'external' | 'bundled_first_party';
    declaredAgent: ParsedPluginAgentContributionV2;
} & (
    | Readonly<{
        bindingKind: 'plugin_factory_v1';
        fact: ValidatedRunnerFactories['factories'][number];
    }>
    | Readonly<{
        bindingKind: 'host_declarative_acp_v1';
        runtime: unknown;
    }>
    | Readonly<{
        bindingKind: 'activated_execution_run_factory_v1';
        binding: ActivatedExecutionRunFactoryBindingV1;
        managedFiles: NonNullable<Awaited<ReturnType<typeof attestRetainedPluginSource>>['managedGeneration']>['record']['files'] | null;
    }>
)>> {
    const binding = verifyAgentExecutionRunRunnerBindingV1(params.binding);
    if (
        binding.sourceCustody.kind === 'development'
        && !params.developmentOccurrenceId?.trim()
        && !params.developmentRunnerSnapshotIdentity?.trim()
    ) {
        throw new Error(
            'Development retained Agent binding requires a daemon-attested current occurrence',
        );
    }
    const retainedSource = binding.sourceCustody.kind === 'development'
        && !params.developmentRunnerSnapshotIdentity
        ? null
        : await attestRetainedPluginSource({
            paths: params.paths,
            pluginId: binding.pluginId,
            custody: binding.sourceCustody,
            ...(params.developmentRunnerSnapshotIdentity
                ? {
                    manifestAuthority: 'bundled_first_party' as const,
                    runnerSnapshotIdentity: params.developmentRunnerSnapshotIdentity,
                }
                : {}),
            ...(params.resolveBundledPluginRoot
                ? { resolveBundledPluginRoot: params.resolveBundledPluginRoot }
                : {}),
        });
    const generation = retainedSource?.managedGeneration ?? null;
    const developmentCustody = binding.sourceCustody.kind === 'development'
        ? binding.sourceCustody
        : null;
    const developmentLocator = developmentCustody
        ? await realpath(developmentCustody.registeredRootId)
        : null;
    if (
        developmentLocator
        && developmentLocator !== developmentCustody?.registeredRootId
    ) {
        throw new Error(
            'Runner development source custody no longer names its canonical registered root',
        );
    }
    const validated = generation
        ? await readOptionalValidatedRunnerFactories({
            paths: params.paths,
            record: generation.record,
        })
        : null;
    const hostDeclarativeAcpBinding = 'kind' in binding && binding.kind === 'host_declarative_acp_v1';
    const manifestAuthority = retainedSource?.manifestAuthority
        ?? validated?.manifestAuthority
        ?? (developmentLocator
            ? await readDevelopmentManifestAuthority(binding.pluginId, developmentLocator)
            : 'external' as const);
    if (!manifestAuthority) {
        throw new Error(
            'Runner Agent binding names an unvalidated Agent factory',
        );
    }
    if (
        hostDeclarativeAcpBinding
        && validated
        && (
            validated.manifestAuthority !== manifestAuthority
            || validated.factories.some(
                (candidate) => candidate.localAgentId
                    === binding.localAgentId,
            )
        )
    ) {
        throw new Error(
            'Host declarative ACP runner binding conflicts with a plugin factory',
        );
    }
    const externalDevelopmentSource = !retainedSource && developmentLocator && manifestAuthority === 'external'
        ? await readRetainedExternalDevelopmentSource({
            paths: params.paths,
            pluginId: binding.pluginId,
            registeredRootId: developmentLocator,
        })
        : null;
    const rootPath = retainedSource?.rootPath ?? externalDevelopmentSource?.pluginRootPath ?? developmentLocator!;
    const developmentManifest = !retainedSource && developmentLocator && manifestAuthority === 'bundled_first_party'
        ? readRetainedFirstPartyDevelopmentManifest({ pluginId: binding.pluginId })
        : undefined;
    const manifest = retainedSource?.manifest ?? externalDevelopmentSource?.manifest ?? developmentManifest?.manifest;
    // An exact first-party source root can have a newer declaration on disk.
    // The protected launch descriptor already carries the Agent selected for
    // this occurrence. The manifest still supplies the source's host services.
    const admittedAgent = developmentLocator && manifestAuthority === 'bundled_first_party'
        ? params.admittedBundledDevelopmentAgent
        : undefined;
    const declaredAgent = admittedAgent
        ?? manifest?.contributes.agents.find((candidate) => candidate.id === binding.localAgentId);
    if (
        !manifest
        || manifest.id !== binding.pluginId
        || manifest.version !== binding.pluginVersion
        || declaredAgent?.id !== binding.localAgentId
    ) {
        throw readRetainedAgentManifestError(
            retainedSource?.manifestDiagnostics ?? developmentManifest?.diagnostics,
            binding.localAgentId,
        ) ?? new Error('Runner Agent binding immutable declaration source mismatch');
    }
    const proof = {
        sourceKind: binding.sourceCustody.kind,
        rootPath,
        cacheIdentity: retainedSource?.cacheIdentity ?? `development:${params.developmentOccurrenceId}`,
        async assertStillAvailable() {
            if (retainedSource) {
                await retainedSource.assertStillAvailable();
                return;
            }
            if (binding.sourceCustody.kind !== 'development'
                || await realpath(binding.sourceCustody.registeredRootId) !== developmentLocator) {
                throw new Error('Runner development source custody changed during attestation');
            }
        },
        manifest,
        manifestAuthority,
        declaredAgent,
    };
    if (isActivatedExecutionRunFactoryBinding(binding)) {
        const admittedAgentId = resolveContributedAgentRoutingId({ pluginId: manifest.id, localId: declaredAgent.id,
            provenance: manifestAuthority === 'bundled_first_party' ? 'first_party' : 'external' });
        if (!isPrimaryAgentContributionDefinition(declaredAgent) || declaredAgent.primary !== 'executionRuns'
            || admittedAgentId !== binding.agentId) {
            throw new Error('Retained execution-only Agent registration does not match its admitted declaration');
        }
        return Object.freeze({ ...proof, binding, bindingKind: binding.kind, managedFiles: generation?.record.files ?? null });
    }
    if ('kind' in binding) {
        const runtime = readAgentPrimaryRuntime(declaredAgent);
        if (
            runtime?.kind !== 'acp'
            || !readAgentSessionCapabilities(declaredAgent)
        ) {
            throw new Error(
                'Host declarative ACP runner binding names an ineligible immutable declaration',
            );
        }
        const expectedAgentIdentity = Object.freeze({
            // The two qualified facts are distinct and must not be re-derived
            // from each other: `agentId` is the canonical host routing id
            // (unqualified for bundled first-party Agents), while
            // `qualifiedAgentId` is the always-qualified contribution key
            // used for activation and managed-service authority.
            // `localAgentId` stays the manifest-local id for factory
            // construction. `pluginId` + `localAgentId` carry the durable
            // identity in structured form alongside both spellings.
            agentId: resolveContributedAgentRoutingId({
                pluginId: manifest.id,
                localId: declaredAgent.id,
                provenance: manifestAuthority === 'bundled_first_party'
                    ? 'first_party'
                    : 'external',
            }),
            qualifiedAgentId: resolveAgentContributionQualifiedId({
                pluginId: manifest.id,
                localId: declaredAgent.id,
            }),
            localAgentId: declaredAgent.id,
        });
        const expectedBinding = createHostDeclarativeAcpRunnerBinding({
            kind: 'host_declarative_acp_v1',
            v: 1,
            pluginId: manifest.id,
            pluginVersion: manifest.version,
            ...expectedAgentIdentity,
            sourceCustody: binding.sourceCustody,
        });
        if (!isDeepStrictEqual(expectedBinding, binding)) {
            throw new Error(
                'Host declarative ACP runner binding is not generation-attested',
            );
        }
        return Object.freeze({
            ...proof,
            binding,
            bindingKind: 'host_declarative_acp_v1' as const,
            runtime,
        });
    }
    const fact = binding.sourceCustody.kind === 'bundled_first_party'
        ? readRetainedBundledAgentFactory(manifest, binding.localAgentId)
        : validated?.factories.find(
        (candidate) => candidate.localAgentId === binding.localAgentId,
    ) ?? (binding.sourceCustody.kind === 'development'
        ? Object.freeze({
            localAgentId: binding.localAgentId,
            locator: binding.locator,
            normalizedModulePath: binding.normalizedModulePath,
            loadMode: binding.loadMode,
        })
        : undefined);
    if (!fact) {
        throw new Error(
            'Runner Agent binding names an unvalidated Agent factory',
        );
    }
    const declaredRuntime = readAgentPrimaryRuntime(declaredAgent);
    if (declaredRuntime?.kind === 'acp' && !declaredRuntime.cloud) {
        throw new Error('Host declarative ACP runner binding conflicts with a plugin factory');
    }
    const expectedBinding = createAgentSessionRunnerFactoryBinding({
        v: 1,
        pluginId: binding.pluginId,
        pluginVersion: binding.pluginVersion,
        agentId: binding.agentId,
        localAgentId: fact.localAgentId,
        sourceCustody: binding.sourceCustody,
        locator: fact.locator,
        normalizedModulePath: fact.normalizedModulePath,
        loadMode: fact.loadMode,
    });
    if (!isDeepStrictEqual(expectedBinding, binding)) {
        throw new Error(
            'Runner Agent factory binding is not generation-attested',
        );
    }
    return Object.freeze({
        ...proof,
        binding,
        bindingKind: 'plugin_factory_v1' as const,
        fact,
    });
}
