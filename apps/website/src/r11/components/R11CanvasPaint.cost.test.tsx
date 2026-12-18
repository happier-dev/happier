// @vitest-environment jsdom
import { act } from 'react-dom/test-utils';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';

import { setTheme } from '../../islands/themeStore';
import { R11AgentsIsland } from './R11AgentsIsland';
import { R11PageBootIsland } from './R11PageBootIsland';

afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    window.localStorage.clear();
    document.body.replaceChildren();
});

it.each(['features', 'agents'] as const)('paints the %s icon once at mount and once after a theme switch', async (page) => {
    vi.stubGlobal('matchMedia', () => ({ matches: true }));
    // This journey contains no plates. jsdom has no Worker constructor for the plate module to initialize.
    vi.stubGlobal('Worker', class {});
    vi.stubGlobal('Path2D', class {
        addPath() {}
        roundRect() {}
        arc() {}
    });
    const pane = document.createElement('main');
    if (page === 'agents') pane.dataset.r11Agents = '';
    const icon = document.createElement('canvas');
    icon.dataset.dotIcon = 'sessions';
    pane.append(icon);
    document.body.append(pane);

    const painted = vi.fn();
    const context = {
        setTransform() {}, fillRect() {}, fill() {}, beginPath() {}, moveTo() {}, arc() {},
        save() {}, translate() {}, stroke() {}, restore() {},
        createLinearGradient: () => ({ addColorStop() {} }),
        clearRect() { painted(); },
        getImageData(_x: number, _y: number, width: number, height: number) {
            return { width, height, data: new Uint8ClampedArray(width * height * 4).fill(255) };
        },
    };
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
        return { ...context, clearRect: this === icon ? context.clearRect : () => {} } as unknown as CanvasRenderingContext2D;
    });

    const root = createRoot(pane.appendChild(document.createElement('div')));
    try {
        setTheme('dark');
        await act(async () => root.render(page === 'agents' ? <R11AgentsIsland /> : <R11PageBootIsland page="features" />));
        await vi.dynamicImportSettled();
        const initialPaints = painted.mock.calls.length;
        expect.soft(initialPaints).toBe(1);

        await act(async () => setTheme('light'));
        await vi.dynamicImportSettled();
        expect(painted.mock.calls.length - initialPaints).toBe(1);
    } finally { await act(async () => root.unmount()); }
});
