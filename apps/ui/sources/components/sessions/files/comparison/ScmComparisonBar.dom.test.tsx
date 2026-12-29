/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';

// Metro chooses this adapter on web; Vitest resolves the extensionless import to the native file.
vi.mock('@/components/ui/forms/Switch', async () => vi.importActual('@/components/ui/forms/Switch.web'));
vi.mock('react-native', async () => vi.importActual<typeof import('react-native-web')>('react-native-web'));
vi.mock('react-native-reanimated', async () => (await import('@/dev/testkit/mocks/reanimated')).createReanimatedWebHostsMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());

import { ScmComparisonHeaderToggle } from './ScmComparisonBar';

it('gives the comparison toggle one keyboard stop and one Space activation', async () => {
    const container = document.body.appendChild(document.createElement('div'));
    const root = createRoot(container);
    const onChange = vi.fn();
    try {
        await act(async () => root.render(<ScmComparisonHeaderToggle testID="hide-viewed"
            icon="path" label="Hide viewed" value={false} onChange={onChange} />));
        const control = container.querySelector<HTMLElement>('[data-testid="hide-viewed"]')!;
        const tabStops = [...container.querySelectorAll<HTMLElement>('[role="switch"]')].filter(node => node.tabIndex >= 0);
        expect(tabStops).toEqual([control]);
        await act(async () => {
            control.focus();
            control.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true }));
            control.dispatchEvent(new KeyboardEvent('keyup', { key: ' ', bubbles: true }));
        });
        expect(onChange.mock.calls).toEqual([[true]]);
    } finally {
        await act(async () => root.unmount());
        container.remove();
    }
});
