import * as React from 'react';
import type { ApprovalProfileV1, ReadableApprovalProfileV1 } from '@happier-dev/protocol/actions';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ListPresentationProvider } from '@/components/ui/lists/listPresentation';
import { t } from '@/text';

import { describeApprovalProfile } from './profile/describeApprovalProfile';
import { showNewApprovalProfile } from './profile/NewApprovalProfileModal';
import type { ApprovalProfileWriter } from './approvalProfileWrites';
import { useApprovalProfileMachineNames } from './useApprovalProfileMachineNames';
import { buildApprovalProfileSettingsRoute } from './approvalProfileSettingsRoute';

/** One line under a profile's name: what it decides, then where it is the default. */
function describeProfile(profile: ApprovalProfileV1, defaultOn: readonly string[]): string {
    const what = describeApprovalProfile(profile);
    return defaultOn.length > 0 ? `${what} · ${t('workflows.triggers.guided.profile.defaultOnList', { machines: defaultOn.join(', ') })}` : what;
}

/**
 * Settings → Actions "Approval profiles": the Account's saved profiles. A profile opens the Actions list in its own
 * context; New profile asks what it starts with.
 */
export const ApprovalProfilesSection = React.memo(function ApprovalProfilesSection(props: Readonly<{
    profileRows: readonly ReadableApprovalProfileV1[];
    machineApprovalProfiles: Readonly<Record<string, string>> | undefined;
    write: ApprovalProfileWriter;
}>) {
    const router = useRouter();
    const machineNames = useApprovalProfileMachineNames(props.machineApprovalProfiles);
    return (
        // A section of the page, in the column its list already keeps, though that list draws a picker's anatomy.
        <ListPresentationProvider value="page">
        <ItemGroup
            constrainToContentWidth={false}
            testID="settings-actions:approval-profiles"
            title={t('workflows.triggers.guided.profile.sectionTitle')}
            description={t('approvalProfilePage.sectionDescription')}
            action={(
                <RoundButton
                    testID="settings-actions:approval-profile-add"
                    size="small"
                    display="inverted"
                    title={t('workflows.triggers.guided.profile.add')}
                    // The glyph says it adds: stacked under the description on a phone, a bare label read as a heading.
                    leading={<Icon name="plus" size={ICON_SIZE.xs} />}
                    onPress={() => showNewApprovalProfile({ profileRows: props.profileRows, write: props.write,
                        onCreated: (profile) => router.push(buildApprovalProfileSettingsRoute(profile.id)) })}
                />
            )}
        >
            {props.profileRows.length === 0 ? (
                <Item testID="settings-actions:approval-profiles:empty" title={t('workflows.triggers.guided.profile.empty')}
                    mode="info" showChevron={false} />
            ) : props.profileRows.map(({ profile }) => (
                <Item
                    key={profile.id}
                    testID={`settings-actions:approval-profile:${profile.id}`}
                    title={profile.name}
                    subtitle={describeProfile(profile, machineNames.defaultOn(profile.id))}
                    icon={<Icon name="list-checks" />}
                    onPress={() => router.push(buildApprovalProfileSettingsRoute(profile.id))}
                />
            ))}
        </ItemGroup>
        </ListPresentationProvider>
    );
});

