import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';

import { useRoleRailCatalog } from '@/components/roles/rail/useRoleRailItems';
import type { RoleRailItem } from '@/components/roles/rail/rolesRailTypes';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';

import { StartAsFacts } from './StartAsDetails';
import { START_AS_ICONS, type StartAsRow, type StartAsSource } from './startAsPickerTypes';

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
    const roleItems = catalog.items.filter(item => !runsAs || item.runsAs === runsAs);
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
      return {
        kind: 'role',
        id: item.roleId,
        title: item.name,
        ...(item.origin ? { tag: item.origin } : {}),
        summary: item.purpose,
        mark,
        ...(item.handsOff ? { handsOff: true as const } : {}),
        ...(reason ? { unavailable: { reason } } : {}),
        details: {
          ...(item.purpose ? { description: item.purpose } : {}),
          sections: item.engineLabel
            ? [
                {
                  id: 'sets',
                  title: t('newSession.startAs.sets'),
                  content: (
                    <StartAsFacts
                      facts={[
                        {
                          id: 'model',
                          label: t('roles.settings.engineTitle'),
                          value: item.engineLabel,
                          ...(item.engineIcon
                            ? { glyph: item.engineIcon }
                            : {}),
                        },
                      ]}
                    />
                  ),
                },
              ]
            : [],
          setsFactIds: item.engineLabel ? ['model'] : [],
        },
      };
    });
    return { status: 'ready' as const, rows, roleItems: catalog.items };
  }, [catalog.items, catalog.status, catalog.refresh, runsAs, theme.colors.text.secondary]);
}
