import { extractShellCommand } from '@happier-dev/protocol/activity/shellCommand';
import { findActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { resolveActionSurfaceAvailability, type ActionSurfaceAvailability } from '@happier-dev/protocol/actions/actionSurfaceAvailability';
import type { ActionSessionAddressV1 } from '@happier-dev/protocol/actions/sessionTargetV1';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import { parseQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import type { ActionId } from '@happier-dev/protocol';

import type { PermissionMode } from '@/api/types';
import { resolveHappierActionPermission, type HappierActionPermissionResult } from '@/agent/permissions/happierActionPermission';

import { normalizeActionExecuteInput } from './actionToolContext';
import { getEquivalentActionIdForBuiltInTool } from './actionToolCatalog';
import { parseTrustedHappierToolsShellBridgeCommand } from './runtime/buildHappierToolsShellBridgeCommand';

function normalizeToolName(raw: unknown): string {
  return String(raw ?? '').trim();
}

function normalizeFirstPartyHappierToolName(toolName: string): string | null {
  const normalized = normalizeToolName(toolName);
  if (!normalized) return null;
  if (normalized.startsWith('mcp__happier__')) return normalized.slice('mcp__happier__'.length);
  if (normalized.startsWith('happier__')) return normalized.slice('happier__'.length);
  if (normalized.startsWith('happier_')) return normalized.slice('happier_'.length);
  if (getEquivalentActionIdForBuiltInTool(normalized)) return normalized;
  return null;
}

type HappierToolCall = Readonly<{ toolName: string; input: unknown }>;
type ParsedHappierToolCall = HappierToolCall & Readonly<{ shellSessionId?: string }>;

function readHappierActionToolCall(params: HappierToolCall): ParsedHappierToolCall | null {
  const firstPartyToolName = normalizeFirstPartyHappierToolName(params.toolName);
  if (!firstPartyToolName) {
    const providerToolName = normalizeToolName(params.toolName).toLowerCase();
    if (providerToolName !== 'bash' && providerToolName !== 'execute' && providerToolName !== 'shell') {
      return null;
    }
    const command = extractShellCommand(params.input);
    const bridge = command ? parseTrustedHappierToolsShellBridgeCommand(command) : null;
    if (!bridge || bridge.kind !== 'call' || bridge.source !== 'happier') return null;
    return {
      toolName: bridge.tool.trimEnd(),
      input: bridge.args,
      shellSessionId: bridge.sessionId ?? undefined,
    };
  }
  return { toolName: firstPartyToolName, input: params.input };
}

function readActionId(call: HappierToolCall): string | null {
  if (call.toolName !== 'action_execute') return getEquivalentActionIdForBuiltInTool(call.toolName);
  const { actionId } = readRecord(call.input);
  return typeof actionId === 'string' ? actionId.trim() : null;
}

function readActionInput(call: HappierToolCall): unknown {
  // Some Agents send the input as JSON text. Every check reads here what the Action will run with.
  return call.toolName === 'action_execute' ? normalizeActionExecuteInput(readRecord(call.input).input) : call.input;
}

export function resolveHappierActionInvocation(params: HappierToolCall): Readonly<{ actionId: ActionId; input: unknown }> | null {
  const call = readHappierActionToolCall(params);
  if (!call) return null;
  const actionId = readActionId(call);
  const spec = actionId ? findActionSpec(actionId) : null;
  return spec ? { actionId: spec.id, input: readActionInput(call) } : null;
}

export function resolveHappierActionForMcpToolName(params: HappierToolCall): ActionId | null {
  return resolveHappierActionInvocation(params)?.actionId ?? null;
}

export type HappierActionPermissionDecision =
  | (HappierActionPermissionResult & Readonly<{ actionId: ActionId }>)
  | Readonly<{ decision: null; actionId: null }>
  | Readonly<{ decision: null; actionId: null; forwardToBridge: true }>
  | Readonly<{ decision: null; actionId: null; unavailable: ActionSurfaceAvailability }>;

export function resolveProviderPermissionForHappierAction(params: HappierToolCall & Readonly<{
  permissionMode: PermissionMode;
  sessionModeKind?: Parameters<typeof resolveHappierActionPermission>[0]['sessionModeKind'];
  readCallerSession?: () => ActionSessionAddressV1 | undefined;
  callerSession?: ActionSessionAddressV1;
  callerIsSession?: boolean;
  callerIsDetachedRun?: boolean;
  reviewVerification?: Parameters<typeof resolveHappierActionPermission>[0]['reviewVerification'];
}>): HappierActionPermissionDecision {
  const call = readHappierActionToolCall(params);
  if (!call) return { decision: null, actionId: null };
  const actionId = readActionId(call);
  if (!actionId) return { decision: null, actionId: null };
  if (call.toolName === 'action_execute') {
    if (parseQualifiedPluginActionId(actionId)) {
      // The shell bridge can use the named Session's permissions when there is no local MCP context.
      if (call.shellSessionId !== undefined && call.shellSessionId !== params.readCallerSession?.()?.sessionId) {
        return { decision: null, actionId: null };
      }
      return { decision: null, actionId: null, forwardToBridge: true };
    }
    const availability = resolveActionSurfaceAvailability({ actionId, surface: 'agent' });
    if (availability.reason === 'unknown_action' || availability.reason === 'unsupported_surface') {
      return { decision: null, actionId: null, unavailable: availability };
    }
  }
  const spec = findActionSpec(actionId);
  if (!spec) return { decision: null, actionId: null };

  const callerSession = params.callerSession ?? (params.permissionMode === 'plan' || params.permissionMode === 'read-only'
    ? params.readCallerSession?.() : undefined);
  // A shell call that names another Session can run with that Session's tools, where the entry would take it for that Session's own call.
  const callsOwnTools = call.shellSessionId === undefined || call.shellSessionId === callerSession?.sessionId;
  const permission = resolveHappierActionPermission({
    spec, permissionMode: params.permissionMode, sessionModeKind: params.sessionModeKind,
    input: readActionInput(call),
    callerSession, callerIsSession: params.callerIsSession && callsOwnTools,
    callerIsDetachedRun: params.callerIsDetachedRun && callsOwnTools, defaultSessionId: callerSession?.sessionId,
    reviewVerification: params.reviewVerification,
  });
  return permission.decision === 'approved'
    ? { decision: 'approved', actionId: spec.id }
    : { ...permission, actionId: spec.id };
}
