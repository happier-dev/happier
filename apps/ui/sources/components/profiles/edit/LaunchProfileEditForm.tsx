import * as React from 'react';
import { isLaunchProfileV2, type AiLaunchProfile } from '@happier-dev/protocol/profiles/read';
import type { ProfileRecordV1 } from '@happier-dev/protocol/profiles/profileRecordSchemaV1';

import { ProfileEditForm, type ProfileEditFormProps } from './ProfileEditForm';
import { SlimProfileEditForm, type AcknowledgePresetSave, type SlimProfileEditFormProps } from './SlimProfileEditForm';

export type LaunchProfileEditFormProps = Omit<ProfileEditFormProps, 'profile' | 'onSave' | 'header'>
    & Pick<SlimProfileEditFormProps, 'scope' | 'folderChanged' | 'sourcePresetName' | 'teamId' | 'createsTeamPreset' | 'addressed' | 'isDraft'> & Readonly<{
    profile: AiLaunchProfile;
    onSave: (profile: AiLaunchProfile, secretBindings?: ProfileRecordV1['secretBindings'],
        acknowledge?: AcknowledgePresetSave) => boolean | Promise<boolean>;
    /** The page head. A Preset edits its name and description there; an older Launch profile keeps them as fields. */
    renderHeader?: (identity: Parameters<NonNullable<SlimProfileEditFormProps['renderHeader']>>[0] | null) => React.ReactNode;
}>;

export function LaunchProfileEditForm(props: LaunchProfileEditFormProps) {
    if (isLaunchProfileV2(props.profile)) {
        const { machineId: _machineId, sourcePreservingClone: _sourcePreservingClone, ...presetProps } = props;
        return <SlimProfileEditForm {...presetProps} profile={props.profile} />;
    }
    const { scope: _scope, folderChanged: _folderChanged, sourcePresetName: _sourcePresetName, teamId: _teamId, createsTeamPreset: _createsTeamPreset, addressed: _addressed, renderHeader, ...legacyProps } = props;
    return <ProfileEditForm {...legacyProps} header={renderHeader?.(null)} profile={props.profile} onSave={props.onSave} />;
}
