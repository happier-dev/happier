import type { AgentPermissionIntentV1 } from '../../../runtime/permissionIntentV1.js';
import { UNCHOSEN_MCP_SERVER_TOOL_DEFAULT_V1, type McpServerToolPolicyV1, type McpServerToolsSnapshotV1, type McpToolAnnotationsV1 } from '../settingsV1.js';
import { z } from '../../../zodRuntimePolicy.js';
import { lazyZodSchema } from '../../../lazyZodSchema.js';
import { defineProtocolLiteral, defineProtocolObject, defineProtocolUnion } from '../../../plugins/actions/protocolComposableSchema.js';
import { asProtocolZod } from '../../../plugins/actions/internalProtocolZodAdapter.js';
import type { McpToolVisibilityV1 } from './mcpToolVisibilityV1.js';

export type McpToolDecisionV1 = Readonly<{ exposed: boolean; approval: 'allow' | 'ask' | 'deny'; effectClass: 'read' | 'write' | 'unknown'; source: 'tool' | 'server_default' | 'permission_mode' }>;
export const McpToolDecisionV1Schema = lazyZodSchema(() => z.strictObject({
  exposed: z.boolean(), approval: z.enum(['allow', 'ask', 'deny']), effectClass: z.enum(['read', 'write', 'unknown']), source: z.enum(['tool', 'server_default', 'permission_mode']),
}));
export type McpToolLaunchPolicyV1 = Readonly<{ unlisted: 'allow' | 'ask' | 'deny'; tools: Readonly<Record<string, 'off' | 'allow' | 'ask' | 'deny'>> }>;
const McpToolApprovalV1Definition = defineProtocolUnion([
  defineProtocolLiteral('allow'), defineProtocolLiteral('ask'), defineProtocolLiteral('deny'),
]);
const McpToolLaunchPolicyV1Definition = defineProtocolObject({
  unlisted: McpToolApprovalV1Definition,
  tools: defineProtocolObject({}, { policy: 'additive-open/preserve',
    additionalProperties: defineProtocolUnion([defineProtocolLiteral('off'), McpToolApprovalV1Definition]) }),
}, { policy: 'closed' });
export const McpToolLaunchPolicyV1Schema: z.ZodMiniType<McpToolLaunchPolicyV1, McpToolLaunchPolicyV1> = asProtocolZod(McpToolLaunchPolicyV1Definition);
export const McpToolLaunchPoliciesV1Schema: z.ZodMiniType<Readonly<Record<string, McpToolLaunchPolicyV1>>, Readonly<Record<string, McpToolLaunchPolicyV1>>> = asProtocolZod(defineProtocolObject({}, {
  policy: 'additive-open/preserve', additionalProperties: McpToolLaunchPolicyV1Definition,
}));

export function resolveMcpToolDecisionV1(input: Readonly<{ policy: McpServerToolPolicyV1 | undefined; toolName: string; annotations?: McpToolAnnotationsV1; permissionMode: AgentPermissionIntentV1; appVisibility?: McpToolVisibilityV1;
  /** The host knows this call as the work of the person whose server it is. Without it, an unchosen server asks. */
  ownWork?: boolean }>): McpToolDecisionV1 {
  const defaultSetting = input.policy?.default ?? (input.ownWork ? UNCHOSEN_MCP_SERVER_TOOL_DEFAULT_V1 : 'ask');
  const override = input.policy && Object.hasOwn(input.policy.overrides, input.toolName)
    ? input.policy.overrides[input.toolName] : undefined;
  const effectClass = defaultSetting === 'allow_read_only' && input.annotations?.readOnlyHint === true ? 'read' : 'unknown';
  const source = override === undefined ? 'server_default' : 'tool';
  if (override === 'off' || (input.appVisibility && !input.appVisibility.includes('app'))) {
    return { exposed: false, approval: 'deny', effectClass, source };
  }
  const requested = override ?? (defaultSetting === 'allow_all' || defaultSetting === 'allow_read_only' && effectClass === 'read' ? 'allow' : 'ask');
  const approval = input.permissionMode === 'yolo' ? 'allow'
    : input.permissionMode === 'read-only' || input.permissionMode === 'plan' ? effectClass === 'read' ? requested : 'deny'
      : requested;
  return { exposed: true, approval, effectClass, source: approval === requested ? source : 'permission_mode' };
}
export function projectMcpToolLaunchPolicyV1(input: Readonly<{ policy: McpServerToolPolicyV1 | undefined; snapshot: McpServerToolsSnapshotV1 | undefined; permissionMode: AgentPermissionIntentV1 }>): McpToolLaunchPolicyV1 {
  // Tool names come from the server, so `__proto__` must stay an ordinary entry.
  const tools = new Map<string, 'off' | 'allow' | 'ask' | 'deny'>();
  const snapshotTools = input.snapshot?.tools;
  // A launch serves everybody's turns. What only the person's own work may do is left to the host's answer per call.
  const decide = (tool: Readonly<{ toolName: string; annotations?: McpToolAnnotationsV1 }>) => {
    const { policy, permissionMode } = input;
    const decision = resolveMcpToolDecisionV1({ policy, permissionMode, ...tool });
    if (!decision.exposed) return 'off';
    return decision.approval === 'deny' && resolveMcpToolDecisionV1({ policy, permissionMode, ...tool, ownWork: true }).approval === 'allow'
      ? 'ask' : decision.approval;
  };
  if (snapshotTools) {
    for (let i = 0; i < snapshotTools.length; i += 1) {
      const tool = snapshotTools[i]!;
      tools.set(tool.name, decide({ toolName: tool.name, annotations: tool.annotations }));
    }
  }
  const overrides = input.policy?.overrides;
  if (overrides) {
    for (const toolName in overrides) {
      if (!Object.prototype.hasOwnProperty.call(overrides, toolName) || tools.has(toolName)) continue;
      tools.set(toolName, decide({ toolName }));
    }
  }
  const unlisted = resolveMcpToolDecisionV1({ policy: input.policy ? { default: input.policy.default, overrides: {} } : undefined,
    toolName: '', permissionMode: input.permissionMode }).approval;
  return { unlisted, tools: Object.fromEntries(tools) };
}
