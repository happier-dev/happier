import { LEVELED_SETTINGS_V1, type LeveledSettingIdV1, type LeveledSettingValueV1 } from '@happier-dev/protocol/teams/leveledSettingsV1';
import { parsePluginSettingsFieldQualifiedId } from '@happier-dev/protocol/plugins/contributions/ui';
import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { readLeveledSettingStartRefusalV1, type LeveledSettingStartRefusalV1 } from '@happier-dev/protocol/teams/managedDefaults';
import type { WorkStartPreferencesV1 } from '@happier-dev/protocol/sessions/workStartPreferencesV1';

import { t } from '@/text';

import { describeLeveledSettingPlace } from './leveledSettingWords';
import { OFFERED_LEVELED_SETTINGS, WORK_SETTINGS, type WorkSettingId } from './offeredLeveledSettings';

/** A setting's title as the settings pages say it, or null for one this app has no row for. */
export function leveledSettingTitle(id: string | undefined): string | null {
    return id !== undefined && Object.hasOwn(WORK_SETTINGS, id) ? t(WORK_SETTINGS[id as WorkSettingId].title) : null;
}

/** Why nothing started: a Fixed setting can't be read here. Null for every other refusal. */
export function describeLeveledSettingStartRefusal(code: unknown, details: unknown): string | null {
    const refusal = readLeveledSettingStartRefusalV1(details);
    const setting = leveledSettingTitle(refusal?.settingId);
    if (!refusal || !setting) return null;
    return [t('leveledSettings.unread.fixed', { setting, name: refusal.organization ?? describeLeveledSettingPlace(refusal.source, {}) }),
        t(code === 'settings_repair_required' ? 'leveledSettings.unread.update' : 'leveledSettings.unread.reach')].join(' ');
}

/** The fixed setting a start was refused for, as the list before a start shows it. */
export type RefusedStartSetting = LeveledSettingStartRefusalV1 & Readonly<{ failure: ActionExecuteFailure }>;

/** Null for every other refusal, and for a setting of Happier's that list has no line for. The list knows what an Agent declares. */
export function readRefusedStartSetting(failure: ActionExecuteFailure | undefined): RefusedStartSetting | null {
    const refusal = readLeveledSettingStartRefusalV1(failure?.details);
    return failure && refusal && (Object.hasOwn(OFFERED_LEVELED_SETTINGS, refusal.settingId) || parsePluginSettingsFieldQualifiedId(refusal.settingId) !== null)
        ? { ...refusal, failure } : null;
}

type Notice = NonNullable<WorkStartPreferencesV1['notices']>[number];

const ORDINARY: { readonly [Id in LeveledSettingIdV1]: Readonly<{ defaultValue: LeveledSettingValueV1<Id> }> } = LEVELED_SETTINGS_V1;

function ordinaryWords<Id extends Notice['id']>(id: Id): string {
    return OFFERED_LEVELED_SETTINGS[id].words.field(ORDINARY[id].defaultValue);
}

/** What an accepted request says about choices that couldn't be read, from what was kept with it. */
export function describeWorkStartNotices(notices: readonly Notice[]): string {
    return notices.map(({ id, source }) => t('leveledSettings.unread.usedInstead', {
        setting: t(OFFERED_LEVELED_SETTINGS[id].title), place: describeLeveledSettingPlace(source, {}), value: ordinaryWords(id),
    })).join(' ');
}
