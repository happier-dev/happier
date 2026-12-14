import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';
import { pressTestInstanceAsync } from '@/dev/testkit/render/renderScreen';
import { getPreferredLanguage, preloadTranslations, setPreferredLanguageFromSettings } from '@/text';
import { PluginUiPresentationHostProviderInternal } from '../../../../../../packages/plugin-ui/src/presentationHost/context';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());

import { AppPresentationPlatformProvider } from './AppPresentationPlatformProvider';

afterEach(() => { vi.restoreAllMocks(); });

describe('core mounts of the shared Dropdown under the app root', () => {
    it('opens a radio dropdown with only the app root providers above it, as Home widget header inputs do', async () => {
        const { Dropdown } = await import('@happier-dev/plugin-ui/components');
        const options = ['Last 7 days', 'Last 30 days'];

        function HeaderInputChoice() {
            const [open, setOpen] = React.useState(false);
            const [selected, setSelected] = React.useState(0);
            return <Dropdown open={open} onOpenChange={setOpen} trigger={options[selected]} triggerDisclosure
                triggerAccessibilityLabel={`Range: ${options[selected]}`} testID="core-header-choice"
                items={options.map((label, index) => ({ id: String(index), label, kind: 'radio' as const, radioGroupId: 'range' }))}
                radioGroups={[{ id: 'range', accessibilityLabel: 'Range', selectedId: String(selected) }]}
                onSelect={id => { setSelected(Number(id)); setOpen(false); }} />;
        }

        // The tree is the app root's providers and the host's popover renderer; no plugin surface or core scope.
        const screen = await renderScreen(<AppPresentationPlatformProvider>
            <PluginUiPresentationHostProviderInternal host={{
                renderCodeBlock: () => null,
                renderIcon: () => null,
                renderMarkdown: () => null,
                renderPopover: input => input.content({ maxHeight: 240, requestClose: input.onRequestClose }),
            }}>
                <HeaderInputChoice />
            </PluginUiPresentationHostProviderInternal>
        </AppPresentationPlatformProvider>);
        await screen.pressByTestIdAsync('core-header-choice');
        const thirty = screen.findAllByProps({ accessibilityLabel: 'Last 30 days' })
            .find(node => typeof node.props.onPress === 'function');
        expect(thirty, 'the opened menu renders its rows').toBeDefined();
        await pressTestInstanceAsync(thirty, 'Last 30 days row');
        expect(screen.findHostByTestId('core-header-choice')?.props.accessibilityLabel).toBe('Range: Last 30 days');
    });
});

it('speaks the date range and positional SQL controls in the app locale', async () => {
    const { HappierInputField } = await import('@happier-dev/plugin-ui/presentation');
    const { useHappierUiTheme } = await import('@happier-dev/plugin-ui/environment');
    const previous = getPreferredLanguage();
    await preloadTranslations('fr');
    setPreferredLanguageFromSettings('fr');

    function BoardOverrideFields() {
        const theme = useHappierUiTheme();
        return <>
            <HappierInputField field={{ path: 'range', title: 'Période', widget: 'date_range' }}
                value={{ from: Date.UTC(2026, 11, 1), to: Date.UTC(2026, 11, 2) }}
                onChange={() => {}} testID="board-range" theme={theme} />
            <HappierInputField field={{ path: 'parameters', title: 'Paramètres', widget: 'database_values' }}
                value={[{ type: 'text', value: 'sample' }, { type: 'integer', value: '9007199254740993' }]}
                onChange={() => {}} testID="board-parameters" theme={theme} />
        </>;
    }

    try {
        const screen = await renderScreen(<AppPresentationPlatformProvider><BoardOverrideFields /></AppPresentationPlatformProvider>);
        try {
            expect.soft(screen.findByTestId('board-range-from-date-input')?.props.accessibilityLabel).toBe('Date de début');
            expect.soft(screen.findByTestId('board-parameters-2-remove')?.props.accessibilityLabel).toBe('Supprimer le paramètre 2');
        } finally {
            await screen.unmount();
        }
    } finally {
        setPreferredLanguageFromSettings(previous);
    }
});
