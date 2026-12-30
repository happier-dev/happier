import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { homedir, userInfo } from 'node:os';
import { basename, join, win32 as win32Path } from 'node:path';

import { listPublicReleaseRingLabels, normalizePublicReleaseRingId, resolvePublicReleaseRingLabelForId, type PublicReleaseRingLabel } from '@happier-dev/release-runtime/releaseRings';

import { resolveDaemonServiceNamespace } from '../../service/daemonServiceNamespace.js';
import { resolveLaunchdServiceDomain } from '../../service/launchd.js';
import { isBenignServiceAbsenceFailure } from '../../service/manager.js';
import { resolveHappyHomeDirFromEnvironment } from '../../agents/resolveHappyHomeDir.js';
import { readWindowsScheduledTaskStatuses, runWindowsScheduledTaskQuery } from '../../service/runWindowsScheduledTaskQuery.js';
import { readDefaultManagedReleaseChannelSync } from '../../firstPartyRuntime/defaultReleaseChannelState.js';
import { buildListWindowsScheduledTaskFolderPowerShellCommand, parseWindowsScheduledTaskFolderPowerShellJson, splitQualifiedWindowsScheduledTaskName, parseWindowsScheduledTaskDefinitionFromXml, parseWindowsScheduledTaskDefinitionFromTaskToRun, isWindowsScheduledTaskLauncherActionExpected, type WindowsScheduledTaskDefinition } from '../../service/windows.js';
import { resolveInstalledWindowsServiceLauncherPaths, resolvePackagedWindowsServiceLauncherInstallSpec, validateWindowsServiceLauncherPe, type WindowsServiceLauncherInstallSpec } from '../../service/windowsLauncher.js';
import {
    listKnownServiceDefinitionFiles,
    parseLaunchdPlist,
    parseSystemdUnit,
    parseWindowsScheduledTaskWrapperPs1,
    readLaunchdLoadedStatus,
    readLaunchdServiceEnabled,
    readSystemdUnitStatus,
    resolveDaemonServiceTargetMode,
    type ParsedLaunchdPlist,
    type ParsedSystemdUnit,
    type ParsedWindowsScheduledTaskWrapperPs1,
    type ServiceDefinitionFile,
    type ServiceDiscoveryRoot,
} from '../../service/discovery/index.js';
import type {
    HappierService,
    HappierServiceBackend,
    HappierServiceInventory,
    HappierServicePlatform,
    HappierServiceTargetMode,
    HappierServiceType,
    HappierServiceVerification,
} from '../types.js';

type ServiceDefinition =
    | ParsedLaunchdPlist
    | ParsedSystemdUnit
    | ParsedWindowsScheduledTaskWrapperPs1;

type DiscoverFs = Readonly<{
    readFile?: typeof readFile;
}>;

type DiscoverCommandRunner = Readonly<{
    run?: (input: Readonly<{ cmd: string; args: readonly string[] }>) => string | null | Readonly<{
        stdout: string;
        stderr?: string;
        status: number | null;
        error?: unknown;
    }>;
}>;

type DiscoveredServiceIdentity = Readonly<{
    serviceType: HappierServiceType;
    targetMode: HappierServiceTargetMode;
    ring: PublicReleaseRingLabel | null;
    instanceId: string | null;
    serviceInstanceId?: string | null;
}>;

const alphaDaemonServiceNamespace = resolveDaemonServiceNamespace('alpha');
const daemonServicePrefixes = [resolveDaemonServiceNamespace('stable'), alphaDaemonServiceNamespace]
    .flatMap(({ launchd, unit }) => [launchd, unit]);
const publicRingLabels: ReadonlySet<string> = new Set(listPublicReleaseRingLabels());
const SELF_HOST_LAUNCHD_LABEL_PREFIX = 'happier-server';
const STACK_LABEL_PREFIX = 'dev.happier.stack';
const WINDOWS_SYSTEM_HAPPIER_SERVICES_DIR = 'C:\\ProgramData\\happier\\services';
const EXECUTABLE_NAMES = new Set(['happier', 'hprev', 'hdev', 'halpha', 'hstack', 'happier-server']);
const JAVASCRIPT_RUNTIME_NAMES = new Set(['node', 'node.exe', 'bun', 'bun.exe']);

function normalizePlatform(platform: string | undefined): HappierServicePlatform {
    if (platform === 'darwin' || platform === 'linux' || platform === 'win32') {
        return platform;
    }
    return process.platform === 'darwin' || process.platform === 'linux' || process.platform === 'win32'
        ? process.platform
        : 'linux';
}

function resolveUserHomeDir(processEnv: NodeJS.ProcessEnv): string {
    const explicit = String(processEnv.HAPPIER_DAEMON_SERVICE_USER_HOME_DIR ?? '').trim();
    if (explicit) return explicit;
    const envHome = String(processEnv.HOME ?? processEnv.USERPROFILE ?? '').trim();
    if (envHome) return envHome;
    try {
        const fromUserInfo = String(userInfo().homedir ?? '').trim();
        if (fromUserInfo) return fromUserInfo;
    } catch {
        // ignore
    }
    return homedir();
}

function resolveDefaultRoots(params: Readonly<{
    platform: HappierServicePlatform;
    processEnv: NodeJS.ProcessEnv;
}>): readonly ServiceDiscoveryRoot[] {
    const userHomeDir = resolveUserHomeDir(params.processEnv);
    const explicitHappierHomeDir = String(params.processEnv.HAPPIER_DAEMON_SERVICE_HAPPIER_HOME_DIR ?? '').trim();
    const happierHomeDir = explicitHappierHomeDir || resolveHappyHomeDirFromEnvironment(params.processEnv, normalizePublicReleaseRingId(params.processEnv.HAPPIER_PUBLIC_RELEASE_CHANNEL) || 'stable');
    if (params.platform === 'darwin') {
        return [
            { path: join(userHomeDir, 'Library', 'LaunchAgents'), scope: 'user' },
            { path: join('/Library', 'LaunchDaemons'), scope: 'system' },
        ];
    }
    if (params.platform === 'win32') {
        return [
            { path: join(happierHomeDir, 'services'), scope: 'user' },
            { path: WINDOWS_SYSTEM_HAPPIER_SERVICES_DIR, scope: 'system' },
        ];
    }
    return [
        { path: join(userHomeDir, '.config', 'systemd', 'user'), scope: 'user' },
        { path: join('/etc', 'systemd', 'system'), scope: 'system' },
    ];
}

function parseReleaseRingLabel(raw: string | null | undefined): PublicReleaseRingLabel | null {
    const normalized = String(raw ?? '').trim().toLowerCase();
    if (publicRingLabels.has(normalized)) return normalized as PublicReleaseRingLabel;
    return null;
}

function splitLabelAfterPrefix(label: string, prefix: string): string[] {
    const remainder = label === prefix ? '' : label.startsWith(`${prefix}.`) ? label.slice(prefix.length + 1) : '';
    return remainder.split('.').map((value) => value.trim()).filter(Boolean);
}

/**
 * The ring a default-following service runs, resolved the way the service itself does: the ring its
 * definition's env names (the service owner writes `HAPPIER_PUBLIC_RELEASE_CHANNEL`), else the
 * default release channel of its Happier home (`default-cli-release-channel.json`, `stable` when
 * none is recorded). Never `null`, so ring-scoped consumers (R12 convergence) see this service.
 */
function resolveDefaultFollowingServiceRing(definition: ServiceDefinition): PublicReleaseRingLabel {
    const envRing = parseReleaseRingLabel(definition.env.HAPPIER_PUBLIC_RELEASE_CHANNEL);
    if (envRing) return envRing;
    const happierHomeDir = String(definition.env.HAPPIER_HOME_DIR ?? '').trim();
    if (!happierHomeDir) return 'stable';
    return resolvePublicReleaseRingLabelForId(readDefaultManagedReleaseChannelSync({ processEnv: { HAPPIER_HOME_DIR: happierHomeDir } }));
}

function readDaemonLabel(label: string) {
    const prefix = daemonServicePrefixes
        .find((candidate) => label === candidate || label.startsWith(`${candidate}.`));
    if (!prefix) return null;
    const parts = splitLabelAfterPrefix(label, prefix);
    const isAlphaService = prefix === alphaDaemonServiceNamespace.launchd || prefix === alphaDaemonServiceNamespace.unit;
    const labelRing = parts.length > 1 && (isAlphaService ? parts[0] === 'alpha' : parts[0] !== 'alpha')
        ? parseReleaseRingLabel(parts[0]) : null;
    return { parts, isAlphaService, labelRing };
}

function resolveDaemonIdentity(label: string, definition: ServiceDefinition): DiscoveredServiceIdentity | null {
    const daemonLabel = readDaemonLabel(label);
    if (!daemonLabel) return null;
    const { parts, isAlphaService, labelRing } = daemonLabel;
    const serviceInstanceId = (labelRing ? parts.slice(1) : parts).join('.') || 'default';
    const targetMode = resolveDaemonServiceTargetMode(
        definition.env.HAPPIER_DAEMON_SERVICE_TARGET_MODE,
        serviceInstanceId === 'default' ? 'default-following' : 'pinned',
    );

    if (targetMode === 'default-following') {
        return {
            serviceType: 'daemon',
            targetMode,
            ring: isAlphaService ? 'alpha' : resolveDefaultFollowingServiceRing(definition),
            instanceId: null,
            serviceInstanceId,
        };
    }

    const envRing = parseReleaseRingLabel(definition.env.HAPPIER_PUBLIC_RELEASE_CHANNEL);
    const ring = isAlphaService ? 'alpha' : envRing ?? labelRing ?? 'stable';
    const instanceId = String(
        definition.env.HAPPIER_ACTIVE_SERVER_ID ?? serviceInstanceId,
    ).trim() || 'cloud';

    return {
        serviceType: 'daemon',
        targetMode,
        ring,
        instanceId,
        serviceInstanceId,
    };
}

function resolveSelfHostIdentity(label: string, definition: ServiceDefinition): DiscoveredServiceIdentity | null {
    if (!label.startsWith(SELF_HOST_LAUNCHD_LABEL_PREFIX)) return null;

    const remainder = label.slice(SELF_HOST_LAUNCHD_LABEL_PREFIX.length).replace(/^[._-]+/u, '');
    const parts = remainder ? remainder.split(/[._-]+/u).map((value) => value.trim()).filter(Boolean) : [];
    const envRing = parseReleaseRingLabel(definition.env.HAPPIER_PUBLIC_RELEASE_CHANNEL);
    const ring = envRing ?? parseReleaseRingLabel(parts[0]) ?? null;

    return {
        serviceType: 'self-host-service',
        targetMode: 'pinned',
        ring,
        instanceId: null,
    };
}

function resolveStackIdentity(label: string): DiscoveredServiceIdentity | null {
    if (!label.startsWith(STACK_LABEL_PREFIX)) return null;
    const parts = splitLabelAfterPrefix(label, STACK_LABEL_PREFIX);
    return {
        serviceType: 'stack-service',
        targetMode: 'pinned',
        ring: null,
        instanceId: String(parts[0] ?? 'main').trim() || 'main',
    };
}

function resolveServiceIdentity(label: string, definition: ServiceDefinition): DiscoveredServiceIdentity | null {
    return resolveDaemonIdentity(label, definition) ?? resolveSelfHostIdentity(label, definition) ?? resolveStackIdentity(label);
}

function canMatchServiceIdentityLabel(label: string): boolean {
    return readDaemonLabel(label) !== null
        || label.startsWith(SELF_HOST_LAUNCHD_LABEL_PREFIX)
        || label.startsWith(STACK_LABEL_PREFIX)
        || isKnownHappierLabel(label);
}

function basenameForAnyPlatform(pathValue: string): string {
    const text = String(pathValue ?? '').trim();
    if (!text) return '';
    return text.includes('\\') ? win32Path.basename(text) : basename(text);
}

function resolveExecutablePath(programArgs: readonly string[]): string | null {
    if (programArgs.length === 0) return null;
    const primaryBase = basenameForAnyPlatform(String(programArgs[0] ?? '')).toLowerCase();
    if (JAVASCRIPT_RUNTIME_NAMES.has(primaryBase)) {
        return String(programArgs[1] ?? '').trim() || String(programArgs[0] ?? '').trim() || null;
    }
    for (const arg of programArgs) {
        const normalized = basenameForAnyPlatform(String(arg ?? '').trim()).replace(/\.(exe|mjs|js)$/iu, '').toLowerCase();
        if (EXECUTABLE_NAMES.has(normalized)) {
            return String(arg ?? '').trim() || null;
        }
    }
    return String(programArgs[0] ?? '').trim() || null;
}

export function isDaemonStartSyncCommand(programArgs: readonly string[]): boolean {
    return /\bdaemon\b\s+\bstart-sync\b/iu.test(programArgs.join(' '));
}

function resolveVerification(params: Readonly<{
    identity: DiscoveredServiceIdentity;
    definition: ServiceDefinition;
    executablePath: string | null;
    expectedLabel: string;
}>): HappierServiceVerification {
    const programArgs = params.definition.programArgs.map((value) => String(value ?? '').trim().toLowerCase());
    const executableName = basenameForAnyPlatform(String(params.executablePath ?? '')).replace(/\.(exe|mjs|js)$/iu, '').toLowerCase();
    if (params.identity.serviceType === 'daemon') {
        if (params.definition.kind === 'launchd-plist' && params.definition.label !== params.expectedLabel) return 'candidate';
        return isDaemonStartSyncCommand(params.definition.programArgs) ? 'verified' : 'candidate';
    }
    if (params.identity.serviceType === 'self-host-service') {
        return executableName === 'happier-server' || programArgs.some((value) => basenameForAnyPlatform(value).replace(/\.(exe|mjs|js)$/iu, '').toLowerCase() === 'happier-server')
            ? 'verified'
            : 'candidate';
    }
    return executableName === 'hstack' || programArgs.some((value) => basenameForAnyPlatform(value).replace(/\.(exe|mjs|js)$/iu, '').toLowerCase() === 'hstack')
        ? 'verified'
        : 'candidate';
}

function resolveBackend(params: Readonly<{
    platform: HappierServicePlatform;
    definitionFile: ServiceDefinitionFile;
}>): HappierServiceBackend {
    if (params.platform === 'darwin') return 'launchd';
    if (params.platform === 'win32') return params.definitionFile.scope === 'system' ? 'schtasks-system' : 'schtasks-user';
    return params.definitionFile.scope === 'system' ? 'systemd-system' : 'systemd-user';
}

function resolveInstalledAndRunning(params: Readonly<{
    platform: Exclude<HappierServicePlatform, 'win32'>;
    label: string;
    scope: 'user' | 'system';
    runner: DiscoverCommandRunner;
    uid: number | null;
    launchdDisabledByDomain: Map<string, string | null>;
}>): Readonly<{ installed: boolean; running: boolean | null; enabled: boolean | null }> {
    const runCommand = (input: Readonly<{ cmd: string; args: readonly string[] }>) => {
        try {
            return params.runner.run?.(input) ?? null;
        } catch {
            return null;
        }
    };
    const successfulOutput = (result: ReturnType<typeof runCommand>) => {
        const output = typeof result === 'string' || result === null ? result
            : result.status === 0 && !result.error ? result.stdout : null;
        return output?.trim() ? output : null;
    };
    const run = (input: Parameters<typeof runCommand>[0]) => successfulOutput(runCommand(input));

    if (params.platform === 'darwin') {
        const domain = resolveLaunchdServiceDomain(params.scope, params.uid);
        if (!domain) return { installed: true, running: null, enabled: null };

        const query = { cmd: 'launchctl', args: ['print', `${domain}/${params.label}`] };
        const observation = runCommand(query);
        const status = readLaunchdLoadedStatus({ output: successfulOutput(observation) ?? '' });
        const absent = observation !== null && typeof observation !== 'string' && !observation.error
            && isBenignServiceAbsenceFailure({ ...query, status: observation.status, stdout: observation.stdout, stderr: observation.stderr });
        let disabledOutput = params.launchdDisabledByDomain.get(domain);
        if (disabledOutput === undefined) {
            disabledOutput = run({ cmd: 'launchctl', args: ['print-disabled', domain] });
            params.launchdDisabledByDomain.set(domain, disabledOutput);
        }
        const enabled = readLaunchdServiceEnabled({ output: disabledOutput, label: params.label });
        return { installed: true, running: absent ? false : status.state === 'unknown' ? null : status.state === 'loaded', enabled };
    }

    const args = [
        ...(params.scope === 'user' ? ['--user'] : []),
        'show',
        `${params.label}.service`,
        '--property=LoadState,ActiveState,SubState,UnitFileState,FragmentPath,MainPID',
        '--no-pager',
    ];
    const output = run({ cmd: 'systemctl', args });
    const status = readSystemdUnitStatus({ output: output ?? '' });
    return {
        installed: true,
        running: status.activeState === null && status.subState === null ? null : status.activeState === 'active' || status.subState === 'running',
        enabled: readSystemdUnitFileEnabled(status.unitFileState),
    };
}

/** `systemctl` unit-file states: disabled or masked units are not started at login/boot. */
function readSystemdUnitFileEnabled(unitFileState: string | null): boolean | null {
    const state = String(unitFileState ?? '').trim().toLowerCase();
    if (!state) return null;
    if (state === 'disabled' || state.startsWith('masked')) return false;
    if (state.startsWith('enabled') || state === 'static' || state === 'linked' || state === 'alias' || state === 'indirect' || state === 'generated') return true;
    return null;
}

function defaultCommandRunner(input: Readonly<{ cmd: string; args: readonly string[] }>, deadlineMs?: number): ReturnType<NonNullable<DiscoverCommandRunner['run']>> {
    const timeout = deadlineMs === undefined ? undefined : deadlineMs - Date.now();
    if (timeout !== undefined && timeout <= 0) throw Object.assign(new Error('Service inventory deadline elapsed'), { code: 'ETIMEDOUT' });
    const result = input.cmd === 'schtasks' || input.cmd === 'powershell.exe'
        ? runWindowsScheduledTaskQuery(input.cmd, input.args, deadlineMs)
        : spawnSync(input.cmd, [...input.args], {
            stdio: ['ignore', 'pipe', 'pipe'],
            windowsHide: true,
            env: process.env,
            encoding: 'utf8',
            ...(timeout === undefined ? {} : { timeout }),
        });
    return { stdout: String(result.stdout ?? ''), stderr: String(result.stderr ?? ''), status: result.status, error: result.error };
}

function inventoryUnavailable(subject: string, cause: unknown): Error {
    return Object.assign(new Error(`Background service inventory could not be read (${subject}): ${cause instanceof Error ? cause.message : String(cause)}`, { cause }), { code: 'service_inventory_unavailable' as const });
}

function isKnownHappierLabel(label: string): boolean {
    return readDaemonLabel(label.toLowerCase()) !== null
        || /^dev\.happier\.stack(?:\.|$)/iu.test(label)
        || /^happier-server(?:[._-]|$)/iu.test(label);
}

function runScheduledTaskCommand(runner: DiscoverCommandRunner, args: readonly string[], command: 'schtasks' | 'powershell.exe' = 'schtasks'): string {
    const result = runner.run?.({ cmd: command, args });
    if (typeof result === 'string') return result;
    if (!result) throw new Error('Scheduler query returned no result');
    if (result.error) throw result.error;
    if (result.status !== 0) throw new Error(result.stderr?.trim() || `${command} exited with status ${result.status}`);
    return result.stdout;
}

function listScheduledTaskNames(runner: DiscoverCommandRunner): string[] {
    const output = runScheduledTaskCommand(runner, [
        '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command',
        buildListWindowsScheduledTaskFolderPowerShellCommand({ taskFolder: '\\Happier\\' }),
    ], 'powershell.exe');
    const taskPaths = parseWindowsScheduledTaskFolderPowerShellJson(output);
    if (!taskPaths) throw new Error('Scheduler folder listing did not return a JSON task inventory');
    return taskPaths.flatMap((rawName) => {
        const parsed = splitQualifiedWindowsScheduledTaskName(rawName);
        const name = `${parsed.taskPath}${parsed.taskName}`.replace(/^\\+/u, '');
        if (!name.toLowerCase().startsWith('happier\\') || !isKnownHappierLabel(parsed.taskName)) return [];
        return [name];
    });
}

function readWindowsScheduledTaskDefinition(taskName: string, runner: DiscoverCommandRunner): WindowsScheduledTaskDefinition | null {
    let cause: unknown = new Error('Task inspection returned no wrapper path');
    for (const format of ['xml', 'list'] as const) {
        try {
            const output = runScheduledTaskCommand(runner, ['/Query', '/TN', taskName, ...(format === 'xml' ? ['/XML'] : ['/FO', 'LIST', '/V'])]);
            const definition = format === 'xml'
                ? parseWindowsScheduledTaskDefinitionFromXml(output)
                : parseWindowsScheduledTaskDefinitionFromTaskToRun(output);
            if (definition) return definition;
        } catch (error) {
            cause = error;
        }
    }
    // A detail error is not absence. Only a successful fresh enumeration proves disappearance.
    try {
        if (!listScheduledTaskNames(runner).some((name) => name.toLowerCase() === taskName.toLowerCase())) return null;
    } catch (error) {
        throw inventoryUnavailable(taskName, error);
    }
    throw inventoryUnavailable(taskName, cause);
}

export function readWindowsScheduledTaskWrapperPath(taskName: string, runner?: DiscoverCommandRunner, deadlineMs?: number): string | null {
    return readWindowsScheduledTaskDefinition(taskName, runner ?? { run: input => defaultCommandRunner(input, deadlineMs) })?.wrapperPath ?? null;
}

function isWindowsLauncherActionHealthy(definition: WindowsScheduledTaskDefinition, launcher: WindowsServiceLauncherInstallSpec): boolean {
    if (definition.actionKind !== 'native-launcher' || !definition.launcherPath || definition.hasSingleExecAction === false) return false;
    const expected = resolveInstalledWindowsServiceLauncherPaths({
        definitionPath: definition.wrapperPath,
        label: win32Path.basename(definition.wrapperPath, '.ps1'),
        version: launcher.version,
    });
    if (!isWindowsScheduledTaskLauncherActionExpected({
        taskToRun: `${definition.launcherPath} ${definition.launcherArguments ?? ''}`,
        launcherPath: expected.launcherPath,
        definitionPath: definition.wrapperPath,
        diagnosticLogPath: expected.diagnosticLogPath,
    })) return false;
    try {
        validateWindowsServiceLauncherPe(readFileSync(expected.launcherPath), expected.launcherPath);
        return true;
    } catch {
        return false;
    }
}

function syntheticTaskDefinition(file: ServiceDefinitionFile): ParsedWindowsScheduledTaskWrapperPs1 {
    const home = file.path.replace(/[\\/]services[\\/][^\\/]+$/iu, '');
    // A missing wrapper has no channel declaration; retain the ring encoded by its installed name.
    const daemonLabel = readDaemonLabel(file.label);
    const env = {
        ...(daemonLabel
            ? { HAPPIER_PUBLIC_RELEASE_CHANNEL: daemonLabel.isAlphaService ? 'alpha' : daemonLabel.labelRing ?? 'stable' }
            : {}),
        ...(home === file.path ? {} : { HAPPIER_HOME_DIR: home }),
    };
    return {
        kind: 'windows-wrapper-ps1',
        label: file.label,
        env,
        programArgs: [],
        workingDirectory: null,
        stdoutPath: null,
        stderrPath: null,
    };
}

async function parseServiceDefinition(params: Readonly<{
    definitionFile: ServiceDefinitionFile;
    fsApi: DiscoverFs;
}>): Promise<ServiceDefinition | 'owner-only' | null> {
    const contents = await (params.fsApi.readFile ?? readFile)(params.definitionFile.path, 'utf8').catch((cause: unknown) => {
        const code = cause && typeof cause === 'object' && 'code' in cause ? cause.code : null;
        if (!isKnownHappierLabel(params.definitionFile.label) || code === 'ENOENT') return null;
        // Only an administrator can read a system Server's definition. Its installed name still identifies it.
        if ((code === 'EACCES' || code === 'EPERM') && params.definitionFile.scope === 'system'
            && params.definitionFile.label.startsWith(SELF_HOST_LAUNCHD_LABEL_PREFIX)) return 'owner-only';
        throw inventoryUnavailable(`${params.definitionFile.label} at ${params.definitionFile.path}`, cause);
    });
    if (contents === 'owner-only' || typeof contents !== 'string') return contents === 'owner-only' ? contents : null;

    if (params.definitionFile.kind === 'launchd-plist') {
        return parseLaunchdPlist({ contents, sourcePath: params.definitionFile.path });
    }
    if (params.definitionFile.kind === 'windows-wrapper-ps1') {
        return parseWindowsScheduledTaskWrapperPs1({ contents, sourcePath: params.definitionFile.path });
    }
    return parseSystemdUnit({ contents, sourcePath: params.definitionFile.path });
}

export async function discoverHappierServices(params: Readonly<{
    processEnv?: NodeJS.ProcessEnv;
    platform?: HappierServicePlatform;
    roots?: readonly ServiceDiscoveryRoot[];
    fs?: DiscoverFs;
    commands?: DiscoverCommandRunner;
    deep?: boolean;
    windowsLauncher?: WindowsServiceLauncherInstallSpec;
    /** Installed definitions can be discovered without reading task activity. */
    includeWindowsTaskStatus?: false;
    /** The user whose launchd `gui/<uid>` domain holds user agents; defaults to this process's. */
    uid?: number | null;
    /** A caller's containing operation budget; standalone discovery adds no POSIX deadline. */
    deadlineMs?: number;
}> = {}): Promise<HappierServiceInventory> {
    const uid = params.uid !== undefined ? params.uid : typeof process.getuid === 'function' ? process.getuid() : null;
    const processEnv = params.processEnv ?? process.env;
    const platform = normalizePlatform(params.platform);
    const roots = params.roots ?? resolveDefaultRoots({ platform, processEnv });
    const runner = params.commands ?? { run: input => defaultCommandRunner(input, params.deadlineMs) };
    const definitionFiles = [...await listKnownServiceDefinitionFiles({ roots }).catch((cause: unknown) => { throw inventoryUnavailable('service definition directories', cause); })];
    const scheduledPaths = new Set<string>();
    const scheduledDefinitions = new Map<string, WindowsScheduledTaskDefinition>();
    if (platform === 'win32') {
        try {
            for (const taskName of listScheduledTaskNames(runner)) {
                const registeredDefinition = readWindowsScheduledTaskDefinition(taskName, runner);
                if (!registeredDefinition) continue;
                const path = registeredDefinition.wrapperPath;
                const pathKey = path.replaceAll('\\', '/').toLowerCase();
                scheduledPaths.add(pathKey);
                scheduledDefinitions.set(pathKey, registeredDefinition);
                if (!definitionFiles.some((file) => file.path.replaceAll('\\', '/').toLowerCase() === pathKey)) {
                    const scope = path.replaceAll('/', '\\').toLowerCase().startsWith(`${WINDOWS_SYSTEM_HAPPIER_SERVICES_DIR.toLowerCase()}\\`) ? 'system' : 'user';
                    definitionFiles.push({ path, scope, kind: 'windows-wrapper-ps1', label: taskName.slice('Happier\\'.length) });
                }
            }
        } catch (cause) {
            throw inventoryUnavailable('Happier scheduled tasks', cause);
        }
    }
    const windowsLauncher = platform === 'win32'
        ? params.windowsLauncher ?? resolvePackagedWindowsServiceLauncherInstallSpec()
        : null;
    const services: HappierService[] = [];
    const fsApi = params.fs ?? {};
    const launchdDisabledByDomain = new Map<string, string | null>();

    for (const definitionFile of definitionFiles) {
        const pathKey = definitionFile.path.replaceAll('\\', '/').toLowerCase();
        const isScheduledTask = scheduledPaths.has(pathKey);
        // Systemd units and Windows wrapper scripts derive their label directly from the filename,
        // so unrelated OS unit files can be skipped without reading or parsing their contents.
        if (
            definitionFile.kind !== 'launchd-plist'
            && !isScheduledTask
            && !canMatchServiceIdentityLabel(definitionFile.label)
        ) {
            continue;
        }
        const parsedDefinition = await parseServiceDefinition({ definitionFile, fsApi });
        const definition = parsedDefinition === 'owner-only' ? syntheticTaskDefinition(definitionFile)
            : parsedDefinition ?? (isScheduledTask ? syntheticTaskDefinition(definitionFile) : null);
        if (!definition) continue;

        const identity = resolveServiceIdentity(definition.label, definition);
        if (!identity) continue;

        const executablePath = resolveExecutablePath(definition.programArgs);
        const verification = parsedDefinition === 'owner-only' ? 'verified'
            : resolveVerification({ identity, definition, executablePath, expectedLabel: definitionFile.label });
        if (verification === 'candidate' && params.deep !== true && !isScheduledTask) {
            continue;
        }

        const backend = resolveBackend({ platform, definitionFile });
        const status = platform === 'win32'
            ? { installed: true, running: null, enabled: null }
            : resolveInstalledAndRunning({
                platform,
                label: definition.label,
                scope: definitionFile.scope,
                runner,
                uid,
                launchdDisabledByDomain,
            });

        const registeredDefinition = scheduledDefinitions.get(pathKey);
        const service: HappierService = {
            id: `${backend}:${definition.label}`,
            serviceType: identity.serviceType,
            platform,
            backend,
            label: definition.label,
            targetMode: identity.targetMode,
            verification,
            ring: identity.ring,
            instanceId: identity.instanceId,
            activeServerId: String(definition.env.HAPPIER_ACTIVE_SERVER_ID ?? '').trim() || null,
            serviceInstanceId: identity.serviceInstanceId ?? null,
            startupSource: String(definition.env.HAPPIER_DAEMON_STARTUP_SOURCE ?? '').trim() || null,
            scope: definitionFile.scope,
            definitionPath: definitionFile.path,
            executablePath,
            happierHomeDir: String(definition.env.HAPPIER_HOME_DIR ?? definition.env.HAPPIER_DAEMON_SERVICE_HAPPIER_HOME_DIR ?? '').trim() || null,
            serverUrl: String(definition.env.HAPPIER_SERVER_URL ?? '').trim() || null,
            publicServerUrl: String(definition.env.HAPPIER_PUBLIC_SERVER_URL ?? '').trim() || null,
            managedBy: String(definition.env.HAPPIER_DAEMON_SERVICE_MANAGED_BY ?? '').trim() === 'desktop' ? 'desktop' : null,
            ...(platform === 'win32' && windowsLauncher && definitionFile.scope === 'user' ? { windowsLauncherUpgradeNeeded: !registeredDefinition || !isWindowsLauncherActionHealthy(registeredDefinition, windowsLauncher) } : {}),
            installed: status.installed,
            running: status.running,
            enabled: status.enabled,
        };
        services.push(service);
    }

    services.sort((left, right) => left.label.localeCompare(right.label) || left.definitionPath.localeCompare(right.definitionPath));
    if (platform !== 'win32' || params.includeWindowsTaskStatus === false) return { services };

    const taskNames = services.map(({ label }) => label.startsWith('Happier\\') ? label : `Happier\\${label}`);
    const statuses = readWindowsScheduledTaskStatuses(taskNames, {
        run: (args) => runScheduledTaskCommand(runner, args, 'powershell.exe'),
    });
    return {
        services: services.map((service, index) => {
            const result = statuses.get(taskNames[index]);
            const status = result && 'status' in result ? result.status : null;
            return status?.exists ? { ...service, running: status.active, enabled: status.enabled } : service;
        }),
    };
}
