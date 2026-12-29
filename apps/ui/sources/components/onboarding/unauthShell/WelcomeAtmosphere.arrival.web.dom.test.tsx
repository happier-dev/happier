/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { glyphFieldDurationS } from '@happier-dev/brand/glyph-scene';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import {
    FirstOpenOwnsWelcomePaint, FirstOpenWelcomeEpoch, FirstOpenWelcomeModelContext, type FirstOpenWelcomePaint,
} from '@/components/onboarding/firstOpen/FirstOpenWelcomeModelContext';
import { installFirstOpenWebGraphics } from '@/components/onboarding/firstOpen/firstOpenWebGraphics.fixture';
import { setReducedMotionPreferenceOverride } from '@/hooks/ui/useReducedMotionPreference';
import { WelcomeAtmosphere } from './WelcomeAtmosphere';

vi.mock('react-native', async () => await vi.importActual('react-native-web'));
// The source barrel re-exports Native under Vitest. Use the same browser adapter Metro selects.
vi.mock('@/components/atmosphere/glyph/GlyphSurface.native', async () =>
    await vi.importActual('@/components/atmosphere/glyph/GlyphSurface.web'));
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});

const pane = { width: 1000, height: 800 };
type Opening = Readonly<{ epoch: number | null; paint: FirstOpenWelcomePaint | null; publish: (() => void) | null }>;
const noOpening: Opening = { epoch: null, paint: null, publish: null };

let now = 1000;
let nextFrame = 1;
const frames = new Map<number, FrameRequestCallback>();
const fieldFrame = vi.fn();
let restoreGraphics = () => {};
let box: HTMLElement;
let root: ReturnType<typeof createRoot>;

function Page(props: Readonly<{ stepId: string; opening?: Opening }>) {
    const host = React.useRef(null);
    const tap = React.useRef(null);
    const { epoch, paint, publish } = props.opening ?? noOpening;
    return (
        <FirstOpenWelcomeEpoch.Provider value={epoch}>
            <FirstOpenOwnsWelcomePaint.Provider value={paint}>
                <FirstOpenWelcomeModelContext.Provider value={publish}>
                    <WelcomeAtmosphere state={props.stepId === 'welcome' ? 'welcome' : 'deep'} stepId={props.stepId}
                        phone={false} host={host} nativeTap={tap} quietColumn={null} />
                </FirstOpenWelcomeModelContext.Provider>
            </FirstOpenOwnsWelcomePaint.Provider>
        </FirstOpenWelcomeEpoch.Provider>
    );
}

async function show(page: React.ReactElement) {
    await act(async () => root.render(page));
    await vi.waitFor(async () => {
        await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
        expect(box.querySelector('canvas[data-glyph-linked=true][data-glyph-first-draw-ms]')).toBeTruthy();
    });
}

/** Runs the page's frames for `seconds` at 10 per second, and says how many of them were asked for. */
async function run(seconds: number) {
    let count = 0;
    for (let step = 0; step < Math.round(seconds * 10); step++) {
        now += 100;
        const due = [...frames.values()];
        frames.clear();
        count += due.length;
        await act(async () => { for (const draw of due) draw(now); });
    }
    return count;
}

beforeEach(() => {
    now = 1000;
    frames.clear();
    fieldFrame.mockClear();
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    vi.stubGlobal('requestAnimationFrame', (draw: FrameRequestCallback) => { frames.set(nextFrame, draw); return nextFrame++; });
    vi.stubGlobal('cancelAnimationFrame', (frame: number) => { frames.delete(frame); });
    // JSDOM has no layout engine: every View reports the pane, as React Native Web measures it.
    vi.stubGlobal('ResizeObserver', class {
        constructor(private readonly report: (entries: Array<{ target: Element }>) => void) {}
        observe(target: Element) { setTimeout(() => this.report([{ target }]), 0); }
        unobserve() {}
        disconnect() {}
    });
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(pane.width);
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(pane.height);
    setReducedMotionPreferenceOverride(false);
    restoreGraphics = installFirstOpenWebGraphics(pane.width, pane.height, fieldFrame);
    box = document.createElement('div');
    document.body.append(box);
    root = createRoot(box);
});

afterEach(async () => {
    await act(async () => root.unmount());
    box.remove();
    restoreGraphics();
    setReducedMotionPreferenceOverride(null);
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

it('drifts through the dots once when Welcome opens, and draws nothing after the calm window', async () => {
    await show(<Page stepId="welcome" />);
    expect(await run(glyphFieldDurationS - 1)).toBeGreaterThan(30);
    await run(1.2);
    const drawn = fieldFrame.mock.calls.length;
    expect(await run(60)).toBe(0);
    expect(fieldFrame).toHaveBeenCalledTimes(drawn);

    // Coming back to the window is no arrival.
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    visibility.mockReturnValue('visible');
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    expect(await run(1)).toBe(0);
});

it('stays still when the page opens on a later step, and with reduced motion', async () => {
    await show(<Page stepId="approve" />);
    expect(await run(1)).toBe(0);
    await act(async () => root.unmount());

    root = createRoot(box);
    setReducedMotionPreferenceOverride(true);
    await show(<Page stepId="welcome" />);
    expect(await run(1)).toBe(0);
});

it.each([
    ['the opening prepares over it', { ...noOpening, paint: { onPainted() {} } }],
    ['the opening plays', { ...noOpening, epoch: 1000, paint: { onPainted() {} } }],
    ['the desktop opening has yet to answer', { ...noOpening, publish() {} }],
] satisfies ReadonlyArray<readonly [string, Opening]>)('holds a painted still frame while %s, and arrives after the hand-off', async (_name, opening) => {
    await show(<Page stepId="welcome" opening={opening} />);
    expect(await run(1)).toBe(0);
    await show(<Page stepId="welcome" />);
    expect(await run(1)).toBeGreaterThan(5);
    await run(glyphFieldDurationS);
    expect(await run(10)).toBe(0);
});
