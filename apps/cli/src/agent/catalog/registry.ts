import type {
  AgentCatalogEntry,
  CatalogAgentLookupId,
} from './types';
import type { ConnectedAccountServiceKey, ConnectedServiceId, PluginAgentContributionV2 } from '@happier-dev/protocol';
import { resolveAgentIdFromSessionMetadata } from '@happier-dev/agents/runtime/identity/resolveAgentIdFromSessionMetadata';
import type { AgentStateRequestCoverageOptions } from '@happier-dev/agents/runtime/agent-state-request-coverage';
import { readAgentCatalogSnapshot } from './snapshot';
import { readHostedSessionScope } from '@/agent/runtime/lifecycle/hostedSessionScope';

/**
 * The current declaration of one Agent. A hosted Session's own Agent is the daemon-admitted
 * declaration bound to its scope: the same definition the catalog projects as
 * `richDefinition.definition`. Reading it there keeps a session host serving that Session from
 * building the full built-in registry for per-Session fields; any other Agent reads the catalog.
 */
export function readCurrentAgentDefinition(agentId: string): PluginAgentContributionV2 | undefined {
  const admitted = readHostedSessionScope()?.runnerBootstrap?.bootstrap.descriptor;
  if (admitted?.agentDeclaration && admitted.agentId === agentId) return admitted.agentDeclaration.definition;
  return readAgentCatalogSnapshot({ agentId }).agentDefinitionsById.get(agentId)?.richDefinition?.definition;
}

/** Reads only the selected current declaration, including its absence of coverage. */
export function resolveCatalogAgentRequestCoverageOptions(input: Readonly<{
  agentId?: string | null;
  metadata?: unknown;
}>): AgentStateRequestCoverageOptions | undefined {
  const agentId = input.agentId ?? resolveAgentIdFromSessionMetadata(input.metadata);
  if (!agentId) return undefined;
  return readCurrentAgentDefinition(agentId)?.requestCoverage;
}

/**
 * The one catalog lookup failure contract. A caller must never substitute a
 * bundled Agent when its requested installed Agent is absent.
 */
export class CatalogAgentNotInstalledError extends Error {
  readonly code = 'agent_not_installed' as const;
  readonly agentId: string;

  constructor(agentId: string) {
    super(`Agent '${agentId}' is not installed or unavailable in the current Agent catalog`);
    this.name = 'CatalogAgentNotInstalledError';
    this.agentId = agentId;
  }
}

export function readCatalogEntriesSnapshot(): Record<string, AgentCatalogEntry> {
  const projectedEntries = readAgentCatalogSnapshot().catalogEntriesById as Record<string, AgentCatalogEntry>;
  return { ...projectedEntries };
}

const AGENT_PROXY_TARGET: Record<string, AgentCatalogEntry> = Object.create(null);

export const AGENTS: Record<string, AgentCatalogEntry> = new Proxy(AGENT_PROXY_TARGET, {
  get(_target, property) {
    if (typeof property !== 'string') {
      return Reflect.get(_target, property);
    }
    return findCatalogEntry(property) ?? undefined;
  },
  has(_target, property) {
    if (typeof property !== 'string') {
      return Reflect.has(_target, property);
    }
    return Object.prototype.hasOwnProperty.call(readAgentCatalogSnapshot({ agentId: property }).catalogEntriesById, property);
  },
  ownKeys() {
    return Reflect.ownKeys(readAgentCatalogSnapshot().catalogEntriesById);
  },
  getOwnPropertyDescriptor(_target, property) {
    if (typeof property !== 'string') {
      return Reflect.getOwnPropertyDescriptor(_target, property);
    }
    const value = findCatalogEntry(property);
    if (!value) {
      return undefined;
    }
    return {
      configurable: true,
      enumerable: true,
      writable: false,
      value,
    };
  },
});

const NO_DECLARED_CONNECTED_SERVICE_IDS: readonly ConnectedServiceId[] = Object.freeze([]);
const NO_DECLARED_CONNECTED_ACCOUNT_SERVICE_KEYS: readonly ConnectedAccountServiceKey[] = Object.freeze([]);

/**
 * Reads the current catalog entry without treating a missing external Agent as a
 * built-in fallback. Callers that hold a registry lease should instead inspect
 * that lease's entry directly.
 */
export function findCatalogEntry(agentId: string): AgentCatalogEntry | null {
  return (readAgentCatalogSnapshot({ agentId }).catalogEntriesById[agentId] as AgentCatalogEntry | undefined) ?? null;
}

/**
 * The executable Agent catalog is the sole owner of legacy Connected Service
 * compatibility declarations. An absent entry has no declared services.
 */
export function readDeclaredCatalogConnectedServiceIds(
  entry: Pick<AgentCatalogEntry, 'connectedServiceIds'> | null | undefined,
): readonly ConnectedServiceId[] {
  return entry?.connectedServiceIds ?? NO_DECLARED_CONNECTED_SERVICE_IDS;
}

export function resolveCatalogAgentConnectedServiceIds(
  agentId: string,
): readonly ConnectedServiceId[] {
  return readDeclaredCatalogConnectedServiceIds(findCatalogEntry(agentId));
}

export function readDeclaredCatalogConnectedAccountServiceIds(
  entry: Pick<AgentCatalogEntry, 'connectedAccountServiceIds'> | null | undefined,
): readonly ConnectedAccountServiceKey[] {
  return entry?.connectedAccountServiceIds ?? NO_DECLARED_CONNECTED_ACCOUNT_SERVICE_KEYS;
}

export function resolveCatalogAgentConnectedAccountServiceIds(
  agentId: string,
): readonly ConnectedAccountServiceKey[] {
  return readDeclaredCatalogConnectedAccountServiceIds(findCatalogEntry(agentId));
}

/**
 * The single eligibility fact for the host-private legacy service-keyed
 * request-auth certificate.
 *
 * The fact is "this catalog entry declares legacy service-keyed Connected
 * Service ids". Only a bundled first-party Agent can carry them: the manifest
 * projection emits legacy ids for first-party provenance alone, and the
 * declared `connectedServices.serviceIds` runtime contribution that also
 * supplies them is reachable only from the generated bundled first-party
 * implementation bindings. An installed external Agent therefore never
 * qualifies, whatever built-in service its manifest names.
 *
 * Several bundled Agents currently qualify, not one — narrowing the marker to a
 * single retained adapter would change which bundled Agents keep the
 * service-keyed credential path and is a product decision, not a rename.
 *
 * Every session, foreground, execution-run and reattach issuer asks this one
 * question; "is installed in the catalog" and "names a built-in service" are
 * not provenance and must not be used in its place.
 */
export function isLegacyServiceKeyedCompatibilityCatalogAgent(
  entry: Pick<AgentCatalogEntry, 'connectedServiceIds'> | null | undefined,
): boolean {
  return readDeclaredCatalogConnectedServiceIds(entry).length > 0;
}

export function requireCatalogEntry(agentId: CatalogAgentLookupId): AgentCatalogEntry {
  const entry = findCatalogEntry(agentId);
  if (!entry) throw new CatalogAgentNotInstalledError(agentId);
  return entry;
}
