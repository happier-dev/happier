import { formatMcpToolWireNameV1, parseMcpToolWireNameV1, type McpToolIdentityV1, type ResolvedMcpToolIdentityV1 } from '@happier-dev/protocol/mcp/servers/tools/mcpToolIdentityV1';
import type { McpToolVisibilityV1 } from '@happier-dev/protocol/mcp/servers/tools/mcpToolVisibilityV1';
import { resolveMcpToolDecisionV1 } from '@happier-dev/protocol/mcp/servers/tools/resolveMcpToolDecisionV1';
import type { AgentPermissionIntentV1 } from '@happier-dev/protocol/runtime/permissionIntentV1';
import type { McpServerCatalogSnapshotV1 } from '@happier-dev/protocol/mcp/servers/serverCatalogV1';
import { McpServerToolPolicyV1Schema, McpToolAnnotationsV1Schema } from '@happier-dev/protocol/mcp/servers/settingsV1';
import { z } from 'zod/mini';
import { asHostProtocolZod } from '@/plugins/runtime/protocolComposableZodAdapter';
import type { McpServerIdentity } from './assignMcpWireNames';

const approvalTool = z.strictObject({ name: z.string(), title: z.optional(z.string()),
  annotations: z.optional(asHostProtocolZod(McpToolAnnotationsV1Schema)) });
const approvalSettings = z.strictObject({ policy: z.optional(asHostProtocolZod(McpServerToolPolicyV1Schema)),
  tools: z.array(approvalTool) });
export const McpToolApprovalSettingsSchema = z.record(z.string().check(z.minLength(1)), approvalSettings);
type McpToolApprovalSettings = z.infer<typeof McpToolApprovalSettingsSchema>;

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
export type SelectedMcpToolPolicyInput = McpToolIdentityV1 & Readonly<{ appVisibility?: McpToolVisibilityV1 }>;

function readCatalogApprovalSettings(snapshot: McpServerCatalogSnapshotV1 | null, bound: McpServerIdentity) {
  if (snapshot?.status !== 'ready' || snapshot.authority !== 'active') return null;
  const server = snapshot.catalog.servers.find(server => server.id === bound.serverId);
  if (!server && !bound.plugin) return null;
  const settings = bound.plugin ? snapshot.catalog.pluginServers?.[bound.serverId] : server;
  return { policy: settings?.tools, tools: settings?.toolsSnapshot?.tools ?? [], serverTitle: server?.title ?? bound.serverTitle };
}

/** Connection material stays in the catalog owner. The runner needs only approval inputs. */
export function projectMcpToolApprovalSettings(snapshot: McpServerCatalogSnapshotV1 | null,
  identities: Readonly<Record<string, McpServerIdentity>>): McpToolApprovalSettings {
  const entries = new Map<string, z.infer<typeof approvalSettings>>();
  for (const [wireName, bound] of Object.entries(identities)) {
    const settings = readCatalogApprovalSettings(snapshot, bound);
    if (settings) entries.set(wireName, { policy: settings.policy,
      tools: settings.tools.map(({ name, title, annotations }) => ({ name, title, annotations })) });
  }
  return Object.fromEntries(entries);
}

/** Refuse an effect when a live policy became stricter than its prepared approval inputs. */
export function isPreparedMcpToolApprovalCurrent(input: Readonly<{
  settings: McpToolApprovalSettings;
  snapshot: McpServerCatalogSnapshotV1 | null;
  identity: McpServerIdentity;
  tool: McpToolIdentityV1;
}>): boolean {
  const { settings, snapshot, identity, tool } = input;
  if (!Object.hasOwn(settings, tool.server)) return false;
  const current = readCatalogApprovalSettings(snapshot, identity);
  if (!current) return false;
  const decide = (source: Pick<NonNullable<typeof current>, 'policy' | 'tools'>) =>
    resolveMcpToolDecisionV1({ policy: source.policy, toolName: tool.tool, permissionMode: 'default',
      annotations: source.tools.find(candidate => candidate.name === tool.tool)?.annotations });
  const before = decide(settings[tool.server]!);
  const after = decide(current);
  return after.exposed && (before.approval !== 'allow' || after.approval === 'allow')
    && (before.effectClass !== 'read' || after.effectClass === 'read');
}

/** Native permission only delivers the call to this host-owned transport. */
export function isManagedMcpTransportTool(toolName: string, context: McpToolPolicyContext | null): boolean {
  if (!context) return false;
  const identity = parseMcpToolWireNameV1(toolName, new Set(Object.keys(context.mcpServerIdentities)));
  return identity !== null && context.mcpServerIdentities[identity.server]?.managedDispatch === true;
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
  context: McpToolPolicyContext | null | undefined; selectedTool?: SelectedMcpToolPolicyInput }>): ResolvedMcpToolIdentityV1 | null {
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
  return { ...identity, item: { serverId: bound.serverId, ...(bound.plugin ? { plugin: bound.plugin } : {}) },
    serverTitle: settings.serverTitle,
    ...(tool?.title ? { toolTitle: tool.title } : {}), ...(tool?.annotations ? { annotations: tool.annotations } : {}),
    decision: resolveMcpToolDecisionV1({ policy: settings.policy, toolName: identity.tool, annotations: tool?.annotations,
      permissionMode: input.permissionMode, appVisibility: selected?.appVisibility }),
  };
}
