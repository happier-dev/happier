/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';

// How far a list is scrolled lives on the browser's own element, so the real web host elements are used.
vi.mock('react-native', () => vi.importActual<typeof import('react-native-web')>('react-native-web'));
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('react-native-reanimated', async () => {
    const mock = (await import('@/dev/testkit/mocks/reanimated')).createReanimatedModuleMock();
    const { View } = await import('react-native');
    return { ...mock, default: { ...mock.default, View }, View };
});

import { LeveledSettingsBeforeStart } from './LeveledSettingsBeforeStart';

it('opens each of its two lists at the top, however far the other one was scrolled', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    function Harness() {
        const [all, setAll] = React.useState(false);
        return <LeveledSettingsBeforeStart context={{}} setup={[]} names={{}} settings={{ coordinationHelperQuietReport: { afterMinutes: 20 } }}
            onChange={() => {}} all={all} onAllChange={setAll} maxHeight={300} />;
    }
    const find = (testID: string) => container.querySelector<HTMLElement>(`[data-testid="${testID}"]`)!;
    /** The element that scrolls the lines around this one. */
    const scroller = () => {
        let element = find('before-start.coordinationHelperQuietReport').parentElement;
        while (element && getComputedStyle(element).overflowY !== 'auto') element = element.parentElement;
        return element!;
    };
    try {
        await act(async () => { root.render(<Harness />); });
        scroller().scrollTop = 40;
        await act(async () => { find('before-start.all').click(); });
        expect(scroller().scrollTop).toBe(0);
        scroller().scrollTop = 240;
        await act(async () => { find('before-start.back').click(); });
        expect(scroller().scrollTop).toBe(0);
    } finally {
        await act(async () => { root.unmount(); });
        container.remove();
    }
});
