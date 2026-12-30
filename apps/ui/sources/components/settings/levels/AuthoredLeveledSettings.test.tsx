import * as React from 'react';
import { afterEach, expect, it } from 'vitest';
import type { LeveledSettingChoicesV1 } from '@happier-dev/protocol/teams/leveledSettingsV1';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { chooseDropdownMenuItem } from '@/dev/testkit/harness/dropdownMenuHarness';

import { AuthoredLeveledSettings } from './AuthoredLeveledSettings';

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

    await chooseDropdownMenuItem(screen, `more-${id}`, 'back');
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
