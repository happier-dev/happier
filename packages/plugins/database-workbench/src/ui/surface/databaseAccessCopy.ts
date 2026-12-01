import type { DatabaseAccessSummaryV1 } from '@happier-dev/plugin-sdk/database';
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
      return t('plugins.database.access.notEditor', 'Only this Environment’s database editors can make changes.');
    case 'database_agent_access_none':
      return t('plugins.database.access.agentsOff', 'Agents can’t use this database.');
    case 'database_agent_access_read_only':
      return t('plugins.database.access.agentsRead', 'Agents can read this database.');
    default:
      return undefined;
  }
}
