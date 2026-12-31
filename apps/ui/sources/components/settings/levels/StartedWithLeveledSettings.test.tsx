import * as React from 'react';
import { afterEach, expect, it } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { t } from '@/text';

import { StartedWithLeveledSettings } from './StartedWithLeveledSettings';

const id = 'coordinationHelperQuietReport';
const row = `started-${id}`;

afterEach(() => { standardCleanup(); });

it('shows what counted at the start and whose it was, with nothing to change', async () => {
    const screen = await renderScreen(<StartedWithLeveledSettings testID="started" names={{ presetName: 'Review' }}
        settings={{ [id]: { value: { afterMinutes: 30 }, source: 'preset' } }} />);
    expect(screen.getTextContent()).toContain(t('leveledSettings.source.from', { name: 'Review' }));
    expect(screen.findByTestId(row)?.props.onPress).toBeUndefined();
    await screen.pressByTestIdAsync(`${row}.source`);
    expect(screen.getTextContent()).toContain(t('leveledSettings.why.startedWithValue', { name: 'Review', value: t('leveledSettings.quiet.minutes', { count: 30 }) }));
    for (const action of ['back', 'useMine', 'chooseMine', 'openPreset']) expect(screen.findByTestId(`${row}.${action}`), action).toBeNull();
});

it('names who had fixed the value at that start', async () => {
    const screen = await renderScreen(<StartedWithLeveledSettings testID="started" names={{ organization: 'Clay House' }}
        settings={{ [id]: { value: { afterMinutes: 10 }, source: 'policy', fixed: true } }} />);
    expect(screen.getTextContent()).toContain(t('leveledSettings.source.fixedBy', { name: 'Clay House' }));
});

it('leaves out a value this App cannot read', async () => {
    const screen = await renderScreen(<StartedWithLeveledSettings testID="started" names={{}}
        settings={{ [id]: { value: { afterMinutes: 'soon' }, source: 'member' } }} />);
    expect(screen.getTextContent()).toBe('');
});

it('stands nowhere while the Session kept nothing', async () => {
    const screen = await renderScreen(<StartedWithLeveledSettings testID="started" names={{}} settings={{}} />);
    expect(screen.getTextContent()).toBe('');
});
