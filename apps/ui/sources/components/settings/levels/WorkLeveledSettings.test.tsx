import * as React from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { LeveledSettingChoicesV1 } from '@happier-dev/protocol/teams/leveledSettingsV1';

import { flushHookEffects, renderScreen, standardCleanup } from '@/dev/testkit';

// Native/web portals are a platform boundary; the real menu and row logic stay.
vi.mock('@/components/ui/popover', async (importOriginal) => {
    const { createInlinePopoverModuleMock } = await import('@/dev/testkit/mocks/popover');
    return createInlinePopoverModuleMock(importOriginal, { maxHeight: 640, maxWidth: 360, placement: 'bottom' });
});

import { DropdownMenu, type DropdownMenuItem } from '@/components/ui/forms/dropdown/DropdownMenu';
import { decideWorkSetting, describeOwnWorkSettings, describeWorkSettingDecision, WorkSettingField, WorkSettingOption, WorkSettingOptions } from './WorkLeveledSettings';

const id = 'coordinationHelperQuietReport';
const says = (afterMinutes: number | null): LeveledSettingChoicesV1 => ({ [id]: { afterMinutes } });
/** This person says 10 minutes everywhere. */
const reading = { context: { memberDefaults: { settings: says(10) } }, names: {} };

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { standardCleanup(); vi.useRealTimers(); });

/** The menu opens and answers a frame after the press, so a press here ends once that frame has passed. */
async function press(screen: Awaited<ReturnType<typeof renderScreen>>, testID: string) {
    await screen.pressByTestIdAsync(testID);
    await flushHookEffects({ cycles: 1, advanceTimersMs: 250 });
}

async function renderStep(initial: LeveledSettingChoicesV1 | undefined, workflow?: LeveledSettingChoicesV1) {
    const saved: { current: LeveledSettingChoicesV1 | undefined; writes: number } = { current: initial, writes: 0 };
    function Harness() {
        const [settings, setSettings] = React.useState(initial);
        saved.current = settings;
        return <WorkSettingOption id={id} settings={settings} onChange={(next) => { saved.writes += 1; setSettings(next); }}
            decision={decideWorkSetting(id, { reading, nearer: [{ source: 'step', settings }, { source: 'workflow', settings: workflow }] })}
            resetLabel="Use workflow's" testID="quiet" />;
    }
    const screen = await renderScreen(<Harness />);
    /** Opens the chip's menu and reads its lines: their ids, in order, and the checked one. */
    const open = async () => {
        if (!screen.tree.root.findAllByType(DropdownMenu)[0]!.props.open) await press(screen, 'quiet');
        const menu = screen.tree.root.findAllByType(DropdownMenu)[0]!.props.items as readonly DropdownMenuItem[];
        return { ids: menu.map(item => item.id), first: menu[0]!.title, checked: menu.filter(item => item.checked).map(item => item.id) };
    };
    const choose = async (option: string) => { await open(); await press(screen, `quiet:${option}`); };
    const shown = () => screen.findByTestId('quiet')?.props.accessibilityLabel as string;
    return { saved, open, choose, shown };
}

it('says the number that counts for the step, and its menu begins with the workflow’s', async () => {
    const { choose, open, saved, shown } = await renderStep(undefined);
    expect(shown()).toContain('Tell the lead after 10 min');
    expect(await open()).toEqual({ ids: ['inherited', '5', '10', '15', '20', '30', 'never'], first: "Use workflow's", checked: ['inherited'] });
    // Choosing what already holds changes nothing.
    await choose('inherited');
    expect(saved.writes).toBe(0);
});

it('shows the workflow’s choice until the step makes its own, and goes back to it', async () => {
    const { choose, open, saved, shown } = await renderStep(undefined, says(30));
    expect(shown()).toContain('Tell the lead after 30 min');

    await choose('never');
    expect(saved.current).toEqual(says(null));
    expect(shown()).toContain('Never');
    expect((await open()).checked).toEqual(['never']);

    await choose('inherited');
    // Nothing of its own is left, so the step is as it was before.
    expect(saved.current).toBeUndefined();
    expect(shown()).toContain('Tell the lead after 30 min');
});

it('keeps a neighbour’s choice and a number that isn’t in the list', async () => {
    const newer = { somethingFromANewerHappier: { on: true } };
    const { choose, open, saved } = await renderStep({ ...newer, ...says(7) });
    expect((await open()).checked).toEqual(['7']);
    await choose('inherited');
    expect(saved.current).toEqual(newer);
});

it('says it can’t read a choice from a newer Happier and still offers the way back', async () => {
    const { choose, saved, shown } = await renderStep({ [id]: { afterMinutes: 'soon' } }, says(30));
    expect(shown()).toContain('Can’t be read here');
    await choose('inherited');
    expect(saved.current).toBeUndefined();
    expect(describeOwnWorkSettings({ [id]: { afterMinutes: 'soon' } })).toEqual([]);
});

it('claims no number while a place that could decide it isn’t known', async () => {
    expect(decideWorkSetting(id, { reading: null, nearer: [] })).toEqual({ state: 'unknown' });
    expect(decideWorkSetting(id, { reading: null, nearer: [{ source: 'workflow', settings: says(5) }] })).toMatchObject({ state: 'known', value: { afterMinutes: 5 } });
});

it('names what returns on the workflow’s own line once it chose something', async () => {
    const onChange = vi.fn();
    const decide = (settings?: LeveledSettingChoicesV1) => decideWorkSetting(id, { reading, nearer: [
        { source: 'workflow', settings }, { source: 'preset', settings: says(30) }] });
    const screen = await renderScreen(<WorkSettingField id={id} settings={says(15)} decision={decide(says(15))} next={decide()}
        names={{ presetName: 'Review' }} onChange={onChange} testID="line" />);
    expect(screen.getTextContent()).toContain('After 15 minutes');
    await press(screen, 'line');
    expect(screen.getTextContent()).toContain('Use Review’s 30 minutes');
    await press(screen, 'line:back');
    expect(onChange).toHaveBeenCalledWith(undefined);
});

it('offers no other value where the Team fixed one, and a choice made before can still go', async () => {
    const atOnceId = 'coordinationWorkAtOnce';
    const onChange = vi.fn();
    const own = { [atOnceId]: { limit: 8 } };
    const team = { names: { teamName: 'Little Kiln' }, context: {
        primaryTeamId: 'team-1', teamName: 'Little Kiln', teamDefaults: { team: { fixedSettings: { [atOnceId]: { limit: 4 } } }, groups: {} },
    } } as const;
    const decision = decideWorkSetting(atOnceId, { reading: team, nearer: [{ source: 'workflow', settings: own }] });
    const line = await renderScreen(<WorkSettingField id={atOnceId} settings={own} decision={decision} next={decision} names={team.names} onChange={onChange} testID="line" />);
    expect(line.getTextContent()).toContain('Four');
    expect(line.getTextContent()).toContain('Fixed by Little Kiln');
    expect(line.tree.root.findAllByType(DropdownMenu)).toHaveLength(0);

    const step = await renderScreen(<WorkSettingOption id={atOnceId} settings={own} decision={decision} onChange={onChange} resetLabel="Use workflow's" testID="step" />);
    const menu = step.tree.root.findAllByType(DropdownMenu)[0]!.props.items as readonly DropdownMenuItem[];
    expect(menu.map(item => [item.id, item.subtitle])).toEqual([['fixed', 'Fixed by Little Kiln'], ['inherited', undefined]]);
    await press(step, 'step');
    await press(step, 'step:inherited');
    expect(onChange).toHaveBeenCalledWith(undefined);
});

it('says on a step how many helpers work at the same time, also a number that isn’t in the list', async () => {
    const atOnceId = 'coordinationWorkAtOnce';
    const onChange = vi.fn();
    const settings = { [atOnceId]: { limit: 5 } };
    const screen = await renderScreen(<WorkSettingOptions ids={[atOnceId]} settings={settings} onChange={onChange}
        decide={setting => decideWorkSetting(setting, { reading, nearer: [{ source: 'step', settings }] })} resetLabel="Use workflow's" testIDPrefix="step" />);
    expect(describeOwnWorkSettings(settings)).toEqual(['Helpers at the same time: 5']);
    await press(screen, 'step-work-at-once');
    await press(screen, 'step-work-at-once:none');
    expect(onChange).toHaveBeenLastCalledWith({ [atOnceId]: { limit: null } });
    expect(describeOwnWorkSettings({ [atOnceId]: { limit: null } })).toEqual(['Helpers at the same time: No limit']);
});

it('names the setting itself while no value is known', () => {
    const said = (setting: Parameters<typeof describeWorkSettingDecision>[0]) => describeWorkSettingDecision(setting, { state: 'unknown' });
    expect(said(id)).toBe('Default for quiet helpers');
    expect(said('coordinationWorkAtOnce')).toBe('Helpers at the same time: Default');
    expect(said('coordinationBigWork')).toBe('Big work: Default');
    expect(describeOwnWorkSettings({ usageLimitRecoveryPreference: 'wait' })).toEqual(['Account limit: Wait for the reset']);
    // A value alone ("Always") wouldn't say what it is about.
    expect(describeOwnWorkSettings({ coordinationBigWork: 'start_right_away', coordinationSaveAsTasks: 'always' }))
        .toEqual(['Big work: Start right away', 'Save as tasks: Always']);
});

it('gives each setting its own chip, and changing one leaves the other', async () => {
    const collectId = 'sessionMessageCollect';
    const onChange = vi.fn();
    const settings = { ...says(15), [collectId]: { afterMinutes: 7 } };
    const screen = await renderScreen(<WorkSettingOptions ids={[id, collectId]} settings={settings} onChange={onChange}
        decide={setting => decideWorkSetting(setting, { reading, nearer: [{ source: 'step', settings }] })} resetLabel="Use workflow's" testIDPrefix="step" />);
    // A number that isn't in the list is said as it is.
    expect(screen.findByTestId('step-collect-messages')?.props.accessibilityLabel).toContain('For 7 minutes');
    expect(describeOwnWorkSettings(settings)).toEqual(['Tell the lead after 15 min', 'Collect messages for 7 min']);
    await press(screen, 'step-collect-messages');
    await press(screen, 'step-collect-messages:off');
    expect(onChange).toHaveBeenLastCalledWith({ ...says(15), [collectId]: { afterMinutes: null } });
});

it('claims no lower value while a level above it can’t be read, until the step chooses', async () => {
    const collectId = 'sessionMessageCollect';
    const held = { names: {}, context: { memberDefaults: { settings: { [collectId]: { afterMinutes: 10 } } },
        readFailures: { 'personal-project': { ok: false, errorCode: 'network_error', error: 'offline' } } } } as const;
    const decide = (settings?: LeveledSettingChoicesV1) => decideWorkSetting(collectId, { reading: held, nearer: [{ source: 'step', settings }] });
    // Two settings can be held at once, so each says which one it is.
    expect(describeWorkSettingDecision(collectId, decide())).toBe('Collect messages: Can’t be read here');
    expect(describeWorkSettingDecision(collectId, decide({ [collectId]: { afterMinutes: 5 } }))).toBe('Collect messages for 5 min');
    const screen = await renderScreen(<WorkSettingOption id={collectId} settings={undefined} decision={decide()} onChange={() => {}} resetLabel="Use workflow's" testID="collect" />);
    expect(screen.getTextContent()).toContain('Collect messages: Can’t be read here');
    expect(screen.findByTestId('collect')?.props.accessibilityLabel).toBe('Collect messages: Can’t be read here');
});
