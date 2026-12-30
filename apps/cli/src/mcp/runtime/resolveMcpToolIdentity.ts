import { formatMcpToolWireNameV1, parseMcpToolWireNameV1, type McpToolIdentityV1, type ResolvedMcpToolIdentityV1 } from '@happier-dev/protocol/mcp/servers/tools/mcpToolIdentityV1';
import { McpToolVisibilityV1Schema, type McpToolVisibilityV1 } from '@happier-dev/protocol/mcp/servers/tools/mcpToolVisibilityV1';
import { isUnapprovedWorkForAnotherPersonV1 } from '@happier-dev/protocol/actions/actionRequestAttributionV1';
import type { ActionRequestAttributionV1 } from '@happier-dev/protocol/actions/actionRequestAttributionSchemaV1';
import { resolveMcpToolDecisionV1 } from '@happier-dev/protocol/mcp/servers/tools/resolveMcpToolDecisionV1';
import type { AgentPermissionIntentV1 } from '@happier-dev/protocol/runtime/permissionIntentV1';
import type { McpServerCatalogSnapshotV1 } from '@happier-dev/protocol/mcp/servers/serverCatalogV1';
import { McpServerToolPolicyV1Schema, McpToolAnnotationsV1Schema, type McpToolAnnotationsV1 } from '@happier-dev/protocol/mcp/servers/settingsV1';
import { z } from 'zod/mini';
import { asHostProtocolZod } from '@/plugins/runtime/protocolComposableZodAdapter';
import type { McpServerIdentity } from './assignMcpWireNames';

const approvalTool = z.strictObject({ name: z.string(), title: z.optional(z.string()),
  annotations: z.optional(asHostProtocolZod(McpToolAnnotationsV1Schema)),
  /** What a search shows, so that it needn't start the server. */
  description: z.optional(z.string()), visibility: z.optional(asHostProtocolZod(McpToolVisibilityV1Schema)) });
const approvalSettings = z.strictObject({ policy: z.optional(asHostProtocolZod(McpServerToolPolicyV1Schema)),
  tools: z.array(approvalTool) });
export const McpToolApprovalSettingsSchema = z.record(z.string().check(z.minLength(1)), approvalSettings);
export type McpToolApprovalSettings = z.infer<typeof McpToolApprovalSettingsSchema>;

export type McpToolPolicyContext = Readonly<{
  catalog: McpServerCatalogSnapshotV1 | null;
  mcpServerIdentities: Readonly<Record<string, McpServerIdentity>>;
  admittedApprovalSettings?: McpToolApprovalSettings;
  /** The Session launch mounted its own reserved Happier MCP bridge. */
  hasManagedHappierMcp?: true;
  /** The captured catalog owner's existing demand/in-flight admission. */
  prepareCatalog?: () => Promise<unknown>;
}>;

/** The selected bridge already knows the exact wire key and tool name. */
export type SelectedMcpToolPolicyInput = McpToolIdentityV1 & Readonly<{ appVisibility?: McpToolVisibilityV1;
  /** What the running server says about the tool now. */
  annotations?: McpToolAnnotationsV1 }>;

/**
 * Whether a call is the work of the Account whose servers these are: its own turn, or its own click in an MCP App.
 * Without a turn or person to name, it is not.
 */
export function isOwnMcpToolCall(input: Readonly<{ accountId: string | null | undefined; requesterAccountId?: string;
  turn: Readonly<{ actionRequestAttributionV1?: ActionRequestAttributionV1 }> | null | undefined }>): boolean {
  const { accountId, requesterAccountId, turn } = input;
  if (!accountId) return false;
  if (requesterAccountId !== undefined) return requesterAccountId === accountId;
  return Boolean(turn) && !isUnapprovedWorkForAnotherPersonV1({ runtimeAccountId: accountId,
    actionRequestAttributionV1: turn?.actionRequestAttributionV1 });
}

export function readCatalogApprovalSettings(snapshot: McpServerCatalogSnapshotV1 | null, bound: McpServerIdentity) {
  if (snapshot?.status !== 'ready' || snapshot.authority !== 'active') return null;
  const server = snapshot.catalog.servers.find(server => server.id === bound.serverId);
  if (!server && !bound.plugin) return null;
  const settings = bound.plugin ? snapshot.catalog.pluginServers?.[bound.serverId] : server;
  return { policy: settings?.tools, tools: settings?.toolsSnapshot?.tools ?? [], serverTitle: server?.title ?? bound.serverTitle };
}

/** Connection material stays in the catalog owner. The runner needs only approval inputs;
 * a known call needs only its own tool. */
export function projectMcpToolApprovalSettings(snapshot: McpServerCatalogSnapshotV1 | null,
  identities: Readonly<Record<string, McpServerIdentity>>, toolName?: string): McpToolApprovalSettings {
  const entries = new Map<string, z.infer<typeof approvalSettings>>();
  for (const [wireName, bound] of Object.entries(identities)) {
    const settings = readCatalogApprovalSettings(snapshot, bound);
    if (!settings) continue;
    const isProjected = (name: string) => toolName === undefined || name === toolName;
    entries.set(wireName, {
      policy: settings.policy && { ...settings.policy,
        overrides: Object.fromEntries(Object.entries(settings.policy.overrides).filter(([name]) => isProjected(name))) },
      tools: settings.tools.filter(({ name }) => isProjected(name)).map(({ name, title, annotations, description, visibility }) =>
        ({ name, title, annotations, ...(toolName === undefined ? { description, visibility } : {}) })),
    });
  }
  return Object.fromEntries(entries);
}

/** Native permission only delivers the call to this host-owned transport. */
export function isManagedMcpTransportTool(toolName: string, context: McpToolPolicyContext | null): boolean {
  if (!context) return false;
  const identity = parseMcpToolWireNameV1(toolName, new Set(Object.keys(context.mcpServerIdentities)));
  return identity !== null && context.mcpServerIdentities[identity.server]?.managedDispatch === true;
}

/** An MCP tool that no catalog row governs, such as one from the Agent's own configuration. */
export function isMcpToolOutsideCatalog(toolName: string, context: McpToolPolicyContext | null): boolean {
  const identity = parseMcpToolWireNameV1(toolName);
  return identity !== null && identity.server !== 'happier'
    && !parseMcpToolWireNameV1(toolName, new Set(Object.keys(context?.mcpServerIdentities ?? {})));
}

/** Await known loading authority before an interactive request is published. */
export function prepareMcpToolCatalog(input: Readonly<{
  toolName: string; context: McpToolPolicyContext | null | undefined;
}>): Promise<void> | undefined {
  const context = input.context;
  if (!context?.prepareCatalog || (context.catalog && context.catalog.status !== 'loading')) return;
  if (!parseMcpToolWireNameV1(input.toolName, new Set(Object.keys(context.mcpServerIdentities)))) return;
  // Failed admission retains the ordinary unresolved-identity Ask fallback.
  // The hydration owner supplies currentness, failure state and shared work.
  return context.prepareCatalog().then(() => undefined, () => undefined);
}

/** Resolves host-owned wire identity against the current admitted Account row. */
export function resolveMcpToolIdentity(input: Readonly<{ toolName: string; permissionMode: AgentPermissionIntentV1;
  context: McpToolPolicyContext | null | undefined; selectedTool?: SelectedMcpToolPolicyInput; ownWork?: boolean }>): ResolvedMcpToolIdentityV1 | null {
  if (!input.context) return null;
  const selected = input.selectedTool;
  const identity = selected
    ? { server: selected.server, tool: selected.tool }
    : parseMcpToolWireNameV1(input.toolName, new Set(Object.keys(input.context.mcpServerIdentities)));
  if (!identity || !Object.hasOwn(input.context.mcpServerIdentities, identity.server)) return null;
  if (selected && formatMcpToolWireNameV1(selected.server, selected.tool) !== input.toolName) return null;
  const bound = input.context.mcpServerIdentities[identity.server]!;
  const admitted = input.context.admittedApprovalSettings;
  const settings = admitted
    ? (Object.hasOwn(admitted, identity.server) ? { ...admitted[identity.server]!, serverTitle: bound.serverTitle } : null)
    : readCatalogApprovalSettings(input.context.catalog, bound);
  if (!settings) return null;
  const tool = settings.tools.find(tool => tool.name === identity.tool);
  // Once the running server has listed the tool, what it says now counts, also when it says nothing.
  const annotations = selected ? selected.annotations : tool?.annotations;
  return { ...identity, item: { serverId: bound.serverId, ...(bound.plugin ? { plugin: bound.plugin } : {}) },
    serverTitle: settings.serverTitle,
    ...(tool?.title ? { toolTitle: tool.title } : {}), ...(annotations ? { annotations } : {}),
    decision: resolveMcpToolDecisionV1({ policy: settings.policy, toolName: identity.tool, annotations,
      permissionMode: input.permissionMode, appVisibility: selected?.appVisibility, ownWork: input.ownWork }),
  };
}
