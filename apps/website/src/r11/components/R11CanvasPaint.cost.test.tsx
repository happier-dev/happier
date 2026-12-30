// @vitest-environment jsdom
import { act } from 'react-dom/test-utils';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';

import { setTheme } from '../../islands/themeStore';
import { R11EditorialIsland } from '../editorialHydrate';
import { R11World } from './R11World';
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


it('repaints the sky palette in both directions after mounting the world', async () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true }));
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
    const addColorStop = vi.fn();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
        if (this.id !== 'sky') return null;
        return { clearRect() {}, fillRect() {}, createRadialGradient: () => ({ addColorStop }) } as unknown as CanvasRenderingContext2D;
    });
    const root = createRoot(document.body.appendChild(document.createElement('div')));
    try {
        setTheme('dark');
        await act(async () => root.render(<R11World />));
        await vi.dynamicImportSettled();
        const dark = addColorStop.mock.calls.map(([, color]) => color);
        expect(dark.length).toBeGreaterThan(0);
        addColorStop.mockClear();
        await act(async () => setTheme('light'));
        const light = addColorStop.mock.calls.map(([, color]) => color);
        expect.soft(light.length).toBeGreaterThan(0);
        expect.soft(light).not.toEqual(dark);
        addColorStop.mockClear();
        await act(async () => setTheme('dark'));
        expect(addColorStop.mock.calls.map(([, color]) => color)).toEqual(dark);
    } finally { await act(async () => root.unmount()); }
});

it('leaves editorial section links and modified activations to the browser', async () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true }));
    vi.stubGlobal('Worker', class {});
    const observe = vi.fn();
    vi.stubGlobal('IntersectionObserver', class {
        constructor() { observe(); }
        disconnect() {}
    });
    const main = document.createElement('main');
    main.dataset.r11Feature = 'usage';
    main.innerHTML = '<a class="ed-bn__link" href="#pools">Pools</a><section id="pools"></section>';
    document.body.append(main);
    const link = main.querySelector('a')!;
    main.querySelector('section')!.scrollIntoView = vi.fn();
    const root = createRoot(main.appendChild(document.createElement('div')));
    try {
        await act(async () => root.render(<R11EditorialIsland slug="usage" />));
        await vi.dynamicImportSettled();
        expect(observe).toHaveBeenCalled();
        const activate = (ctrlKey: boolean) => {
            const event = new MouseEvent('click', { bubbles: true, cancelable: true, ctrlKey });
            // Read the browser cancellation state, then stop jsdom navigation.
            document.addEventListener('click', (e) => {
                expect.soft(e.defaultPrevented).toBe(false);
                e.preventDefault();
            }, { once: true });
            link.dispatchEvent(event);
        };
        activate(false);
        activate(true);
    } finally { await act(async () => root.unmount()); }
});
