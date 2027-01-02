import { parseBackendTargetKeyV2 } from '../../backends/targets/backendTargetRefV2.js';
import type { PluginProjectionV2 } from '../../daemon/contributionRegistryProjection.js';
import { buildQualifiedPluginContributionKey } from '../../plugins/contributionIdentity.js';
import type { PluginContributionIdentityV1 } from '../../plugins/contributionIdentity.js';
import { matchesTeamCredentialProviderApplicationV1, projectCustomDirectTeamCredentialApplicationsV1, readSoleAvailableTeamCredentialProviderModelIdV1,
  teamCredentialProviderApplicationKeyV1, type TeamCredentialProviderApplicationQueryV1 } from './providerModelCatalogV1.js';
import type { AgentProviderRequirementsV1 } from '../../providers/compatibility/v1.js';
import type { AccountProviderDeclarationV1 } from '../../providers/catalog/accountModelProjectionV1.js';
import { projectAgentProviderBrokerApplications } from '../../providers/catalog/brokerApplicationProjectionV1.js';
import { parseProviderContributionIdentityV1 } from '../../providers/contributionIdentityV1.js';
import { resolveProviderConnectedAccountDeclarationsV1 } from '../../providers/contributions/v1.js';
import type { TeamCredentialResourceCatalogEntryV1 } from './resourceV1.js';

type ProjectedAgentDeclaration = PluginProjectionV2['agentsById'][string];

/** The Provider declarations an exact Machine's admitted projection carries. */
export function readProjectedProviderDeclarationsV1(projection: PluginProjectionV2): readonly AccountProviderDeclarationV1[] {
  return Object.values(projection.familiesById.providers?.entriesById ?? {}).flatMap(entry =>
    entry.definition && entry.provenance ? [{ contributionKey: entry.id, definition: entry.definition, provenance: entry.provenance }] : []);
}

/** The exact Agent declaration a Machine projection names for a target key; configured definitions have none. */
export function readProjectedAgentDeclarationV1(projection: PluginProjectionV2, agentTargetKey: string): ProjectedAgentDeclaration | null {
  let target: ReturnType<typeof parseBackendTargetKeyV2>;
  try { target = parseBackendTargetKeyV2(agentTargetKey); } catch { return null; }
  if (target.kind === 'agent') {
    if (target.definitionId !== undefined) return null;
    return Object.values(projection.agentsById).find(declaration =>
      declaration.identity?.pluginId === target.identity.pluginId
      && declaration.identity.localId === target.identity.localId) ?? null;
  }
  if (target.configuredBackendId !== undefined || target.sourceKind === 'configured') return null;
  return projection.agentsById[target.backendId] ?? null;
}

/** Qualified Connected Account service keys an Agent declares, deduplicated in declaration order. */
export function readAgentConnectedAccountServiceKeysV1(
  connectedAccounts: ReadonlyArray<Readonly<{ service: { pluginId: string; localId: string } }>>,
): readonly string[] {
  const keys: string[] = [];
  for (const declaration of connectedAccounts) {
    const key = buildQualifiedPluginContributionKey(declaration.service);
    if (!keys.includes(key)) keys.push(key);
  }
  return keys;
}

export type AgentTeamCredentialDemandV1 = Readonly<{
  /** The Agent's declared Provider requirements; `null` is unknown and admits no model application. */
  requirements: AgentProviderRequirementsV1 | null;
  /** Provider application queries narrowed to this Agent's accepted protocols. */
  applications: readonly TeamCredentialProviderApplicationQueryV1[];
  /** Connected Account services the Agent declares (`null`: no declaration resolved, no filter). */
  connectedServiceKeys: readonly string[] | null;
  /** Services a Provider declares for each admitted application, for retaining typed catalog failures. */
  connectedServicesByApplication?: ReadonlyMap<string, ReadonlySet<string>>;
}>;

const UNKNOWN_DEMAND: AgentTeamCredentialDemandV1 = Object.freeze({ requirements: null, applications: Object.freeze([]), connectedServiceKeys: null });

export type AgentTeamCredentialBrokeredUseV1 =
  | Readonly<{ kind: 'supported'; requirements: AgentProviderRequirementsV1 }>
  | Readonly<{ kind: 'native_login_required' | 'unknown' }>;

/** Agent declarations own brokered application support; an unresolved declaration is not native-only. */
export function resolveAgentTeamCredentialBrokeredUseV1(input: Readonly<{
  declarationResolved: boolean;
  requirements: AgentProviderRequirementsV1 | null | undefined;
}>): AgentTeamCredentialBrokeredUseV1 {
  if (!input.declarationResolved) return { kind: 'unknown' };
  return input.requirements ? { kind: 'supported', requirements: input.requirements } : { kind: 'native_login_required' };
}

export type ConnectedAccountAgentDeclarationV1 = Readonly<{
  identity: PluginContributionIdentityV1;
  title: string;
  providerRequirements?: AgentProviderRequirementsV1 | null;
  connectedAccounts?: ReadonlyArray<Readonly<{ service: PluginContributionIdentityV1 }>>;
}>;

/** Presentation of the same brokered-use fact, scoped to the exact Connected Account service. */
export function resolveConnectedAccountNativeLoginConstraintsV1(
  service: PluginContributionIdentityV1,
  agents: readonly ConnectedAccountAgentDeclarationV1[],
): readonly Readonly<{ identity: PluginContributionIdentityV1; title: string }>[] {
  const serviceKey = buildQualifiedPluginContributionKey(service);
  return agents.flatMap(agent => resolveAgentTeamCredentialBrokeredUseV1({ declarationResolved: true,
    requirements: agent.providerRequirements }).kind === 'native_login_required'
    && agent.connectedAccounts?.some(purpose => buildQualifiedPluginContributionKey(purpose.service) === serviceKey)
    ? [{ identity: agent.identity, title: agent.title }] : []);
}

/**
 * The one derivation of which Team credential applications an Agent can use:
 * the admitted Provider declarations narrowed to the protocols the Agent's own
 * declaration accepts, plus the Connected Account services it declares.
 * Missing requirements are unknown, never "every model fits".
 */
export function resolveAgentTeamCredentialDemandV1(input: Readonly<{
  agentTargetKey: string;
  requirements: AgentProviderRequirementsV1 | null | undefined;
  /** The resolved declaration's qualified purposes; `null` when no declaration resolved (no service filter). */
  connectedAccounts: ReadonlyArray<Readonly<{ service: { pluginId: string; localId: string } }>> | null;
  providers: readonly AccountProviderDeclarationV1[];
}>): AgentTeamCredentialDemandV1 {
  const connectedServiceKeys = input.connectedAccounts === null ? null : readAgentConnectedAccountServiceKeysV1(input.connectedAccounts);
  const brokeredUse = resolveAgentTeamCredentialBrokeredUseV1({ declarationResolved: input.connectedAccounts !== null || input.requirements != null,
    requirements: input.requirements });
  if (brokeredUse.kind !== 'supported') return { requirements: null, applications: [], connectedServiceKeys };
  const providers = input.providers.flatMap(declaration => {
    const parsed = parseProviderContributionIdentityV1(declaration.contributionKey);
    return parsed ? [{ identity: parsed.identity, definition: declaration.definition }] : [];
  });
  const providerApplications = projectAgentProviderBrokerApplications({ providers, agentTargetKey: input.agentTargetKey,
    acceptedProtocols: brokeredUse.requirements.acceptsProtocols });
  const connectedServicesByApplication = new Map<string, ReadonlySet<string>>();
  for (const provider of providers) {
    const key = buildQualifiedPluginContributionKey(provider.identity);
    const applications = providerApplications.filter(application =>
      buildQualifiedPluginContributionKey(application.implementationIdentity) === key);
    if (applications.length === 0) continue;
    const { connectedAccounts } = resolveProviderConnectedAccountDeclarationsV1(provider);
    for (const application of applications) {
      const services = connectedAccounts.filter(account => account.endpointTemplateIds?.includes(application.endpointTemplateId));
      if (services.length > 0) {
        connectedServicesByApplication.set(teamCredentialProviderApplicationKeyV1(application),
          new Set(readAgentConnectedAccountServiceKeysV1(services)));
      }
    }
  }
  return {
    requirements: brokeredUse.requirements,
    applications: [
      ...providerApplications,
      ...projectCustomDirectTeamCredentialApplicationsV1({ agentTargetKey: input.agentTargetKey,
        acceptedProtocols: brokeredUse.requirements.acceptsProtocols }),
    ],
    connectedServiceKeys,
    connectedServicesByApplication,
  };
}

/** The same derivation from an exact Machine's admitted projection. */
export function resolveMachineAgentTeamCredentialDemandV1(
  projection: PluginProjectionV2 | null | undefined,
  agentTargetKey: string,
): AgentTeamCredentialDemandV1 {
  const agent = projection ? readProjectedAgentDeclarationV1(projection, agentTargetKey) : null;
  if (!projection || !agent) return UNKNOWN_DEMAND;
  return resolveAgentTeamCredentialDemandV1({ agentTargetKey, requirements: agent.providerRequirements,
    connectedAccounts: agent.connectedAccounts ?? [], providers: readProjectedProviderDeclarationsV1(projection) });
}

function providerModelKey(model: TeamCredentialResourceCatalogEntryV1['providerModels'][number]): string {
  const selection = model.selection;
  return JSON.stringify([selection.teamId, selection.resourceId, selection.expectedResourceRevision,
    selection.agentTargetKey, selection.modelId, selection.deliveryMode,
    teamCredentialProviderApplicationKeyV1(model.application), model.sourceRevision, model.nativeSource?.providerTicket]);
}

/** Select the active shared account's offered model for this start. */
export function selectActivePoolTeamModelV1(input: Readonly<{
  resource: TeamCredentialResourceCatalogEntryV1;
  agentTargetKey: string;
  modelId?: string;
  allowDirect: boolean;
}>) {
  const { resource, agentTargetKey, allowDirect } = input;
  const deliveryMode = resource.mayBroker ? 'brokered' : allowDirect && resource.mayReceiveDirect ? 'direct' : null;
  if (!deliveryMode) return { errorCode: resource.deliveryUnavailableReason ?? 'connected_account_not_lendable' };
  const offerings = resource.providerModels.filter(({ selection }) => selection.teamId === resource.teamId
    && selection.resourceId === resource.id && selection.expectedResourceRevision === resource.resourceRevision
    && selection.agentTargetKey === agentTargetKey && selection.deliveryMode === deliveryMode);
  const modelId = input.modelId ?? readSoleAvailableTeamCredentialProviderModelIdV1(offerings, deliveryMode);
  const offered = modelId === undefined ? undefined : offerings.find(row => row.availability === 'available'
    && row.selection.modelId === modelId);
  return offered ? { selection: offered.selection } : { errorCode:
    offerings.find(row => row.selection.modelId === modelId && row.deliveryUnavailableReason)?.deliveryUnavailableReason
    ?? resource.deliveryUnavailableReason
    ?? (modelId === undefined ? 'team_credential_model_selection_required' : 'provider_model_not_found') };
}

/**
 * Gathers entitled catalog pages (one per Team × application read) into one row
 * per resource. Native credential purposes follow the Agent's declared services;
 * Provider models also admit the exact applications its declarations support.
 * Application/source alternatives stay with the Machine's canonical resolver.
 */
export function mergeTeamCredentialCatalogResourcesV1(
  pages: Iterable<readonly TeamCredentialResourceCatalogEntryV1[]
    | Readonly<{ unqualifiedResources: readonly TeamCredentialResourceCatalogEntryV1[] }>
    | Readonly<{ application: TeamCredentialProviderApplicationQueryV1; resources: readonly TeamCredentialResourceCatalogEntryV1[] }>>,
  connectedServiceKeys: readonly string[] | null,
  options?: Readonly<{
    requireProviderModels: boolean;
    providerApplications?: readonly TeamCredentialProviderApplicationQueryV1[];
    connectedServicesByApplication?: AgentTeamCredentialDemandV1['connectedServicesByApplication'];
  }>,
): Map<string, TeamCredentialResourceCatalogEntryV1> {
  const merged = new Map<string, TeamCredentialResourceCatalogEntryV1>();
  const unqualifiedProjectionByKey = new Set<string>();
  for (const page of pages) {
    const unqualified = 'unqualifiedResources' in page;
    const providerServices = 'application' in page && options?.connectedServicesByApplication?.get(
      teamCredentialProviderApplicationKeyV1(page.application));
    const resources = unqualified ? page.unqualifiedResources : 'resources' in page ? page.resources : page;
    for (const candidate of resources) {
      let resource = candidate;
      const serviceKey = resource.sourcePresentation?.kind === 'connected_service'
        ? buildQualifiedPluginContributionKey(resource.sourcePresentation.service) : null;
      if (connectedServiceKeys !== null && serviceKey && !connectedServiceKeys.includes(serviceKey)) {
        const providerModels = resource.providerModels.filter(model => options?.providerApplications?.some(application =>
          matchesTeamCredentialProviderApplicationV1(application, model.application)));
        // A broker can refuse an applicable service before it has models to describe.
        const providerRefusal = resource.providerModels.length === 0 && resource.readiness.kind !== 'available'
          && providerServices && providerServices.has(serviceKey);
        if (providerModels.length === 0 && !providerRefusal) continue;
        resource = { ...resource, connectedServiceSelections: [], providerModels };
      }
      const key = `${resource.teamId}:${resource.id}`;
      const unqualifiedProjection = unqualified && resource.readiness.kind === 'broker_unavailable'
        && resource.readiness.reason === 'projection_unavailable';
      const previous = merged.get(key);
      if (!previous) {
        if (unqualifiedProjection) unqualifiedProjectionByKey.add(key);
        merged.set(key, resource);
        continue;
      }
      const modelKeys = new Set<string>();
      const providerModels = [...previous.providerModels, ...resource.providerModels].filter(model => {
        const modelKey = providerModelKey(model);
        if (modelKeys.has(modelKey)) return false;
        modelKeys.add(modelKey);
        return true;
      });
      // Unqualified discovery can leave the projection unanswered. Application
      // rows settle it. Among applications, prefer a usable alternative, then a
      // concrete failure over an application this source never had.
      const previousUnqualifiedProjection = unqualifiedProjectionByKey.has(key);
      let basis = previous;
      if (previousUnqualifiedProjection !== unqualifiedProjection) {
        if (previousUnqualifiedProjection) {
          unqualifiedProjectionByKey.delete(key);
          basis = resource;
        }
      } else if (resource.providerModels.some(model => model.availability === 'available')) {
        if (!previous.providerModels.some(model => model.availability === 'available')) basis = resource;
      } else if (previous.providerModels.length === 0 && (resource.providerModels.length > 0
        || (resource.readiness.kind !== 'available' && (previous.readiness.kind === 'available'
          || (previous.readiness.kind === 'broker_unavailable' && previous.readiness.reason === 'incompatible'))))) {
        basis = resource;
      }
      merged.set(key, {
        ...basis,
        connectedServiceSelections: previous.connectedServiceSelections.length > 0
          ? previous.connectedServiceSelections : resource.connectedServiceSelections,
        providerModels,
      });
    }
  }
  if (options?.requireProviderModels) {
    for (const [key, resource] of merged) {
      if (resource.readiness.kind !== 'available' || !resource.mayBroker || resource.providerModels.length > 0
        || (resource.mayReceiveDirect && resource.directMaterialState === 'current')) continue;
      // A completed model read with no broker catalog is terminal. Generic
      // credential discovery and independently current Direct material do not
      // require a broker model catalog.
      merged.set(key, { ...resource, readiness: { kind: 'broker_unavailable', reason: 'catalog_empty' }, recoveryAction: 'retry' });
    }
  }
  return merged;
}
