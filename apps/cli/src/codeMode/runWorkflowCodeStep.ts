import { spawn, type ChildProcess } from 'node:child_process';
import type { ActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';

import { sessionProcessEnvironment, sessionWorkingDirectory } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { buildMissingJavaScriptRuntimeMessage } from '@/packagedRuntime/js/buildMissingJavaScriptRuntimeMessage';
import { resolveJavaScriptRuntimeExecutable } from '@/packagedRuntime/js/resolveJavaScriptRuntimeExecutable';
import { taskkillWindowsProcessTree } from '@/subprocess/supervision/taskkillWindowsProcessTree';
import { isBun } from '@/utils/runtime';
import {
  createCodeModeBroker,
  ScriptToolRefusal,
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
export const DEFAULT_WORKFLOW_CODE_STEP_MAX_OUTPUT_BYTES = 256 * 1024;
export const DEFAULT_WORKFLOW_CODE_STEP_MAX_LOG_BYTES = 64 * 1024;

export type WorkflowCodeStepPlacement = 'machine' | 'sandbox' | 'shared_server';

export type WorkflowCodeStepOutput = Readonly<{
  outcome?: string;
  decision?: string;
  fingerprint?: string | null;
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
      failureCause?: ActionFailureCauseV1;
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
  maxOutputBytes?: number;
  maxLogBytes?: number;
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  signal?: AbortSignal;
  runtimeExecutable?: string;
}>;

type WorkerOutboundMessage =
  | { type: 'tool_request'; id: number; operation: ScriptToolOperation; input: Record<string, unknown> }
  | { type: 'result'; serialized: string }
  | { type: 'error'; code: string; message: string; failureCause?: ActionFailureCauseV1 };

type WorkerInboundMessage =
  | {
      type: 'start';
      code: string;
      input: unknown;
      steps: Record<string, unknown>;
      trigger: unknown;
      maxOutputBytes: number;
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
      failureCause?: ActionFailureCauseV1;
    }
  | { type: 'abort'; reason?: string };

/**
 * Self-contained CommonJS worker executed in a bounded short-lived child process on
 * the user's Machine or Happier-managed Sandbox (ordinary Machine/Sandbox access per
 * PLAN-D1 r2 §9; no `--permission` flags or frozen-tool ceremony).
 *
 * Proxies every `happier.*`, `mcp.<server>.<tool>(...)`, and `tools.{search,describe,call}`
 * invocation over IPC back to the parent's canonical `createCodeModeBroker`.
 */
const WORKFLOW_CODE_STEP_WORKER_SOURCE = `
"use strict";
const { Console } = require("node:console");

const scriptConsole = new Console({ stdout: process.stderr, stderr: process.stderr });
const AsyncFunction = Object.getPrototypeOf(async () => undefined).constructor;
const pending = new Map();
let nextId = 1;
const abortController = new AbortController();

class WorkerScriptToolRefusal extends Error {
  constructor(code, message, failureCause) {
    super(message);
    this.name = "ScriptToolRefusal";
    this.code = code;
    this.failureCause = failureCause;
  }
}

function sendAndExit(payload) {
  if (typeof process.send !== "function" || !process.connected) {
    process.exit(0);
    return;
  }
  process.send(payload, () => {
    process.exit(0);
  });
}

function sendToolRequest(operation, input) {
  if (abortController.signal.aborted) {
    return Promise.reject(abortController.signal.reason || new Error("Cancelled."));
  }
  const id = nextId++;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    try {
      process.send({ type: "tool_request", id, operation, input: input || {} });
    } catch (err) {
      pending.delete(id);
      reject(err);
    }
  });
}

function createActionProxy(invoke, path) {
  const segments = path || [];
  return new Proxy((args) => invoke(segments.join("."), args === undefined ? {} : args), {
    get(_target, key) {
      return typeof key === "string" && key !== "then"
        ? createActionProxy(invoke, segments.concat([key]))
        : undefined;
    },
  });
}

function createMcpProxy(invoke) {
  return new Proxy(Object.create(null), {
    get(_target, source) {
      return typeof source === "string" && source !== "then"
        ? new Proxy(Object.create(null), {
            get(_server, tool) {
              return typeof tool === "string" && tool !== "then"
                ? (args) => invoke(source, tool, args === undefined ? {} : args)
                : undefined;
            },
          })
        : undefined;
    },
  });
}

const tools = {
  search: (input) => sendToolRequest("search", input || {}),
  describe: (input) => sendToolRequest("describe", input || {}),
  call: (input) => sendToolRequest("call", input || {}),
};
const happier = createActionProxy((tool, args) => tools.call({ source: "happier", tool, args }));
const mcp = createMcpProxy((source, tool, args) => tools.call({ source, tool, args }));

process.on("message", (msg) => {
  if (!msg || typeof msg !== "object") return;

  if (msg.type === "abort") {
    const err = new Error(msg.reason || "Cancelled.");
    abortController.abort(err);
    for (const entry of pending.values()) {
      entry.reject(err);
    }
    pending.clear();
    return;
  }

  if (msg.type === "tool_response") {
    const entry = pending.get(msg.id);
    if (!entry) return;
    pending.delete(msg.id);
    if (msg.ok) {
      entry.resolve(msg.result);
    } else {
      entry.reject(new WorkerScriptToolRefusal(msg.errorCode || "tool_failed", msg.error || "Tool failed.", msg.failureCause));
    }
    return;
  }

  if (msg.type === "start") {
    (async () => {
      try {
        const fn = new AsyncFunction(
          "input",
          "steps",
          "trigger",
          "tools",
          "happier",
          "mcp",
          "console",
          "signal",
          '"use strict";\\n' + msg.code
        );
        const raw = await fn(
          msg.input,
          msg.steps,
          msg.trigger,
          tools,
          happier,
          mcp,
          scriptConsole,
          abortController.signal
        );
        const normalized = raw === undefined || raw === null ? {} : raw;
        let serialized;
        try {
          serialized = JSON.stringify(normalized);
        } catch (err) {
          sendAndExit({
            type: "error",
            code: "invalid_code_step_output",
            message: "Code step output must be JSON-serializable: " + (err instanceof Error ? err.message : String(err)),
          });
          return;
        }
        if (typeof serialized !== "string") {
          sendAndExit({
            type: "error",
            code: "invalid_code_step_output",
            message: "Code step output must be a JSON object.",
          });
          return;
        }
        if (Buffer.byteLength(serialized, "utf8") > msg.maxOutputBytes) {
          sendAndExit({
            type: "error",
            code: "code_step_output_too_large",
            message: "Code step JSON output exceeded maximum allowed size (" + msg.maxOutputBytes + " bytes).",
          });
          return;
        }
        sendAndExit({ type: "result", serialized });
      } catch (err) {
        const code = err && typeof err.code === "string" ? err.code : "code_step_failed";
        const message = err instanceof Error ? err.message : String(err);
        const failureCause = err && typeof err === "object" && "failureCause" in err ? err.failureCause : undefined;
        sendAndExit({ type: "error", code, message, failureCause });
      }
    })();
  }
});
`;

function validateStructuredOutput(serialized: string):
  | Readonly<{ ok: true; output: WorkflowCodeStepOutput }>
  | Readonly<{ ok: false; error: string }> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(serialized);
  } catch (error) {
    return { ok: false, error: `Invalid JSON output: ${error instanceof Error ? error.message : String(error)}` };
  }

  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return { ok: false, error: 'Code step output must be a JSON object.' };
  }

  const record = parsed as Record<string, unknown>;
  if (record.outcome !== undefined && typeof record.outcome !== 'string') {
    return { ok: false, error: 'Code step output field "outcome" must be a string when present.' };
  }
  if (record.decision !== undefined && typeof record.decision !== 'string') {
    return { ok: false, error: 'Code step output field "decision" must be a string when present.' };
  }
  if (record.fingerprint !== undefined && record.fingerprint !== null && typeof record.fingerprint !== 'string') {
    return { ok: false, error: 'Code step output field "fingerprint" must be a string or null when present.' };
  }
  if (record.summary !== undefined && record.summary !== null && typeof record.summary !== 'string') {
    return { ok: false, error: 'Code step output field "summary" must be a string or null when present.' };
  }

  return { ok: true, output: record as WorkflowCodeStepOutput };
}

function terminateChildProcessGroup(child: ChildProcess): NodeJS.Timeout | null {
  const pid = child.pid;
  if (!pid || child.exitCode !== null || child.signalCode !== null) {
    return null;
  }

  if (process.platform === 'win32') {
    void taskkillWindowsProcessTree({ pid, force: true, tree: true }).catch(() => {
      try {
        child.kill('SIGKILL');
      } catch {
        // Process already exited.
      }
    });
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

  const escalationTimer = setTimeout(() => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    try {
      process.kill(-pid, 'SIGKILL');
    } catch {
      try {
        child.kill('SIGKILL');
      } catch {
        // Process already exited.
      }
    }
  }, 200);
  escalationTimer.unref?.();
  return escalationTimer;
}

function appendBoundedLog(state: { chunks: string[]; bytes: number; truncated: boolean }, chunk: Buffer, maxBytes: number): void {
  if (state.truncated || maxBytes <= 0) return;
  const remaining = maxBytes - state.bytes;
  if (remaining <= 0) {
    state.truncated = true;
    return;
  }
  if (chunk.byteLength <= remaining) {
    state.chunks.push(chunk.toString('utf8'));
    state.bytes += chunk.byteLength;
    return;
  }
  state.chunks.push(chunk.subarray(0, remaining).toString('utf8'));
  state.bytes = maxBytes;
  state.truncated = true;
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
  const maxOutputBytes =
    typeof params.maxOutputBytes === 'number' && Number.isFinite(params.maxOutputBytes) && params.maxOutputBytes > 0
      ? params.maxOutputBytes
      : DEFAULT_WORKFLOW_CODE_STEP_MAX_OUTPUT_BYTES;
  const maxLogBytes =
    typeof params.maxLogBytes === 'number' && Number.isFinite(params.maxLogBytes) && params.maxLogBytes >= 0
      ? params.maxLogBytes
      : DEFAULT_WORKFLOW_CODE_STEP_MAX_LOG_BYTES;

  if (params.signal?.aborted) {
    return {
      ok: false,
      errorCode: 'cancelled',
      error: params.signal.reason instanceof Error ? params.signal.reason.message : 'Cancelled.',
      calls: [],
      logs: '',
    };
  }

  const runtimeExecutable =
    params.runtimeExecutable ??
    resolveJavaScriptRuntimeExecutable({
      isBunRuntime: isBun(),
      processEnv: env,
      cwd,
    });

  if (!runtimeExecutable) {
    return {
      ok: false,
      errorCode: 'javascript_runtime_unavailable',
      error: buildMissingJavaScriptRuntimeMessage('Workflow code step'),
      calls: [],
      logs: '',
    };
  }

  const stepController = new AbortController();
  const broker = createCodeModeBroker({
    connection: params.connection,
    signal: stepController.signal,
  });

  const logState = { chunks: [] as string[], bytes: 0, truncated: false };
  const getLogs = () => logState.chunks.join('');

  return await new Promise<WorkflowCodeStepResult>((resolve) => {
    let settled = false;
    let terminationReason: 'timeout' | 'cancelled' | null = null;
    let pendingOutcome: WorkflowCodeStepResult | null = null;
    let escalationTimer: NodeJS.Timeout | null = null;

    const child = spawn(runtimeExecutable, ['-e', WORKFLOW_CODE_STEP_WORKER_SOURCE], {
      cwd,
      env,
      detached: process.platform !== 'win32',
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    });

    const sendToChild = (message: WorkerInboundMessage) => {
      if (!child.connected) return;
      try {
        child.send(message);
      } catch {
        // Child IPC channel already closed.
      }
    };

    const cleanup = () => {
      clearTimeout(timeoutTimer);
      if (escalationTimer) {
        clearTimeout(escalationTimer);
        escalationTimer = null;
      }
      if (params.signal) {
        params.signal.removeEventListener('abort', onExternalAbort);
      }
      if (child.connected) {
        try {
          child.disconnect();
        } catch {
          // Already disconnected.
        }
      }
    };

    const finish = (result: WorkflowCodeStepResult) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(result);
    };

    const abortAndKill = (reason: 'timeout' | 'cancelled', message: string) => {
      if (terminationReason !== null) return;
      terminationReason = reason;
      stepController.abort(new Error(message));
      sendToChild({ type: 'abort', reason: message });
      escalationTimer = terminateChildProcessGroup(child);
    };

    const onExternalAbort = () => {
      const msg = params.signal?.reason instanceof Error ? params.signal.reason.message : 'Cancelled.';
      abortAndKill('cancelled', msg);
    };

    if (params.signal) {
      params.signal.addEventListener('abort', onExternalAbort, { once: true });
    }

    const timeoutTimer = setTimeout(() => {
      abortAndKill('timeout', `Code step timed out after ${timeoutMs}ms.`);
    }, timeoutMs);
    timeoutTimer.unref?.();

    child.stdout?.on('data', (chunk: Buffer) => appendBoundedLog(logState, chunk, maxLogBytes));
    child.stderr?.on('data', (chunk: Buffer) => appendBoundedLog(logState, chunk, maxLogBytes));

    child.on('message', (rawMessage: unknown) => {
      if (!rawMessage || typeof rawMessage !== 'object') return;
      const message = rawMessage as WorkerOutboundMessage;

      if (message.type === 'tool_request') {
        void (async () => {
          try {
            const result = await broker.execute(message.operation, message.input);
            sendToChild({ type: 'tool_response', id: message.id, ok: true, result });
          } catch (error) {
            if (error instanceof ScriptToolRefusal) {
              sendToChild({
                type: 'tool_response',
                id: message.id,
                ok: false,
                errorCode: error.code,
                error: error.message,
                ...(error.failureCause ? { failureCause: error.failureCause } : {}),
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
        if (!validated.ok) {
          pendingOutcome = {
            ok: false,
            errorCode: 'invalid_code_step_output',
            error: validated.error,
            calls: broker.calls,
            logs: getLogs(),
          };
          return;
        }
        pendingOutcome = {
          ok: true,
          output: validated.output,
          calls: broker.calls,
          logs: getLogs(),
        };
        return;
      }

      if (message.type === 'error') {
        pendingOutcome = {
          ok: false,
          errorCode: message.code,
          error: message.message,
          ...(message.failureCause ? { failureCause: message.failureCause } : {}),
          calls: broker.calls,
          logs: getLogs(),
        };
      }
    });

    child.once('error', (error) => {
      finish({
        ok: false,
        errorCode: 'code_step_spawn_failed',
        error: error.message,
        calls: broker.calls,
        logs: getLogs(),
      });
    });

    child.once('close', (exitCode, exitSignal) => {
      if (terminationReason === 'timeout') {
        finish({
          ok: false,
          errorCode: 'code_step_timeout',
          error: `Code step timed out after ${timeoutMs}ms.`,
          calls: broker.calls,
          logs: getLogs(),
        });
        return;
      }
      if (terminationReason === 'cancelled') {
        finish({
          ok: false,
          errorCode: 'cancelled',
          error: params.signal?.reason instanceof Error ? params.signal.reason.message : 'Cancelled.',
          calls: broker.calls,
          logs: getLogs(),
        });
        return;
      }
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

    sendToChild({
      type: 'start',
      code: params.code,
      input: params.input ?? null,
      steps: params.steps ?? {},
      trigger: params.trigger ?? null,
      maxOutputBytes,
    });
  });
}
