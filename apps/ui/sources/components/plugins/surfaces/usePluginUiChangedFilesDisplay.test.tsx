import * as React from 'react';
import { act } from 'react';
import { expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock({ translate: key => key }));

// The account settings are the storage boundary.
const settings = vi.hoisted(() => ({ values: { scmChangedFilesLayout: 'list' } as Record<string, unknown> }));
vi.mock('@/sync/domains/state/storage', async () => {
    const { createStorageModuleStub, createUseSettingMutableMockFromReader } = await import('@/dev/testkit/mocks/storage');
    return createStorageModuleStub({
        useSettingMutable: createUseSettingMutableMockFromReader((key) => [
            settings.values[key], (next: unknown) => { settings.values[key] = next; },
        ] as const),
    });
});

it('draws a plugin\'s changed files by the same choice and folders as a session\'s', async () => {
    const { usePluginUiChangedFilesDisplay } = await import('./usePluginUiChangedFilesDisplay');
    let display!: ReturnType<typeof usePluginUiChangedFilesDisplay>;
    function Host() {
        display = usePluginUiChangedFilesDisplay();
        return <>{display.layoutSwitch}</>;
    }
    const screen = await renderScreen(<Host />);
    expect(display.layout).toBe('list');
    await act(async () => { screen.pressByTestId('plugin-changed-files-layout:tree'); });
    await screen.update(<Host />);
    expect(display.layout).toBe('tree');

    const files = ['apps/ui/a.ts', 'apps/ui/b.ts', 'README.md'].map(fullPath => ({ fullPath }));
    const rows = (closed: readonly string[]) => display.planTree(files, new Set(closed)).map(row => [row.kind, row.path, row.name, row.depth]);
    expect(rows([])).toEqual([
        ['folder', 'apps/ui', 'apps/ui', 0], ['file', 'apps/ui/a.ts', 'a.ts', 1], ['file', 'apps/ui/b.ts', 'b.ts', 1],
        ['file', 'README.md', 'README.md', 0],
    ]);
    expect(rows(['apps/ui'])).toEqual([['folder', 'apps/ui', 'apps/ui', 0], ['file', 'README.md', 'README.md', 0]]);
});
