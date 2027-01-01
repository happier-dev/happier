import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { LeveledSettingValueV1 } from '@happier-dev/protocol/teams/leveledSettingsV1';
import { resolveLeveledSettingV1, type LeveledSettingDecisionV1 } from '@happier-dev/protocol/teams/managedDefaults';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import type { LeveledSettingState } from '@/hooks/settings/useLeveledSetting';

import { t } from '@/text';

import { HELPER_QUIET_REPORT_OPTIONS, helperQuietReportWords, type HelperQuietReportChoice } from './helperQuietReportWords';
import { LeveledSettingPlacesContext, type LeveledSettingPlaces } from './leveledSettingPlaces';
import { LeveledSettingRow } from './LeveledSettingRow';

const id = 'coordinationHelperQuietReport';
type State = LeveledSettingState<LeveledSettingValueV1<typeof id>>;
type Source = State['candidates'][number]['source'];
type Counts = LeveledSettingDecisionV1<HelperQuietReportChoice>;

afterEach(() => { standardCleanup(); });

const shipped = resolveLeveledSettingV1({ id });
const after = (afterMinutes: number | null) => ({ afterMinutes });
const chose = (source: Source, afterMinutes: number | null) => ({ source, names: {}, value: after(afterMinutes) });

/** A row whose places chose the given values; the first one counts unless `counts` says otherwise. */
async function renderRow(candidates: State['candidates'], options: Readonly<{ counts?: Partial<Counts>; next?: Counts; places?: LeveledSettingPlaces; canEdit?: boolean; own?: State['own']; shared?: boolean }> = {}) {
    const first = candidates[0];
    const counts = { status: 'available', source: first?.source ?? 'default', value: first && 'value' in first ? first.value : after(10),
        lock: null, groupConflict: false, ...options.counts } as Counts;
    const setFixed = async () => {};
    const screen = await renderScreen(<LeveledSettingPlacesContext.Provider value={options.places ?? {}}>
        <LeveledSettingRow<LeveledSettingValueV1<typeof id>> testID="row" title="Quiet helper" subtitle="Helper" options={HELPER_QUIET_REPORT_OPTIONS} words={helperQuietReportWords} shared={options.shared}
            state={{ status: 'ready', own: options.own ?? { state: 'unset' }, counts, next: options.next ?? shipped, candidates: [...candidates, chose('default', 10)],
                names: { projectName: 'shop', teamName: 'Little Kiln' }, lock: counts.lock, canEdit: options.canEdit ?? true, binding: options.shared ? { fixed: true, setFixed } : null,
                saving: false, failure: null, choose: async () => {}, reset: async () => {}, retry: async () => {} }} />
    </LeveledSettingPlacesContext.Provider>);
    return screen;
}

type Screen = Awaited<ReturnType<typeof renderRow>>;
async function openWhy(screen: Screen) {
    await screen.pressByTestIdAsync('row.source');
    // The sheets lie down once their width is known.
    const sheets = screen.findByTestId('row.sheets');
    await act(async () => { sheets?.props.onLayout?.({ nativeEvent: { layout: { width: 664, height: 150, x: 0, y: 0 } } }); });
}
const SHEETS = ['personal-project', 'project', 'member', 'group', 'group-0', 'group-1', 'team', 'default'];
const lying = (screen: Screen) => SHEETS.filter(key => screen.findByTestId(`row.sheets.${key}`) !== null);

describe('the way to where the value that counts can be changed', () => {
    it('opens the shared part for a person who may change it', async () => {
        const openShared = vi.fn();
        const screen = await renderRow([chose('project', 5), chose('member', 20)], { places: { openShared } });
        await openWhy(screen);
        expect(screen.findByTestId('row.useMine')).toBeTruthy();
        await screen.pressByTestIdAsync('row.openShared');
        expect(openShared).toHaveBeenCalledOnce();
    });

    it('offers nothing to a person who may not, or where their own value counts', async () => {
        const member = await renderRow([chose('project', 5), chose('member', 20)]);
        await openWhy(member);
        expect(member.findByTestId('row.openShared')).toBeNull();
        await member.unmount();

        const mine = await renderRow([chose('personal-project', 5), chose('project', 20)], { places: { openShared: () => {} }, own: { state: 'chosen', value: after(5) } });
        await openWhy(mine);
        expect(mine.findByTestId('row.back')).toBeTruthy();
        expect(mine.findByTestId('row.openShared')).toBeNull();
    });

    it('opens the Team’s page when the Team fixed the value', async () => {
        const openTeam = vi.fn();
        const fixed = { counts: { lock: { organization: 'Little Kiln' } }, canEdit: false };
        const screen = await renderRow([chose('team', 15), chose('member', 20)], { ...fixed, places: { openTeam } });
        await openWhy(screen);
        await screen.pressByTestIdAsync('row.openTeam');
        expect(openTeam).toHaveBeenCalledOnce();
        expect(screen.findByTestId('row.useMine')).toBeNull();
        await screen.unmount();

        const member = await renderRow([chose('team', 15), chose('member', 20)], fixed);
        await openWhy(member);
        expect(member.findByTestId('row.openTeam')).toBeNull();
    });
});

describe('the sheets', () => {
    it('shows the same choice of yours once', async () => {
        const screen = await renderRow([chose('personal-project', 5), chose('member', 5)]);
        await openWhy(screen);
        expect(lying(screen)).toEqual(['member', 'default']);
        await screen.unmount();

        const two = await renderRow([chose('personal-project', 5), chose('member', 20)]);
        await openWhy(two);
        expect(lying(two)).toEqual(['personal-project', 'member', 'default']);
    });

    it('sets Groups that disagree aside and shows Groups that agree once', async () => {
        const apart = await renderRow([chose('group', 5), chose('group', 20)], { counts: { source: 'default', value: after(10), groupConflict: true } });
        await openWhy(apart);
        expect(lying(apart)).toEqual(['group-0', 'group-1', 'default']);
        await apart.unmount();

        const agreed = await renderRow([chose('member', 5), chose('group', 20), chose('group', 20)]);
        await openWhy(agreed);
        expect(lying(agreed)).toEqual(['member', 'group', 'default']);
    });
});

describe('a Preset in front', () => {
    it('opens the Preset for a person who may change it', async () => {
        const openPreset = vi.fn();
        const screen = await renderRow([chose('preset', 30), chose('project', 5), chose('member', 20)], { places: { openPreset } });
        await openWhy(screen);
        expect(screen.findByTestId('row.useMine')).toBeTruthy();
        await screen.pressByTestIdAsync('row.openPreset');
        expect(openPreset).toHaveBeenCalledOnce();
        await screen.unmount();

        const shared = await renderRow([chose('preset', 30), chose('member', 20)]);
        await openWhy(shared);
        expect(shared.findByTestId('row.openPreset')).toBeNull();
    });
});

it('gives a value nobody can change here no button to press', async () => {
    const screen = await renderRow([chose('team', 15)], { shared: true, canEdit: false, own: { state: 'chosen', value: after(15) } });
    expect(screen.findByTestId('row')?.props.onPress).toBeUndefined();
    expect(screen.findByTestId('row.binding')?.props.onPress).toBeUndefined();
});

describe('a Group on its sheet', () => {
    const group = (groupName: string | undefined, afterMinutes: number) => ({ source: 'group' as const, names: { groupName }, value: after(afterMinutes) });
    const place = (screen: Screen, key: string) => screen.findByTestId(`row.sheets.${key}`)?.props.accessibilityLabel;

    it('carries its own name, on the line too', async () => {
        const screen = await renderRow([group('Design', 5), chose('team', 15)]);
        expect(screen.getTextContent()).toContain('Design');
        await openWhy(screen);
        expect(place(screen, 'group')).toContain('Design');
    });

    it('carries each its own while they disagree, and is a Group where the name isn’t known', async () => {
        const screen = await renderRow([group('Design', 5), group(undefined, 30), chose('team', 15)], { counts: { status: 'available', source: 'team', value: after(15), groupConflict: true } });
        await openWhy(screen);
        expect(place(screen, 'group-0')).toContain('Design');
        expect(place(screen, 'group-1')).toContain(t('leveledSettings.place.group'));
        expect(place(screen, 'group-1')).not.toContain('Design');
    });
});

it('claims no lower value while the level that comes first can’t be read', async () => {
    const screen = await renderRow([{ source: 'project', names: {}, unreadable: true }, chose('member', 20)], {
        counts: { status: 'unavailable', value: undefined, failure: { ok: false, errorCode: 'network_error', error: 'offline' } } });
    expect(screen.findByTestId('row')?.props.accessibilityLabel).toContain('Can’t be read here');
    expect(screen.getTextContent()).not.toContain('20');
    await openWhy(screen);
    expect(lying(screen)).toEqual(['project', 'member', 'default']);
    expect(screen.findByTestId('row.sheets.project')?.props.accessibilityLabel).toContain('Can’t be read here');
    // It says what went wrong; only a choice this app doesn't understand asks for an update.
    expect(screen.getTextContent()).toContain(t('server.homes.unavailableDescription'));
    expect(screen.getTextContent()).not.toContain(t('leveledSettings.why.unreadable'));
});

it('says one minute as one', async () => {
    const one = await renderRow([chose('project', 1), chose('member', 20)]);
    await openWhy(one);
    expect(one.getTextContent()).toContain('so its 1 minute counts.');
    await one.unmount();

    const more = await renderRow([chose('project', 10), chose('member', 20)]);
    await openWhy(more);
    expect(more.getTextContent()).toContain('so its 10 minutes count.');
});
