import * as React from 'react';

import { RolesRailDetail } from '@/components/roles/rail/RolesRailDetail';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { t } from '@/text';

import { ProfilesList } from '@/components/profiles/ProfilesList';

import { NewSessionProfileChipPopoverContent } from './NewSessionProfileChipPopoverContent';
import { NewSessionProfilesBrowserContent } from './NewSessionProfilesBrowserContent';

type Props = Readonly<{
    maxHeight: number;
    profilesListProps: React.ComponentProps<typeof ProfilesList>;
    machineId: string | null;
    serverId?: string | null;
    machineName?: string | null;
    roleSelection?: Readonly<{ value: string | null; onChange: (roleId: string) => void }>;
}>;

export function NewSessionProfilePopoverBrowserContent(props: Props) {
    const [active, setActive] = React.useState<'presets' | 'roles'>(props.roleSelection?.value ? 'roles' : 'presets');
    const { roleSelection } = props;
    return (
        <>
            {roleSelection ? <SegmentedTabBar
                tabs={[{ id: 'presets', label: t('newSession.startAsPresets') }, { id: 'roles', label: t('roles.rail.title') }]}
                activeTabId={active}
                onSelectTab={setActive}
                testIDPrefix="new-session-start-as"
            /> : null}
            {roleSelection && active === 'roles' ? (
                <NewSessionProfileChipPopoverContent maxHeight={props.maxHeight}>
                    <RolesRailDetail serverId={props.serverId} value={roleSelection.value} onChange={roleSelection.onChange} allowEngineOverride />
                </NewSessionProfileChipPopoverContent>
            ) : (
                <NewSessionProfilesBrowserContent
                    profilesListProps={props.profilesListProps}
                    machineId={props.machineId}
                    serverId={props.serverId}
                    machineName={props.machineName}
                    previewDisplay="replace-list"
                    renderListContent={(profilesListProps) => (
                        <NewSessionProfileChipPopoverContent
                            maxHeight={props.maxHeight}
                            profilesListProps={profilesListProps}
                        />
                    )}
                />
            )}
        </>
    );
}
