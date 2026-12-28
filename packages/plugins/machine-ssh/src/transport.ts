import { createHappierTempDir, removeHappierTempDirAsync } from '@happier-dev/plugin-sdk/fs';
import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { existsSync, rmSync } from 'node:fs';
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { reportTempDirCleanupFailure } from '@happier-dev/cli-common/tempDirOwnership';
import { readOpenSshSignInFailure } from '@happier-dev/cli-common/ssh';
import { PluginError, type MachineProvisionersService, type PluginInvocationContext } from '@happier-dev/plugin-sdk';
import type { PluginProcessResult } from '@happier-dev/plugin-sdk/exec';
import {
    disposeMachineProvisionerProcess, projectMachineProvisionerActionFailure, quoteMachineProvisionerShellArgument as quote,
    runMachineProvisionerPosixCommandWithEofLifetime,
    type MachineProvisionerNativeExecResultV1, type MachineProvisionerNativeStreamResultV1,
    type MachineProvisionerObservationV1,
} from '@happier-dev/plugin-sdk/machine-provisioners';
import {
    buildOpenScpCommand, buildOpenSshCommand, MANAGED_NATIVE_GUEST_PLATFORM_COMMAND,
    materializeSshIdentityPrivateKeyToTempFile, parseRemoteHostWorkspaceBindingV1,
    SSH_PASSWORD_ENV, type OpenSshAuth,
} from '@happier-dev/plugin-sdk/machine-provisioners/ssh';
import { binding, SSH_CLIENT_TOOL_ID, type ROLE_SCHEMAS } from './manifest.js';

type Connection = Pick<Parameters<typeof buildOpenSshCommand>[0], 'target' | 'port' | 'auth' | 'knownHostsPath' | 'knownHostsMode' | 'sshConfigFile'>;
type SshExecutable = Awaited<ReturnType<typeof resolveOpenSshTool>>['executable'];

// Aligned with buildOpenSshCommand's default ConnectTimeout=10 so a TCP-accepting
// stalled SSH banner or remote shell cannot hang `inspect` for OpenSSH's 45s+ keepalive window.
const SSH_INSPECT_TIMEOUT_MS = 15_000;

// Derived from buildOpenSshCommand's existing OpenSSH liveness window
// (ServerAliveInterval=15 * ServerAliveCountMax=3 = 45s) so an idle mux master
// self-terminates cleanly without background leaks.
const SSH_CONTROL_PERSIST_SECONDS = 45;

// Derived from macOS sockaddr_un.sun_path (104 bytes incl. NUL) minus OpenSSH's
// 17-byte atomic `.XXXXXXXXXXXXXXXX` suffix during bind().
const SSH_CONTROL_PATH_MAX_BYTES = 86;

const SSH_CONTROL_MASTER_UNSUPPORTED_RE = /bad configuration option[^\n]*control|control(?:master|path|persist)|unix_listener|too long for unix domain socket|mux_client|control socket/iu;

type SshControlEntry = Readonly<{
    dir: string;
    socketPath: string;
    fingerprint: string;
    target: string;
    port?: number;
}>;

type ControlExitRunner = Readonly<{
    context: PluginInvocationContext;
    sshExecutable?: SshExecutable;
}>;

const controlEntries = new Map<string, SshControlEntry>();
const unsupportedControlFingerprints = new Set<string>();
let exitCleanupRegistered = false;

function registerExitCleanup() {
    if (exitCleanupRegistered) return;
    exitCleanupRegistered = true;
    process.once('exit', () => {
        for (const entry of controlEntries.values()) {
            try { rmSync(entry.dir, { recursive: true, force: true }); } catch {}
        }
        controlEntries.clear();
    });
}

function resolveControlBaseDir(): string | undefined {
    const candidates = process.platform === 'win32' ? [] : [tmpdir(), '/tmp'];
    for (const candidate of candidates) {
        if (!candidate) continue;
        const sample = join(candidate, 'h-ssh-XXXXXX', 'm');
        if (Buffer.byteLength(sample, 'utf8') <= SSH_CONTROL_PATH_MAX_BYTES) return candidate;
    }
    return undefined;
}

async function sendControlExit(entry: SshControlEntry, runner?: ControlExitRunner): Promise<void> {
    if (!runner || !existsSync(entry.socketPath)) return;
    try {
        const executable = runner.sshExecutable
            ?? (await resolveOpenSshTool(runner.context, SSH_CLIENT_TOOL_ID)).executable;
        const args = [
            '-F', 'none',
            ...(typeof entry.port === 'number' && Number.isFinite(entry.port) && entry.port > 0
                ? ['-p', String(Math.floor(entry.port))] : []),
            '-o', 'BatchMode=yes',
            '-o', 'LogLevel=ERROR',
            '-o', `ControlPath=${entry.socketPath}`,
            '-O', 'exit',
            entry.target,
        ];
        await runner.context.services.exec.run({ executable, args }, { signal: runner.context.signal });
    } catch {
        // Best-effort master shutdown; directory removal below still cleans up local state.
    }
}

async function disposeControlEntry(scopeKey: string, entry: SshControlEntry, runner?: ControlExitRunner): Promise<void> {
    if (controlEntries.get(scopeKey) === entry) controlEntries.delete(scopeKey);
    await sendControlExit(entry, runner);
    try { await rm(entry.dir, { recursive: true, force: true }); } catch {}
}

export async function closeSshControlMasters(context?: PluginInvocationContext): Promise<void> {
    const snapshot = [...controlEntries.entries()];
    controlEntries.clear();
    unsupportedControlFingerprints.clear();
    let sshExecutable: SshExecutable | undefined;
    if (context && snapshot.some(([, entry]) => existsSync(entry.socketPath))) {
        try { sshExecutable = (await resolveOpenSshTool(context, SSH_CLIENT_TOOL_ID)).executable; } catch {}
    }
    const runner = context ? { context, sshExecutable } : undefined;
    await Promise.all(snapshot.map(async ([, entry]) => {
        await sendControlExit(entry, runner);
        try { await rm(entry.dir, { recursive: true, force: true }); } catch {}
    }));
}

async function acquireControlMaster(
    scopeKey: string,
    connection: Connection,
    fingerprint: string,
    runner?: ControlExitRunner,
): Promise<SshControlEntry | undefined> {
    if (process.platform === 'win32' || unsupportedControlFingerprints.has(fingerprint)) return undefined;
    const existing = controlEntries.get(scopeKey);
    if (existing) {
        if (existing.fingerprint === fingerprint && existsSync(existing.dir)) return existing;
        await disposeControlEntry(scopeKey, existing, runner);
    }
    const baseDir = resolveControlBaseDir();
    if (!baseDir) return undefined;
    let dir: string;
    try {
        dir = await mkdtemp(join(baseDir, 'h-ssh-'));
        await chmod(dir, 0o700);
    } catch {
        return undefined;
    }
    const socketPath = join(dir, 'm');
    if (Buffer.byteLength(socketPath, 'utf8') > SSH_CONTROL_PATH_MAX_BYTES) {
        try { await rm(dir, { recursive: true, force: true }); } catch {}
        return undefined;
    }
    const raced = controlEntries.get(scopeKey);
    if (raced && raced.fingerprint === fingerprint && existsSync(raced.dir)) {
        try { await rm(dir, { recursive: true, force: true }); } catch {}
        return raced;
    }
    const entry: SshControlEntry = { dir, socketPath, fingerprint, target: connection.target, port: connection.port };
    controlEntries.set(scopeKey, entry);
    registerExitCleanup();
    return entry;
}

function withControlMasterArgs(args: readonly string[], controlPath: string | undefined): string[] {
    if (!controlPath) return [...args];
    return [
        '-o', 'ControlMaster=auto',
        '-o', `ControlPath=${controlPath}`,
        '-o', `ControlPersist=${SSH_CONTROL_PERSIST_SECONDS}`,
        ...args,
    ];
}

function isOpenSshFailure(termination: PluginProcessResult['termination']): boolean {
    return termination.requestedBy.kind === 'none' && termination.observed.kind === 'exit' && termination.observed.exitCode === 255;
}

function isControlMasterUnsupportedFailure(
    termination: PluginProcessResult['termination'],
    stderr: Uint8Array | undefined,
): boolean {
    if (!isOpenSshFailure(termination) || !stderr || stderr.byteLength === 0) return false;
    return SSH_CONTROL_MASTER_UNSUPPORTED_RE.test(Buffer.from(stderr).toString('utf8'));
}

function throwOpenSshSignInFailure(result: PluginProcessResult, connection: Connection): void {
    if (result.stderrTruncated) return;
    const failure = readOpenSshSignInFailure(Buffer.from(result.stderr).toString('utf8'), {
        target: connection.target, mode: connection.auth.mode,
    });
    if (failure) throw new PluginError(failure);
}

async function withRemoteHostSshInternal<T>(
    input: Pick<MachineProvisionersService, 'materializeBootstrapCredential'> & Readonly<{ signal: AbortSignal }>,
    effect: (connection: Connection, fingerprint: string) => Promise<T>,
): Promise<T> {
    const lease = await input.materializeBootstrapCredential({ kind: 'bytes' });
    let identity: Awaited<ReturnType<typeof materializeSshIdentityPrivateKeyToTempFile>> | undefined;
    try {
        if (lease.kind !== 'bytes') throw new PluginError({ code: 'credential_unavailable' });
        const { target, port, knownHostsPath, authMode, credential } = parseRemoteHostWorkspaceBindingV1(lease.bytes);
        const fingerprint = createHash('sha256')
            .update(JSON.stringify([target, port ?? 22, knownHostsPath ?? '', 'app', 'none', authMode, credential]))
            .digest('hex');
        const auth: OpenSshAuth = authMode === 'keyfile'
            ? { mode: 'keyFile', privateKeyPath: (identity = await materializeSshIdentityPrivateKeyToTempFile({ privateKey: credential })).identityFilePath, identitiesOnly: true }
            : { mode: 'password', password: credential };
        input.signal.throwIfAborted();
        return await effect({ target, port, knownHostsPath, knownHostsMode: 'app', auth, sshConfigFile: 'none' }, fingerprint);
    } finally {
        try {
            await lease.dispose();
        } catch {
            process.stderr.write('[happier] SSH credential lease cleanup failed\n');
        }
        await identity?.cleanup().catch(reportTempDirCleanupFailure);
    }
}

export async function withRemoteHostSsh<T>(input: Pick<MachineProvisionersService, 'materializeBootstrapCredential'>
    & Readonly<{ signal: AbortSignal }>, effect: (connection: Connection) => Promise<T>) {
    return withRemoteHostSshInternal(input, connection => effect(connection));
}

function invocationEnv(env: NodeJS.ProcessEnv | undefined) {
    return env ? { [SSH_PASSWORD_ENV]: env[SSH_PASSWORD_ENV]!, SSH_ASKPASS: env.SSH_ASKPASS!,
        SSH_ASKPASS_REQUIRE: env.SSH_ASKPASS_REQUIRE!, DISPLAY: env.DISPLAY! } : undefined;
}

function resolveOpenSshTool(context: PluginInvocationContext, toolId: 'scp' | typeof SSH_CLIENT_TOOL_ID) {
    return context.services.exec.systemTools.resolve({ toolId, purpose: 'Access the admitted SSH Remote Host', signal: context.signal });
}

async function withInvocationSshAndTool<T>(
    context: PluginInvocationContext,
    toolId: 'scp' | typeof SSH_CLIENT_TOOL_ID,
    remoteHostId: string | undefined,
    effect: (connection: Connection, executable: SshExecutable, fingerprint: string) => Promise<T>,
): Promise<T> {
    const toolPromise = resolveOpenSshTool(context, toolId);
    // Avoid unhandled rejections if credential materialization fails before toolPromise is awaited.
    toolPromise.catch(() => {});
    try {
        return await withRemoteHostSshInternal({
            signal: context.signal,
            materializeBootstrapCredential: request =>
                context.services.machineProvisioners.materializeBootstrapCredential(request),
        }, async (connection, fingerprint) => {
            const { executable } = await toolPromise;
            return effect(connection, executable, fingerprint);
        });
    } catch (error) {
        if (remoteHostId && error instanceof PluginError && error.code === 'credential_unavailable') {
            const stale = controlEntries.get(remoteHostId);
            if (stale) await disposeControlEntry(remoteHostId, stale);
        }
        throw error;
    }
}

function runOpenSshExecutable(
    context: PluginInvocationContext,
    executable: SshExecutable,
    invocation: ReturnType<typeof buildOpenSshCommand>,
    input?: Readonly<{ stdin?: Uint8Array; timeoutMs?: number; controlPath?: string }>,
) {
    const { controlPath, ...execInput } = input ?? {};
    return context.services.exec.run({
        executable, args: withControlMasterArgs(invocation.args, controlPath), env: invocationEnv(invocation.env), ...execInput,
    }, { signal: context.signal });
}

export function runSshExec(value: ReturnType<typeof ROLE_SCHEMAS.execInput.parse>, context: PluginInvocationContext): Promise<MachineProvisionerNativeExecResultV1> {
    const [shell, flag, command] = value.argv;
    const probing = shell === 'sh' && flag === '-c' && command === MANAGED_NATIVE_GUEST_PLATFORM_COMMAND && value.argv.length === 3;
    const stdin = value.inputBase64 === undefined ? undefined : Buffer.from(value.inputBase64, 'base64');
    const remoteHostId = value.resource?.remoteHostId;
    return withInvocationSshAndTool(context, SSH_CLIENT_TOOL_ID, remoteHostId, async (connection, executable, fingerprint) => {
        const scopeKey = remoteHostId ?? `${connection.target}:${connection.port ?? 22}`;
        const control = await acquireControlMaster(scopeKey, connection, fingerprint, { context, sshExecutable: executable });
        // A guest can exit 255 after making changes. Only inspectSsh can retry its harmless probe.
        const result = !probing && context.services.exec.spawn
            ? await runMachineProvisionerPosixCommandWithEofLifetime({
                spawn: context.services.exec.spawn,
                requestForArgv: wrappedArgv => {
                    const invocation = buildOpenSshCommand({
                        ...connection, sshBin: 'ssh', tty: false, remoteCommand: [wrappedArgv.map(quote).join(' ')],
                    });
                    return { executable, args: withControlMasterArgs(invocation.args, control?.socketPath), env: invocationEnv(invocation.env) };
                },
                argv: value.argv,
                stdin,
                timeoutMs: value.timeoutMs,
                signal: context.signal,
                allowSudoKillFallback: false,
                cancelledMessage: 'SSH command execution was cancelled',
            })
            : await (async () => {
                const remote = value.argv.map(quote).join(' ');
                // Windows OpenSSH's default command interpreter expands %OS% even when sh is absent.
                const invocation = buildOpenSshCommand({
                    ...connection, sshBin: 'ssh', tty: false, remoteCommand: [probing ? `echo %OS% && ${remote}` : remote],
                });
                return runOpenSshExecutable(context, executable, invocation, {
                    ...(stdin === undefined ? {} : { stdin }),
                    ...(value.timeoutMs == null ? {} : { timeoutMs: value.timeoutMs }),
                    controlPath: control?.socketPath,
                });
            })();
        let stdout = Buffer.from(result.stdout);
        let termination = result.termination;
        if (context.signal.aborted && termination.requestedBy.kind === 'abort'
            && (termination.observed.kind === 'exit' || termination.observed.kind === 'signal')) {
            throw new PluginError({ code: 'cancelled', message: 'SSH command execution was cancelled' });
        }
        if (isOpenSshFailure(termination)) throwOpenSshSignInFailure(result, connection);
        if (probing) {
            const eol = stdout.indexOf(10);
            const marker = stdout.subarray(0, eol < 0 ? stdout.length : eol).toString('utf8').trim();
            if (marker === '%OS%' && eol !== -1) stdout = stdout.subarray(eol + 1);
            if (marker === 'Windows_NT' && termination.requestedBy.kind === 'none' && termination.observed.kind === 'exit') {
                stdout = Buffer.from('Windows_NT\n');
                termination = { ...termination, observed: { kind: 'exit', exitCode: 0 } };
            }
        }
        return { termination, stdoutBase64: stdout.toString('base64'), stderrBase64: Buffer.from(result.stderr).toString('base64'),
            stdoutTruncated: result.stdoutTruncated, stderrTruncated: result.stderrTruncated };
    });
}

export async function inspectSsh(value: ReturnType<typeof ROLE_SCHEMAS.resourceInput.parse>, context: PluginInvocationContext): Promise<MachineProvisionerObservationV1> {
    const unavailable = (): MachineProvisionerObservationV1 => ({
        observedAt: context.invokedAtMs, availability: 'unavailable', power: 'unknown',
        billing: binding.billing, reason: 'provider_unavailable',
    });
    const remoteHostId = value?.resource?.remoteHostId;
    try {
        return await withInvocationSshAndTool(context, SSH_CLIENT_TOOL_ID, remoteHostId, async (connection, executable, fingerprint) => {
            const scopeKey = remoteHostId ?? `${connection.target}:${connection.port ?? 22}`;
            const control = await acquireControlMaster(scopeKey, connection, fingerprint, { context, sshExecutable: executable });
            const invocation = buildOpenSshCommand({ ...connection, sshBin: 'ssh', tty: false, remoteCommand: ['echo ok'] });
            let result = await runOpenSshExecutable(context, executable, invocation, {
                timeoutMs: SSH_INSPECT_TIMEOUT_MS,
                controlPath: control?.socketPath,
            });
            if (!context.signal.aborted && control && isControlMasterUnsupportedFailure(result.termination, result.stderr)) {
                unsupportedControlFingerprints.add(fingerprint);
                await disposeControlEntry(scopeKey, control, { context, sshExecutable: executable });
                result = await runOpenSshExecutable(context, executable, invocation, { timeoutMs: SSH_INSPECT_TIMEOUT_MS });
            }
            context.signal.throwIfAborted();
            if (isOpenSshFailure(result.termination)) throwOpenSshSignInFailure(result, connection);
            if (result.termination.requestedBy.kind === 'none' && result.termination.observed.kind === 'exit' && result.termination.observed.exitCode === 0) {
                return { observedAt: context.invokedAtMs, availability: 'present', power: 'running', storage: 'unknown', billing: binding.billing };
            }
            return unavailable();
        });
    } catch (error) {
        context.signal.throwIfAborted();
        return projectMachineProvisionerActionFailure(error, unavailable);
    }
}

export async function putSshFile(value: ReturnType<typeof ROLE_SCHEMAS.putFileInput.parse>, context: PluginInvocationContext) {
    if (!value.guestPath.startsWith('/') || value.guestPath.includes('\0')) return { kind: 'refused' as const, code: 'invalid_request' };
    const remoteHostId = value.resource?.remoteHostId;
    let directory: string | undefined;
    const stagedPromise = (async () => {
        directory = await createHappierTempDir({ purpose: 'ssh-workspace-transfer' });
        const localPath = join(directory, 'upload');
        const mode = value.mode ?? 0o600;
        await writeFile(localPath, Buffer.from(value.bytesBase64, 'base64'), { mode: 0o600 });
        await chmod(localPath, mode);
        return localPath;
    })();
    stagedPromise.catch(() => {});
    try {
        return await withInvocationSshAndTool(context, 'scp', remoteHostId, async (connection, executable, fingerprint) => {
            const unavailable = () => ({ kind: 'unknown' as const, code: 'provider_unavailable' });
            try {
                const scopeKey = remoteHostId ?? `${connection.target}:${connection.port ?? 22}`;
                const control = await acquireControlMaster(scopeKey, connection, fingerprint, { context });
                const localPath = await stagedPromise;
                const invocation = buildOpenScpCommand({ ...connection, scpBin: 'scp', direction: 'upload', localPath,
                    remotePath: value.guestPath, preserveAttributes: true, recursive: false });
                let result = await runOpenSshExecutable(context, executable, invocation, { controlPath: control?.socketPath });
                if (!context.signal.aborted && control && isControlMasterUnsupportedFailure(result.termination, result.stderr)) {
                    unsupportedControlFingerprints.add(fingerprint);
                    await disposeControlEntry(scopeKey, control, { context });
                    result = await runOpenSshExecutable(context, executable, invocation);
                }
                context.signal.throwIfAborted();
                if (result.termination.requestedBy.kind === 'none' && result.termination.observed.kind === 'exit') {
                    if (result.termination.observed.exitCode === 0) return { kind: 'confirmed' as const };
                    throwOpenSshSignInFailure(result, connection);
                }
                return unavailable();
            } catch (error) {
                context.signal.throwIfAborted();
                return projectMachineProvisionerActionFailure(error, unavailable);
            }
        });
    } finally {
        await stagedPromise.catch(() => {});
        if (directory) await removeHappierTempDirAsync(directory).catch(reportTempDirCleanupFailure);
    }
}

export function streamSsh(value: ReturnType<typeof ROLE_SCHEMAS.streamInput.parse>, context: PluginInvocationContext): Promise<MachineProvisionerNativeStreamResultV1> {
    // Open-ended streaming channels stay on dedicated SSH connections so they never
    // occupy a shared ControlMaster MaxSessions slot or outlive access revocation.
    return withInvocationSshAndTool(context, SSH_CLIENT_TOOL_ID, value.resource?.remoteHostId, async (connection, executable) => {
        const invocation = buildOpenSshCommand({ ...connection, sshBin: 'ssh', tty: false, remoteCommand: [value.argv.map(quote).join(' ')] });
        const channel = await context.services.exec.spawn({ executable, args: invocation.args, env: invocationEnv(invocation.env) }, {
            signal: context.signal, outputDelivery: 'invocation',
        });
        try {
            const termination = await channel.waitForExit();
            if (isOpenSshFailure(termination)) throwOpenSshSignInFailure(await channel.wait(), connection);
            return { termination };
        }
        finally { await disposeMachineProvisionerProcess(channel); }
    });
}
