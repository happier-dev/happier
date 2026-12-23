import * as React from 'react';
import { isLaunchProfileV2 } from '@happier-dev/protocol/profiles/read';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { getProfileDisplayName } from '@/components/profiles/profileDisplay';
import { profileRoute } from '@/components/settings/profiles/profileCollectionRoutes';
import { Icon } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { projectAiLaunchProfileForLegacyUi } from '@/sync/domains/profiles/aiLaunchProfileCollection';
import { areServerAccountScopesEqual, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { useActiveServerAccountScope } from '@/sync/domains/state/storage';
import { useHomeAiLaunchProfileCatalog } from '@/sync/store/useAiLaunchProfiles';
import { t } from '@/text';

/** The person's own Session presets that start this crew (lab crewPage:a), last on its page. */
export function CrewUsedBy({ crewId, scope }: Readonly<{ crewId: string; scope: ServerAccountScope | null }>) {
    const router = useRouter();
    const { profiles } = useHomeAiLaunchProfileCatalog(scope);
    // The Preset page belongs to the focused Account, so another Home's presets are named without a way in.
    const canOpen = areServerAccountScopesEqual(useActiveServerAccountScope(), scope);
    const presets = profiles.filter(profile => isLaunchProfileV2(profile)
        && profile.startsAs?.kind === 'crew' && profile.startsAs.crewId === crewId);
    if (presets.length === 0) return null;
    return <ItemGroup title={t('crews.usedBy')}>
        {presets.map(preset => <Item key={preset.id} testID={`crew.usedBy.${preset.id}`}
            title={getProfileDisplayName(projectAiLaunchProfileForLegacyUi(preset))}
            subtitle={t('artifacts.browser.kindOne.launchProfile')} icon={<Icon name="sliders-horizontal" />}
            mode={canOpen ? undefined : 'info'} onPress={canOpen ? () => router.push(profileRoute(preset.id) as never) : undefined} />)}
    </ItemGroup>;
}
