import { resolveSessionCapabilitiesV1, type ResolveSessionCapabilitiesV1Result } from '@happier-dev/protocol/reach/resolveSessionCapabilitiesV1';
import { projectManagedMcpSelectionV1, type ManagedMcpSelectionProjectionV1 } from '@happier-dev/protocol/mcp/servers/previewV1';
import { parseMcpPluginItemIdV1, type McpServersSettingsV1, type McpPluginItemV1 } from '@happier-dev/protocol/mcp/servers/settingsV1';
import { assignMcpWireNames, type McpServerIdentity } from '../runtime/assignMcpWireNames';
import type { SessionCapabilitySelectionV1 } from '@happier-dev/protocol/reach/sessionCapabilitySelectionV1';
import { isReachRuleAgentApplicableV1, type ReachContextV1 } from '@happier-dev/protocol/reach/resolveReachV1';
import { SessionMcpSelectionV1Schema } from '@happier-dev/protocol/mcp/servers/sessionSelectionV1';
import { SessionSkillSelectionV1Schema } from '@happier-dev/protocol/reach/sessionCapabilitySelectionV1';
import { resolveSessionProjectKey, type SessionProjectKeyResolution, type SessionProjectPromptStackInput } from '@/workspaces/resolveSessionProjectKey';
import { createRealpathNormalizer, realpathReachRules } from './createRealpathNormalizer';
import { readSessionCapabilitySelectionFromMetadataV1 } from '@happier-dev/protocol/reach/sessionCapabilityMetadataV1';
import { areSessionMcpSelectionsEquivalent } from '@happier-dev/protocol/mcp/servers/sessionSelectionV1';

type DirectoryCapabilityParams = Readonly<{
  settings: McpServersSettingsV1; machineId: string; directory: string | null;
  agentId?: string | null; projectKey?: string | null; machinePlatform?: ReachContextV1['machinePlatform'];
  selection?: SessionCapabilitySelectionV1 | null; agentAcceptsUserMcp?: boolean;
  skills?: Parameters<typeof resolveSessionCapabilitiesV1>[0]['skills'];
  isFeatureEnabled?: Parameters<typeof resolveSessionCapabilitiesV1>[0]['isFeatureEnabled'];
  mcpPluginItems?: readonly McpPluginItemV1[];
  nativeServerNames?: readonly string[];
}>;
export type DirectoryCapabilitySessionProject = Omit<SessionProjectPromptStackInput, 'machineId' | 'directory'> & Readonly<{
  readAssociation?: () => Promise<SessionProjectKeyResolution>;
}>;
export type DirectoryCapabilityResult = ResolveSessionCapabilitiesV1Result & ManagedMcpSelectionProjectionV1
  & Readonly<{ context: ReachContextV1; projectKey?: string | null; mcpServerIdentities: Readonly<Record<string, McpServerIdentity>> }>;

/** Explicitly disabled defaults and no effective includes need no catalog,
 * plugin projection, or native name discovery. Canonical policy equality owns
 * exclude precedence for both catalog and plugin identities. */
export function hasExplicitlyEmptyManagedMcpSelection(metadata: unknown): boolean {
  const selection = readSessionCapabilitySelectionFromMetadataV1(metadata).mcp;
  return areSessionMcpSelectionsEquivalent(selection, { ...selection, managedServersEnabled: false,
    forceIncludeServerIds: [] });
}

export class SessionCapabilityProjectPendingError extends Error {
  readonly code = 'preparation_pending';
  readonly status = this.code;

  constructor(readonly reason: Extract<SessionProjectKeyResolution, { kind: 'pending' }>['reason']) {
    super(reason);
    this.name = 'SessionCapabilityProjectPendingError';
  }
}

/** Real filesystem comparison and Account Project association at the machine boundary. */
export function resolveSessionCapabilitiesForDirectory(params: DirectoryCapabilityParams & Readonly<{ sessionProject: DirectoryCapabilitySessionProject }>): Promise<DirectoryCapabilityResult>;
export function resolveSessionCapabilitiesForDirectory(params: DirectoryCapabilityParams & Readonly<{ sessionProject?: never }>): DirectoryCapabilityResult;
export function resolveSessionCapabilitiesForDirectory(params: DirectoryCapabilityParams & Readonly<{ sessionProject?: DirectoryCapabilitySessionProject }>): DirectoryCapabilityResult | Promise<DirectoryCapabilityResult>;
export function resolveSessionCapabilitiesForDirectory(params: DirectoryCapabilityParams & Readonly<{ sessionProject?: DirectoryCapabilitySessionProject }>): DirectoryCapabilityResult | Promise<DirectoryCapabilityResult> {
  if (!params.sessionProject) return resolveForContext(params);
  return resolveForSession(params, params.sessionProject);
}

function needsProjectAssociation(params: DirectoryCapabilityParams): boolean {
  const agentId = params.agentId ?? null;
  if (
    (params.agentAcceptsUserMcp ?? params.agentId == null)
    && params.settings.bindings.some(rule => rule.target.t === 'project' && isReachRuleAgentApplicableV1(rule, agentId))
  ) {
    const mcp = SessionMcpSelectionV1Schema.parse(params.selection?.mcp ?? {});
    if (mcp.managedServersEnabled) {
      const excludedServerIds = mcp.forceExcludeServerIds.length > 0 ? new Set(mcp.forceExcludeServerIds) : null;
      const receivableIds = new Set<string>();
      for (const server of params.settings.servers) {
        if (!excludedServerIds?.has(server.id)) receivableIds.add(server.id);
      }
      for (const item of params.mcpPluginItems ?? []) {
        if (!excludedServerIds?.has(item.itemId)) receivableIds.add(item.itemId);
      }
      if (params.settings.bindings.some(rule => rule.target.t === 'project' && isReachRuleAgentApplicableV1(rule, agentId) && receivableIds.has(rule.serverId))) {
        return true;
      }
    }
  }
  if (params.skills?.rules.some(rule => rule.target.t === 'project' && isReachRuleAgentApplicableV1(rule, agentId))) {
    const skills = SessionSkillSelectionV1Schema.parse(params.selection?.skills ?? {});
    const excludedSkillIds = skills.forceExcludeSkillIds.length > 0 ? new Set(skills.forceExcludeSkillIds) : null;
    const receivableIds = new Set<string>();
    for (const item of params.skills.items) {
      if (!excludedSkillIds?.has(item.skillId)) receivableIds.add(item.skillId);
    }
    return params.skills.rules.some(rule => rule.target.t === 'project' && isReachRuleAgentApplicableV1(rule, agentId) && receivableIds.has(rule.skillId));
  }
  return false;
}

async function resolveForSession(params: DirectoryCapabilityParams, sessionProject: DirectoryCapabilitySessionProject): Promise<DirectoryCapabilityResult> {
  sessionProject.signal?.throwIfAborted();
  if (params.projectKey !== undefined || !needsProjectAssociation(params)) return resolveForContext(params);
  const project = await (sessionProject.readAssociation?.() ?? resolveSessionProjectKey({ ...sessionProject, machineId: params.machineId,
    ...(params.directory === null ? {} : { directory: params.directory }) }));
  if (project.kind === 'pending') throw new SessionCapabilityProjectPendingError(project.reason);
  return resolveForContext({ ...params, projectKey: project.kind === 'resolved' ? project.projectKey : null });
}

function projectCapabilitiesWithWireNames(params: Readonly<{
  result: ResolveSessionCapabilitiesV1Result;
  settings: McpServersSettingsV1;
  context: ReachContextV1;
  projectKey?: string | null;
  selection?: SessionCapabilitySelectionV1['mcp'] | null;
  nativeServerNames?: readonly string[];
}>): DirectoryCapabilityResult {
  const identities = assignMcpWireNames({ nativeServerNames: params.nativeServerNames, items: params.result.mcp.items.map(item => {
    const plugin = item.source === 'plugin' ? parseMcpPluginItemIdV1(item.id) : null;
    return { serverId: item.id, name: item.name, serverTitle: item.title ?? item.name, ...(plugin ? { plugin } : {}) };
  }) });
  return { ...params.result, context: params.context, projectKey: params.projectKey, mcpServerIdentities: identities.mcpServerIdentities,
    ...projectManagedMcpSelectionV1(params.result, { settings: params.settings, context: params.context,
      selection: params.selection, wireNamesByServerId: identities.wireNamesByServerId }) };
}

/** Re-assigns wire names and re-projects managed MCP selection on an already-resolved capability result without re-running realpath sweeps or reach resolution. */
export function reprojectSessionCapabilitiesWithNativeServerNames(params: Readonly<{
  resolved: DirectoryCapabilityResult;
  settings: McpServersSettingsV1;
  nativeServerNames: readonly string[];
}>): DirectoryCapabilityResult {
  return projectCapabilitiesWithWireNames({
    result: params.resolved,
    settings: params.settings,
    context: params.resolved.context,
    projectKey: params.resolved.projectKey,
    selection: params.resolved.selection,
    nativeServerNames: params.nativeServerNames,
  });
}

function resolveForContext(params: DirectoryCapabilityParams): DirectoryCapabilityResult {
  const normalizePath = createRealpathNormalizer();
  const reachScope = { machineId: params.machineId, directory: params.directory } as const;
  const context: ReachContextV1 = { machineId: params.machineId, directory: params.directory === null ? null : normalizePath(params.directory),
    machinePlatform: params.machinePlatform ?? (process.platform === 'win32' ? 'win32' : 'posix'),
    projectKey: params.projectKey ?? null, agentId: params.agentId ?? null };
  const settings = { ...params.settings,
    bindings: realpathReachRules(params.settings.bindings, normalizePath, reachScope),
    servers: params.directory === null
      ? params.settings.servers
      : params.settings.servers.map(server => server.configOverrides ? { ...server, configOverrides: server.configOverrides.map(override =>
        override.target.t === 'workspace' && override.target.machineId === params.machineId
          ? { ...override, target: { ...override.target, workspaceRoot: normalizePath(override.target.workspaceRoot) } }
          : override) } : server),
  };
  const mcpPluginItems = params.mcpPluginItems?.map(item => ({ ...item, rules: realpathReachRules(item.rules, normalizePath, reachScope) }));
  const skills = params.skills ? { ...params.skills, rules: realpathReachRules(params.skills.rules, normalizePath, reachScope) } : null;
  const result = resolveSessionCapabilitiesV1({ context, mcp: settings, mcpPluginItems, skills, selection: params.selection ?? {},
    isFeatureEnabled: params.isFeatureEnabled,
    // A neutral machine projection has no Agent; named Agents supply their declared fact.
    agentAcceptsUserMcp: params.agentAcceptsUserMcp ?? params.agentId == null });
  // Undefined means no association read was required; null is an observed unassociated Session.
  return projectCapabilitiesWithWireNames({
    result,
    settings,
    context,
    projectKey: params.projectKey,
    selection: params.selection?.mcp,
    nativeServerNames: params.nativeServerNames,
  });
}
