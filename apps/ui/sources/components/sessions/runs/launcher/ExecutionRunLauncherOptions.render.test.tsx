import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});
vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({ translate: (key: string) => key });
});
const permissionModeOptions = [
    { value: 'read_only', label: 'Read-only', description: 'Some agents can still make edits.' },
    { value: 'default', label: 'Default', description: '' },
];

// Imported once at collection, after the boundary mocks, so module loading is never a test's own time.
const { ExecutionRunLauncherOptions } = await import('./ExecutionRunLauncherOptions');

async function renderOptions(selectedPermissionMode = 'read_only') {
    const onPatch = vi.fn();
    const screen = await renderScreen(React.createElement(ExecutionRunLauncherOptions, {
        actionId: 'subagents.delegate.start',
        profileChoices: [],
        selectedProfileId: '',
        selectedPermissionMode,
        permissionModeOptions,
        fields: [],
        input: {},
        editable: true,
        resolveFieldOptions: () => [],
        onSelectProfile: vi.fn(),
        onPatch,
    }));
    return { screen, onPatch };
}

afterEach(() => standardCleanup());

const checkedRows = (screen: Awaited<ReturnType<typeof renderOptions>>['screen']) => permissionModeOptions.filter(({ value }) =>
    screen.findHostByTestId(`execution-run-launcher-permission-mode:${value}`)?.props.accessibilityState?.checked === true).map(({ value }) => value);

describe('ExecutionRunLauncherOptions', () => {
    it('says each permission\'s limit before it is chosen, on screen and in its name', async () => {
        const { screen, onPatch } = await renderOptions();

        expect(checkedRows(screen)).toEqual(['read_only']);
        expect(screen.getTextContent()).toContain('Some agents can still make edits.');
        expect(screen.findHostByTestId('execution-run-launcher-permission-mode:read_only')?.props.accessibilityLabel)
            .toBe('Read-only, Some agents can still make edits.');
        // Only a person's press writes a permission.
        expect(onPatch).not.toHaveBeenCalled();
        screen.pressByTestId('execution-run-launcher-permission-mode:default');
        expect(onPatch).toHaveBeenCalledWith({ permissionMode: 'default' });
    });

    it.each(['', 'no_tools'])('marks no permission as chosen for a stored value it does not offer (%j)', async (stored) => {
        const { screen, onPatch } = await renderOptions(stored);
        expect(checkedRows(screen)).toEqual([]);
        expect(onPatch).not.toHaveBeenCalled();
    });
});
