import type { LeveledSettingValueV1 } from '@happier-dev/protocol/teams/leveledSettingsV1';

import { t, type TranslationKeyNoParams } from '@/text';

import type { LeveledSettingWords } from './leveledSettingWords';

export type ApprovalInvolvementChoice = LeveledSettingValueV1<'approvalInvolvement'>;

const INVOLVEMENT: Readonly<Record<ApprovalInvolvementChoice, Readonly<Record<'label' | 'short' | 'hint', TranslationKeyNoParams>>>> = {
    ask: { label: 'leveledSettings.involvement.ask', short: 'leveledSettings.involvement.ask', hint: 'leveledSettings.involvement.askHint' },
    imp: { label: 'leveledSettings.involvement.imp', short: 'leveledSettings.involvement.impShort', hint: 'leveledSettings.involvement.impHint' },
    own: { label: 'leveledSettings.involvement.own', short: 'leveledSettings.involvement.own', hint: 'leveledSettings.involvement.ownHint' },
};

export const APPROVAL_INVOLVEMENT_OPTIONS = (['ask', 'imp', 'own'] as const).map(value => ({ id: value, value }));

export const approvalInvolvementWords: LeveledSettingWords<ApprovalInvolvementChoice> = {
    field: value => t(INVOLVEMENT[value].label),
    short: value => t(INVOLVEMENT[value].short),
};

export const approvalInvolvementHint = (value: ApprovalInvolvementChoice): string => t(INVOLVEMENT[value].hint);

/** The level a start or a Session has, also when it follows rules of its own. */
export const approvalInvolvementTitle = (value: ApprovalInvolvementChoice | 'own_rules'): string =>
    value === 'own_rules' ? t('leveledSettings.involvement.ownRules') : approvalInvolvementWords.field(value);

/** Which rules count instead of a level, the same before a start and in a running Session. `answered`: questions were answered for this whole Session. */
export const approvalInvolvementNotes = (value: ApprovalInvolvementChoice | 'own_rules', answered = false): readonly string[] =>
    value === 'own_rules' ? [t(answered ? 'leveledSettings.involvement.sessionRules' : 'leveledSettings.involvement.ownRulesHint')] : [];
