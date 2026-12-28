import * as React from 'react';
import { listBuiltInSessionPresets, readBuiltInSessionPreset } from '@happier-dev/protocol/profiles/visibilityV1';

import { ValueFieldSelect } from '@/components/ui/forms/ValueFieldSelect';
import { Item } from '@/components/ui/lists/Item';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { useAccountSettingsScope } from '@/sync/store/hooks';
import { useHomeAiLaunchProfileCatalog } from '@/sync/store/useAiLaunchProfiles';
import { t } from '@/text';

export function ReviewHabitLaunchProfileField(props: Readonly<{
    accountLifetime?: ServerAccountScopeLifetime | null;
    profileId: string | null;
    onChange: (profileId: string | null) => void;
}>) {
    const activeScope = useAccountSettingsScope();
    const scope = props.accountLifetime === undefined ? activeScope : props.accountLifetime?.scope ?? null;
    const { profiles, status } = useHomeAiLaunchProfileCatalog(scope);
    const items = React.useMemo(() => [
        { id: 'all', title: t('common.all') },
        ...listBuiltInSessionPresets().map(profile => ({ id: `profile:${profile.id}`, title: profile.name })),
        ...profiles.flatMap(profile => readBuiltInSessionPreset(profile.id) ? [] : [{ id: `profile:${profile.id}`, title: profile.name }]),
    ], [profiles]);
    const selectedId = props.profileId ? `profile:${props.profileId}` : 'all';
    const label = t('settings.profiles');
    return <Item mode="info" title={label} showChevron={false} rightElement={
        <ValueFieldSelect testID="review-habit-launch-profile" label={label}
            placeholder={status === 'loading' ? t('common.loading') : t('common.unavailable')}
            items={items} selectedId={selectedId} onSelect={id => props.onChange(id === 'all' ? null : id.slice('profile:'.length))} />
    } />;
}
