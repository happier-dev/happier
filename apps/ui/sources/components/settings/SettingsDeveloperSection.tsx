import * as React from 'react';

import { isDevRouteEnabled } from '@/auth/routing/devRoutePolicy';
import type { SettingsBelowFoldSectionsProps } from '@/components/settings/settingsBelowFoldSectionTypes';
import { Item } from '@/components/ui/lists/Item';
import { Icon } from '@/components/ui/icons/Icon';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { t } from '@/text';

type SettingsDeveloperSectionProps = Pick<SettingsBelowFoldSectionsProps, 'router'>;

export const SettingsDeveloperSection = React.memo(function SettingsDeveloperSection({
    router,
}: SettingsDeveloperSectionProps) {
    if (!isDevRouteEnabled()) return null;

    return (
        <ItemGroup title={t('settings.developer')}>
            <Item
                title={t('settings.developerTools')}
                icon={<Icon name="wrench" />}
                onPress={() => router.push('/(app)/dev')}
            />
        </ItemGroup>
    );
});
