import type {
  BuiltInMcpPreviewEntryV1,
  DaemonMcpServersDetectWarningV1,
  DaemonMcpServersPreviewResponse,
  DetectedMcpServerV1,
  McpServersSettingsV1,
  SessionCapabilitySelectionV1,
} from '@happier-dev/protocol';

import { resolveSessionCapabilitiesForDirectory, type DirectoryCapabilitySessionProject } from '@/mcp/servers/resolveSessionCapabilitiesForDirectory';
import { agentReceivesUserMcpServersV1 } from '@happier-dev/protocol/plugins/contributions/agentContributionV2';
import { resolveAgentToolsDelivery } from '@/agent/tools/happierTools/runtime/resolveAgentToolsDelivery';
import { readAgentCatalogSnapshot } from '@/agent/catalog/snapshot';
import type { ResolvedCatalogEntry } from '@/plugins/projection/registry/types';
import type { McpPluginItemV1 } from '@happier-dev/protocol/mcp/servers/settingsV1';
import type { SkillRuleV1 } from '@happier-dev/protocol/reach/reachRuleV1';
import type { AccountArtifactHeader } from '@/api/artifacts/accountArtifactStore';
import type { SkillArtifactStore } from '@/prompts/skills/library/readSkillLibraryContent';
import { resolveAgentSkillsCapability, resolveAgentNativeSkillDirectories } from '@/agent/skills/resolveAgentSkillsCapability';
import { resolveCapabilityApplyAgentFacts } from '@/session/runtime/capabilityApplyFacts';
import { prepareSessionSkillPlan } from '@/prompts/skills/runtime/prepareSessionSkillPlan';
import { FIRST_PARTY_SKILLS_V1, type ReadOnlySkillV1 } from '@happier-dev/protocol/prompts/library/skills/firstPartySkillsV1';
import { readReadOnlySkillContentV1 } from '@happier-dev/protocol/prompts/library/promptBundleSchemas';
import { isSessionHappierToolsEnabled } from '@happier-dev/protocol/reach/sessionCapabilityMetadataV1';
import { resolveCapabilityApplyTimingV1, readCapabilityLaunchRestartFromMetadataV1 } from '@happier-dev/protocol/reach/capabilityApplyTimingV1';
import type { SpawnCapabilitiesPreviewOutputV1 } from '@happier-dev/protocol/actions/specs/sessionCapabilities';
import type { FeatureId } from '@happier-dev/protocol/features/catalog';
import { resolveControllerWorkspaceToolPolicy } from '@/daemon/agentRuntime/sessionWorkspaceFileActions';
import type { ResolvedExecutablePluginRuntimeRegistry } from '@/plugins/runtime/composition/executableTypes';
import { readLoadedMcpNativeServerNames } from '../runtime/assignMcpWireNames';

import { buildManagedMcpPreviewEntries } from './buildManagedMcpPreviewEntries';
import { resolveDetectedMcpPreviewEntries } from './resolveDetectedMcpPreviewEntries';

function createBuiltInMcpPreviewEntry(): BuiltInMcpPreviewEntryV1 {
  return {
    key: 'built-in:happier',
    name: 'happier',
    title: 'Happier',
    transport: 'stdio',
    authMode: 'none',
    selected: true,
    selectable: false,
    availability: 'active',
    sourceKind: 'builtIn',
    scopeKind: 'builtIn',
  };
}

function formatWarning(warning: DaemonMcpServersDetectWarningV1): string {
  const provider = warning.provider ?? 'unattributed';
  return `${provider}:${warning.code}${warning.path ? `:${warning.path}` : ''}`;
}

export async function resolveSessionMcpPreview(params: Readonly<{
  settings: McpServersSettingsV1;
  machineId: string;
  directory: string | null;
  agentId: string;
  agentCatalogEntry?: ResolvedCatalogEntry | null;
  controllerWorkspaceRegistry?: ResolvedExecutablePluginRuntimeRegistry;
  nativeSkillContext?: Pick<NonNullable<Parameters<typeof resolveAgentNativeSkillDirectories>[1]>, 'registry' | 'operationContext'>;
  projectKey?: string | null;
  sessionProject?: DirectoryCapabilitySessionProject;
  capabilitySelection?: SessionCapabilitySelectionV1 | null;
  isFeatureEnabled?: (featureId: FeatureId) => boolean;
  detectedServers: ReadonlyArray<DetectedMcpServerV1>;
  mcpPluginItems?: readonly McpPluginItemV1[];
  detectedWarnings?: ReadonlyArray<DaemonMcpServersDetectWarningV1>;
  skillLibrary?: Readonly<{ inventory: readonly AccountArtifactHeader[]; artifacts: SkillArtifactStore; rules: readonly SkillRuleV1[]; pluginSkills?: readonly ReadOnlySkillV1[] }>;
  agentSkills?: ReturnType<typeof resolveAgentSkillsCapability>;
  sessionRunning?: boolean;
  sessionMetadata?: unknown;
  home?: string;
  signal?: AbortSignal;
  assertCurrent?: () => Promise<void>;
}>): Promise<Extract<DaemonMcpServersPreviewResponse, { ok: true }> & Extract<SpawnCapabilitiesPreviewOutputV1, { ok: true }>> {
  const machinePlatform = process.platform === 'win32' ? 'win32' as const : 'posix' as const;
  const agentSkills = params.agentSkills ?? resolveAgentSkillsCapability(params.agentId);
  const toolDelivery = resolveAgentToolsDelivery(params.agentId, params.agentCatalogEntry === undefined
    ? readAgentCatalogSnapshot({ agentId: params.agentId })
    : params.agentCatalogEntry);
  const controllerToolPolicy = params.controllerWorkspaceRegistry
    ? await resolveControllerWorkspaceToolPolicy(params.controllerWorkspaceRegistry, params.agentId)
    : undefined;
  const detectedServers = controllerToolPolicy?.unlistedTools === 'deny' ? [] : params.detectedServers;
  const assertCurrent = params.assertCurrent ?? (async () => undefined);
  const context = {
    settings: params.settings,
    machineId: params.machineId,
    directory: params.directory,
    selection: params.capabilitySelection ?? {},
    isFeatureEnabled: params.isFeatureEnabled,
    agentId: params.agentId,
    mcpPluginItems: params.mcpPluginItems,
    machinePlatform,
    skills: params.skillLibrary ? { rules: params.skillLibrary.rules,
      items: [...params.skillLibrary.inventory.map(item => ({ skillId: item.artifactId, name: String(item.header.title) })),
        ...[...FIRST_PARTY_SKILLS_V1, ...params.skillLibrary.pluginSkills ?? []].map(skill => ({ skillId: skill.skillId,
          name: readReadOnlySkillContentV1(skill.skillId, params.skillLibrary?.pluginSkills)!.frontmatter.name }))] } : null,
    nativeServerNames: readLoadedMcpNativeServerNames({ servers: detectedServers, agentId: params.agentId }),
    ...(params.projectKey !== undefined ? { projectKey: params.projectKey } : params.directory === null ? { projectKey: null } : {}),
    agentAcceptsUserMcp: agentReceivesUserMcpServersV1(toolDelivery),
  };
  const [managedSelection, additionalProjectDirectories, agentApplyFacts] = await Promise.all([
    params.sessionProject
      ? resolveSessionCapabilitiesForDirectory({ ...context, sessionProject: params.sessionProject })
      : resolveSessionCapabilitiesForDirectory(context),
    params.skillLibrary
      ? resolveAgentNativeSkillDirectories(params.agentId, {
        ...params.nativeSkillContext, sessionMetadata: params.sessionMetadata, signal: params.signal,
      })
      : Promise.resolve<readonly string[]>([]),
    resolveCapabilityApplyAgentFacts({
      agentId: params.agentId,
      metadata: params.sessionMetadata,
      sessionRunning: params.sessionRunning ?? false,
    }),
  ]);

  const selectionMetadata = params.sessionRunning
    ? params.sessionMetadata
    : { mcpSelectionV1: params.capabilitySelection?.mcp };
  const builtIn = isSessionHappierToolsEnabled(selectionMetadata) ? [createBuiltInMcpPreviewEntry()] : [];
  const managed = buildManagedMcpPreviewEntries(managedSelection);
  const managedById = new Map(managed.map(item => [item.serverId, item]));
  const detected = resolveDetectedMcpPreviewEntries({
    agentId: params.agentId,
    servers: detectedServers,
  });
  const warnings = (params.detectedWarnings ?? []).map(formatWarning).filter((value) => value.length > 0);
  const prepared = params.skillLibrary ? await prepareSessionSkillPlan({ ...params.skillLibrary, selected: managedSelection.skills,
    agentSkills, agentHasActionChannel: toolDelivery !== 'unsupported',
    additionalProjectDirectories,
    directory: params.directory, home: params.home, signal: params.signal, assertCurrent }) : null;
  const plan = prepared?.plan ?? { plan: 'none' as const, items: [], nativeDisables: [], diagnostics: [] };
  const planItems = new Map(plan.items.map(item => [item.skillId, item]));
  const timing = { sessionRunning: params.sessionRunning ?? false,
    agent: agentApplyFacts,
    launchRestart: readCapabilityLaunchRestartFromMetadataV1(params.sessionMetadata) };
  await assertCurrent();

  return {
    ok: true,
    builtIn,
    managed,
    detected,
    machinePlatform,
    mcp: { strictMode: managedSelection.mcp.strictMode, items: managedSelection.mcp.items.map(({ effectiveConfig: _config, ...item }) => ({
      ...item, kind: 'mcp_server' as const, preview: managedById.get(item.id)!,
    })), detected },
    skills: { items: managedSelection.skills.items.map(item => ({ ...item, kind: 'skill' as const,
      ...(planItems.get(item.id) ? { name: planItems.get(item.id)!.name, state: planItems.get(item.id)!.state } : {}) })), plan },
    applyTiming: { mcp: resolveCapabilityApplyTimingV1({ ...timing, kind: 'mcp_server' }),
      skills: resolveCapabilityApplyTimingV1({ ...timing, kind: 'skill' }) },
    ...(warnings.length > 0 ? { warnings } : {}),
  };
}
