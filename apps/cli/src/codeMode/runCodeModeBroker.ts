import { ActionApprovalRequestCreatedResultAnswerSchema } from '@happier-dev/protocol/actions/actionApprovalRequestCreatedResultV1';
import { type ActionExecuteFailure, type ActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { ApprovalProfileSessionAttentionActionIdV1 } from '@happier-dev/protocol/actions/approvalProfiles';

export type ScriptToolOperation = 'search' | 'describe' | 'call';

export type ScriptSessionAttentionRefusal = Readonly<{
  actionId: ApprovalProfileSessionAttentionActionIdV1;
  input: Readonly<{ sessionId: string; requestId: string; turnId?: string }>;
}>;

export type ScriptToolResult =
  | Readonly<{ ok: true; result: unknown }>
  | Readonly<{
      ok: false;
      errorCode: string;
      error: string;
      details?: ActionExecuteFailure['details'];
      failureCause?: ActionFailureCauseV1;
      sessionAttentionRefusal?: ScriptSessionAttentionRefusal;
    }>;

export type ScriptToolConnection = Readonly<{
  execute: (operation: ScriptToolOperation, input: Record<string, unknown>, signal: AbortSignal) => Promise<ScriptToolResult>;
  /** First approval wait opening and last approval wait closing for this step. */
  observeApprovalWait?: (listener: (waiting: boolean) => void) => () => void;
  close: () => void | Promise<void>;
}>;

export type ScriptToolCallRecord = {
  operation: ScriptToolOperation;
  source?: string;
  tool?: string;
  ok?: boolean;
  errorCode?: string;
  failureCause?: ActionFailureCauseV1;
};

export class ScriptToolRefusal extends Error {
  readonly code: string;
  readonly failureCause?: ActionFailureCauseV1;
  readonly details?: ActionExecuteFailure['details'];
  readonly sessionAttentionRefusal?: ScriptSessionAttentionRefusal;

  constructor(result: Extract<ScriptToolResult, { ok: false }>) {
    super(result.error);
    this.name = 'ScriptToolRefusal';
    this.code = result.errorCode;
    this.failureCause = result.failureCause;
    this.details = result.details;
    this.sessionAttentionRefusal = result.sessionAttentionRefusal;
  }
}

export function createActionProxy(
  invoke: (id: string, args: unknown) => Promise<unknown>,
  path: readonly string[] = [],
): unknown {
  return new Proxy((args: unknown = {}) => invoke(path.join('.'), args), {
    get: (_target, key) =>
      typeof key === 'string' && key !== 'then'
        ? createActionProxy(invoke, [...path, key])
        : undefined,
  });
}

export function createMcpProxy(
  invoke: (source: string, tool: string, args: unknown) => Promise<unknown>,
): unknown {
  return new Proxy(Object.create(null) as Record<string, unknown>, {
    get: (_target, source) =>
      typeof source === 'string' && source !== 'then'
        ? new Proxy(Object.create(null) as Record<string, unknown>, {
            get: (_server, tool) =>
              typeof tool === 'string' && tool !== 'then'
                ? (args: unknown = {}) => invoke(source, tool, args)
                : undefined,
          })
        : undefined,
  });
}

export type CodeModeToolsSurface = Readonly<{
  search: (input?: Record<string, unknown>) => Promise<unknown>;
  describe: (input: Record<string, unknown>) => Promise<unknown>;
  call: (input: Record<string, unknown>) => Promise<unknown>;
}>;

export type CodeModeBroker = Readonly<{
  execute: (operation: ScriptToolOperation, input: Record<string, unknown>) => Promise<unknown>;
  tools: CodeModeToolsSurface;
  happier: unknown;
  mcp: unknown;
  calls: ScriptToolCallRecord[];
}>;

/**
 * Canonical Action & MCP broker shared by `happier tools run` and Workflow `kind: 'code'` steps.
 * Every `happier.*`, `mcp.<server>.<tool>(...)`, and `tools.{search,describe,call}` invocation
 * passes through this single owner so approvals, explicit denies, and typed causes never split-brain.
 */
export function createCodeModeBroker(params: Readonly<{
  connection: ScriptToolConnection;
  signal: AbortSignal;
}>): CodeModeBroker {
  const calls: ScriptToolCallRecord[] = [];

  const execute = async (operation: ScriptToolOperation, input: Record<string, unknown>): Promise<unknown> => {
    params.signal.throwIfAborted();
    const call: ScriptToolCallRecord = {
      operation,
      ...(typeof input.source === 'string' ? { source: input.source } : {}),
      ...(typeof input.tool === 'string' ? { tool: input.tool } : {}),
    };
    calls.push(call);
    const request = operation === 'search' && input.limit === undefined ? { ...input, limit: null } : input;
    const answer = await params.connection.execute(operation, request, params.signal);
    const result: ScriptToolResult = operation === 'call' && input.source === 'happier'
      && answer.ok && ActionApprovalRequestCreatedResultAnswerSchema.safeParse(answer.result).success
      ? { ok: false, errorCode: 'approval_required', error: 'This Action is still awaiting approval and may run later.' }
      : answer;
    if (result.ok) {
      const payload = result.result;
      const isMcpError = operation === 'call' && input.source !== 'happier'
        && payload !== null && typeof payload === 'object' && 'isError' in payload && payload.isError === true;
      call.ok = !isMcpError;
      return payload;
    }
    call.ok = false;
    call.errorCode = result.errorCode;
    if (result.failureCause) call.failureCause = result.failureCause;
    throw new ScriptToolRefusal(result);
  };

  const tools: CodeModeToolsSurface = {
    search: (input: Record<string, unknown> = {}) => execute('search', input),
    describe: (input: Record<string, unknown>) => execute('describe', input),
    call: (input: Record<string, unknown>) => execute('call', input),
  };

  const happier = createActionProxy((tool, args) => tools.call({ source: 'happier', tool, args }));
  const mcp = createMcpProxy((source, tool, args) => tools.call({ source, tool, args }));

  return { execute, tools, happier, mcp, calls };
}

export const AsyncFunction = Object.getPrototypeOf(async () => undefined).constructor as new (
  ...args: string[]
) => (...parameters: unknown[]) => Promise<unknown>;

export async function runCodeModeInProcess(params: Readonly<{
  code: string;
  broker: CodeModeBroker;
  console: Console;
  signal: AbortSignal;
}>): Promise<unknown> {
  const run = new AsyncFunction('tools', 'happier', 'mcp', 'console', 'signal', `"use strict";\n${params.code}`);
  return await new Promise<unknown>((resolve, reject) => {
    if (params.signal.aborted) {
      reject(params.signal.reason ?? new Error('Cancelled.'));
      return;
    }
    const onAbort = () => reject(params.signal.reason ?? new Error('Cancelled.'));
    params.signal.addEventListener('abort', onAbort, { once: true });
    Promise.resolve(run(params.broker.tools, params.broker.happier, params.broker.mcp, params.console, params.signal)).then(
      (value) => {
        params.signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (error) => {
        params.signal.removeEventListener('abort', onAbort);
        reject(error);
      },
    );
  });
}
