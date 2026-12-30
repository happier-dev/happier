import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import type { LeveledSettingChoicesV1 } from '@happier-dev/protocol/teams/leveledSettingsV1';

import { act, renderScreen, standardCleanup } from '@/dev/testkit';
import { chooseDropdownMenuItem } from '@/dev/testkit/harness/dropdownMenuHarness';

import { t } from '@/text';

import { AuthoredLeveledSettings, type LeveledSettingsOfBot } from './AuthoredLeveledSettings';

const id = 'coordinationHelperQuietReport';

afterEach(() => { standardCleanup(); });

async function renderSettings(initial: LeveledSettingChoicesV1 | undefined) {
    const saved: { current: LeveledSettingChoicesV1 | undefined } = { current: initial };
    function Harness() {
        const [settings, setSettings] = React.useState(initial);
        saved.current = settings;
        return <AuthoredLeveledSettings testID="more" title="More settings" settings={settings} onChange={setSettings} />;
    }
    return { screen: await renderScreen(<Harness />), saved };
}

it('lists a setting once somebody adds it and lets it go again', async () => {
    const { screen, saved } = await renderSettings(undefined);
    expect(screen.findByTestId(`more-${id}`)).toBeNull();

    await chooseDropdownMenuItem(screen, 'more-add', id);
    expect(saved.current).toEqual({ [id]: { afterMinutes: 10 } });
    expect(screen.findByTestId('more-add')).toBeNull();

    await chooseDropdownMenuItem(screen, `more-${id}`, 'never');
    expect(saved.current).toEqual({ [id]: { afterMinutes: null } });

    await screen.pressByTestIdAsync(`more-${id}.takeOut`);
    // An empty map takes the last choice out; leaving the map away would keep it.
    expect(saved.current).toEqual({});
    expect(screen.findByTestId('more-add')).toBeTruthy();
});

it('keeps and names what this app can’t show', async () => {
    const newer = { somethingFromANewerHappier: { on: true } };
    const { screen, saved } = await renderSettings(newer);
    expect(screen.findByTestId('more-others')).toBeTruthy();

    await chooseDropdownMenuItem(screen, 'more-add', id);
    expect(saved.current).toEqual({ ...newer, [id]: { afterMinutes: 10 } });
});

const bot = (write: Partial<LeveledSettingsOfBot['write']> = {}): LeveledSettingsOfBot => ({
    context: { memberDefaults: { settings: { [id]: { afterMinutes: 20 } } }, projectDefaults: { settings: { [id]: { afterMinutes: 5 } } } },
    names: { projectName: 'shop', botName: 'Customer help' },
    write: { id: null, saving: false, failure: null, retry: async () => {}, ...write },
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

it('shows a change of a Bot that wasn’t stored, with the way to try it again', async () => {
    const retry = vi.fn(async () => {});
    const failed = bot({ id, retry, failure: { ok: false, errorCode: 'network_error', error: 'offline' } });
    const screen = await renderScreen(<AuthoredLeveledSettings testID="bot" title="Settings" settings={{ [id]: { afterMinutes: 30 } }} bot={failed} onChange={() => {}} />);
    expect(screen.findByTestId(`bot-${id}.failure`)).toBeTruthy();
});
