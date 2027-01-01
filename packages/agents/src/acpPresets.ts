import { parseAgentPermissionIntentV1Alias, type AgentPermissionIntentV1 } from '@happier-dev/protocol/runtime/permissionIntentV1';
import { CHANGE_TITLE_TOOL_NAME_ALIASES } from '@happier-dev/protocol/tools/v2/aliases';
import { listHappierToolAutoApprovedNamesV1, listHappierToolAutoApprovedNameSpellingsV1 } from '@happier-dev/protocol/tools/happierToolAutoApprovalV1';

type AgentAcpTimeouts = Partial<Readonly<{
  initMs: number;
  idleMs: number;
  toolCallMs: number | null;
  investigationToolCallMs: number | null;
  toolKindTimeouts: Readonly<Record<string, number | null>>;
}>>;

type AgentAcpToolNamePattern = Readonly<{
  name: string;
  patterns: readonly string[];
  inputFields?: readonly string[];
}>;

type AgentAcpToolNameInference = Readonly<{
  patterns?: readonly AgentAcpToolNamePattern[];
  preferLongestPattern?: boolean;
  unknownToolNames?: readonly string[];
  hintInputFields?: readonly string[];
  shellBridgeHint?: boolean;
  investigationToolIdPatterns?: readonly string[];
  investigationToolKinds?: readonly string[];
}>;

type AgentAcpPermissionIntent = AgentPermissionIntentV1;

export const ACP_AGENT_CLI_TRANSPORT_TIMEOUTS = Object.freeze({
  initMs: 90_000,
  toolCallMs: 120_000,
  investigationToolCallMs: 300_000,
  toolKindTimeouts: {
    think: 30_000,
  },
  idleMs: 500,
} satisfies AgentAcpTimeouts);

const ACP_COMMON_TOOL_NAME_PATTERNS = Object.freeze([
  { name: 'change_title', patterns: CHANGE_TITLE_TOOL_NAME_ALIASES, inputFields: ['title'] },
  { name: 'think', patterns: ['think'], inputFields: ['thought', 'thinking'] },
  { name: 'read', patterns: ['read', 'read_file', 'read-file'], inputFields: ['path', 'filePath', 'uri'] },
  { name: 'write', patterns: ['write', 'write_file', 'write_to_file', 'write-file'], inputFields: ['path', 'filePath', 'content', 'text'] },
  { name: 'edit', patterns: ['edit', 'apply_diff', 'apply_patch', 'apply-diff', 'apply-patch'], inputFields: ['changes', 'old_string', 'new_string', 'edits'] },
  { name: 'bash', patterns: ['bash', 'shell', 'exec', 'exec_command', 'execute_command'], inputFields: ['command', 'cmd'] },
  { name: 'glob', patterns: ['glob', 'glob_files'], inputFields: ['pattern', 'glob'] },
  { name: 'grep', patterns: ['grep', 'search_code', 'code_search'], inputFields: ['pattern', 'query', 'text'] },
  { name: 'ls', patterns: ['ls', 'list_files', 'ls_files'], inputFields: ['path', 'dir'] },
  { name: 'task', patterns: ['task', 'subtask'], inputFields: ['prompt'] },
  { name: 'mcp', patterns: ['use_mcp_tool', 'access_mcp_resource'], inputFields: ['server', 'tool', 'name', 'uri'] },
] satisfies readonly AgentAcpToolNamePattern[]);

export function createAcpToolNameInferencePreset(options?: Readonly<{
  shellBridgeHint?: boolean;
}>): AgentAcpToolNameInference {
  return Object.freeze({
    preferLongestPattern: true,
    unknownToolNames: ['other', 'Unknown tool', 'unknown'],
    hintInputFields: ['tool_name', 'toolName', 'name', 'title'],
    ...(options?.shellBridgeHint === true ? { shellBridgeHint: true } : {}),
    investigationToolIdPatterns: ['task'],
    investigationToolKinds: ['task'],
    patterns: ACP_COMMON_TOOL_NAME_PATTERNS,
  } satisfies AgentAcpToolNameInference);
}

export function normalizeAcpPermissionIntent(
  permissionMode: string | null | undefined,
  fallback: AgentAcpPermissionIntent = 'default',
): AgentAcpPermissionIntent {
  const intent = permissionMode ?? fallback;
  return typeof intent === 'string' ? parseAgentPermissionIntentV1Alias(intent) ?? fallback : fallback;
}

type AgentAcpToolPermissionValue = 'allow' | 'ask' | 'deny';
type AgentAcpToolPermissionPolicy =
  Readonly<Record<string, AgentAcpToolPermissionValue>>;

const ACP_TOOL_READ_PERMISSIONS = ['read', 'glob', 'grep', 'list', 'ls'] as const;
const ACP_TOOL_EDIT_PERMISSIONS = ['edit', 'write'] as const;
const ACP_TOOL_OTHER_COMMON_PERMISSIONS = ['bash', 'task'] as const;

export const ACP_WRITE_LIKE_PERMISSION_KINDS = Object.freeze([
  'external_directory',
  'doom_loop',
] as const);

// Retained public projection; the protocol owns the approval decision.
export const ACP_HAPPIER_MCP_BRIDGE_STATIC_APPROVAL_TOOL_NAMES = listHappierToolAutoApprovedNamesV1();

// These native permission maps are consumed by OpenCode/Kilo, whose MCP tool
// names are <server>_<tool>. ACP title aliases belong to host recognition only.
const ACP_TOOL_SAFE_ALLOW_PERMISSIONS = [
  'question',
  ...listHappierToolAutoApprovedNameSpellingsV1('happier_'),
  ...listHappierToolAutoApprovedNameSpellingsV1('happy_'),
];

const ACP_TOOL_KNOWN_PERMISSION_KEYS = [
  ...ACP_TOOL_READ_PERMISSIONS,
  ...ACP_TOOL_EDIT_PERMISSIONS,
  ...ACP_TOOL_OTHER_COMMON_PERMISSIONS,
  ...ACP_TOOL_SAFE_ALLOW_PERMISSIONS,
  ...ACP_WRITE_LIKE_PERMISSION_KINDS,
] as const;

function setPermissions(
  permissions: ReadonlyArray<string>,
  value: AgentAcpToolPermissionValue,
): Record<string, AgentAcpToolPermissionValue> {
  const policy: Record<string, AgentAcpToolPermissionValue> = {};
  for (const permission of permissions) {
    policy[permission] = value;
  }
  return policy;
}

function allowPermissions(
  permissions: ReadonlyArray<string>,
): Record<string, AgentAcpToolPermissionValue> {
  return setPermissions(permissions, 'allow');
}

const ACP_TOOL_PERMISSION_POLICY_YOLO: AgentAcpToolPermissionPolicy = Object.freeze({
  '*': 'allow',
  ...setPermissions(ACP_TOOL_KNOWN_PERMISSION_KEYS, 'allow'),
  ...allowPermissions(ACP_TOOL_SAFE_ALLOW_PERMISSIONS),
});

const ACP_TOOL_PERMISSION_POLICY_SAFE_YOLO: AgentAcpToolPermissionPolicy = Object.freeze({
  '*': 'ask',
  ...setPermissions(ACP_TOOL_KNOWN_PERMISSION_KEYS, 'ask'),
  ...allowPermissions(ACP_TOOL_SAFE_ALLOW_PERMISSIONS),
  ...allowPermissions(ACP_TOOL_READ_PERMISSIONS),
  ...allowPermissions(ACP_TOOL_EDIT_PERMISSIONS),
});

const ACP_TOOL_PERMISSION_POLICY_READ_ONLY: AgentAcpToolPermissionPolicy = Object.freeze({
  '*': 'deny',
  ...setPermissions(ACP_TOOL_KNOWN_PERMISSION_KEYS, 'deny'),
  ...allowPermissions(ACP_TOOL_SAFE_ALLOW_PERMISSIONS),
  ...allowPermissions(ACP_TOOL_READ_PERMISSIONS),
});

const ACP_TOOL_PERMISSION_POLICY_DEFAULT: AgentAcpToolPermissionPolicy = Object.freeze({
  '*': 'ask',
  ...setPermissions(ACP_TOOL_KNOWN_PERMISSION_KEYS, 'ask'),
  ...allowPermissions(ACP_TOOL_SAFE_ALLOW_PERMISSIONS),
  ...allowPermissions(ACP_TOOL_READ_PERMISSIONS),
});

export function resolveAcpToolPermissionPolicy(
  permissionMode: string | null | undefined,
): AgentAcpToolPermissionPolicy {
  const intent = normalizeAcpPermissionIntent(permissionMode);

  if (intent === 'yolo') {
    return ACP_TOOL_PERMISSION_POLICY_YOLO;
  }
  if (intent === 'safe-yolo') {
    return ACP_TOOL_PERMISSION_POLICY_SAFE_YOLO;
  }
  if (intent === 'read-only' || intent === 'plan') {
    return ACP_TOOL_PERMISSION_POLICY_READ_ONLY;
  }
  return ACP_TOOL_PERMISSION_POLICY_DEFAULT;
}
