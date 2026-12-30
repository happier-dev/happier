import * as React from 'react';
import { afterEach, expect, it } from 'vitest';
import type { LeveledSettingChoicesV1 } from '@happier-dev/protocol/teams/leveledSettingsV1';

import { renderScreen, standardCleanup } from '@/dev/testkit';

import { describeWorkQuietHelper, WorkQuietHelperOption } from './WorkLeveledSettings';

const id = 'coordinationHelperQuietReport';

afterEach(() => { standardCleanup(); });

type ChipNode = Readonly<{ props: Readonly<{
    changed: boolean; selectedOptionId: string | null; onSelect: (id: string) => void; unselectedLabel: string;
    options: readonly Readonly<{ id: string; label: string; chipLabel: string }>[]; reset: Readonly<{ label: string; onReset: () => void }>;
}> }>;

async function renderStep(initial: LeveledSettingChoicesV1 | undefined, inherited?: LeveledSettingChoicesV1) {
    const saved: { current: LeveledSettingChoicesV1 | undefined } = { current: initial };
    function Harness() {
        const [settings, setSettings] = React.useState(initial);
        saved.current = settings;
        return <WorkQuietHelperOption presentation="chips" settings={settings} inherited={inherited} onChange={setSettings}
            resetLabel="Use workflow's" testID="quiet" />;
    }
    const screen = await renderScreen(<Harness />);
    const chip = () => screen.tree.root.findAll(node => node.props?.controlId === id)[0] as unknown as ChipNode;
    const shown = () => screen.findByTestId('quiet')?.props.accessibilityLabel as string;
    return { screen, saved, chip, shown };
}

it('shows the workflow’s choice until the step makes its own, and goes back to it', async () => {
    const { act } = await import('react-test-renderer');
    const { chip, saved, shown } = await renderStep(undefined, { [id]: { afterMinutes: 30 } });
    expect(chip().props).toMatchObject({ changed: false, selectedOptionId: '30' });
    expect(shown()).toContain('Tell the lead after 30 min');

    await act(async () => { chip().props.onSelect('never'); });
    expect(saved.current).toEqual({ [id]: { afterMinutes: null } });
    expect(chip().props).toMatchObject({ changed: true, selectedOptionId: 'never' });

    await act(async () => { chip().props.reset.onReset(); });
    // Nothing of its own is left, so the step is as it was before.
    expect(saved.current).toBeUndefined();
    expect(chip().props).toMatchObject({ changed: false, selectedOptionId: '30' });
});

it('keeps a neighbour’s choice and a number that isn’t in the list', async () => {
    const { act } = await import('react-test-renderer');
    const newer = { somethingFromANewerHappier: { on: true } };
    const { chip, saved } = await renderStep({ ...newer, [id]: { afterMinutes: 7 } });
    expect(chip().props).toMatchObject({ changed: true, selectedOptionId: '7' });
    expect(chip().props.options.map(option => option.id)).toContain('7');

    await act(async () => { chip().props.reset.onReset(); });
    expect(saved.current).toEqual(newer);
});

it('says it can’t read a choice from a newer Happier and still offers the way back', async () => {
    const { chip, shown } = await renderStep({ [id]: { afterMinutes: 'soon' } }, { [id]: { afterMinutes: 30 } });
    expect(chip().props).toMatchObject({ changed: true, selectedOptionId: null });
    expect(shown()).toContain('Can’t be read here');
    expect(describeWorkQuietHelper({ [id]: { afterMinutes: 'soon' } })).toBeNull();
});
