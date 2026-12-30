import { sessionProcessEnvironment } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { randomUUID } from 'node:crypto';
import { logger } from '@/ui/logger';
import { execFileWithDeadline, type ExecFileWithDeadlineOptions } from '@happier-dev/cli-common/process';
import type { RpcHandlerRegistrar } from '@/api/rpc/types';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import type { FilesystemAccessPolicy } from './fileSystem/accessPolicy/filesystemAccessPolicy';
import { authorizeFilesystemPath } from './fileSystem/accessPolicy/filesystemPathAuthorization';
import { mergeProcessEnv } from '@/utils/processEnv/buildScopedProcessEnv';
import type { ExecutionBudgetRegistry } from '@/daemon/executionBudget/ExecutionBudgetRegistry';
import type { RequesterWorkAttributionV1 } from '@/daemon/lifecycle/requesterWorkAttribution';
import type { DaemonAdmissionDrain } from '@/daemon/lifecycle/admissionDrain';
import { canExecuteRequesterWorkspaceOnDaemonForHost, isRequesterOwnWorkPlacedOnDaemonForHost, selectHostRequesterExecutionIdentity, type HostRequesterExecutionIdentity } from '@/daemon/agentIsolation/agentIsolationLaunchPolicy';
import type { ApiMachineClient } from '@/api/apiMachine';
import type { AgentLaunchOperationMaterialization } from '@/daemon/agentIsolation/agentLaunchMaterials';
import { authorizeResolvedProjectExecLaunchForHost, type HostAuthorizedPluginExecLaunch } from '@/plugins/runtime/invocation/services/exec';
import { spawnPlacedSessionWorkspaceProcess } from '@/subprocess/supervision/sessionHolder';
import { terminateProcessTree } from '@/processes/terminate/terminateProcessTree';
import { resolveSessionHostCwd } from '@/subprocess/supervision/sessionTargetRelay';
import { readExecutionGitRevision } from '@/scm/readExecutionGitRevision';
import { createHostScmCommandRunner, runWithRequesterScmCommandRunner } from '@/scm/runtime';
import {
    CommandSuccessExitCodesV1Schema,
    isAcceptedCommandExitCodeV1,
    parseWorkflowReadingReportV1,
    type WorkflowRunnerReadingV1,
} from '@happier-dev/protocol/workflows/commandOutputV1';
import { WorkflowReadingReportDeclarationV1Schema, type WorkflowReadingReportDeclarationV1 }
    from '@happier-dev/protocol/workflows/workflowReportDeclarationV1';
import { reportRequesterMaterialCleanupFailure } from '@/daemon/connectedServices/purposeBindings/requesterOperationMaterial';

interface BashRequest {
    command?: string;
    argv?: string[];
    cwd?: string;
    /** Treat cwd literally, including the filesystem root instead of the legacy detection sentinel. */
    cwdMode?: 'explicit';
    env?: Record<string, string>;
    /** Finite UTF-8 data, never shell syntax; close the stream after delivery. */
    stdin?: string;
    /** Milliseconds; zero delegates the lifetime to the caller's cancellation signal. */
    timeout?: number;
    /** Opt-in caller-owned UTF-8 suffix budget; legacy callers retain full capture. */
    outputTailMaxBytes?: number;
    successExitCodes?: readonly number[];
    report?: WorkflowReadingReportDeclarationV1;
}

interface BashResponse {
    success: boolean;
    errorCode?: string;
    stdout?: string;
    stderr?: string;
    exitCode?: number;
    error?: string;
    stdoutTruncated?: boolean;
    stderrTruncated?: boolean;
    report?: WorkflowRunnerReadingV1;
}

function captureEvidence(output: { stdoutTruncated?: boolean; stderrTruncated?: boolean; code?: string | number }) {
    return { ...(output.stdoutTruncated ? { stdoutTruncated: true } : {}),
        ...(output.code === 'agent_cli_target_unavailable' || output.code === 'daemon_draining' || output.code === 'daemon_shutting_down'
            ? { errorCode: output.code } : {}),
        ...(output.stderrTruncated ? { stderrTruncated: true } : {}) };
}

async function executeBashProcess(
    file: string,
    args: readonly string[],
    options: ExecFileWithDeadlineOptions,
    executionBudgetRegistry?: ExecutionBudgetRegistry,
    attribution?: RequesterWorkAttributionV1,
    admissionDrain?: DaemonAdmissionDrain,
) {
    if (admissionDrain?.isQuiescing()) {
        const shuttingDown = admissionDrain.isFinalShutdown();
        throw Object.assign(new Error(shuttingDown ? 'Daemon is shutting down' : 'Daemon is draining'), {
            code: shuttingDown ? 'daemon_shutting_down' : 'daemon_draining',
        });
    }
    const task = execFileWithDeadline(file, args, options);
    const release = executionBudgetRegistry?.retainFiniteTask(task, attribution);
    try {
        // This boundary waits for the real command's close, including after
        // timeout/abort signalling; a public cancellation alone cannot release custody.
        return await task;
    } finally {
        release?.();
    }
}

async function executeArgvRequest(
    argv: readonly string[],
    options: ExecFileWithDeadlineOptions,
    executionBudgetRegistry?: ExecutionBudgetRegistry,
    attribution?: RequesterWorkAttributionV1,
    admissionDrain?: DaemonAdmissionDrain,
): Promise<BashResponse> {
    const [file, ...args] = argv;
    try {
        const output = await executeBashProcess(file, args, {
            ...options,
            shell: false,
        }, executionBudgetRegistry, attribution, admissionDrain);
        return { success: true, stdout: output.stdout.toString(), stderr: output.stderr.toString(), exitCode: 0, ...captureEvidence(output) };
    } catch (error) {
        // Spawn argument validation previously reached the outer request-error mapper.
        if (error instanceof TypeError) throw error;
        const execError = error as Error & {
            stdout?: string | Buffer;
            stderr?: string | Buffer;
            code?: number | string;
            killed?: boolean;
            signal?: string;
            stdoutTruncated?: boolean;
            stderrTruncated?: boolean;
        };
        const stdout = execError.stdout?.toString() ?? '';
        const stderr = execError.stderr?.toString() ?? '';
        const cancelled = execError.code === 'ABORT_ERR' || execError.name === 'AbortError';
        const timedOut = !cancelled && (execError.code === 'ETIMEDOUT' || execError.killed === true);
        const message = cancelled ? 'Command cancelled' : timedOut
            ? 'Command timed out'
            : (typeof execError.code === 'number' || execError.signal ? stderr || 'Command failed' : execError.message);
        return {
            success: false,
            stdout,
            stderr: timedOut || cancelled ? stderr : stderr || message,
            exitCode: typeof execError.code === 'number' ? execError.code : -1,
            error: message,
            ...captureEvidence(execError),
        };
    }
}

export function registerBashHandler(
    rpcHandlerManager: RpcHandlerRegistrar,
    workingDirectory: string,
    opts?: Readonly<{ accessPolicy?: FilesystemAccessPolicy; executionBudgetRegistry?: ExecutionBudgetRegistry; admissionDrain?: DaemonAdmissionDrain;
        nativeOperationRuntime?: Pick<ApiMachineClient, 'prepareNativeOperation'>;
        readAgentIsolation?: Parameters<typeof canExecuteRequesterWorkspaceOnDaemonForHost>[1];
        resolveHostHomeServerIdentityId?: (signal?: AbortSignal) => Promise<string | null> }>,
): void {
    const accessPolicy = opts?.accessPolicy ?? { kind: 'osUser' };
    // Shell command handler - executes commands in the default shell
    rpcHandlerManager.registerHandler<BashRequest, BashResponse>(RPC_METHODS.BASH, async (data, context) => {
        const unavailable = { success: false, errorCode: 'agent_isolation_unavailable', error: 'Requester execution protection is unavailable' };
        const cancelled = { success: false, stdout: '', stderr: '', exitCode: -1, error: 'Command cancelled' };
        let nativeRequester: Extract<HostRequesterExecutionIdentity, { kind: 'isolated' }> | undefined;
        if (context?.signal.aborted) return cancelled;
        try {
            const hostHomeServerIdentityId = opts?.resolveHostHomeServerIdentityId
                ? await opts.resolveHostHomeServerIdentityId(context?.signal) : undefined;
            if (context?.signal.aborted) return cancelled;
            if (opts?.resolveHostHomeServerIdentityId && !hostHomeServerIdentityId) return unavailable;
            const identity = selectHostRequesterExecutionIdentity({ rpcContext: context, hostHomeServerIdentityId });
            // With Manage and no separate users on this Machine, a guest's command runs where their Agent already runs.
            const guestRunsHere = context?.machineAdmission?.role === 'manage'
                && isRequesterOwnWorkPlacedOnDaemonForHost(identity, opts?.readAgentIsolation);
            if (!guestRunsHere && !canExecuteRequesterWorkspaceOnDaemonForHost(identity, opts?.readAgentIsolation)) {
                if (identity.kind !== 'isolated' || !opts?.nativeOperationRuntime || !context) return unavailable;
                nativeRequester = identity;
            }
            if (context?.signal.aborted) return cancelled;
        } catch { return context?.signal.aborted ? cancelled : unavailable; }
        // Commands can hold secrets: log that one was requested and its size, never its text.
        logger.debug('Shell command request:', { commandLength: typeof data.command === 'string' ? data.command.length : 0, argc: data.argv?.length });
        const attribution = context?.localActionContext?.requesterWorkAttributionV1;

        // Validate cwd if provided
        // Special case: "/" means "use shell's default cwd" (used by CLI detection)
        // Security: Still validate all other paths to prevent directory traversal
        let cwd: string | undefined = workingDirectory;
        if (data.cwd) {
            if (data.cwd === '/' && data.cwdMode !== 'explicit') {
                cwd = undefined;
            } else {
                const validation = authorizeFilesystemPath({
                    targetPath: resolveSessionHostCwd(data.cwd),
                    defaultDirectory: workingDirectory,
                    accessPolicy,
                });
                if (!validation.valid) {
                    return { success: false, error: validation.error, errorCode: validation.errorCode };
                }
                cwd = validation.resolvedPath;
            }
        }

        let nativeOperation: Awaited<ReturnType<ApiMachineClient['prepareNativeOperation']>> | undefined;
        let nativeLaunch: HostAuthorizedPluginExecLaunch | undefined;
        const runner = data.report !== undefined && WorkflowReadingReportDeclarationV1Schema.safeParse(data.report).success
            ? context?.machineAdmission?.machineId : undefined;
        let revision: string | undefined;
        const settle = (result: BashResponse): BashResponse => {
            if (!runner || result.exitCode === undefined || result.exitCode < 0 || result.errorCode) return result;
            const acceptedCodes = CommandSuccessExitCodesV1Schema.safeParse(data.successExitCodes).data;
            const resultReading = !isAcceptedCommandExitCodeV1(result.exitCode, acceptedCodes)
                ? { kind: 'unavailable' as const, reason: 'command_failed' as const }
                : parseWorkflowReadingReportV1(result.stdout ?? '', result.stdoutTruncated);
            const reading = revision || resultReading.kind === 'unavailable' ? resultReading
                : { kind: 'unavailable' as const, reason: 'revision_unavailable' as const };
            return { ...result, report: { reading, runner, revision: revision ?? 'unavailable',
                environment: `${process.platform}/${process.arch}` } };
        };
        try {
            // Legacy callers retain their default budget; Action callers explicitly select
            // zero and supply the containing operation's cancellation signal.
            const timeout = data.timeout ?? 30000;
            const environment = mergeProcessEnv({ baseEnv: sessionProcessEnvironment(), explicitEnv: data.env });
            const options: ExecFileWithDeadlineOptions = {
                cwd,
                spawnChild: spawnPlacedSessionWorkspaceProcess,
                terminateOnAbort: terminateProcessTree,
                ...(timeout > 0 ? { timeout } : {}),
                env: environment,
                ...(data.stdin === undefined ? {} : { inputBytes: Buffer.from(data.stdin, 'utf8') }),
                ...(context?.signal ? { signal: context.signal } : {}),
                windowsHide: true,
                // Both machine exec paths return output. The containing Action/Workflow
                // transport owns result admission, not Node's incidental execFile cap.
                maxBuffer: Infinity,
                ...(data.outputTailMaxBytes === undefined ? {} : { outputTailMaxBytes: data.outputTailMaxBytes }),
            };

            const argv = Array.isArray(data.argv) && data.argv.length > 0 && data.argv.every((value) => typeof value === 'string')
                ? data.argv : undefined;
            if (nativeRequester && context && opts?.nativeOperationRuntime && (argv || typeof data.command === 'string' && data.command.length > 0)) {
                const requesterIdentity = nativeRequester;
                const material: AgentLaunchOperationMaterialization = Object.freeze({
                    materializationKey: context.transportRequestId ?? context.localActionContext?.actionRequestId
                        ?? context.callerInputAuthorization?.binding.requestId ?? randomUUID(),
                    environment: Object.freeze({ ...data.env }), selectedMaterials: Object.freeze([]),
                });
                try {
                    nativeOperation = await opts.nativeOperationRuntime.prepareNativeOperation({ requesterIdentity,
                        ingress: context, signal: context.signal, readMaterial: () => material });
                    // Node's POSIX shell mode uses /bin/sh. Literal argv is expanded
                    // only by exec "$@", so PATH and relative commands resolve as
                    // the selected member instead of the daemon.
                    nativeLaunch = await authorizeResolvedProjectExecLaunchForHost({
                        launch: { command: '/bin/sh', args: argv ? ['-c', 'exec "$@"', 'happier-raw-exec', ...argv]
                            : ['-c', data.command!],
                            cwd: data.cwd && (data.cwd !== '/' || data.cwdMode === 'explicit') ? cwd : nativeOperation.workingDirectory,
                            env: Object.fromEntries(Object.entries(environment)
                                .filter((entry): entry is [string, string] => typeof entry[1] === 'string')) },
                        agentIsolation: nativeOperation.agentIsolation, requesterIdentity, agentLaunchKind: 'exec', signal: context.signal,
                        assertCurrent: () => context.signal.throwIfAborted(),
                    });
                } catch (error) {
                    if (context.signal.aborted) return cancelled;
                    return { success: false,
                        errorCode: error instanceof Error && 'code' in error && typeof error.code === 'string' ? error.code : unavailable.errorCode,
                        error: unavailable.error };
                }
                const reportCwd = nativeLaunch.cwd;
                if (runner && reportCwd) {
                    const readRevision = createHostScmCommandRunner({
                        agentIsolation: nativeOperation.agentIsolation,
                        isCurrent: signal => !signal.aborted,
                    });
                    revision = await runWithRequesterScmCommandRunner(readRevision,
                        () => readExecutionGitRevision(reportCwd, context.signal));
                }
                return settle(await executeArgvRequest([nativeLaunch.command, ...nativeLaunch.args], {
                    ...options, cwd: nativeLaunch.launcherCwd ?? nativeLaunch.cwd, env: { ...nativeLaunch.env },
                    inputBytes: nativeLaunch.stdinPreamble === undefined ? options.inputBytes
                        : options.inputBytes === undefined ? nativeLaunch.stdinPreamble
                        : Buffer.concat([nativeLaunch.stdinPreamble, options.inputBytes]),
                }, opts.executionBudgetRegistry, attribution, opts.admissionDrain));
            }

            if (argv) {
                if (runner && cwd) revision = await readExecutionGitRevision(cwd, context?.signal);
                logger.debug('Shell argv request executing...', { cwd: options.cwd, timeout: options.timeout, argc: argv.length });
                return settle(await executeArgvRequest(argv, options, opts?.executionBudgetRegistry, attribution, opts?.admissionDrain));
            }

            if (typeof data.command !== 'string' || data.command.length === 0) {
                return {
                    success: false,
                    stdout: '',
                    stderr: 'Command failed',
                    exitCode: -1,
                    error: 'Command failed',
                };
            }

            if (runner && cwd) revision = await readExecutionGitRevision(cwd, context?.signal);
            logger.debug('Shell command executing...', { cwd: options.cwd, timeout: options.timeout });
            // `execFileWithDeadline` with `shell: true` is `exec` with the budget owned here
            // instead of by `child_process`. `exec` shares `execFile`'s timeout kill, which
            // destroys the command's buffered output from the timers phase and still calls back
            // with `code 0` — so on a stalled daemon loop a command that ran fine returned
            // `{ success: true, stdout: '', exitCode: 0 }` to the caller, and the `killed`
            // branch below (the one that reports "Command timed out") never ran. A command we
            // actually cut short now rejects and reaches that branch.
            const output = await executeBashProcess(data.command, [], {
                ...options,
                shell: true,
            }, opts?.executionBudgetRegistry, attribution, opts?.admissionDrain);
            const { stdout, stderr } = output;
            logger.debug('Shell command executed, processing result...');

            const result = {
                success: true,
                stdout: stdout ? stdout.toString() : '',
                stderr: stderr ? stderr.toString() : '',
                exitCode: 0,
                ...captureEvidence(output),
            };
            logger.debug('Shell command result:', {
                success: true,
                exitCode: 0,
                stdoutLen: result.stdout.length,
                stderrLen: result.stderr.length
            });
            return settle(result);
        } catch (error) {
            const execError = error as NodeJS.ErrnoException & {
                stdout?: string;
                stderr?: string;
                code?: number | string;
                killed?: boolean;
                stdoutTruncated?: boolean;
                stderrTruncated?: boolean;
            };

            if (execError.code === 'ABORT_ERR' || execError.name === 'AbortError') {
                return {
                    success: false,
                    stdout: execError.stdout?.toString() ?? '',
                    stderr: execError.stderr?.toString() ?? '',
                    exitCode: typeof execError.code === 'number' ? execError.code : -1,
                    error: 'Command cancelled',
                    ...captureEvidence(execError),
                };
            }

            // Check if the error was due to timeout
            if (execError.code === 'ETIMEDOUT' || execError.killed) {
                const result = {
                    success: false,
                    stdout: execError.stdout || '',
                    stderr: execError.stderr || '',
                    exitCode: typeof execError.code === 'number' ? execError.code : -1,
                    error: 'Command timed out',
                    ...captureEvidence(execError),
                };
                logger.debug('Shell command timed out:', {
                    success: false,
                    exitCode: result.exitCode,
                    error: 'Command timed out'
                });
                return result;
            }

            // If exec fails, it includes stdout/stderr in the error
            const result = {
                success: false,
                stdout: execError.stdout ? execError.stdout.toString() : '',
                stderr: execError.stderr ? execError.stderr.toString() : execError.message || 'Command failed',
                exitCode: typeof execError.code === 'number' ? execError.code : -1,
                error: execError.message || 'Command failed',
                ...captureEvidence(execError),
            };
            logger.debug('Shell command failed:', {
                success: false,
                exitCode: result.exitCode,
                // The error message of a failed shell command includes the command text.
                errorCode: execError.code,
                stdoutLen: result.stdout.length,
                stderrLen: result.stderr.length
            });
            return settle(result);
        } finally {
            // The capture owner has observed physical close before releasing
            // native input custody, including nonzero exit and cancellation.
            nativeLaunch?.stdinPreamble?.fill(0);
            try {
                try { await nativeLaunch?.release(); }
                finally { await nativeOperation?.dispose(); }
            } catch {
                reportRequesterMaterialCleanupFailure(context?.transportRequestId ?? context?.localActionContext?.actionRequestId
                    ?? context?.callerInputAuthorization?.binding.requestId);
            }
        }
    });
}
