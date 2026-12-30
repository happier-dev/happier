/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.mock('react-native', async () => {
    const { getVitestNodeBuiltin } = await import('@/dev/vitestNodeBuiltins');
    const { createRequire } = getVitestNodeBuiltin<Pick<typeof import('node:module'), 'createRequire'>>('node:module');
    return await vi.importActual(createRequire(import.meta.url).resolve('react-native-web'));
});

const { HappierPictureComparison } = await import('@happier-dev/plugin-ui/presentation');

// The App draws this shared component with no plugin theme around it.
it('shows two pictures in the App, side by side and one over the other', async () => {
    const host = document.body.appendChild(document.createElement('div'));
    const root = createRoot(host);
    const size = { width: 390, height: 844 };
    const pair = (view: 'side' | 'slider') => <HappierPictureComparison testID="pair" view={view} sliderLabel="Compare the design and Built 3"
        before={{ label: 'Design', size, picture: 'data:image/png;base64,AA==' }} after={{ label: 'Built 3', size, picture: 'data:image/png;base64,AB==' }}
        colors={{ text: '#111', secondaryText: '#666', inset: '#eee', edge: '#ddd', mark: '#07f', onMark: '#fff', handle: '#fff', onHandle: '#222' }} />;
    try {
        await act(async () => root.render(pair('side')));
        expect([...host.querySelectorAll('[role=figure]')].map((figure) => figure.getAttribute('aria-label'))).toEqual(['Design', 'Built 3']);
        await act(async () => root.render(pair('slider')));
        expect(host.querySelector('[role=slider]')?.getAttribute('aria-label')).toBe('Compare the design and Built 3');
    } finally {
        await act(async () => root.unmount());
        host.remove();
    }
});
