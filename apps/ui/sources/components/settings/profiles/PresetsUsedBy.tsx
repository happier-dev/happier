import { joinHappierFacts } from '@happier-dev/plugin-ui/presentation';
import { resolveLaunchProfilePlacementDirectoryIntentV1 } from '@happier-dev/protocol/profiles/launchPreferencesV1';
import { isLaunchProfileV2 } from '@happier-dev/protocol/profiles/read';
import type { LaunchProfileV2 } from '@happier-dev/protocol/profiles/v2/schema';
import { listBuiltInSessionPresets, readBuiltInSessionPreset } from '@happier-dev/protocol/profiles/visibilityV1';
import * as React from 'react';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { presetIconName } from '@/components/profiles/PresetMark';
import { getProfileDisplayName } from '@/components/profiles/profileDisplay';
import { Icon } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { projectAiLaunchProfileForLegacyUi } from '@/sync/domains/profiles/aiLaunchProfileCollection';
import { areServerAccountScopesEqual, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { useActiveServerAccountScope, useServerScopedMachineLabel } from '@/sync/domains/state/storage';
import { useHomeAiLaunchProfileCatalog } from '@/sync/store/useAiLaunchProfiles';
import { t } from '@/text';
import { leafFolderName } from '@/utils/path/pathUtils';

import { profileRoute } from './profileCollectionRoutes';

type StartsAs = NonNullable<LaunchProfileV2['startsAs']>;

function startsAsSame(left: StartsAs | undefined, right: StartsAs): boolean {
    return right.kind === 'role' ? left?.kind === 'role' && left.roleId === right.roleId
        : left?.kind === 'crew' && left.crewId === right.crewId;
}

/** "Used by": the Session presets that start as this role or crew, Happier's own included (lab settings:a, crewPage:a). */
export function PresetsUsedBy({ startsAs, scope, testID }: Readonly<{ startsAs: StartsAs; scope: ServerAccountScope | null; testID: string }>) {
    const router = useRouter();
    const { profiles } = useHomeAiLaunchProfileCatalog(scope);
    // The Preset page belongs to the focused Account, so another Home's presets are named without a way in.
    const canOpen = areServerAccountScopesEqual(useActiveServerAccountScope(), scope);
    const own = profiles.filter(isLaunchProfileV2);
    const presets = [...listBuiltInSessionPresets().filter(preset => !own.some(row => row.id === preset.id)), ...own]
        .filter(preset => startsAsSame(preset.startsAs, startsAs));
    if (presets.length === 0) return null;
    return <ItemGroup title={t('crews.usedBy')}>
        {presets.map(preset => <PresetRow key={preset.id} preset={preset} testID={`${testID}.${preset.id}`}
            onOpen={canOpen ? () => router.push(profileRoute(preset.id) as never) : undefined} />)}
    </ItemGroup>;
}

/** One preset by its kind and where its sessions start. */
function PresetRow({ preset, testID, onOpen }: Readonly<{ preset: LaunchProfileV2; testID: string; onOpen?: () => void }>) {
    const { placement, checkout } = preset;
    const target = placement && typeof placement === 'object' && 'fixed' in placement ? placement.fixed : null;
    const machine = useServerScopedMachineLabel(target?.serverId, target?.machineId);
    const directory = resolveLaunchProfilePlacementDirectoryIntentV1(placement);
    return <Item testID={testID} title={getProfileDisplayName(projectAiLaunchProfileForLegacyUi(preset))}
        subtitle={readBuiltInSessionPreset(preset.id) ? t('profilesPage.builtInPreset') : joinHappierFacts(
            t('artifacts.browser.kindOne.launchProfile'), machine, directory?.kind === 'path' ? leafFolderName(directory.path) : null,
            checkout === 'create_worktree' ? t('profilesPage.usedByNewWorktree') : null)}
        icon={<Icon name={presetIconName(preset.id)} />} mode={onOpen ? undefined : 'info'} onPress={onOpen} />;
}
