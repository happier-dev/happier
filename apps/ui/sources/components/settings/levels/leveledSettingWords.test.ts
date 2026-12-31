import { expect, it } from 'vitest';

import { t } from '@/text';

import { FIX_ROUNDS_OPTIONS, fixRoundsWords } from './coordinationWords';
import { describeUnreadFixedReviewRounds, describeUnreadLeveledSettingChoice, describeUnreadReviewRounds, describeWhyLeveledSettingCounts } from './leveledSettingWords';

type Input = Parameters<typeof describeWhyLeveledSettingCounts>[0];
type Source = Input['sources'][number];

const names = { projectName: 'shop', teamName: 'Little Kiln', presetName: 'Review' };
const why = (source: Source, input: Partial<Omit<Input, 'counts' | 'names'>> & { lock?: string; groupConflict?: boolean } = {}) => {
    const { lock, groupConflict = false, ...rest } = input;
    return describeWhyLeveledSettingCounts({
        counts: { status: 'available', source, value: null, groupConflict, lock: lock ? { organization: lock } : null } as Input['counts'],
        names, value: '5 minutes', sources: [], ...rest,
    });
};

it.each([
    ['how long Happier waits without your choice', why('member', { waitsWithout: '10 minutes' }), t('leveledSettings.why.mineWithout', { value: '10 minutes' })],
    ['nothing about waiting when somebody else chose something', why('member'), t('leveledSettings.why.mine')],
    ['that your choice comes before the Team', why('member', { sources: ['team'], waitsWithout: null }), t('leveledSettings.why.mineBeforeTeam', { name: 'Little Kiln' })],
    ['that the others keep the project’s', why('personal-project', { sources: ['project'] }), t('leveledSettings.why.mineOnlyInProject', { project: 'shop' })],
    ['that the others keep their own', why('personal-project'), t('leveledSettings.why.mineOnlyIn', { project: 'shop' })],
    ['that the project’s number goes before yours', why('project', { sources: ['member'] }), t('leveledSettings.why.projectBeforeMineValue', { project: 'shop', value: '5 minutes' })],
    ['that the project’s choice goes before yours', why('project', { sources: ['member'], value: 'Never' }), t('leveledSettings.why.projectBeforeMine', { project: 'shop' })],
    ['that the project goes before the rest', why('project', { sources: ['default'] }), t('leveledSettings.why.projectBeforeRestValue', { project: 'shop', value: '5 minutes' })],
    ['that your choice waits while the Team fixed it', why('team', { lock: 'Little Kiln', sources: ['member'] }), t('leveledSettings.why.fixedMineWaits', { name: 'Little Kiln' })],
    ['that the company goes before the Team', why('policy', { lock: 'Clay House', sources: ['team', 'member'] }), t('leveledSettings.why.fixedByCompanyTeam', { name: 'Clay House', team: 'Little Kiln' })],
    ['that neither Group counts until you choose', why('default', { groupConflict: true, apart: 2 }), t('leveledSettings.why.groupsUntilYouHappier', { count: 2 })],
    ['that your choice settles what the Groups want', why('member', { groupConflict: true, apart: 3 }), t('leveledSettings.why.groupsYours', { count: 3 })],
    ['that this one start was chosen', why('request', { sources: ['preset', 'member'] }), t('leveledSettings.why.request')],
    ['that the Bot has it wherever it works', why('bot', { sources: ['project'] }), t('leveledSettings.why.bot')],
    ['that the Preset brings it', why('preset', { value: '30 minutes' }), t('leveledSettings.why.startWithValue', { name: 'Review', value: '30 minutes' })],
    ['what the project does without the Preset', why('preset', { value: '30 minutes', sources: ['project'], projectWaits: '5 minutes' }),
        `${t('leveledSettings.why.startWithValue', { name: 'Review', value: '30 minutes' })} ${t('leveledSettings.why.projectWithout', { project: 'shop', value: '5 minutes' })}`],
    ['that the Preset brought it when it started', why('preset', { value: 'Never', started: true }), t('leveledSettings.why.startedWith', { name: 'Review' })],
    ['that your Group suggests it', why('group'), t('leveledSettings.why.group')],
])('says %s', (_case, said, expected) => {
    expect(said).toBe(expected);
});

it('says whose choice couldn’t be read, and what counts for the review instead', () => {
    expect(describeUnreadLeveledSettingChoice('team', names)).toBe('Couldn’t read Little Kiln’s choice.');
    expect(describeUnreadLeveledSettingChoice('personal-project', names)).toBe('Couldn’t read your choice.');
    // A place without a known name is never called by its kind.
    expect(describeUnreadLeveledSettingChoice('team', {})).toBe('Couldn’t read what was chosen for this.');
    expect(describeUnreadReviewRounds()).toBe('Couldn’t read what was chosen for this. Up to three rounds count for this review.');
});

it('says that a review waits for a fixed number it can’t read, and what helps', () => {
    const issue = { source: 'team', lock: { organization: 'Little Kiln' }, groupConflict: false } as const;
    const waits = 'Little Kiln fixed how many rounds count, but this can’t be read here. The review waits for it.';
    expect(describeUnreadFixedReviewRounds({ ...issue, status: 'repair_required' })).toBe(`${waits} Update this app, then try again.`);
    expect(describeUnreadFixedReviewRounds({ ...issue, status: 'unavailable', failure: { ok: false, errorCode: 'home_unreachable', error: 'home_unreachable' } }))
        .toBe(`${waits} Try again when the Home can be reached.`);
});

it('offers None for rounds of repair, and still says a saved "no limit" as what it is', () => {
    expect(FIX_ROUNDS_OPTIONS.map(({ value }) => [fixRoundsWords.field(value), fixRoundsWords.short(value)])).toEqual([
        ['None, ask me first', 'None'], ['One round', 'One'], ['Up to three rounds', 'Up to three'], ['Up to five rounds', 'Up to five']]);
    expect(fixRoundsWords.field({ maxRounds: null })).toBe('No limit');
});
