import { onTestFinished, vi } from 'vitest';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createProviderSettingsAccountHarness } from '@/dev/testkit/harness/providerSettingsHarness';
import { loadVitestModuleForNodeRequire } from '@/dev/vitestRnShim';
import { readWorkspacePackages, resolveWorkspaceSource } from '../../../../../../../packages/cli-common/sourceRuntimeEntries.mjs';
import type { BundledPluginUiDeclaration } from '../../../../../../cli/scripts/build-owned/bundledPlugins/uiDeclarations.d.mts';
import type { PluginHostBundledUiDeclaration } from './reader';
import type { BundledPluginUiArtifactsModule } from './bundledPluginUiArtifactsLoader';

// The Machine transport carries unvalidated JSON; each test narrows the request it answers.
type MachineRpcRequest = Readonly<{ method: string; payload: any }>;
type PackagedTriageAssets = {
    bytes: Uint8Array<ArrayBufferLike>;
    githubBytes: Uint8Array<ArrayBufferLike>;
    githubAccountBytes: Uint8Array<ArrayBufferLike>;
    channelsAccountBytes: Uint8Array<ArrayBufferLike>;
    channelsGlanceBytes: Uint8Array<ArrayBufferLike>;
    channelsGlanceHostModules: string[];
    detailBytes: Uint8Array<ArrayBufferLike>;
    pageBytes: Uint8Array<ArrayBufferLike>;
    sessionEntriesBytes: Uint8Array<ArrayBufferLike>;
    mountedBytes: Uint8Array<ArrayBufferLike>;
    machineRpc: ReturnType<typeof vi.fn<(request: MachineRpcRequest) => unknown>>;
    readTriageDeclarationBytes: ReturnType<typeof vi.fn<() => Promise<void>>>;
    investigationHostModules: string[];
    nativeTaskSurfaceHostModules: string[];
    tasksWidgetBytes: Uint8Array<ArrayBufferLike>;
    latestWidgetBytes: Uint8Array<ArrayBufferLike>;
    readTriageLatestWidgetBytes: ReturnType<typeof vi.fn<() => Promise<void>>>;
    latestWidgetHostModules: string[];
};

const packaged = vi.hoisted((): PackagedTriageAssets => ({ bytes: new Uint8Array(), githubBytes: new Uint8Array(), githubAccountBytes: new Uint8Array(),
    channelsAccountBytes: new Uint8Array(), channelsGlanceBytes: new Uint8Array(), channelsGlanceHostModules: [] as string[], detailBytes: new Uint8Array(), pageBytes: new Uint8Array(), sessionEntriesBytes: new Uint8Array(), mountedBytes: new Uint8Array(),
    machineRpc: vi.fn<(request: MachineRpcRequest) => unknown>(), readTriageDeclarationBytes: vi.fn(async () => {}), investigationHostModules: [] as string[],
    nativeTaskSurfaceHostModules: [] as string[], tasksWidgetBytes: new Uint8Array(), latestWidgetBytes: new Uint8Array(), readTriageLatestWidgetBytes: vi.fn(async () => {}), latestWidgetHostModules: [] as string[] }));
export { packaged };

// Only packaged-asset IO is substituted. Compile the current authored Account
// entry with its production compiler; admission, activation and dispatch stay real.
export async function buildPackagedTriageCatalog(readGithubTriageDeclarationBytes?: () => Promise<void>): Promise<BundledPluginUiArtifactsModule> {
    const { resolve, join } = await import('node:path');
    const { compileUniversalPluginUiCommonJs } = await import('../../../../../../../packages/plugin-sdk/src/ui/build/universalCommonJsCompiler');
    const { readWorkspacePackages, packageNameOfSpecifier, resolveWorkspaceSource } = await import('../../../../../../../packages/cli-common/sourceRuntimeEntries.mjs');
    // Load foreign-program source under Vitest without making the UI compiler
    // root the daemon entry's whole source graph; the public schema admits it.
    const triageManifestSource = '../../../../../../../packages/plugins/triage/src/manifest';
    const { PLUGIN_MANIFEST } = await vi.importActual<Readonly<{ PLUGIN_MANIFEST: unknown }>>(triageManifestSource);
    const { PluginPortableReleaseManifestV1Schema } = await import('@happier-dev/protocol/plugins/availability');
    const { computePluginUiArtifactFileSetSha256DigestV1, computePluginUiArtifactSha256DigestV1,
        PluginUiArtifactsManifestEntryV2Schema } = await import('@happier-dev/protocol/plugins/ui');
    const { projectPluginPortableUiDeclarationsV1 } = await import('@happier-dev/protocol/plugins/contributions/ui');
    const { normalizePluginAccountCollectionContractV1} = await import('@happier-dev/protocol/plugins/data/collectionsV1');
    const root = resolve(process.cwd(), '../..');
    const packages = await readWorkspacePackages(root);
    const projectRoot = join(root, 'packages/plugins/triage');
    const compiled = await compileUniversalPluginUiCommonJs({ projectRoot,
        entryPath: join(projectRoot, 'src/accountRuntime.ts'), artifactId: 'triage-account-runtime',
        requestedExports: ['activate'], exportConditions: ['happier-source'],
        resolveSourceImport: specifier => packages.has(packageNameOfSpecifier(specifier))
            ? resolveWorkspaceSource(packages, specifier, { conditions: ['react-native', 'browser'] }) : undefined,
    });
    packaged.bytes = compiled.bytes;
    const manifest = PluginPortableReleaseManifestV1Schema.parse(PLUGIN_MANIFEST);
    const collectionContracts = manifest.contributes.accountCollections.map(contribution => {
        const contract = normalizePluginAccountCollectionContractV1({ pluginId: manifest.id, contribution });
        return { pluginId: contract.pluginId, collectionId: contract.collectionId,
            schemaVersion: contract.schemaVersion, contractDigest: contract.contractDigest };
    });
    const relativePath = 'react-native/triage-account-runtime/entry.cjs.bundle';
    const artifact = PluginUiArtifactsManifestEntryV2Schema.parse({ artifactId: 'triage-account-runtime', tier: 'reactNative',
        entry: relativePath, digest: computePluginUiArtifactFileSetSha256DigestV1([{ relativePath, bytes: compiled.bytes }]),
        files: [{ relativePath, digest: computePluginUiArtifactSha256DigestV1(compiled.bytes), byteSize: compiled.bytes.byteLength }],
        builtWith: { bundler: 'esbuild', version: '0.27.2' }, executable: { exports: ['activate'] }, hostUiApiRange: '^1.0.0' });
    const detailCompiled = await compileUniversalPluginUiCommonJs({ projectRoot,
        entryPath: join(projectRoot, 'src/internalTasks/detail.tsx'), artifactId: 'triage-internal-task-detail-native',
        requestedExports: ['renderSurface'], exportConditions: ['happier-source'],
        resolveSourceImport: specifier => packages.has(packageNameOfSpecifier(specifier))
            ? resolveWorkspaceSource(packages, specifier, { conditions: ['react-native', 'browser'] }) : undefined,
    });
    const detailPath = 'react-native/triage-internal-task-detail-native/entry.cjs.bundle';
    packaged.detailBytes = detailCompiled.bytes;
    const detailArtifact = PluginUiArtifactsManifestEntryV2Schema.parse({ artifactId: 'triage-internal-task-detail-native', tier: 'reactNative',
        entry: detailPath, digest: computePluginUiArtifactFileSetSha256DigestV1([{ relativePath: detailPath, bytes: detailCompiled.bytes }]),
        files: [{ relativePath: detailPath, digest: computePluginUiArtifactSha256DigestV1(detailCompiled.bytes), byteSize: detailCompiled.bytes.byteLength }],
        builtWith: { bundler: 'esbuild', version: '0.27.2' }, executable: { exports: ['renderSurface'] }, hostUiApiRange: '^1.0.0' });
    const pageCompiled = await compileUniversalPluginUiCommonJs({ projectRoot,
        entryPath: join(projectRoot, 'src/ui/surface.tsx'), artifactId: 'triage-list-page-native',
        requestedExports: ['renderSurface'], exportConditions: ['happier-source'],
        resolveSourceImport: specifier => packages.has(packageNameOfSpecifier(specifier))
            ? resolveWorkspaceSource(packages, specifier, { conditions: ['react-native', 'browser'] }) : undefined,
    });
    packaged.pageBytes = pageCompiled.bytes;
    const pagePath = `react-native/${pageCompiled.artifactId}/entry.cjs.bundle`;
    const pageArtifact = PluginUiArtifactsManifestEntryV2Schema.parse({ artifactId: pageCompiled.artifactId, tier: 'reactNative',
        entry: pagePath, digest: computePluginUiArtifactFileSetSha256DigestV1([{ relativePath: pagePath, bytes: pageCompiled.bytes }]),
        files: [{ relativePath: pagePath, digest: computePluginUiArtifactSha256DigestV1(pageCompiled.bytes), byteSize: pageCompiled.bytes.byteLength }],
        builtWith: { bundler: 'esbuild', version: '0.27.2' }, executable: { exports: ['renderSurface'] }, hostUiApiRange: '^1.0.0' });
    const mountedCompiled = await compileUniversalPluginUiCommonJs({ projectRoot,
        entryPath: join(projectRoot, 'src/actions/mountedUi.ts'), artifactId: 'triage-mounted-ui-action-native',
        requestedExports: ['activate'], exportConditions: ['happier-source'],
        resolveSourceImport: specifier => packages.has(packageNameOfSpecifier(specifier))
            ? resolveWorkspaceSource(packages, specifier, { conditions: ['react-native', 'browser'] }) : undefined,
    });
    packaged.mountedBytes = mountedCompiled.bytes;
    packaged.investigationHostModules = [...new Set([...compiled.externalSpecifiers, ...mountedCompiled.externalSpecifiers])];
    packaged.nativeTaskSurfaceHostModules = [...new Set([
        ...packaged.investigationHostModules, ...detailCompiled.externalSpecifiers, ...pageCompiled.externalSpecifiers,
    ])];
    const mountedPath = 'react-native/triage-mounted-ui-action-native/entry.cjs.bundle';
    const mountedArtifact = PluginUiArtifactsManifestEntryV2Schema.parse({ artifactId: mountedCompiled.artifactId, tier: 'reactNative',
        entry: mountedPath, digest: computePluginUiArtifactFileSetSha256DigestV1([{ relativePath: mountedPath, bytes: mountedCompiled.bytes }]),
        files: [{ relativePath: mountedPath, digest: computePluginUiArtifactSha256DigestV1(mountedCompiled.bytes), byteSize: mountedCompiled.bytes.byteLength }],
        builtWith: { bundler: 'esbuild', version: mountedCompiled.esbuildVersion }, executable: { exports: ['activate'] }, hostUiApiRange: '^1.0.0' });
    const sessionEntriesCompiled = await compileUniversalPluginUiCommonJs({ projectRoot,
        entryPath: join(projectRoot, 'src/sessions/cockpit/sessionLinkedEntriesSurface.tsx'), artifactId: 'triage-session-entries-native',
        requestedExports: ['renderSurface'], exportConditions: ['happier-source'],
        resolveSourceImport: specifier => packages.has(packageNameOfSpecifier(specifier))
            ? resolveWorkspaceSource(packages, specifier, { conditions: ['react-native', 'browser'] }) : undefined,
    });
    packaged.sessionEntriesBytes = sessionEntriesCompiled.bytes;
    const sessionEntriesPath = 'react-native/triage-session-entries-native/entry.cjs.bundle';
    const sessionEntriesArtifact = PluginUiArtifactsManifestEntryV2Schema.parse({ artifactId: sessionEntriesCompiled.artifactId, tier: 'reactNative',
        entry: sessionEntriesPath, digest: computePluginUiArtifactFileSetSha256DigestV1([{ relativePath: sessionEntriesPath, bytes: sessionEntriesCompiled.bytes }]),
        files: [{ relativePath: sessionEntriesPath, digest: computePluginUiArtifactSha256DigestV1(sessionEntriesCompiled.bytes), byteSize: sessionEntriesCompiled.bytes.byteLength }],
        builtWith: { bundler: 'esbuild', version: sessionEntriesCompiled.esbuildVersion }, executable: { exports: ['renderSurface'] }, hostUiApiRange: '^1.0.0' });
    const latestWidget = await compileUniversalPluginUiCommonJs({ projectRoot,
        entryPath: join(projectRoot, 'src/ui/widget/latestWidget.tsx'), artifactId: 'triage-latest-widget-native',
        requestedExports: ['renderSurface'], exportConditions: ['happier-source'],
        resolveSourceImport: specifier => packages.has(packageNameOfSpecifier(specifier))
            ? resolveWorkspaceSource(packages, specifier, { conditions: ['react-native', 'browser'] }) : undefined,
    });
    packaged.latestWidgetBytes = latestWidget.bytes;
    packaged.latestWidgetHostModules = [...latestWidget.externalSpecifiers];
    const latestPath = `react-native/${latestWidget.artifactId}/entry.cjs.bundle`;
    const latestArtifact = PluginUiArtifactsManifestEntryV2Schema.parse({ artifactId: latestWidget.artifactId, tier: 'reactNative',
        entry: latestPath, digest: computePluginUiArtifactFileSetSha256DigestV1([{ relativePath: latestPath, bytes: latestWidget.bytes }]),
        files: [{ relativePath: latestPath, digest: computePluginUiArtifactSha256DigestV1(latestWidget.bytes), byteSize: latestWidget.bytes.byteLength }],
        builtWith: { bundler: 'esbuild', version: latestWidget.esbuildVersion }, executable: { exports: ['renderSurface'] }, hostUiApiRange: '^1.0.0' });
    const tasksWidget = await compileUniversalPluginUiCommonJs({ projectRoot,
        entryPath: join(projectRoot, 'src/ui/widget/tasksWidget.tsx'), artifactId: 'triage-tasks-widget-native',
        requestedExports: ['renderSurface'], exportConditions: ['happier-source'],
        resolveSourceImport: specifier => packages.has(packageNameOfSpecifier(specifier))
            ? resolveWorkspaceSource(packages, specifier, { conditions: ['react-native', 'browser'] }) : undefined,
    });
    packaged.nativeTaskSurfaceHostModules.push(...tasksWidget.externalSpecifiers);
    packaged.tasksWidgetBytes = tasksWidget.bytes;
    const tasksPath = `react-native/${tasksWidget.artifactId}/entry.cjs.bundle`;
    const tasksArtifact = PluginUiArtifactsManifestEntryV2Schema.parse({ artifactId: tasksWidget.artifactId, tier: 'reactNative',
        entry: tasksPath, digest: computePluginUiArtifactFileSetSha256DigestV1([{ relativePath: tasksPath, bytes: tasksWidget.bytes }]),
        files: [{ relativePath: tasksPath, digest: computePluginUiArtifactSha256DigestV1(tasksWidget.bytes), byteSize: tasksWidget.bytes.byteLength }],
        builtWith: { bundler: 'esbuild', version: tasksWidget.esbuildVersion }, executable: { exports: ['renderSurface'] }, hostUiApiRange: '^1.0.0' });
    const artifactGraphs = [artifact, detailArtifact, pageArtifact, mountedArtifact, sessionEntriesArtifact, latestArtifact, tasksArtifact];
    const uiDeclaration: BundledPluginUiDeclaration = { pluginId: manifest.id, pluginVersion: manifest.version, displayName: typeof manifest.displayName === 'string' ? manifest.displayName : manifest.displayName.fallback,
        packageName: '@happier-dev/plugins-triage', normalizedManifest: manifest, artifactGraphs,
        collectionContracts,
        entriesById: projectPluginPortableUiDeclarationsV1(manifest, artifactGraphs),
        declaredExecution: { daemonActions: true, contributionPoints: true } };
    const { projectBundledPluginUiFirstPaintDeclaration, projectBundledPluginUiTargetDeclarations } = await import('../../../../../../cli/scripts/build-owned/bundledPlugins/uiDeclarations.mjs');
    const triageFirstPaint = await projectBundledPluginUiFirstPaintDeclaration(uiDeclaration);
    const githubManifestSource = '../../../../../../../packages/plugins/scm-github/src/manifest';
    const githubModule = await vi.importActual<Readonly<{ PLUGIN_MANIFEST: unknown }>>(githubManifestSource);
    const githubManifest = PluginPortableReleaseManifestV1Schema.parse(githubModule.PLUGIN_MANIFEST);
    const githubRoot = join(root, 'packages/plugins/scm-github');
    const githubCompiled = await compileUniversalPluginUiCommonJs({ projectRoot: githubRoot,
        entryPath: join(githubRoot, 'src/ui/renderSurface.tsx'), artifactId: 'github-detail-native',
        requestedExports: ['renderSurface'], exportConditions: ['happier-source'],
        resolveSourceImport: specifier => packages.has(packageNameOfSpecifier(specifier))
            ? resolveWorkspaceSource(packages, specifier, { conditions: ['react-native', 'browser'] }) : undefined,
    });
    packaged.githubBytes = githubCompiled.bytes;
    packaged.nativeTaskSurfaceHostModules.push(...githubCompiled.externalSpecifiers);
    const githubPath = 'react-native/github-detail-native/entry.cjs.bundle';
    const githubArtifact = PluginUiArtifactsManifestEntryV2Schema.parse({ artifactId: 'github-detail-native', tier: 'reactNative',
        entry: githubPath, digest: computePluginUiArtifactFileSetSha256DigestV1([{ relativePath: githubPath, bytes: githubCompiled.bytes }]),
        files: [{ relativePath: githubPath, digest: computePluginUiArtifactSha256DigestV1(githubCompiled.bytes), byteSize: githubCompiled.bytes.byteLength }],
        builtWith: { bundler: 'esbuild', version: '0.27.2' }, executable: { exports: ['renderSurface'] }, hostUiApiRange: '^1.0.0' });
    const githubAccountCompiled = await compileUniversalPluginUiCommonJs({ projectRoot: githubRoot,
        entryPath: join(githubRoot, 'src/accountRuntime.ts'), artifactId: 'github-account-runtime',
        requestedExports: ['activate'], exportConditions: ['happier-source'],
        resolveSourceImport: specifier => packages.has(packageNameOfSpecifier(specifier))
            ? resolveWorkspaceSource(packages, specifier, { conditions: ['react-native', 'browser'] }) : undefined,
    });
    packaged.githubAccountBytes = githubAccountCompiled.bytes;
    const githubAccountPath = 'react-native/github-account-runtime/entry.cjs.bundle';
    const githubAccountArtifact = PluginUiArtifactsManifestEntryV2Schema.parse({ artifactId: 'github-account-runtime', tier: 'reactNative',
        entry: githubAccountPath, digest: computePluginUiArtifactFileSetSha256DigestV1([{ relativePath: githubAccountPath, bytes: githubAccountCompiled.bytes }]),
        files: [{ relativePath: githubAccountPath, digest: computePluginUiArtifactSha256DigestV1(githubAccountCompiled.bytes), byteSize: githubAccountCompiled.bytes.byteLength }],
        builtWith: { bundler: 'esbuild', version: '0.27.2' }, executable: { exports: ['activate'] }, hostUiApiRange: '^1.0.0' });
    const githubCollectionContracts = githubManifest.contributes.accountCollections.map(contribution => {
        const contract = normalizePluginAccountCollectionContractV1({ pluginId: githubManifest.id, contribution });
        return { pluginId: contract.pluginId, collectionId: contract.collectionId,
            schemaVersion: contract.schemaVersion, contractDigest: contract.contractDigest };
    });
    const githubDeclaration: BundledPluginUiDeclaration = { pluginId: githubManifest.id, pluginVersion: githubManifest.version, displayName: typeof githubManifest.displayName === 'string' ? githubManifest.displayName : githubManifest.displayName.fallback,
        packageName: '@happier-dev/plugins-scm-github', normalizedManifest: githubManifest, artifactGraphs: [githubArtifact, githubAccountArtifact],
        entriesById: projectPluginPortableUiDeclarationsV1(githubManifest, [githubArtifact, githubAccountArtifact]),
        declaredExecution: {
            daemonActions: githubManifest.contributes.actions?.some(action => !action.execution || action.execution.target === 'daemon') === true,
            contributionPoints: (githubManifest.contributes.pluginContributionPoints?.length ?? 0) > 0,
        }, collectionContracts: githubCollectionContracts };
    const channelsManifestSource = '../../../../../../../packages/plugins/channels/src/manifest';
    const channelsModule = await vi.importActual<Readonly<{ PLUGIN_MANIFEST: unknown }>>(channelsManifestSource);
    const channelsManifest = PluginPortableReleaseManifestV1Schema.parse(channelsModule.PLUGIN_MANIFEST);
    const channelsRoot = join(root, 'packages/plugins/channels');
    const channelsCompiled = await compileUniversalPluginUiCommonJs({ projectRoot: channelsRoot,
        entryPath: join(channelsRoot, 'src/accountRuntime.ts'), artifactId: 'channels-account-runtime',
        requestedExports: ['activate'], exportConditions: ['happier-source'],
        resolveSourceImport: specifier => packages.has(packageNameOfSpecifier(specifier))
            ? resolveWorkspaceSource(packages, specifier, { conditions: ['react-native', 'browser'] }) : undefined,
    });
    packaged.channelsAccountBytes = channelsCompiled.bytes;
    const channelsPath = 'react-native/channels-account-runtime/entry.cjs.bundle';
    const channelsArtifact = PluginUiArtifactsManifestEntryV2Schema.parse({ artifactId: 'channels-account-runtime', tier: 'reactNative',
        entry: channelsPath, digest: computePluginUiArtifactFileSetSha256DigestV1([{ relativePath: channelsPath, bytes: channelsCompiled.bytes }]),
        files: [{ relativePath: channelsPath, digest: computePluginUiArtifactSha256DigestV1(channelsCompiled.bytes), byteSize: channelsCompiled.bytes.byteLength }],
        builtWith: { bundler: 'esbuild', version: '0.27.2' }, executable: { exports: ['activate'] }, hostUiApiRange: '^1.0.0' });
    const channelsGlance = await compileUniversalPluginUiCommonJs({
        projectRoot: channelsRoot, entryPath: join(channelsRoot, 'src/ui/glance/channelsGlance.tsx'),
        artifactId: 'channels-glance-native', requestedExports: ['renderSurface'], exportConditions: ['happier-source'],
        resolveSourceImport: specifier => packages.has(packageNameOfSpecifier(specifier))
            ? resolveWorkspaceSource(packages, specifier, { conditions: ['react-native', 'browser'] }) : undefined,
    });
    packaged.channelsGlanceBytes = channelsGlance.bytes;
    packaged.channelsGlanceHostModules = [...channelsGlance.externalSpecifiers];
    const glancePath = 'react-native/channels-glance-native/entry.cjs.bundle';
    const glanceArtifact = PluginUiArtifactsManifestEntryV2Schema.parse({ artifactId: channelsGlance.artifactId, tier: 'reactNative',
        entry: glancePath, digest: computePluginUiArtifactFileSetSha256DigestV1([{ relativePath: glancePath, bytes: channelsGlance.bytes }]),
        files: [{ relativePath: glancePath, digest: computePluginUiArtifactSha256DigestV1(channelsGlance.bytes), byteSize: channelsGlance.bytes.byteLength }],
        builtWith: { bundler: 'esbuild', version: channelsGlance.esbuildVersion }, executable: { exports: ['renderSurface'] }, hostUiApiRange: '^1.0.0' });
    const channelsArtifacts = [channelsArtifact, glanceArtifact];
    const channelsDeclaration: BundledPluginUiDeclaration = { pluginId: channelsManifest.id, pluginVersion: channelsManifest.version, displayName: typeof channelsManifest.displayName === 'string' ? channelsManifest.displayName : channelsManifest.displayName.fallback,
        packageName: '@happier-dev/plugins-channels', normalizedManifest: channelsManifest, artifactGraphs: channelsArtifacts,
        collectionContracts: channelsManifest.contributes.accountCollections.map(contribution => {
            const contract = normalizePluginAccountCollectionContractV1({ pluginId: channelsManifest.id, contribution });
            return { pluginId: contract.pluginId, collectionId: contract.collectionId,
                schemaVersion: contract.schemaVersion, contractDigest: contract.contractDigest };
        }),
        entriesById: projectPluginPortableUiDeclarationsV1(channelsManifest, channelsArtifacts),
        declaredExecution: { daemonActions: true, contributionPoints: true } };
    const lazyDeclarations: PluginHostBundledUiDeclaration[] = [githubDeclaration, channelsDeclaration].map(declaration => ({
        ...declaration, normalizedManifest: undefined, presentationManifest: declaration.normalizedManifest,
        loadDeclaration: async () => declaration,
    }));
    if (readGithubTriageDeclarationBytes) {
        const scope = projectBundledPluginUiTargetDeclarations(githubDeclaration)
            .find(declaration => declaration.targetPluginId === manifest.id);
        if (!scope) throw new Error('Expected GitHub to contribute to Triage');
        lazyDeclarations[0] = {
            ...await projectBundledPluginUiFirstPaintDeclaration(githubDeclaration),
            loadDeclaration: async () => githubDeclaration,
            loadTargetedDeclarations: {
                [manifest.id]: async () => {
                    await readGithubTriageDeclarationBytes();
                    return scope.manifest;
                },
            },
        };
    }
    return { BUNDLED_PLUGIN_UI_APP_DECLARATIONS: [{ ...triageFirstPaint, async loadDeclaration() {
        await packaged.readTriageDeclarationBytes();
        return uiDeclaration;
    } },
        ...lazyDeclarations],
        BUNDLED_PLUGIN_UI_APP_ARTIFACTS: [{ pluginId: manifest.id, releaseVersion: manifest.version,
        artifactId: artifact.artifactId, tier: artifact.tier, digest: artifact.digest, artifactGraph: artifact,
        files: [{ relativePath, asset: 1 }] }, { pluginId: githubManifest.id, releaseVersion: githubManifest.version,
        artifactId: githubArtifact.artifactId, tier: githubArtifact.tier, digest: githubArtifact.digest, artifactGraph: githubArtifact,
        files: [{ relativePath: githubPath, asset: 2 }] }, { pluginId: githubManifest.id, releaseVersion: githubManifest.version,
        artifactId: githubAccountArtifact.artifactId, tier: githubAccountArtifact.tier, digest: githubAccountArtifact.digest, artifactGraph: githubAccountArtifact,
        files: [{ relativePath: githubAccountPath, asset: 5 }] }, { pluginId: channelsManifest.id, releaseVersion: channelsManifest.version,
        artifactId: channelsArtifact.artifactId, tier: channelsArtifact.tier, digest: channelsArtifact.digest, artifactGraph: channelsArtifact,
        files: [{ relativePath: channelsPath, asset: 6 }] }, { pluginId: channelsManifest.id, releaseVersion: channelsManifest.version,
        artifactId: glanceArtifact.artifactId, tier: glanceArtifact.tier, digest: glanceArtifact.digest, artifactGraph: glanceArtifact,
        files: [{ relativePath: glancePath, asset: 11 }] }, { pluginId: manifest.id, releaseVersion: manifest.version,
        artifactId: mountedArtifact.artifactId, tier: mountedArtifact.tier, digest: mountedArtifact.digest, artifactGraph: mountedArtifact,
        files: [{ relativePath: mountedPath, asset: 7 }] }, { pluginId: manifest.id, releaseVersion: manifest.version,
        artifactId: sessionEntriesArtifact.artifactId, tier: sessionEntriesArtifact.tier, digest: sessionEntriesArtifact.digest, artifactGraph: sessionEntriesArtifact,
        files: [{ relativePath: sessionEntriesPath, asset: 9 }] }, { pluginId: manifest.id, releaseVersion: manifest.version,
        artifactId: latestArtifact.artifactId, tier: latestArtifact.tier, digest: latestArtifact.digest, artifactGraph: latestArtifact,
        files: [{ relativePath: latestPath, asset: 10 }] }, { pluginId: manifest.id, releaseVersion: manifest.version,
        artifactId: tasksArtifact.artifactId, tier: tasksArtifact.tier, digest: tasksArtifact.digest, artifactGraph: tasksArtifact,
        files: [{ relativePath: tasksPath, asset: 12 }] }, ...[detailArtifact, pageArtifact].map((graph, index) => ({
            pluginId: manifest.id, releaseVersion: manifest.version, artifactId: graph.artifactId, tier: graph.tier,
            digest: graph.digest, artifactGraph: graph, files: [{ relativePath: graph.entry, asset: index + 3 }],
        }))], BUNDLED_PLUGIN_BRAND_MARKS: [] };
}
vi.mock('expo-asset', () => ({ Asset: { fromModule: (asset: number) => ({ localUri: `file:///test-app/${asset}.bundle`,
    downloadAsync: async () => undefined }) } }));
vi.mock('expo-file-system', () => ({ File: class {
    exists = true;
    constructor(private readonly uri: string) {}
    bytes = async () => {
        if (this.uri.endsWith('/10.bundle')) {
            await packaged.readTriageLatestWidgetBytes();
            return packaged.latestWidgetBytes;
        }
        return this.uri.endsWith('/12.bundle') ? packaged.tasksWidgetBytes
        : this.uri.endsWith('/11.bundle') ? packaged.channelsGlanceBytes
        : this.uri.endsWith('/9.bundle') ? packaged.sessionEntriesBytes
        : this.uri.endsWith('/7.bundle') ? packaged.mountedBytes
        : this.uri.endsWith('/6.bundle') ? packaged.channelsAccountBytes
        : this.uri.endsWith('/5.bundle') ? packaged.githubAccountBytes
        : this.uri.endsWith('/2.bundle') ? packaged.githubBytes
        : this.uri.endsWith('/3.bundle') ? packaged.detailBytes
            : this.uri.endsWith('/4.bundle') ? packaged.pageBytes : packaged.bytes;
    };
} }));
// Render the native overlay inline so the real Edit inputs wizard can mount.
vi.mock('@/components/ui/popover/Popover', async (importOriginal) => {
    const { createInlinePopoverModuleMock } = await import('@/dev/testkit/mocks/popover');
    return createInlinePopoverModuleMock(() => importOriginal<typeof import('@/components/ui/popover/Popover')>());
});
vi.mock('react-native', async (importOriginal) => {
    const actual = await importOriginal<typeof import('react-native')>();
    const { createCapturingFlatListMock } = await import('@/dev/testkit/mocks/virtualizedList');
    return { ...actual, ...createCapturingFlatListMock().module };
});
vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    // The user-presentation boundary approves the real present-user gate.
    return createModalModuleMock({ confirmResult: true, renderCustomModals: true, settleTransientConfirmations: false }).module;
});
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', async () => {
    const { createServerScopedMachineRpcBoundaryMock } = await import('@/dev/testkit/mocks/serverScopedRpc');
    return createServerScopedMachineRpcBoundaryMock(async input => {
        const reply = packaged.machineRpc(input);
        if (reply !== undefined) return reply;
        throw new Error('No Machine is selected');
    });
});

// Expo is the native HTTP leaf; keep the same real Account request harness.
vi.mock('expo/fetch', async () => (await import('@/dev/testkit/mocks/expoFetch'))
    .createExpoFetchModuleMock((input, init) => account.home.request(input, init)));

export const account = createProviderSettingsAccountHarness();
export async function bridgePackagedHostModules(specifiers: readonly string[]) {
    // Load the real Vitest namespaces for the artifact's call-time Node requires.
    const packages = await readWorkspacePackages(resolve(process.cwd(), '../..'));
    const require = createRequire(import.meta.url);
    await Promise.all(specifiers
        .filter(specifier => /^@happier-dev\/(?:plugin-sdk|plugin-ui|protocol)(?:\/|$)/u.test(specifier))
        .map(async specifier => {
            const bridge = await loadVitestModuleForNodeRequire(pathToFileURL(require.resolve(specifier)),
                () => import(pathToFileURL(resolveWorkspaceSource(packages, specifier, { conditions: ['react-native', 'browser'] })).href));
            onTestFinished(bridge.dispose);
        }));
}

export async function resetTriageDispatchFixture() {
    const { clearPluginAccountAvailabilityProjection } = await import('./projection');
    const { storage } = await import('@/sync/domains/state/storage');
    const { Modal } = await import('@/modal');
    clearPluginAccountAvailabilityProjection();
    await account.reset();
    storage.setState(storage.getInitialState(), true);
    packaged.machineRpc.mockReset();
    vi.mocked(Modal.show).mockClear();
}
