import * as React from 'react';
import type { SessionStartSettingsV1 } from '@happier-dev/protocol/sessions/creation/sessionStartProvenanceV1';
import { readLeveledSettingChoiceV1, type LeveledSettingValueV1 } from '@happier-dev/protocol/teams/leveledSettingsV1';

import { t } from '@/text';

import { LeveledSettingRow } from './LeveledSettingRow';
import { describeLeveledSettingPlace, type LeveledSettingNames } from './leveledSettingWords';
import { OFFERED_LEVELED_SETTING_IDS, OFFERED_LEVELED_SETTINGS, type OfferedLeveledSettingId } from './offeredLeveledSettings';

/** Rows inside "Started with" of a Session's Info: its settings then and whose they were. A later change elsewhere doesn't reach it. */
export const StartedWithLeveledSettings = React.memo(function StartedWithLeveledSettings(props: Readonly<{
    testID: string; settings: SessionStartSettingsV1; names: LeveledSettingNames;
}>) {
    return <>{OFFERED_LEVELED_SETTING_IDS.map(id => <StartedRow key={id} id={id} {...props} testID={`${props.testID}-${id}`} />)}</>;
});

function StartedRow<Id extends OfferedLeveledSettingId>(props: Readonly<{ id: Id; testID: string; settings: SessionStartSettingsV1; names: LeveledSettingNames }>) {
    const { id, names } = props;
    const started = props.settings[id];
    const read = started && readLeveledSettingChoiceV1({ [id]: started.value }, id);
    if (!started || !read?.ok) return null;
    const { source } = started;
    const setting = OFFERED_LEVELED_SETTINGS[id];
    const lock = started.fixed ? { organization: describeLeveledSettingPlace(source, names) } : null;
    const counts = { status: 'available' as const, value: read.value, source, lock, groupConflict: false };
    return <LeveledSettingRow<LeveledSettingValueV1<Id>> testID={props.testID} started title={t(setting.title)} options={setting.options} words={setting.words}
        state={{
            status: 'ready', own: { state: 'unset' }, counts, next: counts, names, lock, canEdit: false, binding: null, saving: false, failure: null,
            candidates: [{ source, names, value: read.value }],
            choose: async () => {}, reset: async () => {}, retry: async () => {},
        }} />;
}
