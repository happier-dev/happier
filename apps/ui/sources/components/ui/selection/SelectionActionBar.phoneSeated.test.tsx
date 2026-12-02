import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock({
    useWindowDimensions: () => ({ width: 390, height: 844, scale: 1, fontScale: 1 }),
}));
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());

const { renderScreen } = await import('@/dev/testkit');
const { SelectionActionBar } = await import('./SelectionActionBar');
const { SELECTION_BAR_LIST_TYPES } = await import('./selectionBarListTypes');
const { usePageBarFoldsChrome } = await import('@/components/navigation/mobile/chrome/pageBarChromeFold');

let folds: boolean | null = null;
function TabBarProbe() {
    folds = usePageBarFoldsChrome();
    return null;
}

function Transcript(props: Readonly<{ selecting: boolean; collapsed?: boolean; placement?: 'inline' | 'seated' }>) {
    return (
        <>
            {/* The transcript seats its bar itself just above the composer; collapsed, a phone's bar takes the tab bar's slot. */}
            <SelectionActionBar listType={SELECTION_BAR_LIST_TYPES.transcript} placement={props.placement ?? 'seated'} visible={props.selecting}
                label="2 messages selected" count={2} actions={[]} dismiss={{ label: 'Clear', onPress: () => {} }}
                collapse={{ collapsed: props.collapsed === true, label: props.collapsed ? 'Show composer' : 'Hide composer',
                    testID: 'composer-toggle', onPress: () => {} }} />
            <TabBarProbe />
        </>
    );
}

describe('SelectionActionBar seated on a phone', () => {
    it('stays above the composer and leaves the tab bar while it shows (owner 12-02)', async () => {
        const screen = await renderScreen(<Transcript selecting />);
        expect(folds).toBe(false);
        const toggle = screen.findAllHostsByTestId('composer-toggle')[0]!;
        expect(toggle.props.accessibilityLabel).toBe('Hide composer');
        expect(toggle.props.accessibilityState).toMatchObject({ expanded: true });
    });

    it('takes the tab bar\'s slot while collapsed and hands it back on expand and when the selection ends', async () => {
        const screen = await renderScreen(<Transcript selecting collapsed />);
        expect(folds).toBe(true);
        expect(screen.findAllHostsByTestId('composer-toggle')[0]!.props.accessibilityState).toMatchObject({ expanded: false });

        await screen.update(<Transcript selecting />);
        expect(folds).toBe(false);

        await screen.update(<Transcript selecting collapsed />);
        expect(folds).toBe(true);
        await screen.update(<Transcript selecting={false} collapsed />);
        expect(folds).toBe(false);
    });

    it('leaves the tab bar alone for an inline bar, whose surface keeps its own phone seat (code selection)', async () => {
        await renderScreen(<Transcript selecting collapsed placement="inline" />);
        expect(folds).toBe(false);
    });
});
