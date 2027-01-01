import type { AccountPluginDeclarationCensus } from '@/plugins/availability/accountReads';
import type { AgentCatalogEntry, CatalogAgentId } from '@/agent/catalog/types';
import { createResolvedContributionRegistry } from '../createResolvedContributionRegistry';
import { resolveBuiltInContributions } from '../resolveBuiltInContributions';
import type { ResolvedContributionRegistry, ResolvedPluginEnablement, UnavailableAgentPlugin } from '../types';
import { resolveBundledPluginEnablement, withAccountPluginProjectScopes } from './enablement';
import { applyMachineRoleAdmission } from './machineRoles';
import { BUNDLED_FIRST_PARTY_PLUGIN_METADATA } from '../sources/generatedBundledPluginManifests';
import type { AccountPluginDataStorageHostDependencies } from '@/plugins/runtime/context/accountPluginDataStorage';
import { BUNDLED_FIRST_PARTY_AGENT_REGISTRATION_BINDINGS } from '../sources/generatedBundledPlugins';
import { getAllAgentDefinitionContracts } from '@happier-dev/agents/definitions';
import { readAdmittedPluginRegistryStateSync, resolveBundledPluginMachineEnablement } from '@/plugins/store/registry/admittedState';
import { resolvePluginStorePaths } from '@/plugins/store/paths';
import { logger } from '@/ui/logger';
import { readPackagedContributionRegistry } from './packagedRegistry';
import { PACKAGED_DEFAULT_REGISTRY } from '../packagedDefaultRegistry';

const hasInstalledPluginInputs = Symbol('hasInstalledPluginInputs');
type BuiltInEnablement = Readonly<Record<string, ResolvedPluginEnablement>> & Readonly<{ [hasInstalledPluginInputs]?: true }>;

function withInstalledPluginInputs(
  enablement: BuiltInEnablement,
  hasInstalled: boolean,
): BuiltInEnablement {
  return hasInstalled ? Object.freeze({ ...enablement, [hasInstalledPluginInputs]: true as const }) : enablement;
}

/** Read desired scope facts once for this admission, never from its consumers. */
export async function readCurrentBundledPluginEnablement(params?: Readonly<{
  happyHomeDir?: string;
  machineEnabledById?: Readonly<Record<string, boolean>>;
  accountStorageDependencies?: Pick<AccountPluginDataStorageHostDependencies, 'readCredentials' | 'resolveBaseUrl'>;
  installedPluginIds?: readonly string[] | 'current';
  pluginIds?: readonly string[];
  signal?: AbortSignal;
  onDeclarationCensus?: (census: AccountPluginDeclarationCensus) => void;
}>): Promise<Readonly<Record<string, ResolvedPluginEnablement>>> {
  const snapshot = params?.machineEnabledById === undefined || params.installedPluginIds === 'current'
    ? await (await import('@/plugins/store/registry/currentState'))
      .readCurrentPluginRegistryEnablement(resolvePluginStorePaths({ happyHomeDir: params?.happyHomeDir }))
    : undefined;
  const machineEnabledById = params?.machineEnabledById ?? snapshot?.bundledPluginEnabledById;
  const installedPluginIds = params?.installedPluginIds === 'current'
    ? Object.entries(snapshot?.state.plugins ?? {}).flatMap(([id, installation]) => installation.state.enabled ? [id] : [])
    : params?.installedPluginIds ?? [];
  const pluginIds = params?.pluginIds ?? [...new Set([
    ...BUNDLED_FIRST_PARTY_PLUGIN_METADATA.map(plugin => plugin.pluginId),
    ...installedPluginIds,
  ])];
  let accountEnabledById: ReadonlyMap<string, boolean> | undefined;
  let accountIntents: Parameters<typeof withAccountPluginProjectScopes>[1] = [];
  const failedAccountPluginIds = new Set<string>();
  let accountFailure: Parameters<typeof resolveBundledPluginEnablement>[0]['accountFailure'];
  try {
    const [{ readStoredCredentials }, { returnNullOnCliReloginRequired }] = await Promise.all([
      import('@/persistence'),
      import('@/auth/returnNullOnCliReloginRequired'),
    ]);
    const credentials = await (params?.accountStorageDependencies?.readCredentials ?? readStoredCredentials)()
      .catch(returnNullOnCliReloginRequired);
    // A named recovery may only replace an admitted failure with an Account read.
    if (!credentials && params?.pluginIds) return {};
    if (credentials) {
      const { resolveServerHttpBaseUrl } = await import('@/api/client/serverHttpBaseUrl');
      const { readCurrentAccountPluginEnablementIntents } = await import('@/plugins/availability/accountReads');
      const serverUrl = params?.accountStorageDependencies?.resolveBaseUrl?.() ?? resolveServerHttpBaseUrl();
      const intents = await readCurrentAccountPluginEnablementIntents({ credentials, serverUrl,
        pluginIds, failedPluginIds: failedAccountPluginIds, onDeclarationCensus: params?.onDeclarationCensus, signal: params?.signal });
      accountEnabledById = new Map([...intents].map(([pluginId, intent]) => [pluginId, intent?.enabled ?? true]));
      accountIntents = intents;
    }
  } catch (error) {
    params?.signal?.throwIfAborted();
    const [
      { projectActionFailureCauseV1, readActionErrorCodeV1 },
      { ExternalActionHttpErrorSchema, ExternalActionRequestIdV1Schema },
      { isNetworkConnectionErrorCode, readNormalizedConnectionErrorCode },
    ] = await Promise.all([
      import('@happier-dev/protocol/actions/actionExecutionResult'),
      import('@happier-dev/protocol/actions/externalActionHttpError'),
      import('@/api/client/classifyServerEndpointError'),
    ]);
    // No exception prose, request configuration or payload leaves this boundary.
    // Keep the read failure distinct from an authoritative Account refusal.
    const response: unknown = error && typeof error === 'object' && 'response' in error ? error.response : undefined;
    const data: unknown = response && typeof response === 'object' && 'data' in response ? response.data : undefined;
    const headers: unknown = response && typeof response === 'object' && 'headers' in response ? response.headers : undefined;
    const requestId = ExternalActionRequestIdV1Schema.safeParse(
      error && typeof error === 'object' && 'requestId' in error ? error.requestId
        : data && typeof data === 'object' && 'requestId' in data ? data.requestId
          : headers && typeof headers === 'object' && 'x-request-id' in headers ? headers['x-request-id'] : undefined,
    );
    const failureCause = projectActionFailureCauseV1(error, 'plugins.account_census');
    const typedHttpError = ExternalActionHttpErrorSchema.safeParse(data);
    const transportCode = readNormalizedConnectionErrorCode(error);
    const errorCode = readActionErrorCodeV1(data)
      ?? (typedHttpError.success ? typedHttpError.data.error : null)
      ?? failureCause.errorCode
      ?? (failureCause.httpStatus === null && isNetworkConnectionErrorCode(transportCode) ? transportCode : null);
    accountFailure = Object.freeze({ failureCause: Object.freeze({ ...failureCause, errorCode }),
      ...(requestId.success ? { requestId: requestId.data } : {}),
    });
    logger.warnLocalFile('[PLUGIN RUNTIME] Account plugin census failed', accountFailure);
  }
  const enablement = resolveBundledPluginEnablement({ pluginIds, accountEnabledById, machineEnabledById, accountFailure, failedAccountPluginIds });
  return withInstalledPluginInputs(withAccountPluginProjectScopes(enablement, accountIntents),
    installedPluginIds.length > 0 || Object.values(snapshot?.state.plugins ?? {}).some(plugin => plugin.state.enabled));
}

/**
 * The sole immutable built-in snapshot. Import this owner only when the full
 * snapshot is needed; exact selections use the canonical projection directly.
 * Semantic admission settles before synchronous readers can see the snapshot.
 * Installed plugins and reloads never replace this built-in authority.
 */
let builtInResolvedContributionRegistry: ResolvedContributionRegistry | null = null;
let builtInPluginEnablement: Readonly<Record<string, ResolvedPluginEnablement>> | undefined;
const builtInRegistriesByPluginId = new Map<string, ResolvedContributionRegistry>();

function readBuiltInPluginEnablement(): Readonly<Record<string, ResolvedPluginEnablement>> {
  if (builtInPluginEnablement) return builtInPluginEnablement;
  const current = readAdmittedPluginRegistryStateSync(resolvePluginStorePaths());
  const machineEnabledById = current ? resolveBundledPluginMachineEnablement({
    state: current.catalog, bundledPluginEnabledById: current.revision.bundledPluginEnabledById,
  }) : undefined;
  return builtInPluginEnablement = withInstalledPluginInputs(resolveBundledPluginEnablement({
    pluginIds: BUNDLED_FIRST_PARTY_PLUGIN_METADATA.map(plugin => plugin.pluginId), machineEnabledById,
  }), Object.values(current?.catalog.plugins ?? {}).some(plugin => plugin.state.enabled));
}

/**
 * The bundled declarations are a pure function of the admitted enablement: the bundled
 * assets are immutable for the process. Boot consumers each read an equal enablement, so the
 * last resolution is kept by enablement content (one entry: a change resolves again).
 */
let lastBuiltInDeclarations: Readonly<{ key: string; declarations: ResolvedContributionRegistry }> | null = null;

function buildBuiltInDeclarationEnablementKey(
  pluginEnablementById: Readonly<Record<string, ResolvedPluginEnablement>>,
): string {
  // resolveBuiltInContributions only consumes withdrawn plugins and their codes;
  // applyBuiltInRegistryAdmission joins full enablement metadata afterward.
  const withdrawn: [string, string][] = [];
  for (const [pluginId, fact] of Object.entries(pluginEnablementById)) {
    if (!fact.enabled) withdrawn.push([pluginId, fact.unavailableCode ?? 'plugin_disabled']);
  }
  withdrawn.sort(([left], [right]) => left.localeCompare(right));
  return JSON.stringify(withdrawn);
}

function resolveBuiltInDeclarations(
  pluginEnablementById: BuiltInEnablement,
): ResolvedContributionRegistry {
  const withdrawals = buildBuiltInDeclarationEnablementKey(pluginEnablementById);
  const usesInstalledInputs = pluginEnablementById[hasInstalledPluginInputs] === true
    || Object.keys(pluginEnablementById).some(id => !BUNDLED_FIRST_PARTY_PLUGIN_METADATA.some(plugin => plugin.pluginId === id));
  const key = usesInstalledInputs ? `installed:${withdrawals}` : withdrawals;
  if (lastBuiltInDeclarations?.key === key) return lastBuiltInDeclarations.declarations;
  const packaged = key === '[]' ? readPackagedContributionRegistry() : undefined;
  const declarations = packaged
    ? Object.freeze({ ...packaged, [PACKAGED_DEFAULT_REGISTRY]: true as const })
    : createResolvedContributionRegistry(resolveBuiltInContributions({ pluginEnablementById }));
  lastBuiltInDeclarations = { key, declarations };
  return declarations;
}

/** Agent backends withdrawn by plugin enablement: a projection of enablement and the generated bindings only. */
export function resolveUnavailableAgentPluginsByBackendId(
  pluginEnablementById: Readonly<Record<string, ResolvedPluginEnablement>>,
): Readonly<Record<string, UnavailableAgentPlugin>> {
  const unavailableAgentPluginsByBackendId: Record<string, UnavailableAgentPlugin> = {};
  const definitions = new Map(getAllAgentDefinitionContracts().map(definition => [definition.id, definition]));
  for (const binding of BUNDLED_FIRST_PARTY_AGENT_REGISTRATION_BINDINGS) {
    const pluginId = binding.identity.pluginId;
    const fact = pluginEnablementById[pluginId];
    if (!fact || fact.enabled) continue;
    const unavailable = Object.freeze({ ...fact, pluginId, code: fact.unavailableCode ?? 'plugin_disabled' as const });
    const definition = definitions.get(binding.implementationOwnerId);
    for (const backendId of new Set([binding.implementationOwnerId, ...(definition?.ownedBackendIds ?? [])])) {
      unavailableAgentPluginsByBackendId[backendId] = unavailable;
    }
  }
  return Object.freeze(unavailableAgentPluginsByBackendId);
}

export function getResolvedContributionRegistry(params?: Readonly<{
  pluginEnablementById: Readonly<Record<string, ResolvedPluginEnablement>>;
}>): ResolvedContributionRegistry {
  if (!params) {
    if (builtInResolvedContributionRegistry) return builtInResolvedContributionRegistry;
    builtInResolvedContributionRegistry = getResolvedContributionRegistry({ pluginEnablementById: readBuiltInPluginEnablement() });
    builtInRegistriesByPluginId.clear();
    return builtInResolvedContributionRegistry;
  }
  const declarations = resolveBuiltInDeclarations(params.pluginEnablementById);
  return applyBuiltInRegistryAdmission(declarations, params.pluginEnablementById);
}

function applyBuiltInRegistryAdmission(
  declarations: ResolvedContributionRegistry,
  enablement: Readonly<Record<string, ResolvedPluginEnablement>>,
): ResolvedContributionRegistry {
  // Machine roles need the admitted declarations, so they join the fact after admission.
  const pluginEnablementById = applyMachineRoleAdmission({ pluginEnablementById: enablement,
    machineRoles: declarations.machineRoles ?? [] });
  return Object.freeze({ ...declarations, pluginEnablementById,
    unavailableAgentPluginsByBackendId: resolveUnavailableAgentPluginsByBackendId(enablement) });
}

/** An exact Agent request needs only its owning plugin's admitted declarations. */
export function getResolvedContributionRegistryForPlugin(pluginId: string): ResolvedContributionRegistry {
  if (builtInResolvedContributionRegistry) return builtInResolvedContributionRegistry;
  const retained = builtInRegistriesByPluginId.get(pluginId);
  if (retained) return retained;
  const pluginEnablementById = readBuiltInPluginEnablement();
  const declarations = createResolvedContributionRegistry(resolveBuiltInContributions({ pluginIds: [pluginId], pluginEnablementById }));
  const registry = applyBuiltInRegistryAdmission(declarations, pluginEnablementById);
  // Only bundled plugin IDs can have an immutable projection to retain.
  if (Object.hasOwn(pluginEnablementById, pluginId)) builtInRegistriesByPluginId.set(pluginId, registry);
  return registry;
}

export function getBuiltInCatalogEntries(): Record<CatalogAgentId, AgentCatalogEntry> {
  return getResolvedContributionRegistry().catalogEntriesById as Record<CatalogAgentId, AgentCatalogEntry>;
}
