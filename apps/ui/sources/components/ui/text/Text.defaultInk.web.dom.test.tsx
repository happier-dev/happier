/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';

// The dark theme's inks. react-native-web's own ink for a text that starts a run is black, whatever the theme.
const ink = vi.hoisted(() => ({ primary: 'rgb(250, 250, 250)', secondary: 'rgb(161, 161, 161)' }));
vi.mock('react-native', async () => vi.importActual('react-native-web'));
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles'))
    .createUnistylesMock({ theme: { colors: { text: { primary: ink.primary, secondary: ink.secondary } } } }));

const { Text } = await import('./Text');

// Found in the trigger dialog at 390 dark: "Run this workflow" drew black on near-black (VISUAL-CHECK 12-15).
it('draws a text that names no ink in the theme primary, while a run inside another text keeps that text\'s ink', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    try {
        await act(async () => root.render(<>
            <Text testID="plain" variant="body">Run this workflow</Text>
            <Text testID="quiet" variant="meta" style={{ color: ink.secondary }}>
                Started by <Text testID="run" variant="meta" emphasis="semiBold">Ana</Text>
            </Text>
        </>));
        const element = (testId: string) => container.querySelector<HTMLElement>(`[data-testid="${testId}"]`)!;
        expect(getComputedStyle(element('plain')).color).toBe(ink.primary);
        expect(getComputedStyle(element('quiet')).color).toBe(ink.secondary);
        // A nested run sets no ink of its own, so it reads in the ink of the text around it.
        expect(element('run').style.color).toBe('');
    } finally {
        await act(async () => root.unmount());
        container.remove();
    }
});
