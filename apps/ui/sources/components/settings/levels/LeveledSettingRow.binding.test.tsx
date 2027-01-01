import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import type { LeveledSettingValueV1 } from '@happier-dev/protocol/teams/leveledSettingsV1';
import { resolveLeveledSettingV1 } from '@happier-dev/protocol/teams/managedDefaults';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import type { LeveledSettingState } from '@/hooks/settings/useLeveledSetting';

import { HELPER_QUIET_REPORT_OPTIONS, helperQuietReportWords } from './helperQuietReportWords';
import { LeveledSettingRow } from './LeveledSettingRow';

const id = 'coordinationHelperQuietReport';
type State = LeveledSettingState<LeveledSettingValueV1<typeof id>>;

afterEach(() => { standardCleanup(); });

async function renderTeamRow(state: Pick<State, 'own' | 'binding' | 'canEdit'>, counts: State['counts'] = resolveLeveledSettingV1({ id })) {
    return renderScreen(<LeveledSettingRow<LeveledSettingValueV1<typeof id>> testID="row" title="Quiet helper" subtitle="Helper" shared
        options={HELPER_QUIET_REPORT_OPTIONS} words={helperQuietReportWords}
        state={{ status: 'ready', counts, next: counts, candidates: [], names: { teamName: counts.lock?.organization }, lock: counts.lock, saving: false, failure: null,
            choose: async () => {}, reset: async () => {}, retry: async () => {}, ...state }} />);
}

/** The binding menu sits inside the value's own menu, so it is found by the lines it offers. */
function bindingMenu(screen: Awaited<ReturnType<typeof renderTeamRow>>) {
    const menu = screen.tree.root.findAll(node => typeof node.props?.onSelect === 'function' && Array.isArray(node.props?.items)
        && node.props.items.map((item: { id: string }) => item.id).join() === 'members,fixed')[0];
    if (!menu) throw new Error('The Team row owes the menu that fixes its value');
    return menu;
}

async function chooseBinding(screen: Awaited<ReturnType<typeof renderTeamRow>>, chosen: 'fixed' | 'members') {
    const menu = bindingMenu(screen);
    await act(async () => { menu.props.onSelect(chosen); });
}

it('lets a Team fix its value and free it again', async () => {
    const setFixed = vi.fn(async () => {});
    const own = { state: 'chosen', value: { afterMinutes: 20 } } as const;
    const free = await renderTeamRow({ own, canEdit: true, binding: { fixed: false, setFixed } });
    await chooseBinding(free, 'fixed');
    expect(setFixed).toHaveBeenLastCalledWith(true);
    await free.unmount();

    const fixed = await renderTeamRow({ own, canEdit: true, binding: { fixed: true, setFixed } });
    await chooseBinding(fixed, 'members');
    expect(setFixed).toHaveBeenLastCalledWith(false);
});

it.each([[false, 'members'], [true, 'fixed']] as const)('marks how the value binds now (fixed: %s)', async (fixed, marked) => {
    const screen = await renderTeamRow({ own: { state: 'chosen', value: { afterMinutes: 20 } }, canEdit: true,
        binding: { fixed, setFixed: async () => {} } });
    expect(bindingMenu(screen).props.items.filter((item: { checked?: boolean }) => item.checked).map((item: { id: string }) => item.id)).toEqual([marked]);
});

it('shows a member that the value is fixed without offering a change', async () => {
    const screen = await renderTeamRow({ own: { state: 'chosen', value: { afterMinutes: 20 } }, canEdit: false,
        binding: { fixed: true, setFixed: async () => {} } });
    expect(screen.findByTestId('row.binding')).toBeTruthy();
    expect(screen.findByTestId('row.binding')?.props.onPress).toBeUndefined();
});

it('says nothing about fixing while the Team has set nothing', async () => {
    const screen = await renderTeamRow({ own: { state: 'unset' }, canEdit: true, binding: null });
    expect(screen.findByTestId('row.binding')).toBeNull();
});

it.each([['nothing', { state: 'unset' }], ['another value', { state: 'chosen', value: { afterMinutes: 30 } }]] as const)(
    'says on a Group or Project where %s stands that the Team fixed it', async (_, own) => {
        const counts = resolveLeveledSettingV1({ id, primaryTeamId: 'team', teamName: 'Little Kiln',
            teamDefaults: { team: { fixedSettings: { [id]: { afterMinutes: 20 } } }, groups: {} } });
        const screen = await renderTeamRow({ own, canEdit: false, binding: null }, counts);
        expect(screen.getTextContent()).toContain(helperQuietReportWords.field({ afterMinutes: 20 }));
        expect(screen.findByTestId('row.source')).toBeTruthy();
        expect(screen.findByTestId('row.source')?.props.onPress).toBeUndefined();
    });
