import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';

import { describeRoleWorkspaceWrites } from '@/components/roles/catalog/rolePresentation';
import { useRoleRailCatalog } from '@/components/roles/rail/useRoleRailItems';
import type { RoleRailItem } from '@/components/roles/rail/rolesRailTypes';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { getPermissionModeLabel } from '@/sync/domains/permissions/permissionModeOptions';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';

import { StartAsFacts } from './StartAsDetails';
import { START_AS_ICONS, type StartAsFact, type StartAsRow, type StartAsSource } from './startAsPickerTypes';

/**
 * Roles as Start as rows, from the one role catalog owner (`useRoleRailCatalog`): the same roles, names, engines
 * and unavailable causes the Roles rail shows. Mounted only while the picker is open.
 */
export function useStartAsRoleSource(serverId?: string | null, options?: Readonly<{
  runsAs?: 'session' | 'background_run';
  accountLifetime?: ServerAccountScopeLifetime;
  active?: boolean;
}>): StartAsSource & Readonly<{ roleItems: readonly RoleRailItem[] }> {
  const { theme } = useUnistyles();
  const catalog = useRoleRailCatalog(undefined, serverId, undefined, false, options?.accountLifetime, options?.active);
  const runsAs = options?.runsAs;
  return React.useMemo(() => {
    if (catalog.items.length === 0 && catalog.status === 'loading')
      return { status: 'loading' as const, roleItems: catalog.items };
    if (catalog.items.length === 0 && catalog.status === 'failed') {
      return {
        status: 'failed' as const,
        roleItems: catalog.items,
        message: t('roles.settings.loadFailed'),
        retry: catalog.refresh,
      };
    }
    const roleItems = catalog.items.filter(item => !runsAs || item.runsAs?.kind === runsAs);
    const rows = roleItems.map((item): StartAsRow => {
      const mark = item.engineIcon ?? (
        <Icon
          name={START_AS_ICONS.role}
          size={ICON_SIZE.sm}
          color={theme.colors.text.secondary}
        />
      );
      // A new Session can choose an available Agent after selecting its Role.
      const reason = item.unavailable === 'role' ? t('roles.rail.unavailableRole') : null;
      const sets: StartAsFact[] = [
        ...(item.engineLabel ? [{ id: 'model', label: t('roles.settings.engineTitle'), value: item.engineLabel,
          ...(item.engineIcon ? { glyph: item.engineIcon } : {}) }] : []),
        // A Role that may not change files keeps its agent to reading, whatever the composer allows.
        ...(item.workspaceWrites === 'deny' ? [{ id: 'permission', label: t('newSession.startAs.permission'),
          value: getPermissionModeLabel('read-only') }] : []),
        // One that asks first keeps the composer's permission mode, so it is a fact of its own beside it.
        ...(item.workspaceWrites === 'ask' ? [{ id: 'changesFiles', label: t('roles.settings.changeFilesTitle'),
          value: describeRoleWorkspaceWrites('ask') }] : []),
      ];
      return {
        kind: 'role',
        id: item.roleId,
        title: item.name,
        ...(item.origin ? { tag: item.origin } : {}),
        summary: item.purpose,
        mark,
        ...(item.workspaceWrites === 'deny' ? { handsOff: true as const } : {}),
        ...(reason ? { unavailable: { reason } } : {}),
        details: {
          ...(item.purpose ? { description: item.purpose } : {}),
          sections: [
            ...(sets.length > 0 ? [{ id: 'sets', title: t('newSession.startAs.sets'), content: <StartAsFacts facts={sets} /> }] : []),
            // One sentence is already said above.
            ...(item.instructions && item.instructions !== item.purpose ? [{ id: 'instructions',
              title: t('roles.settings.instructionsTitle'),
              content: <Text variant="meta" style={{ color: theme.colors.text.secondary }}>{item.instructions}</Text> }] : []),
          ],
          setsFactIds: sets.map(fact => fact.id),
        },
      };
    });
    return { status: 'ready' as const, rows, roleItems: catalog.items };
  }, [catalog.items, catalog.status, catalog.refresh, runsAs, theme.colors.text.secondary]);
}
