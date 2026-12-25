import type { DatabaseAccessSummaryV1, DatabaseAgentAccessV1 } from '@happier-dev/plugin-sdk/database';
import type { PluginTranslate } from '@happier-dev/plugin-ui';

export function databaseWriteAccessReason(
  t: PluginTranslate,
  reason: DatabaseAccessSummaryV1['reason'],
  isEnvironment: boolean,
): string | undefined {
  switch (reason) {
    case 'database_editing_off':
      return isEnvironment
        ? t('plugins.database.access.editingOff', 'Database editing is off for this Environment.')
        : undefined;
    case 'database_not_an_editor':
      return isEnvironment
        ? t('plugins.database.access.notEditor', 'Only this Environment’s database editors can make changes.')
        : t('plugins.database.access.viewOnly', 'You can view this database, but you can’t change it.');
    case 'database_agent_access_none':
      return t('plugins.database.access.agentsOff', 'Agents can’t use this database.');
    case 'database_agent_access_read_only':
      return t('plugins.database.access.agentsRead', 'Agents can read this database.');
    default:
      return undefined;
  }
}

/** What agents may do with a Machine-held database, in words: the Agents choice and every place that states it. */
export function databaseAgentAccessLabels(t: PluginTranslate): Readonly<Record<DatabaseAgentAccessV1, string>> {
  return {
    none: t('plugins.database.access.level.none', 'None'),
    read: t('plugins.database.access.level.read', 'Read'),
    readWriteAsk: t('plugins.database.access.level.ask', 'Read and write (asks first)'),
    readWriteNoApproval: t('plugins.database.access.level.write', 'Read and write (no approval)'),
  };
}

/** The level a Machine-held database has now. While nobody has chosen one, the person's own Action approvals decide. */
export function databaseCurrentAgentAccessLabel(t: PluginTranslate, level: MachineAgentLevel): string {
  return level.agentAccessIsDefault
    ? t('plugins.database.access.level.default', 'Read and write (your approval rules)')
    : databaseAgentAccessLabels(t)[level.agentAccess];
}

export type MachineAgentLevel = Readonly<{ agentAccess: DatabaseAgentAccessV1; agentAccessIsDefault?: true }>;
