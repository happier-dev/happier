import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import type { LeveledSettingChoicesV1 } from '@happier-dev/protocol/teams/leveledSettingsV1';

import { act, renderScreen, standardCleanup } from '@/dev/testkit';
import { chooseDropdownMenuItem, dismissDropdownMenu } from '@/dev/testkit/harness/dropdownMenuHarness';

import { t } from '@/text';

import { DropdownMenu, type DropdownMenuItem } from '@/components/ui/forms/dropdown/DropdownMenu';

import { AuthoredLeveledSettings, type LeveledSettingsOfBot } from './AuthoredLeveledSettings';
// Last: on its own it would load the words of the settings before they exist (an import circle).
import { createDeclaredLeveledSettingsFixture } from '@/dev/testkit/fixtures/declaredLeveledSettingFixtures';

const id = 'coordinationHelperQuietReport';
const collectId = 'sessionMessageCollect';

afterEach(() => { standardCleanup(); });

async function renderSettings(initial: LeveledSettingChoicesV1 | undefined) {
    const saved: { current: LeveledSettingChoicesV1 | undefined } = { current: initial };
    const writes = vi.fn();
    function Harness() {
        const [settings, setSettings] = React.useState(initial);
        saved.current = settings;
        return <AuthoredLeveledSettings testID="more" title="More settings" settings={settings}
            onChange={next => { writes(next); setSettings(next); }} />;
    }
    return { screen: await renderScreen(<Harness />), saved, writes };
}

it('lists a setting once somebody adds it and lets it go again', async () => {
    const { screen, saved } = await renderSettings(undefined);
    expect(screen.findByTestId(`more-${id}`)).toBeNull();

    await chooseDropdownMenuItem(screen, 'more-add', id);
    await chooseDropdownMenuItem(screen, `more-${id}`, '10');
    expect(saved.current).toEqual({ [id]: { afterMinutes: 10 } });

    await chooseDropdownMenuItem(screen, `more-${id}`, 'never');
    expect(saved.current).toEqual({ [id]: { afterMinutes: null } });

    await screen.pressByTestIdAsync(`more-${id}.takeOut`);
    // An empty map takes the last choice out; leaving the map away would keep it.
    expect(saved.current).toEqual({});
    expect(screen.findByTestId('more-add')).toBeTruthy();
});

const menuOf = (screen: Awaited<ReturnType<typeof renderScreen>>, prefix: string) => screen.tree.root.findAllByType(DropdownMenu)
    .find(menu => (menu.props.items as readonly DropdownMenuItem[])[0]?.testID?.startsWith(`${prefix}:`))!;

it('opens the answers of an added setting and stores nothing until one is chosen', async () => {
    const { screen, writes } = await renderSettings(undefined);
    await chooseDropdownMenuItem(screen, 'more-add', id);
    // What counts without this Preset's choice depends on who uses it, so no number is claimed.
    expect(screen.getTextContent()).toContain('Use the default');
    expect(menuOf(screen, `more-${id}`).props).toMatchObject({ open: true, selectedId: null });
    expect(menuOf(screen, 'more-add').props.items.map((item: DropdownMenuItem) => item.id)).not.toContain(id);

    await dismissDropdownMenu(screen, `more-${id}`);
    expect(screen.findByTestId(`more-${id}`)).toBeTruthy();
    await screen.pressByTestIdAsync(`more-${id}.takeOut`);
    expect(screen.findByTestId(`more-${id}`)).toBeNull();

    await chooseDropdownMenuItem(screen, 'more-add', id);
    await dismissDropdownMenu(screen, `more-${id}`);
    await screen.unmount();
    expect(writes).not.toHaveBeenCalled();
    const reopened = await renderSettings(undefined);
    expect(reopened.screen.findByTestId(`more-${id}`)).toBeNull();
});

it('offers to collect messages from other sessions, stores two minutes when they are chosen, and can turn it off', async () => {
    const { screen, saved } = await renderSettings({ [id]: { afterMinutes: 5 } });
    await chooseDropdownMenuItem(screen, 'more-add', collectId);
    expect(saved.current).toEqual({ [id]: { afterMinutes: 5 } });
    await chooseDropdownMenuItem(screen, `more-${collectId}`, '2');
    expect(saved.current).toEqual({ [id]: { afterMinutes: 5 }, [collectId]: { afterMinutes: 2 } });
    expect(screen.getTextContent()).toContain('Collect messages from other sessions');
    expect(screen.getTextContent()).toContain('For 2 minutes');
    // How much agents ask comes right after the quiet helper, and nothing is stored until a level is chosen.
    expect(menuOf(screen, 'more-add').props.items[0]).toMatchObject({ id: 'approvalInvolvement' });
    await chooseDropdownMenuItem(screen, 'more-add', 'approvalInvolvement');
    expect(saved.current).not.toHaveProperty('approvalInvolvement');
    await chooseDropdownMenuItem(screen, 'more-approvalInvolvement', 'ask');
    expect(saved.current).toMatchObject({ approvalInvolvement: 'ask' });
    expect(screen.findByTestId('more-add')).toBeTruthy();

    await chooseDropdownMenuItem(screen, `more-${collectId}`, 'off');
    expect(saved.current).toEqual({ [id]: { afterMinutes: 5 }, [collectId]: { afterMinutes: null }, approvalInvolvement: 'ask' });
});

it.each([
    ['coordinationBigWork', 'show_plan_first', 'show_plan_first'],
    ['coordinationSaveAsTasks', 'always', 'always'],
    ['automaticFixRounds', { maxRounds: 0 }, '0'],
    ['coordinationAutonomousCheckIn', { afterTurns: null }, 'never'],
    ['coordinationWorkAtOnce', { limit: 4 }, '4'],
    ['usageLimitRecoveryPreference', 'wait', 'wait'],
])('offers %s, reopens the saved choice, and resets it', async (id, value, option) => {
    const { screen, saved } = await renderSettings(undefined);
    await chooseDropdownMenuItem(screen, 'more-add', id);
    await chooseDropdownMenuItem(screen, `more-${id}`, option);
    expect(saved.current).toEqual({ [id]: value });
    const reopened = await renderSettings(JSON.parse(JSON.stringify(saved.current)));
    expect(reopened.screen.findByTestId(`more-${id}`)).toBeTruthy();
    await reopened.screen.pressByTestIdAsync(`more-${id}.takeOut`);
    expect(reopened.saved.current).toEqual({});
});

it('doesn’t offer helpers at the same time on a Bot, and still shows a number stored there', async () => {
    const atOnceId = 'coordinationWorkAtOnce';
    const offered = async (props: Partial<React.ComponentProps<typeof AuthoredLeveledSettings>>) => {
        const screen = await renderScreen(<AuthoredLeveledSettings testID="more" title="Settings" settings={{}} onChange={() => {}} {...props} />);
        const menus = screen.tree.root.findAllByType(DropdownMenu).map(menu => menu.props.items as readonly DropdownMenuItem[]);
        const ids = menus.find(items => items[0]?.testID?.startsWith('more-add:'))!.map(item => item.id);
        return { ids, screen };
    };
    const preset = (await offered({})).ids;
    expect(preset).toContain(atOnceId);
    expect(preset).toContain('usageLimitRecoveryPreference');
    // How much a Bot asks is its Session's own record: without that, as for a guest, its settings don't offer it.
    expect(preset).toContain('approvalInvolvement');
    expect((await offered({ bot: bot() })).ids).toEqual(preset.filter(id => id !== atOnceId && id !== 'approvalInvolvement'));
    const involvement = { value: 'imp', write: { saving: false, failure: null, retry: async () => {} }, onChange: () => {} } as const;
    expect((await offered({ bot: { ...bot(), involvement } })).ids).toEqual(preset.filter(id => id !== atOnceId));
    const stored = (await offered({ bot: bot(), settings: { [atOnceId]: { limit: 6 } } })).screen;
    expect(stored.getTextContent(stored.findByTestId(`more-${atOnceId}`)!)).toContain('6');
});

it('sorts what a Preset can add by what it counts for: its Agent, then the whole job when it leads', async () => {
    const screen = await renderScreen(<AuthoredLeveledSettings testID="more" title="Settings" settings={{}} onChange={() => {}} />);
    const menu = menuOf(screen, 'more-add').props;
    expect([...new Set((menu.items as readonly DropdownMenuItem[]).map(item => menu.categoryTitles?.[item.category!]))])
        .toEqual(['For the agent', 'For the whole job, when it leads']);
});

it('sorts what a Bot can add by what it counts for: its Agent, then the whole job', async () => {
    const screen = await renderScreen(<AuthoredLeveledSettings testID="more" title="Settings" settings={{}} onChange={() => {}} bot={{
        ...bot(), involvement: { value: 'imp', write: { saving: false, failure: null, retry: async () => {} }, onChange: () => {} },
    }} />);
    const menu = menuOf(screen, 'more-add').props;
    expect((menu.items as readonly DropdownMenuItem[]).map(item => [menu.categoryTitles?.[item.category!], item.id])).toEqual([
        ['For the agent', 'coordinationHelperQuietReport'], ['For the agent', 'approvalInvolvement'], ['For the agent', collectId],
        ['For the whole job', 'coordinationBigWork'], ['For the whole job', 'coordinationSaveAsTasks'],
        ['For the whole job', 'coordinationAutonomousCheckIn'], ['For the whole job', 'automaticFixRounds'],
        ['For the whole job', 'usageLimitRecoveryPreference'],
    ]);
});

it('shows a number of minutes that isn’t in the list as it is', async () => {
    const { screen } = await renderSettings({ [collectId]: { afterMinutes: 7 } });
    expect(screen.getTextContent()).toContain('For 7 minutes');
});

it('keeps and names what this app can’t show', async () => {
    const newer = { somethingFromANewerHappier: { on: true } };
    const { screen, saved } = await renderSettings(newer);
    expect(screen.findByTestId('more-others')).toBeTruthy();

    await chooseDropdownMenuItem(screen, 'more-add', id);
    expect(screen.findByTestId('more-others')).toBeTruthy();
    await chooseDropdownMenuItem(screen, `more-${id}`, '10');
    expect(saved.current).toEqual({ ...newer, [id]: { afterMinutes: 10 } });
});

it('adds what the Preset’s Agent declares under its name, and keeps what stands there for another Agent', async () => {
    const [summaries] = createDeclaredLeveledSettingsFixture('example.first', ['preset'], 'Reviewer');
    const other = 'example.other/settings/account/work/fields/summaries';
    const saved: { current: LeveledSettingChoicesV1 } = { current: { [other]: 'hide' } };
    function Harness() {
        const [settings, setSettings] = React.useState(saved.current);
        saved.current = settings;
        return <AuthoredLeveledSettings testID="more" title="More settings" settings={settings} onChange={setSettings} declared={{
            owners: [{ owner: summaries!.owner, settings: [summaries!] }], leftovers: [{ id: other, why: 'otherAgent', name: 'Painter' }],
        }} />;
    }
    const screen = await renderScreen(<Harness />);
    const menu = menuOf(screen, 'more-add').props;
    const offered = (menu.items as readonly DropdownMenuItem[]).find(item => item.id === summaries!.id)!;
    expect(offered).toMatchObject({ title: 'Summaries', subtitle: 'What to share in a review' });
    expect(menu.categoryTitles?.[offered.category!]).toBe(t('leveledSettings.owner.agent', { name: 'Reviewer' }));
    await chooseDropdownMenuItem(screen, 'more-add', summaries!.id);
    await chooseDropdownMenuItem(screen, `more-${summaries!.id}`, '"hide"');
    expect(saved.current).toEqual({ [other]: 'hide', [summaries!.id]: 'hide' });
    expect(screen.getTextContent()).toContain(t('leveledSettings.more.otherAgent', { name: 'Painter' }));

    await screen.pressByTestIdAsync(`more-${summaries!.id}.takeOut`);
    expect(saved.current).toEqual({ [other]: 'hide' });
    await screen.pressByTestIdAsync(`more-leftover:${other}.reset`);
    expect(saved.current).toEqual({});
});

const bot = (write: Partial<LeveledSettingsOfBot['write']> = {}): LeveledSettingsOfBot => ({
    context: { memberDefaults: { settings: { [id]: { afterMinutes: 20 } } }, projectDefaults: { settings: { [id]: { afterMinutes: 5 } } } },
    names: { projectName: 'shop', botName: 'Customer help' },
    write: { id: null, saving: false, failure: null, retry: async () => {}, ...write },
    onAdd: () => {},
});

it('says whose value counts for a Bot, and gives the value back to what counts without it', async () => {
    const onChange = vi.fn();
    const screen = await renderScreen(<AuthoredLeveledSettings testID="bot" title="Settings" settings={{ [id]: { afterMinutes: 30 } }} bot={bot()} onChange={onChange} />);
    expect(screen.getTextContent()).toContain(t('leveledSettings.source.bot'));
    await screen.pressByTestIdAsync(`bot-${id}.source`);
    // The sheets lie down once their width is known.
    await act(async () => { screen.findByTestId(`bot-${id}.sheets`)?.props.onLayout?.({ nativeEvent: { layout: { width: 340, height: 150, x: 0, y: 0 } } }); });
    for (const place of ['bot', 'project', 'member', 'default']) expect(screen.findByTestId(`bot-${id}.sheets.${place}`), place).toBeTruthy();
    expect(screen.getTextContent()).toContain(t('leveledSettings.why.bot'));
    await screen.pressByTestIdAsync(`bot-${id}.back`);
    expect(onChange).toHaveBeenCalledExactlyOnceWith({}, id);
});

it('names what counts for a Bot until somebody chooses, and stores that same answer once as its own', async () => {
    const onChange = vi.fn();
    const screen = await renderScreen(<AuthoredLeveledSettings testID="bot" title="Settings" settings={{}} bot={bot()} onChange={onChange} />);
    await chooseDropdownMenuItem(screen, 'bot-add', id);
    expect(screen.getTextContent()).toContain('Use the project’s 5 minutes');
    expect(onChange).not.toHaveBeenCalled();
    await chooseDropdownMenuItem(screen, `bot-${id}`, '5');
    expect(onChange).toHaveBeenCalledExactlyOnceWith({ [id]: { afterMinutes: 5 } }, id);
});

it('shows a change of a Bot that wasn’t stored, with the way to try it again', async () => {
    const retry = vi.fn(async () => {});
    const failed = bot({ id, retry, failure: { ok: false, errorCode: 'network_error', error: 'offline' } });
    const screen = await renderScreen(<AuthoredLeveledSettings testID="bot" title="Settings" settings={{ [id]: { afterMinutes: 30 } }} bot={failed} onChange={() => {}} />);
    expect(screen.findByTestId(`bot-${id}.failure`)).toBeTruthy();
});
