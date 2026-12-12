import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { isBackendTargetDisabledByAccountSettings } from '@happier-dev/protocol/account/settings/accountSettings';
import type { AccountSettings, AgentBackendInventoryItem } from '@happier-dev/protocol';
import type { AcpCatalogSnapshotV1 } from '@happier-dev/protocol/acp/catalog/catalogRowsV1';
import { listAgentExecutionTargetsV1 } from '@happier-dev/protocol/agents/executionTargetV1';

import { readAgentCatalogSnapshot } from '@/agent/catalog/snapshot'
import { readAgentContributionDisplayTitle } from '@/agent/catalog/agentDisplayTitle'
import { readAgentSessionCapabilities } from '@/plugins/projection/registry/agentContributionDefinition'

function buildCatalogBackendInventoryItems(
  accountSettings: AccountSettings | null,
  catalog: ReturnType<typeof readAgentCatalogSnapshot>,
): AgentBackendInventoryItem[] {
  const { agentDefinitionsById, catalogEntriesById } = catalog
  return Object.keys(catalogEntriesById)
    .flatMap((agentId) => {
      const contribution = agentDefinitionsById.get(agentId)
      const targets = contribution?.identity ? listAgentExecutionTargetsV1(contribution.identity) : [{
        kind: 'backend',
        backendId: agentId,
        sourceKind: 'built_in',
      } as const]
      return targets.map((target) => ({
        targetKey: buildBackendTargetKeyV2(target),
        label: readAgentContributionDisplayTitle(contribution, agentId) ?? agentId,
        enabled: !isBackendTargetDisabledByAccountSettings(accountSettings, target),
        agentId,
        ...(contribution?.identity ? { identity: contribution.identity } : {}),
        ...(target.kind === 'agent' ? { agentTarget: target } : {}),
      }))
    })
}

export async function buildConfiguredAcpBackendInventoryItems(
  accountSettings: AccountSettings | null,
  acpCatalogSnapshot?: AcpCatalogSnapshotV1,
  catalog: Pick<ReturnType<typeof readAgentCatalogSnapshot>, 'agentDefinitionsById'> = readAgentCatalogSnapshot(),
): Promise<AgentBackendInventoryItem[]> {
  // Optional discovery cannot withdraw built-in choices. Configured launch
  // admission still requires ready, current authority at its runtime owner.
  if (acpCatalogSnapshot?.status !== 'ready') return []
  const definitions = acpCatalogSnapshot.record.definitions
  const definitionById = new Map(definitions.map((definition) => [definition.id, definition]))
  const definitionIds = definitions.map((definition) => definition.id)
  return [...catalog.agentDefinitionsById.values()].flatMap((contribution) => (
    contribution.identity ? listAgentExecutionTargetsV1(contribution.identity, definitionIds)
      .filter((target): target is typeof target & { definitionId: string } => target.definitionId !== undefined)
      .map((target) => {
        const backend = definitionById.get(target.definitionId)!
        return {
          targetKey: buildBackendTargetKeyV2(target),
          label: backend.title,
          ...(backend.description ? { description: backend.description } : {}),
          enabled: !isBackendTargetDisabledByAccountSettings(accountSettings, target),
          backendId: backend.id,
          agentId: contribution.id,
          identity: target.identity,
          agentTarget: target,
        }
      }) : []
  ))
}

export async function buildAgentBackendInventoryItems(params: Readonly<{
  limit?: number;
  includeDisabled?: boolean;
  sessionCreateOnly?: boolean;
  accountSettings?: AccountSettings | null;
  acpCatalogSnapshot?: AcpCatalogSnapshotV1;
  /** A live runner's existing admitted projection, not the cold global catalog. */
  agentCatalogSnapshot?: ReturnType<typeof readAgentCatalogSnapshot>;
}>): Promise<AgentBackendInventoryItem[]> {
  const accountSettings = params.accountSettings ?? null
  const includeDisabled = params.includeDisabled === true
  const catalog = params.agentCatalogSnapshot ?? readAgentCatalogSnapshot()
  const configuredAcpBackends = await buildConfiguredAcpBackendInventoryItems(
    accountSettings,
    params.acpCatalogSnapshot,
    catalog,
  )
  const items = [
    ...buildCatalogBackendInventoryItems(accountSettings, catalog),
    ...configuredAcpBackends,
  ].filter((item) => {
    if (!includeDisabled && item.enabled === false) return false
    if (!params.sessionCreateOnly) return true
    const definition = item.agentId ? catalog.agentDefinitionsById.get(item.agentId)?.richDefinition?.definition : undefined
    return readAgentSessionCapabilities(definition)?.open.includes('create') === true
  })

  return items.slice(0, params.limit)
}
