import type { ToolAnnotations } from "@/mcp/sdk/server";
import type { ActionExecuteFailure, ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';

export type HappierBuiltInToolDefinition = Readonly<{
  name: string;
  title: string;
  description: string;
  toolId?: string;
  actionId?: string;
  inputSchema: unknown;
  contextualDefaults?: import('@happier-dev/protocol').ActionContextualDefaults;
  outputSchema?: unknown;
  safety?: 'safe' | 'danger';
  inputHints?: unknown;
  examples?: unknown;
  promptSnippet?: string;
  promptGuidelines?: readonly string[];
  availability?: unknown;
  annotations?: ToolAnnotations;
  _meta?: Readonly<Record<string, unknown>>;
}>;

/** Tells a Run's Agent that the Session it started won't wake it with its result. */
export type StartedSessionResultNotice = Readonly<{
  returnsToRun: false;
  /** The lead Session, when it gets the result instead. */
  goesToSessionId?: string;
  message: string;
}>;

/** An Action's result with what only the calling Agent is told. It never leaves this process as Action output. */
export type AgentActionExecuteResult = ActionExecuteResult
  & Readonly<{ startedSessionResult?: StartedSessionResultNotice }>;

export type HappierBuiltInToolDispatchResult =
  | Extract<AgentActionExecuteResult, { ok: true }>
  | (ActionExecuteFailure & Readonly<{ candidates?: string[] }>);
