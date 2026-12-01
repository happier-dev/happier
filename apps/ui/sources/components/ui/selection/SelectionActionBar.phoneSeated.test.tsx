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

function Transcript(props: Readonly<{ selecting: boolean; placement?: 'inline' | 'seated' }>) {
    return (
        <>
            {/* The transcript seats its bar itself above the composer on a wide pane; on a phone it takes the tab bar's slot. */}
            <SelectionActionBar listType={SELECTION_BAR_LIST_TYPES.transcript} placement={props.placement ?? 'seated'} visible={props.selecting}
                label="2 messages selected" count={2} actions={[]} dismiss={{ label: 'Clear', onPress: () => {} }} />
            <TabBarProbe />
        </>
    );
}

describe('SelectionActionBar seated on a phone', () => {
    it('takes the tab bar\'s slot while it shows and hands it back when the selection ends', async () => {
        const screen = await renderScreen(<Transcript selecting />);
        expect(folds).toBe(true);

        await screen.update(<Transcript selecting={false} />);
        expect(folds).toBe(false);
    });

    it('leaves the tab bar alone for an inline bar, whose surface keeps its own phone seat (code selection)', async () => {
        await renderScreen(<Transcript selecting placement="inline" />);
        expect(folds).toBe(false);
    });
});
