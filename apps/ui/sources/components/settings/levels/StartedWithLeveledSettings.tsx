import * as React from 'react';
import type { SessionStartSettingsV1 } from '@happier-dev/protocol/sessions/creation/sessionStartProvenanceV1';
import type { LeveledSettingDecisionV1 } from '@happier-dev/protocol/teams/managedDefaults';

import type { DeclaredStartedWithSetting } from '@/hooks/settings/useLeveledSettingsPicker';

import { LeveledSettingRow } from './LeveledSettingRow';
import { describeLeveledSettingPlace, type LeveledSettingNames } from './leveledSettingWords';
import { OFFERED_LEVELED_SETTING_IDS, offeredLeveledSetting, type AuthoredLeveledSetting } from './offeredLeveledSettings';

/** Rows inside "Started with" of a Session's Info: its settings then and whose they were. A later change elsewhere doesn't reach it. */
export const StartedWithLeveledSettings = React.memo(function StartedWithLeveledSettings(props: Readonly<{
    testID: string; settings: SessionStartSettingsV1; names: LeveledSettingNames;
    /** What the Session's Agent declares itself. One whose declaration isn't known here has no words to show. */
    declared?: readonly DeclaredStartedWithSetting[];
}>) {
    const { names, settings, testID } = props;
    return <>
        {OFFERED_LEVELED_SETTING_IDS.map(id => <StartedRow key={id} setting={offeredLeveledSetting(id)} started={settings[id]} names={names} testID={`${testID}-${id}`} />)}
        {props.declared?.map(({ id, choice, setting }) => setting && choice.source !== 'default'
            ? <StartedRow key={id} setting={setting} started={choice} names={names} testID={`${testID}-${setting.id}`} /> : null)}
    </>;
});

function StartedRow<Value>(props: Readonly<{ setting: AuthoredLeveledSetting<Value>; testID: string; started: SessionStartSettingsV1[string] | undefined; names: LeveledSettingNames }>) {
    const { names, setting, started } = props;
    const read = started && setting.descriptor.read(started.value);
    if (!started || !read?.ok) return null;
    const { source } = started;
    const lock = started.fixed ? { organization: describeLeveledSettingPlace(source, names) } : null;
    // An Agent's choice that couldn't be read is kept beside the ordinary value the Session got instead.
    const kept = started.agent?.decision;
    const counts: LeveledSettingDecisionV1<Value> = kept && kept.status !== 'available' ? { ...kept, lock }
        : { status: 'available', value: read.value, source, lock, groupConflict: false };
    return <LeveledSettingRow testID={props.testID} started title={setting.title} options={setting.options} words={setting.words}
        state={{
            status: 'ready', own: { state: 'unset' }, counts, next: counts, names, lock, canEdit: false, binding: null, saving: false, failure: null,
            candidates: [{ source, names, value: read.value }],
            choose: async () => {}, reset: async () => {}, retry: async () => {},
        }} />;
}
