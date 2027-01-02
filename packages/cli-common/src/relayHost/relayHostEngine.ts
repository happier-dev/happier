import type { SshCommandFailurePhase } from '@happier-dev/protocol/ssh/commandFailure';
import { createHash, randomUUID } from 'node:crypto';
import { readDatabaseUpgradeOutput } from '../firstPartyRuntime/databaseUpgradeProgress.js';
import { existsSync } from 'node:fs';
import type { spawnBackgroundSync as SpawnBackgroundSync } from '../process/spawnBackgroundSync.js';
import { rm, readFile } from 'node:fs/promises';
import { createConnection } from 'node:net';
import { homedir } from 'node:os';
import { dirname, join, posix as posixPath } from 'node:path';

import { PUBLIC_RELEASE_RING_IDS, getReleaseRingPublicLabel, type PublicReleaseRingId } from '@happier-dev/release-runtime/releaseRings';
import type { resolveBuildDefaultProfile as ResolveBuildDefaultProfile } from '../happierCloud.js';
import type { OrganizationPolicyLoadResult } from '@happier-dev/protocol/organizationPolicy/organizationPolicyV1';

type OrganizationPolicyModule = typeof import('@happier-dev/protocol/organizationPolicy/organizationPolicyV1');
let organizationPolicyPromise: Promise<OrganizationPolicyModule> | undefined;
function loadOrganizationPolicyModule(): Promise<OrganizationPolicyModule> {
  return (organizationPolicyPromise ??= import('@happier-dev/protocol/organizationPolicy/organizationPolicyV1').catch((error) => {
    organizationPolicyPromise = undefined;
    throw error;
  }));
}
import type { ServiceBackend, ServiceSpec, WindowsScheduledTaskStatusSnapshot } from '../service/index.js';
import type { RelayRuntimeDefaults } from '../firstPartyRuntime/relayRuntime.js';
import type { ManagedRelayPurpose } from '../firstPartyRuntime/personalHome/personalHomeRuntimeSpec.js';
import type { PersonalHomeRuntimeLayout } from '../firstPartyRuntime/personalHome/layout.js';
import { buildRelayRuntimeHealthProbeCommand, RELAY_RUNTIME_HEALTH_OK_TOKEN } from './buildRelayRuntimeHealthProbeCommand.js';
import {
  PERSONAL_HOME_UPDATER_FORWARD_RECOVERY_CAPABILITY,
  PERSONAL_HOME_UPDATER_FORWARD_RECOVERY_CAPABILITY_ENV,
} from '../firstPartyRuntime/serverRuntimeContract.js';
import { readLaunchdServiceEnabled } from '../service/discovery/readLaunchdDisabledServices.js';
import { readLaunchdLoadedStatus } from '../service/discovery/readLaunchdLoadedStatus.js';
import { resolveLaunchdServiceDomain } from '../service/launchd.js';
import { writeOwnerOnlyTextFile } from '../service/ownerOnlyFile.js';

let spawnBackgroundSync!: typeof SpawnBackgroundSync;
let DEFAULT_HAPPIER_CLOUD_SERVER_URL!: string;
let resolveBuildDefaultProfile!: typeof ResolveBuildDefaultProfile;
let parsePowerShellQuotedText!: typeof import('../service/discovery/_shared.js').parsePowerShellQuotedText;
let applyServicePlan!: typeof import('../service/index.js').applyServicePlan;
let buildServiceCommandEnv!: typeof import('../service/index.js').buildServiceCommandEnv;
let buildReadWindowsScheduledTaskStatusPowerShellCommand!: typeof import('../service/index.js').buildReadWindowsScheduledTaskStatusPowerShellCommand;
let buildServiceDefinition!: typeof import('../service/index.js').buildServiceDefinition;
let readWindowsScheduledTaskStatuses!: typeof import('../service/index.js').readWindowsScheduledTaskStatuses;
let parseWindowsScheduledTaskStatusPowerShellJson!: typeof import('../service/index.js').parseWindowsScheduledTaskStatusPowerShellJson;
let resolveServiceBackend!: typeof import('../service/index.js').resolveServiceBackend;
let planServiceAction!: typeof import('../service/index.js').planServiceAction;
let checkRelayRuntimeHealth!: typeof import('../firstPartyRuntime/relayRuntime.js').checkRelayRuntimeHealth;
let resolveLocalRelayRuntimeDefaults!: typeof import('../firstPartyRuntime/relayRuntime.js').resolveLocalRelayRuntimeDefaults;
let resolveRelayRuntimeDefaults!: typeof import('../firstPartyRuntime/relayRuntime.js').resolveRelayRuntimeDefaults;
let installOrUpdateRelayRuntimeLocal!: typeof import('../firstPartyRuntime/relayRuntimeInstall.js').installOrUpdateRelayRuntimeLocal;
let resolveRelayRuntimeInstallRootMigrationSource!: typeof import('../firstPartyRuntime/relayRuntimeInstall.js').resolveRelayRuntimeInstallRootMigrationSource;
let resolvePersonalHomeRuntimeLayoutForInstallRoot!: typeof import('../firstPartyRuntime/relayRuntimeInstall.js').resolvePersonalHomeRuntimeLayoutForInstallRoot;
let resolveRelayRuntimeIncumbentPaths!: typeof import('../firstPartyRuntime/relayRuntimeInstall.js').resolveRelayRuntimeIncumbentPaths;
let uninstallRelayRuntimePayloadLocal!: typeof import('../firstPartyRuntime/relayRuntimeInstall.js').uninstallRelayRuntimePayloadLocal;
let waitForRelayRuntimeStartupReceipt!: typeof import('../firstPartyRuntime/relayRuntimeInstall.js').waitForRelayRuntimeStartupReceipt;
let isLocalRelayPortBindable!: typeof import('../firstPartyRuntime/resolveNonCollidingRelayPort.js').isLocalRelayPortBindable;
let resolveNonCollidingRelayPort!: typeof import('../firstPartyRuntime/resolveNonCollidingRelayPort.js').resolveNonCollidingRelayPort;
let mergeSelfHostServerEnvText!: typeof import('../firstPartyRuntime/selfHostServerEnv.js').mergeSelfHostServerEnvText;
let parseEnvText!: typeof import('../firstPartyRuntime/selfHostServerEnv.js').parseEnvText;
let renderPrismaCompatibleSqliteDatabaseUrl!: typeof import('../firstPartyRuntime/selfHostServerEnv.js').renderPrismaCompatibleSqliteDatabaseUrl;
let resolveServerLightSqliteDatabaseUrlOptionsFromEnv!: typeof import('../firstPartyRuntime/selfHostServerEnv.js').resolveServerLightSqliteDatabaseUrlOptionsFromEnv;
let resolveSelfHostSqliteAutoMigrateValue!: typeof import('../firstPartyRuntime/selfHostServerEnv.js').resolveSelfHostSqliteAutoMigrateValue;
let renderSelfHostServerEnvTextFromResolvedValues!: typeof import('../firstPartyRuntime/selfHostServerEnv.js').renderSelfHostServerEnvTextFromResolvedValues;
let resolveConfiguredSelfHostBaseUrl!: typeof import('../firstPartyRuntime/selfHostServerEnv.js').resolveConfiguredSelfHostBaseUrl;
let createPersonalHomeRuntimeSpec!: typeof import('../firstPartyRuntime/personalHome/personalHomeRuntimeSpec.js').createPersonalHomeRuntimeSpec;
let resolvePersistedManagedRelayPurpose!: typeof import('../firstPartyRuntime/personalHome/personalHomeRuntimeSpec.js').resolvePersistedManagedRelayPurpose;
let resolvePersonalHomeRuntimeLayout!: typeof import('../firstPartyRuntime/personalHome/layout.js').resolvePersonalHomeRuntimeLayout;
let withPersonalHomeOperationLock!: typeof import('../firstPartyRuntime/personalHome/lock.js').withPersonalHomeOperationLock;
let withPersonalHomeOperationAdmission!: typeof import('../firstPartyRuntime/personalHome/operationAdmission.js').withPersonalHomeOperationAdmission;
let hasMeaningfulPersonalHomeData!: typeof import('../firstPartyRuntime/personalHome/restore.js').hasMeaningfulPersonalHomeData;
let hasUninitializedPersonalHomeDatabase!: typeof import('../firstPartyRuntime/personalHome/restore.js').hasUninitializedPersonalHomeDatabase;
let assertPersonalHomeRelocationSourceAllowsActivation!: typeof import('../firstPartyRuntime/personalHome/relocationCoordinator.js').assertPersonalHomeRelocationSourceAllowsActivation;
let assertPersonalHomeRelocationDestinationAllowsActivation!: typeof import('../firstPartyRuntime/personalHome/relocationDestination.js').assertPersonalHomeRelocationDestinationAllowsActivation;
let applyAndVerifyPersonalHomeSignupClosure!: typeof import('../firstPartyRuntime/personalHomeSignupPolicy.js').applyAndVerifyPersonalHomeSignupClosure;
let PERSONAL_HOME_SIGNUP_POLICY_ENV_KEY!: typeof import('../firstPartyRuntime/personalHomeSignupPolicy.js').PERSONAL_HOME_SIGNUP_POLICY_ENV_KEY;
let PERSONAL_HOME_SIGNUP_CLOSURE_ENV!: typeof import('../firstPartyRuntime/personalHomeSignupPolicy.js').PERSONAL_HOME_SIGNUP_CLOSURE_ENV;
let readEffectivePersonalHomeSignupPolicy!: typeof import('../firstPartyRuntime/personalHomeSignupPolicy.js').readEffectivePersonalHomeSignupPolicy;
let withFirstPartyPayloadMutationLock!: typeof import('../firstPartyRuntime/withFirstPartyPayloadMutationLock.js').withFirstPartyPayloadMutationLock;
let createPersonalHomeRestorePointWithLease!: typeof import('../firstPartyRuntime/personalHome/restorePoint.js').createPersonalHomeRestorePointWithLease;
let openPersonalHomeRestorePointWithLease!: typeof import('../firstPartyRuntime/personalHome/restorePoint.js').openPersonalHomeRestorePointWithLease;
let createPersonalHomeSqliteMaintenance!: typeof import('../firstPartyRuntime/personalHome/productionAdapters.js').createPersonalHomeSqliteMaintenance;
let finalizePersonalHomeSanitizedConfiguration!: typeof import('../firstPartyRuntime/personalHome/productionAdapters.js').finalizePersonalHomeSanitizedConfiguration;
let inspectPersonalHomeSanitizedConfigurationStorage!: typeof import('../firstPartyRuntime/personalHome/productionAdapters.js').inspectPersonalHomeSanitizedConfigurationStorage;
let preparePersonalHomeSanitizedConfiguration!: typeof import('../firstPartyRuntime/personalHome/productionAdapters.js').preparePersonalHomeSanitizedConfiguration;
let recoverPersonalHomeSanitizedConfiguration!: typeof import('../firstPartyRuntime/personalHome/productionAdapters.js').recoverPersonalHomeSanitizedConfiguration;
let readCanonicalPersonalHomeIdentity!: typeof import('../firstPartyRuntime/personalHome/productionAdapters.js').readCanonicalPersonalHomeIdentity;
let readPersonalHomeInitializationFromSqlite!: typeof import('../firstPartyRuntime/personalHome/productionAdapters.js').readPersonalHomeInitializationFromSqlite;
let readPersonalHomeIdentityValueFromSqlite!: typeof import('../firstPartyRuntime/personalHome/productionAdapters.js').readPersonalHomeIdentityValueFromSqlite;
let readPersonalHomeDataCountsFromSqlite!: typeof import('../firstPartyRuntime/personalHome/productionAdapters.js').readPersonalHomeDataCountsFromSqlite;
let readPersonalHomeSanitizedConfiguration!: typeof import('../firstPartyRuntime/personalHome/productionAdapters.js').readPersonalHomeSanitizedConfiguration;
let validateCanonicalPersonalHomeLayout!: typeof import('../firstPartyRuntime/personalHome/productionAdapters.js').validateCanonicalPersonalHomeLayout;
let readRelayRuntimeTaskRing!: typeof import('../systemTasks/kinds/relayRuntimeKinds.js').readRelayRuntimeTaskRing;
let parseJsonLinesBestEffort!: typeof import('../ssh/index.js').parseJsonLinesBestEffort;

let relayHostEngineRuntimePromise: Promise<void> | undefined;
function ensureRelayHostEngineRuntime(): Promise<void> {
  return (relayHostEngineRuntimePromise ??= Promise.all([
    import('../process/spawnBackgroundSync.js'),
    import('../happierCloud.js'),
    import('../service/discovery/_shared.js'),
    import('../service/index.js'),
    import('../firstPartyRuntime/relayRuntime.js'),
    import('../firstPartyRuntime/relayRuntimeInstall.js'),
    import('../firstPartyRuntime/resolveNonCollidingRelayPort.js'),
    import('../firstPartyRuntime/selfHostServerEnv.js'),
    import('../firstPartyRuntime/personalHome/personalHomeRuntimeSpec.js'),
    import('../firstPartyRuntime/personalHome/layout.js'),
    import('../firstPartyRuntime/personalHome/lock.js'),
    import('../firstPartyRuntime/personalHome/operationAdmission.js'),
    import('../firstPartyRuntime/personalHome/restore.js'),
    import('../firstPartyRuntime/personalHome/relocationCoordinator.js'),
    import('../firstPartyRuntime/personalHome/relocationDestination.js'),
    import('../firstPartyRuntime/personalHomeSignupPolicy.js'),
    import('../firstPartyRuntime/withFirstPartyPayloadMutationLock.js'),
    import('../firstPartyRuntime/personalHome/restorePoint.js'),
    import('../firstPartyRuntime/personalHome/productionAdapters.js'),
    import('../ssh/index.js'),
    import('../systemTasks/kinds/relayRuntimeKinds.js'),
  ]).then(([
    spawnMod, cloudMod, serviceSharedMod, serviceMod, relayRuntimeMod, relayInstallMod,
    portMod, envMod, purposeMod, layoutMod, lockMod, admissionMod, restoreMod,
    relocCoordMod, relocDestMod, signupPolicyMod, payloadLockMod, restorePointMod,
    prodAdaptersMod, sshMod, relayRuntimeKindsMod,
  ]) => {
    ({ spawnBackgroundSync } = spawnMod);
    ({ DEFAULT_HAPPIER_CLOUD_SERVER_URL, resolveBuildDefaultProfile } = cloudMod);
    ({ parsePowerShellQuotedText } = serviceSharedMod);
    ({
      applyServicePlan, buildServiceCommandEnv, buildReadWindowsScheduledTaskStatusPowerShellCommand,
      buildServiceDefinition, parseWindowsScheduledTaskStatusPowerShellJson, readWindowsScheduledTaskStatuses,
      resolveServiceBackend, planServiceAction,
    } = serviceMod);
    ({ checkRelayRuntimeHealth, resolveLocalRelayRuntimeDefaults, resolveRelayRuntimeDefaults } = relayRuntimeMod);
    ({
      installOrUpdateRelayRuntimeLocal, resolveRelayRuntimeInstallRootMigrationSource, resolveRelayRuntimeIncumbentPaths,
      resolvePersonalHomeRuntimeLayoutForInstallRoot, uninstallRelayRuntimePayloadLocal, waitForRelayRuntimeStartupReceipt,
    } = relayInstallMod);
    ({ isLocalRelayPortBindable, resolveNonCollidingRelayPort } = portMod);
    ({
      mergeSelfHostServerEnvText, parseEnvText, renderPrismaCompatibleSqliteDatabaseUrl,
      resolveServerLightSqliteDatabaseUrlOptionsFromEnv, resolveSelfHostSqliteAutoMigrateValue,
      renderSelfHostServerEnvTextFromResolvedValues, resolveConfiguredSelfHostBaseUrl,
    } = envMod);
    ({ createPersonalHomeRuntimeSpec, resolvePersistedManagedRelayPurpose } = purposeMod);
    ({ resolvePersonalHomeRuntimeLayout } = layoutMod);
    ({ withPersonalHomeOperationLock } = lockMod);
    ({ withPersonalHomeOperationAdmission } = admissionMod);
    ({ hasMeaningfulPersonalHomeData, hasUninitializedPersonalHomeDatabase } = restoreMod);
    ({ assertPersonalHomeRelocationSourceAllowsActivation } = relocCoordMod);
    ({ assertPersonalHomeRelocationDestinationAllowsActivation } = relocDestMod);
    ({
      applyAndVerifyPersonalHomeSignupClosure, PERSONAL_HOME_SIGNUP_POLICY_ENV_KEY,
      PERSONAL_HOME_SIGNUP_CLOSURE_ENV, readEffectivePersonalHomeSignupPolicy,
    } = signupPolicyMod);
    ({ withFirstPartyPayloadMutationLock } = payloadLockMod);
    ({ createPersonalHomeRestorePointWithLease, openPersonalHomeRestorePointWithLease } = restorePointMod);
    ({
      createPersonalHomeSqliteMaintenance, finalizePersonalHomeSanitizedConfiguration,
      inspectPersonalHomeSanitizedConfigurationStorage, preparePersonalHomeSanitizedConfiguration,
      recoverPersonalHomeSanitizedConfiguration, readCanonicalPersonalHomeIdentity,
      readPersonalHomeIdentityValueFromSqlite, readPersonalHomeDataCountsFromSqlite, readPersonalHomeInitializationFromSqlite,
      readPersonalHomeSanitizedConfiguration, validateCanonicalPersonalHomeLayout,
    } = prodAdaptersMod);
    ({ parseJsonLinesBestEffort } = sshMod);
    ({ readRelayRuntimeTaskRing } = relayRuntimeKindsMod);
  }).catch((error) => {
    relayHostEngineRuntimePromise = undefined;
    throw error;
  }));
}

import type {
  RelayRuntimeTaskRing as RelayTaskRing,
  RelayRuntimeStatusSnapshot,
  RelayRuntimeTaskParams,
  SystemTaskSshConnectionConfig,
} from '../systemTasks/kinds/relayRuntimeKinds.js';
type RemoteBootstrapCommandBuilderModule = typeof import('../systemTasks/ssh/remoteBootstrapCommandBuilder.js');
let remoteBootstrapCommandBuilderPromise: Promise<RemoteBootstrapCommandBuilderModule> | undefined;
function loadRemoteBootstrapCommandBuilder(): Promise<RemoteBootstrapCommandBuilderModule> {
  return (remoteBootstrapCommandBuilderPromise ??= import('../systemTasks/ssh/remoteBootstrapCommandBuilder.js').catch((error) => {
    remoteBootstrapCommandBuilderPromise = undefined;
    throw error;
  }));
}

export type RelayHostRemoteCommandResult = Readonly<{ status: number; stdout: string; stderr: string }>;

type RemoteReleaseTarget = Readonly<{ os: 'linux' | 'darwin'; arch: 'x64' | 'arm64' }>;

function renderRelaySqliteDatabaseUrl(params: Readonly<{
  dbPath: string;
  platform: string;
  env?: Readonly<Record<string, unknown>>;
}>): string {
  return renderPrismaCompatibleSqliteDatabaseUrl({
    dbPath: params.dbPath,
    platform: params.platform,
    sqlite: resolveServerLightSqliteDatabaseUrlOptionsFromEnv(params.env ?? process.env),
  });
}

type RemoteDeps = Readonly<{
  resolveRemoteReleaseTarget: (params: Readonly<{
    ssh: SystemTaskSshConnectionConfig;
    knownHostsMode?: 'app' | 'system';
    signal?: AbortSignal;
  }>) => Promise<RemoteReleaseTarget>;
  runRemoteText: (params: Readonly<{
    ssh: SystemTaskSshConnectionConfig;
    remoteCommand: string;
    phase?: SshCommandFailurePhase;
    knownHostsMode?: 'app' | 'system';
    timeoutMs?: number | null;
    signal?: AbortSignal;
    onStderrChunk?: (chunk: string) => void;
  }>) => Promise<RelayHostRemoteCommandResult>;
  copyLocalDirectoryToRemote: (params: Readonly<{
    ssh: SystemTaskSshConnectionConfig;
    localPath: string;
    remotePath: string;
    knownHostsMode?: 'app' | 'system';
    signal?: AbortSignal;
  }>) => Promise<void>;
}>;

type RemoteInstaller = (params: Readonly<{
  componentId: 'happier-cli' | 'happier-server';
  channel?: string;
  ssh: SystemTaskSshConnectionConfig;
  knownHostsMode?: 'app' | 'system';
  installerBinaryPath?: string;
  localBinaryPath?: string;
  remoteHomeDir?: string;
  signal?: AbortSignal;
}>) => Promise<Readonly<{ binaryPath: string; versionId: string }>>;

async function readOptionalMutationAuthorityText(path: string): Promise<string | null> {
  try {
    return await readFile(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

async function readPersistedManagedRelayPurpose(defaults: RelayRuntimeDefaults): Promise<ManagedRelayPurpose | undefined> {
  const statePath = join(defaults.installRoot, 'self-host-state.json');
  const stateText = await readOptionalMutationAuthorityText(statePath);
  if (!stateText?.trim()) return undefined;
  return resolvePersistedManagedRelayPurpose(tryParseJsonObject(stateText));
}

async function resolvePersistedLocalPersonalHomeLayout(params: Readonly<{
  defaults: RelayRuntimeDefaults;
  homeDir: string;
  platform: NodeJS.Platform;
}>): Promise<PersonalHomeRuntimeLayout> {
  if (params.platform !== 'win32' && params.defaults.mode === 'user'
    && (params.defaults.channel === 'preview' || params.defaults.channel === 'publicdev')) {
    return await resolvePersonalHomeRuntimeLayoutForInstallRoot({
      platform: params.platform,
      homeDir: params.homeDir,
      mode: params.defaults.mode,
      channel: params.defaults.channel,
      installRoot: params.defaults.installRoot,
    });
  }
  const envPath = join(params.defaults.configDir, 'server.env');
  const envText = await readOptionalMutationAuthorityText(envPath);
  return resolvePersonalHomeRuntimeLayout({
    env: {
      ...parseEnvText(envText ?? ''),
      HAPPIER_SELF_HOST_INSTALL_ROOT: params.defaults.installRoot,
      HAPPIER_SELF_HOST_CONFIG_DIR: params.defaults.configDir,
      HAPPIER_SELF_HOST_LOG_DIR: params.defaults.logDir,
    },
    homeDir: params.homeDir,
    mode: params.defaults.mode,
    platform: params.platform,
    channel: params.defaults.channel,
  });
}

export class PersonalHomeRuntimeClassificationRequiredError extends Error {
  readonly code = 'PERSONAL_HOME_CLASSIFICATION_REQUIRED' as const;

  constructor() {
    super('Preserved Home data exists but the managed runtime purpose is missing or invalid. Retry through an explicit matching Personal Home install or recover the runtime state.');
    this.name = 'PersonalHomeRuntimeClassificationRequiredError';
  }
}

export class PersonalHomeBootstrapInterruptedError extends Error {
  readonly code = 'personal_home_bootstrap_interrupted' as const;

  constructor() {
    super('Personal Home changed during setup. Review the current state and retry deliberately.');
    this.name = 'PersonalHomeBootstrapInterruptedError';
  }
}

export class RelayHostLifecyclePostconditionError extends Error {
  readonly code = 'relay_host_lifecycle_postcondition_failed' as const;
  readonly action: 'stop' | 'uninstall';
  readonly service: RelayRuntimeStatusSnapshot['service'];
  readonly terminalState: 'active' | 'registered-inactive' | 'deregistered' | 'indeterminate';

  constructor(params: Readonly<{
    action: 'stop' | 'uninstall';
    service: RelayRuntimeStatusSnapshot['service'];
    terminalState: RelayHostLifecyclePostconditionError['terminalState'];
  }>) {
    super(
      `The Home’s ${params.action} command finished without confirming its service state: `
      + `state=${params.terminalState}, enabled=${String(params.service.enabled)}, active=${String(params.service.active)}.`,
    );
    this.name = 'RelayHostLifecyclePostconditionError';
    this.action = params.action;
    this.service = params.service;
    this.terminalState = params.terminalState;
  }
}

async function assertExplicitPersonalHomeMatchesPreservedConfiguration(params: Readonly<{
  defaults: RelayRuntimeDefaults;
  requested: ManagedRelayPurpose | undefined;
  persisted: ManagedRelayPurpose | undefined;
  dataPresent: boolean;
}>): Promise<void> {
  if (!params.dataPresent || params.persisted?.kind === 'personal-home'
    || (params.persisted?.kind === 'generic' && params.requested?.kind !== 'personal-home')) return;
  if (params.requested?.kind !== 'personal-home') {
    throw new PersonalHomeRuntimeClassificationRequiredError();
  }
  const envPath = join(params.defaults.configDir, 'server.env');
  const envText = existsSync(envPath) ? await readFile(envPath, 'utf8').catch(() => '') : '';
  const env = parseEnvText(envText);
  const configuredCanonicalServerUrl = String(env.HAPPIER_CANONICAL_SERVER_URL ?? '').trim()
    || (String(env.HAPPIER_PUBLIC_SERVER_URL_INFERRED ?? '').trim() === '1'
      ? ''
      : String(env.HAPPIER_PUBLIC_SERVER_URL ?? '').trim());
  if (!configuredCanonicalServerUrl || configuredCanonicalServerUrl !== params.requested.canonicalServerUrl) {
    throw new PersonalHomeRuntimeClassificationRequiredError();
  }
}

/**
 * The persisted Personal Home purpose is authoritative at the local mutation seam: an omitted
 * purpose inherits it, a compatible explicit purpose cannot override the persisted canonical
 * origin, and an incompatible explicit purpose is rejected before any lock is taken or any
 * runtime byte is written. A runtime without a persisted Personal Home purpose keeps the
 * caller's requested purpose (fresh installs and generic relays are unaffected).
 */
function resolveEffectiveLocalMutationPurpose(params: Readonly<{
  persisted: ManagedRelayPurpose | undefined;
  requested: ManagedRelayPurpose | undefined;
}>): ManagedRelayPurpose | undefined {
  if (params.persisted?.kind !== 'personal-home') return params.requested;
  if (!params.requested) return params.persisted;
  if (params.requested.kind === 'generic') {
    throw new Error(
      'This installed Home is a Personal Home; a generic purpose cannot declassify it. '
      + 'Use the Personal Home operations (backup/restore/erase) instead.',
    );
  }
  if (params.requested.canonicalServerUrl !== params.persisted.canonicalServerUrl) {
    throw new Error(
      `Personal Home canonicalServerUrl is immutable: the runtime persists ${params.persisted.canonicalServerUrl}, not ${params.requested.canonicalServerUrl}.`,
    );
  }
  return params.persisted;
}

export type RelayHostEngineDeps = Readonly<{
  installRemoteComponent: RemoteInstaller;
  localInstallPolicy?: Readonly<{
    organizationPolicy?: OrganizationPolicyLoadResult;
    runServiceCommands?: boolean;
    skipHealthCheck?: boolean;
  }>;
  resolveLocalInstallPayload?: () => Promise<Readonly<{
    command: string;
    versionId: string | null;
    disposableServerPayload?: true;
  }>>;
  resolveLocalInstallVersion?: (params: Readonly<{
    channel: PublicReleaseRingId;
    mode: 'user' | 'system';
    serverBinaryPath: string;
  }>) => Promise<string | null>;
  now?: () => number;
} & RemoteDeps>;

type LocalRelayTaskParams = RelayRuntimeTaskParams & Readonly<{ target: { kind: 'local' } }>;

export type RelayHostEngine = Readonly<{
  readStatus: (params: RelayRuntimeTaskParams) => Promise<RelayRuntimeStatusSnapshot>;
  readLocalStatuses: (params: readonly LocalRelayTaskParams[]) => Promise<readonly RelayRuntimeStatusSnapshot[]>;
  installOrUpdate: (params: RelayRuntimeTaskParams) => Promise<Readonly<{
    relayUrl: string;
    mode: 'user' | 'system';
    keptInstalledVersion?: string;
    purpose?: ManagedRelayPurpose;
    canonicalServerUrl?: string;
    layout?: PersonalHomeRuntimeLayout;
  }>>;
  /** Ordinary start/stop are transient runtime controls; activate/quarantine change durable service authority. */
  control: (params: RelayRuntimeTaskParams & Readonly<{
    action: 'start' | 'stop' | 'restart' | 'uninstall' | 'activate' | 'quarantine';
  }>) => Promise<void>;
}>;

const LOCAL_RELAY_STATUS_HEALTH_TIMEOUT_MS = 1_000;
const LOCAL_RELAY_CONTROL_HEALTH_TIMEOUT_MS = 120_000;
function quoteRemoteShellArg(value: string): string {
  const raw = String(value ?? '');
  if (raw === '') return "''";
  const trimmed = raw.trim();
  if (
    trimmed.startsWith('$HOME')
    && /^[A-Za-z0-9$._/-]+$/u.test(trimmed)
  ) {
    return trimmed;
  }
  return `'${raw.replaceAll("'", `'\"'\"'`)}'`;
}

function sanitizeRemotePathSegment(value: string): string {
  const sanitized = String(value ?? '').trim().replace(/[^A-Za-z0-9._-]+/g, '-').replace(/-+/g, '-');
  return sanitized || 'payload';
}

async function readRecentLocalRelayLog(path: string): Promise<string> {
  const text = await readFile(path, 'utf8').catch(() => '');
  const lines = text
    .split(/\r?\n/u)
    .map((line) => line.trimEnd())
    .filter(Boolean);
  return lines.slice(-80).join('\n');
}

async function assertLocalRelayRuntimeHealthy(params: Readonly<{
  relayUrl: string;
  healthPath: string;
  stderrPath: string;
  stdoutPath: string;
  serviceStartTime: number;
}>): Promise<void> {
  const healthy = await resolveLocalRelayHealth({
    baseUrl: params.relayUrl,
    healthPath: params.healthPath,
    timeoutMs: LOCAL_RELAY_CONTROL_HEALTH_TIMEOUT_MS,
  }).catch(() => false);
  if (healthy) {
    return;
  }

  const [tailText, stdout] = await Promise.all([
    readRecentLocalRelayLog(params.stderrPath),
    readRecentLocalRelayLog(params.stdoutPath),
  ]);
  let startupCause: string | undefined;
  for (const line of stdout.split('\n').reverse()) {
    const event = tryParseJsonObject(line);
    if (typeof event?.time !== 'number' || event.time < params.serviceStartTime || !event.error || typeof event.error !== 'object') continue;
    const error = event.error as Record<string, unknown>;
    if (error.code === 'PERSONAL_HOME_BOOT_ADMISSION_BLOCKED' && typeof error.message === 'string') {
      startupCause = error.message;
      break;
    }
  }
  const message = [
    `The Home on this computer did not become healthy at ${params.relayUrl}.`,
    startupCause,
    tailText ? `Recent stderr:\n${tailText}` : '',
  ].filter(Boolean).join('\n');
  throw new Error(message);
}

function normalizeChannel(raw: unknown): RelayTaskRing {
  return readRelayRuntimeTaskRing(raw) || 'stable';
}

function normalizeMode(raw: unknown): 'user' | 'system' {
  return String(raw ?? '').trim().toLowerCase() === 'system' ? 'system' : 'user';
}

function listOtherRelayChannels(channel: RelayTaskRing): readonly RelayTaskRing[] {
  return PUBLIC_RELEASE_RING_IDS.filter(candidate => candidate !== channel);
}

function resolveRemoteHomeDirForRuntime(): string {
  return '$HOME';
}

function buildRelayRuntimeServiceSpec(params: Readonly<{
  label: string;
  installRoot: string;
  serverBinaryPath: string;
  env: Record<string, string>;
  stdoutPath: string;
  stderrPath: string;
}>): ServiceSpec {
  return {
    label: params.label,
    description: `Happier Relay Runtime (${params.label})`,
    programArgs: [params.serverBinaryPath],
    workingDirectory: params.installRoot,
    env: params.env,
    protectEnv: true,
    stdoutPath: params.stdoutPath,
    stderrPath: params.stderrPath,
  };
}

async function resolveRemoteUserHomeDir(
  deps: Pick<RemoteDeps, 'runRemoteText'>,
  params: Readonly<{ ssh: SystemTaskSshConnectionConfig; knownHostsMode?: 'app' | 'system' }>,
): Promise<string | null> {
  const result = await deps.runRemoteText({
    ssh: params.ssh,
    knownHostsMode: params.knownHostsMode,
    remoteCommand: `printf '%s\\n' \"$HOME\"`,
  }).catch(() => ({ status: 1, stdout: '', stderr: '' }));
  const candidate = result.status === 0 ? String(result.stdout ?? '').trim() : '';
  return candidate.startsWith('/') ? candidate : null;
}

function resolveRemotePlatform(params: Readonly<{ target: RemoteReleaseTarget }>): 'linux' | 'darwin' {
  return params.target.os;
}

function resolveRelayDefaultsForRemote(params: Readonly<{
  platform: 'linux' | 'darwin';
  channel: PublicReleaseRingId;
  mode: 'user' | 'system';
}>): RelayRuntimeDefaults {
  const homeDir = params.mode === 'system' ? '' : resolveRemoteHomeDirForRuntime();
  return resolveRelayRuntimeDefaults({
    platform: params.platform,
    channel: params.channel,
    mode: params.mode,
    homeDir,
  });
}

async function probeLocalPortOpen(params: Readonly<{ host: string; port: number; timeoutMs: number }>): Promise<boolean> {
  return await new Promise((resolve) => {
    const socket = createConnection({
      host: params.host,
      port: params.port,
    });
    const finish = (value: boolean): void => {
      socket.removeAllListeners();
      socket.destroy();
      resolve(value);
    };
    socket.setTimeout(params.timeoutMs);
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false));
    socket.once('error', () => finish(false));
  });
}

async function fetchLocalJson(params: Readonly<{ url: string; timeoutMs: number; redirect?: 'error' }>): Promise<{
  ok: boolean;
  status: number;
  body: unknown;
}> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), params.timeoutMs);
  try {
    const response = await fetch(params.url, {
      signal: controller.signal,
      redirect: params.redirect,
      headers: {
        accept: 'application/json',
      },
    });
    return {
      ok: response.ok,
      status: response.status,
      body: await response.json().catch(() => ({})),
    };
  } finally {
    clearTimeout(timeout);
  }
}

async function resolveLocalRelayHealth(params: Readonly<{
  baseUrl: string;
  healthPath: string;
  timeoutMs?: number;
}>): Promise<boolean> {
  const parsedUrl = new URL(params.baseUrl);
  const port = Number.parseInt(parsedUrl.port, 10);
  const result = await checkRelayRuntimeHealth({
    host: parsedUrl.hostname,
    port: Number.isInteger(port) && port > 0 ? port : 80,
    path: params.healthPath,
    timeoutMs: params.timeoutMs ?? LOCAL_RELAY_STATUS_HEALTH_TIMEOUT_MS,
    probePortOpen: async ({ host, port: localPort, timeoutMs }) => await probeLocalPortOpen({ host, port: localPort, timeoutMs }),
    fetchJson: async ({ url, timeoutMs }) => await fetchLocalJson({ url, timeoutMs }),
  });
  return result.reachable;
}

async function resolveLocalDesiredRelayUrl(params: Readonly<{
  defaults: RelayRuntimeDefaults;
  mode: 'user' | 'system';
  channel: PublicReleaseRingId;
  envOverrides?: Record<string, string>;
  purpose?: ManagedRelayPurpose;
  freshPersonalHome: boolean;
  allowFreshPersonalHomePortReplanning: boolean;
}>): Promise<string> {
  const { defaults } = params;
  const envPath = join(defaults.configDir, 'server.env');
  const existingEnvText = existsSync(envPath) ? await readFile(envPath, 'utf8').catch(() => '') : '';
  const existingPortRaw = existingEnvText ? String(parseEnvText(existingEnvText).PORT ?? '').trim() : '';
  const overridePortRaw = String((params.envOverrides ?? {}).PORT ?? '').trim();
  const purposePortRaw = params.purpose?.kind === 'personal-home'
    ? String(new URL(params.purpose.canonicalServerUrl).port || '').trim()
    : '';
  if (params.purpose?.kind === 'personal-home' && !purposePortRaw) {
    throw new Error('Personal Home canonicalServerUrl must include its stable port');
  }
  if (purposePortRaw && overridePortRaw && purposePortRaw !== overridePortRaw) {
    throw new Error('Personal Home PORT must match canonicalServerUrl');
  }
  if (purposePortRaw && existingPortRaw && purposePortRaw !== existingPortRaw) {
    throw new Error('Personal Home canonicalServerUrl does not match the persisted runtime port');
  }
  const provisionalPersonalHomeDefault = params.freshPersonalHome
    && params.allowFreshPersonalHomePortReplanning
    && params.purpose?.kind === 'personal-home'
    && !overridePortRaw
    && !existingPortRaw
    && Number.parseInt(purposePortRaw, 10) === defaults.serverPort;
  const configuredPortRaw = provisionalPersonalHomeDefault
    ? ''
    : purposePortRaw || overridePortRaw || existingPortRaw;
  const configuredPort = configuredPortRaw && Number.isInteger(Number.parseInt(configuredPortRaw, 10))
    ? Number.parseInt(configuredPortRaw, 10)
    : null;
  const resolvedPort = await resolveNonCollidingRelayPort({
    platform: process.platform,
    mode: params.mode,
    channel: params.channel,
    homeDir: homedir(),
    defaultPort: provisionalPersonalHomeDefault
      ? Number.parseInt(purposePortRaw, 10)
      : defaults.serverPort,
    configuredPort,
    explicitConfiguredPort: Boolean(overridePortRaw || (purposePortRaw && !provisionalPersonalHomeDefault)),
    installRoot: defaults.installRoot,
  });
  const baseEnvText = renderSelfHostServerEnvTextFromResolvedValues({
    port: resolvedPort,
    host: defaults.serverHost,
    dataDir: defaults.dataDir,
    filesDir: join(defaults.dataDir, 'files'),
    dbDir: join(defaults.dataDir, 'pglite'),
    databaseUrl: renderRelaySqliteDatabaseUrl({
      dbPath: join(defaults.dataDir, 'happier-server-light.sqlite'),
      platform: process.platform,
      env: { ...process.env, ...parseEnvText(existingEnvText), ...(params.envOverrides ?? {}) },
    }),
    sqliteAutoMigrate: resolveSelfHostSqliteAutoMigrateValue(),
    sqliteMigrationsDir: join(defaults.dataDir, 'migrations', 'sqlite'),
  });
  const envText = mergeSelfHostServerEnvText({
    baseEnvText,
    existingEnvText,
    overrides: {
      ...(params.envOverrides ?? {}),
      PORT: String(resolvedPort),
    },
  });
  const resolvedBaseUrl = resolveConfiguredSelfHostBaseUrl({
    fallbackBaseUrl: `http://${defaults.serverHost}:${resolvedPort}`,
    envText,
  });
  if (params.purpose?.kind === 'personal-home') {
    if (!provisionalPersonalHomeDefault) return params.purpose.canonicalServerUrl;
    const plannedUrl = new URL(params.purpose.canonicalServerUrl);
    plannedUrl.port = String(resolvedPort);
    return plannedUrl.toString().replace(/\/$/u, '');
  }
  return resolvedBaseUrl;
}


function createRelayLaneConflictError(params: Readonly<{
  requestedChannel: PublicReleaseRingId;
  conflictingChannel: PublicReleaseRingId;
  relayUrl: string;
}>): Error {
  return new Error(
    `A ${getReleaseRingPublicLabel(params.conflictingChannel)} Home is already installed at ${params.relayUrl}. `
    + 'Homes from different channels keep separate data and are not replaced automatically. '
    + `Use --channel ${getReleaseRingPublicLabel(params.conflictingChannel)} to manage that Home, choose a different PORT, or uninstall it before installing ${getReleaseRingPublicLabel(params.requestedChannel)}.`,
  );
}

async function resolveRemoteRelayHealth(params: Readonly<{
  deps: RelayHostEngineDeps;
  ssh: SystemTaskSshConnectionConfig;
  knownHostsMode: 'app' | 'system';
  relayUrl: string;
  healthPath: string;
}>): Promise<boolean> {
  const probeResult = await params.deps.runRemoteText({
    ssh: params.ssh,
    knownHostsMode: params.knownHostsMode,
    remoteCommand: buildRelayRuntimeHealthProbeCommand({
      baseUrl: params.relayUrl,
      path: params.healthPath,
      maxAttempts: 1,
      sleepSeconds: 0,
    }),
  }).catch(() => ({ status: 1, stdout: '', stderr: '' }));
  const probeStdout = String(probeResult.stdout ?? '');
  return probeResult.status === 0 || probeStdout.includes(RELAY_RUNTIME_HEALTH_OK_TOKEN);
}


function buildRemoteProbeExistsCommand(params: Readonly<{ path: string; kind: 'file' | 'dir' }>): string {
  const testFlag = params.kind === 'dir' ? '-d' : '-f';
  return `if [ ${testFlag} ${quoteRemoteShellArg(params.path)} ]; then echo yes; fi`;
}


function buildRemoteReadJsonFileCommand(path: string): string {
  const quoted = quoteRemoteShellArg(path);
  return `if [ -f ${quoted} ]; then cat ${quoted}; else echo ''; fi`;
}

function buildRemoteReadTextFileCommand(params: Readonly<{ path: string; privilegedPrefix?: string }>): string {
  const quoted = quoteRemoteShellArg(params.path);
  const prefix = String(params.privilegedPrefix ?? '').trim();
  const cat = prefix ? `${prefix}cat` : 'cat';
  return `if [ -f ${quoted} ]; then ${cat} ${quoted} 2>/dev/null || true; else echo ''; fi`;
}

function tryParseJsonObject(text: string): Record<string, unknown> | null {
  const raw = String(text ?? '').trim();
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

function isStrictRemoteRelayHostUninstallSuccessEnvelope(stdout: string): boolean {
  const envelope = tryParseJsonObject(stdout);
  if (!envelope) return false;
  const envelopeKeys = Object.keys(envelope).sort();
  if (envelopeKeys.join('\0') !== ['data', 'kind', 'ok', 'v'].join('\0')) return false;
  if (
    envelope.v !== 1
    || envelope.ok !== true
    || envelope.kind !== 'relay_host_uninstall'
    || !envelope.data
    || typeof envelope.data !== 'object'
    || Array.isArray(envelope.data)
  ) {
    return false;
  }
  const data = envelope.data as Record<string, unknown>;
  return Object.keys(data).length === 1 && data.ok === true;
}

function buildRemoteServiceStatusCommand(params: Readonly<{ backend: ServiceBackend; serviceName: string }>): string {
  const svc = `${params.serviceName}.service`;
  if (params.backend === 'systemd-user') {
    return wrapRemoteSystemdUserCommand(`systemctl --user show ${quoteRemoteShellArg(svc)} --property=UnitFileState,ActiveState,SubState`);
  }
  if (params.backend === 'systemd-system') {
    return `systemctl show ${quoteRemoteShellArg(svc)} --property=UnitFileState,ActiveState,SubState`;
  }
  if (params.backend === 'launchd-user' || params.backend === 'launchd-system') {
    return `launchctl list ${quoteRemoteShellArg(params.serviceName)}`;
  }
  throw new Error(`Unsupported remote backend: ${params.backend}`);
}

function wrapRemoteSystemdUserCommand(command: string): string {
  return `XDG_RUNTIME_DIR="\${XDG_RUNTIME_DIR:-/run/user/$(id -u)}" DBUS_SESSION_BUS_ADDRESS="\${DBUS_SESSION_BUS_ADDRESS:-unix:path=\${XDG_RUNTIME_DIR}/bus}" ${command}`;
}

function parseSystemctlShowOutput(stdout: string): Readonly<{ unitFileState: string; activeState: string; subState: string; loadState: string }> {
  const lines = String(stdout ?? '').split(/\r?\n/u).map((line) => line.trim()).filter(Boolean);
  const map = new Map<string, string>();
  const rawValues: string[] = [];

  for (const line of lines) {
    const eqIndex = line.indexOf('=');
    if (eqIndex > 0) {
      const key = line.slice(0, eqIndex).trim().toLowerCase();
      const value = line.slice(eqIndex + 1).trim();
      if (key) {
        map.set(key, value);
      }
      continue;
    }
    rawValues.push(line);
  }

  const unitFileState = map.get('unitfilestate') ?? rawValues[0] ?? '';
  const activeState = map.get('activestate') ?? rawValues[1] ?? '';
  const subState = map.get('substate') ?? rawValues[2] ?? '';
  const loadState = map.get('loadstate') ?? '';
  return { unitFileState, activeState, subState, loadState };
}

function normalizeComparablePathKey(value: string | null | undefined): string | null {
  const trimmed = String(value ?? '').trim().replace(/[\\/]+$/, '');
  return trimmed || null;
}

function normalizeRemoteServiceSnapshot(params: Readonly<{
  backend: ServiceBackend;
  commandResult: RelayHostRemoteCommandResult;
}>): RelayRuntimeStatusSnapshot['service'] {
  if (params.backend === 'systemd-user' || params.backend === 'systemd-system') {
    if (params.commandResult.status !== 0) {
      return { enabled: null, active: null };
    }
    const { unitFileState, activeState } = parseSystemctlShowOutput(params.commandResult.stdout);
    return {
      enabled: unitFileState.trim().toLowerCase() === 'enabled',
      active: activeState.trim().toLowerCase() === 'active',
      // no "installed" field in snapshot shape
    };
  }
  if (params.backend === 'launchd-user' || params.backend === 'launchd-system') {
    const loaded = params.commandResult.status === 0;
    return {
      enabled: loaded,
      active: loaded,
    };
  }
  return { enabled: null, active: null };
}

function buildRemoteControlCommand(params: Readonly<{ backend: ServiceBackend; serviceName: string; action: 'start' | 'stop' | 'restart' }>): string {
  const svc = `${params.serviceName}.service`;
  if (params.backend === 'systemd-user') {
    return wrapRemoteSystemdUserCommand(`systemctl --user ${params.action} ${quoteRemoteShellArg(svc)}`);
  }
  if (params.backend === 'systemd-system') {
    const sudoSetup = "SUDO_PREFIX=''; if [ \"$(id -u)\" -ne 0 ]; then SUDO_PREFIX=\"sudo -n \"; fi; ";
    return `${sudoSetup}${'${SUDO_PREFIX}'}systemctl ${params.action} ${quoteRemoteShellArg(svc)}`;
  }
  if (params.backend === 'launchd-user' || params.backend === 'launchd-system') {
    const system = params.backend === 'launchd-system';
    const sudoSetup = system
      ? "SUDO_PREFIX=''; if [ \"$(id -u)\" -ne 0 ]; then SUDO_PREFIX=\"sudo -n \"; fi; "
      : '';
    const privilegedPrefix = system ? '${SUDO_PREFIX}' : '';
    const plistPath = quoteRemoteShellArg(resolveLaunchdPlistPath(params.serviceName, system));
    if (params.action === 'stop') {
      return `${sudoSetup}${privilegedPrefix}launchctl unload -w ${plistPath}`;
    }
    const domainSetup = system ? '' : 'launchd_domain="gui/$(id -u)"; ';
    const launchdDomain = system ? 'system' : '"$launchd_domain"';
    const serviceTarget = system ? quoteRemoteShellArg(`system/${params.serviceName}`) : `${launchdDomain}/${quoteRemoteShellArg(params.serviceName)}`;
    return `${sudoSetup}${domainSetup}${privilegedPrefix}launchctl bootout -w ${plistPath} 2>/dev/null || true; ${privilegedPrefix}launchctl bootstrap ${launchdDomain} ${plistPath}; ${privilegedPrefix}launchctl enable ${serviceTarget}; ${privilegedPrefix}launchctl kickstart -k ${serviceTarget}`;
  }
  throw new Error(`Unsupported remote backend: ${params.backend}`);
}

function resolveLaunchdPlistPath(label: string, system: boolean): string {
  return system
    ? `/Library/LaunchDaemons/${label}.plist`
    : `${resolveRemoteHomeDirForRuntime()}/Library/LaunchAgents/${label}.plist`;
}

function resolveSystemdUnitDefinitionPath(params: Readonly<{
  backend: 'systemd-user' | 'systemd-system';
  unitName: string;
  homeDir: string;
}>): string {
  const filename = `${params.unitName}.service`;
  if (params.backend === 'systemd-system') {
    return join('/etc/systemd/system', filename);
  }
  return join(params.homeDir, '.config', 'systemd', 'user', filename);
}

function resolveLaunchdPlistDefinitionPath(params: Readonly<{
  backend: 'launchd-user' | 'launchd-system';
  label: string;
  homeDir: string;
}>): string {
  const filename = `${params.label}.plist`;
  if (params.backend === 'launchd-system') {
    return join('/Library/LaunchDaemons', filename);
  }
  return join(params.homeDir, 'Library', 'LaunchAgents', filename);
}

function resolveWindowsWrapperDefinitionPath(params: Readonly<{
  backend: 'schtasks-user' | 'schtasks-system';
  label: string;
  homeDir: string;
}>): string {
  if (params.backend === 'schtasks-system') {
    return `C:\\ProgramData\\happier\\services\\${params.label}.ps1`;
  }
  return `${params.homeDir}\\.happier\\services\\${params.label}.ps1`;
}

function parseSystemdUnitWorkingDirectory(unitText: string): string | null {
  const lines = String(unitText ?? '').split(/\r?\n/u);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith(';')) continue;
    if (!trimmed.toLowerCase().startsWith('workingdirectory=')) continue;
    const value = trimmed.slice('WorkingDirectory='.length).trim();
    return value || null;
  }
  return null;
}

function parseSystemdUnitEnvironmentText(unitText: string): string {
  const entries: string[] = [];
  for (const line of String(unitText ?? '').split(/\r?\n/u)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith(';')) continue;
    if (!trimmed.toLowerCase().startsWith('environment=')) continue;
    const raw = trimmed.slice('Environment='.length).trim();
    if (!raw) continue;
    const unquoted = raw.length >= 2 && raw.startsWith('"') && raw.endsWith('"')
      ? raw.slice(1, -1)
      : raw;
    if (!/^[A-Za-z_][A-Za-z0-9_]*=/u.test(unquoted)) continue;
    entries.push(unquoted);
  }
  return entries.join('\n');
}

function xmlUnescape(value: string): string {
  return String(value ?? '')
    .replaceAll('&quot;', '"')
    .replaceAll('&apos;', "'")
    .replaceAll('&gt;', '>')
    .replaceAll('&lt;', '<')
    .replaceAll('&amp;', '&');
}

function parseLaunchdPlistWorkingDirectory(plistText: string): string | null {
  const match = String(plistText ?? '').match(/<key>\s*WorkingDirectory\s*<\/key>\s*<string>([\s\S]*?)<\/string>/iu);
  const value = match?.[1]?.trim();
  return value ? xmlUnescape(value) : null;
}

function parseWindowsWrapperWorkingDirectory(wrapperText: string): string | null {
  const match = String(wrapperText ?? '').match(/Set-Location\s+-LiteralPath\s+"((?:`.|[^"])*)"/iu);
  return match ? parsePowerShellQuotedText(`"${match[1]}"`).trim() || null : null;
}

function parseServiceDefinitionWorkingDirectory(params: Readonly<{
  backend: ServiceBackend;
  definitionText: string;
}>): string | null {
  if (params.backend === 'systemd-user' || params.backend === 'systemd-system') {
    return parseSystemdUnitWorkingDirectory(params.definitionText);
  }
  if (params.backend === 'launchd-user' || params.backend === 'launchd-system') {
    return parseLaunchdPlistWorkingDirectory(params.definitionText);
  }
  if (params.backend === 'schtasks-user' || params.backend === 'schtasks-system') {
    return parseWindowsWrapperWorkingDirectory(params.definitionText);
  }
  return null;
}

function resolveServiceDefinitionBaseUrl(params: Readonly<{
  backend: ServiceBackend;
  definitionText: string;
  fallbackBaseUrl: string;
}>): string | null {
  if (params.backend !== 'systemd-user' && params.backend !== 'systemd-system') {
    return null;
  }
  // A unit that keeps its settings in a file is a current install; that channel's own status reports its address.
  if (/^EnvironmentFile=/mu.test(params.definitionText)) return null;
  const envText = parseSystemdUnitEnvironmentText(params.definitionText);
  if (!envText.trim()) return null;
  return resolveConfiguredSelfHostBaseUrl({
    fallbackBaseUrl: params.fallbackBaseUrl,
    envText,
  });
}

type LocalRelayStrandedLegacyState = Readonly<{
  legacyInstallRoot: string;
  currentInstallRoot: string;
}>;

async function readComparableFileHash(path: string): Promise<string | null> {
  if (!existsSync(path)) return null;
  const contents = await readFile(path).catch(() => null);
  if (!contents) return null;
  return createHash('sha256').update(contents).digest('hex');
}

function renderLocalRelayStrandedLegacyStateMessage(params: Readonly<{
  channel: PublicReleaseRingId;
  legacyInstallRoot: string;
  currentInstallRoot: string;
}>): string {
  return `Detected older ${getReleaseRingPublicLabel(params.channel)} relay state at ${params.legacyInstallRoot} beside the current relay root ${params.currentInstallRoot}. `
    + 'The two roots use different data secrets, so auth/session data may be split between them. '
    + 'Automatic recovery is unsafe once both roots exist; inspect or restore the older root before reinstalling or reauthenticating this relay.';
}

function relayRuntimeStateMatchesRequestedLane(params: Readonly<{
  state: Record<string, unknown>;
  channel: PublicReleaseRingId;
  mode: 'user' | 'system';
}>): boolean {
  const stateChannel = String(params.state.channel ?? '').trim();
  const stateMode = String(params.state.mode ?? '').trim();
  const channelMatches = stateChannel === params.channel
    || (params.channel === 'publicdev' && stateChannel === 'dev');
  const modeMatches = !stateMode || stateMode === params.mode;
  return channelMatches && modeMatches;
}

async function detectLocalRelayStrandedLegacyState(params: Readonly<{
  backend: ServiceBackend;
  channel: PublicReleaseRingId;
  defaults: RelayRuntimeDefaults;
  currentBaseUrl: string;
}>): Promise<LocalRelayStrandedLegacyState | null> {
  if (params.channel === 'stable') return null;
  if (params.backend !== 'systemd-user' && params.backend !== 'systemd-system') return null;

  const legacyDefinitionPath = resolveSystemdUnitDefinitionPath({
    backend: params.backend,
    unitName: 'happier-server',
    homeDir: homedir(),
  });
  if (!existsSync(legacyDefinitionPath)) return null;

  const legacyText = await readFile(legacyDefinitionPath, 'utf8').catch(() => '');
  if (!legacyText.trim()) return null;

  const legacyInstallRoot = parseSystemdUnitWorkingDirectory(legacyText);
  const legacyKey = normalizeComparablePathKey(legacyInstallRoot);
  const currentKey = normalizeComparablePathKey(params.defaults.installRoot);
  if (!legacyKey || !currentKey || legacyKey === currentKey) return null;
  const resolvedLegacyInstallRoot = legacyKey;

  const legacyBaseUrl = resolveServiceDefinitionBaseUrl({
    backend: params.backend,
    definitionText: legacyText,
    fallbackBaseUrl: params.currentBaseUrl,
  });
  if (legacyBaseUrl !== params.currentBaseUrl) return null;

  const legacyStatePath = join(resolvedLegacyInstallRoot, 'self-host-state.json');
  if (existsSync(legacyStatePath)) {
    const legacyStateText = await readFile(legacyStatePath, 'utf8').catch(() => '');
    const legacyState = tryParseJsonObject(legacyStateText);
    if (legacyState && !relayRuntimeStateMatchesRequestedLane({
      state: legacyState,
      channel: params.channel,
      mode: params.defaults.mode,
    })) {
      return null;
    }
  }

  const legacyDbPath = join(resolvedLegacyInstallRoot, 'data', 'happier-server-light.sqlite');
  const currentDbPath = join(params.defaults.dataDir, 'happier-server-light.sqlite');
  if (!existsSync(legacyDbPath) || !existsSync(currentDbPath)) return null;

  const legacySecretHash = await readComparableFileHash(join(resolvedLegacyInstallRoot, 'data', 'handy-master-secret.txt'));
  const currentSecretHash = await readComparableFileHash(join(params.defaults.dataDir, 'handy-master-secret.txt'));
  if (!legacySecretHash || !currentSecretHash || legacySecretHash === currentSecretHash) return null;

  return {
    legacyInstallRoot: resolvedLegacyInstallRoot,
    currentInstallRoot: params.defaults.installRoot,
  };
}

function resolveRemoteServiceDefinitionPath(params: Readonly<{
  backend: ServiceBackend;
  label: string;
  remoteHomeDir: string;
}>): string {
  if (params.backend === 'systemd-system') {
    return `/etc/systemd/system/${params.label}.service`;
  }
  if (params.backend === 'systemd-user') {
    return `${params.remoteHomeDir}/.config/systemd/user/${params.label}.service`;
  }
  if (params.backend === 'launchd-system') {
    return `/Library/LaunchDaemons/${params.label}.plist`;
  }
  if (params.backend === 'launchd-user') {
    return `${params.remoteHomeDir}/Library/LaunchAgents/${params.label}.plist`;
  }
  throw new Error(`Unsupported backend: ${params.backend}`);
}


export function createRelayHostEngine(deps: RelayHostEngineDeps): RelayHostEngine {
  const now = deps.now ?? (() => Date.now());

  const runLocalText = (cmd: string, args: readonly string[]) => {
    const res = spawnBackgroundSync(cmd, [...args], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      env: buildServiceCommandEnv({ cmd, args, env: process.env }),
    });
    return {
      status: typeof res.status === 'number' ? res.status : 1,
      stdout: String(res.stdout ?? ''),
      stderr: `${String(res.stderr ?? '')}${res.error instanceof Error ? `\n${res.error.message}` : ''}`.trim(),
    };
  };

  const resolveLocalSystemdUnitOwnedByInstallRoot = async (params: Readonly<{
    backend: 'systemd-user' | 'systemd-system';
    unitName: string;
    installRoot: string;
  }>): Promise<boolean> => {
    const unitPath = resolveSystemdUnitDefinitionPath({
      backend: params.backend,
      unitName: params.unitName,
      homeDir: homedir(),
    });
    const unitText = existsSync(unitPath) ? await readFile(unitPath, 'utf8').catch(() => '') : '';
    const workingDir = parseSystemdUnitWorkingDirectory(unitText);
    const workingDirKey = normalizeComparablePathKey(workingDir);
    const installRootKey = normalizeComparablePathKey(params.installRoot);
    return Boolean(workingDirKey && installRootKey && workingDirKey === installRootKey);
  };

  const resolveLocalLaunchdPlistOwnedByInstallRoot = async (params: Readonly<{
    backend: 'launchd-user' | 'launchd-system';
    label: string;
    installRoot: string;
  }>): Promise<boolean> => {
    const plistPath = resolveLaunchdPlistDefinitionPath({
      backend: params.backend,
      label: params.label,
      homeDir: homedir(),
    });
    const plistText = existsSync(plistPath) ? await readFile(plistPath, 'utf8').catch(() => '') : '';
    const workingDir = parseLaunchdPlistWorkingDirectory(plistText);
    const workingDirKey = normalizeComparablePathKey(workingDir);
    const installRootKey = normalizeComparablePathKey(params.installRoot);
    return Boolean(workingDirKey && installRootKey && workingDirKey === installRootKey);
  };

  const materializeRemoteHomeDir = (remoteHomeDir: string, value: string): string => {
    const raw = String(value ?? '');
    if (!raw) return raw;
    if (remoteHomeDir.startsWith('/') && raw.includes('$HOME')) {
      return raw.replaceAll('$HOME', remoteHomeDir);
    }
    return raw;
  };

  const resolveRemoteSystemdUnitState = async (params: Readonly<{
    ssh: SystemTaskSshConnectionConfig;
    knownHostsMode: 'app' | 'system';
    backend: 'systemd-user' | 'systemd-system';
    unitName: string;
  }>): Promise<Readonly<{ loadState: string; activeState: string }>> => {
    const svc = `${params.unitName}.service`;
    const remoteCommand = params.backend === 'systemd-user'
      ? wrapRemoteSystemdUserCommand(`systemctl --user show ${quoteRemoteShellArg(svc)} --property=LoadState,ActiveState`)
      : `systemctl show ${quoteRemoteShellArg(svc)} --property=LoadState,ActiveState`;
    const result = await deps.runRemoteText({
      ssh: params.ssh,
      knownHostsMode: params.knownHostsMode,
      remoteCommand,
    }).catch(() => ({ status: 1, stdout: '', stderr: '' }));
    if (result.status !== 0) return { loadState: 'not-found', activeState: '' };
    const parsed = parseSystemctlShowOutput(String(result.stdout ?? ''));
    const loadState = parsed.loadState.trim().toLowerCase();
    const activeState = parsed.activeState.trim().toLowerCase();
    return { loadState: loadState || 'not-found', activeState };
  };

  const resolveRemoteSystemdUnitOwnedByInstallRoot = async (params: Readonly<{
    ssh: SystemTaskSshConnectionConfig;
    knownHostsMode: 'app' | 'system';
    backend: 'systemd-user' | 'systemd-system';
    unitName: string;
    remoteHomeDir: string;
    installRoot: string;
  }>): Promise<boolean> => {
    const unitPath = resolveRemoteServiceDefinitionPath({
      backend: params.backend,
      label: params.unitName,
      remoteHomeDir: params.remoteHomeDir,
    });
    const privilegedPrefix = params.backend === 'systemd-system' ? 'sudo -n ' : '';
    const unitText = await deps.runRemoteText({
      ssh: params.ssh,
      knownHostsMode: params.knownHostsMode,
      remoteCommand: buildRemoteReadTextFileCommand({ path: unitPath, privilegedPrefix }),
    }).then((result) => String(result.stdout ?? '')).catch(() => '');
    const workingDir = parseSystemdUnitWorkingDirectory(unitText);
    const workingDirKey = normalizeComparablePathKey(materializeRemoteHomeDir(params.remoteHomeDir, String(workingDir ?? '')));
    const installRootKey = normalizeComparablePathKey(materializeRemoteHomeDir(params.remoteHomeDir, params.installRoot));
    return Boolean(workingDirKey && installRootKey && workingDirKey === installRootKey);
  };

  const resolveRemoteLaunchdServiceState = async (params: Readonly<{
    ssh: SystemTaskSshConnectionConfig;
    knownHostsMode: 'app' | 'system';
    backend: 'launchd-user' | 'launchd-system';
    label: string;
  }>): Promise<Readonly<{ loadState: string; activeState: string }>> => {
    const sudoSetup = params.backend === 'launchd-system'
      ? "SUDO_PREFIX=''; if [ \"$(id -u)\" -ne 0 ]; then SUDO_PREFIX=\"sudo -n \"; fi; "
      : '';
    const privilegedPrefix = params.backend === 'launchd-system' ? '${SUDO_PREFIX}' : '';
    const result = await deps.runRemoteText({
      ssh: params.ssh,
      knownHostsMode: params.knownHostsMode,
      remoteCommand: `${sudoSetup}${privilegedPrefix}launchctl list ${quoteRemoteShellArg(params.label)}`,
    }).catch(() => ({ status: 1, stdout: '', stderr: '' }));
    return result.status === 0
      ? { loadState: 'loaded', activeState: 'active' }
      : { loadState: 'not-found', activeState: '' };
  };

  const resolveRemoteLaunchdPlistOwnedByInstallRoot = async (params: Readonly<{
    ssh: SystemTaskSshConnectionConfig;
    knownHostsMode: 'app' | 'system';
    backend: 'launchd-user' | 'launchd-system';
    label: string;
    remoteHomeDir: string;
    installRoot: string;
  }>): Promise<boolean> => {
    const plistPath = resolveRemoteServiceDefinitionPath({
      backend: params.backend,
      label: params.label,
      remoteHomeDir: params.remoteHomeDir,
    });
    const privilegedPrefix = params.backend === 'launchd-system' ? 'sudo -n ' : '';
    const plistText = await deps.runRemoteText({
      ssh: params.ssh,
      knownHostsMode: params.knownHostsMode,
      remoteCommand: buildRemoteReadTextFileCommand({ path: plistPath, privilegedPrefix }),
    }).then((result) => String(result.stdout ?? '')).catch(() => '');
    const workingDir = parseLaunchdPlistWorkingDirectory(plistText);
    const workingDirKey = normalizeComparablePathKey(materializeRemoteHomeDir(params.remoteHomeDir, String(workingDir ?? '')));
    const installRootKey = normalizeComparablePathKey(materializeRemoteHomeDir(params.remoteHomeDir, params.installRoot));
    return Boolean(workingDirKey && installRootKey && workingDirKey === installRootKey);
  };

  const resolveRemoteEffectiveServiceName = async (params: Readonly<{
    ssh: SystemTaskSshConnectionConfig;
    knownHostsMode: 'app' | 'system';
    backend: ServiceBackend;
    channel: PublicReleaseRingId;
    remoteHomeDir: string;
    defaults: RelayRuntimeDefaults;
  }>): Promise<string> => {
    if (
      params.backend !== 'systemd-user'
      && params.backend !== 'systemd-system'
      && params.backend !== 'launchd-user'
      && params.backend !== 'launchd-system'
    ) {
      return params.defaults.serviceName;
    }
    if (params.channel === 'stable') {
      return params.defaults.serviceName;
    }

    const legacyUnitName = 'happier-server';
    const legacyOwnedByInstallRoot = params.backend === 'systemd-user' || params.backend === 'systemd-system'
      ? await resolveRemoteSystemdUnitOwnedByInstallRoot({
        ssh: params.ssh,
        knownHostsMode: params.knownHostsMode,
        backend: params.backend,
        unitName: legacyUnitName,
        remoteHomeDir: params.remoteHomeDir,
        installRoot: params.defaults.installRoot,
      }).catch(() => false)
      : await resolveRemoteLaunchdPlistOwnedByInstallRoot({
        ssh: params.ssh,
        knownHostsMode: params.knownHostsMode,
        backend: params.backend,
        label: legacyUnitName,
        remoteHomeDir: params.remoteHomeDir,
        installRoot: params.defaults.installRoot,
      }).catch(() => false);
    if (!legacyOwnedByInstallRoot) {
      return params.defaults.serviceName;
    }

    const canonicalState = params.backend === 'systemd-user' || params.backend === 'systemd-system'
      ? await resolveRemoteSystemdUnitState({
        ssh: params.ssh,
        knownHostsMode: params.knownHostsMode,
        backend: params.backend,
        unitName: params.defaults.serviceName,
      }).catch(() => ({ loadState: 'not-found', activeState: '' }))
      : await resolveRemoteLaunchdServiceState({
        ssh: params.ssh,
        knownHostsMode: params.knownHostsMode,
        backend: params.backend,
        label: params.defaults.serviceName,
      }).catch(() => ({ loadState: 'not-found', activeState: '' }));
    if (canonicalState.loadState === 'not-found') {
      return legacyUnitName;
    }

    const canonicalOwnedByInstallRoot = params.backend === 'systemd-user' || params.backend === 'systemd-system'
      ? await resolveRemoteSystemdUnitOwnedByInstallRoot({
        ssh: params.ssh,
        knownHostsMode: params.knownHostsMode,
        backend: params.backend,
        unitName: params.defaults.serviceName,
        remoteHomeDir: params.remoteHomeDir,
        installRoot: params.defaults.installRoot,
      }).catch(() => false)
      : await resolveRemoteLaunchdPlistOwnedByInstallRoot({
        ssh: params.ssh,
        knownHostsMode: params.knownHostsMode,
        backend: params.backend,
        label: params.defaults.serviceName,
        remoteHomeDir: params.remoteHomeDir,
        installRoot: params.defaults.installRoot,
      }).catch(() => false);
    if (!canonicalOwnedByInstallRoot) {
      return legacyUnitName;
    }

    const legacyState = params.backend === 'systemd-user' || params.backend === 'systemd-system'
      ? await resolveRemoteSystemdUnitState({
        ssh: params.ssh,
        knownHostsMode: params.knownHostsMode,
        backend: params.backend,
        unitName: legacyUnitName,
      }).catch(() => ({ loadState: 'not-found', activeState: '' }))
      : await resolveRemoteLaunchdServiceState({
        ssh: params.ssh,
        knownHostsMode: params.knownHostsMode,
        backend: params.backend,
        label: legacyUnitName,
      }).catch(() => ({ loadState: 'not-found', activeState: '' }));
    const canonicalActive = canonicalState.activeState === 'active';
    const legacyActive = legacyState.activeState === 'active';
    if (canonicalActive !== legacyActive) {
      return legacyActive ? legacyUnitName : params.defaults.serviceName;
    }

    return params.defaults.serviceName;
  };

  const resolveLocalSystemdUnitState = (params: Readonly<{
    backend: 'systemd-user' | 'systemd-system';
    unitName: string;
  }>): Readonly<{ loadState: string; activeState: string; enabledState: string }> => {
    const prefix = params.backend === 'systemd-user' ? ['--user'] : [];
    const result = runLocalText('systemctl', [
      ...prefix,
      'show',
      `${params.unitName}.service`,
      '--property=UnitFileState,ActiveState,SubState,LoadState',
    ]);
    if (result.status !== 0) {
      return { loadState: 'indeterminate', activeState: '', enabledState: '' };
    }
    const parsed = parseSystemctlShowOutput(result.stdout);
    return {
      loadState: parsed.loadState.trim().toLowerCase() || 'not-found',
      activeState: parsed.activeState.trim().toLowerCase(),
      enabledState: parsed.unitFileState.trim().toLowerCase(),
    };
  };

  const resolveLocalLaunchdServiceState = (params: Readonly<{
    backend: 'launchd-user' | 'launchd-system';
    label: string;
  }>): LocalServiceState => {
    type LaunchdListProbe =
      | Readonly<{ kind: 'loaded' }>
      | Readonly<{ kind: 'absent' }>
      | Readonly<{ kind: 'indeterminate' }>;
    const probeLaunchdList = (): LaunchdListProbe => {
      const result = runLocalText('launchctl', ['list', params.label]);
      if (result.status === 0) return { kind: 'loaded' };
      const output = `${result.stdout}\n${result.stderr}`;
      if (/could not find (?:specified )?service|service.*not found/iu.test(output)) {
        return { kind: 'absent' };
      }
      return { kind: 'indeterminate' };
    };

    const listProbe = probeLaunchdList();
    if (listProbe.kind === 'indeterminate') {
      return { loadState: 'indeterminate', activeState: '', enabledState: '' };
    }
    const definitionPath = resolveLaunchdPlistDefinitionPath({
      backend: params.backend,
      label: params.label,
      homeDir: homedir(),
    });
    const loaded = listProbe.kind === 'loaded';
    const registered = loaded || existsSync(definitionPath);
    if (!registered) return { loadState: 'not-found', activeState: '', enabledState: '' };

    const uid = typeof process.getuid === 'function' ? process.getuid() : null;
    const domain = params.backend === 'launchd-system' ? 'system' : uid != null ? `gui/${uid}` : '';
    const disabledSnapshot = domain ? runLocalText('launchctl', ['print-disabled', domain]) : null;
    const enabled = readLaunchdServiceEnabled({
      output: disabledSnapshot?.status === 0 ? disabledSnapshot.stdout : null,
      label: params.label,
    });
    return {
      loadState: 'loaded',
      activeState: loaded ? 'active' : 'inactive',
      enabledState: enabled === null ? null : enabled ? 'enabled' : 'disabled',
    };
  };

  const resolveLocalWindowsScheduledTaskState = (params: Readonly<{
    label: string;
  }>): Readonly<{ loadState: string; activeState: string; enabledState: string }> => {
    const powerShellStatus = runLocalText('powershell.exe', [
      '-NoProfile',
      '-Command',
      buildReadWindowsScheduledTaskStatusPowerShellCommand({
        taskName: params.label,
      }),
    ]);
    const parsedPowerShellStatus = powerShellStatus.status === 0
      ? parseWindowsScheduledTaskStatusPowerShellJson(powerShellStatus.stdout)
      : null;
    return projectWindowsScheduledTaskState(params.label, parsedPowerShellStatus);
  };

  function projectWindowsScheduledTaskState(label: string, status: WindowsScheduledTaskStatusSnapshot | null | undefined) {
    if (status) {
      return status.exists
        ? {
            loadState: 'loaded',
            activeState: status.active ? 'active' : 'inactive',
            enabledState: status.enabled ? 'enabled' : 'disabled',
          }
        : { loadState: 'not-found', activeState: '', enabledState: '' };
    }
    const result = runLocalText('schtasks', ['/Query', '/TN', `Happier\\${label}`, '/FO', 'LIST', '/V']);
    if (result.status !== 0) {
      return { loadState: 'indeterminate', activeState: '', enabledState: '' };
    }
    const output = `${result.stdout}\n${result.stderr}`;
    return {
      loadState: 'loaded',
      activeState: /Status:\s*Running/i.test(output) ? 'active' : 'inactive',
      enabledState: /Scheduled Task State:\s*Enabled/i.test(output) ? 'enabled' : 'disabled',
    };
  }

  type LocalServiceState = Readonly<{
    loadState: string;
    activeState: string;
    enabledState: string | null;
  }>;

  const resolveLocalServiceState = (params: Readonly<{
    backend: ServiceBackend;
    label: string;
  }>): LocalServiceState => {
    if (params.backend === 'systemd-user' || params.backend === 'systemd-system') {
      return resolveLocalSystemdUnitState({ backend: params.backend, unitName: params.label });
    }
    if (params.backend === 'launchd-user' || params.backend === 'launchd-system') {
      return resolveLocalLaunchdServiceState({ backend: params.backend, label: params.label });
    }
    return resolveLocalWindowsScheduledTaskState({ label: params.label });
  };

  const projectLocalServiceState = (state: LocalServiceState): RelayRuntimeStatusSnapshot['service'] => {
    if (state.loadState === 'not-found' || state.loadState === 'indeterminate') {
      return { enabled: null, active: null };
    }
    return {
      enabled: state.enabledState === null ? null : state.enabledState === 'enabled',
      active: state.activeState === 'active',
    };
  };

  const classifyLocalServiceTerminalState = (
    state: LocalServiceState,
  ): RelayHostLifecyclePostconditionError['terminalState'] => {
    if (state.loadState === 'indeterminate') return 'indeterminate';
    if (state.loadState === 'not-found') return 'deregistered';
    return state.activeState === 'active' ? 'active' : 'registered-inactive';
  };

  const resolveLocalServiceOwnedByInstallRoot = async (params: Readonly<{
    backend: ServiceBackend;
    label: string;
    installRoot: string;
  }>): Promise<boolean> => {
    if (params.backend === 'systemd-user' || params.backend === 'systemd-system') {
      return resolveLocalSystemdUnitOwnedByInstallRoot({
        backend: params.backend,
        unitName: params.label,
        installRoot: params.installRoot,
      });
    }
    if (params.backend === 'launchd-user' || params.backend === 'launchd-system') {
      return resolveLocalLaunchdPlistOwnedByInstallRoot({
        backend: params.backend,
        label: params.label,
        installRoot: params.installRoot,
      });
    }
    if (params.backend === 'schtasks-user' || params.backend === 'schtasks-system') {
      const definitionPath = resolveWindowsWrapperDefinitionPath({
        backend: params.backend,
        label: params.label,
        homeDir: homedir(),
      });
      const definitionText = existsSync(definitionPath) ? await readFile(definitionPath, 'utf8').catch(() => '') : '';
      const workingDir = parseWindowsWrapperWorkingDirectory(definitionText);
      const workingDirKey = normalizeComparablePathKey(workingDir);
      const installRootKey = normalizeComparablePathKey(params.installRoot);
      return Boolean(workingDirKey && installRootKey && workingDirKey === installRootKey);
    }
    return false;
  };

  const resolveLocalEffectiveServiceName = async (params: Readonly<{
    backend: ServiceBackend;
    channel: PublicReleaseRingId;
    defaults: RelayRuntimeDefaults;
  }>, readWindowsState = resolveLocalWindowsScheduledTaskState): Promise<string> => {
    if (params.channel === 'stable') {
      return params.defaults.serviceName;
    }
    if (
      params.backend !== 'systemd-user'
      && params.backend !== 'systemd-system'
      && params.backend !== 'launchd-user'
      && params.backend !== 'launchd-system'
      && params.backend !== 'schtasks-user'
      && params.backend !== 'schtasks-system'
    ) {
      return params.defaults.serviceName;
    }

    const legacyUnitName = 'happier-server';
    const legacyOwnedByInstallRoot = await resolveLocalServiceOwnedByInstallRoot({
      backend: params.backend,
      label: legacyUnitName,
      installRoot: params.defaults.installRoot,
    }).catch(() => false);
    if (!legacyOwnedByInstallRoot) {
      return params.defaults.serviceName;
    }

    const readState = (label: string) => {
      if (params.backend === 'systemd-user' || params.backend === 'systemd-system') {
        return resolveLocalSystemdUnitState({
          backend: params.backend,
          unitName: label,
        });
      }
      if (params.backend === 'launchd-user' || params.backend === 'launchd-system') {
        return resolveLocalLaunchdServiceState({
          backend: params.backend,
          label,
        });
      }
      return readWindowsState({ label });
    };

    const canonicalState = readState(params.defaults.serviceName);
    if (canonicalState.loadState === 'not-found') {
      return legacyUnitName;
    }

    const canonicalOwnedByInstallRoot = await resolveLocalServiceOwnedByInstallRoot({
      backend: params.backend,
      label: params.defaults.serviceName,
      installRoot: params.defaults.installRoot,
    }).catch(() => false);
    if (!canonicalOwnedByInstallRoot) {
      return legacyUnitName;
    }

    const legacyState = readState(legacyUnitName);
    const canonicalActive = canonicalState.activeState === 'active';
    const legacyActive = legacyState.activeState === 'active';
    if (canonicalActive !== legacyActive) {
      return legacyActive ? legacyUnitName : params.defaults.serviceName;
    }

    return params.defaults.serviceName;
  };

  async function resolveLocalRelayLaneTarget(parsed: RelayRuntimeTaskParams) {
    const mode = normalizeMode(parsed.mode);
    const channel = normalizeChannel(parsed.channel);
    const lane = { platform: process.platform, mode, channel, homeDir: homedir() };
    const defaults = resolveRelayRuntimeIncumbentPaths(await resolveLocalRelayRuntimeDefaults(lane),
      await resolveRelayRuntimeInstallRootMigrationSource(lane));
    const backend = resolveServiceBackend({ platform: lane.platform, mode });
    return { mode, channel, defaults, backend };
  }

  type WindowsRelayStatusBatch = Readonly<{
    target: Awaited<ReturnType<typeof resolveLocalRelayLaneTarget>>;
    readState: typeof resolveLocalWindowsScheduledTaskState;
  }>;

  async function readLocalRelayLane(parsed: RelayRuntimeTaskParams, batch?: WindowsRelayStatusBatch) {
    const { mode, channel, defaults, backend } = batch?.target ?? await resolveLocalRelayLaneTarget(parsed);
    const serverBinaryName = process.platform === 'win32' ? 'happier-server.exe' : 'happier-server';
    const statePath = join(defaults.installRoot, 'self-host-state.json');
    const installBinaryPath = join(defaults.installRoot, 'bin', serverBinaryName);
    const stateText = existsSync(statePath) ? await readFile(statePath, 'utf8').catch(() => '') : '';
    const state = stateText.trim() ? tryParseJsonObject(stateText) : null;
    const version = typeof state?.version === 'string' ? state.version : null;

    const effectiveServiceName = await resolveLocalEffectiveServiceName({
      backend,
      channel,
      defaults,
    }, batch?.readState);

    const service = projectLocalServiceState(batch
      ? batch.readState({ label: effectiveServiceName })
      : resolveLocalServiceState({ backend, label: effectiveServiceName }));
    const persistedPurpose = resolvePersistedManagedRelayPurpose(state);
    const publishedBaseUrl = typeof state?.baseUrl === 'string' ? state.baseUrl.trim() : '';
    // A Home publishes its purpose before copying the payload. A bare binary at that point
    // cannot be started. The installed state (including unversioned installs) is published
    // after service activation, which may already be visible if the final write was interrupted.
    const installed = Boolean(version) || (existsSync(installBinaryPath)
      && (persistedPurpose?.kind !== 'personal-home' || Boolean(publishedBaseUrl) || service.active !== null));
    // Installed runtime classification is owner metadata. A caller may request Personal Home
    // facts for an absent runtime, but it must not relabel an already-installed generic Home.
    const runtimePurpose = persistedPurpose ?? (!installed ? parsed.purpose : undefined);
    const envPath = join(defaults.configDir, 'server.env');
    const envText = existsSync(envPath) ? await readFile(envPath, 'utf8').catch(() => '') : '';
    const defaultBaseUrl = publishedBaseUrl || `http://${defaults.serverHost}:${defaults.serverPort}`;
    let baseUrl = resolveConfiguredSelfHostBaseUrl({
      // Persisted Personal Home purpose remains the canonical origin authority when erase or
      // recovery removes the managed environment but intentionally retains classification.
      fallbackBaseUrl: runtimePurpose?.kind === 'personal-home'
        ? runtimePurpose.canonicalServerUrl
        : defaultBaseUrl,
      envText,
    });
    if (!installed && !envText.trim()) {
      if (runtimePurpose?.kind !== 'personal-home') {
        const plannedPort = await resolveNonCollidingRelayPort({
          platform: process.platform,
          mode,
          channel,
          homeDir: homedir(),
          defaultPort: defaults.serverPort,
          configuredPort: null,
        });
        baseUrl = `http://${defaults.serverHost}:${plannedPort}`;
      }
    }
    const firstInstallPending = !version && persistedPurpose?.kind === 'personal-home'
      && !publishedBaseUrl && !state?.retainedPersonalHomeVersion && service.active !== true;
    return { channel, defaults, version, backend, service, installed, firstInstallPending, runtimePurpose, envText, baseUrl };
  }

  async function readUnfinishedPersonalHomeUpdate(layout: PersonalHomeRuntimeLayout): Promise<RelayRuntimeStatusSnapshot['unfinishedUpdate']> {
    const { readPersonalHomeUpdateRecoveryRecord, readPreviousPersonalHomeVersion } = await import('../firstPartyRuntime/personalHome/updateRecovery.js');
    try {
      const record = await readPersonalHomeUpdateRecoveryRecord(layout);
      if (!record || record.phase === 'committed') return undefined;
      return { previous: await readPreviousPersonalHomeVersion({ layout, record }) };
    } catch {
      // A status read without administrator rights can't open a system Home's record; the update reports its own state.
      return undefined;
    }
  }

  async function readLocalStatus(parsed: RelayRuntimeTaskParams, batch?: WindowsRelayStatusBatch): Promise<RelayRuntimeStatusSnapshot> {
    const { channel, defaults, version, backend, service, installed, firstInstallPending, runtimePurpose, envText, baseUrl } = await readLocalRelayLane(parsed, batch);
    const healthy = service.active === true
      ? await resolveLocalRelayHealth({
        baseUrl,
        healthPath: defaults.healthPath,
        timeoutMs: LOCAL_RELAY_STATUS_HEALTH_TIMEOUT_MS,
      }).catch(() => false)
      : service.active === null
        ? null
        : false;
    const strandedLegacyState = await detectLocalRelayStrandedLegacyState({
      backend,
      channel,
      defaults,
      currentBaseUrl: baseUrl,
    });

    const personalHomeLayout = await resolvePersistedLocalPersonalHomeLayout({
      defaults,
      homeDir: homedir(),
      platform: process.platform,
    });
    const personalHomeDataPresent = await hasMeaningfulPersonalHomeData(personalHomeLayout);
    const unfinishedUpdate = runtimePurpose?.kind === 'personal-home'
      ? await readUnfinishedPersonalHomeUpdate(personalHomeLayout)
      : null;
    const personalHomeSignupPolicy = runtimePurpose?.kind === 'personal-home'
      ? readEffectivePersonalHomeSignupPolicy(envText)
      : undefined;
    const canInstallWithBootstrapSignup = firstInstallPending && personalHomeDataPresent && !unfinishedUpdate
      && personalHomeSignupPolicy === 'enabled'
      && await hasUninitializedPersonalHomeDatabase(personalHomeLayout, readPersonalHomeInitializationFromSqlite);

    return {
      installed,
      version,
      service,
      baseUrl,
      healthy,
      ...(strandedLegacyState ? {
        warnings: [renderLocalRelayStrandedLegacyStateMessage({
          channel,
          legacyInstallRoot: strandedLegacyState.legacyInstallRoot,
          currentInstallRoot: strandedLegacyState.currentInstallRoot,
        })],
      } : {}),
      ...(runtimePurpose ? { purpose: runtimePurpose } : {}),
      dataPresent: personalHomeDataPresent,
      ...(runtimePurpose?.kind === 'personal-home' ? {
        canonicalServerUrl: runtimePurpose.canonicalServerUrl,
        ...(personalHomeLayout ? { layout: personalHomeLayout } : {}),
        anonymousSignupEnabled: personalHomeSignupPolicy === 'enabled'
          ? true
          : personalHomeSignupPolicy === 'disabled'
            ? false
            : null,
        ...(canInstallWithBootstrapSignup ? { personalHomeBootstrap: 'install-with-signup' } : {}),
        ...(unfinishedUpdate ? { unfinishedUpdate } : {}),
      } : {}),
    };
  }

  async function assertPersonalHomeMutationPrecondition(
    parsed: RelayRuntimeTaskParams,
    purpose: ManagedRelayPurpose | undefined,
  ): Promise<RelayRuntimeStatusSnapshot | undefined> {
    const expected = parsed.expectedPersonalHomeState;
    if (!expected) return;
    // Compare durable incumbent facts without projecting the requested purpose onto an absent runtime.
    const status = await readLocalStatus({ ...parsed, purpose: undefined });
    const persistedCanonicalServerUrl = status.purpose?.kind === 'personal-home'
      ? status.purpose.canonicalServerUrl
      : null;
    if (status.installed !== expected.installed
      || persistedCanonicalServerUrl !== expected.canonicalServerUrl
      || status.dataPresent !== expected.dataPresent) {
      throw new PersonalHomeBootstrapInterruptedError();
    }
    if (!expected.installed && expected.canonicalServerUrl === null && !expected.dataPresent && purpose?.kind === 'personal-home') {
      const fixedUrl = new URL(purpose.canonicalServerUrl);
      const fixedPort = Number.parseInt(fixedUrl.port, 10);
      const bindable = Number.isInteger(fixedPort)
        && fixedPort > 0
        && fixedPort <= 65_535
        && await isLocalRelayPortBindable({ host: fixedUrl.hostname, port: fixedPort });
      if (!bindable) throw new PersonalHomeBootstrapInterruptedError();
    }
    return status;
  }

  function assertLocalServiceStopped(backend: ServiceBackend, label: string): void {
    const state = resolveLocalServiceState({ backend, label });
    const terminalState = classifyLocalServiceTerminalState(state);
    if (terminalState !== 'registered-inactive' && terminalState !== 'deregistered') {
      throw new RelayHostLifecyclePostconditionError({
        action: 'stop',
        service: projectLocalServiceState(state),
        terminalState,
      });
    }
  }

  async function installLocal(parsed: RelayRuntimeTaskParams): Promise<Readonly<{
    relayUrl: string;
    mode: 'user' | 'system';
    keptInstalledVersion?: string;
    purpose?: ManagedRelayPurpose;
    canonicalServerUrl?: string;
    layout?: PersonalHomeRuntimeLayout;
  }>> {
    const mode = normalizeMode(parsed.mode);
    const channel = normalizeChannel(parsed.channel);
    const lane = { platform: process.platform, mode, channel, homeDir: homedir() };
    const defaults = await resolveLocalRelayRuntimeDefaults(lane);
    // Existing bootstrap callers send closure over the install task. Its exact, conditional
    // policy-only mutation reuses the installed Home's lifecycle without preparing a payload.
    const requestedHome = parsed.purpose;
    if (requestedHome?.kind === 'personal-home'
      && parsed.expectedPersonalHomeState?.installed
      && parsed.expectedPersonalHomeState.canonicalServerUrl === requestedHome.canonicalServerUrl
      && parsed.env?.[PERSONAL_HOME_SIGNUP_POLICY_ENV_KEY] === PERSONAL_HOME_SIGNUP_CLOSURE_ENV[PERSONAL_HOME_SIGNUP_POLICY_ENV_KEY]
      && Object.keys(parsed.env).length === 1) {
      await withFirstPartyPayloadMutationLock({
        installRoot: defaults.installRoot,
        lockParentDir: dirname(defaults.installRoot),
        everyHolderRefreshes: true,
        operation: () => engine.control({ ...parsed, action: 'restart' }, true),
      });
      return { relayUrl: requestedHome.canonicalServerUrl, mode, purpose: requestedHome, canonicalServerUrl: requestedHome.canonicalServerUrl };
    }

    const migration = await resolveRelayRuntimeInstallRootMigrationSource(lane);
    const incumbent = resolveRelayRuntimeIncumbentPaths(defaults, migration);
    const persistedPurpose = await readPersistedManagedRelayPurpose(incumbent);
    const mutationLayout = await resolvePersistedLocalPersonalHomeLayout({
      defaults: incumbent,
      homeDir: homedir(),
      platform: process.platform,
    });
    const preservedHomeDataPresent = await hasMeaningfulPersonalHomeData(mutationLayout);
    await assertExplicitPersonalHomeMatchesPreservedConfiguration({
      defaults: incumbent, requested: parsed.purpose, persisted: persistedPurpose, dataPresent: preservedHomeDataPresent,
    });
    let purpose = resolveEffectiveLocalMutationPurpose({
      persisted: persistedPurpose,
      requested: parsed.purpose,
    });
    const organizationPolicy = deps.localInstallPolicy?.organizationPolicy ?? { status: 'absent' as const };
    const freshPersonalHome = purpose?.kind === 'personal-home' && persistedPurpose === undefined && !preservedHomeDataPresent;
    if (freshPersonalHome) {
      if (organizationPolicy.status === 'invalid') {
        const { OrganizationPolicyActionError } = await loadOrganizationPolicyModule();
        throw new OrganizationPolicyActionError('organization_policy_invalid', organizationPolicy.error.path, organizationPolicy.error.code);
      }
      const personalHome = (organizationPolicy.status === 'loaded' ? organizationPolicy.policy.personalHome : undefined) ?? resolveBuildDefaultProfile().personalHome;
      if (personalHome?.value === 'off') {
        const { OrganizationPolicyActionError } = await loadOrganizationPolicyModule();
        throw new OrganizationPolicyActionError('organization_policy_off', 'personalHome');
      }
    }
    const forcedRelays = organizationPolicy.status === 'loaded' ? organizationPolicy.policy.relays : undefined;
    if (forcedRelays) {
      parsed = { ...parsed, env: { ...parsed.env, HAPPIER_IROH_RELAY_POLICY: forcedRelays.policy, HAPPIER_IROH_RELAY_URLS: forcedRelays.urls?.join(',') ?? '' } };
    }
    const desiredRelayUrl = await resolveLocalDesiredRelayUrl({
      defaults: incumbent,
      mode,
      channel,
      envOverrides: parsed.env,
      purpose,
      freshPersonalHome: persistedPurpose === undefined && !preservedHomeDataPresent,
      allowFreshPersonalHomePortReplanning: parsed.expectedPersonalHomeState === undefined,
    });
    if (purpose?.kind === 'personal-home' && purpose.canonicalServerUrl !== desiredRelayUrl) {
      purpose = { kind: 'personal-home', canonicalServerUrl: desiredRelayUrl };
    }
    const backend = resolveServiceBackend({ platform: process.platform, mode }) as ServiceBackend;
    const effectiveServiceName = await resolveLocalEffectiveServiceName({ backend, channel, defaults });
    const shouldTreatStableLaneAsLegacyUnsuffixedInstall = migration?.kind === 'legacy-unsuffixed';
    const ignoreStableLaneConflict = await (async () => {
      if (channel === 'stable') return false;
      if (
        backend !== 'systemd-user'
        && backend !== 'systemd-system'
        && backend !== 'launchd-user'
        && backend !== 'launchd-system'
      ) return false;
      const legacyUnitName = 'happier-server';
      const legacyDefinitionPath = backend === 'systemd-user' || backend === 'systemd-system'
        ? resolveSystemdUnitDefinitionPath({ backend, unitName: legacyUnitName, homeDir: homedir() })
        : resolveLaunchdPlistDefinitionPath({ backend, label: legacyUnitName, homeDir: homedir() });
      const legacyText = existsSync(legacyDefinitionPath) ? await readFile(legacyDefinitionPath, 'utf8').catch(() => '') : '';
      if (!legacyText.trim()) return false;
      const legacyWorkingDir = parseServiceDefinitionWorkingDirectory({ backend, definitionText: legacyText });
      const legacyWorkingDirKey = normalizeComparablePathKey(legacyWorkingDir);
      const installRootKey = normalizeComparablePathKey(defaults.installRoot);
      return Boolean(legacyWorkingDirKey && installRootKey && legacyWorkingDirKey === installRootKey);
    })();
    await (async () => {
      if (channel === 'stable') return;
      if (backend !== 'systemd-user' && backend !== 'systemd-system') return;
      const legacyUnitName = 'happier-server';
      const legacyDefinitionPath = resolveSystemdUnitDefinitionPath({
        backend,
        unitName: legacyUnitName,
        homeDir: homedir(),
      });
      if (!existsSync(legacyDefinitionPath)) return;
      const legacyText = await readFile(legacyDefinitionPath, 'utf8').catch(() => '');
      if (!legacyText.trim()) return;

      const legacyWorkingDir = parseServiceDefinitionWorkingDirectory({ backend, definitionText: legacyText });
      const legacyWorkingDirKey = normalizeComparablePathKey(legacyWorkingDir);
      const installRootKey = normalizeComparablePathKey(incumbent.installRoot);
      if (legacyWorkingDirKey && installRootKey && legacyWorkingDirKey === installRootKey) return;

      const prefix = backend === 'systemd-user' ? ['--user'] : [];
      const legacyShow = runLocalText('systemctl', [
        ...prefix,
        'show',
        `${legacyUnitName}.service`,
        '--property=ActiveState,SubState,LoadState',
      ]);
      const legacyState = legacyShow.status === 0
        ? parseSystemctlShowOutput(legacyShow.stdout)
        : null;
      const legacyLoaded = legacyState?.loadState.trim().toLowerCase() === 'loaded';
      const legacyActive = legacyState?.activeState.trim().toLowerCase() === 'active';
      if (!legacyLoaded || !legacyActive) return;

      const legacyBaseUrl = resolveServiceDefinitionBaseUrl({
        backend,
        definitionText: legacyText,
        fallbackBaseUrl: `http://${defaults.serverHost}:${defaults.serverPort}`,
      });
      if (legacyBaseUrl !== desiredRelayUrl) return;

      throw new Error(
        `An active legacy happier-server.service is already using ${desiredRelayUrl} from ${legacyWorkingDir ?? 'an unknown root'}. `
        + `Stop or uninstall that legacy service before installing the ${getReleaseRingPublicLabel(channel)} Home.`,
      );
    })();
    const strandedLegacyState = await detectLocalRelayStrandedLegacyState({
      backend,
      channel,
      defaults,
      currentBaseUrl: desiredRelayUrl,
    });
    if (strandedLegacyState) {
      throw new Error(renderLocalRelayStrandedLegacyStateMessage({
        channel,
        legacyInstallRoot: strandedLegacyState.legacyInstallRoot,
        currentInstallRoot: strandedLegacyState.currentInstallRoot,
      }));
    }
    for (const otherChannel of listOtherRelayChannels(channel)) {
      if (otherChannel === 'stable' && shouldTreatStableLaneAsLegacyUnsuffixedInstall) continue;
      if (otherChannel === 'stable' && ignoreStableLaneConflict) continue;
      const otherLane = await readLocalRelayLane({
        ...parsed,
        channel: getReleaseRingPublicLabel(otherChannel),
      });
      const otherLaneOccupiesDesiredUrl =
        otherLane.baseUrl === desiredRelayUrl
        && (
          otherLane.installed
          || otherLane.service.active === true
          || otherLane.service.enabled === true
        );
      if (otherLaneOccupiesDesiredUrl) {
        throw createRelayLaneConflictError({
          requestedChannel: channel,
          conflictingChannel: otherChannel,
          relayUrl: desiredRelayUrl,
        });
      }
    }
    const binaryOverride = parsed.selfHostRelayBinaryOverride?.trim() ?? '';
    const payload = !binaryOverride && !parsed.goBackToPreviousVersion
      ? await deps.resolveLocalInstallPayload?.()
      : undefined;
    const serverBinaryPath = binaryOverride || payload?.command.trim() || '';
    if (!serverBinaryPath && !parsed.goBackToPreviousVersion) {
      throw new Error('Local relay runtime install requires selfHostRelayBinaryOverride.');
    }
    const version = payload
      ? payload.versionId
      : !parsed.goBackToPreviousVersion
        ? await deps.resolveLocalInstallVersion?.({ channel, mode, serverBinaryPath }) ?? null
        : null;
    const policy = deps.localInstallPolicy ?? {};

    const cleanupLegacyServiceBeforeInstall = async (): Promise<void> => {
      if (channel === 'stable') return undefined;
      if (backend !== 'systemd-user' && backend !== 'systemd-system' && backend !== 'launchd-user' && backend !== 'launchd-system') return undefined;

      const legacyUnitName = 'happier-server';
      const legacyDefinitionPath = backend === 'systemd-user' || backend === 'systemd-system'
        ? resolveSystemdUnitDefinitionPath({ backend, unitName: legacyUnitName, homeDir: homedir() })
        : resolveLaunchdPlistDefinitionPath({ backend, label: legacyUnitName, homeDir: homedir() });
      if (!existsSync(legacyDefinitionPath)) return undefined;

      const legacyText = await readFile(legacyDefinitionPath, 'utf8').catch(() => '');
      const legacyWorkingDir = parseServiceDefinitionWorkingDirectory({ backend, definitionText: legacyText });
      const legacyOwnedByInstallRoot =
        normalizeComparablePathKey(legacyWorkingDir) !== null
        && normalizeComparablePathKey(legacyWorkingDir) === normalizeComparablePathKey(defaults.installRoot);
      if (!legacyOwnedByInstallRoot) return undefined;

      if (backend === 'systemd-user' || backend === 'systemd-system') {
        const prefix = backend === 'systemd-user' ? ['--user'] : [];
        if (policy.runServiceCommands !== false) {
          runLocalText('systemctl', [...prefix, 'disable', '--now', `${legacyUnitName}.service`]);
        }
        await rm(legacyDefinitionPath, { force: true }).catch(() => undefined);
        if (policy.runServiceCommands !== false) {
          runLocalText('systemctl', [...prefix, 'daemon-reload']);
        }
        return undefined;
      }

      if (policy.runServiceCommands !== false) {
        runLocalText('launchctl', ['unload', '-w', legacyDefinitionPath]);
        runLocalText('launchctl', ['remove', legacyUnitName]);
      }
      await rm(legacyDefinitionPath, { force: true }).catch(() => undefined);
      return undefined;
    };

    const resolvedPortFromDesiredUrl = (() => {
      try {
        const parsedUrl = new URL(desiredRelayUrl);
        const value = Number.parseInt(parsedUrl.port, 10);
        return Number.isInteger(value) && value > 0 && value <= 65_535 ? String(value) : null;
      } catch {
        return null;
      }
    })();
    const envForInstaller: Record<string, string> = {
      ...(parsed.env ?? {}),
      ...(resolvedPortFromDesiredUrl && !(parsed.env ?? {}).PORT ? { PORT: resolvedPortFromDesiredUrl } : {}),
    };
    const closingBootstrapAt = purpose?.kind === 'personal-home'
      && parsed.expectedPersonalHomeState?.installed
      && parsed.expectedPersonalHomeState.canonicalServerUrl === purpose.canonicalServerUrl
      && envForInstaller.AUTH_ANONYMOUS_SIGNUP_ENABLED === '0'
      ? purpose.canonicalServerUrl
      : undefined;
    const resolvePersonalHomeUpgradeLayout = purpose?.kind === 'personal-home'
      ? async () => resolvePersistedLocalPersonalHomeLayout({
        defaults,
        homeDir: homedir(),
        platform: process.platform,
      })
      : null;
    let continuingBootstrapInstall = false;
    const local = await installOrUpdateRelayRuntimeLocal({
      serverBinaryPath,
      disposableServerPayload: payload?.disposableServerPayload,
      channel,
      mode,
      env: envForInstaller,
      ...(purpose ? { purpose } : {}),
      ...(parsed.goBackToPreviousVersion ? { goBackToPreviousVersion: true } : {}),
      version,
      runServiceCommands: policy.runServiceCommands !== false,
      signal: parsed.signal,
      onDatabaseUpgradeLine: parsed.onDatabaseUpgradeLine,
      onInstallProgress: parsed.onInstallProgress,
      skipHealthCheck: policy.skipHealthCheck === true,
      cleanupLegacyServiceBeforeInstall,
      ...(parsed.expectedPersonalHomeState ? {
        assertPersonalHomeMutationPrecondition: async () => {
          const status = await assertPersonalHomeMutationPrecondition(parsed, purpose);
          const continueBootstrapSignup = status?.dataPresent === true
            && envForInstaller[PERSONAL_HOME_SIGNUP_POLICY_ENV_KEY] === '1';
          if (continueBootstrapSignup && status.personalHomeBootstrap !== 'install-with-signup') {
            throw new PersonalHomeBootstrapInterruptedError();
          }
          continuingBootstrapInstall = continueBootstrapSignup;
          return continuingBootstrapInstall;
        },
      } : {}),
      ...(resolvePersonalHomeUpgradeLayout ? {
        resolvePersonalHomeUpdateLayout: resolvePersonalHomeUpgradeLayout,
        readPersonalHomeWasRunning: async () => (await readLocalRelayLane({ ...parsed, purpose })).service.active === true,
        assertPersonalHomeStopped: async () => assertLocalServiceStopped(backend, effectiveServiceName),
        createPersonalHomeRestorePoint: async ({ happierVersion, layout, preparedPayloadRoot }) => {
          if (continuingBootstrapInstall || !existsSync(layout.databasePath)) return null;
          if (!happierVersion) {
            throw new Error('Personal Home restore-point version is unavailable for an existing Home.');
          }
          const identity = await readCanonicalPersonalHomeIdentity(layout, layout.databasePath, { preparedPayloadRoot });
          return createPersonalHomeRestorePointWithLease({
            layout,
            ...identity,
            happierVersion,
            configuration: await readPersonalHomeSanitizedConfiguration(layout, { closingBootstrapAt }),
            sqlite: await createPersonalHomeSqliteMaintenance(layout.databasePath),
            readIdentityFromDatabase: readPersonalHomeIdentityValueFromSqlite,
            readDataCountsFromDatabase: readPersonalHomeDataCountsFromSqlite,
            finalizeConfiguration: (artifact) => finalizePersonalHomeSanitizedConfiguration(layout, artifact),
            recoverConfiguration: (artifact) => recoverPersonalHomeSanitizedConfiguration(layout, artifact),
            operationLeaseHeld: true,
          });
        },
        openPersonalHomeRestorePoint: async ({ archivePath, expectedHomeServerIdentityId, schemaVersion, layout }) => {
          return openPersonalHomeRestorePointWithLease({
            layout,
            archivePath,
            expectedHomeServerIdentityId,
            schemaVersion,
            readIdentityFromDatabase: readPersonalHomeIdentityValueFromSqlite,
            readDataCountsFromDatabase: readPersonalHomeDataCountsFromSqlite,
            finalizeConfiguration: (artifact) => finalizePersonalHomeSanitizedConfiguration(layout, artifact),
            recoverConfiguration: (artifact) => recoverPersonalHomeSanitizedConfiguration(layout, artifact),
            operationLeaseHeld: true,
          });
        },
        personalHomeRestoreHooks: {
          sqliteMaintenance: createPersonalHomeSqliteMaintenance,
          verifyIdentity: async (manifest) => {
            const identity = await readCanonicalPersonalHomeIdentity(await resolvePersonalHomeUpgradeLayout());
            return identity.homeServerIdentityId === manifest.homeServerIdentityId;
          },
          prepareConfiguration: async (configuration) => preparePersonalHomeSanitizedConfiguration(
            await resolvePersonalHomeUpgradeLayout(), configuration, { preserveRestoredHomeSettingsOverrides: true },
          ),
          inspectConfigurationStorage: async (configuration) => inspectPersonalHomeSanitizedConfigurationStorage(
            await resolvePersonalHomeUpgradeLayout(), configuration, { preserveRestoredHomeSettingsOverrides: true },
          ),
          readDataCountsFromDatabase: readPersonalHomeDataCountsFromSqlite,
          requireDataCountVerification: true,
        },
      } : {}),
    });

    return {
      relayUrl: String(local.baseUrl ?? '').trim() || `http://127.0.0.1:${defaults.serverPort}`,
      mode,
      ...(local.keptInstalledVersion ? { keptInstalledVersion: local.keptInstalledVersion } : {}),
      ...(purpose ? {
        purpose,
        ...(purpose.kind === 'personal-home' ? {
          canonicalServerUrl: purpose.canonicalServerUrl,
          layout: await resolvePersistedLocalPersonalHomeLayout({
            defaults,
            homeDir: homedir(),
            platform: process.platform,
          }),
        } : {}),
      } : {}),
    };
  }

  async function uninstallLocal(parsed: RelayRuntimeTaskParams): Promise<void> {
    const mode = normalizeMode(parsed.mode);
    const channel = normalizeChannel(parsed.channel);
    const lane = { platform: process.platform, mode, channel, homeDir: homedir() };
    const defaults = resolveRelayRuntimeIncumbentPaths(await resolveLocalRelayRuntimeDefaults(lane),
      await resolveRelayRuntimeInstallRootMigrationSource(lane));
    const statePath = join(defaults.installRoot, 'self-host-state.json');
    const persistedStateText = await readOptionalMutationAuthorityText(statePath);
    const persistedState = persistedStateText ? tryParseJsonObject(persistedStateText) : null;
    const persistedPurpose = resolvePersistedManagedRelayPurpose(persistedState);
    const purpose = resolveEffectiveLocalMutationPurpose({
      persisted: persistedPurpose,
      requested: parsed.purpose,
    });
    const mutationLayout = await resolvePersistedLocalPersonalHomeLayout({
      defaults,
      homeDir: homedir(),
      platform: process.platform,
    });
    const dataPresent = purpose?.kind !== 'personal-home' && await hasMeaningfulPersonalHomeData(mutationLayout);
    const retainedPurpose = persistedPurpose?.kind === 'personal-home' || dataPresent ? persistedPurpose : undefined;
    const personalHomeLayout = purpose?.kind === 'personal-home' || (!persistedPurpose && dataPresent)
      ? mutationLayout
      : null;
    const serverBinaryName = process.platform === 'win32' ? 'happier-server.exe' : 'happier-server';
    const installServerBinaryPath = join(defaults.installRoot, 'bin', serverBinaryName);
    const retainedPersonalHomeVersion = retainedPurpose?.kind === 'personal-home' && typeof persistedState?.version === 'string'
      ? persistedState.version.trim()
      : '';
    const retainedState = retainedPurpose ? {
      purpose: retainedPurpose,
      // The legacy unsuffixed root is shared by historical release rings.
      ...(typeof persistedState?.channel === 'string' ? { channel: persistedState.channel } : {}),
      ...(typeof persistedState?.mode === 'string' ? { mode: persistedState.mode } : {}),
      ...(retainedPersonalHomeVersion ? { retainedPersonalHomeVersion } : {}),
    } : undefined;
    const stdoutPath = join(defaults.logDir, 'server.out.log');
    const stderrPath = join(defaults.logDir, 'server.err.log');
    const backend = resolveServiceBackend({ platform: process.platform, mode }) as ServiceBackend;
    const effectiveServiceName = await resolveLocalEffectiveServiceName({
      backend,
      channel,
      defaults,
    });
    const serviceSpec = buildRelayRuntimeServiceSpec({
      label: effectiveServiceName,
      installRoot: defaults.installRoot,
      serverBinaryPath: installServerBinaryPath,
      env: {},
      stdoutPath,
      stderrPath,
    });
    const definition = buildServiceDefinition({
      backend,
      homeDir: homedir(),
      spec: serviceSpec,
    });
    const plan = planServiceAction({
      backend,
      action: 'uninstall',
      label: serviceSpec.label,
      definitionPath: definition.path,
      persistent: true,
    });

    const uninstallRuntime = async (): Promise<void> => {
      await applyServicePlan(plan, {
        runCommands: true,
        signal: parsed.signal,
      });
      const terminalServiceState = resolveLocalServiceState({
        backend,
        label: effectiveServiceName,
      });
      const terminalState = classifyLocalServiceTerminalState(terminalServiceState);
      if (terminalState !== 'deregistered') {
        throw new RelayHostLifecyclePostconditionError({
          action: 'uninstall',
          service: projectLocalServiceState(terminalServiceState),
          terminalState,
        });
      }
      await uninstallRelayRuntimePayloadLocal({
        installRoot: defaults.installRoot,
        shimPath: join(defaults.binDir, serverBinaryName),
        statePath,
        logDir: defaults.logDir,
        retainedState,
      });
      if (!retainedState && existsSync(statePath)) {
        throw new Error('Failed to remove the Home’s state file.');
      }
    };
    await withFirstPartyPayloadMutationLock({
      installRoot: defaults.installRoot,
      lockParentDir: dirname(defaults.installRoot),
      everyHolderRefreshes: true,
      operation: async () => {
        if (personalHomeLayout) {
          await withPersonalHomeOperationAdmission({
            request: { kind: 'uninstall' },
            readValidatedTarget: async () => {
              const currentPurpose = resolveEffectiveLocalMutationPurpose({
                persisted: await readPersistedManagedRelayPurpose(defaults),
                requested: parsed.purpose,
              });
              const layout = await resolvePersistedLocalPersonalHomeLayout({ defaults, homeDir: homedir(), platform: process.platform });
              await validateCanonicalPersonalHomeLayout(layout, {
                homeDir: homedir(), installRoot: defaults.installRoot, configDir: defaults.configDir,
              });
              return {
                layout,
                canonicalServerUrl: currentPurpose?.kind === 'personal-home' ? currentPurpose.canonicalServerUrl : null,
                homeServerIdentityId: existsSync(layout.databasePath) ? (await readPersonalHomeIdentityValueFromSqlite(layout.databasePath)).homeServerIdentityId : null,
              };
            },
            isHomeRunning: async () => {
              const state = classifyLocalServiceTerminalState(resolveLocalServiceState({ backend, label: effectiveServiceName }));
              return state !== 'registered-inactive' && state !== 'deregistered';
            },
          }, uninstallRuntime);
          return;
        }
        await uninstallRuntime();
      },
    });
  }

  async function resolveRemoteTarget(ssh: SystemTaskSshConnectionConfig, knownHostsMode?: 'app' | 'system'): Promise<RemoteReleaseTarget> {
    return await deps.resolveRemoteReleaseTarget({ ssh, knownHostsMode });
  }

  async function resolveRemoteService(params: Readonly<{ parsed: RelayRuntimeTaskParams; ssh: SystemTaskSshConnectionConfig }>) {
    const knownHostsMode: 'app' | 'system' = params.ssh.knownHostsPath ? 'app' : 'system';
    const target = await resolveRemoteTarget(params.ssh, knownHostsMode);
    const platform = resolveRemotePlatform({ target });
    const mode = normalizeMode(params.parsed.mode);
    const channel = normalizeChannel(params.parsed.channel);
    const defaults = resolveRelayDefaultsForRemote({ platform, channel, mode });
    const remoteHomeDir = await resolveRemoteUserHomeDir(deps, { ssh: params.ssh, knownHostsMode })
      ?? resolveRemoteHomeDirForRuntime();
    const backend = resolveServiceBackend({ platform, mode });
    const serviceName = await resolveRemoteEffectiveServiceName({
      ssh: params.ssh,
      knownHostsMode,
      backend,
      channel,
      remoteHomeDir,
      defaults,
    });
    return { knownHostsMode, defaults, backend, serviceName };
  }

  async function readRemoteStatus(params: Readonly<{ parsed: RelayRuntimeTaskParams; ssh: SystemTaskSshConnectionConfig }>): Promise<RelayRuntimeStatusSnapshot> {
    const { knownHostsMode, defaults, backend, serviceName } = await resolveRemoteService(params);
    const statePath = `${defaults.installRoot}/self-host-state.json`;
    const envPath = `${defaults.configDir}/server.env`;

    const stateResult = await deps.runRemoteText({
      ssh: params.ssh,
      knownHostsMode,
      remoteCommand: buildRemoteReadJsonFileCommand(statePath),
    });
    const state = tryParseJsonObject(stateResult.stdout);
    const version = typeof state?.version === 'string' ? state.version : null;

    const serviceResult = await deps.runRemoteText({
      ssh: params.ssh,
      knownHostsMode,
      remoteCommand: buildRemoteServiceStatusCommand({ backend, serviceName }),
    }).catch((error: unknown) => ({
      status: 1,
      stdout: '',
      stderr: error instanceof Error ? error.message : 'failed to read remote service status',
    }));

    const service = normalizeRemoteServiceSnapshot({
      backend,
      commandResult: serviceResult,
    });

    const installBinaryPath = `${defaults.installRoot}/bin/happier-server`;
    const binaryExists = await deps.runRemoteText({
      ssh: params.ssh,
      knownHostsMode,
      remoteCommand: buildRemoteProbeExistsCommand({ path: installBinaryPath, kind: 'file' }),
    }).then((result) => String(result.stdout ?? '').trim() === 'yes').catch(() => false);

    const privilegedPrefix = backend === 'systemd-system' || backend === 'launchd-system'
      ? 'sudo -n '
      : '';
    const envText = await deps.runRemoteText({
      ssh: params.ssh,
      knownHostsMode,
      remoteCommand: buildRemoteReadTextFileCommand({ path: envPath, privilegedPrefix }),
    }).then((result) => String(result.stdout ?? '')).catch(() => '');
    const baseUrl = resolveConfiguredSelfHostBaseUrl({
      fallbackBaseUrl: `http://${defaults.serverHost}:${defaults.serverPort}`,
      envText,
    });
    const healthy = service.active === true
      ? await resolveRemoteRelayHealth({
        deps,
        ssh: params.ssh,
        knownHostsMode,
        relayUrl: baseUrl,
        healthPath: defaults.healthPath,
      })
      : service.active === null
        ? null
        : false;

    return {
      installed: Boolean(version) || binaryExists,
      version,
      service,
      baseUrl,
      healthy,
    };
  }

  async function installRemote(params: Readonly<{ parsed: RelayRuntimeTaskParams; ssh: SystemTaskSshConnectionConfig }>): Promise<Readonly<{ relayUrl: string; mode: 'user' | 'system'; keptInstalledVersion?: string }>> {
    const knownHostsMode: 'app' | 'system' = params.ssh.knownHostsPath ? 'app' : 'system';
    const channel = normalizeChannel(params.parsed.channel);
    const mode = normalizeMode(params.parsed.mode);

    const phase = 'relay.runtime.install';
    const wrapSshFailure = async (error: unknown): Promise<never> => {
      const { OpenSshExecutionError } = await import('../ssh/openSshRunner.js');
      if (!(error instanceof OpenSshExecutionError)) throw error;
      const { sshCommandFailure } = await import('../systemTasks/ssh/sshCommandFailure.js');
      throw sshCommandFailure(error, undefined, phase);
    };
    const installedCli = await deps.installRemoteComponent({
      componentId: 'happier-cli',
      channel,
      ssh: params.ssh,
      knownHostsMode,
      ...(params.parsed.signal ? { signal: params.parsed.signal } : {}),
    }).catch(wrapSshFailure);

    const localServerOverride = typeof params.parsed.selfHostRelayBinaryOverride === 'string'
      ? params.parsed.selfHostRelayBinaryOverride.trim()
      : '';
    const uploadedServer = localServerOverride
      ? await deps.installRemoteComponent({
          componentId: 'happier-server',
          channel,
          ssh: params.ssh,
          knownHostsMode,
          localBinaryPath: localServerOverride,
          ...(params.parsed.signal ? { signal: params.parsed.signal } : {}),
        }).catch(wrapSshFailure)
      : null;

    const purpose = params.parsed.purpose;
    // Only a move installs a Personal Home from here: it keeps its exact address, and nobody
    // may sign up before the moved Home arrives.
    const purposeEnv: Record<string, string> = purpose?.kind === 'personal-home' ? {
      HAPPIER_MANAGED_RELAY_PURPOSE: purpose.kind,
      HAPPIER_CANONICAL_SERVER_URL: purpose.canonicalServerUrl,
      PORT: new URL(purpose.canonicalServerUrl).port,
      AUTH_ANONYMOUS_SIGNUP_ENABLED: '0',
    } : {};

    const { buildRemoteBootstrapCommand } = await loadRemoteBootstrapCommandBuilder();
    const result = await deps.runRemoteText({
      phase,
      ssh: params.ssh,
      knownHostsMode,
      onStderrChunk: readDatabaseUpgradeOutput(params.parsed.onDatabaseUpgradeLine),
      // Let the remote installer finish its migrations or report its own result.
      timeoutMs: null,
      remoteCommand: buildRemoteBootstrapCommand({
        label: phase,
        serverUrl: DEFAULT_HAPPIER_CLOUD_SERVER_URL,
        channel: getReleaseRingPublicLabel(channel),
        installedBinaryPath: installedCli.binaryPath,
        data: {
          relayRuntimeMode: mode,
          relayRuntimeEnv: { ...params.parsed.env, ...purposeEnv },
          ...(uploadedServer
            ? { relayRuntimeServerBinaryPath: uploadedServer.binaryPath }
            : {}),
        },
      }),
      ...(params.parsed.signal ? { signal: params.parsed.signal } : {}),
    }).catch(wrapSshFailure);
    const envelope = parseJsonLinesBestEffort<{
      ok?: unknown;
      kind?: unknown;
      error?: { code?: unknown; message?: unknown };
      data?: { relayUrl?: unknown; mode?: unknown; keptInstalledVersion?: unknown };
    }>(result.stdout);
    if (envelope?.ok === false && typeof envelope.error?.message === 'string' && envelope.error.message.trim()) {
      const [{ readActionErrorCodeV1 }, { redactSshText }, { SystemTaskExecutionError }] = await Promise.all([
        import('@happier-dev/protocol/actions/actionErrorClassV1'),
        import('../ssh/openSshTransport.js'),
        import('../systemTasks/runSystemTask.js'),
      ]);
      const code = readActionErrorCodeV1(envelope.error) ?? 'unknown_error';
      const message = redactSshText(envelope.error.message.trim());
      throw new SystemTaskExecutionError(code, `${message} (phase ${phase}; exitStatus ${result.status})`);
    }
    if (result.status !== 0) {
      const { sshCommandFailure } = await import('../systemTasks/ssh/sshCommandFailure.js');
      throw sshCommandFailure(result.stderr || result.stdout, result, phase);
    }
    if (envelope?.ok !== true || envelope.kind !== 'relay_host_install') {
      const { sshCommandError } = await import('../systemTasks/ssh/sshCommandFailure.js');
      throw sshCommandError('ssh_invalid_response', result, phase);
    }

    const relayUrl = typeof envelope.data?.relayUrl === 'string'
      ? envelope.data.relayUrl.trim()
      : '';
    const installedMode = envelope.data?.mode === 'system' ? 'system' : envelope.data?.mode === 'user' ? 'user' : null;
    if (!relayUrl || !installedMode) {
      throw new Error('The remote computer’s Home installer returned an unsupported response');
    }

    const kept = envelope.data?.keptInstalledVersion;
    return { relayUrl, mode: installedMode, ...(typeof kept === 'string' && kept ? { keptInstalledVersion: kept } : {}) };
  }
  async function assertRemoteRelayRuntimeHealthy(params: Readonly<{
    deps: RelayHostEngineDeps;
    ssh: SystemTaskSshConnectionConfig;
    knownHostsMode: 'app' | 'system';
    backend: ServiceBackend;
    relayUrl: string;
    healthPath: string;
    stderrPath: string;
  }>): Promise<void> {
    const privilegedPrefix = params.backend === 'systemd-system' || params.backend === 'launchd-system'
      ? 'sudo -n '
      : '';
    const probeCommand = buildRelayRuntimeHealthProbeCommand({
      baseUrl: params.relayUrl,
      path: params.healthPath,
      maxAttempts: 120,
      sleepSeconds: 1,
    });

    const probeResult = await params.deps.runRemoteText({
      ssh: params.ssh,
      knownHostsMode: params.knownHostsMode,
      remoteCommand: probeCommand,
    });
    const probeStdout = String(probeResult.stdout ?? '');
    if (probeResult.status === 0 || probeStdout.includes(RELAY_RUNTIME_HEALTH_OK_TOKEN)) {
      return;
    }

    const tailResult = await params.deps.runRemoteText({
      ssh: params.ssh,
      knownHostsMode: params.knownHostsMode,
      remoteCommand: `${privilegedPrefix}tail -n 80 ${quoteRemoteShellArg(params.stderrPath)} 2>/dev/null || true`,
    }).catch(() => ({ status: 1, stdout: '', stderr: '' }));
    const tailText = String(tailResult.stdout ?? '').trim();
    const stderrDetail = probeResult.stderr.trim();
    const message = [
      `The Home on the remote computer did not become healthy at ${params.relayUrl}.`,
      probeResult.status === 3 ? 'Missing curl/wget on the remote host (required for health checks).' : '',
      `Exit status: ${probeResult.status}`,
      stderrDetail ? `Probe error: ${stderrDetail}` : '',
      tailText ? `Recent stderr:\n${tailText}` : '',
    ].filter(Boolean).join('\n');
    throw new Error(message);
  }

  async function uninstallRemote(params: Readonly<{ parsed: RelayRuntimeTaskParams; ssh: SystemTaskSshConnectionConfig }>): Promise<void> {
    const knownHostsMode: 'app' | 'system' = params.ssh.knownHostsPath ? 'app' : 'system';
    const channel = normalizeChannel(params.parsed.channel);
    const mode = normalizeMode(params.parsed.mode);
    // Thin transport adapter: the installed remote Happier CLI (relay host uninstall) is the
    // canonical uninstall decision owner. It takes the remote Personal Home operation lock,
    // stops/unregisters the service, and removes only runtime-owned entries through the
    // runtime-owned allowlist while preserving the Home database, files, master secret and
    // configuration. The source side emits no service or deletion command of its own.
    const { buildRemoteBootstrapCommand } = await loadRemoteBootstrapCommandBuilder();
    const result = await deps.runRemoteText({
      ssh: params.ssh,
      knownHostsMode,
      remoteCommand: buildRemoteBootstrapCommand({
        label: 'relay.host.uninstall',
        serverUrl: DEFAULT_HAPPIER_CLOUD_SERVER_URL,
        channel: getReleaseRingPublicLabel(channel),
        data: { relayRuntimeMode: mode },
      }),
    });

    const envelope = parseJsonLinesBestEffort<{
      ok?: unknown;
      kind?: unknown;
      error?: { message?: unknown };
    }>(result.stdout);
    if (result.status !== 0 || !isStrictRemoteRelayHostUninstallSuccessEnvelope(result.stdout)) {
      const remoteMessage = typeof envelope?.error?.message === 'string'
        ? envelope.error.message.trim()
        : '';
      throw new Error(
        remoteMessage
        || [
          result.stderr.trim(),
          `Uninstalling the Home on the remote computer did not report success (exit status ${result.status}). `
            + 'Ensure the installed Happier CLI is present on the remote host (for example via "happier relay host install --ssh <host>") and retry.',
        ].filter(Boolean).join(' '),
      );
    }
  }

  const engine = {
    async readStatus(params) {
      await ensureRelayHostEngineRuntime();
      const parsed = params;
      if (parsed.target.kind === 'ssh') {
        return await readRemoteStatus({ parsed, ssh: parsed.target.ssh });
      }
      return await readLocalStatus(parsed);
    },
    async readLocalStatuses(params) {
      await ensureRelayHostEngineRuntime();
      if (process.platform !== 'win32') {
        return await Promise.all(params.map((entry) => readLocalStatus(entry)));
      }

      const targets = await Promise.all(params.map(resolveLocalRelayLaneTarget));
      const labels = targets.map(({ defaults }) => defaults.serviceName);
      // A non-stable lane may still use the unsuffixed, legacy task.
      if (targets.some(({ channel }) => channel !== 'stable') && !labels.includes('happier-server')) {
        labels.push('happier-server');
      }
      const qualify = (label: string) => `Happier\\${label}`;
      const statuses = readWindowsScheduledTaskStatuses(labels.map(qualify), {
        run: (args) => {
          const result = runLocalText('powershell.exe', args);
          return result.status === 0 ? result.stdout : null;
        },
      });
      const states = new Map([...new Set(labels)].map((label) => {
        const result = statuses.get(qualify(label));
        return [label, projectWindowsScheduledTaskState(label, result && 'status' in result ? result.status : null)];
      }));
      return await Promise.all(params.map((entry, index) => readLocalStatus(entry, {
        target: targets[index],
        readState: ({ label }) => states.get(label) ?? { loadState: 'indeterminate', activeState: '', enabledState: '' },
      })));
    },
    async installOrUpdate(params) {
      await ensureRelayHostEngineRuntime();
      const parsed = params;
      if (parsed.target.kind === 'ssh') {
        return await installRemote({ parsed, ssh: parsed.target.ssh });
      }
      return await installLocal(parsed);
    },
    async control(params: Parameters<RelayHostEngine['control']>[0], closeSignup = false) {
      await ensureRelayHostEngineRuntime();
      const parsed = params;
      if (!['start', 'stop', 'restart', 'uninstall', 'activate', 'quarantine'].includes(String(parsed.action))) {
        throw new Error(`Action '${String(parsed.action)}' is not supported for a Home.`);
      }
      if (parsed.target.kind !== 'ssh') {
        if (parsed.action === 'uninstall') {
          await uninstallLocal(parsed);
          return;
        }
        const mode = normalizeMode(parsed.mode);
        const channel = normalizeChannel(parsed.channel);
        const lane = { platform: process.platform, mode, channel, homeDir: homedir() };
        const defaults = resolveRelayRuntimeIncumbentPaths(await resolveLocalRelayRuntimeDefaults(lane),
          await resolveRelayRuntimeInstallRootMigrationSource(lane));
        const persistedPurpose = await readPersistedManagedRelayPurpose(defaults);
        const isGenericHome = persistedPurpose?.kind === 'generic' && parsed.purpose?.kind !== 'personal-home';
        const mutationLayout = isGenericHome
          ? null
          : await resolvePersistedLocalPersonalHomeLayout({ defaults, homeDir: homedir(), platform: process.platform });
        const preservedHomeDataPresent = mutationLayout !== null && await hasMeaningfulPersonalHomeData(mutationLayout);
        if (parsed.action !== 'stop' && parsed.action !== 'quarantine') {
          await assertExplicitPersonalHomeMatchesPreservedConfiguration({
            defaults, requested: parsed.purpose, persisted: persistedPurpose, dataPresent: preservedHomeDataPresent,
          });
        }
        const purpose = resolveEffectiveLocalMutationPurpose({
          persisted: persistedPurpose,
          requested: parsed.purpose,
        });
        const personalHomeLayout = purpose?.kind === 'personal-home' || (!persistedPurpose && preservedHomeDataPresent)
          ? mutationLayout
          : null;
        const runLocalLifecycle = async (): Promise<void> => {
          if (closeSignup) await assertPersonalHomeMutationPrecondition(parsed, purpose);
          if (personalHomeLayout && (parsed.action === 'start' || parsed.action === 'restart' || parsed.action === 'activate')) {
            await assertPersonalHomeRelocationSourceAllowsActivation(personalHomeLayout.dataDir);
            await assertPersonalHomeRelocationDestinationAllowsActivation(personalHomeLayout.dataDir);
          }
          const backend = resolveServiceBackend({ platform: process.platform, mode });
          const serviceName = await resolveLocalEffectiveServiceName({
            backend,
            channel,
            defaults,
          });
          const verifiesPersonalHomeStart = personalHomeLayout !== null
            && (parsed.action === 'start' || parsed.action === 'restart');
          const alreadyRunningPersonalHome = verifiesPersonalHomeStart
            && parsed.action === 'start'
            && !closeSignup
            && (backend === 'systemd-user' || backend === 'systemd-system')
            && resolveLocalSystemdUnitState({ backend, unitName: serviceName }).activeState === 'active';
          const requiresFreshPersonalHomeReceipt = verifiesPersonalHomeStart && !alreadyRunningPersonalHome;
          const lifecycleEnvPath = personalHomeLayout
            ? join(personalHomeLayout.configDir, 'server.env')
            : join(defaults.configDir, 'server.env');
          const settingsText = await readOptionalMutationAuthorityText(lifecycleEnvPath);
          const refreshGenericDefinition = isGenericHome && settingsText !== null
            && (parsed.action === 'start' || parsed.action === 'restart');
          const existingEnvText = settingsText ?? '';
          const lifecycleEnvText = closeSignup ? applyAndVerifyPersonalHomeSignupClosure(existingEnvText) : existingEnvText;
          const lifecycleEnv = parseEnvText(lifecycleEnvText);
          const runCommands = !closeSignup || deps.localInstallPolicy?.runServiceCommands !== false;
          const lifecycleReceiptPath = personalHomeLayout
            ? join(personalHomeLayout.dataDir, 'startup-receipt.json')
            : '';
          const lifecycleReceiptNonce = requiresFreshPersonalHomeReceipt ? randomUUID() : '';
          const expectedPersonalHomeIdentity = verifiesPersonalHomeStart && personalHomeLayout
            ? (await readCanonicalPersonalHomeIdentity(personalHomeLayout)).homeServerIdentityId
            : '';
          const ensureLocalRelayHealthy = async (serviceStartTime: number): Promise<void> => {
            if (!runCommands || (closeSignup && deps.localInstallPolicy?.skipHealthCheck === true)
              || (parsed.action !== 'start' && parsed.action !== 'restart' && parsed.action !== 'activate')) {
              return;
            }
            const baseUrl = resolveConfiguredSelfHostBaseUrl({
              fallbackBaseUrl: `http://${defaults.serverHost}:${defaults.serverPort}`,
              envText: lifecycleEnvText,
            });
            await assertLocalRelayRuntimeHealthy({
              relayUrl: baseUrl,
              healthPath: defaults.healthPath,
              stderrPath: join(defaults.logDir, 'server.err.log'),
              stdoutPath: join(defaults.logDir, 'server.out.log'),
              serviceStartTime,
            });
            if (alreadyRunningPersonalHome) {
              const { FeaturesResponseSchema } = await import('@happier-dev/protocol/features/payload/featuresResponseSchema');
              const response = await fetchLocalJson({
                url: new URL('/v1/features', baseUrl).href,
                timeoutMs: Math.max(1, LOCAL_RELAY_CONTROL_HEALTH_TIMEOUT_MS - (Date.now() - serviceStartTime)),
                redirect: 'error',
              });
              const features = FeaturesResponseSchema.safeParse(response.body);
              if (!response.ok || features.data?.capabilities.serverIdentity?.serverIdentityId !== expectedPersonalHomeIdentity) {
                throw new Error(`The listener at ${baseUrl} did not report the expected Personal Home identity.`);
              }
            } else if (requiresFreshPersonalHomeReceipt) {
              const baseUrlObject = new URL(baseUrl);
              const receipt = await waitForRelayRuntimeStartupReceipt({
                path: lifecycleReceiptPath,
                nonce: lifecycleReceiptNonce,
              });
              if (receipt.host !== '127.0.0.1'
                || receipt.host !== baseUrlObject.hostname
                || receipt.port !== Number.parseInt(baseUrlObject.port, 10)
                || !receipt.readiness
                || receipt.readiness.homeServerIdentityId !== expectedPersonalHomeIdentity) {
                throw new Error('Personal Home lifecycle start did not produce a fresh matching startup receipt');
              }
            }
          };

          // A launchd start that bootstraps the plist would stop an already running job.
          const launchdDomain = refreshGenericDefinition && parsed.action === 'start'
            && (backend === 'launchd-user' || backend === 'launchd-system')
            ? resolveLaunchdServiceDomain(backend === 'launchd-system' ? 'system' : 'user', process.getuid?.() ?? null)
            : null;
          const launchdStatus = launchdDomain ? runLocalText('launchctl', ['print', `${launchdDomain}/${serviceName}`]) : null;
          if (alreadyRunningPersonalHome || (launchdStatus?.status === 0
            && readLaunchdLoadedStatus({ output: launchdStatus.stdout }).state === 'loaded')) {
            parsed.signal?.throwIfAborted();
            await ensureLocalRelayHealthy(Date.now());
            return;
          }
          if (requiresFreshPersonalHomeReceipt) await rm(lifecycleReceiptPath, { force: true });

          const serverBinaryName = process.platform === 'win32' ? 'happier-server.exe' : 'happier-server';
          const definition = buildServiceDefinition({
            backend,
            homeDir: homedir(),
            spec: buildRelayRuntimeServiceSpec({
              label: serviceName,
              installRoot: defaults.installRoot,
              serverBinaryPath: join(defaults.installRoot, 'bin', serverBinaryName),
              env: requiresFreshPersonalHomeReceipt ? {
                ...lifecycleEnv,
                // Managed installation owns SQLite migrations and forward recovery. A normal
                // start or restart of the installed Home only needs a fresh startup receipt.
                HAPPIER_SQLITE_AUTO_MIGRATE: '0',
                ...(closeSignup ? {
                  [PERSONAL_HOME_UPDATER_FORWARD_RECOVERY_CAPABILITY_ENV]: PERSONAL_HOME_UPDATER_FORWARD_RECOVERY_CAPABILITY,
                } : {}),
                HAPPIER_SERVER_STARTUP_RECEIPT_PATH: lifecycleReceiptPath,
                HAPPIER_SERVER_STARTUP_RECEIPT_NONCE: lifecycleReceiptNonce,
              } : refreshGenericDefinition ? {
                ...lifecycleEnv,
                [PERSONAL_HOME_UPDATER_FORWARD_RECOVERY_CAPABILITY_ENV]: PERSONAL_HOME_UPDATER_FORWARD_RECOVERY_CAPABILITY,
              } : {},
              stdoutPath: join(defaults.logDir, 'server.out.log'),
              stderrPath: join(defaults.logDir, 'server.err.log'),
            }),
          });
          const plan = planServiceAction({
            backend,
            action: parsed.action,
            label: serviceName,
            ...(requiresFreshPersonalHomeReceipt || refreshGenericDefinition ? { definition } : { definitionPath: definition.path }),
            taskName: `Happier\\${serviceName}`,
            persistent: parsed.action === 'activate' || parsed.action === 'quarantine',
          });
          if (closeSignup) {
            // Stop the bootstrap process before persisting closure. If activation fails, no
            // rollback restarts the previous signup policy.
            if (runCommands) {
              await applyServicePlan(planServiceAction({
                backend,
                action: 'stop',
                label: serviceName,
                definitionPath: definition.path,
                taskName: `Happier\\${serviceName}`,
                persistent: false,
              }), { runCommands, signal: parsed.signal });
              assertLocalServiceStopped(backend, serviceName);
            }
            await writeOwnerOnlyTextFile(lifecycleEnvPath, lifecycleEnvText);
          }
          const serviceStartTime = Date.now();
          await applyServicePlan(plan, { runCommands, signal: parsed.signal });
          await ensureLocalRelayHealthy(serviceStartTime);
          if (parsed.action === 'stop') assertLocalServiceStopped(backend, serviceName);
          if (parsed.action === 'activate' || parsed.action === 'quarantine') {
            const state = resolveLocalServiceState({ backend, label: serviceName });
            const service = projectLocalServiceState(state);
            const terminalState = classifyLocalServiceTerminalState(state);
            const postconditionMet = parsed.action === 'activate'
              ? service.enabled === true && terminalState === 'active'
              : terminalState === 'deregistered'
                || (terminalState === 'registered-inactive' && service.enabled === false);
            if (!postconditionMet) {
              throw new Error(
                `Failed to ${parsed.action} the Home: service authority is enabled=${String(service.enabled)}, active=${String(service.active)}.`,
              );
            }
          }
        };
        // External Personal Home lifecycle mutations enter the incumbent Home operation lock;
        // a caller that already holds it in this process proceeds under it (lock-owner
        // reentrancy) instead of deadlocking against its own operation.
        if (personalHomeLayout) {
          await withPersonalHomeOperationLock(personalHomeLayout.dataDir, 'lifecycle', runLocalLifecycle);
          return;
        }
        await runLocalLifecycle();
        return;
      }
      if (parsed.action === 'activate' || parsed.action === 'quarantine') {
        throw new Error(`The Home’s ${parsed.action} must run through the Happier CLI installed on that computer.`);
      }
      if (parsed.action === 'uninstall') {
        await uninstallRemote({ parsed, ssh: parsed.target.ssh });
        return;
      }
      const { knownHostsMode, defaults, backend, serviceName } = await resolveRemoteService({
        parsed, ssh: parsed.target.ssh,
      });
      const result = await deps.runRemoteText({
        ssh: parsed.target.ssh,
        knownHostsMode,
        remoteCommand: buildRemoteControlCommand({
          backend,
          serviceName,
          action: parsed.action,
        }),
      });
      if (result.status !== 0) {
        throw new Error(result.stderr.trim() || `Failed to ${parsed.action} the Home.`);
      }
      if (parsed.action === 'start' || parsed.action === 'restart') {
        const status = await readRemoteStatus({ parsed, ssh: parsed.target.ssh });
        await assertRemoteRelayRuntimeHealthy({
          deps,
          ssh: parsed.target.ssh,
          knownHostsMode,
          backend,
          relayUrl: status.baseUrl,
          healthPath: defaults.healthPath,
          stderrPath: `${defaults.logDir}/server.err.log`,
        });
      } else if (parsed.action === 'stop') {
        const status = await readRemoteStatus({ parsed, ssh: parsed.target.ssh });
        if (status.service.active !== false) {
          throw new RelayHostLifecyclePostconditionError({
            action: 'stop',
            service: status.service,
            terminalState: status.service.active === true ? 'active' : 'indeterminate',
          });
        }
      }
    },
  } satisfies RelayHostEngine;
  return engine;
}
