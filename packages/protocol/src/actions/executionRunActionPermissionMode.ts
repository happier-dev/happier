import { z } from '../zodRuntimePolicy.js';

import {
  SESSION_PERMISSION_INTENT_INPUTS,
  parseSessionPermissionModeAlias,
} from '../sessions/metadata/sessionPermissionModes.js';
import { parseAgentPermissionIntentV1Alias, type AgentPermissionIntentV1 } from '../runtime/permissionIntentV1.js';
import type { ExecutionRunIntent } from '../execution/runs/runPrimitives.js';
import { isReadOnlyExecutionRunStartActionIdV1 } from './actionIds.js';

/** Retained execution-run wire values for mixed-version daemon compatibility. */
export const EXECUTION_RUN_ACTION_PERMISSION_MODES = [
  'read_only',
  'default',
  'workspace_write',
  'yolo',
  'no_tools',
] as const;
export type ExecutionRunActionPermissionMode = (typeof EXECUTION_RUN_ACTION_PERMISSION_MODES)[number];

/** Preferred values exposed by Action, MCP, and CLI discovery. */
export const EXECUTION_RUN_ACTION_PERMISSION_INPUTS = SESSION_PERMISSION_INTENT_INPUTS;

/** What the two middle choices do not promise, for an Agent choosing one; people read the app's own sentences. */
export const PERMISSION_INTENT_LIMITS_DESCRIPTION =
  'read_only is for reading and planning; some agents can still make edits. auto edits files without asking; some agents also run riskier commands without asking.';

export const EXECUTION_RUN_ACTION_PERMISSION_MODE_DESCRIPTION =
  `Permission intent. Preferred values: ${EXECUTION_RUN_ACTION_PERMISSION_INPUTS.join(' | ')}. Compatible aliases are accepted. ${PERMISSION_INTENT_LIMITS_DESCRIPTION}`;

function normalizeExecutionRunActionPermissionMode(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  // Runs distinguish no tools from read-only tools; Session aliases do not.
  if (value === 'no_tools') return value;

  const mode = parseSessionPermissionModeAlias(value);
  switch (mode) {
    case 'read-only':
      return 'read_only';
    case 'safe-yolo':
    case 'acceptEdits':
      return 'workspace_write';
    case 'bypassPermissions':
      return 'yolo';
    case 'default':
    case 'yolo':
      return mode;
    default:
      return value;
  }
}

export const ExecutionRunActionPermissionModeSchema = (<I extends z.core.$ZodType, O extends z.core.$ZodType>(input: I, output: O) => new z.ZodMiniPipe({ type: 'pipe', in: input, out: output }) as z.ZodMiniPipe<I, O>)(z.transform(normalizeExecutionRunActionPermissionMode), z.enum(EXECUTION_RUN_ACTION_PERMISSION_MODES)).check(z.describe(EXECUTION_RUN_ACTION_PERMISSION_MODE_DESCRIPTION));

/**
 * The reverse direction of the schema above: a retained run token as the Agent
 * permission intent a runtime understands. `no_tools` and `read_only` both run
 * read-only (tool removal is the run policy's job); `workspace_write` is the
 * closest intent, `safe-yolo`. Unknown values run with the Agent's default.
 */
export function executionRunPermissionIntentV1(raw: string): AgentPermissionIntentV1 {
  const mode = String(raw ?? '').trim().toLowerCase();
  if (!mode) return 'default';
  if (mode === 'read_only' || mode === 'no_tools') return 'read-only';
  if (mode === 'workspace_write') return 'safe-yolo';
  return parseAgentPermissionIntentV1Alias(mode) ?? 'default';
}

/** Voice uses ordinary approval; delegates may edit the workspace; other intents read. */
export function defaultExecutionRunPermissionMode(
  intent: ExecutionRunIntent,
): ExecutionRunActionPermissionMode {
  return intent === 'voice_agent' ? 'default' : intent === 'delegate' ? 'workspace_write' : 'read_only';
}

/**
 * A Session permission mode (what a launcher's permission picker lists) as the run token a start
 * sends. Plan mode narrows to `read_only`; unknown modes keep the Agent default.
 */
export function executionRunPermissionModeFromSessionModeV1(mode: string): ExecutionRunActionPermissionMode {
  if (mode === 'read-only' || mode === 'plan') return 'read_only';
  if (mode === 'safe-yolo' || mode === 'acceptEdits') return 'workspace_write';
  if (mode === 'yolo' || mode === 'bypassPermissions') return 'yolo';
  return 'default';
}

/**
 * Which permission levels a start action's launch surface may offer (`null`: any), and the level a
 * draft starts with (`null`: leave it unset; admission applies `defaultExecutionRunPermissionMode`).
 */
export function executionRunActionPermissionPolicyV1(actionId: string): Readonly<{
  allowed: readonly ExecutionRunActionPermissionMode[] | null;
  defaultMode: ExecutionRunActionPermissionMode | null;
}> {
  if (isReadOnlyExecutionRunStartActionIdV1(actionId)) return { allowed: ['read_only'], defaultMode: 'read_only' };
  if (actionId === 'subagents.delegate.start') return { allowed: null, defaultMode: defaultExecutionRunPermissionMode('delegate') };
  return { allowed: null, defaultMode: null };
}

/**
 * The permission field a read-only start declares: the one level its policy allows. Declared, so the level its
 * request stores is read back where a person approves it.
 */
export function readOnlyExecutionRunPermissionFieldV1(actionId: 'review.start' | 'subagents.plan.start') {
  return {
    path: 'permissionMode',
    title: 'Permission mode',
    description: 'For reading and planning. Some agents can still make edits.',
    widget: 'select' as const,
    options: (executionRunActionPermissionPolicyV1(actionId).allowed ?? []).map(value => ({ value, label: 'Read only' })),
  };
}
