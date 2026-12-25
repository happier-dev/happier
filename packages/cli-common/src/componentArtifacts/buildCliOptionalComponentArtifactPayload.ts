import { cp, mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';

import { collectExternalRuntimeDependencies, projectCliRuntimeDependencyManifest } from '../../workspaceRuntimeDependencies.mjs';
import { getFirstPartyComponentCatalogEntry } from '../firstPartyRuntime/componentCatalog.js';
import { bundleInstalledPackageWithRuntimeDependencies } from '../workspaces/index.js';
import { execOrThrow, resolvePnpmCommand } from './commands.js';
import { stageCliProxyApiManagedRuntime } from './stageCliProxyApiManagedRuntime.js';
import { finalizeRuntimeArtifactPayload } from './finalizeRuntimeArtifactPayload.js';
import { IROH_NATIVE_PACKAGE_NAME, resolveStagedIrohNodeAddonName } from './stageIrohNativeRuntime.js';
import { resolveCliToolsPlatformDir, type BinaryTarget } from './targets.js';

export type CliOptionalComponentId =
  | 'happier-memory-runtime'
  | 'happier-voice-runtime'
  | 'happier-difftastic'
  | 'happier-ripgrep'
  | 'happier-zellij'
  | 'happier-cliproxyapi-managed'
  | 'happier-iroh-native';

type ToolArchiveEntry = Readonly<{
  tool: string;
  platformDir: string;
  archiveName: string;
  binaryName: string;
  licenseName?: string;
}>;

type CliToolUnpackModule = Readonly<{
  getToolArchiveManifest: () => readonly ToolArchiveEntry[];
  unpackTools: (options: Readonly<{ platformDir: string; toolsDir: string; tools: readonly string[] }>) => Promise<unknown>;
}>;

export async function buildCliOptionalComponentArtifactPayload(params: Readonly<{
  repoRoot: string;
  payloadDir: string;
  target: BinaryTarget;
  componentId: CliOptionalComponentId;
  cliProxyApiManagedRuntimeExecutablePath?: string;
  cliPayloadDir?: string;
}>): Promise<void> {
  const { repoRoot, payloadDir, target, componentId } = params;
  await rm(payloadDir, { recursive: true, force: true });
  await mkdir(payloadDir, { recursive: true });

  if (componentId === 'happier-memory-runtime' || componentId === 'happier-voice-runtime') {
    const cliPackageJsonPath = join(repoRoot, 'apps', 'cli', 'package.json');
    const cliPackageJson: unknown = JSON.parse(await readFile(cliPackageJsonPath, 'utf8'));
    const packageName = componentId === 'happier-memory-runtime'
      ? '@huggingface/transformers'
      : 'sherpa-onnx-node';
    const dependency = collectExternalRuntimeDependencies(projectCliRuntimeDependencyManifest(cliPackageJson))
      .find((entry) => entry.name === packageName);
    if (!dependency?.declaredSpec) {
      throw new Error(`[component-artifacts] missing CLI runtime dependency declaration for ${packageName}`);
    }
    bundleInstalledPackageWithRuntimeDependencies({
      packageName,
      declaredSpec: dependency.declaredSpec,
      resolveFromPackageJsonPath: cliPackageJsonPath,
      dereferenceRootDir: repoRoot,
      destNodeModulesDir: join(payloadDir, 'node_modules'),
    });
  } else if (componentId === 'happier-iroh-native') {
    if (!params.cliPayloadDir) throw new Error('[component-artifacts] missing release-built CLI payload for Iroh native');
    const staged = join(params.cliPayloadDir, 'node_modules', IROH_NATIVE_PACKAGE_NAME);
    const artifactName = await resolveStagedIrohNodeAddonName(join(repoRoot, 'packages', 'iroh-native'), target);
    const entrypoint = getFirstPartyComponentCatalogEntry(componentId).nodeEntrypointRelativePath;
    if (!entrypoint) throw new Error('[component-artifacts] missing Iroh native addon entrypoint');
    await cp(join(staged, 'native', artifactName), join(payloadDir, entrypoint));
    // The notices contain the verbatim licence texts from the same locked Cargo graph.
    for (const name of ['THIRD-PARTY-NOTICES.txt', 'sbom.cdx.json']) {
      await cp(join(staged, 'release-evidence', name), join(payloadDir, name));
    }
  } else if (componentId === 'happier-cliproxyapi-managed') {
    const scratch = await mkdtemp(join(tmpdir(), 'happier-gateway-payload-'));
    try {
      const staged = await stageCliProxyApiManagedRuntime({
        repoRoot,
        payloadDir: scratch,
        target,
        pnpm: resolvePnpmCommand({}),
        runCommand: execOrThrow,
        prebuiltExecutablePath: params.cliProxyApiManagedRuntimeExecutablePath,
      });
      if (!staged) throw new Error('[component-artifacts] missing CLIProxyAPI managed runtime');
      for (const path of [staged.executablePath, staged.licensePath, staged.thirdPartyNoticesPath]) {
        await cp(path, join(payloadDir, basename(path)));
      }
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  } else {
    const tool = componentId.slice('happier-'.length);
    const scriptPath = join(repoRoot, 'apps', 'cli', 'scripts', 'unpack-tools.cjs');
    const unpacker = createRequire(scriptPath)(scriptPath) as CliToolUnpackModule;
    const platformDir = resolveCliToolsPlatformDir(target);
    const entry = unpacker.getToolArchiveManifest().find((candidate) => candidate.tool === tool && candidate.platformDir === platformDir);
    if (!entry?.licenseName) throw new Error(`[component-artifacts] missing ${tool} archive/license for ${platformDir}`);
    const scratch = await mkdtemp(join(tmpdir(), `happier-${tool}-payload-`));
    try {
      const archivesDir = join(scratch, 'archives');
      await mkdir(archivesDir);
      for (const name of [entry.archiveName, entry.licenseName, 'checksums.sha256']) {
        await cp(join(repoRoot, 'apps', 'cli', 'tools', 'archives', name), join(archivesDir, name));
      }
      await unpacker.unpackTools({ toolsDir: scratch, platformDir, tools: [tool] });
      const component = getFirstPartyComponentCatalogEntry(componentId);
      await cp(join(scratch, 'unpacked', entry.binaryName), join(payloadDir, `${component.binaryRelativePath}${target.exeExt}`));
      await cp(join(scratch, 'unpacked', entry.licenseName), join(payloadDir, entry.licenseName));
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  }
  await finalizeRuntimeArtifactPayload(payloadDir, target, {
    pruneDependencyDeclarations: componentId === 'happier-memory-runtime' || componentId === 'happier-voice-runtime',
  });
}
