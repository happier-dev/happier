import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';

import { useRoleCatalog } from '@/components/roles/catalog/useRoleCatalog';
import { useRoleRailCatalog } from '@/components/roles/rail/useRoleRailItems';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { t } from '@/text';

import { StartAsFacts } from './StartAsDetails';
import type { StartAsRow, StartAsSource } from './startAsPickerTypes';

/**
 * Roles as Start as rows, from the one role catalog owner (`useRoleRailCatalog`): the same roles, names, engines
 * and unavailable causes the Roles rail shows. Mounted only while the picker is open.
 */
export function useStartAsRoleSource(serverId?: string | null): StartAsSource {
  const { theme } = useUnistyles();
  const catalog = useRoleRailCatalog(undefined, serverId);
  const { refresh } = useRoleCatalog(serverId);
  return React.useMemo((): StartAsSource => {
    if (catalog.items.length === 0 && catalog.status === 'loading')
      return { status: 'loading' };
    if (catalog.items.length === 0 && catalog.status === 'failed') {
      return {
        status: 'failed',
        message: t('roles.settings.loadFailed'),
        retry: refresh,
      };
    }
    const rows = catalog.items.map((item): StartAsRow => {
      const mark = item.engineIcon ?? (
        <Icon
          name="user-circle"
          size={ICON_SIZE.sm}
          color={theme.colors.text.secondary}
        />
      );
      const reason =
        item.unavailable === 'role'
          ? t('roles.rail.unavailableRole')
          : item.unavailable === 'engine'
            ? t('roles.rail.chooseEngine')
            : null;
      return {
        kind: 'role',
        id: item.roleId,
        title: item.name,
        summary: item.purpose,
        mark,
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
                          label: t('newSession.startAs.model'),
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
    return { status: 'ready', rows };
  }, [catalog.items, catalog.status, refresh, theme.colors.text.secondary]);
}
