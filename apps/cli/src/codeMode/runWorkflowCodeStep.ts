import { redactBugReportSensitiveText } from '@happier-dev/protocol/bugs/reports/redaction';
import { armDeadlineTimer } from '@happier-dev/protocol/common/deadlineTimer';
import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { readUnexpectedActionErrorDiagnosticV1, type ActionExecuteFailure, type ActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { readWorkflowCodeResultValueError } from '@happier-dev/protocol/workflows/workflowResultFieldsV1';
import { WORKFLOW_CODE_RUNTIME_PROBE_PHASE_V1, WORKFLOW_CODE_TIMEOUT_PHASE_V1 } from '@happier-dev/protocol/workflows/workflowProgressV1';

import { sessionProcessEnvironment, sessionWorkingDirectory } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { resolveCliRuntimeAssetPath } from '@/packagedRuntime/assets/resolveCliRuntimeAssetPath';
import { buildMissingJavaScriptRuntimeMessage } from '@/packagedRuntime/js/buildMissingJavaScriptRuntimeMessage';
import { resolveJavaScriptRuntimeExecutable } from '@/packagedRuntime/js/resolveJavaScriptRuntimeExecutable';
import { taskkillWindowsProcessTree } from '@/subprocess/supervision/taskkillWindowsProcessTree';
import { logger } from '@/ui/logger';
import { isBun } from '@/utils/runtime';
import { readManagedWorkspaceFailureCode } from '@/workspaces/source/managedWorkspaceFailure';
import type { WorkspaceChildProcess, WorkspaceSource } from '@/workspaces/source/workspaceSource';
import {
  createCodeModeBroker,
  ScriptToolRefusal,
  type ScriptSessionAttentionRefusal,
  type ScriptToolCallRecord,
  type ScriptToolConnection,
  type ScriptToolOperation,
} from './runCodeModeBroker';

export {
  extractCodeModeToolReferences,
  type CodeModeMcpToolReference,
  type CodeModeToolReferences,
} from './extractCodeModeToolReferences';

export const DEFAULT_WORKFLOW_CODE_STEP_TIMEOUT_MS = 30_000;

export type WorkflowCodeStepPlacement = 'machine' | 'sandbox' | 'shared_server';

export type WorkflowCodeStepOutput = Readonly<{
  outcome?: string;
  decision?: string;
  fingerprint?: string | number | null;
  summary?: string | null;
  data?: unknown;
  [key: string]: unknown;
}>;

export type WorkflowCodeStepResult =
  | Readonly<{
      ok: true;
      output: WorkflowCodeStepOutput;
      calls: readonly ScriptToolCallRecord[];
      logs: string;
    }>
  | Readonly<{
      ok: false;
      errorCode: string;
      error: string;
      details?: ActionExecuteFailure['details'];
      failureCause?: ActionFailureCauseV1;
      sessionAttentionRefusal?: ScriptSessionAttentionRefusal;
      exitCode?: number;
      exitSignal?: NodeJS.Signals;
      calls: readonly ScriptToolCallRecord[];
      logs: string;
    }>;

export type RunWorkflowCodeStepParams = Readonly<{
  code: string;
  connection: ScriptToolConnection;
  placement?: WorkflowCodeStepPlacement;
  input?: unknown;
  steps?: Record<string, unknown>;
  trigger?: unknown;
  timeoutMs?: number;
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  signal?: AbortSignal;
  runtimeExecutable?: string;
  workerScriptPath?: string;
  /** Accepted managed Sandbox/target process owner when `placement === 'sandbox'`. */
  workspaceSource?: Pick<WorkspaceSource, 'kind' | 'resolveJavaScriptRuntime' | 'spawn'>;
}>;

type WorkerOutboundMessage =
  | { type: 'tool_request'; id: number; operation: ScriptToolOperation; input: Record<string, unknown> }
  | { type: 'result'; serialized: string }
  | { type: 'exit'; exitCode: number }
  | {
      type: 'error';
      code: string;
      message: string;
      failureCause?: ActionFailureCauseV1;
      details?: ActionExecuteFailure['details'];
      refusedToolRequestId?: number;
    };

type WorkerInboundMessage =
  | {
      type: 'start';
      stdioFramePrefix?: string;
      code: string;
      input: unknown;
      steps: Record<string, unknown>;
      trigger: unknown;
    }
  | {
      type: 'tool_response';
      id: number;
      ok: true;
      result: unknown;
    }
  | {
      type: 'tool_response';
      id: number;
      ok: false;
      errorCode: string;
      error: string;
      details?: ActionExecuteFailure['details'];
      failureCause?: ActionFailureCauseV1;
    }
  | { type: 'abort'; reason?: string };

const WORKFLOW_CODE_STEP_WORKER_SCRIPT = 'workflow_code_step_worker.cjs';

function validateStructuredOutput(serialized: string):
  | Readonly<{ ok: true; output: WorkflowCodeStepOutput }>
  | Readonly<{ ok: false; error: string }> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(serialized);
  } catch (error) {
    return { ok: false, error: `Invalid JSON output: ${error instanceof Error ? error.message : String(error)}` };
  }

  const error = readWorkflowCodeResultValueError(parsed);
  if (error !== undefined) return { ok: false, error };
  return { ok: true, output: parsed as WorkflowCodeStepOutput };
}

function reportWorkerCleanupFailure(error: unknown): void {
  logger.warn('[workflows] Code worker cleanup failed; preserving step outcome', error);
}

function forceKillChildProcessGroup(child: ChildProcess): void {
  const pid = child.pid;
  if (!pid) return;
  if (process.platform === 'win32') {
    void taskkillWindowsProcessTree({ pid, force: true, tree: true }).catch((error: unknown) => {
      reportWorkerCleanupFailure(error);
      try {
        child.kill('SIGKILL');
      } catch {
        // Process already exited.
      }
    });
    return;
  }
  try {
    process.kill(-pid, 'SIGKILL');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ESRCH') reportWorkerCleanupFailure(error);
    try {
      child.kill('SIGKILL');
    } catch {
      // Process already exited.
    }
  }
}

function terminateChildProcessGroup(child: ChildProcess): NodeJS.Timeout | null {
  const pid = child.pid;
  if (!pid) {
    return null;
  }

  if (process.platform === 'win32') {
    forceKillChildProcessGroup(child);
    return null;
  }

  try {
    process.kill(-pid, 'SIGTERM');
  } catch {
    try {
      child.kill('SIGTERM');
    } catch {
      // Process already exited.
    }
  }

  // Always escalate SIGKILL to the full process group even if the leader exited,
  // so surviving descendants holding inherited stdio handles cannot hang cancellation.
  const escalationTimer = setTimeout(() => {
    forceKillChildProcessGroup(child);
  }, 200);
  escalationTimer.unref?.();
  return escalationTimer;
}

/**
 * Executes a Workflow `kind: 'code'` step inside a bounded short-lived child process
 * on the user's Machine or Happier-managed Sandbox, brokering all `happier.*` and `mcp.*`
 * calls through the canonical `createCodeModeBroker`.
 */
export async function runWorkflowCodeStep(params: RunWorkflowCodeStepParams): Promise<WorkflowCodeStepResult> {
  const placement: WorkflowCodeStepPlacement = params.placement ?? 'machine';
  if (placement === 'shared_server') {
    return {
      ok: false,
      errorCode: 'code_step_shared_server_unsupported',
      error: 'Workflow code steps can only run on a Machine or Happier-managed Sandbox, not on the shared Happier Server.',
      calls: [],
      logs: '',
    };
  }

  const cwd = params.cwd ?? sessionWorkingDirectory();
  const env = params.env ?? sessionProcessEnvironment();
  const timeoutMs =
    typeof params.timeoutMs === 'number' && Number.isFinite(params.timeoutMs) && params.timeoutMs > 0
      ? params.timeoutMs
      : DEFAULT_WORKFLOW_CODE_STEP_TIMEOUT_MS;

  const buildCancelledResult = (): WorkflowCodeStepResult => ({
    ok: false,
    errorCode: 'cancelled',
    error: params.signal?.reason instanceof Error ? params.signal.reason.message : 'Cancelled.',
    calls: [],
    logs: '',
  });

  if (params.signal?.aborted) {
    return buildCancelledResult();
  }

  let preparationAborted = false;
  let rejectPreparationAbort: (() => void) | null = null;
  const onPreparationAbort = () => {
    preparationAborted = true;
    rejectPreparationAbort?.();
  };
  if (params.signal) {
    params.signal.addEventListener('abort', onPreparationAbort, { once: true });
  }
  const awaitPreparation = async <T>(promise: Promise<T>): Promise<T> => {
    if (preparationAborted || params.signal?.aborted) {
      throw new Error('__workflow_code_step_preparation_aborted__');
    }
    return await new Promise<T>((resolve, reject) => {
      rejectPreparationAbort = () => reject(new Error('__workflow_code_step_preparation_aborted__'));
      promise.then(
        (value) => {
          rejectPreparationAbort = null;
          resolve(value);
        },
        (error) => {
          rejectPreparationAbort = null;
          reject(error);
        },
      );
    });
  };

  let runtimeExecutable: string | null;
  let workerScriptSource: string | null;
  const useManagedWorkspaceProcess = placement === 'sandbox' || params.workspaceSource?.kind === 'target';
  try {
    if (placement === 'sandbox' && !params.workspaceSource) {
      return {
        ok: false,
        errorCode: 'workspace_unavailable',
        error: 'Managed sandbox workspace process owner is unavailable.',
        calls: [],
        logs: '',
      };
    }

    const workerScriptPath =
      typeof params.workerScriptPath === 'string' && params.workerScriptPath.trim().length > 0
        ? params.workerScriptPath
        : resolveCliRuntimeAssetPath('scripts', WORKFLOW_CODE_STEP_WORKER_SCRIPT);

    if (params.runtimeExecutable != null) {
      runtimeExecutable = params.runtimeExecutable;
    } else if (useManagedWorkspaceProcess && params.workspaceSource) {
      try {
        runtimeExecutable = await awaitPreparation(params.workspaceSource.resolveJavaScriptRuntime?.(cwd, params.signal) ?? Promise.resolve(null));
      } catch (error) {
        if (preparationAborted || params.signal?.aborted) return buildCancelledResult();
        const errorCode = readManagedWorkspaceFailureCode(error) ?? 'action_failed';
        const { errorClass, httpStatus } = readUnexpectedActionErrorDiagnosticV1(error);
        return {
          ok: false,
          errorCode,
          error: error instanceof Error ? redactBugReportSensitiveText(error.message) : errorCode,
          failureCause: { phase: WORKFLOW_CODE_RUNTIME_PROBE_PHASE_V1, errorClass, errorCode, httpStatus },
          calls: [],
          logs: '',
        };
      }
    } else {
      runtimeExecutable = resolveJavaScriptRuntimeExecutable({ isBunRuntime: isBun(), processEnv: env, cwd });
    }

    if (preparationAborted || params.signal?.aborted) {
      return buildCancelledResult();
    }

    if (!runtimeExecutable) {
      return {
        ok: false,
        errorCode: 'javascript_runtime_unavailable',
        error: buildMissingJavaScriptRuntimeMessage('Workflow code step'),
        calls: [],
        logs: '',
      };
    }

    workerScriptSource = useManagedWorkspaceProcess
      ? await awaitPreparation(readFile(workerScriptPath, 'utf8'))
      : null;

    if (preparationAborted || params.signal?.aborted) {
      return buildCancelledResult();
    }
  } catch (error) {
    if (preparationAborted || params.signal?.aborted) {
      return buildCancelledResult();
    }
    throw error;
  } finally {
    rejectPreparationAbort = null;
    if (params.signal) {
      params.signal.removeEventListener('abort', onPreparationAbort);
    }
  }

  const workerScriptPath =
    typeof params.workerScriptPath === 'string' && params.workerScriptPath.trim().length > 0
      ? params.workerScriptPath
      : resolveCliRuntimeAssetPath('scripts', WORKFLOW_CODE_STEP_WORKER_SCRIPT);

  if (params.signal?.aborted) {
    return buildCancelledResult();
  }

  const stepController = new AbortController();
  const broker = createCodeModeBroker({
    connection: params.connection,
    signal: stepController.signal,
  });

  const logChunks: Buffer[] = [];
  const getLogs = () => Buffer.concat(logChunks).toString('utf8');

  return await new Promise<WorkflowCodeStepResult>((resolve) => {
    let settled = false;
    let completionScheduled = false;
    let terminationReason: 'timeout' | 'cancelled' | null = null;
    let pendingOutcome: WorkflowCodeStepResult | null = null;
    // The parent owns the response target. The worker reports which refusal escaped.
    const sessionAttentionRefusals = new Map<number, ScriptSessionAttentionRefusal>();
    let escalationTimer: NodeJS.Timeout | null = null;

    const localChild: ChildProcess | null = useManagedWorkspaceProcess
      ? null
      : spawn(runtimeExecutable, [workerScriptPath], {
          cwd,
          env,
          detached: process.platform !== 'win32',
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
        });
    const managedChild: WorkspaceChildProcess | null = useManagedWorkspaceProcess && params.workspaceSource
      ? params.workspaceSource.spawn({
          command: runtimeExecutable,
          args: ['-e', workerScriptSource!, '--', '--stdio-ipc'],
          cwd,
          env,
        })
      : null;
    const child = (localChild ?? managedChild)!;

    const sendToChild = (message: WorkerInboundMessage) => {
      if (managedChild) {
        if (managedChild.stdin.destroyed || managedChild.stdin.writableEnded) return;
        try {
          managedChild.stdin.write(JSON.stringify(message) + '\n');
        } catch {
          // Child stdin already closed.
        }
        return;
      }
      if (!localChild?.connected) return;
      try {
        localChild.send(message, () => {
          // Ignore asynchronous EPIPE if the child failed to spawn or exited early.
        });
      } catch {
        // Child IPC channel already closed.
      }
    };

    let cancelTimeout: (() => void) | undefined;
    let stopObservingApprovalWait: (() => void) | undefined;
    const cleanup = () => {
      cancelTimeout?.();
      try { stopObservingApprovalWait?.(); } catch (error) { reportWorkerCleanupFailure(error); }
      if (escalationTimer) {
        clearTimeout(escalationTimer);
        escalationTimer = null;
      }
      if (params.signal) {
        params.signal.removeEventListener('abort', onExternalAbort);
      }
      if (localChild?.connected) {
        try {
          localChild.disconnect();
        } catch (error) {
          reportWorkerCleanupFailure(error);
        }
      }
      // The worker is done. Descendants can still hold its inherited descriptors.
      child.stdout?.destroy();
      child.stderr?.destroy();
      if (localChild) {
        forceKillChildProcessGroup(localChild);
      } else if (managedChild) {
        managedChild.stdin.destroy();
        if (terminationReason === null) {
          void managedChild.terminateTree().catch(reportWorkerCleanupFailure);
        }
      }
    };

    const finish = (result: WorkflowCodeStepResult) => {
      if (settled) return;
      settled = true;
      stepController.abort();
      resolve(result);
      try {
        cleanup();
      } catch (error) {
        reportWorkerCleanupFailure(error);
      }
    };

    const settleTerminated = () => {
      if (terminationReason === 'timeout') {
        finish({
          ok: false,
          errorCode: 'code_step_timeout',
          error: `Code step timed out after ${timeoutMs}ms.`,
          failureCause: {
            phase: WORKFLOW_CODE_TIMEOUT_PHASE_V1,
            errorClass: 'Error',
            errorCode: 'code_step_timeout',
            httpStatus: null,
          },
          calls: broker.calls,
          logs: getLogs(),
        });
        return true;
      }
      if (terminationReason === 'cancelled') {
        finish({
          ok: false,
          errorCode: 'cancelled',
          error: params.signal?.reason instanceof Error ? params.signal.reason.message : 'Cancelled.',
          calls: broker.calls,
          logs: getLogs(),
        });
        return true;
      }
      return false;
    };

    const abortAndKill = (reason: 'timeout' | 'cancelled', message: string) => {
      if (terminationReason !== null) return;
      terminationReason = reason;
      stepController.abort(new Error(message));
      sendToChild({ type: 'abort', reason: message });
      if (managedChild) {
        void managedChild.terminateTree().catch((error: unknown) => {
          reportWorkerCleanupFailure(error);
          try {
            managedChild.kill('SIGKILL');
          } catch {
            // Already exited.
          }
        });
        return;
      }
      escalationTimer = terminateChildProcessGroup(localChild!);
    };

    const onExternalAbort = () => {
      const msg = params.signal?.reason instanceof Error ? params.signal.reason.message : 'Cancelled.';
      abortAndKill('cancelled', msg);
    };

    if (params.signal) {
      if (params.signal.aborted) {
        onExternalAbort();
      } else {
        params.signal.addEventListener('abort', onExternalAbort, { once: true });
      }
    }

    let remainingMs = timeoutMs;
    let runningSince = performance.now();
    const startTimeout = () => {
      cancelTimeout = armDeadlineTimer(runningSince + remainingMs, () => {
        abortAndKill('timeout', `Code step timed out after ${timeoutMs}ms.`);
      }, { unref: true, now: () => performance.now() });
    };
    startTimeout();
    stopObservingApprovalWait = params.connection.observeApprovalWait?.(waiting => {
      if (settled || completionScheduled || terminationReason !== null) return;
      if (waiting) {
        remainingMs = Math.max(0, remainingMs - (performance.now() - runningSince));
        cancelTimeout?.();
      } else {
        runningSince = performance.now();
        startTimeout();
      }
    });

    const completeWorker = (exitCode: number | null, exitSignal: NodeJS.Signals | null) => {
      if (settled || completionScheduled) return;
      completionScheduled = true;
      cancelTimeout?.();
      params.signal?.removeEventListener('abort', onExternalAbort);
      // Give queued IPC and output one turn to drain. Pipe EOF can belong to a descendant.
      setImmediate(() => {
        if (settleTerminated()) return;
        if (pendingOutcome) {
          finish({ ...pendingOutcome, logs: getLogs() });
          return;
        }
        finish({
          ok: false,
          errorCode: 'code_step_process_exited',
          error: `Code step process exited unexpectedly (${exitSignal ? `signal ${exitSignal}` : `code ${exitCode ?? 'unknown'}`}).`,
          ...(typeof exitCode === 'number' ? { exitCode } : {}),
          ...(exitSignal ? { exitSignal } : {}),
          calls: broker.calls,
          logs: getLogs(),
        });
      });
    };

    const handleWorkerMessage = (rawMessage: unknown) => {
      if (!rawMessage || typeof rawMessage !== 'object') return;
      const message = rawMessage as WorkerOutboundMessage;

      if (message.type === 'tool_request') {
        void (async () => {
          try {
            const result = await broker.execute(message.operation, message.input);
            sendToChild({ type: 'tool_response', id: message.id, ok: true, result });
          } catch (error) {
            if (error instanceof ScriptToolRefusal) {
              if (error.sessionAttentionRefusal) sessionAttentionRefusals.set(message.id, error.sessionAttentionRefusal);
              sendToChild({
                type: 'tool_response',
                id: message.id,
                ok: false,
                errorCode: error.code,
                error: error.message,
                ...(error.failureCause ? { failureCause: error.failureCause } : {}),
                ...(error.details === undefined ? {} : { details: error.details }),
              });
              return;
            }
            sendToChild({
              type: 'tool_response',
              id: message.id,
              ok: false,
              errorCode: stepController.signal.aborted ? 'cancelled' : 'tool_execution_failed',
              error: error instanceof Error ? error.message : String(error),
            });
          }
        })();
        return;
      }

      if (message.type === 'result') {
        const validated = validateStructuredOutput(message.serialized);
        pendingOutcome = validated.ok ? {
          ok: true,
          output: validated.output,
          calls: broker.calls,
          logs: getLogs(),
        } : {
          ok: false,
          errorCode: 'invalid_code_step_output',
          error: validated.error,
          calls: broker.calls,
          logs: getLogs(),
        };
        completeWorker(null, null);
        return;
      }

      if (message.type === 'exit') {
        completeWorker(message.exitCode, null);
        return;
      }

      if (message.type === 'error') {
        const sessionAttentionRefusal = message.refusedToolRequestId === undefined
          ? undefined : sessionAttentionRefusals.get(message.refusedToolRequestId);
        pendingOutcome = {
          ok: false,
          errorCode: message.code,
          error: message.message,
          // Only the preparation owner can attest that no worker started.
          ...(message.failureCause && message.failureCause.phase !== WORKFLOW_CODE_RUNTIME_PROBE_PHASE_V1 ? { failureCause: message.failureCause } : {}),
          ...(message.details === undefined ? {} : { details: message.details }),
          ...(sessionAttentionRefusal ? { sessionAttentionRefusal } : {}),
          calls: broker.calls,
          logs: getLogs(),
        };
        completeWorker(null, null);
      }
    };

    // Only the worker gets this prefix in its start message. The script and its
    // subprocesses can print arbitrary JSON on the very same pipe.
    const stdioFramePrefix = managedChild ? randomUUID() + ':' : undefined;
    if (managedChild && stdioFramePrefix) {
      let stdoutBuffer = '';
      managedChild.stdout.setEncoding('utf8');
      managedChild.stdout.on('data', (chunk: string) => {
        stdoutBuffer += chunk;
        let newlineIndex = stdoutBuffer.indexOf('\n');
        while (newlineIndex !== -1) {
          const line = stdoutBuffer.slice(0, newlineIndex);
          stdoutBuffer = stdoutBuffer.slice(newlineIndex + 1);
          newlineIndex = stdoutBuffer.indexOf('\n');
          if (line.startsWith(stdioFramePrefix)) {
            try {
              handleWorkerMessage(JSON.parse(line.slice(stdioFramePrefix.length)));
              continue;
            } catch {
              // Preserve a malformed frame as ordinary output.
            }
          }
          if (line.length > 0) logChunks.push(Buffer.from(line + '\n', 'utf8'));
        }
      });
      managedChild.stderr.on('data', (chunk: Buffer | string) => {
        logChunks.push(typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk);
      });
    } else if (localChild) {
      localChild.stdout?.on('data', (chunk: Buffer) => logChunks.push(chunk));
      localChild.stderr?.on('data', (chunk: Buffer) => logChunks.push(chunk));
      localChild.on('message', handleWorkerMessage);
    }

    child.once('error', (error) => {
      if (completionScheduled || settled) {
        reportWorkerCleanupFailure(error);
        return;
      }
      finish({
        ok: false,
        errorCode: (managedChild && readManagedWorkspaceFailureCode(error)) || 'code_step_spawn_failed',
        error: error.message,
        calls: broker.calls,
        logs: getLogs(),
      });
    });

    child.once('exit', completeWorker);

    sendToChild({
      type: 'start',
      ...(stdioFramePrefix ? { stdioFramePrefix } : {}),
      code: params.code,
      input: params.input ?? null,
      steps: params.steps ?? {},
      trigger: params.trigger ?? null,
    });
  });
}
