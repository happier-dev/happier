import { expect, it } from 'vitest';

import { buildSettingsSearchRows, indexSettingsSearchPages } from './settingsSearchRows';

it('says where a described page and a described setting live, apart from what they are for', () => {
    const pages = indexSettingsSearchPages([{ id: 'root', title: 'Settings', children: [{ id: 'integrations', title: 'Integrations', children: [
        { id: 'linear', title: 'Linear', subtitle: 'Choose which Linear teams appear.', route: '/settings/linear' },
    ] }] }] as unknown as Parameters<typeof indexSettingsSearchPages>[0]);
    const { pageRows, settingRows } = buildSettingsSearchRows([
        { id: 'linear', route: '/settings/linear', description: 'Choose which Linear teams appear.' },
        { id: 'linear', route: '/settings/linear#teams', description: 'Only these teams.', setting: { anchor: 'linear.teams', title: 'Teams', path: ['Linear'] } },
    ] as unknown as Parameters<typeof buildSettingsSearchRows>[0], pages);
    expect(pageRows).toMatchObject([{ title: 'Linear', subtitle: 'Choose which Linear teams appear.', pathLabel: 'Integrations' }]);
    expect(settingRows).toMatchObject([{ title: 'Teams', subtitle: 'Only these teams.', pathLabel: 'Linear' }]);
});
