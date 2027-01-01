import * as React from 'react';

import { useLeveledSetting, type LeveledSettingPlace, type OwnDeclaredSettingChoice } from '@/hooks/settings/useLeveledSetting';
import { useOwnDeclaredSettingChoice } from '@/hooks/settings/useOwnDeclaredSettingChoice';

import type { DeclaredLeveledSetting } from './declaredLeveledSettings';
import { LeveledSettingRow } from './LeveledSettingRow';

export type SharedSettingsPlace = Exclude<LeveledSettingPlace, { kind: 'me' }>;

type Props = Readonly<{
    setting: DeclaredLeveledSetting; testID: string; place: SharedSettingsPlace; shared: boolean; projectName?: string;
    onApprovalPending?: Parameters<typeof useLeveledSetting>[2];
}>;

/** One setting that a plugin or an Agent declares, in the same row as Happier's own. */
export function DeclaredSettingRow(props: Props) {
    // Only your own page of a Project compares with what you chose for yourself.
    return props.place.kind === 'project' && props.place.scope === 'personal' ? <OwnRow {...props} /> : <Row {...props} />;
}

function OwnRow(props: Props) {
    return <Row {...props} member={useOwnDeclaredSettingChoice(props.setting, props.place.serverId)} />;
}

function Row({ setting, place, onApprovalPending, member, ...row }: Props & Readonly<{ member?: OwnDeclaredSettingChoice }>) {
    const { id, descriptor, title, description, options, words } = setting;
    const state = useLeveledSetting({ id, descriptor, member }, place, onApprovalPending);
    return <LeveledSettingRow {...row} title={title} subtitle={description} state={state} options={options} words={words} />;
}
