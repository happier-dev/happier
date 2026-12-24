export type {
  AgentInstallProgressEvent,
  AgentInstallProgressCallback,
  InstallAgentCliResult,
  AgentCliInstallCommand,
  AgentCliInstallIntent,
  AgentCliInstallMode,
  AgentCliInstallPlan,
  AgentCliInstallPlanResult,
  AgentCliUpdateTarget,
  AgentCliTargetRelease,
  InstallAgentCliForTargetResult,
} from './install.js';
export type {
  AgentCliInstallSource,
  AgentCliLatestVersionFacts,
  AgentCliLatestVersionSource,
  AgentCliUpdateFacts,
} from './update.js';
export {
  classifyAgentCliInstall,
  resolveAgentCliLatestVersionSource,
  resolveAgentCliNpmPackageName,
} from './update.js';
export {
  canAgentCliRunInSessionTarget,
  planAgentCliInstall,
  planAgentCliInstallForRuntime,
  resolvePlatformFromNodePlatform,
} from './install.js';
export type {
  AgentCliJavaScriptRuntimeKind,
  AgentCliCommandResolution,
  AgentCliCommandResolutionOptions,
  AgentCliResolutionSource,
  AgentCliRuntimeDescriptor,
  AgentCliSourcePolicy,
  AgentCliTargetPlatform,
} from './resolution.js';
export type {
  ManagedAgentCliPreparation,
  ManagedAgentCliPreparationErrorCode,
  ManagedAgentCliResolution,
} from './prepareForRuntime.js';
export { resolveManagedToolsRoot } from './managedToolsRoot.js';
export {
  resolveGhNativeToken, resolveGhSelection, resolveSystemGhBinPath, resolveManagedGhBinPath,
  runGhCommand, ghInstallDir, ghBinPath,
  type GhNativeTokenResult, type GhCommandDeps, type GhCommandParams, type GhCommandResult,
} from './gh.js';
export {
  isAgentCliPathRunnable,
  readBackendCliSourcePreferenceForAgent,
  agentCliPathRequiresJavaScriptRuntime,
  readBackendCliSourcePreference,
  readAgentCliOverride,
  readAgentCliOverrideForRuntime,
  resolveAgentCliJavaScriptRuntimeCommand,
  resolveAgentCliJavaScriptRuntimeKind,
  resolveAgentCliCommand,
  resolveAgentCliCommandForRuntime,
  resolveAgentCliManagedCommandPath,
  resolveAgentCliManagedCommandPathForRuntime,
  resolveAgentCliManagedInstallRootForRuntime,
} from './resolution.js';
export {
  hasAgentCliManagedInstallForRuntime,
  readManagedAgentCliInstallMetadata,
  type ManagedAgentCliAcpMetadata,
} from './removeManagedInstall.js';
export {
  managedAcpAccountNamespace,
  managedAcpInstallId,
  readManagedAcpInstallNamespace,
} from './managedAcpInstallIdentity.js';
export {
  buildManagedUvEnvironment,
  managedUvInstallDir,
  managedUvBinPath,
  resolveExistingManagedUvCommand,
} from './managedUv.js';
export {
  buildManagedUvAgentEnvironment,
  type ManagedUvAgentSpec,
} from './install/managedUvInstall.js';
export {
  managedJavaScriptRuntimeBinPath,
  managedJavaScriptRuntimeInstallDir,
  readExplicitJavaScriptRuntimeCommand,
  resolveJavaScriptRuntimePathEntries,
  resolveJavaScriptRuntimeCommand,
  resolveHappierScriptRuntimeCommand,
  resolveExplicitJavaScriptRuntimeCommand,
  resolveExistingManagedJavaScriptRuntimeCommand,
  resolveDirectJavaScriptRuntimeCommand,
} from './managedJavaScriptRuntime.js';
export { AgentCliDownloadError } from './downloadGitHubReleaseAsset.js';
export {
  extractExactWheelAsset,
  installPypiWheelAsset,
  isPypiWheelAssetVersionSatisfied,
  normalizePypiProjectName,
  PypiWheelAssetError,
  readInstalledPypiWheelAsset,
  resolvePypiWheelAsset,
  resolvePypiWheelAssetHostCompatibility,
  type InstalledPypiWheelAsset,
  type InstalledPypiWheelAssetMetadata,
  type PypiWheelAssetCompatibilityProbe,
  type PypiWheelAssetDiagnosticCode,
  type PypiWheelAssetFetchJson,
  type PypiWheelAssetFetchWheel,
  type PypiWheelAssetHostCompatibility,
  type PypiWheelAssetHostPlatform,
  type PypiWheelAssetLinuxLibc,
  type PypiWheelAssetPlatformMap,
  type PypiWheelAssetResolution,
  type PypiWheelAssetSimpleIndex,
  type PypiWheelAssetSimpleIndexFile,
  type PypiWheelAssetSupportedPlatform,
  type ResolvedPypiWheelAsset,
} from './pypiWheelAsset/index.js';
export {
  buildManagedPnpmEnvironment,
  managedPnpmBinPath,
  managedPnpmInstallDir,
  resolveExistingPnpmCommand,
} from './managedPnpm.js';
export { resolveHappyHomeDirFromEnvironment } from './resolveHappyHomeDir.js';
export type { InstalledJavaScriptTool } from './installedJavaScriptTool.js';
export { resolveManagedPackageJavaScriptEntry } from './managedPackageBin.js';
export { resolveManagedDependencyCommand, validateManagedDependencyCommand } from './managedDependencyCommand.js';
export type { ManagedDependencyCommand, ManagedDependencyLaunchDeclaration } from './managedDependencyCommand.js';
export { selectManagedDependencyReleaseAsset } from './managedDependencyRelease.js';
export type { ManagedDependencyReleaseDeclaration, ManagedDependencyReleaseAsset } from './managedDependencyRelease.js';
export {
  expandHomeDirPath,
  resolveHomeDirFromEnvironment,
} from '../path/expandHomeDirPath.js';

// Lazy async delegates keep heavy installer, archive, and network subgraphs off the cold import path.
export async function fetchAgentCliLatestVersion(
  ...args: Parameters<typeof import('./update.js').fetchAgentCliLatestVersion>
): ReturnType<typeof import('./update.js').fetchAgentCliLatestVersion> {
  return await (await import('./update.js')).fetchAgentCliLatestVersion(...args);
}

export async function installAgentCli(
  ...args: Parameters<typeof import('./install.js').installAgentCli>
): ReturnType<typeof import('./install.js').installAgentCli> {
  return await (await import('./install.js')).installAgentCli(...args);
}

export async function installAgentCliForRuntime(
  ...args: Parameters<typeof import('./install.js').installAgentCliForRuntime>
): ReturnType<typeof import('./install.js').installAgentCliForRuntime> {
  return await (await import('./install.js')).installAgentCliForRuntime(...args);
}

export async function installAgentCliForTarget(
  ...args: Parameters<typeof import('./install.js').installAgentCliForTarget>
): ReturnType<typeof import('./install.js').installAgentCliForTarget> {
  return await (await import('./install.js')).installAgentCliForTarget(...args);
}

export async function prepareAgentCliForRuntime(
  ...args: Parameters<typeof import('./prepareForRuntime.js').prepareAgentCliForRuntime>
): ReturnType<typeof import('./prepareForRuntime.js').prepareAgentCliForRuntime> {
  return await (await import('./prepareForRuntime.js')).prepareAgentCliForRuntime(...args);
}

export async function removeAgentCliManagedInstallForRuntime(
  ...args: Parameters<typeof import('./removeManagedInstall.js').removeAgentCliManagedInstallForRuntime>
): ReturnType<typeof import('./removeManagedInstall.js').removeAgentCliManagedInstallForRuntime> {
  return await (await import('./removeManagedInstall.js')).removeAgentCliManagedInstallForRuntime(...args);
}

export async function ensureManagedUvCommand(
  ...args: Parameters<typeof import('./managedUv.js').ensureManagedUvCommand>
): ReturnType<typeof import('./managedUv.js').ensureManagedUvCommand> {
  return await (await import('./managedUv.js')).ensureManagedUvCommand(...args);
}

export async function installManagedUvAgent(
  ...args: Parameters<typeof import('./install/managedUvInstall.js').installManagedUvAgent>
): ReturnType<typeof import('./install/managedUvInstall.js').installManagedUvAgent> {
  return await (await import('./install/managedUvInstall.js')).installManagedUvAgent(...args);
}

export async function resolveManagedUvAgentCommand(
  ...args: Parameters<typeof import('./install/managedUvInstall.js').resolveManagedUvAgentCommand>
): ReturnType<typeof import('./install/managedUvInstall.js').resolveManagedUvAgentCommand> {
  return await (await import('./install/managedUvInstall.js')).resolveManagedUvAgentCommand(...args);
}

export async function readManagedUvAgentMetadata(
  ...args: Parameters<typeof import('./install/managedUvInstall.js').readManagedUvAgentMetadata>
): ReturnType<typeof import('./install/managedUvInstall.js').readManagedUvAgentMetadata> {
  return await (await import('./install/managedUvInstall.js')).readManagedUvAgentMetadata(...args);
}

export async function uninstallManagedUvAgent(
  ...args: Parameters<typeof import('./install/managedUvInstall.js').uninstallManagedUvAgent>
): ReturnType<typeof import('./install/managedUvInstall.js').uninstallManagedUvAgent> {
  return await (await import('./install/managedUvInstall.js')).uninstallManagedUvAgent(...args);
}

export async function ensureManagedJavaScriptRuntimeCommand(
  ...args: Parameters<typeof import('./managedJavaScriptRuntime.js').ensureManagedJavaScriptRuntimeCommand>
): ReturnType<typeof import('./managedJavaScriptRuntime.js').ensureManagedJavaScriptRuntimeCommand> {
  return await (await import('./managedJavaScriptRuntime.js')).ensureManagedJavaScriptRuntimeCommand(...args);
}

export async function downloadGitHubReleaseAsset(
  ...args: Parameters<typeof import('./downloadGitHubReleaseAsset.js').downloadGitHubReleaseAsset>
): ReturnType<typeof import('./downloadGitHubReleaseAsset.js').downloadGitHubReleaseAsset> {
  return await (await import('./downloadGitHubReleaseAsset.js')).downloadGitHubReleaseAsset(...args);
}

export async function extractGitHubReleaseAsset(
  ...args: Parameters<typeof import('./extractGitHubReleaseAsset.js').extractGitHubReleaseAsset>
): ReturnType<typeof import('./extractGitHubReleaseAsset.js').extractGitHubReleaseAsset> {
  return await (await import('./extractGitHubReleaseAsset.js')).extractGitHubReleaseAsset(...args);
}

export async function createManagedToolScratchDir(
  ...args: Parameters<typeof import('./createManagedToolScratchDir.js').createManagedToolScratchDir>
): ReturnType<typeof import('./createManagedToolScratchDir.js').createManagedToolScratchDir> {
  return await (await import('./createManagedToolScratchDir.js')).createManagedToolScratchDir(...args);
}

export async function promoteManagedCurrentInstall(
  ...args: Parameters<typeof import('./promoteManagedCurrentInstall.js').promoteManagedCurrentInstall>
): ReturnType<typeof import('./promoteManagedCurrentInstall.js').promoteManagedCurrentInstall> {
  return await (await import('./promoteManagedCurrentInstall.js')).promoteManagedCurrentInstall(...args);
}

export async function ensureManagedPnpmCommand(
  ...args: Parameters<typeof import('./managedPnpm.js').ensureManagedPnpmCommand>
): ReturnType<typeof import('./managedPnpm.js').ensureManagedPnpmCommand> {
  return await (await import('./managedPnpm.js')).ensureManagedPnpmCommand(...args);
}

export async function resolveInstalledJavaScriptTool(
  ...args: Parameters<typeof import('./installedJavaScriptTool.js').resolveInstalledJavaScriptTool>
): ReturnType<typeof import('./installedJavaScriptTool.js').resolveInstalledJavaScriptTool> {
  return await (await import('./installedJavaScriptTool.js')).resolveInstalledJavaScriptTool(...args);
}
export {
  ArchiveReleaseReceiptSchema,
  computePinnedArchiveFileSha256Hex,
  hasPinnedArchiveManagedInstall,
  PINNED_ARCHIVE_MANAGED_EXECUTABLE_DIGEST_FILENAME,
  PINNED_ARCHIVE_MANAGED_VERSION_FILENAME,
  PinnedArchiveManagedDefinitionReceiptSchema,
  readPinnedArchiveManagedVersion,
  resolveInstalledPinnedArchiveExecutable,
  resolvePinnedArchiveCurrentRoot,
  resolvePinnedArchiveInstallRoot,
  safePinnedArchiveExecutablePath,
  type PinnedArchiveManagedVersion,
} from './pinnedArchiveReceipt.js';
