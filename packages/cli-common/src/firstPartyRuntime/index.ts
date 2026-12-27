export { PUBLIC_RELEASE_RING_IDS } from '@happier-dev/release-runtime/releaseRings';

export {
  FIRST_PARTY_RUNTIME_KINDS,
  isFirstPartyRuntimeKind,
} from './runtimeKinds.js';
export type { FirstPartyRuntimeKind } from './runtimeKinds.js';

export {
  FIRST_PARTY_COMPONENT_IDS,
  firstPartyComponentCatalog,
  getFirstPartyComponentCatalogEntry,
  listFirstPartyComponentCatalogEntries,
  resolveFirstPartyComponentPublicReleaseVariant,
} from './componentCatalog.js';
export type {
  FirstPartyComponentCatalogEntry,
  FirstPartyComponentId,
  FirstPartyComponentPublicReleaseVariant,
} from './componentCatalog.js';

export {
  resolveFirstPartyInstallLayout,
  resolveFirstPartyVersionInstallPath,
} from './installLayout.js';
export type { FirstPartyInstallLayout } from './installLayout.js';

export { resolveRetainedVersionIds } from './retentionPolicy.js';
export type { FirstPartyRetentionResolution } from './retentionPolicy.js';

export { resolveInstalledFirstPartyComponentPaths } from './resolveInstalledComponentPaths.js';
export {
  validateDesktopBundleId,
  resolveDesktopResourceOwnershipPath,
  readDesktopResourceOwnership,
  recordDesktopResourceUse,
  releaseDesktopResourceUse,
  withDesktopResourceOwnership,
} from './desktopResourceOwnership.js';
export type { DesktopResourceOwnership } from './desktopResourceOwnership.js';
export { uninstallManagedFirstPartyComponent, uninstallDesktopOwnedCli } from './uninstallManagedFirstPartyComponent.js';
export type { UninstallManagedFirstPartyComponentResult } from './uninstallManagedFirstPartyComponent.js';
export { doesCliLauncherUseInstallation, readManagedCliLauncherSelection } from './managedCliShimInstall.js';
export type { InstalledFirstPartyComponentPaths } from './resolveInstalledComponentPaths.js';
export { resolveJunctionFreeCurrentPath } from './resolveJunctionFreeCurrentPath.js';
export {
  isSelfContainedCliBinary,
  resolveInstalledCliRuntimeRootPath,
  resolveSelfContainedCliRuntimeRootPath,
} from './resolveSelfContainedCliRuntimeRoot.js';
export {
  readInstalledVersionMarkers,
  readInstalledVersionMarkersSync,
  writeInstalledVersionMarker,
} from './versionMarkers.js';
export {
  readDefaultManagedReleaseChannel,
  readDefaultManagedReleaseChannelSync,
  resolveDefaultManagedReleaseChannelStatePath,
  writeDefaultManagedReleaseChannel,
} from './defaultReleaseChannelState.js';
export {
  readHappierCliChoiceSync,
  resolveHappierCliChoiceStatePath,
  writeHappierCliChoice,
} from './happierCliChoice.js';
export type { HappierCliChoice } from './happierCliChoice.js';
export { describeHappierCliOrigin } from './happierCliOrigin.js';
export type { HappierCliOrigin } from './happierCliOrigin.js';
export {
  DAEMON_SERVICE_MANAGED_CLI_RELEASE_CHANNEL_ENV_KEYS,
  STANDARD_MANAGED_CLI_RELEASE_CHANNEL_ENV_KEYS,
  resolveManagedCliReleaseChannel,
  resolveManagedCliReleaseChannelSync,
  resolveManagedCliToolNameForRing,
} from './resolveManagedCliReleaseChannel.js';
export type {
  ManagedCliReleaseChannelMarkerFallback,
  ManagedCliReleaseChannelSource,
  ManagedCliToolName,
  ResolvedManagedCliReleaseChannel,
} from './resolveManagedCliReleaseChannel.js';
export {
  prepareFirstPartyComponentPayloadFromGitHubRelease,
  resolveFirstPartyComponentRelease,
} from './prepareFirstPartyComponentPayloadFromGitHubRelease.js';
export type {
  FirstPartyReleaseArtifactSource,
  PreparedFirstPartyComponentPayload,
  ResolvedFirstPartyComponentRelease,
} from './prepareFirstPartyComponentPayloadFromGitHubRelease.js';
export { extractReleasePayloadRootFromArchive } from './extractReleasePayloadRootFromArchive.js';

export { listInstalledVersionIdsNewestFirst } from './listInstalledVersionIdsNewestFirst.js';
export { installVersionedPayload } from './installVersionedPayload.js';
export { promoteVersionedPayload } from './promoteVersionedPayload.js';
export type { FirstPartyPayloadPromotionResult } from './promoteVersionedPayload.js';

export { pruneRetainedVersions } from './pruneRetainedVersions.js';
export type { FirstPartyPruneRetainedVersionsResult } from './pruneRetainedVersions.js';

export {
  FirstPartyPayloadMutationLockError,
  withFirstPartyActivationLock,
  withFirstPartyPayloadMutationLock,
} from './withFirstPartyPayloadMutationLock.js';
export {
  ManagedCliUpdateError,
  readLastCliUpdateResult,
  runManagedCliUpdate,
  watchLastCliUpdateResult,
} from './runManagedCliUpdate.js';
export type {
  ManagedCliUpdateParams,
  ManagedCliUpdateResult,
  ManagedCliUpdateRestart,
} from './runManagedCliUpdate.js';

export {
  formatPinnedDaemonServiceRestartCommand,
  planServiceDaemonsRestartAfterCliUpdate,
} from './serviceDaemonsToRestartAfterCliUpdate.js';
export type {
  ServiceDaemonBeforeCliUpdate,
  ServiceDaemonsRestartAfterCliUpdatePlan,
} from './serviceDaemonsToRestartAfterCliUpdate.js';

export { syncInstalledFirstPartyShims } from './syncInstalledFirstPartyShims.js';
export type { SyncInstalledFirstPartyShimsResult } from './syncInstalledFirstPartyShims.js';
export { resolveDesiredShimTargets } from './resolveDesiredShimTargets.js';
export type { DesiredFirstPartyShimTarget } from './resolveDesiredShimTargets.js';
export {
  checkRelayRuntimeHealth,
  resolveConfiguredRelayRuntimeBinaryOverride,
  resolveConfiguredRelayRuntimePaths,
  normalizeRelayRuntimeStatus,
  resolveRelayRuntimeDefaults,
} from './relayRuntime.js';
export type {
  RelayRuntimeConfiguredPaths,
  RelayRuntimeDefaults,
  RelayRuntimeHealthResult,
  RelayRuntimeNormalizedStatus,
} from './relayRuntime.js';

export {
  appendPrismaSqliteConnectionParams,
  DEFAULT_PRISMA_SQLITE_BUSY_TIMEOUT_MS,
  DEFAULT_SERVER_LIGHT_SQLITE_CONNECTION_LIMIT,
  applyEnvOverridesToEnvText,
  parseEnvText,
  renderPrismaCompatibleSqliteDatabaseUrl,
  renderSelfHostServerEnvText,
  resolveSelfHostServerMigrationPlan,
  resolveServerMigrationsEnabled,
  resolvePrismaSqliteDatabaseUrlOptionsFromEnv,
  resolveServerLightSqliteDatabaseUrlOptionsFromEnv,
  resolvePrismaSqliteDatabaseFilePath,
  readPrismaSqliteConnectionParams,
} from './selfHostServerEnv.js';
export type { PrismaSqliteDatabaseUrlOptions, SelfHostServerMigrationPlan } from './selfHostServerEnv.js';

export {
  SERVER_RUNTIME_DIRECTORY_ENTRY_NAMES,
  assertPackagedServerRuntimeClosure,
  relocateServerRuntimeArtifactClosure,
  resolveManagedServerRuntimePaths,
  resolveServerRuntimeExecutableNames,
  resolveServerRuntimePayloadRootFromBinaryPath,
} from './serverRuntimeArtifactLayout.js';

export { installOrUpdateRelayRuntimeLocal } from './relayRuntimeInstall.js';

export {
  HAPPIER_DESKTOP_PATH_MARKER_LINE,
  HAPPIER_DESKTOP_WINDOWS_PATH_MOVES_VARIABLE,
  HAPPIER_DESKTOP_WINDOWS_PATH_PROVENANCE_VARIABLE,
  ensureHappierCliPathExposure,
  removeHappierCliPathExposure,
  renderHappierCliPathExportLine,
  resolveForeignHappierCli,
  resolveHappierCliSearchPath,
  resolveTerminalHappierCli,
} from './ensureHappierCliPathExposure.js';
export type {
  HappierCliPathExposureResult,
  HappierCliPathRemovalResult,
  TerminalHappierCli,
} from './ensureHappierCliPathExposure.js';
export { FirstPartyAcquisitionError, readAcquisitionFailureCause, redactAcquisitionDiagnostic } from './acquisitionProgress.js';
export type { FirstPartyAcquisitionOptions } from './acquisitionProgress.js';
export * from './desktopInstallations.js';
