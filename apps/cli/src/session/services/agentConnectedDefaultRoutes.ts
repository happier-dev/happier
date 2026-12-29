import type { StoredCredentials } from '@/persistence';
import { readActiveConnectedAccountCatalog } from '@/settings/connectedAccounts/hydrateConnectedAccountCatalog';
import type { SavedSecretOperationContextV1 } from '@/settings/secrets/hydrateSavedSecretCatalog';
import {
  readAgentPurposeDefaults,
  resolveSpawnConnectedServicesDefaultDisposition, type ResolveSpawnConnectedServicesTeamResourceCatalog,
  type SpawnConnectedServicesDefaultDisposition,
} from './spawnConnectedServicesDefaults';

export type CliConnectedDefaultSelection = 'connectedAccount' | 'native' | null;

/** The CLI's own declared auth purposes, independent of availability of their material. */
export function resolveCliConnectedDefaultSelection(params: Parameters<typeof readAgentPurposeDefaults>[0]): CliConnectedDefaultSelection {
  if (!params.purposeCatalog || params.purposeCatalog.status !== 'ready' || params.purposeCatalog.record.key !== 'purposes') return null;
  const defaults = readAgentPurposeDefaults({ ...params, purposeDemand: 'agent' });
  return defaults.some(entry => entry.target !== null || entry.teamResource !== null) ? 'connectedAccount' : 'native';
}

export type AgentConnectedDefaultRoute = SpawnConnectedServicesDefaultDisposition['kind'];

/**
 * The Account's connected-service default for each Agent, as run admission
 * decides it: read the purpose catalog and each needed Team once, then apply
 * the spawn default owner per Agent.
 * Readiness readers (the background-task candidates and the Agent backend
 * inventory) consume this so a connected route counts as signed in the same way
 * everywhere. Without credentials there is no catalog and nothing is decided.
 */
export async function readAgentConnectedDefaultRoutes(params: Readonly<{
  credentials?: StoredCredentials;
  agentIds: readonly string[];
  signal?: AbortSignal;
  operationContext?: SavedSecretOperationContextV1;
  resolveTeamCredentialResourceCatalog?: ResolveSpawnConnectedServicesTeamResourceCatalog;
  authorizeRequest?: Parameters<typeof readActiveConnectedAccountCatalog>[0]['authorizeRequest'];
}>) {
  const purposeCatalog = params.credentials ? await readActiveConnectedAccountCatalog({
    credentials: params.credentials, key: 'purposes', signal: params.signal,
    operationContext: params.operationContext, authorizeRequest: params.authorizeRequest,
    readMode: 'admitted',
  }) : null;
  const selections = new Map<string, CliConnectedDefaultSelection>();
  const dispositions = new Map<string, SpawnConnectedServicesDefaultDisposition>();
  if (purposeCatalog) {
    const decisions = params.agentIds.map(agentId => {
      const input = { agentId, purposeCatalog, accountSettings: undefined };
      const purposeDefaults = readAgentPurposeDefaults(input);
      return { input, purposeDefaults };
    });
    const readTeam = params.resolveTeamCredentialResourceCatalog;
    const teamIds = new Set(decisions.flatMap(({ purposeDefaults }) => purposeDefaults.flatMap(
      ({ teamResource }) => teamResource ? [teamResource.teamId] : [],
    )));
    const teamCatalogs = readTeam ? await Promise.all([...teamIds].map(async teamId => {
      try {
        return await readTeam({ teamIds: [teamId], signal: params.signal });
      } catch {
        params.signal?.throwIfAborted();
        // This Team supplies no current resources. Defaults from other Teams can still resolve.
        return null;
      }
    })) : [];
    const scope = teamCatalogs.find(catalog => catalog !== null);
    const teamCredentialResourceCatalog = scope
      ? { ...scope, resources: teamCatalogs.flatMap(catalog => catalog?.resources ?? []) }
      : undefined;
    for (const { input, purposeDefaults } of decisions) {
      selections.set(input.agentId, resolveCliConnectedDefaultSelection(input));
      dispositions.set(input.agentId, resolveSpawnConnectedServicesDefaultDisposition({
        ...input, purposeDefaults, teamCredentialResourceCatalog,
      }));
    }
  }
  return { purposeCatalog, dispositions, selections };
}
