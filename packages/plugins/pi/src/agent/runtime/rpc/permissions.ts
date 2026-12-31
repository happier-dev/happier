import type { AgentSessionOpenRequest } from '@happier-dev/plugin-sdk/agents/runtime';
import { parsePermissionIntentAlias } from '@happier-dev/plugin-sdk/agents/runtime';

import type { PiPermissionMode } from './types.js';

const READ_ONLY_TOOLS = ['read', 'grep', 'find', 'ls'] as const;

const TOOL_LIST_REFUSAL = {
  code: 'agent_tool_list_unsupported',
  message: 'Pi cannot keep to a tool list. Choose another Agent, or start without the list.',
} as const;

// The native launch currently permits extensions to activate tools.
export function readPiToolListRefusal(configuration?: AgentSessionOpenRequest['configuration']) {
  return configuration?.unlistedTools === 'deny' ? TOOL_LIST_REFUSAL : null;
}

export function resolvePiConfiguredPermissionMode(
  configuration?: Pick<NonNullable<AgentSessionOpenRequest['configuration']>, 'permissionIntent' | 'workspaceWrites'>,
): PiPermissionMode | undefined {
  // Pi has no native approval callback. Keep its non-writing catalog when a Role requires an answer.
  const ceiling = configuration?.workspaceWrites;
  return ceiling === 'deny' || ceiling === 'ask' ? 'read-only' : configuration?.permissionIntent.value ?? undefined;
}

type PiPermissionIntent = 'default' | 'read-only' | 'safe-yolo' | 'yolo' | 'plan';

export type PiPermissionModeResolutionV1 = Readonly<{
  // `null` preserves Pi's native catalog, including extension/custom tools.
  tools: readonly string[] | null;
  resolvedIntent: PiPermissionIntent;
  diagnostic: Readonly<{
    kind: 'unknown_permission_mode';
    requestedMode: string;
    appliedIntent: 'read-only';
  }> | null;
}>;

function normalizePermissionMode(permissionMode?: PiPermissionMode): PiPermissionIntent | null {
  const rawMode = typeof permissionMode === 'string' ? permissionMode.trim() : '';
  if (!rawMode) return 'default';
  return parsePermissionIntentAlias(rawMode);
}

function toolsForIntent(intent: PiPermissionIntent): readonly string[] | null {
  if (intent === 'plan' || intent === 'read-only') return READ_ONLY_TOOLS;
  return null;
}

export type PiEffectiveLaunchPermissionPolicy = 'read-only-tools' | 'native-catalog';

export function resolvePiEffectiveLaunchPermissionPolicy(
  permissionMode?: PiPermissionMode,
): PiEffectiveLaunchPermissionPolicy {
  return resolvePiToolsForPermissionMode(permissionMode).tools === null
    ? 'native-catalog'
    : 'read-only-tools';
}

// The tools allowlist enforces restricted Pi permissions. There is no native
// ask/respond flow, so unrecognized modes resolve to the read-only loadout.
export function resolvePiToolsForPermissionMode(permissionMode?: PiPermissionMode): PiPermissionModeResolutionV1 {
  const resolvedIntent = normalizePermissionMode(permissionMode);
  if (resolvedIntent) {
    return { tools: toolsForIntent(resolvedIntent), resolvedIntent, diagnostic: null };
  }
  return {
    tools: READ_ONLY_TOOLS,
    resolvedIntent: 'read-only',
    diagnostic: {
      kind: 'unknown_permission_mode',
      requestedMode: typeof permissionMode === 'string' ? permissionMode : String(permissionMode),
      appliedIntent: 'read-only',
    },
  };
}

export function buildPiToolsForPermissionMode(permissionMode?: PiPermissionMode): readonly string[] | null {
  return resolvePiToolsForPermissionMode(permissionMode).tools;
}
