import { FirstPartyPayloadDiskSpaceError, wrapFirstPartyReleaseSourceError } from './prepareFirstPartyComponentPayloadFromGitHubRelease.js';
import type { PublicReleaseRingId } from '@happier-dev/release-runtime/releaseRings';
import { createReadStream, existsSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { chmod, copyFile, lstat, mkdir, mkdtemp, readFile, readlink, readdir, realpath, rename, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { createConnection } from 'node:net';
import { spawnBackgroundSync } from '../process/spawnBackgroundSync.js';
import { readDatabaseUpgradeOutput } from './databaseUpgradeProgress.js';
import { runCommandStreaming } from '../process/runCommandStreaming.js';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, join, posix as posixPath, win32 as win32Path } from 'node:path';

import {
    applyServicePlan,
    buildServiceDefinition,
    planServiceAction,
    preflightServiceInstallAssets,
    resolveServiceBackend,
    writeOwnerOnlyTextFile,
    type ServiceBackend,
    type ServiceSpec,
} from '../service/index.js';

import { checkRelayRuntimeHealth, resolveLocalRelayRuntimeDefaults, resolveRelayRuntimeDefaults } from './relayRuntime.js';
import { publishRuntimeFile } from './publishRuntimeFile.js';
import { removeRuntimePayloadPath } from './copyRuntimePayloadTree.js';
import { toRuntimeFsPath } from './runtimeFsPath.js';
import { reportTempDirCleanupFailure } from '../tempDirs/createHappierTempDir.js';
import {
    mergeSelfHostServerEnvText,
    parseEnvText,
    renderSelfHostServerEnvText,
    resolveSelfHostServerMigrationPlan,
    resolveConfiguredSelfHostBaseUrl,
} from './selfHostServerEnv.js';
import {
    relocateServerRuntimeArtifactClosure,
    resolveServerRuntimePayloadRootFromBinaryPath,
} from './serverRuntimeArtifactLayout.js';
import { copyDirectoryTreePreservingSymlinks } from './copyDirectoryTreePreservingSymlinks.js';
import { resolveNonCollidingRelayPort } from './resolveNonCollidingRelayPort.js';
import { compareSemVer } from '@happier-dev/protocol/updates/semverComparison';
import { compareVersions } from '../update/compareVersions.js';
import { computeUiDeploymentDigest, resolveUiDeploymentIdentity } from './uiDeploymentIdentity.js';
import { isPidPresent } from '../process/processLiveness.js';
import {
    assertPersonalHomeEnvironmentKeys,
    createPersonalHomeRuntimeSpec,
    parsePersonalHomeRuntimePurpose,
    resolvePersistedManagedRelayPurpose,
    renderPersonalHomeRuntimeEnv,
    type ManagedRelayPurpose,
} from './personalHome/personalHomeRuntimeSpec.js';
import { withPersonalHomeOperationAdmission } from './personalHome/operationAdmission.js';
import { assertPersonalHomeServerArtifactCapability } from './personalHome/artifactContract.js';
import { readPersonalHomeIdentityValueFromSqlite, validateCanonicalPersonalHomeLayout } from './personalHome/productionAdapters.js';
import { resolvePersonalHomeRuntimeLayout } from './personalHome/layout.js';
import type { PersonalHomeRuntimeLayout } from './personalHome/layout.js';
import type { PersonalHomeRestorePoint } from './personalHome/restorePoint.js';
import { inspectPersonalHomeRestoreRecovery, type PersonalHomeRestoreHooks } from './personalHome/restore.js';
import { syncPersonalHomeParentDirectory, syncPersonalHomeTree } from './personalHome/durableFile.js';
import { parsePersonalHomeAuthenticatedReadiness, type PersonalHomeAuthenticatedReadiness } from './personalHome/readiness.js';
import {
    readPersonalHomeUpdateRecoveryRecord,
    readPreviousPersonalHomeVersion,
    removePersonalHomeUpdateRecoveryRecord,
    resolvePersonalHomeUpdateRecoveryReferences,
    writePersonalHomeUpdateRecoveryRecord,
    type PersonalHomeUpdateCandidateState,
    type PreviousPersonalHomeVersion,
    type PersonalHomeUpdateRecoveryRecordV1,
} from './personalHome/updateRecovery.js';
import { readEffectivePersonalHomeSignupPolicy } from './personalHomeSignupPolicy.js';
import { withFirstPartyPayloadMutationLock } from './withFirstPartyPayloadMutationLock.js';
import { expandHomeDirPath } from '../path/expandHomeDirPath.js';
import { resolveManagedServerLightPathEnvValue, resolveSqliteDatabaseFilePath } from './personalHome/pathResolvers.js';
import { acquirePgliteDirLock } from './pgliteDirectoryLock.js';
import { readPgliteFormat, recoverPgliteFormatPublication } from './pgliteFormatPublication.js';
import {
    PERSONAL_HOME_UPDATER_FORWARD_RECOVERY_CAPABILITY,
    PERSONAL_HOME_UPDATER_FORWARD_RECOVERY_CAPABILITY_ENV,
    RELAY_RUNTIME_IRREVERSIBLE_MIGRATIONS,
} from './serverRuntimeContract.js';

export {
    PERSONAL_HOME_UPDATER_FORWARD_RECOVERY_CAPABILITY,
    PERSONAL_HOME_UPDATER_FORWARD_RECOVERY_CAPABILITY_ENV,
    RELAY_RUNTIME_IRREVERSIBLE_MIGRATIONS,
} from './serverRuntimeContract.js';

const RELAY_RUNTIME_MANAGED_ROOT_ENTRIES = Object.freeze([
    'bin',
    'ui-web',
] as const);
const RELAY_RUNTIME_INSTALL_STAGING_PREFIX = '.relay-runtime-payload-';
const DEFAULT_RELAY_RUNTIME_INSTALL_HEALTHCHECK_TIMEOUT_MS = 120_000;
const MAX_RELAY_RUNTIME_INSTALL_HEALTHCHECK_TIMEOUT_MS = 600_000;
const RELAY_RUNTIME_STARTUP_RECEIPT_WAIT_MS = 10_000;
const RELAY_RUNTIME_STARTUP_RECEIPT_POLL_MS = 100;
const SERVER_STARTUP_RECEIPT_PATH_ENV = 'HAPPIER_SERVER_STARTUP_RECEIPT_PATH';
const SERVER_STARTUP_RECEIPT_NONCE_ENV = 'HAPPIER_SERVER_STARTUP_RECEIPT_NONCE';
const MANAGED_RELAY_PURPOSE_ENV = 'HAPPIER_MANAGED_RELAY_PURPOSE';
const MIGRATION_NOT_APPLIED_EXIT_CODE = 3;

type MigrationAppliedCheckRunner = (params: Readonly<{
    command: string;
    args: readonly string[];
    cwd: string;
    env: Record<string, string>;
}>) => Promise<Readonly<{
    error?: Error;
    status: number | null;
    signal: NodeJS.Signals | null;
    stderr?: string;
}>>;

export type RelayRuntimeInstallRollbackFailure = Readonly<{
    phase: 'candidate_stop' | 'irreversible_boundary' | 'runtime_restore' | 'personal_home_restore' | 'service_restore' | 'install_root_restore' | 'artifact_disposal';
    error: unknown;
}>;

function readInstallFailureCause(error: unknown): string {
    const message = (error instanceof Error ? error.message : String(error ?? '')).trim();
    return message.replace(/^\[relay-runtime\]\s*/u, '').replace(/[.\s]+$/u, '') || 'unknown error';
}

export class RelayRuntimeSettingsMissingError extends Error {
    readonly code = 'RELAY_RUNTIME_SETTINGS_MISSING' as const;

    constructor(readonly envPath: string) {
        super(`This Home's settings file was not found at ${envPath}. Nothing was changed. Copy the Home's own server.env there and run the update again.`);
        this.name = 'RelayRuntimeSettingsMissingError';
    }
}

export class RelayRuntimeInstallRollbackIncompleteError extends Error {
    readonly code = 'RELAY_RUNTIME_INSTALL_ROLLBACK_INCOMPLETE' as const;

    constructor(
        readonly originalError: unknown,
        readonly rollbackFailures: readonly RelayRuntimeInstallRollbackFailure[],
        readonly recoveryArtifacts: Readonly<{
            runtimeBackupRoot?: string;
            personalHomeRestorePointPath?: string;
            personalHomeRestoreRollbackPaths?: readonly string[];
        }>,
    ) {
        super([
            `The update stopped: ${readInstallFailureCause(originalError)}.`,
            ...(rollbackFailures.length > 0
                ? [`The previous version could not be put back: ${rollbackFailures.map((failure) => readInstallFailureCause(failure.error)).join('; ')}.`]
                : []),
            'Recovery files were kept.',
        ].join(' '), {
            cause: new AggregateError(
                [originalError, ...rollbackFailures.map((failure) => failure.error)],
                'Relay runtime install and rollback failures',
            ),
        });
        this.name = 'RelayRuntimeInstallRollbackIncompleteError';
    }
}

type RelayRuntimeInstallRootMigration = Readonly<{
    platform: NodeJS.Platform;
    backend: ServiceBackend;
    homeDir: string;
    migratedInstallRoot: string;
    originalInstallRoot: string;
    runServiceCommands: boolean;
    serverBinaryName: string;
    serviceName: string;
    shimPath: string;
    stdoutPath: string;
    stderrPath: string;
}>;

type RelayRuntimeInstallRootMigrationSource = Readonly<{
    kind: 'owned-current-lane' | 'legacy-unsuffixed';
    sourceInstallRoot: string;
}>;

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

function normalizeComparablePathKey(value: string | null | undefined): string | null {
    const trimmed = String(value ?? '').trim().replace(/[\\/]+$/, '');
    return trimmed || null;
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

function parseServiceDefinitionWorkingDirectory(params: Readonly<{
    backend: 'systemd-user' | 'systemd-system' | 'launchd-user' | 'launchd-system';
    definitionText: string;
}>): string | null {
    if (params.backend === 'systemd-user' || params.backend === 'systemd-system') {
        return parseSystemdUnitWorkingDirectory(params.definitionText);
    }
    if (params.backend === 'launchd-user' || params.backend === 'launchd-system') {
        return parseLaunchdPlistWorkingDirectory(params.definitionText);
    }
    return null;
}

function relayRuntimeStateMatchesRequestedLane(params: Readonly<{
    state: Record<string, unknown>;
    channel: Extract<PublicReleaseRingId, 'preview' | 'publicdev'>;
    mode: 'user' | 'system';
}>): boolean {
    const stateChannel = String(params.state.channel ?? '').trim();
    const stateMode = String(params.state.mode ?? '').trim();
    const channelMatches = stateChannel === params.channel
        || (params.channel === 'publicdev' && stateChannel === 'dev');
    const modeMatches = !stateMode || stateMode === params.mode;
    return channelMatches && modeMatches;
}

export async function shouldMigrateLegacyUnsuffixedRelayRuntimeInstallRoot(params: Readonly<{
    platform: NodeJS.Platform;
    mode: 'user' | 'system';
    channel: PublicReleaseRingId;
    homeDir: string;
}>): Promise<boolean> {
    if (params.mode !== 'user') return false;
    // Only the two historical non-stable rings used the unsuffixed install root.
    if (params.channel !== 'preview' && params.channel !== 'publicdev') return false;

    const defaults = resolveRelayRuntimeDefaults({
        platform: params.platform,
        mode: params.mode,
        channel: params.channel,
        homeDir: params.homeDir,
    });
    if (existsSync(defaults.installRoot)) return false;

    const legacyDefaults = resolveRelayRuntimeDefaults({
        platform: params.platform,
        mode: params.mode,
        channel: 'stable',
        homeDir: params.homeDir,
    });
    if (!existsSync(legacyDefaults.installRoot)) return false;

    const legacyStatePath = join(legacyDefaults.installRoot, 'self-host-state.json');
    if (!existsSync(legacyStatePath)) return true;

    const legacyStateText = await readFile(legacyStatePath, 'utf8').catch(() => '');
    const legacyState = tryParseJsonObject(legacyStateText);
    return Boolean(legacyState && relayRuntimeStateMatchesRequestedLane({
        state: legacyState,
        channel: params.channel,
        mode: params.mode,
    }));
}

async function resolveOwnedCurrentLaneRelayRuntimeInstallRootMigrationSource(params: Readonly<{
    platform: NodeJS.Platform;
    mode: 'user' | 'system';
    channel: PublicReleaseRingId;
    homeDir: string;
}>): Promise<string | null> {
    if (params.mode !== 'user' || params.channel === 'stable') return null;

    const defaults = resolveRelayRuntimeDefaults(params);
    if (existsSync(defaults.installRoot)) return null;

    const backend: ServiceBackend = resolveServiceBackend({
        platform: params.platform,
        mode: params.mode,
    });
    if (backend !== 'systemd-user' && backend !== 'launchd-user') return null;

    const serverBinaryName = params.platform === 'win32' ? 'happier-server.exe' : 'happier-server';
    const serviceDefinition = buildServiceDefinition({
        backend,
        homeDir: params.homeDir,
        spec: buildRelayRuntimeServiceSpec({
            serviceName: defaults.serviceName,
            installRoot: defaults.installRoot,
            serverBinaryPath: join(defaults.installRoot, 'bin', serverBinaryName),
            env: {},
            stdoutPath: join(defaults.logDir, 'server.out.log'),
            stderrPath: join(defaults.logDir, 'server.err.log'),
        }),
    });
    if (!existsSync(serviceDefinition.path)) return null;

    const definitionText = await readFile(serviceDefinition.path, 'utf8').catch(() => '');
    const ownedInstallRoot = definitionText.trim()
        ? normalizeComparablePathKey(parseServiceDefinitionWorkingDirectory({ backend, definitionText }))
        : null;
    const canonicalInstallRoot = normalizeComparablePathKey(defaults.installRoot);
    if (!ownedInstallRoot || !canonicalInstallRoot || ownedInstallRoot === canonicalInstallRoot) return null;
    return existsSync(ownedInstallRoot) ? ownedInstallRoot : null;
}

export async function resolveRelayRuntimeInstallRootMigrationSource(params: Readonly<{
    platform: NodeJS.Platform;
    mode: 'user' | 'system';
    channel: PublicReleaseRingId;
    homeDir: string;
}>): Promise<RelayRuntimeInstallRootMigrationSource | null> {
    const ownedInstallRoot = await resolveOwnedCurrentLaneRelayRuntimeInstallRootMigrationSource(params);
    if (ownedInstallRoot) {
        return { kind: 'owned-current-lane', sourceInstallRoot: ownedInstallRoot };
    }
    if (!(await shouldMigrateLegacyUnsuffixedRelayRuntimeInstallRoot(params))) return null;
    return {
        kind: 'legacy-unsuffixed',
        sourceInstallRoot: resolveRelayRuntimeDefaults({ ...params, channel: 'stable' }).installRoot,
    };
}

export function resolveRelayRuntimeIncumbentPaths(
    defaults: ReturnType<typeof resolveRelayRuntimeDefaults>,
    migration: RelayRuntimeInstallRootMigrationSource | null,
): ReturnType<typeof resolveRelayRuntimeDefaults> {
    if (!migration) return defaults;
    const installRoot = migration.sourceInstallRoot;
    return {
        ...defaults,
        installRoot,
        configDir: join(installRoot, 'config'),
        dataDir: join(installRoot, 'data'),
        logDir: join(installRoot, 'logs'),
    };
}

function rebaseMovedRelayStoragePath(path: string, from: string, to: string, platform: NodeJS.Platform): string {
    const paths = platform === 'win32' ? win32Path : posixPath;
    if (!paths.isAbsolute(path)) return path;
    const relative = paths.relative(from, path);
    if (paths.isAbsolute(relative) || relative === '..' || relative.startsWith(`..${paths.sep}`)) return path;
    return paths.join(to, relative);
}

function rebaseRelaySqliteDatabaseUrl(databaseUrl: string | undefined, platform: NodeJS.Platform,
    rebase: (path: string) => string): string | undefined {
    if (!databaseUrl?.startsWith('file:')) return undefined;
    const sqlitePath = resolveSqliteDatabaseFilePath(databaseUrl, platform);
    const rebasedPath = rebase(sqlitePath);
    return rebasedPath === sqlitePath ? undefined : `file:${rebasedPath}${databaseUrl.match(/\?.*$/u)?.[0] ?? ''}`;
}

function resolveInterruptedRelayStorageSourceRoot(params: Readonly<{
    platform: NodeJS.Platform;
    mode: 'user' | 'system';
    channel: PublicReleaseRingId;
    homeDir: string;
    installRoot: string;
    state: Record<string, unknown> | null;
    savedDataDir: string;
}>): string | undefined {
    if (params.mode !== 'user' || (params.channel !== 'preview' && params.channel !== 'publicdev')) return undefined;
    const sourceRoot = resolveRelayRuntimeDefaults({ ...params, channel: 'stable' }).installRoot;
    const movedDataDir = rebaseMovedRelayStoragePath(params.savedDataDir, sourceRoot, params.installRoot, params.platform);
    // The released state can move with the directory before its configured paths are rewritten.
    // Confirm lane ownership and the moved data before taking a lease or rebasing settings.
    if (params.state && relayRuntimeStateMatchesRequestedLane({ state: params.state, channel: params.channel, mode: params.mode })
        && movedDataDir !== params.savedDataDir && existsSync(movedDataDir)) return sourceRoot;
    return undefined;
}

export async function resolvePersonalHomeRuntimeLayoutForInstallRoot(params: Readonly<{
    platform: NodeJS.Platform;
    mode: 'user' | 'system';
    channel: PublicReleaseRingId;
    homeDir: string;
    installRoot: string;
}>): Promise<PersonalHomeRuntimeLayout> {
    const defaults = resolveRelayRuntimeDefaults(params);
    const configDir = params.mode === 'user' ? join(params.installRoot, 'config') : defaults.configDir;
    const logsDir = params.mode === 'user' ? join(params.installRoot, 'logs') : defaults.logDir;
    const envPath = join(configDir, 'server.env');
    const readOptional = async (path: string) => await readFile(path, 'utf8').catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return '';
        throw error;
    });
    const persistedEnv = parseEnvText(await readOptional(envPath));
    const savedDataDir = resolveManagedServerLightPathEnvValue(
        persistedEnv, 'HAPPIER_SERVER_LIGHT_DATA_DIR', 'HAPPY_SERVER_LIGHT_DATA_DIR',
    ).trim();
    if (params.platform !== 'win32' && params.mode === 'user' && savedDataDir
        && (params.channel === 'preview' || params.channel === 'publicdev')) {
        const sourceRoot = resolveInterruptedRelayStorageSourceRoot({
            ...params,
            savedDataDir,
            state: tryParseJsonObject(await readOptional(join(params.installRoot, 'self-host-state.json'))),
        });
        if (sourceRoot) {
            const rebase = (path: string) => rebaseMovedRelayStoragePath(path, sourceRoot, params.installRoot, params.platform);
            persistedEnv.HAPPIER_SERVER_LIGHT_DATA_DIR = rebase(savedDataDir);
            const filesDir = resolveManagedServerLightPathEnvValue(
                persistedEnv, 'HAPPIER_SERVER_LIGHT_FILES_DIR', 'HAPPY_SERVER_LIGHT_FILES_DIR',
            ).trim();
            if (filesDir) persistedEnv.HAPPIER_SERVER_LIGHT_FILES_DIR = rebase(filesDir);
            const databaseUrl = rebaseRelaySqliteDatabaseUrl(persistedEnv.DATABASE_URL, params.platform, rebase);
            if (databaseUrl) persistedEnv.DATABASE_URL = databaseUrl;
        }
    }
    return resolvePersonalHomeRuntimeLayout({
        env: {
            ...persistedEnv,
            HAPPIER_SELF_HOST_INSTALL_ROOT: params.installRoot,
            HAPPIER_SELF_HOST_CONFIG_DIR: configDir,
            HAPPIER_SELF_HOST_LOG_DIR: logsDir,
            ...(
                persistedEnv.HAPPIER_SERVER_LIGHT_DATA_DIR || persistedEnv.HAPPY_SERVER_LIGHT_DATA_DIR
                    ? {}
                    : { HAPPIER_SERVER_LIGHT_DATA_DIR: params.mode === 'user' ? join(params.installRoot, 'data') : defaults.dataDir }
            ),
        },
        homeDir: params.homeDir,
        platform: params.platform,
        mode: params.mode,
        channel: params.channel,
    });
}

async function migrateOwnedCurrentLaneRelayRuntimeInstallRootIfNeeded(params: Readonly<{
    platform: NodeJS.Platform;
    mode: 'user' | 'system';
    channel: PublicReleaseRingId;
    homeDir: string;
    runServiceCommands: boolean;
    sourceInstallRoot?: string;
    assertPersonalHomeStopped?: () => Promise<void>;
}>): Promise<RelayRuntimeInstallRootMigration | null> {
    const defaults = resolveRelayRuntimeDefaults({
        platform: params.platform,
        mode: params.mode,
        channel: params.channel,
        homeDir: params.homeDir,
    });
    if (existsSync(defaults.installRoot)) return null;
    const ownedInstallRootKey = normalizeComparablePathKey(
        params.sourceInstallRoot
        ?? await resolveOwnedCurrentLaneRelayRuntimeInstallRootMigrationSource(params),
    );
    if (!ownedInstallRootKey || !existsSync(ownedInstallRootKey)) return null;
    const backend = resolveServiceBackend({ platform: params.platform, mode: params.mode });
    if (backend !== 'systemd-user' && backend !== 'launchd-user') return null;
    const serverBinaryName = params.platform === 'win32' ? 'happier-server.exe' : 'happier-server';
    const stdoutPath = join(ownedInstallRootKey, 'logs', 'server.out.log');
    const stderrPath = join(ownedInstallRootKey, 'logs', 'server.err.log');
    if (params.runServiceCommands) {
        const stopSpec = buildRelayRuntimeServiceSpec({
            serviceName: defaults.serviceName,
            installRoot: ownedInstallRootKey,
            serverBinaryPath: join(ownedInstallRootKey, 'bin', serverBinaryName),
            env: {},
            stdoutPath,
            stderrPath,
        });
        const stopDefinition = buildServiceDefinition({ backend, homeDir: params.homeDir, spec: stopSpec });
        const stopPlan = planServiceAction({
            backend,
            action: 'stop',
            label: stopSpec.label,
            definitionPath: stopDefinition.path,
            persistent: true,
        });
        await applyServicePlan(stopPlan, { runCommands: true }).catch(() => undefined);
    }
    await params.assertPersonalHomeStopped?.();

    await mkdir(dirname(defaults.installRoot), { recursive: true });
    await rename(ownedInstallRootKey, defaults.installRoot);

    return {
        platform: params.platform,
        backend,
        homeDir: params.homeDir,
        migratedInstallRoot: defaults.installRoot,
        originalInstallRoot: ownedInstallRootKey,
        runServiceCommands: params.runServiceCommands,
        serverBinaryName,
        serviceName: defaults.serviceName,
        shimPath: join(defaults.binDir, serverBinaryName),
        stdoutPath,
        stderrPath,
    };
}

async function migrateLegacyUnsuffixedRelayRuntimeInstallRootIfNeeded(params: Readonly<{
    platform: NodeJS.Platform;
    mode: 'user' | 'system';
    channel: PublicReleaseRingId;
    homeDir: string;
    runServiceCommands: boolean;
    sourceInstallRoot?: string;
    assertPersonalHomeStopped?: () => Promise<void>;
}>): Promise<RelayRuntimeInstallRootMigration | null> {
    const defaults = resolveRelayRuntimeDefaults({
        platform: params.platform,
        mode: params.mode,
        channel: params.channel,
        homeDir: params.homeDir,
    });
    if (existsSync(defaults.installRoot)) return null;

    const legacyDefaults = resolveRelayRuntimeDefaults({
        platform: params.platform,
        mode: params.mode,
        channel: 'stable',
        homeDir: params.homeDir,
    });
    const sourceInstallRoot = normalizeComparablePathKey(params.sourceInstallRoot ?? legacyDefaults.installRoot);
    if (!sourceInstallRoot || !existsSync(sourceInstallRoot)) return null;

    if (params.runServiceCommands) {
        const backend: ServiceBackend = resolveServiceBackend({
            platform: params.platform,
            mode: params.mode,
        });
        const serverBinaryPath = join(
            legacyDefaults.installRoot,
            'bin',
            params.platform === 'win32' ? 'happier-server.exe' : 'happier-server',
        );
        const stdoutPath = join(legacyDefaults.logDir, 'server.out.log');
        const stderrPath = join(legacyDefaults.logDir, 'server.err.log');

        const serviceNamesToStop = new Set([legacyDefaults.serviceName, defaults.serviceName]);
        for (const serviceName of serviceNamesToStop) {
            const spec = buildRelayRuntimeServiceSpec({
                serviceName,
                installRoot: legacyDefaults.installRoot,
                serverBinaryPath,
                env: {},
                stdoutPath,
                stderrPath,
            });
            const definition = buildServiceDefinition({
                backend,
                homeDir: params.homeDir,
                spec,
            });
            const stopPlan = planServiceAction({
                backend,
                action: 'stop',
                label: spec.label,
                definitionPath: definition.path,
                persistent: true,
            });
            await applyServicePlan(stopPlan, { runCommands: true }).catch(() => undefined);
        }
    }
    await params.assertPersonalHomeStopped?.();

    await mkdir(dirname(defaults.installRoot), { recursive: true });
    await rename(sourceInstallRoot, defaults.installRoot);
    if (params.runServiceCommands) {
        const backend: ServiceBackend = resolveServiceBackend({
            platform: params.platform,
            mode: params.mode,
        });
        const serverBinaryPath = join(
            legacyDefaults.installRoot,
            'bin',
            params.platform === 'win32' ? 'happier-server.exe' : 'happier-server',
        );
        const legacyServiceSpec = buildRelayRuntimeServiceSpec({
            serviceName: legacyDefaults.serviceName,
            installRoot: legacyDefaults.installRoot,
            serverBinaryPath,
            env: {},
            stdoutPath: join(legacyDefaults.logDir, 'server.out.log'),
            stderrPath: join(legacyDefaults.logDir, 'server.err.log'),
        });
        const legacyServiceDefinition = buildServiceDefinition({
            backend,
            homeDir: params.homeDir,
            spec: legacyServiceSpec,
        });
        const uninstallLegacyPlan = planServiceAction({
            backend,
            action: 'uninstall',
            label: legacyServiceSpec.label,
            definitionPath: legacyServiceDefinition.path,
            persistent: true,
        });
        await applyServicePlan(uninstallLegacyPlan, { runCommands: true }).catch(() => undefined);
        await rm(legacyServiceDefinition.path, { force: true }).catch(() => undefined);
    }
    const serverBinaryName = params.platform === 'win32' ? 'happier-server.exe' : 'happier-server';
    return {
        platform: params.platform,
        backend: resolveServiceBackend({
            platform: params.platform,
            mode: params.mode,
        }),
        homeDir: params.homeDir,
        migratedInstallRoot: defaults.installRoot,
        originalInstallRoot: sourceInstallRoot,
        runServiceCommands: params.runServiceCommands !== false,
        serverBinaryName,
        serviceName: legacyDefaults.serviceName,
        shimPath: join(defaults.binDir, serverBinaryName),
        stdoutPath: join(legacyDefaults.logDir, 'server.out.log'),
        stderrPath: join(legacyDefaults.logDir, 'server.err.log'),
    };
}

async function rollbackRelayRuntimeInstallRootMigration(migration: RelayRuntimeInstallRootMigration): Promise<void> {
    if (!existsSync(migration.migratedInstallRoot)) return;
    if (existsSync(migration.originalInstallRoot)) return;

    await mkdir(dirname(migration.originalInstallRoot), { recursive: true });
    await rename(migration.migratedInstallRoot, migration.originalInstallRoot);

    const restoredServerBinaryPath = join(migration.originalInstallRoot, 'bin', migration.serverBinaryName);
    if (!existsSync(restoredServerBinaryPath)) return;

    const envPath = join(migration.originalInstallRoot, 'config', 'server.env');
    const restoredEnvText = await readFile(envPath, 'utf8').catch((cause: unknown) => {
        throw new Error(`Could not read the previous Home's settings at ${envPath}`, { cause });
    });

    await installBinaryShim({
        platform: migration.platform,
        sourcePath: restoredServerBinaryPath,
        destPath: migration.shimPath,
    });

    if (migration.runServiceCommands) {
        const restoreServiceSpec = buildRelayRuntimeServiceSpec({
            serviceName: migration.serviceName,
            installRoot: migration.originalInstallRoot,
            serverBinaryPath: restoredServerBinaryPath,
            env: parseEnvText(restoredEnvText),
            stdoutPath: migration.stdoutPath,
            stderrPath: migration.stderrPath,
        });
        const restoreServiceDefinition = buildServiceDefinition({
            backend: migration.backend,
            homeDir: migration.homeDir,
            spec: restoreServiceSpec,
        });
        const restoreServicePlan = planServiceAction({
            backend: migration.backend,
            action: 'install',
            label: restoreServiceSpec.label,
            definition: restoreServiceDefinition,
            persistent: true,
        });
        await applyServicePlan(restoreServicePlan, { runCommands: true });
    }
}

async function copyDirectoryContents(params: Readonly<{
    sourceDir: string;
    destDir: string;
    hardLinkFiles?: boolean;
}>): Promise<void> {
    // Some payload roots are symlinked (for example `current -> versions/x.y.z`).
    // The staging destination directory is created via `mkdtemp(...)` and already exists, so we must
    // dereference the root symlink and copy the resolved directory contents into the existing folder.
    const resolvedSourceDir = await realpath(params.sourceDir).catch(() => params.sourceDir);
    await copyDirectoryTreePreservingSymlinks({
        sourceDir: resolvedSourceDir,
        destinationDir: params.destDir,
        hardLinkFiles: params.hardLinkFiles,
        shouldSkipRelativePath: (relativePath) => relativePath.split(/[\\/]/u).some((segment) => segment.startsWith('._')),
    });
}

function assertRootIfRequired(params: Readonly<{ platform: NodeJS.Platform; mode: 'user' | 'system' }>): void {
    if (params.mode !== 'system') return;
    if (params.platform === 'win32') return;
    const uid = typeof process.getuid === 'function' ? process.getuid() : null;
    if (uid !== 0) {
        throw new Error('[relay-runtime] system install requires root privileges');
    }
}

async function writeJsonFile(path: string, value: unknown): Promise<void> {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

export async function waitForRelayRuntimeStartupReceipt(params: Readonly<{
    path: string;
    nonce: string;
}>): Promise<Readonly<{ nonce: string; pid: number; host: string; port: number; readiness: PersonalHomeAuthenticatedReadiness | null }>> {
    const deadline = Date.now() + RELAY_RUNTIME_STARTUP_RECEIPT_WAIT_MS;
    while (Date.now() <= deadline) {
        const receipt = await readFile(params.path, 'utf8')
            .then(tryParseJsonObject)
            .catch(() => null);
        const nonce = typeof receipt?.nonce === 'string' ? receipt.nonce : '';
        const pid = typeof receipt?.pid === 'number' && Number.isSafeInteger(receipt.pid)
            ? receipt.pid
            : 0;
        const rawHost = typeof receipt?.host === 'string' ? receipt.host.trim().toLowerCase() : '';
        const host = rawHost.startsWith('::ffff:') ? rawHost.slice('::ffff:'.length) : rawHost;
        const port = typeof receipt?.port === 'number' && Number.isInteger(receipt.port)
            ? receipt.port
            : 0;
        const readiness = parsePersonalHomeAuthenticatedReadiness(receipt?.personalHomeReadiness);
        if (nonce === params.nonce && pid > 0 && isPidPresent(pid) && host && port >= 1 && port <= 65535) {
            return { nonce, pid, host, port, readiness };
        }
        await new Promise<void>((resolve) => setTimeout(resolve, RELAY_RUNTIME_STARTUP_RECEIPT_POLL_MS));
    }
    throw new Error('[relay-runtime] relay runtime startup attestation did not arrive');
}

async function probePortOpen(params: Readonly<{ host: string; port: number; timeoutMs: number }>): Promise<boolean> {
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

async function fetchJson(params: Readonly<{ url: string; timeoutMs: number }>): Promise<{
    ok: boolean;
    status: number;
    body: unknown;
}> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), params.timeoutMs);
    try {
        const response = await fetch(params.url, {
            signal: controller.signal,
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

function resolveRelayRuntimeInstallHealthcheckTimeoutMs(env: NodeJS.ProcessEnv = process.env): number {
    const raw = String(
        env.HAPPIER_RELAY_RUNTIME_INSTALL_HEALTHCHECK_TIMEOUT_MS
        ?? env.HAPPIER_RELAY_HOST_LOCAL_HEALTHCHECK_TIMEOUT_MS
        ?? '',
    ).trim();
    if (!raw) return DEFAULT_RELAY_RUNTIME_INSTALL_HEALTHCHECK_TIMEOUT_MS;

    const parsed = Number.parseInt(raw, 10);
    if (!Number.isFinite(parsed) || parsed <= 0) {
        return DEFAULT_RELAY_RUNTIME_INSTALL_HEALTHCHECK_TIMEOUT_MS;
    }
    return Math.min(MAX_RELAY_RUNTIME_INSTALL_HEALTHCHECK_TIMEOUT_MS, Math.floor(parsed));
}

async function installBinaryShim(params: Readonly<{
    platform: NodeJS.Platform;
    sourcePath: string;
    destPath: string;
}>): Promise<void> {
    await publishRuntimeFile(params.destPath, async (path) => {
        if (params.platform === 'win32') {
            await copyFile(params.sourcePath, path);
        } else {
            await symlink(params.sourcePath, path).catch(async () => {
                await copyFile(params.sourcePath, path);
                await chmod(path, 0o755).catch(() => undefined);
            });
        }
    });
}

async function listRelayRuntimeManagedRootEntries(rootDir: string): Promise<string[]> {
    const result: string[] = [];
    for (const entryName of RELAY_RUNTIME_MANAGED_ROOT_ENTRIES) {
        if (await lstat(join(rootDir, entryName)).catch(() => null)) result.push(entryName);
    }
    return result;
}

async function computeRelayRuntimePayloadDigest(rootDir: string): Promise<string> {
    const digest = createHash('sha256');
    digest.update('happier:relay-runtime-payload:v1\0');

    const visit = async (relativeDirectory: string): Promise<void> => {
        const directoryPath = relativeDirectory ? join(rootDir, relativeDirectory) : rootDir;
        const entries = await readdir(directoryPath, { withFileTypes: true });
        entries.sort((left, right) => left.name < right.name ? -1 : left.name > right.name ? 1 : 0);
        for (const entry of entries) {
            const relativePath = relativeDirectory ? join(relativeDirectory, entry.name) : entry.name;
            const normalizedPath = relativePath.replaceAll('\\', '/');
            const entryPath = join(rootDir, relativePath);
            if (entry.isDirectory()) {
                digest.update(`dir\0${normalizedPath}\0`);
                await visit(relativePath);
                continue;
            }
            if (entry.isSymbolicLink()) {
                digest.update(`link\0${normalizedPath}\0${await readlink(entryPath)}\0`);
                continue;
            }
            if (!entry.isFile()) throw new Error(`[relay-runtime] unsupported managed payload entry (${entryPath})`);
            digest.update(`file\0${normalizedPath}\0`);
            for await (const chunk of createReadStream(entryPath)) digest.update(chunk);
            digest.update('\0');
        }
    };

    await visit('');
    return `sha256:${digest.digest('hex')}`;
}

async function copyNamedRootEntries(params: Readonly<{
    sourceDir: string;
    destDir: string;
    entryNames: readonly string[];
    linkWebAssets?: boolean;
}>): Promise<void> {
    await mkdir(params.destDir, { recursive: true });
    for (const entryName of params.entryNames) {
        const sourcePath = join(params.sourceDir, entryName);
        const destPath = join(params.destDir, entryName);
        await removeRuntimePayloadPath(destPath);

        const info = await lstat(sourcePath).catch(() => null);
        if (!info) continue;

        if (info.isDirectory()) {
            await copyDirectoryContents({
                sourceDir: sourcePath,
                destDir: destPath,
                hardLinkFiles: params.linkWebAssets && entryName === 'ui-web',
            });
            continue;
        }

        if (info.isSymbolicLink()) {
            const linkTarget = await readlink(sourcePath).catch(() => null);
            if (!linkTarget) continue;
            await mkdir(dirname(destPath), { recursive: true });
            const targetInfo = await stat(join(dirname(sourcePath), linkTarget)).catch(() => null);
            await symlink(linkTarget, destPath, process.platform === 'win32' && targetInfo?.isDirectory() ? 'junction' : 'file');
            continue;
        }

        if (info.isFile()) {
            await mkdir(dirname(destPath), { recursive: true });
            await copyFile(sourcePath, destPath);
        }
    }
}

async function clearNamedRootEntries(params: Readonly<{
  rootDir: string;
  entryNames: readonly string[];
}>): Promise<void> {
  for (const entryName of params.entryNames) {
    await removeRuntimePayloadPath(join(params.rootDir, entryName));
  }
}

/**
 * Remove only the executable payload from a relay install.
 *
 * The config and data roots intentionally live below installRoot for user-mode
 * relays, so uninstall must never recursively remove that root. The persistent
 * root allowlist is shared with install/update state handling above.
 */
export async function uninstallRelayRuntimePayloadLocal(params: Readonly<{
  installRoot: string;
  shimPath: string;
  statePath: string;
  logDir: string;
  retainedState?: Readonly<{
    channel?: string;
    mode?: string;
    purpose: ManagedRelayPurpose;
    retainedPersonalHomeVersion?: string;
  }>;
}>): Promise<void> {
  const entryNames = await listRelayRuntimeManagedRootEntries(params.installRoot);
  await clearNamedRootEntries({
    rootDir: params.installRoot,
    entryNames,
  });
  await removeRuntimePayloadPath(params.shimPath);
  if (params.retainedState) {
    await writeJsonFile(params.statePath, params.retainedState);
  } else {
    await rm(params.statePath, { force: true });
  }
  await rm(params.logDir, { recursive: true, force: true });
}

/** The install-root mutation lock excludes any other publisher of these private directories. */
async function reclaimRelayRuntimeInstallStaging(installRoot: string): Promise<void> {
    const entries = await readdir(toRuntimeFsPath(installRoot), { withFileTypes: true })
        .catch((error: NodeJS.ErrnoException) => {
            if (error.code === 'ENOENT') return [];
            throw error;
        });
    for (const entry of entries) {
        if (entry.isDirectory()
            && entry.name.startsWith(RELAY_RUNTIME_INSTALL_STAGING_PREFIX)
            && /^[a-zA-Z0-9]{6}$/u.test(entry.name.slice(RELAY_RUNTIME_INSTALL_STAGING_PREFIX.length))) {
            await removeRuntimePayloadPath(join(installRoot, entry.name)).catch(reportTempDirCleanupFailure);
        }
    }
}

async function installPersistentPayload(params: Readonly<{
    sourceDir: string;
    destDir: string;
    executablePath: string;
    linkWebAssets?: boolean;
    consumeSource?: boolean;
}>): Promise<void> {
    await mkdir(params.destDir, { recursive: true });
    if (params.consumeSource) {
        const stagingRoot = await mkdtemp(toRuntimeFsPath(join(params.destDir, RELAY_RUNTIME_INSTALL_STAGING_PREFIX)));
        try {
            const stagedPayload = join(stagingRoot, 'payload');
            try {
                await rename(toRuntimeFsPath(params.sourceDir), toRuntimeFsPath(stagedPayload));
            } catch (error) {
                if ((error as NodeJS.ErrnoException).code !== 'EXDEV') throw error;
                await copyNamedRootEntries({
                    sourceDir: params.sourceDir,
                    destDir: stagedPayload,
                    entryNames: await listRelayRuntimeManagedRootEntries(params.sourceDir),
                });
            }
            const stagedExecutable = join(stagedPayload, 'bin', basename(params.executablePath));
            if (!existsSync(toRuntimeFsPath(stagedExecutable))) {
                throw new Error(`[relay-runtime] failed to install server binary (${params.executablePath})`);
            }
            await chmod(toRuntimeFsPath(stagedExecutable), 0o755).catch(() => undefined);
            // The executable and its closure become visible only after the web assets are ready.
            const entries = await listRelayRuntimeManagedRootEntries(stagedPayload);
            for (const entry of entries.reverse()) {
                await rename(toRuntimeFsPath(join(stagedPayload, entry)), toRuntimeFsPath(join(params.destDir, entry)));
            }
        } finally {
            await removeRuntimePayloadPath(stagingRoot).catch(reportTempDirCleanupFailure);
        }
        return;
    }
    const existingEntryNames = await listRelayRuntimeManagedRootEntries(params.destDir);
    await clearNamedRootEntries({
        rootDir: params.destDir,
        entryNames: existingEntryNames,
    });
    const entryNames = await listRelayRuntimeManagedRootEntries(params.sourceDir);
    await copyNamedRootEntries({
        sourceDir: params.sourceDir,
        destDir: params.destDir,
        entryNames,
        linkWebAssets: params.linkWebAssets,
    });
    if (!existsSync(params.executablePath)) {
        throw new Error(`[relay-runtime] failed to install server binary (${params.executablePath})`);
    }
    await chmod(params.executablePath, 0o755).catch(() => undefined);
}

async function prepareRelayRuntimePayloadForInstall(params: Readonly<{
    serverBinaryPath: string;
    serverBinaryName: string;
    disposableServerPayload?: boolean;
    keepsInstalledVersion: boolean;
}>): Promise<Readonly<{
    payloadRoot: string;
    cleanupPath: string | null;
}>> {
    const payloadRoot = resolveServerRuntimePayloadRootFromBinaryPath(params.serverBinaryPath);
    const serverBinaryIsNestedUnderBin = dirname(params.serverBinaryPath) === join(payloadRoot, 'bin');
    if (serverBinaryIsNestedUnderBin) {
        return {
            payloadRoot,
            cleanupPath: null,
        };
    }

    if (params.disposableServerPayload) {
        await relocateServerRuntimeArtifactClosure({
            payloadRoot,
            platform: params.serverBinaryName.endsWith('.exe') ? 'win32' : process.platform,
        });
        // The release preparer owns cleanup of the private extraction directory.
        return { payloadRoot, cleanupPath: null };
    }

    const stagingRoot = await mkdtemp(join(tmpdir(), '.relay-runtime-payload-'));
    try {
        await copyDirectoryContents({
            sourceDir: payloadRoot,
            destDir: stagingRoot,
        });

        await relocateServerRuntimeArtifactClosure({
            payloadRoot: stagingRoot,
            platform: params.serverBinaryName.endsWith('.exe') ? 'win32' : process.platform,
        });
    } catch (error) {
        const failure = await wrapFirstPartyReleaseSourceError({
            error,
            writeDirectory: stagingRoot,
            keepsInstalledVersion: params.keepsInstalledVersion,
        });
        await rm(stagingRoot, { recursive: true, force: true }).catch(reportTempDirCleanupFailure);
        throw failure;
    }

    return {
        payloadRoot: stagingRoot,
        cleanupPath: stagingRoot,
    };
}

async function backupRelayRuntimeInstallState(params: Readonly<{
    installRoot: string;
    payloadDir: string;
    serverBinaryName: string;
    migrationsDir: string;
    envPath: string;
    statePath: string;
}>): Promise<Readonly<{
    backupRoot: string;
    payloadBackupDir: string | null;
    hasRestorableServerBinary: boolean;
    migrationsBackupDir: string | null;
    previousEnvText: string | null;
    previousStateText: string | null;
}>> {
    // The backup root is created beside the install root, which does not exist
    // yet on a Home's first install. Owning that precondition here keeps it true
    // for every caller-selected root (incumbent Personal Home or default lane).
    await mkdir(params.installRoot, { recursive: true });
    const backupRoot = await mkdtemp(join(dirname(params.installRoot), '.relay-runtime-backup-'));
    const payloadBackupDir = join(backupRoot, 'payload');
    const migrationsBackupDir = join(backupRoot, 'migrations');
    const existingEntryNames = await listRelayRuntimeManagedRootEntries(params.payloadDir);
    const hasPayloadEntries = existingEntryNames.length > 0;
    const hasRestorableServerBinary = existsSync(join(params.payloadDir, 'bin', params.serverBinaryName));
    const hasMigrations = existsSync(params.migrationsDir);
    if (hasPayloadEntries) {
        await copyNamedRootEntries({
            sourceDir: params.payloadDir,
            destDir: payloadBackupDir,
            entryNames: existingEntryNames,
        });
    }
    if (hasMigrations) {
        await copyDirectoryContents({
            sourceDir: params.migrationsDir,
            destDir: migrationsBackupDir,
        });
    }
    return {
        backupRoot,
        payloadBackupDir: hasPayloadEntries ? payloadBackupDir : null,
        hasRestorableServerBinary,
        migrationsBackupDir: hasMigrations ? migrationsBackupDir : null,
        previousEnvText: existsSync(params.envPath)
            ? await readFile(params.envPath, 'utf8').catch(() => null)
            : null,
        previousStateText: existsSync(params.statePath)
            ? await readFile(params.statePath, 'utf8').catch(() => null)
            : null,
    };
}

async function restoreRelayRuntimeInstallState(params: Readonly<{
    platform: NodeJS.Platform;
    payloadDir: string;
    shimPath: string;
    migrationsDir: string;
    envPath: string;
    statePath: string;
    payloadBackupDir: string | null;
    migrationsBackupDir: string | null;
    previousEnvText: string | null;
    previousStateText: string | null;
}>): Promise<void> {
    const currentEntryNames = await listRelayRuntimeManagedRootEntries(params.payloadDir);
    await clearNamedRootEntries({
        rootDir: params.payloadDir,
        entryNames: currentEntryNames,
    });
    if (params.payloadBackupDir) {
        const backupEntryNames = await listRelayRuntimeManagedRootEntries(params.payloadBackupDir);
        await copyNamedRootEntries({
            sourceDir: params.payloadBackupDir,
            destDir: params.payloadDir,
            entryNames: backupEntryNames,
        });
    }
    await rm(params.shimPath, { force: true });
    if (params.payloadBackupDir) {
        const serverBinaryName = params.platform === 'win32' ? 'happier-server.exe' : 'happier-server';
        const sourcePath = join(params.payloadDir, 'bin', serverBinaryName);
        if (existsSync(sourcePath)) {
            await installBinaryShim({
                platform: params.platform,
                sourcePath,
                destPath: params.shimPath,
            });
        }
    }
    await rm(params.migrationsDir, { recursive: true, force: true });
    if (params.migrationsBackupDir) {
        await copyDirectoryContents({
            sourceDir: params.migrationsBackupDir,
            destDir: params.migrationsDir,
        });
    }
    if (typeof params.previousEnvText === 'string') {
        await mkdir(dirname(params.envPath), { recursive: true });
        await writeOwnerOnlyTextFile(params.envPath, params.previousEnvText);
    } else {
        await rm(params.envPath, { force: true });
    }
    if (typeof params.previousStateText === 'string') {
        await mkdir(dirname(params.statePath), { recursive: true });
        await writeFile(params.statePath, params.previousStateText, 'utf8');
        return;
    }
    await rm(params.statePath, { force: true });
}

function buildRelayRuntimeServiceSpec(params: Readonly<{
    serviceName: string;
    installRoot: string;
    serverBinaryPath: string;
    env: Record<string, string>;
    stdoutPath: string;
    stderrPath: string;
}>): ServiceSpec {
    return {
        label: params.serviceName,
        description: `Happier Relay Runtime (${params.serviceName})`,
        programArgs: [params.serverBinaryPath],
        workingDirectory: params.installRoot,
        env: params.env,
        protectEnv: true,
        stdoutPath: params.stdoutPath,
        stderrPath: params.stderrPath,
    };
}

async function assertIrreversibleMigrationRollbackAllowed(params: Readonly<{
    migration: (typeof RELAY_RUNTIME_IRREVERSIBLE_MIGRATIONS)[number];
    platform: NodeJS.Platform;
    installRoot: string;
    env: Record<string, string>;
    runCommand?: MigrationAppliedCheckRunner;
}>): Promise<void> {
    const migrationBinaryName = params.platform === 'win32'
        ? 'happier-server-migrate.exe'
        : 'happier-server-migrate';
    const command = join(params.installRoot, 'bin', migrationBinaryName);
    const args = [`--is-migration-applied=${params.migration.name}`];
    const completion = params.runCommand
        ? await params.runCommand({ command, args, cwd: params.installRoot, env: params.env })
        : spawnBackgroundSync(command, args, {
            cwd: params.installRoot,
            env: { ...process.env, ...params.env },
            encoding: 'utf8',
            stdio: 'pipe',
        });
    if (!completion.error && completion.signal === null && completion.status === MIGRATION_NOT_APPLIED_EXIT_CODE) return;

    const detail = completion.error?.message
        || String(completion.stderr ?? '').trim()
        || `migration ledger check exited with status ${completion.status ?? 'unknown'}`;
    const applied = !completion.error && completion.signal === null && completion.status === 0;
    throw new Error(
        applied
            ? `[relay-runtime] ${params.migration.label} is applied; old-server rollback is prohibited`
            : `[relay-runtime] cannot determine whether ${params.migration.label} is applied; refusing old-server rollback: ${detail}`,
    );
}

const UI_DEPLOYMENT_ID_ENV = 'HAPPIER_SERVER_UI_DEPLOYMENT_ID';

export class PersonalHomeUpdateRecoveryRequiredError extends Error {
    readonly code: 'personal_home_update_retry_required';
    constructor(
        readonly recoveryAction: 'retry_prior_runtime' | 'retry_exact_candidate',
        message: string,
        options?: ErrorOptions,
    ) {
        super(message, options);
        this.name = 'PersonalHomeUpdateRecoveryRequiredError';
        this.code = 'personal_home_update_retry_required';
    }
}

/** The update never started its new version, so the previous one runs again with everything it had. */
export class PersonalHomeUpdateReturnedError extends Error {
    readonly code = 'personal_home_update_returned' as const;
    constructor(cause: unknown, version: string | null) {
        super([
            `The Home update did not finish: ${readInstallFailureCause(cause)}.`,
            `Your Home is back on ${version ? `version ${version}` : 'its previous version'}; nothing was lost.`,
        ].join(' '), { cause });
        this.name = 'PersonalHomeUpdateReturnedError';
    }
}

class PersonalHomeGoBackUnavailableError extends Error {
    readonly code = 'personal_home_go_back_unavailable' as const;
    constructor(hasUnfinishedUpdate: boolean) {
        super(hasUnfinishedUpdate
            ? 'This update can only be finished: there is no previous version with a copy of its data to go back to. Run Install or update again.'
            : 'There is no unfinished Home update to go back from.');
        this.name = 'PersonalHomeGoBackUnavailableError';
    }
}

/** The interrupted update keeps its data and its own cause, whichever attempt reports it. */
function createInterruptedUpdateError(
    recoveryAction: PersonalHomeUpdateRecoveryRequiredError['recoveryAction'],
    cause: unknown,
    detail: Readonly<{ stopFailure?: unknown; goBackFailure?: unknown; previous?: PreviousPersonalHomeVersion | null }> = {},
): PersonalHomeUpdateRecoveryRequiredError {
    return new PersonalHomeUpdateRecoveryRequiredError(recoveryAction, [
        recoveryAction === 'retry_prior_runtime'
            ? `Going back to the previous version did not finish: ${readInstallFailureCause(cause)}.`
            : `The Home update did not finish: ${readInstallFailureCause(cause)}.`,
        ...(detail.stopFailure === undefined ? [] : [`The Home could not be stopped: ${readInstallFailureCause(detail.stopFailure)}.`]),
        ...(detail.goBackFailure === undefined ? [] : [`The previous version could not be put back: ${readInstallFailureCause(detail.goBackFailure)}.`]),
        recoveryAction === 'retry_prior_runtime' && detail.previous
            ? `Your data was kept. Go back to version ${detail.previous.version} again to finish it, or run Install or update again.`
            : `Your data was kept. Run Install or update again to finish it${detail.previous ? `, or go back to version ${detail.previous.version}` : ''}.`,
    ].join(' '), { cause });
}

export type RelayRuntimeInstallProgressPhase = 'migrate' | 'start';

async function runInstalledRelayRuntimeMigrations(params: Readonly<{
    serverBinaryPath: string;
    installRoot: string;
    platform: NodeJS.Platform;
    env: Record<string, string>;
    onDatabaseUpgradeLine?: (line: string) => void;
    onInstallProgress?: (phase: RelayRuntimeInstallProgressPhase) => void;
    runMigrationCommand?: (params: Readonly<{ command: string; args: readonly string[]; cwd: string; env: Record<string, string> }>) => Promise<void>;
}>): Promise<void> {
    const plan = resolveSelfHostServerMigrationPlan(params);
    if (!plan) return;
    params.onInstallProgress?.('migrate');
    if (params.runMigrationCommand) {
        await params.runMigrationCommand({ ...plan, cwd: params.installRoot, env: params.env });
        return;
    }
    await runCommandStreaming({
        cmd: plan.command,
        args: [...plan.args],
        cwd: params.installRoot,
        env: { ...process.env, ...params.env },
        context: 'relay-runtime database migration',
        onStderrChunk: readDatabaseUpgradeOutput(params.onDatabaseUpgradeLine),
    });
}

/**
 * Keeps the Home's database and stored files from the other local accounts of
 * its computer. The data directory itself stays passable: a system Home shares
 * it with the web server and the home folders of isolated members.
 */
export async function protectRelayRuntimeData(dataDir: string, platform: NodeJS.Platform): Promise<void> {
    if (platform === 'win32') return;
    for (const name of ['files', 'private-files', 'pglite', 'derived']) {
        const directory = join(dataDir, name);
        await mkdir(directory, { recursive: true });
        await chmod(directory, 0o700);
    }
    // SQLite gives new -wal and -shm files the mode of the database.
    for (const suffix of ['', '-wal', '-shm']) {
        await chmod(join(dataDir, `happier-server-light.sqlite${suffix}`), 0o600).catch((error: NodeJS.ErrnoException) => {
            if (error.code !== 'ENOENT') throw error;
        });
    }
}

async function resolvePayloadUiDeployment(params: Readonly<{
    payloadRoot: string;
    platform: NodeJS.Platform;
    previousStateText: string | null;
}>): Promise<ReturnType<typeof resolveUiDeploymentIdentity> | null> {
    const uiDir = params.platform === 'win32'
        ? win32Path.join(params.payloadRoot, 'ui-web', 'current')
        : join(params.payloadRoot, 'ui-web', 'current');
    if (!existsSync(join(uiDir, 'index.html'))) return null;
    return resolveUiDeploymentIdentity({
        digest: await computeUiDeploymentDigest(uiDir),
        previousStateText: params.previousStateText,
        generateId: randomUUID,
    });
}

/** Stages the exact payload in the backup root and makes both durable, so a record may select it. */
async function stagePersonalHomeUpdateCandidate(params: Readonly<{
    payloadRoot: string;
    serverBinaryName: string;
    backupRoot: string;
    linkWebAssets: boolean;
}>): Promise<Readonly<{ directoryName: 'candidate'; sha256: string }>> {
    const candidateDir = join(params.backupRoot, 'candidate');
    await copyNamedRootEntries({
        sourceDir: params.payloadRoot,
        destDir: candidateDir,
        entryNames: await listRelayRuntimeManagedRootEntries(params.payloadRoot),
        // Only installer-owned staging may share immutable Web App files with the durable candidate.
        linkWebAssets: params.linkWebAssets,
    });
    if (!existsSync(join(candidateDir, 'bin', params.serverBinaryName))) {
        throw new Error('[relay-runtime] staged Personal Home update candidate has no server binary');
    }
    const sha256 = await computeRelayRuntimePayloadDigest(candidateDir);
    await syncPersonalHomeTree(params.backupRoot, { allowSymbolicLinks: true });
    await syncPersonalHomeParentDirectory(params.backupRoot);
    return { directoryName: 'candidate', sha256 };
}

/**
 * Trying an unfinished update again with a newer version finishes it with that version. The record
 * moves to the new payload in one write and keeps the data copy from before the first try, so
 * stopping at any point leaves one version to finish.
 */
async function selectNewerInterruptedUpdateCandidate(params: Readonly<{
    layout: PersonalHomeRuntimeLayout;
    record: PersonalHomeUpdateRecoveryRecordV1;
    serverBinaryPath: string;
    serverBinaryName: string;
    channel: PublicReleaseRingId;
    version: string | null;
}>): Promise<PersonalHomeUpdateRecoveryRecordV1> {
    const { record, layout, version } = params;
    if (record.phase === 'committed' || !record.candidate?.state.version || !version
        || (compareSemVer(version, record.candidate.state.version) ?? 0) <= 0) return record;

    const prepared = await prepareRelayRuntimePayloadForInstall({
        ...params,
        keepsInstalledVersion: false,
    });
    let backupRoot: string | null = null;
    try {
        await assertPersonalHomeServerArtifactCapability({
            payloadRoot: prepared.payloadRoot, provenance: { channel: params.channel, version },
        });
        backupRoot = await mkdtemp(join(dirname(layout.installRoot), '.relay-runtime-backup-'));
        // The previous version stays available until a new one has answered.
        const canGoBack = record.phase === 'prepared';
        const previous = resolvePersonalHomeUpdateRecoveryReferences({ layout, record });
        if (canGoBack && previous.payloadBackupDir) {
            await copyNamedRootEntries({
                sourceDir: previous.payloadBackupDir,
                destDir: join(backupRoot, 'payload'),
                entryNames: await listRelayRuntimeManagedRootEntries(previous.payloadBackupDir),
            });
        }
        if (canGoBack && previous.migrationsBackupDir) {
            await copyDirectoryContents({ sourceDir: previous.migrationsBackupDir, destDir: join(backupRoot, 'migrations') });
        }
        const payload = await stagePersonalHomeUpdateCandidate({
            payloadRoot: prepared.payloadRoot,
            serverBinaryName: params.serverBinaryName,
            backupRoot,
            linkWebAssets: prepared.cleanupPath !== null,
        });
        const uiDeployment = await resolvePayloadUiDeployment({
            payloadRoot: prepared.payloadRoot, platform: layout.platform, previousStateText: JSON.stringify(record.candidate.state),
        });
        const { uiDeploymentDigest: _digest, uiDeploymentId: _id, ...state } = record.candidate.state;
        const next: PersonalHomeUpdateRecoveryRecordV1 = {
            ...record,
            phase: 'prepared',
            expectedStartupNonce: randomUUID(),
            activation: null,
            candidate: {
                envText: removeEnvironmentAssignments(record.candidate.envText, new Set([UI_DEPLOYMENT_ID_ENV]))
                    + (uiDeployment ? `${UI_DEPLOYMENT_ID_ENV}=${uiDeployment.deploymentId}\n` : ''),
                state: {
                    ...state,
                    version,
                    updatedAt: new Date().toISOString(),
                    ...(uiDeployment ? { uiDeploymentDigest: uiDeployment.digest, uiDeploymentId: uiDeployment.deploymentId } : {}),
                },
                payload,
            },
            runtimeBackup: {
                ...record.runtimeBackup, directoryName: basename(backupRoot),
                ...(canGoBack ? {} : { hasPayload: false, hasRestorableServerBinary: false, hasMigrations: false }),
            },
        };
        await writePersonalHomeUpdateRecoveryRecord(layout, next);
        backupRoot = null;
        await rm(previous.runtimeBackupRoot, { recursive: true, force: true });
        return next;
    } finally {
        if (backupRoot) await rm(backupRoot, { recursive: true, force: true }).catch(() => undefined);
        if (prepared.cleanupPath) await rm(prepared.cleanupPath, { recursive: true, force: true }).catch(() => undefined);
    }
}

/** The payload an unfinished Personal Home update kept, for trying again when no release can be looked up. */
export async function readUnfinishedPersonalHomeUpdatePayload(params: Readonly<{
    channel: PublicReleaseRingId;
    mode: 'user' | 'system';
    platform?: NodeJS.Platform;
    homeDir?: string;
}>): Promise<Readonly<{ payloadRoot: string; versionId: string }> | null> {
    const lane = { platform: params.platform ?? process.platform, mode: params.mode, channel: params.channel, homeDir: params.homeDir ?? homedir() };
    const layout = await resolvePersonalHomeRuntimeLayoutForInstallRoot({
        ...lane, installRoot: resolveRelayRuntimeDefaults(lane).installRoot,
    });
    const record = await readPersonalHomeUpdateRecoveryRecord(layout);
    if (!record?.candidate?.state.version) return null;
    const { candidatePayloadDir } = resolvePersonalHomeUpdateRecoveryReferences({ layout, record });
    return candidatePayloadDir ? { payloadRoot: candidatePayloadDir, versionId: record.candidate.state.version } : null;
}

/**
 * A put-back that only needs finishing: the previous version opened the Home afterwards, or nobody had to start it.
 * Null while the previous version still owes its answer.
 */
async function readFinishedPersonalHomePutBack(params: Readonly<{
    layout: PersonalHomeRuntimeLayout;
    record: PersonalHomeUpdateRecoveryRecordV1;
}>): Promise<Readonly<{ startReceipt: string | null }> | null> {
    if ((await inspectPersonalHomeRestoreRecovery(params.layout)).status !== 'finalization_available') return null;
    if (!params.record.priorRunning || !params.record.previousServiceDefinitionExisted) return { startReceipt: null };
    const text = await readFile(join(params.layout.dataDir, 'startup-receipt.json'), 'utf8').catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return '';
        throw error;
    });
    const receipt = tryParseJsonObject(text);
    return receipt?.nonce === params.record.expectedStartupNonce
        && parsePersonalHomeAuthenticatedReadiness(receipt?.personalHomeReadiness)?.homeServerIdentityId === params.record.restorePoint.homeServerIdentityId
        ? { startReceipt: text } : null;
}

async function reconcileInterruptedPersonalHomeUpdate(params: Readonly<{
    layout: PersonalHomeRuntimeLayout;
    record: PersonalHomeUpdateRecoveryRecordV1;
    homeDir: string;
    backend: ServiceBackend;
    serviceName: string;
    serverBinaryName: string;
    installRoot: string;
    shimPath: string;
    stdoutPath: string;
    stderrPath: string;
    runServiceCommands: boolean;
    assertPersonalHomeStopped: () => Promise<void>;
    openPersonalHomeRestorePoint?: (context: Readonly<{
        archivePath: string;
        expectedHomeServerIdentityId: string;
        schemaVersion: string;
        layout: PersonalHomeRuntimeLayout;
    }>) => Promise<PersonalHomeRestorePoint>;
    personalHomeRestoreHooks?: PersonalHomeRestoreHooks;
    onDatabaseUpgradeLine?: (line: string) => void;
    onInstallProgress?: (phase: RelayRuntimeInstallProgressPhase) => void;
    runMigrationCommand?: (params: Readonly<{ command: string; args: readonly string[]; cwd: string; env: Record<string, string> }>) => Promise<void>;
    /** Put back the version and the data from before the update instead of finishing it. */
    goBack?: boolean;
}>): Promise<Readonly<{ baseUrl: string; version: string | null; keptInstalledVersion?: string }>> {
    const references = resolvePersonalHomeUpdateRecoveryReferences({ layout: params.layout, record: params.record });
    const removeBackups = async () => {
        await rm(references.runtimeBackupRoot, { recursive: true, force: true });
        await rm(references.restorePointPath, { force: true });
    };
    const cleanupFinishedUpdate = async () => {
        await removeBackups();
        await removePersonalHomeUpdateRecoveryRecord(params.layout);
    };
    const serverBinaryPath = join(params.installRoot, 'bin', params.serverBinaryName);
    if (params.record.phase === 'committed') {
        // The state file was written before this terminal phase, including by the earlier
        // record shape without candidate metadata. Only cleanup remains; do not restart it
        // or let the retry's input silently replace the completed installation.
        const state = tryParseJsonObject(await readFile(join(params.installRoot, 'self-host-state.json'), 'utf8'));
        const purpose = parsePersonalHomeRuntimePurpose(state?.purpose);
        if (!(await lstat(serverBinaryPath)).isFile()) throw new Error('The committed Personal Home runtime is unavailable');
        const result = { baseUrl: purpose.canonicalServerUrl, version: typeof state?.version === 'string' ? state.version : null };
        await cleanupFinishedUpdate();
        return result;
    }
    const candidateSpec = buildRelayRuntimeServiceSpec({
        serviceName: params.serviceName, installRoot: params.installRoot, serverBinaryPath,
        env: {}, stdoutPath: params.stdoutPath, stderrPath: params.stderrPath,
    });
    const candidateDefinition = buildServiceDefinition({ backend: params.backend, homeDir: params.homeDir, spec: candidateSpec });
    const quarantine = async () => {
        await applyServicePlan(planServiceAction({
            backend: params.backend, action: 'quarantine', label: candidateSpec.label,
            definitionPath: candidateDefinition.path, persistent: true,
        }), { runCommands: params.runServiceCommands });
    };
    const restoreFacts = await inspectPersonalHomeRestoreRecovery(params.layout);
    const finishedPutBack = await readFinishedPersonalHomePutBack(params);
    const openRestorePoint = async (): Promise<PersonalHomeRestorePoint> => {
        if (!params.openPersonalHomeRestorePoint) {
            throw new Error('The canonical Personal Home restore-point owner is unavailable');
        }
        return await params.openPersonalHomeRestorePoint({
            archivePath: references.restorePointPath,
            expectedHomeServerIdentityId: params.record.restorePoint.homeServerIdentityId,
            schemaVersion: params.record.restorePoint.schemaVersion,
            layout: params.layout,
        });
    };
    const stopHome = async () => {
        await quarantine();
        await params.assertPersonalHomeStopped();
        // Going back was interrupted before the previous version opened the Home: the data from before it is
        // the Home's data again.
        if (restoreFacts.status === 'none' || finishedPutBack) return;
        const recovered = await (await openRestorePoint()).recover();
        if (recovered.outcome === 'recovery_required') throw new Error(recovered.error ?? 'The interrupted return to the previous version could not be undone');
    };
    const candidate = params.record.candidate;
    const nonce = params.record.expectedStartupNonce;
    if (params.goBack || !candidate || !nonce) {
        const previousNonce = nonce ?? randomUUID();
        const receiptPath = join(params.layout.dataDir, 'startup-receipt.json');
        let restorePoint: PersonalHomeRestorePoint | null = null;
        let previousAnswered = false;
        try {
            await stopHome();
            restorePoint = await openRestorePoint();
            // The previous program opens this Home only with the start its unfinished update waits for.
            if (!nonce) await writePersonalHomeUpdateRecoveryRecord(params.layout, { ...params.record, expectedStartupNonce: previousNonce });
            // From here a receipt can only come from the previous version. Once it has opened the Home, that stays known.
            if (!finishedPutBack) await rm(receiptPath, { force: true });
            await restoreRelayRuntimeInstallState({
                platform: params.layout.platform,
                payloadDir: params.installRoot,
                shimPath: params.shimPath,
                migrationsDir: join(params.layout.dataDir, 'migrations', 'sqlite'),
                envPath: join(params.layout.configDir, 'server.env'),
                statePath: join(params.installRoot, 'self-host-state.json'),
                payloadBackupDir: references.payloadBackupDir,
                migrationsBackupDir: references.migrationsBackupDir,
                previousEnvText: params.record.runtimeBackup.previousEnvText,
                previousStateText: params.record.runtimeBackup.previousStateText,
            });
            // A copy that was already put back is only finished: the previous version may have run since.
            if (!finishedPutBack) {
                const restored = await restorePoint.restore(params.personalHomeRestoreHooks ?? {});
                if (restored.outcome !== 'restored') {
                    throw new Error(`Personal Home restore did not complete (${restored.outcome})${restored.error ? `: ${restored.error}` : ''}`);
                }
            }
            if (params.record.previousServiceDefinitionExisted) {
                const priorEnv = {
                    ...parseEnvText(params.record.runtimeBackup.previousEnvText ?? ''),
                    [SERVER_STARTUP_RECEIPT_PATH_ENV]: receiptPath,
                    [SERVER_STARTUP_RECEIPT_NONCE_ENV]: previousNonce,
                };
                const priorSpec = buildRelayRuntimeServiceSpec({
                    serviceName: params.serviceName,
                    installRoot: params.installRoot,
                    serverBinaryPath,
                    env: priorEnv,
                    stdoutPath: params.stdoutPath,
                    stderrPath: params.stderrPath,
                });
                const priorDefinition = buildServiceDefinition({ backend: params.backend, homeDir: params.homeDir, spec: priorSpec });
                await applyServicePlan(planServiceAction({
                    backend: params.backend,
                    action: 'install',
                    label: priorSpec.label,
                    definition: priorDefinition,
                    persistent: true,
                }), { runCommands: params.runServiceCommands && params.record.priorRunning });
                if (params.runServiceCommands && params.record.priorRunning) {
                    const priorBaseUrl = resolveConfiguredSelfHostBaseUrl({
                        fallbackBaseUrl: 'http://127.0.0.1:3005',
                        envText: params.record.runtimeBackup.previousEnvText ?? '',
                    });
                    const origin = new URL(priorBaseUrl);
                    const health = await checkRelayRuntimeHealth({
                        host: origin.hostname,
                        port: Number(origin.port),
                        timeoutMs: resolveRelayRuntimeInstallHealthcheckTimeoutMs(),
                        probePortOpen,
                        fetchJson,
                    });
                    if (!health.reachable) throw new Error(`The previous version did not become healthy (${priorBaseUrl}); its logs are in ${dirname(params.stderrPath)}`);
                    const receipt = await waitForRelayRuntimeStartupReceipt({ path: receiptPath, nonce: previousNonce });
                    if (receipt.readiness?.homeServerIdentityId !== params.record.restorePoint.homeServerIdentityId) {
                        throw new Error('The previous version did not open the expected Home');
                    }
                }
            }
            previousAnswered = true;
            const finalization = await restorePoint.finalize();
            if (finalization.outcome !== 'finalized' && finalization.outcome !== 'none') {
                throw new Error(`Personal Home restore finalization did not complete (${finalization.outcome})${finalization.error ? `: ${finalization.error}` : ''}`);
            }
            // Once the previous Home has answered, stop offering to restore its older data.
            await restorePoint.dispose();
        } catch (error) {
            let stopFailure: unknown;
            try {
                await quarantine();
                // When a restore cannot be undone safely, keep its journal for the next attempt.
                // A copy an earlier attempt put back may have been used since: both sides stay as they are.
                if (restorePoint && !previousAnswered && !finishedPutBack) {
                    await params.assertPersonalHomeStopped();
                    await restorePoint.recover().catch(() => undefined);
                }
            } catch (failure) {
                stopFailure = failure;
            }
            // A later start that fails doesn't undo that this version had opened the Home and may have written to it.
            if (finishedPutBack?.startReceipt) await writeOwnerOnlyTextFile(receiptPath, finishedPutBack.startReceipt);
            throw createInterruptedUpdateError('retry_prior_runtime', error, {
                stopFailure,
                previous: await readPreviousPersonalHomeVersion(params).catch(() => null),
            });
        }
        const priorState = tryParseJsonObject(params.record.runtimeBackup.previousStateText ?? '');
        const priorBaseUrl = resolveConfiguredSelfHostBaseUrl({
            fallbackBaseUrl: 'http://127.0.0.1:3005',
            envText: params.record.runtimeBackup.previousEnvText ?? '',
        });
        // Without its record the update can't select the prepared runtime any more; only then it may go.
        await removePersonalHomeUpdateRecoveryRecord(params.layout);
        await removeBackups();
        return { baseUrl: priorBaseUrl, version: typeof priorState?.version === 'string' ? priorState.version : null };
    }
    const result = { baseUrl: candidate.state.purpose.canonicalServerUrl, version: candidate.state.version };
    try {
        // Both the Home and payload mutation locks are held. Every managed payload writer
        // reconciles here before considering the retry's input. New records retain the exact
        // staged payload under the existing runtime-backup owner, so interruption immediately
        // after the durable boundary can still finish that candidate. Earlier candidate-bearing
        // records remain reachable when their already-installed bytes are intact.
        if (candidate.payload) {
            if (!references.candidatePayloadDir
                || await computeRelayRuntimePayloadDigest(references.candidatePayloadDir) !== candidate.payload.sha256) {
                throw new Error('The selected Personal Home update payload is unavailable or does not match its durable digest');
            }
        } else if (await readFile(join(params.layout.configDir, 'server.env'), 'utf8') !== candidate.envText
            || !(await lstat(serverBinaryPath)).isFile()) {
            throw new Error('The completed candidate payload or configuration is no longer available');
        }
        if (!params.runServiceCommands) throw new Error('Exact candidate recovery requires service activation and authenticated readiness');
        await stopHome();
        if (candidate.payload && references.candidatePayloadDir) {
            const candidateMigrationsSource = join(references.candidatePayloadDir, 'bin', 'prisma', 'sqlite', 'migrations');
            const migrationsDir = join(params.layout.dataDir, 'migrations', 'sqlite');
            await mkdir(migrationsDir, { recursive: true });
            if (existsSync(candidateMigrationsSource)) {
                await copyDirectoryContents({ sourceDir: candidateMigrationsSource, destDir: migrationsDir });
            }
            await installPersistentPayload({
                sourceDir: references.candidatePayloadDir,
                destDir: params.installRoot,
                executablePath: serverBinaryPath,
                linkWebAssets: true,
            });
            await installBinaryShim({ platform: params.layout.platform, sourcePath: serverBinaryPath, destPath: params.shimPath });
            await mkdir(params.layout.configDir, { recursive: true });
            await writeOwnerOnlyTextFile(join(params.layout.configDir, 'server.env'), candidate.envText);
        }
        const receiptPath = join(params.layout.dataDir, 'startup-receipt.json');
        const env = {
            ...parseEnvText(candidate.envText),
            [PERSONAL_HOME_UPDATER_FORWARD_RECOVERY_CAPABILITY_ENV]: PERSONAL_HOME_UPDATER_FORWARD_RECOVERY_CAPABILITY,
            [SERVER_STARTUP_RECEIPT_PATH_ENV]: receiptPath,
            [SERVER_STARTUP_RECEIPT_NONCE_ENV]: nonce,
        };
        await runInstalledRelayRuntimeMigrations({ serverBinaryPath, installRoot: params.installRoot,
            platform: params.layout.platform, env, runMigrationCommand: params.runMigrationCommand,
            onDatabaseUpgradeLine: params.onDatabaseUpgradeLine, onInstallProgress: params.onInstallProgress });
        await protectRelayRuntimeData(params.layout.dataDir, params.layout.platform);
        await rm(receiptPath, { force: true });
        const definition = buildServiceDefinition({ backend: params.backend, homeDir: params.homeDir,
            spec: { ...candidateSpec, env } });
        params.onInstallProgress?.('start');
        await applyServicePlan(planServiceAction({ backend: params.backend, action: 'install',
            label: candidateSpec.label, definition,
            persistent: true }), { runCommands: true });
        const origin = new URL(result.baseUrl);
        const health = await checkRelayRuntimeHealth({ host: origin.hostname, port: Number(origin.port),
            timeoutMs: resolveRelayRuntimeInstallHealthcheckTimeoutMs(), probePortOpen, fetchJson });
        if (!health.reachable) throw new Error(`The Home did not become healthy (${result.baseUrl}); its logs are in ${dirname(params.stderrPath)}`);
        const receipt = await waitForRelayRuntimeStartupReceipt({ path: receiptPath, nonce });
        if (receipt.host !== '127.0.0.1' || receipt.port !== Number(origin.port)
            || receipt.readiness?.homeServerIdentityId !== params.record.restorePoint.homeServerIdentityId) {
            throw new Error('The exact update candidate did not authenticate the expected Home and listener');
        }
        const activated = { ...params.record, phase: 'activated' as const,
            activation: { nonce, pid: receipt.pid, host: receipt.host, port: receipt.port, readiness: receipt.readiness } };
        await writePersonalHomeUpdateRecoveryRecord(params.layout, activated);
        await writeJsonFile(join(params.installRoot, 'self-host-state.json'), { ...candidate.state, baseUrl: result.baseUrl });
        await writePersonalHomeUpdateRecoveryRecord(params.layout, { ...activated, phase: 'committed' });
    } catch (error) {
        const stopFailure = await quarantine().then(() => undefined, (failure: unknown) => failure);
        throw createInterruptedUpdateError('retry_exact_candidate', error, {
            stopFailure, previous: await readPreviousPersonalHomeVersion(params).catch(() => null),
        });
    }
    await cleanupFinishedUpdate();
    return result;
}

function removeEnvironmentAssignments(envText: string, keys: ReadonlySet<string>): string {
    const lines = envText.split('\n').filter((line) => {
        const trimmed = line.trim();
        const separatorIndex = trimmed.indexOf('=');
        return separatorIndex < 0 || !keys.has(trimmed.slice(0, separatorIndex).trim());
    });
    const rendered = lines.join('\n');
    return rendered.endsWith('\n') ? rendered : `${rendered}\n`;
}

function removeLegacyPersonalHomePublicOrigin(envText: string, canonicalServerUrl: string): string {
    const env = parseEnvText(envText);
    const publicServerUrl = String(env.HAPPIER_PUBLIC_SERVER_URL ?? '').trim().replace(/\/+$/u, '');
    const canonical = canonicalServerUrl.trim().replace(/\/+$/u, '');
    if (!publicServerUrl || publicServerUrl !== canonical) return envText;

    return removeEnvironmentAssignments(envText, new Set([
        'HAPPIER_PUBLIC_SERVER_URL',
        'HAPPIER_PUBLIC_SERVER_URL_INFERRED',
    ]));
}

async function installOrUpdateRelayRuntimeLocalUnderMutationLocks(params: Readonly<{
    serverBinaryPath: string;
    /** A private, single-use extraction owned and cleaned up by the caller. */
    disposableServerPayload?: boolean;
    channel: PublicReleaseRingId;
    mode: 'user' | 'system';
    env?: Record<string, string>;
    platform?: NodeJS.Platform;
    homeDir?: string;
    arch?: string;
    version?: string | null;
    serviceNameOverride?: string;
    runServiceCommands?: boolean;
    signal?: AbortSignal;
    skipHealthCheck?: boolean;
    purpose?: ManagedRelayPurpose;
    onDatabaseUpgradeLine?: (line: string) => void;
    onInstallProgress?: (phase: RelayRuntimeInstallProgressPhase) => void;
    /** Ends an unfinished Personal Home update by putting back the version and data from before it. */
    goBackToPreviousVersion?: true;
    runMigrationCommand?: (params: Readonly<{
        command: string;
        args: readonly string[];
        cwd: string;
        env: Record<string, string>;
    }>) => Promise<void>;
    runMigrationAppliedCheckCommand?: MigrationAppliedCheckRunner;
    /** Verified lease-held Personal Home restore point; an empty first install returns null. */
    createPersonalHomeRestorePoint?: (context: Readonly<{
        happierVersion: string | null;
        layout: PersonalHomeRuntimeLayout;
        preparedPayloadRoot: string;
    }>) => Promise<PersonalHomeRestorePoint | null>;
    /** Actual pre-stop service state, persisted so recovery does not start a previously stopped Home. */
    readPersonalHomeWasRunning?: () => Promise<boolean>;
    /** Reopens the exact verified archive named by the durable update-recovery record. */
    openPersonalHomeRestorePoint?: (context: Readonly<{
        archivePath: string;
        expectedHomeServerIdentityId: string;
        schemaVersion: string;
        layout: PersonalHomeRuntimeLayout;
    }>) => Promise<PersonalHomeRestorePoint>;
    /** Exact persisted layout used by both restore-point creation and interrupted-update recovery. */
    resolvePersonalHomeUpdateLayout?: () => Promise<PersonalHomeRuntimeLayout>;
    /** Canonical owner hooks used to restore the verified snapshot under the held Home lease. */
    personalHomeRestoreHooks?: PersonalHomeRestoreHooks;
    /** RelayHostEngine-owned lifecycle assertion, required for Personal Home mutation. */
    assertPersonalHomeStopped?: () => Promise<void>;
    /** Verifies bootstrap state and returns true when first install can continue without an identity. */
    assertPersonalHomeMutationPrecondition?: () => Promise<boolean>;
    /** RelayHostEngine-owned legacy service cleanup, executed only after mutation locks are held. */
    cleanupLegacyServiceBeforeInstall?: () => Promise<void>;
}>, rootMigrationSource: RelayRuntimeInstallRootMigrationSource | null,
    defaults: ReturnType<typeof resolveRelayRuntimeDefaults>,
): Promise<Readonly<{ baseUrl: string; version: string | null; keptInstalledVersion?: string }>> {
    const platform = (String(params.platform ?? '').trim() || process.platform) as NodeJS.Platform;
    const homeDir = String(params.homeDir ?? '').trim() || homedir();
    const mode = params.mode === 'system' ? 'system' : 'user';
    const serverBinaryName = platform === 'win32' ? 'happier-server.exe' : 'happier-server';

    assertRootIfRequired({ platform, mode });

    if (params.purpose?.kind === 'personal-home') {
        assertPersonalHomeEnvironmentKeys(params.env ?? {});
        if (!params.assertPersonalHomeStopped) {
            throw new Error('[relay-runtime] Personal Home upgrade requires the canonical stopped-Home assertion');
        }
    }
    const serviceName = String(params.serviceNameOverride ?? '').trim() || defaults.serviceName;
    const incumbent = resolveRelayRuntimeIncumbentPaths(defaults, rootMigrationSource);
    const incumbentInstallRoot = incumbent.installRoot;
    const incumbentConfigDir = incumbent.configDir;
    const incumbentStatePath = join(incumbentInstallRoot, 'self-host-state.json');
    const incumbentConfigEnvPath = join(incumbentConfigDir, 'server.env');
    const installServerBinaryPath = join(defaults.installRoot, 'bin', serverBinaryName);
    const statePath = join(defaults.installRoot, 'self-host-state.json');
    const configEnvPath = join(defaults.configDir, 'server.env');
    const filesDir = join(defaults.dataDir, 'files');
    const dbDir = join(defaults.dataDir, 'pglite');
    const migrationsDir = join(defaults.dataDir, 'migrations', 'sqlite');
    const stdoutPath = join(defaults.logDir, 'server.out.log');
    const stderrPath = join(defaults.logDir, 'server.err.log');
    let startupReceiptPath = join(defaults.dataDir, 'startup-receipt.json');
    const startupReceiptNonce = randomUUID();
    const backend: ServiceBackend = resolveServiceBackend({
        platform,
        mode,
    });
    const migrateInstallRootAfterCandidateBoundary = async (): Promise<Readonly<{
        owned: RelayRuntimeInstallRootMigration | null;
        legacy: RelayRuntimeInstallRootMigration | null;
    }>> => {
        const owned = rootMigrationSource?.kind === 'owned-current-lane'
            ? await migrateOwnedCurrentLaneRelayRuntimeInstallRootIfNeeded({
                platform,
                mode,
                channel: params.channel,
                homeDir,
                runServiceCommands: params.runServiceCommands !== false,
                sourceInstallRoot: rootMigrationSource.sourceInstallRoot,
                assertPersonalHomeStopped: params.assertPersonalHomeStopped,
            })
            : null;
        const legacy = owned
            ? null
            : rootMigrationSource?.kind === 'legacy-unsuffixed'
                ? await migrateLegacyUnsuffixedRelayRuntimeInstallRootIfNeeded({
                    platform,
                    mode,
                    channel: params.channel,
                    homeDir,
                    runServiceCommands: params.runServiceCommands !== false,
                    sourceInstallRoot: rootMigrationSource.sourceInstallRoot,
                    assertPersonalHomeStopped: params.assertPersonalHomeStopped,
                })
                : null;
        return { owned, legacy };
    };
    const previousServiceSpec = buildRelayRuntimeServiceSpec({
        serviceName,
        installRoot: incumbentInstallRoot,
        serverBinaryPath: join(incumbentInstallRoot, 'bin', serverBinaryName),
        env: {},
        stdoutPath: rootMigrationSource && mode === 'user' ? join(incumbentInstallRoot, 'logs', 'server.out.log') : stdoutPath,
        stderrPath: rootMigrationSource && mode === 'user' ? join(incumbentInstallRoot, 'logs', 'server.err.log') : stderrPath,
    });
    const previousServiceDefinition = buildServiceDefinition({
        backend,
        homeDir,
        spec: previousServiceSpec,
    });
    const previousServiceDefinitionExisted = existsSync(previousServiceDefinition.path);

    let personalHomeUpdateLayout = params.purpose?.kind === 'personal-home' && params.resolvePersonalHomeUpdateLayout
        ? rootMigrationSource
            ? await resolvePersonalHomeRuntimeLayoutForInstallRoot({
                platform,
                mode,
                channel: params.channel,
                homeDir,
                installRoot: incumbentInstallRoot,
            })
            : await params.resolvePersonalHomeUpdateLayout()
        : null;
    const interruptedUpdate = personalHomeUpdateLayout
        ? await readPersonalHomeUpdateRecoveryRecord(personalHomeUpdateLayout)
        : null;
    const interruptedUpdateContext = {
        homeDir,
        backend,
        serviceName,
        serverBinaryName,
        installRoot: defaults.installRoot,
        shimPath: join(defaults.binDir, serverBinaryName),
        stdoutPath,
        stderrPath,
        runServiceCommands: params.runServiceCommands !== false,
        assertPersonalHomeStopped: params.assertPersonalHomeStopped!,
        openPersonalHomeRestorePoint: params.openPersonalHomeRestorePoint,
        personalHomeRestoreHooks: params.personalHomeRestoreHooks,
        onDatabaseUpgradeLine: params.onDatabaseUpgradeLine,
        onInstallProgress: params.onInstallProgress,
        runMigrationCommand: params.runMigrationCommand,
    };
    if (interruptedUpdate && personalHomeUpdateLayout) {
        if (rootMigrationSource) {
            await migrateInstallRootAfterCandidateBoundary();
            personalHomeUpdateLayout = await resolvePersonalHomeRuntimeLayoutForInstallRoot({
                platform,
                mode,
                channel: params.channel,
                homeDir,
                installRoot: defaults.installRoot,
            });
        }
        if (params.goBackToPreviousVersion
            && !await readPreviousPersonalHomeVersion({ layout: personalHomeUpdateLayout, record: interruptedUpdate })) {
            throw new PersonalHomeGoBackUnavailableError(true);
        }
        // The previous version was already put back and only its answer is outstanding: finish that before any update.
        const finishGoingBack = await readFinishedPersonalHomePutBack({ layout: personalHomeUpdateLayout, record: interruptedUpdate }) !== null;
        const goBack = params.goBackToPreviousVersion === true || finishGoingBack;
        const finished = await reconcileInterruptedPersonalHomeUpdate({
            ...interruptedUpdateContext,
            layout: personalHomeUpdateLayout,
            goBack,
            record: goBack ? interruptedUpdate : await selectNewerInterruptedUpdateCandidate({
                layout: personalHomeUpdateLayout,
                record: interruptedUpdate,
                serverBinaryPath: params.serverBinaryPath,
                serverBinaryName,
                channel: params.channel,
                version: params.version ?? null,
            }),
        });
        if (!finishGoingBack || params.goBackToPreviousVersion) return finished;
    }
    if (params.goBackToPreviousVersion) throw new PersonalHomeGoBackUnavailableError(false);

    const installedState = tryParseJsonObject(await readFile(incumbentStatePath, 'utf8').catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return '';
        throw error;
    }));
    if (resolvePersistedManagedRelayPurpose(installedState)?.kind === 'generic') {
        await readFile(incumbentConfigEnvPath, 'utf8').catch((error: NodeJS.ErrnoException) => {
            if (error.code === 'ENOENT') throw new RelayRuntimeSettingsMissingError(incumbentConfigEnvPath);
            throw error;
        });
    }

    if (params.version && existsSync(join(incumbentInstallRoot, 'bin', serverBinaryName))) {
        const installedVersion = typeof installedState?.version === 'string' ? installedState.version : null;
        if (installedVersion
            && typeof installedState?.baseUrl === 'string' && installedState.baseUrl
            && compareSemVer(installedVersion, params.version) !== null
            && compareVersions(installedVersion, params.version) > 0) {
            return { baseUrl: installedState.baseUrl, version: installedVersion, keptInstalledVersion: installedVersion };
        }
    }

    if (!existsSync(params.serverBinaryPath)) {
        throw new Error('[relay-runtime] server binary not found');
    }

    await reclaimRelayRuntimeInstallStaging(defaults.installRoot);
    const preparedPayload = await prepareRelayRuntimePayloadForInstall({
        serverBinaryPath: params.serverBinaryPath,
        serverBinaryName,
        disposableServerPayload: params.disposableServerPayload,
        keepsInstalledVersion: previousServiceDefinitionExisted
            && existsSync(join(incumbentInstallRoot, 'bin', serverBinaryName)),
    });
    let previousInstallState: Awaited<ReturnType<typeof backupRelayRuntimeInstallState>> | null = null;
    let ownedRootMigration: RelayRuntimeInstallRootMigration | null = null;
    let legacyRootMigration: RelayRuntimeInstallRootMigration | null = null;
    let restoreInstallRoot = defaults.installRoot;
    let candidateServiceActivationAttempted = false;
    let candidateIrreversibleMigrations: ReadonlyArray<(typeof RELAY_RUNTIME_IRREVERSIBLE_MIGRATIONS)[number]> = [];
    let candidateEnv: Record<string, string> | null = null;
    let candidatePglite: { directory: string; initiallyPg19: boolean } | null = null;
    let personalHomeRestorePoint: PersonalHomeRestorePoint | null = null;
    let personalHomeRestoreRollbackPaths: readonly string[] | undefined;
    let preserveRecoveryArtifacts = false;
    let candidateStateCommitted = false;
    let payloadWriteDirectory: string | undefined;
    let personalHomeWasRunning = previousServiceDefinitionExisted;
    let personalHomeUpdateRecoveryRecord: PersonalHomeUpdateRecoveryRecordV1 | null = null;
    let pendingPersonalHomeUpdateRecoveryRecord: PersonalHomeUpdateRecoveryRecordV1 | null = null;

    try {
        if (params.purpose?.kind === 'personal-home') {
            await assertPersonalHomeServerArtifactCapability({
                payloadRoot: preparedPayload.payloadRoot,
                provenance: { channel: params.channel, version: params.version ?? null },
            });
        }
        await params.cleanupLegacyServiceBeforeInstall?.();
        if (params.purpose?.kind !== 'personal-home') {
            const migrated = await migrateInstallRootAfterCandidateBoundary();
            ownedRootMigration = migrated.owned;
            legacyRootMigration = migrated.legacy;
        }

        restoreInstallRoot = ownedRootMigration?.originalInstallRoot
            ?? legacyRootMigration?.originalInstallRoot
            ?? (params.purpose?.kind === 'personal-home' ? incumbentInstallRoot : defaults.installRoot);

        const backupInstallRoot = params.purpose?.kind === 'personal-home'
            ? incumbentInstallRoot
            : defaults.installRoot;
        const backupMigrationsDir = params.purpose?.kind === 'personal-home' && personalHomeUpdateLayout
            ? join(personalHomeUpdateLayout.dataDir, 'migrations', 'sqlite')
            : migrationsDir;
        previousInstallState = await backupRelayRuntimeInstallState({
            installRoot: backupInstallRoot,
            payloadDir: backupInstallRoot,
            serverBinaryName,
            migrationsDir: backupMigrationsDir,
            envPath: params.purpose?.kind === 'personal-home' ? incumbentConfigEnvPath : configEnvPath,
            statePath: params.purpose?.kind === 'personal-home' ? incumbentStatePath : statePath,
        });

        if (params.purpose?.kind === 'personal-home' && !params.createPersonalHomeRestorePoint) {
            const previousState = tryParseJsonObject(previousInstallState.previousStateText ?? '');
            // The existing state file is the runtime-classification owner. Publish the immutable
            // requested purpose before a fresh install's first service or payload mutation. An
            // existing Home instead remains byte-for-byte on its prior runtime until the durable
            // candidate-bearing recovery boundary below has been committed.
            await mkdir(dirname(incumbentStatePath), { recursive: true });
            await writeJsonFile(incumbentStatePath, {
                ...(previousState ?? {}),
                purpose: params.purpose,
            });
        }

        if (params.purpose?.kind === 'personal-home' && params.readPersonalHomeWasRunning) {
            personalHomeWasRunning = await params.readPersonalHomeWasRunning();
        }

        if (params.runServiceCommands !== false) {
            const stopServiceSpec = buildRelayRuntimeServiceSpec({
                serviceName,
                installRoot: params.purpose?.kind === 'personal-home' ? incumbentInstallRoot : defaults.installRoot,
                serverBinaryPath: params.purpose?.kind === 'personal-home'
                    ? join(incumbentInstallRoot, 'bin', serverBinaryName)
                    : installServerBinaryPath,
                env: {},
                stdoutPath: params.purpose?.kind === 'personal-home' && rootMigrationSource && mode === 'user'
                    ? join(incumbentInstallRoot, 'logs', 'server.out.log')
                    : stdoutPath,
                stderrPath: params.purpose?.kind === 'personal-home' && rootMigrationSource && mode === 'user'
                    ? join(incumbentInstallRoot, 'logs', 'server.err.log')
                    : stderrPath,
            });
            const stopDefinition = buildServiceDefinition({
                backend,
                homeDir,
                spec: stopServiceSpec,
            });
            const stopPlan = planServiceAction({
                backend,
                action: 'stop',
                label: stopServiceSpec.label,
                definitionPath: stopDefinition.path,
                persistent: true,
            });
            await applyServicePlan(stopPlan, {
                runCommands: true,
                signal: params.signal,
            });
        }
        await params.assertPersonalHomeStopped?.();

        if (params.createPersonalHomeRestorePoint) {
            const restorePointLayout = personalHomeUpdateLayout ?? await resolvePersonalHomeRuntimeLayoutForInstallRoot({
                platform,
                mode,
                channel: params.channel,
                homeDir,
                installRoot: incumbentInstallRoot,
            });
            const previousState = tryParseJsonObject(previousInstallState.previousStateText ?? '');
            const previousVersion = typeof previousState?.version === 'string' && previousState.version.trim()
              ? previousState.version.trim()
              : typeof previousState?.retainedPersonalHomeVersion === 'string' && previousState.retainedPersonalHomeVersion.trim()
                ? previousState.retainedPersonalHomeVersion.trim()
                : null;
            const candidateVersion = typeof params.version === 'string' && params.version.trim()
                ? params.version.trim()
                : null;
            personalHomeRestorePoint = await params.createPersonalHomeRestorePoint({
                happierVersion: previousVersion ?? candidateVersion,
                layout: restorePointLayout,
                preparedPayloadRoot: preparedPayload.payloadRoot,
            });
            if (personalHomeRestorePoint && personalHomeUpdateLayout) {
                if (!params.openPersonalHomeRestorePoint || !params.readPersonalHomeWasRunning) {
                    throw new Error('[relay-runtime] Personal Home update recovery requires the canonical running-state and restore-point owners');
                }
                pendingPersonalHomeUpdateRecoveryRecord = Object.freeze({
                    version: 1,
                    phase: 'prepared',
                    expectedStartupNonce: startupReceiptNonce,
                    activation: null,
                    priorRunning: personalHomeWasRunning,
                    previousServiceDefinitionExisted,
                    runtimeBackup: Object.freeze({
                        directoryName: basename(previousInstallState.backupRoot),
                        hasPayload: previousInstallState.payloadBackupDir !== null,
                        hasRestorableServerBinary: previousInstallState.hasRestorableServerBinary,
                        hasMigrations: previousInstallState.migrationsBackupDir !== null,
                        previousEnvText: previousInstallState.previousEnvText,
                        previousStateText: previousInstallState.previousStateText,
                    }),
                    restorePoint: Object.freeze({
                        fileName: basename(personalHomeRestorePoint.backup.path),
                        homeServerIdentityId: personalHomeRestorePoint.backup.manifest.homeServerIdentityId,
                        schemaVersion: personalHomeRestorePoint.backup.manifest.schemaVersion,
                    }),
                });
            }
        }

        const payloadRoot = preparedPayload.payloadRoot;
        const uiDir = platform === 'win32'
            ? win32Path.join(defaults.installRoot, 'ui-web', 'current')
            : join(defaults.installRoot, 'ui-web', 'current');
        const uiDeployment = await resolvePayloadUiDeployment({
            payloadRoot, platform, previousStateText: previousInstallState.previousStateText,
        });
        const existingEnvTextRaw = previousInstallState.previousEnvText ?? '';
        const normalizedExistingEnvText = params.purpose?.kind === 'personal-home'
            ? removeLegacyPersonalHomePublicOrigin(existingEnvTextRaw, params.purpose.canonicalServerUrl)
            : existingEnvTextRaw;
        const relayPolicyOverride = String(params.env?.HAPPIER_IROH_RELAY_POLICY ?? '').trim().toLowerCase();
        const existingEnvText = params.purpose?.kind === 'personal-home'
            && (relayPolicyOverride === 'automatic' || relayPolicyOverride === 'disabled')
            && !Object.prototype.hasOwnProperty.call(params.env ?? {}, 'HAPPIER_IROH_RELAY_URLS')
            ? removeEnvironmentAssignments(normalizedExistingEnvText, new Set(['HAPPIER_IROH_RELAY_URLS']))
            : normalizedExistingEnvText;
        const existingEnv = parseEnvText(existingEnvText);
        const existingPortRaw = String(existingEnv.PORT ?? '').trim();
        const overridePortRaw = String((params.env ?? {}).PORT ?? '').trim();
        const configuredPortRaw = overridePortRaw || existingPortRaw;
        const configuredPort = configuredPortRaw && Number.isInteger(Number.parseInt(configuredPortRaw, 10))
            ? Number.parseInt(configuredPortRaw, 10)
            : null;
        const resolvedPort = await resolveNonCollidingRelayPort({
            platform,
            mode,
            channel: params.channel,
            homeDir,
            defaultPort: defaults.serverPort,
            configuredPort,
            explicitConfiguredPort: Boolean(overridePortRaw),
            // The verified legacy source already owns this port during root relocation.
            installRoot: platform === 'win32' ? defaults.installRoot : incumbentInstallRoot,
        });
        const savedDataDir = resolveManagedServerLightPathEnvValue(
            existingEnv, 'HAPPIER_SERVER_LIGHT_DATA_DIR', 'HAPPY_SERVER_LIGHT_DATA_DIR',
        ).trim();
        const storageSourceRoot = rootMigrationSource?.sourceInstallRoot ?? resolveInterruptedRelayStorageSourceRoot({
            platform, mode, channel: defaults.channel, homeDir, installRoot: defaults.installRoot, savedDataDir,
            state: tryParseJsonObject(previousInstallState.previousStateText ?? ''),
        });
        const rebaseStoragePath = (path: string): string => storageSourceRoot
            ? rebaseMovedRelayStoragePath(path, storageSourceRoot, defaults.installRoot, platform)
            : path;
        const renderedDataDir = rebaseStoragePath(savedDataDir) || defaults.dataDir;
        const renderedFilesDir = rebaseStoragePath(resolveManagedServerLightPathEnvValue(
            existingEnv, 'HAPPIER_SERVER_LIGHT_FILES_DIR', 'HAPPY_SERVER_LIGHT_FILES_DIR',
        ).trim()) || join(renderedDataDir, 'files');
        const renderedDbDir = rebaseStoragePath(resolveManagedServerLightPathEnvValue(
            existingEnv, 'HAPPIER_SERVER_LIGHT_DB_DIR', 'HAPPY_SERVER_LIGHT_DB_DIR',
        ).trim()) || join(renderedDataDir, 'pglite');
        const relocatedDatabaseUrl = storageSourceRoot
            ? rebaseRelaySqliteDatabaseUrl(existingEnv.DATABASE_URL, platform, rebaseStoragePath)
            : undefined;
        startupReceiptPath = join(renderedDataDir, 'startup-receipt.json');
        const baseEnvText = renderSelfHostServerEnvText({
            port: resolvedPort,
            host: defaults.serverHost,
            dataDir: renderedDataDir,
            filesDir: renderedFilesDir,
            dbDir: renderedDbDir,
            uiDir,
            uiDeploymentId: uiDeployment?.deploymentId,
            serverBinDir: dirname(installServerBinaryPath),
            platform,
            env: { ...process.env, ...params.env },
        });
        const preservedClosedSignup = params.purpose?.kind === 'personal-home'
            && readEffectivePersonalHomeSignupPolicy(existingEnvText) === 'disabled';
        const personalHomeEnv = params.purpose?.kind === 'personal-home'
            ? renderPersonalHomeRuntimeEnv({
                spec: createPersonalHomeRuntimeSpec({ canonicalServerUrl: params.purpose.canonicalServerUrl }),
                port: resolvedPort,
                overrides: {
                    ...(params.env ?? {}),
                    ...(preservedClosedSignup ? { AUTH_ANONYMOUS_SIGNUP_ENABLED: '0' } : {}),
                },
                baseEnv: existingEnv,
                releaseChannel: params.channel,
            })
            : null;
        // Home device approval is owned by the Home auth/enrollment path. It is
        // intentionally not part of the Personal Home fixed renderer, but a
        // process-level setting must survive the first managed env write when
        // no prior server.env exists. Preserve an existing file value above;
        // only carry the inherited setting when the file has no assignment.
        const approvalKey = 'HAPPIER_HOME_DEVICE_APPROVAL_REQUIRED';
        const inheritedApproval = params.purpose?.kind === 'personal-home'
            && !Object.prototype.hasOwnProperty.call(existingEnv, approvalKey)
            && Object.prototype.hasOwnProperty.call(process.env, approvalKey)
            ? String(process.env[approvalKey] ?? '')
            : null;
        // A Personal Home is a server the CLI runs for this user, not a deliberately self-hosted
        // one, so it stays out of the anonymous instance heartbeat unless its server.env opts in.
        const instancePing = params.purpose?.kind === 'personal-home'
            ? existingEnv.HAPPIER_INSTANCE_PING ?? '0'
            : null;
        const envText = mergeSelfHostServerEnvText({
            baseEnvText,
            existingEnvText,
            overrides: {
                ...(relocatedDatabaseUrl ? { DATABASE_URL: relocatedDatabaseUrl } : {}),
                // Keep the managed migration bundle separate from custom storage locations.
                HAPPIER_SQLITE_MIGRATIONS_DIR: migrationsDir,
                ...(params.env ?? {}),
                ...(personalHomeEnv ?? {}),
                ...(params.purpose ? { [MANAGED_RELAY_PURPOSE_ENV]: params.purpose.kind } : {}),
                ...(inheritedApproval !== null ? { [approvalKey]: inheritedApproval } : {}),
                ...(instancePing !== null ? { HAPPIER_INSTANCE_PING: instancePing } : {}),
                PORT: String(resolvedPort),
            },
        });
        const state: Omit<PersonalHomeUpdateCandidateState, 'purpose'> & { purpose?: ManagedRelayPurpose } = {
            channel: params.channel,
            mode,
            version: typeof params.version === 'string' && params.version.trim() ? params.version.trim() : null,
            updatedAt: new Date().toISOString(),
            ...(params.purpose ? { purpose: params.purpose } : {}),
            ...(uiDeployment ? {
                uiDeploymentDigest: uiDeployment.digest,
                uiDeploymentId: uiDeployment.deploymentId,
            } : {}),
        };
        let selectedPayloadRoot = payloadRoot;
        if (pendingPersonalHomeUpdateRecoveryRecord && personalHomeUpdateLayout && params.purpose?.kind === 'personal-home') {
            selectedPayloadRoot = join(previousInstallState.backupRoot, 'candidate');
            payloadWriteDirectory = previousInstallState.backupRoot;
            const payload = await stagePersonalHomeUpdateCandidate({
                payloadRoot, serverBinaryName, backupRoot: previousInstallState.backupRoot,
                linkWebAssets: preparedPayload.cleanupPath !== null || params.disposableServerPayload === true,
            });
            payloadWriteDirectory = undefined;
            const nextPersonalHomeUpdateRecoveryRecord = Object.freeze({
                ...pendingPersonalHomeUpdateRecoveryRecord,
                candidate: {
                    envText,
                    state: { ...state, purpose: params.purpose },
                    payload,
                },
            } satisfies PersonalHomeUpdateRecoveryRecordV1);
            personalHomeUpdateRecoveryRecord = nextPersonalHomeUpdateRecoveryRecord;
            await writePersonalHomeUpdateRecoveryRecord(personalHomeUpdateLayout, nextPersonalHomeUpdateRecoveryRecord);
            pendingPersonalHomeUpdateRecoveryRecord = null;
        }

        if (params.purpose?.kind === 'personal-home' && rootMigrationSource) {
            // The source root, its payload/configuration, and its persisted classification stay
            // untouched until the exact candidate and rollback facts above are durable. The root
            // move is the first incumbent-runtime mutation after that boundary.
            const migrated = await migrateInstallRootAfterCandidateBoundary();
            ownedRootMigration = migrated.owned;
            legacyRootMigration = migrated.legacy;
            restoreInstallRoot = ownedRootMigration?.originalInstallRoot
                ?? legacyRootMigration?.originalInstallRoot
                ?? incumbentInstallRoot;
            personalHomeUpdateLayout = await resolvePersonalHomeRuntimeLayoutForInstallRoot({
                platform,
                mode,
                channel: params.channel,
                homeDir,
                installRoot: defaults.installRoot,
            });
            if (personalHomeUpdateRecoveryRecord && personalHomeRestorePoint) {
                if (!params.openPersonalHomeRestorePoint) {
                    throw new Error('[relay-runtime] Personal Home update recovery requires the canonical restore-point owner');
                }
                const references = resolvePersonalHomeUpdateRecoveryReferences({
                    layout: personalHomeUpdateLayout,
                    record: personalHomeUpdateRecoveryRecord,
                });
                personalHomeRestorePoint = null;
                personalHomeRestorePoint = await params.openPersonalHomeRestorePoint({
                    archivePath: references.restorePointPath,
                    expectedHomeServerIdentityId: personalHomeUpdateRecoveryRecord.restorePoint.homeServerIdentityId,
                    schemaVersion: personalHomeUpdateRecoveryRecord.restorePoint.schemaVersion,
                    layout: personalHomeUpdateLayout,
                });
            }
        }

        if (params.purpose?.kind === 'personal-home' && !personalHomeUpdateRecoveryRecord && params.createPersonalHomeRestorePoint) {
            const previousState = tryParseJsonObject(previousInstallState.previousStateText ?? '');
            await mkdir(dirname(statePath), { recursive: true });
            await writeJsonFile(statePath, {
                ...(previousState ?? {}),
                purpose: params.purpose,
            });
        }

        await mkdir(defaults.installRoot, { recursive: true });
        await mkdir(defaults.configDir, { recursive: true });
        await mkdir(defaults.dataDir, { recursive: true });
        await mkdir(filesDir, { recursive: true });
        await mkdir(dbDir, { recursive: true });
        await mkdir(defaults.logDir, { recursive: true });

        const migrationsSourceDir = join(selectedPayloadRoot, 'bin', 'prisma', 'sqlite', 'migrations');
        payloadWriteDirectory = migrationsDir;
        await mkdir(migrationsDir, { recursive: true });
        if (existsSync(migrationsSourceDir)) {
            await copyDirectoryContents({
                sourceDir: migrationsSourceDir,
                destDir: migrationsDir,
            });
        }
        payloadWriteDirectory = defaults.installRoot;
        await installPersistentPayload({
            sourceDir: selectedPayloadRoot,
            destDir: defaults.installRoot,
            executablePath: installServerBinaryPath,
            consumeSource: params.disposableServerPayload && selectedPayloadRoot === payloadRoot
                && previousInstallState.payloadBackupDir === null,
            linkWebAssets: selectedPayloadRoot !== payloadRoot
                || (params.purpose?.kind === 'personal-home'
                    && (preparedPayload.cleanupPath !== null || params.disposableServerPayload)),
        });
        payloadWriteDirectory = undefined;
        await installBinaryShim({
            platform,
            sourcePath: installServerBinaryPath,
            destPath: join(defaults.binDir, serverBinaryName),
        });
        await writeOwnerOnlyTextFile(configEnvPath, envText);
        const env = parseEnvText(envText);
        const migrationEnv = {
            ...env,
            [PERSONAL_HOME_UPDATER_FORWARD_RECOVERY_CAPABILITY_ENV]: PERSONAL_HOME_UPDATER_FORWARD_RECOVERY_CAPABILITY,
            ...(personalHomeUpdateRecoveryRecord ? { [SERVER_STARTUP_RECEIPT_NONCE_ENV]: startupReceiptNonce } : {}),
        };
        candidateEnv = migrationEnv;
        const provider = String(env.HAPPIER_DB_PROVIDER ?? env.HAPPY_DB_PROVIDER ?? 'sqlite').trim().toLowerCase();
        if (provider === 'pglite') {
            const directory = expandHomeDirPath(
                resolveManagedServerLightPathEnvValue(
                    migrationEnv, 'HAPPIER_SERVER_LIGHT_DB_DIR', 'HAPPY_SERVER_LIGHT_DB_DIR',
                ).trim(),
                migrationEnv,
                platform,
            ) || renderedDbDir;
            candidatePglite = { directory, initiallyPg19: false };
            const release = await acquirePgliteDirLock(directory, { purpose: 'relay install:pre-migration' });
            try {
                candidatePglite.initiallyPg19 = await readPgliteFormat(release.databaseDir) === '19';
                await recoverPgliteFormatPublication(release.databaseDir);
            } finally {
                await release();
            }
        }
        const candidateMigrationsDir = provider === 'mysql'
            ? join(defaults.installRoot, 'bin', 'prisma', 'mysql', 'migrations')
            : provider === 'sqlite'
                ? env.HAPPIER_SQLITE_MIGRATIONS_DIR || migrationsDir
                : join(defaults.installRoot, 'bin', 'prisma', 'migrations');
        candidateIrreversibleMigrations = RELAY_RUNTIME_IRREVERSIBLE_MIGRATIONS.filter(
            ({ name }) => existsSync(join(candidateMigrationsDir, name)),
        );
        await runInstalledRelayRuntimeMigrations({
            serverBinaryPath: installServerBinaryPath,
            installRoot: defaults.installRoot,
            env: migrationEnv,
            platform,
            onDatabaseUpgradeLine: params.onDatabaseUpgradeLine,
            onInstallProgress: params.onInstallProgress,
            runMigrationCommand: params.runMigrationCommand,
        });

        await protectRelayRuntimeData(renderedDataDir, platform);
        await rm(startupReceiptPath, { force: true });
        const serviceSpec = buildRelayRuntimeServiceSpec({
            serviceName,
            installRoot: defaults.installRoot,
            serverBinaryPath: installServerBinaryPath,
            env: {
                ...env,
                [PERSONAL_HOME_UPDATER_FORWARD_RECOVERY_CAPABILITY_ENV]: PERSONAL_HOME_UPDATER_FORWARD_RECOVERY_CAPABILITY,
                [SERVER_STARTUP_RECEIPT_PATH_ENV]: startupReceiptPath,
                [SERVER_STARTUP_RECEIPT_NONCE_ENV]: startupReceiptNonce,
            },
            stdoutPath,
            stderrPath,
        });
        const definition = buildServiceDefinition({
            backend,
            homeDir,
            spec: serviceSpec,
        });
        const plan = planServiceAction({
            backend,
            action: 'install',
            label: serviceSpec.label,
            definition,
            persistent: true,
        });
        candidateServiceActivationAttempted = params.runServiceCommands !== false;
        if (candidateServiceActivationAttempted) params.onInstallProgress?.('start');
        await applyServicePlan(plan, {
            runCommands: params.runServiceCommands !== false,
        });

        const baseUrl = resolveConfiguredSelfHostBaseUrl({
            fallbackBaseUrl: `http://${defaults.serverHost}:${defaults.serverPort}`,
            envText,
        });
        if (params.skipHealthCheck !== true && params.runServiceCommands !== false) {
            const baseUrlObject = new URL(baseUrl);
            const result = await checkRelayRuntimeHealth({
                host: baseUrlObject.hostname,
                port: Number.parseInt(baseUrlObject.port, 10),
                timeoutMs: resolveRelayRuntimeInstallHealthcheckTimeoutMs(),
                probePortOpen: async ({ host, port, timeoutMs }) => await probePortOpen({ host, port, timeoutMs }),
                fetchJson: async ({ url, timeoutMs }) => await fetchJson({ url, timeoutMs }),
            });
            if (!result.reachable) {
                throw new Error(`[relay-runtime] relay runtime did not become healthy (${result.url}); its logs are in ${dirname(stderrPath)}`);
            }
            const startupReceipt = await waitForRelayRuntimeStartupReceipt({
                path: startupReceiptPath,
                nonce: startupReceiptNonce,
            });
            if (params.purpose?.kind === 'personal-home') {
                if (
                    startupReceipt.host !== baseUrlObject.hostname
                    || startupReceipt.host !== '127.0.0.1'
                    || startupReceipt.port !== Number.parseInt(baseUrlObject.port, 10)
                ) {
                    throw new Error('[relay-runtime] Personal Home startup listener does not match its stable loopback origin');
                }
                if (personalHomeUpdateRecoveryRecord && personalHomeUpdateLayout) {
                    if (!startupReceipt.readiness
                        || startupReceipt.readiness.homeServerIdentityId !== personalHomeUpdateRecoveryRecord.restorePoint.homeServerIdentityId) {
                        throw new Error('[relay-runtime] Personal Home update startup receipt did not authenticate the expected Home identity');
                    }
                    personalHomeUpdateRecoveryRecord = Object.freeze({
                        ...personalHomeUpdateRecoveryRecord,
                        phase: 'activated',
                        activation: {
                            nonce: startupReceipt.nonce,
                            pid: startupReceipt.pid,
                            host: startupReceipt.host,
                            port: startupReceipt.port,
                            readiness: startupReceipt.readiness,
                        },
                    });
                    await writePersonalHomeUpdateRecoveryRecord(personalHomeUpdateLayout, personalHomeUpdateRecoveryRecord);
                }
            }
        }

        if (
            personalHomeRestorePoint
            && params.personalHomeRestoreHooks?.verifyIdentity
            && !(await params.personalHomeRestoreHooks.verifyIdentity(personalHomeRestorePoint.backup.manifest))
        ) {
            throw new Error('[relay-runtime] Personal Home identity verification failed after activation');
        }

        // Status commands without administrator rights cannot read server.env.
        await writeJsonFile(statePath, { ...state, baseUrl });
        if (personalHomeUpdateRecoveryRecord && personalHomeUpdateLayout) {
            personalHomeUpdateRecoveryRecord = Object.freeze({ ...personalHomeUpdateRecoveryRecord, phase: 'committed' });
            await writePersonalHomeUpdateRecoveryRecord(personalHomeUpdateLayout, personalHomeUpdateRecoveryRecord);
        }
        candidateStateCommitted = true;
        if (personalHomeRestorePoint) {
            await personalHomeRestorePoint.dispose();
            personalHomeRestorePoint = null;
        }
        if (personalHomeUpdateLayout && personalHomeUpdateRecoveryRecord) {
            await removePersonalHomeUpdateRecoveryRecord(personalHomeUpdateLayout);
            personalHomeUpdateRecoveryRecord = null;
        }

        return {
            baseUrl,
            version: state.version,
        };
    } catch (error) {
        if (candidateStateCommitted) throw error;
        error = await wrapFirstPartyReleaseSourceError({ error, writeDirectory: payloadWriteDirectory });
        const candidateMayHaveAcceptedWrites = personalHomeUpdateRecoveryRecord?.phase === 'activated';
        const candidateActivationAmbiguous = personalHomeUpdateRecoveryRecord?.phase === 'prepared';
        if (candidateActivationAmbiguous && !candidateServiceActivationAttempted && personalHomeUpdateRecoveryRecord && personalHomeUpdateLayout) {
            const update = { layout: personalHomeUpdateLayout, record: personalHomeUpdateRecoveryRecord };
            const previous = await readPreviousPersonalHomeVersion(update);
            if (previous) {
                preserveRecoveryArtifacts = true;
                await reconcileInterruptedPersonalHomeUpdate({ ...interruptedUpdateContext, ...update, goBack: true })
                    .catch((goBackFailure: unknown) => { throw createInterruptedUpdateError('retry_exact_candidate', error, { goBackFailure, previous }); });
                throw new PersonalHomeUpdateReturnedError(error, previous.version);
            }
        }
        if (!candidateMayHaveAcceptedWrites && !candidateActivationAmbiguous) {
            await rm(startupReceiptPath, { force: true }).catch(() => undefined);
        }
        const rollbackFailures: RelayRuntimeInstallRollbackFailure[] = [];
        let rollbackCanProceed = !candidateMayHaveAcceptedWrites && !candidateActivationAmbiguous;

        if (candidateServiceActivationAttempted || candidateMayHaveAcceptedWrites || candidateActivationAmbiguous) {
            try {
                const candidateStopSpec = buildRelayRuntimeServiceSpec({
                    serviceName,
                    installRoot: defaults.installRoot,
                    serverBinaryPath: installServerBinaryPath,
                    env: {},
                    stdoutPath,
                    stderrPath,
                });
                const candidateStopDefinition = buildServiceDefinition({
                    backend,
                    homeDir,
                    spec: candidateStopSpec,
                });
                const candidateStopPlan = planServiceAction({
                    backend,
                    action: candidateMayHaveAcceptedWrites || candidateActivationAmbiguous ? 'quarantine' : 'stop',
                    label: candidateStopSpec.label,
                    definitionPath: candidateStopDefinition.path,
                    persistent: true,
                });
                await applyServicePlan(candidateStopPlan, { runCommands: params.runServiceCommands !== false });
                await params.assertPersonalHomeStopped?.();
            } catch (rollbackError) {
                rollbackFailures.push({ phase: 'candidate_stop', error: rollbackError });
                rollbackCanProceed = false;
            }
        }

        if (candidateMayHaveAcceptedWrites || candidateActivationAmbiguous) {
            preserveRecoveryArtifacts = true;
            throw createInterruptedUpdateError('retry_exact_candidate', error, {
                stopFailure: rollbackFailures[0]?.error,
                previous: personalHomeUpdateRecoveryRecord && personalHomeUpdateLayout
                    ? await readPreviousPersonalHomeVersion({ layout: personalHomeUpdateLayout, record: personalHomeUpdateRecoveryRecord }).catch(() => null)
                    : null,
            });
        }

        if (rollbackCanProceed && candidateEnv) {
            try {
                if (candidatePglite) {
                    const { directory, initiallyPg19 } = candidatePglite;
                    const release = await acquirePgliteDirLock(directory, { purpose: 'relay install:rollback check' });
                    try {
                        const format = await recoverPgliteFormatPublication(release.databaseDir);
                        if (format === '19' && !initiallyPg19) {
                            throw new Error(
                                `[relay-runtime] PG19 is active at ${directory}. Retry this runtime or use the existing restore authority with the retained PG17 backup. The previous binary was not restored.`,
                            );
                        }
                    } finally {
                        await release();
                    }
                }
                for (const migration of candidateIrreversibleMigrations) {
                    await assertIrreversibleMigrationRollbackAllowed({
                        migration,
                        platform,
                        installRoot: defaults.installRoot,
                        env: candidateEnv,
                        runCommand: params.runMigrationAppliedCheckCommand,
                    });
                }
            } catch (rollbackError) {
                rollbackFailures.push({ phase: 'irreversible_boundary', error: params.purpose?.kind === 'personal-home' && candidatePglite
                    ? new Error('a Home with a PGlite database keeps no copy of its data from before an update; only trying the update again is possible', { cause: rollbackError })
                    : rollbackError });
                rollbackCanProceed = false;
            }
        }

        if (rollbackCanProceed && previousInstallState) {
            try {
                await restoreRelayRuntimeInstallState({
                    platform,
                    payloadDir: defaults.installRoot,
                    shimPath: join(defaults.binDir, serverBinaryName),
                    migrationsDir,
                    envPath: configEnvPath,
                    statePath,
                    payloadBackupDir: previousInstallState.payloadBackupDir,
                    migrationsBackupDir: previousInstallState.migrationsBackupDir,
                    previousEnvText: previousInstallState.previousEnvText,
                    previousStateText: previousInstallState.previousStateText,
                });
            } catch (rollbackError) {
                rollbackFailures.push({ phase: 'runtime_restore', error: rollbackError });
                rollbackCanProceed = false;
            }
        }

        if (rollbackCanProceed && personalHomeRestorePoint) {
            try {
                const restoreResult = await personalHomeRestorePoint.restore(params.personalHomeRestoreHooks ?? {});
                personalHomeRestoreRollbackPaths = restoreResult.rollbackPaths;
                if (restoreResult.outcome !== 'restored') {
                    throw new Error(`[relay-runtime] Personal Home restore did not complete (${restoreResult.outcome})${restoreResult.error ? `: ${restoreResult.error}` : ''}`);
                }
            } catch (rollbackError) {
                rollbackFailures.push({ phase: 'personal_home_restore', error: rollbackError });
                rollbackCanProceed = false;
            }
        }

        if (rollbackCanProceed && previousInstallState && (ownedRootMigration || legacyRootMigration) && params.runServiceCommands !== false) {
            try {
                const migratedRollbackSpec = buildRelayRuntimeServiceSpec({
                    serviceName,
                    installRoot: defaults.installRoot,
                    serverBinaryPath: join(defaults.installRoot, 'bin', serverBinaryName),
                    env: {},
                    stdoutPath,
                    stderrPath,
                });
                const migratedRollbackDefinition = buildServiceDefinition({
                    backend,
                    homeDir,
                    spec: migratedRollbackSpec,
                });
                const migratedRollbackPlan = planServiceAction({
                    backend,
                    action: 'uninstall',
                    label: migratedRollbackSpec.label,
                    definitionPath: migratedRollbackDefinition.path,
                    persistent: true,
                });
                await applyServicePlan(migratedRollbackPlan, { runCommands: true });
                await rm(migratedRollbackDefinition.path, { force: true }).catch(() => undefined);
            } catch (rollbackError) {
                rollbackFailures.push({ phase: 'service_restore', error: rollbackError });
                rollbackCanProceed = false;
            }
        }

        if (rollbackCanProceed) {
            for (const migration of [ownedRootMigration, legacyRootMigration]) {
                if (!migration) continue;
                try {
                    await rollbackRelayRuntimeInstallRootMigration(migration);
                } catch (rollbackError) {
                    rollbackFailures.push({ phase: 'install_root_restore', error: rollbackError });
                    rollbackCanProceed = false;
                    break;
                }
            }
        }

        if (rollbackCanProceed && previousInstallState && !ownedRootMigration && !legacyRootMigration) {
            try {
                if (previousServiceDefinitionExisted && previousInstallState.hasRestorableServerBinary) {
                    const restoreEnv = parseEnvText(previousInstallState.previousEnvText ?? '');
                    const previousPurpose = resolvePersistedManagedRelayPurpose(
                        tryParseJsonObject(previousInstallState.previousStateText ?? ''),
                    );
                    const requiresPersonalHomeReceipt = params.purpose?.kind === 'personal-home'
                        && previousPurpose?.kind !== 'generic';
                    const rollbackReceiptNonce = requiresPersonalHomeReceipt ? randomUUID() : '';
                    const rollbackDataDir = String(
                        restoreEnv.HAPPIER_SERVER_LIGHT_DATA_DIR
                        ?? restoreEnv.HAPPY_SERVER_LIGHT_DATA_DIR
                        ?? defaults.dataDir,
                    ).trim();
                    const rollbackReceiptPath = join(rollbackDataDir, 'startup-receipt.json');
                    const restoreServiceEnv = requiresPersonalHomeReceipt
                        ? {
                            ...restoreEnv,
                            [SERVER_STARTUP_RECEIPT_PATH_ENV]: rollbackReceiptPath,
                            [SERVER_STARTUP_RECEIPT_NONCE_ENV]: rollbackReceiptNonce,
                        }
                        : restoreEnv;
                    if (requiresPersonalHomeReceipt) {
                        await rm(rollbackReceiptPath, { force: true });
                    }
                    const restoreSpec = buildRelayRuntimeServiceSpec({
                        serviceName,
                        installRoot: restoreInstallRoot,
                        serverBinaryPath: join(restoreInstallRoot, 'bin', serverBinaryName),
                        env: restoreServiceEnv,
                        stdoutPath,
                        stderrPath,
                    });
                    const restoreDefinition = buildServiceDefinition({
                        backend,
                        homeDir,
                        spec: restoreSpec,
                    });
                    const restorePlan = planServiceAction({
                        backend,
                        action: 'install',
                        label: restoreSpec.label,
                        definition: restoreDefinition,
                        persistent: true,
                    });
                    await applyServicePlan(restorePlan, {
                        runCommands: params.runServiceCommands !== false
                            && (params.purpose?.kind !== 'personal-home' || personalHomeWasRunning),
                    });
                    if (params.runServiceCommands !== false
                        && params.skipHealthCheck !== true
                        && (params.purpose?.kind !== 'personal-home' || personalHomeWasRunning)) {
                        const rollbackBaseUrl = resolveConfiguredSelfHostBaseUrl({
                            fallbackBaseUrl: `http://${defaults.serverHost}:${defaults.serverPort}`,
                            envText: previousInstallState.previousEnvText ?? '',
                        });
                        const rollbackBaseUrlObject = new URL(rollbackBaseUrl);
                        const rollbackHealth = await checkRelayRuntimeHealth({
                            host: rollbackBaseUrlObject.hostname,
                            port: Number.parseInt(rollbackBaseUrlObject.port, 10),
                            timeoutMs: resolveRelayRuntimeInstallHealthcheckTimeoutMs(),
                            probePortOpen: async ({ host, port, timeoutMs }) => await probePortOpen({ host, port, timeoutMs }),
                            fetchJson: async ({ url, timeoutMs }) => await fetchJson({ url, timeoutMs }),
                        });
                        if (!rollbackHealth.reachable) {
                            throw new Error(`[relay-runtime] previous relay runtime did not become healthy after rollback (${rollbackHealth.url})`);
                        }
                        if (requiresPersonalHomeReceipt) {
                            const rollbackReceipt = await waitForRelayRuntimeStartupReceipt({
                                path: rollbackReceiptPath,
                                nonce: rollbackReceiptNonce,
                            });
                            if (rollbackReceipt.host !== rollbackBaseUrlObject.hostname
                                || rollbackReceipt.host !== '127.0.0.1'
                                || rollbackReceipt.port !== Number.parseInt(rollbackBaseUrlObject.port, 10)
                                || !rollbackReceipt.readiness
                                || (personalHomeRestorePoint
                                    && rollbackReceipt.readiness.homeServerIdentityId
                                        !== personalHomeRestorePoint.backup.manifest.homeServerIdentityId)) {
                                throw new Error('[relay-runtime] previous Personal Home did not produce a fresh matching rollback receipt');
                            }
                        }
                    }
                } else if (params.runServiceCommands !== false) {
                    const rollbackSpec = buildRelayRuntimeServiceSpec({
                        serviceName,
                        installRoot: restoreInstallRoot,
                        serverBinaryPath: join(restoreInstallRoot, 'bin', serverBinaryName),
                        env: {},
                        stdoutPath,
                        stderrPath,
                    });
                    const rollbackDefinition = buildServiceDefinition({
                        backend,
                        homeDir,
                        spec: rollbackSpec,
                    });
                    const rollbackPlan = planServiceAction({
                        backend,
                        action: 'uninstall',
                        label: rollbackSpec.label,
                        definitionPath: rollbackDefinition.path,
                        persistent: true,
                    });
                    await applyServicePlan(rollbackPlan, { runCommands: true });
                    if (!previousServiceDefinitionExisted) {
                        await rm(rollbackDefinition.path, { force: true }).catch(() => undefined);
                    }
                }
            } catch (rollbackError) {
                rollbackFailures.push({ phase: 'service_restore', error: rollbackError });
                rollbackCanProceed = false;
            }
        }

        if (rollbackCanProceed && personalHomeRestorePoint) {
            try {
                const finalization = await personalHomeRestorePoint.finalize();
                if (finalization.outcome !== 'finalized' && finalization.outcome !== 'none') {
                    throw new Error(`[relay-runtime] Personal Home restore finalization did not complete (${finalization.outcome})${finalization.error ? `: ${finalization.error}` : ''}`);
                }
                personalHomeRestoreRollbackPaths = undefined;
                if (personalHomeUpdateLayout && personalHomeUpdateRecoveryRecord) {
                    personalHomeUpdateRecoveryRecord = Object.freeze({ ...personalHomeUpdateRecoveryRecord, phase: 'committed' });
                    await writePersonalHomeUpdateRecoveryRecord(personalHomeUpdateLayout, personalHomeUpdateRecoveryRecord);
                }
                await personalHomeRestorePoint.dispose();
                personalHomeRestorePoint = null;
                if (personalHomeUpdateLayout && personalHomeUpdateRecoveryRecord) {
                    await removePersonalHomeUpdateRecoveryRecord(personalHomeUpdateLayout);
                    personalHomeUpdateRecoveryRecord = null;
                }
            } catch (rollbackError) {
                rollbackFailures.push({ phase: 'artifact_disposal', error: rollbackError });
                rollbackCanProceed = false;
            }
        }

        if (!rollbackCanProceed || rollbackFailures.length > 0) {
            preserveRecoveryArtifacts = true;
            throw new RelayRuntimeInstallRollbackIncompleteError(error, rollbackFailures, {
                ...(previousInstallState ? { runtimeBackupRoot: previousInstallState.backupRoot } : {}),
                ...(personalHomeRestorePoint ? { personalHomeRestorePointPath: personalHomeRestorePoint.backup.path } : {}),
                ...(personalHomeRestoreRollbackPaths ? { personalHomeRestoreRollbackPaths } : {}),
            });
        }
        if (error instanceof FirstPartyPayloadDiskSpaceError
            && personalHomeWasRunning && previousInstallState?.hasRestorableServerBinary) {
            throw error.withInstalledVersionKept();
        }
        throw error;
    } finally {
        if (preparedPayload.cleanupPath) {
            await rm(preparedPayload.cleanupPath, { recursive: true, force: true }).catch(() => undefined);
        }
        if (previousInstallState && !preserveRecoveryArtifacts) {
            await rm(previousInstallState.backupRoot, { recursive: true, force: true }).catch(() => undefined);
        }
    }
}

export async function installOrUpdateRelayRuntimeLocal(
    params: Parameters<typeof installOrUpdateRelayRuntimeLocalUnderMutationLocks>[0],
): ReturnType<typeof installOrUpdateRelayRuntimeLocalUnderMutationLocks> {
    const platform = (String(params.platform ?? '').trim() || process.platform) as NodeJS.Platform;
    const homeDir = String(params.homeDir ?? '').trim() || homedir();
    const mode = params.mode === 'system' ? 'system' : 'user';
    assertRootIfRequired({ platform, mode });
    const defaults = await resolveLocalRelayRuntimeDefaults({
        platform, mode, channel: params.channel, homeDir,
    });

    return withFirstPartyPayloadMutationLock({
        installRoot: defaults.installRoot,
        lockParentDir: dirname(defaults.installRoot),
        everyHolderRefreshes: true,
        operation: async () => {
            const rootMigrationSource = await resolveRelayRuntimeInstallRootMigrationSource({
                platform,
                mode,
                channel: params.channel,
                homeDir,
            });
            const installUnderHeldLocks = async () => {
                // Activation and recovery require the task host before incumbent cleanup or stop.
                await preflightServiceInstallAssets({ backend: resolveServiceBackend({ platform, mode }) });
                return installOrUpdateRelayRuntimeLocalUnderMutationLocks(params, rootMigrationSource, defaults);
            };
            if (params.purpose?.kind === 'personal-home') {
                // A user-mode legacy migration renames the complete install root, including its
                // persistent data directory. Lock that existing Home before the move; creating a
                // second destination lock would itself create the destination and defeat the
                // atomic rename. The lock owner releases the same token at its moved path.
                const readLayout = () => resolvePersonalHomeRuntimeLayoutForInstallRoot({
                    platform,
                    mode,
                    channel: params.channel,
                    homeDir,
                    installRoot: rootMigrationSource?.sourceInstallRoot ?? defaults.installRoot,
                });
                const sourceLayout = await readLayout();
                const destinationLayout = rootMigrationSource
                    ? await resolvePersonalHomeRuntimeLayoutForInstallRoot({
                        platform,
                        mode,
                        channel: params.channel,
                        homeDir,
                        installRoot: defaults.installRoot,
                    })
                    : sourceLayout;
                const purpose = params.purpose;
                let identityFailure: { cause: unknown } | undefined;
                return withPersonalHomeOperationAdmission({
                    request: { kind: 'upgrade' },
                    readValidatedTarget: async () => {
                        const layout = await readLayout();
                        await validateCanonicalPersonalHomeLayout(layout, {
                            homeDir,
                            installRoot: rootMigrationSource?.sourceInstallRoot ?? defaults.installRoot,
                            configDir: rootMigrationSource && mode === 'user' ? join(rootMigrationSource.sourceInstallRoot, 'config') : defaults.configDir,
                        });
                        const envText = await readFile(join(layout.configDir, 'server.env'), 'utf8').catch((error: NodeJS.ErrnoException) => error.code === 'ENOENT' ? '' : Promise.reject(error));
                        const canonicalServerUrl = parseEnvText(envText).HAPPIER_CANONICAL_SERVER_URL ?? purpose.canonicalServerUrl;
                        if (canonicalServerUrl !== purpose.canonicalServerUrl) throw new Error('Personal Home canonical origin changed before update admission.');
                        identityFailure = undefined;
                        let homeServerIdentityId: string | null = null;
                        if (existsSync(layout.databasePath)) {
                            try {
                                ({ homeServerIdentityId } = await readPersonalHomeIdentityValueFromSqlite(layout.databasePath));
                            } catch (cause) {
                                if (!params.assertPersonalHomeMutationPrecondition) throw cause;
                                // A first install can have a database before its identity exists.
                                identityFailure = { cause };
                            }
                        }
                        return { layout, canonicalServerUrl, homeServerIdentityId };
                    },
                    isHomeRunning: async () => params.readPersonalHomeWasRunning ? await params.readPersonalHomeWasRunning() : false,
                    ...(rootMigrationSource && sourceLayout.dataDir !== destinationLayout.dataDir ? { movedToDataDir: destinationLayout.dataDir } : {}),
                }, async () => {
                    const continuingBootstrapInstall = await params.assertPersonalHomeMutationPrecondition?.();
                    if (identityFailure && !continuingBootstrapInstall) throw identityFailure.cause;
                    return installUnderHeldLocks();
                });
            }
            return installUnderHeldLocks();
        },
    });
}
