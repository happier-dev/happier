import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import type { LeveledSettingChoicesV1 } from '@happier-dev/protocol/teams/leveledSettingsV1';

import { act, renderScreen, standardCleanup } from '@/dev/testkit';
import type { OwnDeclaredSettingChoice } from '@/hooks/settings/useLeveledSetting';
import { t } from '@/text';

import { LeveledSettingPlacesContext, type LeveledSettingPlaces } from './leveledSettingPlaces';
import { LEVELED_SETTING_GROUPS, PRESET_LEVELED_SETTINGS } from './offeredLeveledSettings';
import { LeveledSettingsBeforeStart, leveledSettingsSetForStart, type LeveledSettingsOfStart } from './LeveledSettingsBeforeStart';
// Last: on its own it would load the words of the settings before they exist (an import circle).
import { createDeclaredLeveledSettingsFixture } from '@/dev/testkit/fixtures/declaredLeveledSettingFixtures';

const id = 'coordinationHelperQuietReport';
const line = `before-start.${id}`;
const quiet = (afterMinutes: number | null): LeveledSettingChoicesV1 => ({ [id]: { afterMinutes } });

afterEach(() => { standardCleanup(); });

const mine: LeveledSettingsOfStart['context'] = { memberDefaults: { settings: quiet(20) } };
const review: Pick<LeveledSettingsOfStart, 'setup' | 'names'> = { setup: [{ source: 'preset', settings: quiet(30) }], names: { presetName: 'Review' } };

async function renderStart(start: Partial<LeveledSettingsOfStart>, places: LeveledSettingPlaces = {}, refusal: string | null = null) {
    const chosen: { current: LeveledSettingChoicesV1 | undefined } = { current: undefined };
    function Harness() {
        const [settings, setSettings] = React.useState(start.settings);
        const [all, setAll] = React.useState(false);
        chosen.current = settings;
        return <LeveledSettingPlacesContext.Provider value={places}>
            <LeveledSettingsBeforeStart context={{}} setup={[]} names={{}} {...start} settings={settings} onChange={setSettings}
                all={all} onAllChange={setAll} refusal={refusal} maxHeight={600} />
        </LeveledSettingPlacesContext.Provider>;
    }
    return { screen: await renderScreen(<Harness />), chosen };
}
const counted = (start: Partial<LeveledSettingsOfStart>) =>
    leveledSettingsSetForStart({ context: {}, setup: [], names: {}, settings: undefined, onChange: () => {}, ...start });
const lying = async (screen: Awaited<ReturnType<typeof renderStart>>['screen']) => {
    await act(async () => { screen.findByTestId(`${line}.sheets`)?.props.onLayout?.({ nativeEvent: { layout: { width: 408, height: 134, x: 0, y: 0 } } }); });
    return ['request', 'preset', 'member', 'default'].filter(key => screen.findByTestId(`${line}.sheets.${key}`) !== null);
};

it('says that nobody set anything, and still offers every option', async () => {
    const { screen } = await renderStart({});
    expect(screen.findByTestId('before-start.nobody')).toBeTruthy();
    expect(screen.findByTestId(line)).toBeNull();
    await screen.pressByTestIdAsync('before-start.all');
    expect(screen.findByTestId(line)).toBeTruthy();
    expect(screen.findByTestId(`${line}.from`)).toBeNull();
    await screen.pressByTestIdAsync('before-start.back');
    expect(screen.findByTestId('before-start.nobody')).toBeTruthy();
});

it('says every choice of a start in whole sentences, each in the one group it belongs to', async () => {
    const { screen, chosen } = await renderStart({ involvement: { value: 'imp', onChange: () => {}, onReset: () => {} } });
    await screen.pressByTestIdAsync('before-start.all');
    const said = screen.getTextContent();
    const places = ['How it works', 'Big work · start right away', 'Save as tasks · when it helps', 'Helpers at the same time · no limit', 'Messages from other sessions · collect for 2 minutes',
        'What you hear', 'How much agents ask · only about important things', 'If a helper goes quiet · tell the lead after 10 minutes', 'Check-in · pause after 5 turns without you',
        'When something doesn’t work', 'Rounds of repair · up to three, then ask me', 'If an account reaches its limit · ask me'].map(sentence => said.indexOf(sentence));
    expect(places.every(at => at >= 0), said).toBe(true);
    expect([...places].sort((left, right) => left - right)).toEqual(places);
    expect(LEVELED_SETTING_GROUPS.flatMap(({ settings }) => settings).sort()).toEqual(Object.keys(PRESET_LEVELED_SETTINGS).sort());

    await screen.pressByTestIdAsync('before-start.automaticFixRounds');
    await screen.pressByTestIdAsync('before-start.automaticFixRounds:0');
    await screen.pressByTestIdAsync('before-start.coordinationWorkAtOnce');
    await screen.pressByTestIdAsync('before-start.coordinationWorkAtOnce:4');
    await screen.pressByTestIdAsync('before-start.usageLimitRecoveryPreference');
    await screen.pressByTestIdAsync('before-start.usageLimitRecoveryPreference:switch_then_wait');
    await screen.pressByTestIdAsync('before-start.coordinationAutonomousCheckIn');
    await screen.pressByTestIdAsync('before-start.coordinationAutonomousCheckIn:never');
    await screen.pressByTestIdAsync('before-start.coordinationSaveAsTasks');
    await screen.pressByTestIdAsync('before-start.coordinationSaveAsTasks:only_when_i_ask');
    expect(chosen.current).toEqual({ usageLimitRecoveryPreference: 'switch_then_wait', coordinationWorkAtOnce: { limit: 4 }, automaticFixRounds: { maxRounds: 0 }, coordinationAutonomousCheckIn: { afterTurns: null }, coordinationSaveAsTasks: 'only_when_i_ask' });
    for (const sentence of ['If an account reaches its limit · use another account', 'Helpers at the same time · up to four', 'Rounds of repair · none, ask me first', 'Check-in · never pause', 'Save as tasks · only when I ask']) {
        expect(screen.getTextContent()).toContain(sentence);
    }
});

const level = 'before-start.approvalInvolvement';

it('shows how much agents ask as the composer decides it, and changes it there', async () => {
    const onChange = vi.fn();
    const onReset = vi.fn();
    const asks = (value: NonNullable<LeveledSettingsOfStart['involvement']>['value']) => ({ value, onChange, onReset });
    const withoutControl = await renderStart({});
    await withoutControl.screen.pressByTestIdAsync('before-start.all');
    expect(withoutControl.screen.findByTestId(level)).toBeNull();
    await withoutControl.screen.unmount();

    const chosen = { settings: { approvalInvolvement: 'ask' }, involvement: asks('ask') } satisfies Partial<LeveledSettingsOfStart>;
    expect(counted(chosen)).toEqual(['approvalInvolvement']);
    const { screen } = await renderStart(chosen);
    expect(screen.getTextContent()).toContain('How much agents ask · before anything changes');
    await screen.pressByTestIdAsync(level);
    await screen.pressByTestIdAsync(`${level}:own`);
    expect(onChange).toHaveBeenCalledExactlyOnceWith('own');
    await screen.pressByTestIdAsync(`${level}.back`);
    expect(onReset).toHaveBeenCalledExactlyOnceWith('imp');
    await screen.unmount();

    // A mode set on its own: no level is chosen, and nobody's choice is claimed for it.
    onChange.mockClear();
    const apart = { involvement: asks('own_rules'), context: { memberDefaults: { settings: { approvalInvolvement: 'ask' as const } } } };
    expect(counted(apart)).toEqual([]);
    const own = (await renderStart(apart)).screen;
    await own.pressByTestIdAsync('before-start.all');
    expect(own.getTextContent()).toContain('How much agents ask · own rules');
    expect(own.findByTestId(`${level}.from`)).toBeNull();
    await own.pressByTestIdAsync(level);
    for (const id of ['ask', 'imp', 'own']) expect(own.findByTestId(`${level}:${id}`)?.props.accessibilityState?.checked, id).toBe(false);
    expect(own.findByTestId(`${level}.apart`)).toBeTruthy();
    await own.pressByTestIdAsync(`${level}:imp`);
    expect(onChange).toHaveBeenCalledExactlyOnceWith('imp');
});

it('counts what somebody chose or fixed, and not what Happier ships', () => {
    expect(counted({})).toEqual([]);
    expect(counted({ context: mine })).toEqual([id]);
    expect(counted({ setup: review.setup })).toEqual([id]);
    expect(counted({ context: { policyDefaults: { values: { settings: quiet(10) }, locked: true, organization: 'Clay House' } } })).toEqual([id]);
});

it('keeps a choice made here to this one start, and gives it back', async () => {
    const { screen, chosen } = await renderStart({ context: mine, ...review });
    expect(screen.findByTestId(`${line}.from`)?.props.children).toBe(t('leveledSettings.source.from', { name: 'Review' }));
    expect(screen.findByTestId(`${line}:5`)).toBeNull();

    await screen.pressByTestIdAsync(line);
    expect(await lying(screen)).toEqual(['preset', 'member', 'default']);
    await screen.pressByTestIdAsync(`${line}:5`);
    expect(chosen.current).toEqual(quiet(5));
    expect(screen.findByTestId(`${line}.from`)?.props.children).toBe(t('leveledSettings.place.request'));
    expect(await lying(screen)).toEqual(['request', 'preset', 'member', 'default']);

    await screen.pressByTestIdAsync(`${line}.back`);
    expect(chosen.current).toEqual({});
    expect(screen.findByTestId(`${line}.from`)?.props.children).toBe(t('leveledSettings.source.from', { name: 'Review' }));
});

it('says how long Happier waits without your own choice from elsewhere', async () => {
    const { screen } = await renderStart({ context: mine });
    await screen.pressByTestIdAsync(line);
    expect(screen.getTextContent()).toContain(t('leveledSettings.why.mineWithout', { value: t('leveledSettings.quiet.minutes', { count: 10 }) }));
});

it('opens the Preset only for a person who may change it', async () => {
    const openPreset = vi.fn();
    const own = await renderStart(review, { openPreset });
    await own.screen.pressByTestIdAsync(line);
    await own.screen.pressByTestIdAsync(`${line}.openPreset`);
    expect(openPreset).toHaveBeenCalledOnce();
    await own.screen.unmount();

    const other = await renderStart(review);
    await other.screen.pressByTestIdAsync(line);
    expect(other.screen.findByTestId(`${line}.openPreset`)).toBeNull();
});

it('offers no answers where somebody fixed the value', async () => {
    const { screen } = await renderStart({ context: { ...mine, policyDefaults: { values: { settings: quiet(10) }, locked: true, organization: 'Clay House' } } });
    expect(screen.findByTestId(`${line}.from`)?.props.children).toBe(t('leveledSettings.source.fixedBy', { name: 'Clay House' }));
    await screen.pressByTestIdAsync(line);
    expect(screen.findByTestId(`${line}.why`)).toBeTruthy();
    expect(screen.findByTestId(`${line}:5`)).toBeNull();
    expect(screen.findByTestId(`${line}.useMine`)).toBeNull();
});

it('only gives a choice back when the start cannot take it', async () => {
    const { screen, chosen } = await renderStart({ context: mine, settings: quiet(30) }, {}, t('leveledSettings.start.cloud'));
    expect(screen.findByTestId('before-start.refusal')?.props.children).toContain(t('leveledSettings.start.cloud'));
    expect(screen.findByTestId('before-start.all')).toBeNull();
    await screen.pressByTestIdAsync(line);
    expect(screen.findByTestId(`${line}:5`)).toBeNull();
    await screen.pressByTestIdAsync(`${line}.back`);
    expect(chosen.current).toEqual({});
    expect(screen.findByTestId(`${line}.back`)).toBeNull();
    expect(screen.findByTestId(`${line}.useMine`)).toBeNull();
});

it('opens at the fixed setting a start was refused for, and looks for it again', async () => {
    const big = 'before-start.coordinationBigWork';
    const refusal = (code: string): NonNullable<LeveledSettingsOfStart['refused']>['setting'] => ({ settingId: 'coordinationBigWork', source: 'team',
        organization: 'Little Kiln', failure: { ok: false, errorCode: code, error: code } });
    let settle = () => {};
    const retry = vi.fn(() => new Promise<void>(resolve => { settle = resolve; }));
    // This app reads the Team's choice; the computer that would start couldn't.
    const start: LeveledSettingsOfStart = { settings: undefined, onChange: () => {}, setup: [], names: { teamName: 'Little Kiln' },
        context: { primaryTeamId: 'team', teamName: 'Little Kiln', teamDefaults: { team: { fixedSettings: { coordinationBigWork: 'show_plan_first' } }, groups: {} } } };
    const list = (refused: LeveledSettingsOfStart['refused']) => <LeveledSettingsBeforeStart {...start} refused={refused} all={false} onAllChange={() => {}} maxHeight={600} />;
    const screen = await renderScreen(list({ setting: refusal('network_error'), retry }));

    expect(screen.getTextContent()).toContain('Big work · not known yet');
    expect(screen.findByTestId(`${big}.from`)?.props.children).toBe('Fixed by Little Kiln, but it can’t be read here yet');
    expect(screen.getTextContent()).toContain('Little Kiln fixed this for everybody in the Team. It can’t be read here yet, so a start that needs it waits.');
    expect(screen.findByTestId(`${big}:start_right_away`)).toBeNull();

    await screen.pressByTestIdAsync(`${big}.tryAgain`);
    expect(retry).toHaveBeenCalledOnce();
    // The refusal leaves with the new try, its line waits for the answer.
    await screen.update(list(null));
    expect(screen.getTextContent()).toContain('Looking for it');
    expect(screen.getTextContent()).toContain('Big work · not known yet');
    await act(async () => { settle(); });
    expect(screen.getTextContent()).toContain('Big work · show me the plan first');
    expect(screen.findByTestId(`${big}.tryAgain`)).toBeNull();

    // A value from a newer release needs more than another look.
    await screen.update(list({ setting: refusal('settings_repair_required'), retry }));
    expect(screen.getTextContent()).toContain('Update this app, then try again.');
    await screen.unmount();
});

it('gives what the chosen Agent declares its line, and carries a choice made there with the start', async () => {
    const [summaries, alone] = createDeclaredLeveledSettingsFixture('example.first', ['team'], 'Reviewer');
    const ofAgent = (member?: OwnDeclaredSettingChoice) => [{ owner: summaries!.owner, settings: [summaries!, alone!].map(setting => ({ ...setting, member })) }];
    const ids = (start: Partial<LeveledSettingsOfStart>) => counted(start).map(setting => typeof setting === 'string' ? setting : setting.id);
    const team = { primaryTeamId: 'clay', teamName: 'Clay House', teamDefaults: { team: { fixedSettings: { [summaries!.id]: 'hide' } }, groups: {} } };
    expect(ids({ declared: ofAgent() })).toEqual([]);
    expect(ids({ declared: ofAgent(), context: team })).toEqual([summaries!.id]);
    expect(ids({ context: team })).toEqual([]);
    expect(ids({ declared: ofAgent({ status: 'ready', choices: { [alone!.id]: false } }) })).toEqual([alone!.id]);

    const fixed = (await renderStart({ declared: ofAgent(), context: team })).screen;
    expect(fixed.getTextContent()).toContain('Summaries · hide');
    expect(fixed.getTextContent()).toContain(t('leveledSettings.source.fixedBy', { name: 'Clay House' }));

    const { screen, chosen } = await renderStart({ declared: ofAgent() });
    await screen.pressByTestIdAsync('before-start.all');
    expect(screen.getTextContent()).toContain(t('leveledSettings.owner.agent', { name: 'Reviewer' }));
    await screen.pressByTestIdAsync(`before-start.${summaries!.id}`);
    await screen.pressByTestIdAsync(`before-start.${summaries!.id}:"hide"`);
    expect(chosen.current).toEqual({ [summaries!.id]: 'hide' });
    await screen.pressByTestIdAsync('before-start.back');
    expect(screen.getTextContent()).toContain('Summaries · hide');
});
