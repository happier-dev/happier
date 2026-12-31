import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import type { LeveledSettingChoicesV1 } from '@happier-dev/protocol/teams/leveledSettingsV1';

import { act, renderScreen, standardCleanup } from '@/dev/testkit';
import { t } from '@/text';

import { LeveledSettingPlacesContext, type LeveledSettingPlaces } from './leveledSettingPlaces';
import { LeveledSettingsBeforeStart, leveledSettingsSetForStart, type LeveledSettingsOfStart } from './LeveledSettingsBeforeStart';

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
