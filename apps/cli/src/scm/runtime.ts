import { sessionProcessEnvironment } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { readWebLatencyTracePoint, timeWebLatencyPhase } from '@/daemon/externalActions/webLatencyTrace';
import { applyGitIdentity, gitCommandUsesIdentity, resolveScmGitIdentity } from './gitIdentity';
import { appendGitConfigEnvironment } from './gitConfigEnvironment';
import { AsyncLocalStorage } from 'node:async_hooks';
import { isAbsolute, relative, sep } from 'path';
import path from 'node:path';
import { closeSync, openSync, realpathSync, writeSync } from 'node:fs';
import { tmpdir } from 'node:os';

import { normalizeScmRepoRootRelativePath } from '@happier-dev/protocol/scm/pathScope';
import { createScmCapabilities } from '@happier-dev/protocol/scm/capabilities';
import { SCM_OPERATION_ERROR_CODES } from '@happier-dev/protocol/scm/operationError';
import type { ScmWorkingSnapshot } from '@happier-dev/protocol/scm';
import type { BackendCommandRunInput, BackendCommandStreamInput } from '@happier-dev/plugin-sdk/scm/backend';
import { resolveBackendCommandMaxOutputBytes } from '@happier-dev/plugin-sdk/scm/backend';
import type { ExecService } from '@happier-dev/plugin-sdk/exec';
import type { HostAgentIsolationLaunchContext } from '@/daemon/agentIsolation/agentIsolationLaunchPolicy';

import { validatePath } from '@/rpc/handlers/pathSecurity';
import { authorizeFilesystemPath } from '@/rpc/handlers/fileSystem/accessPolicy/filesystemPathAuthorization';
import {
    OS_USER_FILESYSTEM_ACCESS_POLICY,
    type FilesystemAccessPolicy,
} from '@/rpc/handlers/fileSystem/accessPolicy/filesystemAccessPolicy';
import { expandHomeDirPath } from '@/utils/path/expandHomeDirPath';
import { resolveLocalExecutableOnPath } from '@/workspaces/source/localWorkspaceSource';
import { currentWorkspaceSource, type WorkspaceChildProcess } from '@/workspaces/source/workspaceSource';
import { isSpawnWorkingDirectoryMissing } from '@/processes/spawnFailure/classifySpawnFailure';
import { isHostGitPush, runHostGitPush } from './gitHostTransport';
import { readScmRequesterCredentials } from './accountScope';
import { readRequesterGitRelayConfig } from './requesterGitRelayConfig';
import { tryAcquireAuthoritativePluginRuntimeRegistryLease } from '@/plugins/runtime/reload/runtimeLease';
import { isWithinScmCommandOperation, resolveScmCommandOperationInput } from './commandOperation';
import { observeScmCommandResult, type ScmExecResult } from './commandDiagnostics';
import { runScmCommandPipeline } from './commandPipeline';

export type { ScmExecResult } from './commandDiagnostics';

/** A failed execution authority is not evidence that the directory is not a repo. */
export class ScmExecUnavailableError extends Error {
    readonly code = 'scm_exec_unavailable';
    constructor() { super('scm_exec_unavailable'); }
}

const SCM_INSTALLABLE_KEYS = {
    git: 'dep.git',
    sl: 'dep.sapling',
} as const;

function resolveScmMaxOutputBytes(inputMaxOutputBytes: number | undefined): number {
    return resolveBackendCommandMaxOutputBytes({
        inputMaxOutputBytes,
        envValue: sessionProcessEnvironment().HAPPIER_SCM_MAX_OUTPUT_BYTES,
    });
}

type ChildStdinLike = {
    writable?: boolean;
    destroyed?: boolean;
    once?: (event: 'error', listener: (error: unknown) => void) => void;
    write: (chunk: string) => void;
    end: () => void;
};

function writeChildStdin(childStdin: ChildStdinLike | null | undefined, stdin: string | undefined, close = true): void {
    if (!childStdin) return;
    childStdin.once?.('error', () => {
        // Best-effort: stdin can be closed if command exits early.
    });
    if (childStdin.destroyed) return;

    try {
        if (stdin !== undefined) {
            childStdin.write(stdin);
        }
    } catch {
        return;
    }

    if (!close || childStdin.destroyed || childStdin.writable === false) return;
    try {
        childStdin.end();
    } catch {
        // Best-effort cleanup.
    }
}

function resolveScmInstallableKey(command: string, installableKey?: string): string {
    return installableKey ?? SCM_INSTALLABLE_KEYS[command as keyof typeof SCM_INSTALLABLE_KEYS] ?? `dep.${command}`;
}

function toBufferView(data: Uint8Array): Buffer {
    return Buffer.isBuffer(data) ? data : Buffer.from(data.buffer, data.byteOffset, data.byteLength);
}

function decodeBufferChunks(chunks: readonly Buffer[]): string {
    if (chunks.length === 0) return '';
    if (chunks.length === 1) return chunks[0]!.toString('utf8');
    return Buffer.concat(chunks).toString('utf8');
}

function resolveSystemScmBinPath(command: string, env: NodeJS.ProcessEnv): string | null {
    return resolveLocalExecutableOnPath(command, env);
}

export type ScmCommandInput = {
    bin: string;
    installableKey?: string;
    cwd: string;
    args: string[];
    timeoutMs?: number;
    stdin?: string;
    stdinInteraction?: BackendCommandRunInput['stdinInteraction'];
    maxOutputBytes?: number;
    env?: Record<string, string | undefined>;
    signal?: AbortSignal;
    stdoutConsumer?: BackendCommandStreamInput['stdoutConsumer'];
    /** Host-owned same-executable pipeline; the producer's output is never captured. */
    pipeTo?: readonly string[];
    /** Internal host-owned output file; exclusive creation, without collecting stdout. */
    stdoutFilePath?: string;
};

/** Host-private process port; the existing Exec owner decides identity and custody. */
export type ScmCommandRunner = (input: ScmCommandInput) => Promise<ScmExecResult>;

function isGitExecutable(bin: string): boolean {
    return path.basename(bin).toLowerCase().replace(/\.exe$/, '') === 'git';
}

/**
 * Git skips optional writes such as status stat refresh and keeps locks required by the command.
 * A working-tree diff refreshes the index despite that option, so it is told not to.
 */
function scmProcessArgs({ bin, args }: ScmCommandInput): string[] {
    if (!isGitExecutable(bin)) return args;
    return ['--no-optional-locks', ...(args[0] === 'diff' ? ['-c', 'diff.autoRefreshIndex=false'] : []), ...args];
}

const scmCommandRunner = new AsyncLocalStorage<Readonly<{ runner: ScmCommandRunner; requester: boolean }>>();

/** A component default; it never replaces the runner the admitted requester selected. */
export function runWithScmCommandRunner<T>(runner: ScmCommandRunner | undefined, run: () => T): T {
    return runner && !scmCommandRunner.getStore()?.requester ? scmCommandRunner.run({ runner, requester: false }, run) : run();
}

/** The RPC owner's one placement decision for an admitted requester; backends below keep it. */
export function runWithRequesterScmCommandRunner<T>(runner: ScmCommandRunner, run: () => T): T {
    return scmCommandRunner.run({ runner, requester: true }, run);
}

export function readScmCommandRunner(): ScmCommandRunner | undefined {
    return scmCommandRunner.getStore()?.runner;
}

/** Results computed under an admitted requester's runner are not another placement's results. */
export function isRequesterScmCommandRunnerSelected(): boolean {
    return scmCommandRunner.getStore()?.requester === true;
}

/** Daemon callers consume the same held policy through the incumbent Exec owner.
 * Without a policy port the command runs as the daemon user (an admitted Manage requester). */
export function createHostScmCommandRunner(input: Readonly<{
    agentIsolation?: HostAgentIsolationLaunchContext;
    isCurrent(signal: AbortSignal): boolean;
    assertLaunchCurrent?(signal: AbortSignal): Promise<void>;
}>): ScmCommandRunner {
    return async command => {
        const sessionEnvironment = sessionProcessEnvironment();
        const resolvedCommandPath = resolveSystemScmBinPath(command.bin, sessionEnvironment);
        if (!resolvedCommandPath) {
            return { success: false, stdout: '', exitCode: -1, executableMissing: true,
                stderr: `SCM executable not found for ${resolveScmInstallableKey(command.bin, command.installableKey)} (${command.bin})` };
        }
        const { createStablePluginExecService } = await import('@/plugins/runtime/invocation/services/exec');
        const environment = Object.fromEntries(Object.entries({ ...sessionEnvironment, ...command.env })
            .filter((entry): entry is [string, string] => typeof entry[1] === 'string'));
        const signal = command.signal ?? new AbortController().signal;
        const exec = createStablePluginExecService({
            environment, signal,
            isOccurrenceCurrent: () => input.isCurrent(signal), agentIsolation: input.agentIsolation,
            assertLaunchCurrent: input.assertLaunchCurrent,
            async resolvePath() { throw new Error('SCM requires an absolute working directory'); },
            async resolveExecutable() { throw new Error('SCM requires a resolved system tool'); },
            systemTools: { async resolve(request) {
                const executablePath = request.toolId === command.bin
                    ? resolvedCommandPath
                    : resolveSystemScmBinPath(request.toolId, sessionEnvironment);
                if (!executablePath) throw Object.assign(new Error('SCM executable is unavailable'), { code: 'scm_executable_missing' });
                return { grantId: `scm:${request.toolId}`, toolId: request.toolId, displayName: request.toolId,
                    source: 'system', executablePath, launch: { kind: 'binary', executablePath } };
            } },
        });
        return createScmCommandRunnerFromExecService(exec)(command);
    };
}

/** Adapt streams only; identity, launch authorization and process custody stay at Exec. */
export function createScmCommandRunnerFromExecService(exec: ExecService): ScmCommandRunner {
    return async input => {
        if (input.stdoutFilePath && (input.stdoutConsumer || input.stdinInteraction)) {
            return { success: false, stdout: '', stderr: 'SCM stdout file cannot be combined with a stdout consumer or interaction', exitCode: -1 };
        }
        const tool = await exec.systemTools.resolve({ toolId: input.bin, purpose: 'scm', cwd: input.cwd, signal: input.signal });
        const maxOutputBytes = resolveScmMaxOutputBytes(input.maxOutputBytes);
        const env = Object.fromEntries(Object.entries(input.env ?? {}).filter((entry): entry is [string, string] => typeof entry[1] === 'string'));
        if (input.pipeTo) {
            const { spawnPluginExecPipelineStageForHost } = await import('@/plugins/runtime/invocation/services/exec');
            const consumerArgs = [...input.pipeTo];
            return await runScmCommandPipeline({ ...input, maxOutputBytes,
                async start(stage, output, signal) {
                    const producer = stage === 'producer';
                    const args = producer ? input.args : consumerArgs;
                    const process = await spawnPluginExecPipelineStageForHost(exec, {
                        executable: tool.executable, args: scmProcessArgs({ ...input, args }), cwd: input.cwd, env,
                        maxStdoutBytes: 0, maxStderrBytes: 0,
                    }, { signal, ...(producer ? { pipeStdout: true } : {}) });
                    const subscription = process.handle.onOutput(chunk => output(chunk.stream, chunk.data));
                    if (producer) writeChildStdin(process.child.stdin, input.stdin);
                    return {
                        stdin: process.child.stdin, stdout: process.child.stdout,
                        wait: process.handle.wait().then(({ termination: { observed } }) => {
                            if (observed.kind === 'exit') return { exitCode: observed.exitCode };
                            if (observed.kind === 'signal') return { exitCode: -1, signal: observed.signal };
                            return { exitCode: -1, stderr: observed.diagnostic.code,
                                ...(!signal.aborted && observed.diagnostic.code === 'PLUGIN_EXEC_PROCESS_FAILED'
                                    && isSpawnWorkingDirectoryMissing(input.cwd) ? { workingDirectoryMissing: true as const } : {}) };
                        }),
                        stop: () => process.dispose(), release: () => subscription.dispose(),
                    };
                },
            });
        }
        const cancellation = new AbortController();
        const abort = () => cancellation.abort();
        input.signal?.addEventListener('abort', abort, { once: true });
        if (input.signal?.aborted) abort();
        let descriptor: number | undefined;
        let timedOut = false;
        let outputLimitExceeded = false;
        let stoppedEarly = false;
        let interactionStarted = false;
        let interactionResponded = false;
        let finished = false;
        let pendingLine = '';
        const stdoutChunks: Buffer[] = [];
        const stderrChunks: Buffer[] = [];
        let streamError = '';
        let bytes = 0;
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
            if (input.stdoutFilePath) descriptor = openSync(input.stdoutFilePath, 'wx', 0o600);
            const child = await exec.spawn({ executable: tool.executable, args: scmProcessArgs(input), cwd: input.cwd,
                env,
                maxStdoutBytes: 0, maxStderrBytes: 0,
            }, { signal: cancellation.signal });
            if (input.timeoutMs !== undefined) {
                timer = setTimeout(() => { timedOut = true; abort(); }, input.timeoutMs);
            }
            const subscription = child.onOutput(chunk => {
                if (finished || stoppedEarly || outputLimitExceeded || streamError) return;
                const buffer = toBufferView(chunk.data);
                // File output is streamed to the host-owned descriptor, as in the
                // incumbent direct path; only stderr consumes the capture budget.
                if (chunk.stream === 'stdout' && descriptor !== undefined) {
                    try { writeSync(descriptor, buffer); } catch (error) {
                        streamError = error instanceof Error ? error.message : String(error); abort();
                    }
                    return;
                }
                const remaining = Math.max(0, maxOutputBytes - bytes);
                const admitted = buffer.length > remaining ? buffer.subarray(0, remaining) : buffer;
                bytes += admitted.length;
                if (chunk.stream === 'stderr') {
                    if (admitted.length > 0) stderrChunks.push(admitted);
                } else {
                    try {
                        if (input.stdoutConsumer) {
                            if (input.stdoutConsumer(admitted) === 'stop') { stoppedEarly = true; abort(); }
                        } else if (admitted.length > 0) {
                            stdoutChunks.push(admitted);
                        }
                        const interaction = input.stdinInteraction;
                        if (interaction && !interactionStarted) {
                            pendingLine += admitted.toString('utf8');
                            let newline: number;
                            while ((newline = pendingLine.indexOf('\n')) >= 0) {
                                const line = pendingLine.slice(0, newline).replace(/\r$/, '');
                                pendingLine = pendingLine.slice(newline + 1);
                                if (line !== interaction.readyLine) continue;
                                interactionStarted = true;
                                void Promise.resolve().then(() => finished || cancellation.signal.aborted ? undefined : interaction.respond())
                                    .then(async response => {
                                        if (response === undefined || finished || cancellation.signal.aborted) return;
                                        await child.write(Buffer.from(response));
                                        interactionResponded = true;
                                        await child.closeStdin();
                                    }).catch(error => {
                                        if (finished) return;
                                        streamError = error instanceof Error ? error.message : String(error);
                                        void child.closeStdin();
                                    });
                                break;
                            }
                        }
                    } catch (error) { streamError = error instanceof Error ? error.message : String(error); abort(); }
                }
                if (buffer.length > remaining && !stoppedEarly) {
                    outputLimitExceeded = true;
                    stderrChunks.push(Buffer.from(`\nSCM command output limit exceeded (${maxOutputBytes} bytes)`));
                    abort();
                }
            });
            try {
                if (input.stdin !== undefined) await child.write(Buffer.from(input.stdin));
                if (!input.stdinInteraction) await child.closeStdin();
                const result = await child.wait();
                finished = true;
                const observed = result.termination.observed;
                const exitCode = observed.kind === 'exit' ? observed.exitCode : -1;
                const aborted = input.signal?.aborted === true;
                const stdout = decodeBufferChunks(stdoutChunks);
                const stderr = decodeBufferChunks(stderrChunks);
                return { success: (exitCode === 0 || stoppedEarly) && !timedOut && !aborted && !outputLimitExceeded
                        && !streamError && (!input.stdinInteraction || interactionResponded),
                    stdout, stderr: [stderr, streamError || (observed.kind === 'failed' ? observed.diagnostic.code : '')
                        || (aborted ? 'SCM command was aborted' : '')].filter(Boolean).join('\n'),
                    exitCode: input.stdinInteraction && (aborted || timedOut) ? -1 : exitCode,
                    timedOut, aborted, outputLimitExceeded,
                    ...(observed.kind === 'signal' ? { signal: observed.signal } : {}),
                    ...(observed.kind === 'failed' && observed.diagnostic.code === 'PLUGIN_EXEC_PROCESS_FAILED' && !aborted && !timedOut && isSpawnWorkingDirectoryMissing(input.cwd) ? { workingDirectoryMissing: true as const } : {}),
                    ...(input.stdoutConsumer ? { stoppedEarly } : {}),
                };
            } finally { finished = true; subscription.dispose(); await child.dispose(); }
        } finally {
            clearTimeout(timer);
            input.signal?.removeEventListener('abort', abort);
            if (descriptor !== undefined) closeSync(descriptor);
        }
    };
}

/** The host refused to start the command; `actionErrorCode` is the typed refusal (e.g. Agent isolation). */
export class ScmExecutionRefusedError extends Error {
    readonly errorCode = SCM_OPERATION_ERROR_CODES.BACKEND_UNAVAILABLE;
    constructor(readonly actionErrorCode: string) { super('Source control could not run on this Machine'); }
}

const gitTraceCommands = new Set([
    'rev-parse', 'status', 'worktree', 'remote', 'for-each-ref', 'symbolic-ref', 'rev-list', 'diff',
]);
const saplingTraceCommands = new Set(['root', 'status', 'resolve', 'diff', 'paths', 'whereami']);

export function runScmCommand(input: ScmCommandInput): Promise<ScmExecResult> {
    if (!readWebLatencyTracePoint()) return executeScmCommand(input, true);
    // Keep diagnostic labels fixed. Arguments and working paths may contain private data.
    const command = input.args[0];
    const backend = isGitExecutable(input.bin) ? 'git' : input.bin === 'sl' ? 'sapling' : null;
    const commands = backend === 'git' ? gitTraceCommands : saplingTraceCommands;
    const phase = backend
        ? `scm.command.${backend}.${commands.has(command) ? command.replaceAll('-', '_') : 'other'}`
        : 'scm.command.other';
    return timeWebLatencyPhase(phase, () => executeScmCommand(input, true));
}

/** Describe explicitly requests attribution through the same placed process port as commands. */
export function describeScmGitIdentity(cwd: string) {
    return resolveScmGitIdentity(cwd, input => executeScmCommand(input, false));
}

function executeScmCommand(input: ScmCommandInput, useGitIdentity: boolean): Promise<ScmExecResult> {
    input = resolveScmCommandOperationInput(input);
    const startedAt = performance.now();
    const lease = tryAcquireAuthoritativePluginRuntimeRegistryLease();
    // Placement owns execution before any requester identity or registry host runner.
    const targetSource = currentWorkspaceSource().kind === 'target';
    const runner = targetSource ? undefined : readScmCommandRunner() ?? lease?.registry.scmCommandRunner;
    const failure = (error: unknown): ScmExecResult => {
        const data: unknown = error && typeof error === 'object' ? Reflect.get(error, 'data') : undefined;
        const code: unknown = error && typeof error === 'object' ? Reflect.get(error, 'code') : undefined;
        const dataCode: unknown = data && typeof data === 'object' ? Reflect.get(data, 'code') : undefined;
        // Exec refused before any process started: no Git outcome exists. Inside a Machine
        // SCM route, keep the typed cause instead of flattening it into stderr; library
        // callers outside a route keep their command-result contract.
        if (error instanceof ScmExecutionRefusedError) throw error;
        const failureCode = typeof code === 'string' ? code : typeof dataCode === 'string' ? dataCode : undefined;
        // A folder that was renamed or deleted is a fact about the checkout, not a refusal by this computer.
        const workingDirectoryMissing = !targetSource && (failureCode === 'plugin_exec_cwd_unavailable' || failureCode === 'plugin_exec_spawn_failed')
            && isSpawnWorkingDirectoryMissing(input.cwd);
        if (!workingDirectoryMissing && isWithinScmCommandOperation() && error && typeof error === 'object'
            && (Reflect.get(error, 'execLaunch') === 'notStarted'
                || (targetSource && (code === 'agent_cli_target_unavailable' || code === 'managed_power_required')))
            && typeof code === 'string') {
            throw new ScmExecutionRefusedError(code);
        }
        return { success: false, stdout: '', exitCode: -1,
            stderr: failureCode ?? 'SCM command execution is unavailable',
            ...(workingDirectoryMissing ? { workingDirectoryMissing: true as const } : {}) };
    };
    const requester = readScmRequesterCredentials();
    const executeRawCommand: ScmCommandRunner = command => {
        const scoped = withEmptySafeDirectory(command, requester);
        return runner ? Promise.resolve().then(() => runner(scoped)).catch(failure) : runHostScmCommand(scoped);
    };
    const executeCommand: ScmCommandRunner = async command => executeRawCommand(useGitIdentity && isGitExecutable(command.bin) && gitCommandUsesIdentity(command.args)
        ? await applyGitIdentity(command, probe => executeRawCommand({ ...probe, signal: command.signal })) : command);
    const execute = async () => {
        if (requester?.repositoryRelay && isGitExecutable(input.bin)) {
            const refusal = await readRequesterGitRelayConfig(input, executeRawCommand);
            if (refusal) return refusal;
        }
        return await executeCommand(input);
    };
    // The host-private push transport authenticates with this Machine's own Git login.
    const command = isHostGitPush(input) && !requester
        ? runHostGitPush(input, runHostScmCommand, lease?.registry.scmAgentIsolation, executeCommand).then(transport => transport ?? execute()) : execute();
    return command.catch(failure).then(result => observeScmCommandResult(input, result, startedAt)).finally(() => lease?.release());
}

/**
 * The daemon never relies on the host's `safe.directory`: an empty value resets the list for every
 * Git command it runs, so Git's ownership refusal holds even when the host config trusts every
 * directory. The custodian retains their other inherited environment config.
 */
function withEmptySafeDirectory(input: ScmCommandInput, requester: ReturnType<typeof readScmRequesterCredentials>): ScmCommandInput {
    if (!isGitExecutable(input.bin)) return input;
    const environment = requester ? {} : { ...sessionProcessEnvironment(), ...input.env };
    const config = appendGitConfigEnvironment(environment, [['safe.directory', ''],
        ...(requester ? [['credential.helper', ''], ['http.extraHeader', ''], ['core.askPass', '']] as const : [])]);
    // A malformed count is left for Git to report for the custodian.
    if (!config) return input;
    return { ...input, env: { ...input.env, ...config, ...(requester ? {
        // An empty global path skips both Git's personal config locations on the executing OS.
        GIT_CONFIG_GLOBAL: '', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_PARAMETERS: '', GIT_CONFIG: undefined,
        GIT_ASKPASS: '', SSH_ASKPASS: '', GIT_TERMINAL_PROMPT: '0',
        // Without the relay Git can only read repositories on disk. HTTP inside the relay goes to the local helper.
        GIT_ALLOW_PROTOCOL: requester.repositoryRelay ? 'http:file' : 'file',
        // A partial checkout would otherwise fetch a missing object during a local read. The relay fetches as the requester.
        ...(requester.repositoryRelay ? {} : { GIT_NO_LAZY_FETCH: '1' }),
        NO_PROXY: '*', no_proxy: '*',
    } : {}) } };
}

function runHostScmCommand(input: ScmCommandInput): Promise<ScmExecResult> {
    const environment = sessionProcessEnvironment();
    const execEnv = input.env ? { ...environment, ...input.env } : environment;
    // The admitted request's workspace source resolves and runs the command where the workspace lives.
    const source = currentWorkspaceSource();
    const resolved = source.resolveExecutable(input.bin, execEnv);
    return resolved instanceof Promise
        ? resolved.then(resolvedBinPath => runResolvedScmCommand(input, source, execEnv, resolvedBinPath))
        : runResolvedScmCommand(input, source, execEnv, resolved);
}

function runResolvedScmCommand(input: ScmCommandInput, source: ReturnType<typeof currentWorkspaceSource>,
    execEnv: NodeJS.ProcessEnv, resolvedBinPath: string | null): Promise<ScmExecResult> {
    const workingDirectoryMissing = () => source.kind === 'local' && isSpawnWorkingDirectoryMissing(input.cwd);
    if (!resolvedBinPath) {
        const installableKey = resolveScmInstallableKey(input.bin, input.installableKey);
        return Promise.resolve({
            success: false,
            stdout: '',
            stderr: `SCM executable not found for ${installableKey} (${input.bin})`,
            exitCode: -1,
            executableMissing: true,
        });
    }

    if (input.signal?.aborted) {
        return Promise.resolve({
            success: false,
            stdout: '',
            stderr: 'SCM command was aborted',
            exitCode: -1,
            aborted: true,
        });
    }

    if (input.stdoutFilePath && (input.stdoutConsumer || input.stdinInteraction)) {
        return Promise.resolve({ success: false, stdout: '',
            stderr: 'SCM stdout file cannot be combined with a stdout consumer or interaction', exitCode: -1 });
    }

    if (input.pipeTo) {
        if (source.kind === 'target') return Promise.resolve({ success: false, stdout: '',
            stderr: 'SCM pipeline requires a local workspace', exitCode: -1 });
        const consumerArgs = [...input.pipeTo];
        return runScmCommandPipeline({ ...input, maxOutputBytes: resolveScmMaxOutputBytes(input.maxOutputBytes), start(stage, output) {
            const args = stage === 'producer' ? input.args : consumerArgs;
            const child = source.spawn({ command: resolvedBinPath, args: scmProcessArgs({ ...input, args }), cwd: input.cwd, env: execEnv });
            const wait = new Promise<{ exitCode: number; stderr?: string; signal?: string; workingDirectoryMissing?: true }>(resolve => {
                child.once('error', error => resolve({ exitCode: -1, stderr: error.message,
                    ...(workingDirectoryMissing() ? { workingDirectoryMissing: true as const } : {}) }));
                child.once('close', (code, signal) => resolve({ exitCode: code ?? -1, ...(signal ? { signal } : {}) }));
            });
            child.stderr.on('data', chunk => output('stderr', chunk));
            if (stage === 'producer') writeChildStdin(child.stdin, input.stdin);
            else child.stdout.on('data', chunk => output('stdout', chunk));
            return { stdin: child.stdin, stdout: child.stdout, wait,
                stop: () => child.terminateTree() };
        } });
    }

    return new Promise((resolvePromise, rejectPromise) => {
        let stdoutDescriptor: number | undefined;
        let child: WorkspaceChildProcess;
        try {
            if (input.stdoutFilePath) stdoutDescriptor = openSync(input.stdoutFilePath, 'wx', 0o600);
            child = source.spawn({ command: resolvedBinPath, args: scmProcessArgs(input), cwd: input.cwd,
                // The target inherits its own environment; only this operation's overlays cross.
                env: source.kind === 'target' ? input.env : execEnv,
                ...(stdoutDescriptor !== undefined ? { stdoutFd: stdoutDescriptor } : {}) });
        } catch (error) {
            if (stdoutDescriptor !== undefined) closeSync(stdoutDescriptor);
            if (source.kind === 'target') { rejectPromise(error); return; }
            resolvePromise({ success: false, stdout: '',
                stderr: error instanceof Error ? error.message : String(error), exitCode: -1,
                ...(workingDirectoryMissing() ? { workingDirectoryMissing: true as const } : {}) });
            return;
        }

        const stdoutChunks: Buffer[] = [];
        const stderrChunks: Buffer[] = [];
        const readStdout = () => decodeBufferChunks(stdoutChunks);
        const readStderr = () => decodeBufferChunks(stderrChunks);
        let resolved = false;
        let timedOut = false;
        let outputLimitExceeded = false;
        let aborted = false;
        let terminationRequested = false;
        let terminationSettled = false;
        let stoppedEarly = false;
        let streamError = '';
        let closedResult: ScmExecResult | null = null;
        let outputBytes = 0;
        let interactionStarted = false;
        let interactionResponded = false;
        let interactionError = '';
        let pendingStdoutLine = '';
        // Holder output is delivered by a shared channel. The prepared transaction's
        // response still belongs to the backend and workspace that launched it.
        const respondToInteraction = input.stdinInteraction && AsyncLocalStorage.bind(input.stdinInteraction.respond);
        const timeoutMs = input.timeoutMs;
        const maxOutputBytes = resolveScmMaxOutputBytes(input.maxOutputBytes);

        const done = (result: ScmExecResult) => {
            if (resolved) return;
            resolved = true;
            input.signal?.removeEventListener('abort', abort);
            if (stdoutDescriptor !== undefined) {
                try { closeSync(stdoutDescriptor); }
                catch (error) {
                    result = { ...result, success: false,
                        stderr: [result.stderr, error instanceof Error ? error.message : String(error)].filter(Boolean).join('\n') };
                }
                stdoutDescriptor = undefined;
            }
            resolvePromise(result);
        };

        const finishClosedResult = () => {
            if (!closedResult) return;
            if (terminationRequested && !terminationSettled) return;
            done(aborted ? { ...closedResult, success: false,
                stderr: closedResult.stderr || 'SCM command was aborted' } : closedResult);
        };

        const terminate = () => {
            if (terminationRequested) return;
            terminationRequested = true;
            void child.terminateTree().then(
                () => {
                    terminationSettled = true;
                    finishClosedResult();
                },
                (error: unknown) => {
                    terminationSettled = true;
                    done({
                        success: false,
                        stdout: readStdout(),
                        stderr: error instanceof Error ? error.message : 'SCM command was aborted',
                        exitCode: -1,
                        timedOut,
                        outputLimitExceeded,
                    });
                },
            );
        };

        const abort = () => {
            if (aborted || resolved) return;
            aborted = true;
            if (input.stdinInteraction) writeChildStdin(child.stdin, undefined);
            terminate();
        };

        const stop = () => {
            if (stoppedEarly || resolved || aborted || timedOut || outputLimitExceeded) return;
            stoppedEarly = true;
            clearTimeout(timer);
            terminate();
        };

        const appendOutput = (channel: 'stdout' | 'stderr', chunk: Buffer) => {
            if (outputLimitExceeded || stoppedEarly || aborted) return;

            const remaining = maxOutputBytes - outputBytes;
            if (channel === 'stdout' && input.stdoutConsumer && remaining > 0) {
                // The existing byte boundary admits only this prefix. A read
                // settled within it need not inspect older output in the chunk.
                const admitted = chunk.subarray(0, remaining);
                outputBytes += admitted.length;
                try {
                    if (input.stdoutConsumer(admitted) === 'stop') {
                        stop();
                        return;
                    }
                } catch (error) {
                    streamError = error instanceof Error ? error.message : String(error);
                    stop();
                    return;
                }
                if (chunk.length <= remaining) return;
            }
            if (remaining <= 0) {
                outputLimitExceeded = true;
                stderrChunks.push(Buffer.from(`\nSCM command output limit exceeded (${maxOutputBytes} bytes)`));
                if (input.stdinInteraction || input.stdoutConsumer || input.stdoutFilePath) abort();
                else terminate();
                return;
            }

            if (chunk.length > remaining) {
                const slice = chunk.subarray(0, remaining);
                if (channel === 'stdout' && !input.stdoutConsumer) {
                    stdoutChunks.push(slice);
                } else if (channel === 'stderr') {
                    stderrChunks.push(slice);
                }
                outputBytes = maxOutputBytes;
                outputLimitExceeded = true;
                stderrChunks.push(Buffer.from(`\nSCM command output limit exceeded (${maxOutputBytes} bytes)`));
                if (input.stdinInteraction || input.stdoutConsumer || input.stdoutFilePath) abort();
                else terminate();
                return;
            }

            if (channel === 'stdout') {
                stdoutChunks.push(chunk);
            } else {
                stderrChunks.push(chunk);
            }
            outputBytes += chunk.length;
        };

        const timer = timeoutMs === undefined ? undefined : setTimeout(() => {
            timedOut = true;
            if (input.stdinInteraction || input.stdoutConsumer || input.stdoutFilePath) abort();
            else terminate();
        }, timeoutMs);

        const observeInteraction = (chunk: Buffer) => {
            const interaction = input.stdinInteraction;
            if (!interaction || !respondToInteraction || interactionStarted || resolved || stoppedEarly || aborted || timedOut || outputLimitExceeded) return;
            pendingStdoutLine += chunk.toString();
            let newline: number;
            while ((newline = pendingStdoutLine.indexOf('\n')) >= 0) {
                const line = pendingStdoutLine.slice(0, newline).replace(/\r$/, '');
                pendingStdoutLine = pendingStdoutLine.slice(newline + 1);
                if (line !== interaction.readyLine) continue;
                interactionStarted = true;
                void Promise.resolve().then(() => {
                    if (resolved || closedResult || aborted || timedOut || outputLimitExceeded) return;
                    return respondToInteraction();
                }).then((response) => {
                    if (response === undefined || resolved || closedResult || aborted || timedOut || outputLimitExceeded) return;
                    interactionResponded = true;
                    writeChildStdin(child.stdin, response);
                }, (error: unknown) => {
                    if (resolved || closedResult || aborted || timedOut || outputLimitExceeded) return;
                    interactionError = error instanceof Error ? error.message : String(error);
                    // EOF lets the command abort its prepared transaction and release native locks.
                    writeChildStdin(child.stdin, undefined);
                });
                break;
            }
        };

        if (!input.stdoutFilePath) child.stdout?.on('data', (chunk) => {
            const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
            appendOutput('stdout', buffer);
            observeInteraction(buffer);
        });

        child.stderr?.on('data', (chunk) => {
            appendOutput('stderr', Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        });

        child.on('error', (error) => {
            clearTimeout(timer);
            const stdout = readStdout();
            if (source.kind === 'target') {
                // Preserve the holder's typed refusal through the operation boundary.
                rejectPromise(error);
                done({ success: false, stdout, stderr: '', exitCode: -1 });
                return;
            }
            done({
                success: false,
                stdout,
                stderr: error.message,
                exitCode: -1,
                timedOut,
                outputLimitExceeded,
                ...(workingDirectoryMissing() ? { workingDirectoryMissing: true as const } : {}),
            });
        });

        child.on('close', (exitCode, signal) => {
            clearTimeout(timer);
            const code = typeof exitCode === 'number' ? exitCode : -1;
            const stdout = readStdout();
            const stderr = readStderr();
            closedResult = {
                success: (code === 0 || stoppedEarly) && !timedOut && !outputLimitExceeded && !aborted
                    && !streamError && !interactionError && (!input.stdinInteraction || interactionResponded),
                stdout,
                stderr: streamError ? [stderr, streamError].filter(Boolean).join('\n')
                    : interactionError ? [stderr, interactionError].filter(Boolean).join('\n')
                    : aborted && !stderr ? 'SCM command was aborted' : stderr,
                // Cancellation can race a successful publication; callers must resolve the outcome.
                exitCode: input.stdinInteraction && aborted ? -1 : code,
                timedOut,
                aborted,
                ...(signal ? { signal } : {}),
                outputLimitExceeded,
                ...(input.stdoutConsumer ? { stoppedEarly } : {}),
            };
            finishClosedResult();
        });

        input.signal?.addEventListener('abort', abort, { once: true });
        if (input.signal?.aborted) abort();
        writeChildStdin(child.stdin, input.stdin, !input.stdinInteraction);
    });
}

/**
 * Availability probe for a declared SCM runtime dependency. It reuses the one
 * command resolution and spawn owner above, so a missing executable, an
 * unusable one, and a failing invocation are reported through the same path.
 */
export async function probeScmExecutableAvailable(input: {
    bin: string;
    installableKey?: string;
    timeoutMs?: number;
    signal?: AbortSignal;
}): Promise<boolean> {
    const result = await runScmCommand({
        bin: input.bin,
        ...(input.installableKey === undefined ? {} : { installableKey: input.installableKey }),
        // `--version` never reads a repository, so the probe stays outside any
        // workspace root that could be renamed or removed beneath it.
        cwd: tmpdir(),
        args: ['--version'],
        timeoutMs: input.timeoutMs ?? 10_000,
        ...(input.signal === undefined ? {} : { signal: input.signal }),
    });
    return result.success;
}

export function resolveCwd(
    rawCwd: string | undefined,
    workingDirectory: string,
    accessPolicy: FilesystemAccessPolicy = OS_USER_FILESYSTEM_ACCESS_POLICY,
): { ok: true; cwd: string } | { ok: false; error: string } {
    const normalizedWorkingDirectory = resolveTildePath(workingDirectory);
    if (!rawCwd) return { ok: true, cwd: normalizedWorkingDirectory };

    const normalizedRawCwd = rawCwd.trim().startsWith('~') ? resolveTildePath(rawCwd) : rawCwd;
    const validation = currentWorkspaceSource().kind === 'target'
        ? authorizeFilesystemPath({ targetPath: normalizedRawCwd, defaultDirectory: normalizedWorkingDirectory,
            accessPolicy, platform: 'linux' })
        : validatePath(normalizedRawCwd, normalizedWorkingDirectory, undefined, accessPolicy);
    if (!validation.valid || !validation.resolvedPath) {
        return { ok: false, error: validation.error || `Invalid path: ${rawCwd}` };
    }
    return { ok: true, cwd: validation.resolvedPath };
}

export function normalizePathspec(rawPath: string, cwd: string): { ok: true; pathspec: string } | { ok: false; error: string } {
    const canonicalCwd = (() => {
        try {
            return realpathSync(path.resolve(cwd));
        } catch {
            return path.resolve(cwd);
        }
    })();

    const validation = validatePath(rawPath, canonicalCwd);
    if (!validation.valid || !validation.resolvedPath) {
        return { ok: false, error: validation.error || `Invalid path: ${rawPath}` };
    }
    const rel = relative(canonicalCwd, validation.resolvedPath);
    if (rel === '' || rel === '.') {
        return { ok: true, pathspec: '.' };
    }
    if (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
        return { ok: false, error: `Path outside working directory: ${rawPath}` };
    }
    return { ok: true, pathspec: rel.split(sep).join('/') };
}

export function normalizeRepoRootRelativePath(
    rawPath: string
): { ok: true; relativePath: string; pathspec: string } | { ok: false; error: string } {
    return normalizeScmRepoRootRelativePath(rawPath, sep === '\\' ? 'win32' : 'posix');
}

// The UI sends repo-root-relative paths (from status snapshots), but sessions can run from subdirectories.
// Use git pathspec magic to anchor the path to the repository top-level so diffs work from any cwd.
export function normalizeRepoRootPathspec(rawPath: string): { ok: true; pathspec: string } | { ok: false; error: string } {
    const normalized = normalizeRepoRootRelativePath(rawPath);
    if (!normalized.ok) return normalized;
    return { ok: true, pathspec: normalized.pathspec };
}

const SAFE_COMMIT_REF_REGEX = /^(?:[0-9a-fA-F]{7,64}|[A-Za-z0-9._/-]+)$/;

export function normalizeCommitRef(rawCommit: string): { ok: true; commit: string } | { ok: false; error: string } {
    const commit = rawCommit.trim();
    if (!commit) {
        return { ok: false, error: 'Commit reference cannot be empty' };
    }
    if (/\s/.test(commit)) {
        return { ok: false, error: 'Commit reference must not contain whitespace' };
    }
    if (commit.startsWith('-')) {
        return { ok: false, error: 'Commit reference cannot start with "-"' };
    }
    if (commit.startsWith('.') || commit.startsWith('/')) {
        return { ok: false, error: 'Commit reference contains unsupported syntax' };
    }
    if (commit.includes('..') || commit.includes('@{') || commit.includes(':')) {
        return { ok: false, error: 'Commit reference contains unsupported syntax' };
    }
    if (!SAFE_COMMIT_REF_REGEX.test(commit)) {
        return { ok: false, error: 'Commit reference contains invalid characters' };
    }
    return { ok: true, commit };
}

export function createNonRepositorySnapshot(input: {
    projectKey: string;
    fetchedAt: number;
}): ScmWorkingSnapshot {
    return {
        projectKey: input.projectKey,
        fetchedAt: input.fetchedAt,
        repo: {
            isRepo: false,
            rootPath: null,
            backendId: null,
            mode: null,
            worktrees: [],
            remotes: [],
        },
        capabilities: createScmCapabilities(),
        branch: {
            head: null,
            upstream: null,
            ahead: 0,
            behind: 0,
            detached: false,
        },
        stashCount: 0,
        hasConflicts: false,
        entries: [],
        totals: {
            includedFiles: 0,
            pendingFiles: 0,
            untrackedFiles: 0,
            includedAdded: 0,
            includedRemoved: 0,
            pendingAdded: 0,
            pendingRemoved: 0,
        },
    };
}

export function resolveTildePath(
    inputPath: string,
    env: NodeJS.ProcessEnv = sessionProcessEnvironment(),
    platform: NodeJS.Platform = process.platform,
): string {
    return expandHomeDirPath(inputPath.trim(), env, platform);
}
