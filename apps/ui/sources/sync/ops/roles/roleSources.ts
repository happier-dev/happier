import { createRoleSourceReaderV1 } from '@happier-dev/protocol/prompts/roles/accountRoleActions';
import { projectRequesterRolesV1, type RequesterRolesV1 } from '@happier-dev/protocol/prompts/roles/requesterRolesV1';
import type { AccountRoleOverridesReadV1 } from '@happier-dev/protocol/prompts/roles/roleOverrideRecordV1';
import { readPromptLibraryCatalogRecordV1 } from '@happier-dev/protocol/prompts/library/promptLibraryCatalogV1';
import { readPromptLibraryCatalogRowsProjectionInContext } from '@/sync/api/account/apiPromptLibraryCatalog';
import { resolveInstalledPluginText } from '@/sync/domains/plugins/ui/installedPluginText';
import { PluginRoleDeclarationV1Schema } from '@happier-dev/protocol/plugins/contributions/roles';
import { loadDaemonMergedProjectionCacheEntry } from '@/agents/backendCatalog/loadDaemonMergedProjectionInputs';
import { resolveUiAccountActionFallbackMachineId } from '@/sync/ops/actions/accountActionDeps';
import type { LazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';

/** Account role consumers share the same admitted plugin projection source. */
export async function readUiPluginRoleSources(account: LazyActionAccountContext, signal?: AbortSignal) {
  account.assertCurrent();
  signal?.throwIfAborted();
  const machineId = resolveUiAccountActionFallbackMachineId(account);
  if (!machineId) return [];
  const entry = await loadDaemonMergedProjectionCacheEntry({ machineId, serverId: account.serverId,
    accountLifetime: account.accountLifetime, reuseFreshReady: true, signal, sections: ['familiesById.roles'] });
  account.assertCurrent();
  signal?.throwIfAborted();
  // An unavailable serving daemon withdraws plugin sources, never Account documents or built-ins.
  if (entry?.kind !== 'ready') return [];
  const projection = entry.inputs.pluginProjectionV2;
  return Object.values(projection?.familiesById.roles?.entriesById ?? {}).flatMap(source => {
    if (!source.pluginId) throw Object.assign(new Error('source_unavailable'), { code: 'source_unavailable' });
    const installed = projection?.installedPackagesById[source.pluginId];
    if (!installed?.occurrenceId) return [];
    const { id: localId, ...role } = PluginRoleDeclarationV1Schema.parse(source.definition);
    return [{ pluginId: source.pluginId, pluginDisplayName: resolveInstalledPluginText(source.pluginId, 'displayName', installed.displayName), localId, role }];
  });
}

/** This person's saved Roles and plugin Roles, in the read order every Account role consumer shares. */
export function createUiAccountRoleSourceReader(account: LazyActionAccountContext) {
  return createRoleSourceReaderV1({ accountId: account.accountId, artifactStore: account.workflowArtifacts,
    readRawAccountSettings: account.readRawSettings, readPluginRoles: signal => readUiPluginRoleSources(account, signal) });
}

export async function readUiAccountRoleOverrides(account: LazyActionAccountContext, signal?: AbortSignal): Promise<AccountRoleOverridesReadV1> {
  const row = await readPromptLibraryCatalogRowsProjectionInContext(account, ['role-overrides'], { activateMissing: true, signal });
  if (!row) return { status: 'unavailable', reason: 'source-unavailable' };
  const read = readPromptLibraryCatalogRecordV1({ ...row.projection, key: 'role-overrides' });
  if (read.status === 'unavailable') return read;
  return read.record.key === 'role-overrides'
    ? { status: 'ready', overrides: read.record.value.overrides } : { status: 'unavailable', reason: 'source-unavailable' };
}

/** The Roles one start takes to another person's computer; `roleIds` as in the projection. A part that can't be read says so and doesn't stop the start. */
export async function readUiRequesterRoles(account: LazyActionAccountContext, signal?: AbortSignal, roleIds?: ReadonlySet<string> | string): Promise<RequesterRolesV1> {
  const [overrides, inventory] = await Promise.allSettled([
    readUiAccountRoleOverrides(account, signal), createUiAccountRoleSourceReader(account)(signal, roleIds ? { roleIds: typeof roleIds === 'string' ? [roleIds] : [...roleIds] } : undefined)]);
  signal?.throwIfAborted();
  account.assertCurrent();
  return projectRequesterRolesV1({ ...(roleIds ? { roleIds } : {}), ...(overrides.status === 'fulfilled' ? { overrides: overrides.value } : {}),
    ...(inventory.status === 'fulfilled' ? { inventory: inventory.value } : {}) });
}
