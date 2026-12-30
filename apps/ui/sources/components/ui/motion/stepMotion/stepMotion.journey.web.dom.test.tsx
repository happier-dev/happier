/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react';
import { createPortal } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { assert, expect, it, vi } from 'vitest';
import { glyphFrame } from '@happier-dev/brand/glyph-scene';

import type { GlyphSurfaceProps } from '@/components/atmosphere/glyph/glyphSurfaceTypes';
import { HomePlanet } from '@/components/atmosphere/HomePlanet';
import { useGlyphClock } from '@/components/atmosphere/moments/useMomentClock';
import { skipFirstOpenDestination } from '@/components/onboarding/firstOpen/FirstOpenScene';
import { resolvePostAuthLanding } from '@/components/onboarding/state/resolvePostAuthLanding';
import { setReducedMotionPreferenceOverride } from '@/hooks/ui/useReducedMotionPreference';
import { isHomeArrivalMotionPending } from '@/components/hub/homeArrival';

import { StepEntranceBody } from './StepEntranceBody';
import { FIRST_RUN_WORKFLOW_LAYER, StepMotionLayer } from './StepMotionLayer';
import { holdFirstArrivalStep, playBuild, runStepMove, skipStepMotion, StepMotionStage, useArrivalOnAnotherPage, useOpeningBuildGlyphs, usePrepareStepBuild } from './StepMotionStage';
import { stepMotionTiming } from './stepMotionTiming';
import { useStepFocal } from './useStepFocal';

const desktopEvents = vi.hoisted(() => new Map<string, () => void>());
let stageScene: GlyphSurfaceProps['scene'] = [];
let homePaint: GlyphSurfaceProps | undefined;
let stageMotion: GlyphSurfaceProps['motion'];
let stageRendererWaiting = false;
let reportStageRendererReady: (() => void) | undefined;
let countStageFrame: (() => void) | null = null;
const paintStageFrame = () => countStageFrame?.();

vi.mock('@/utils/platform/desktopHost', async (importOriginal) => {
    const { createDesktopHostModuleMock } = await import('@/dev/testkit/mocks/desktopHost');
    return createDesktopHostModuleMock({ importOriginal, overrides: {
        isDesktopHost: () => true,
        getDesktopHostWindowLabel: () => 'main',
        invokeDesktopHost: async <T,>() => true as T,
        listenDesktopHostEvent: async <T,>(event: string, receive: (payload: T) => void) => {
            desktopEvents.set(event, () => receive(null as T));
            return () => { desktopEvents.delete(event); };
        },
    } });
});
vi.mock('react-native', async () => await vi.importActual('react-native-web'));
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});
// jsdom has no WebGL context. The real stage and scene still prepare every DOM effect.
vi.mock('@/components/atmosphere/glyph/GlyphSurface', () => ({
    GlyphSurface: (props: GlyphSurfaceProps) => {
        const { onReady, scene, motion, testID } = props;
        useGlyphClock(motion ?? null, countStageFrame && testID === 'step-motion-glyphs' ? 'ready' : null, paintStageFrame);
        React.useEffect(() => {
            if (testID === 'step-motion-glyphs' && stageRendererWaiting) {
                reportStageRendererReady = () => onReady?.('ready');
                return;
            }
            onReady?.('ready');
        }, [onReady, testID]);
        React.useEffect(() => {
            if (testID === 'home-planet') homePaint = props;
            else { stageScene = scene; stageMotion = motion; }
        }, [motion, props, scene, testID]);
        return testID === 'step-motion-glyphs' ? <div data-testid={testID} /> : null;
    },
}));

it('builds the actual Home planet in Full and settles to its existing Quiet pixels', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('CSS', { escape: (id: string) => id });
    setReducedMotionPreferenceOverride(false);
    const animate = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'animate');
    Object.defineProperty(HTMLElement.prototype, 'animate', { configurable: true, value: () => ({ onfinish: null, cancel() {} }) });
    const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 800, 600));
    const clock = vi.spyOn(performance, 'now').mockReturnValue(1000);
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    const pixelsAt = (time: number) => {
        if (!homePaint || typeof homePaint.scene !== 'function') throw new Error('Home did not publish a glyph scene');
        const { width, height, scene } = homePaint;
        const body = glyphFrame({ view: { w: width, h: height }, theme: 'dark', dpr: 1, layers: scene(time) }, { time }).body;
        if (!body) throw new Error('Home did not sample its planet');
        let opacity = 0;
        for (let index = 3; index < body.rgba.length; index += 4) opacity = Math.max(opacity, body.rgba[index]);
        return opacity;
    };
    try {
        await act(async () => root.render(<StepMotionStage>
            <StepMotionLayer layerKey="home" stepKey="home">
                <HomePlanet pane={{ width: 800, height: 600 }} intensity="quiet" digits={false} theme="dark"
                    phone={false} hero={null} hidden={false} leave="fade" reducedMotion={false} />
            </StepMotionLayer>
        </StepMotionStage>));
        await act(async () => { await vi.dynamicImportSettled(); });
        const resting = pixelsAt(0);
        expect(homePaint?.motion).toBeNull();
        let result: Promise<'settled' | 'skipped'> | undefined;
        await act(async () => { result = playBuild({ layer: 'home', choreography: 'home' }); });
        expect(pixelsAt(0)).toBeGreaterThan(resting);
        expect(homePaint?.motion).toBeNull();
        clock.mockReturnValue(1000 + stepMotionTiming.homeS * 1000);
        await act(async () => {
            if (stageMotion?.kind !== 'transition') throw new Error('Home build did not start');
            stageMotion.onSettled?.();
        });
        expect(await result).toBe('settled');
        expect(homePaint?.motion).toMatchObject({ epoch: 1000 + stepMotionTiming.homeS * 1000 });
        expect(pixelsAt(0)).toBeGreaterThan(resting);
        expect(pixelsAt(stepMotionTiming.homeSettleS)).toBe(resting);
        await act(async () => {
            if (homePaint?.motion?.kind !== 'field-calm') throw new Error('Home settle did not continue after the build');
            homePaint.motion.onSettled?.();
        });
        expect(homePaint?.motion).toBeNull();
    } finally {
        await act(async () => root.unmount());
        container.remove();
        clock.mockRestore();
        rect.mockRestore();
        if (animate) Object.defineProperty(HTMLElement.prototype, 'animate', animate);
        else Reflect.deleteProperty(HTMLElement.prototype, 'animate');
        setReducedMotionPreferenceOverride(null);
        vi.unstubAllGlobals();
    }
});

function pointerDown(node: HTMLElement, id: number) {
    const event = new MouseEvent('pointerdown', { bubbles: true });
    Object.defineProperty(event, 'pointerId', { value: id });
    node.dispatchEvent(event);
}

function click(node: HTMLElement, id: number) {
    const event = new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 });
    Object.defineProperty(event, 'pointerId', { value: id });
    node.dispatchEvent(event);
}

it.each([false, true])('admits a Home control only after its containing paint is revealed (%s)', async (revealed) => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    setReducedMotionPreferenceOverride(false);
    const previousAnimate = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'animate');
    Object.defineProperty(HTMLElement.prototype, 'animate', {
        configurable: true,
        value(this: HTMLElement, frames: Keyframe[]) {
            const previousOpacity = this.style.opacity;
            const previousClip = this.style.clipPath;
            if (this.dataset.testid === 'home-hub') {
                // jsdom does not apply Web Animation effects or hit-test painted nodes.
                const frame = revealed ? frames.find(value => Number(value.opacity) > 0) : frames[0];
                this.style.opacity = String(frame?.opacity);
                this.style.clipPath = typeof frame?.clipPath === 'string' ? frame.clipPath : previousClip;
            }
            return { onfinish: null, cancel: () => {
                this.style.opacity = previousOpacity;
                this.style.clipPath = previousClip;
            } };
        },
    });
    const bounds = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 800, 600));
    const clock = vi.spyOn(performance, 'now').mockReturnValue(1000);
    const container = document.body.appendChild(document.createElement('div'));
    const root = createRoot(container);
    const openLook = vi.fn();
    try {
        await act(async () => root.render(<StepMotionStage>
            <StepMotionLayer layerKey="home">
                <div data-testid="home-hub" style={{ backgroundColor: 'white' }}>
                    <textarea aria-label="Composer" />
                    <button onClick={openLook}><span>Look</span></button>
                </div>
            </StepMotionLayer>
        </StepMotionStage>));
        await act(async () => { await vi.dynamicImportSettled(); });
        const composer = container.querySelector('textarea')!;
        composer.focus();
        await act(async () => { void playBuild({ layer: 'home', choreography: 'home', epoch: 1000 }); });
        expect(stageMotion).toMatchObject({ kind: 'transition', durationS: stepMotionTiming.homeS });
        const home = container.querySelector<HTMLElement>('[data-testid="home-hub"]')!;
        expect(Number(getComputedStyle(home).opacity) > 0).toBe(revealed);

        const label = home.querySelector<HTMLElement>('button span')!;
        const hit = getComputedStyle(home).clipPath === 'inset(50%)' ? container : label;
        await act(async () => { pointerDown(hit, 1); click(hit, 1); });
        expect(openLook).toHaveBeenCalledTimes(revealed ? 1 : 0);
        if (!revealed) {
            expect(document.activeElement).toBe(composer);
            await act(async () => { pointerDown(label, 2); click(label, 2); });
            expect(openLook).toHaveBeenCalledOnce();
        }
    } finally {
        await act(async () => root.unmount());
        container.remove();
        clock.mockRestore();
        bounds.mockRestore();
        if (previousAnimate) Object.defineProperty(HTMLElement.prototype, 'animate', previousAnimate);
        else Reflect.deleteProperty(HTMLElement.prototype, 'animate');
        setReducedMotionPreferenceOverride(null);
        vi.unstubAllGlobals();
    }
});

it.each([false, true])('commits the new step with reduced motion %s, ignores the previous pointer release, and settles as the next press acts', async (reduced) => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    // Exercise the capture-free entrance even when an earlier journey warmed the WebGL renderer.
    stageRendererWaiting = true;
    // The browser supports CSS.escape, which jsdom does not implement. This journey uses simple IDs.
    vi.stubGlobal('CSS', { escape: (id: string) => id });
    const previousMatchMedia = window.matchMedia;
    window.matchMedia = vi.fn((media: string) => Object.assign(new EventTarget(), {
        matches: reduced, media, onchange: null, addListener() {}, removeListener() {},
    }));
    setReducedMotionPreferenceOverride(reduced);
    const previousAnimate = HTMLElement.prototype.animate;
    const cancel = vi.fn();
    const animate = vi.fn(function (this: HTMLElement, frames: Keyframe[], timing: KeyframeAnimationOptions) {
        return { element: this, frames, timing, onfinish: null, cancel };
    });
    Object.defineProperty(HTMLElement.prototype, 'animate', { configurable: true, value: animate });
    // jsdom lays nothing out; the departing step needs a box to be painted over the next one.
    const bounds = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 400, 300));
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    const dispose = vi.fn();
    const destinationClick = vi.fn();
    const motionEnd = vi.fn();
    function Outgoing({ next }: Readonly<{ next: () => void }>) {
        React.useEffect(() => dispose, []);
        return <button data-testid="approve" onClick={next}><span data-testid="approve-label">Approve</span></button>;
    }
    function Journey() {
        const [step, setStep] = React.useState('approve');
        return <StepMotionStage>
            <button onClick={() => runStepMove({ layer: 'workflow', kind: 'back', commit: () => setStep('approve') })}>Back</button>
            <StepMotionLayer layerKey="workflow" stepKey={step}>
                {step === 'approve'
                    ? <Outgoing next={() => runStepMove({ layer: 'workflow', kind: 'step', commit: () => setStep('ready'), onSettled: motionEnd })} />
                    : <>
                        <h1 data-testid="ready-heading">Ready</h1>
                        <div data-testid="step-decoration" />
                        <StepEntranceBody>
                            <button data-testid="next" onClick={destinationClick}>Continue</button>
                        </StepEntranceBody>
                    </>}
            </StepMotionLayer>
        </StepMotionStage>;
    }
    const find = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`)!;
    try {
        await act(async () => root.render(<Journey />));
        await act(async () => { await vi.dynamicImportSettled(); });
        const renderer = find('step-motion-glyphs');
        if (!reduced) expect(renderer).not.toBeNull();
        await act(async () => {
            pointerDown(find('approve-label'), 1);
            // A second pointer was already down when this one activated Approve.
            pointerDown(find('approve-label'), 2);
            click(find('approve-label'), 1);
        });
        expect(dispose).toHaveBeenCalledOnce();
        expect(find('approve')).toBeNull();
        expect(document.activeElement).toBe(find('ready-heading'));
        const entrance = animate.mock.results[0]?.value;
        expect(entrance?.element.contains(find('ready-heading'))).toBe(true);
        expect(entrance?.timing.duration).toBe(200);
        if (reduced) {
            expect(entrance?.frames).toEqual([{ opacity: 0 }, { opacity: 1 }]);
            // Reduced motion cross-fades the whole step without a staggered body entrance.
            expect(animate.mock.results.some(result => result.value.element !== entrance?.element
                && result.value.element.contains(find('next')))).toBe(false);
        } else {
            expect(entrance?.frames.at(0)).toMatchObject({ opacity: 0, transform: 'translateY(4px)' });
            expect(Number(entrance?.frames[3]?.opacity)).toBeGreaterThan(0.65);
            expect(entrance?.frames.at(-1)).toMatchObject({ opacity: 1, transform: 'translateY(0px)' });
            const body = animate.mock.results[1]?.value;
            expect(body?.element.contains(find('next'))).toBe(true);
            expect(body?.frames[1]?.opacity).toBe(0);
            expect(body?.frames.at(-1)?.opacity).toBe(1);
        }
        // The departing step stays painted and fades while the next step enters.
        const paintCopies = () => [...document.querySelectorAll<HTMLElement>('body > [aria-hidden="true"]')].filter(node => node.inert);
        const copy = paintCopies()[0];
        expect(copy?.textContent).toContain('Approve');
        const leave = animate.mock.results.map(result => result.value).find(effect => copy?.contains(effect.element));
        expect(leave?.frames.at(0)).toMatchObject({ opacity: 1 });
        expect(leave?.frames.at(-1)).toMatchObject({ opacity: 0 });
        expect(leave?.timing.duration).toBe(entrance?.timing.duration);
        click(find('next'), 2);
        expect(destinationClick).not.toHaveBeenCalled();
        expect(motionEnd).not.toHaveBeenCalled();

        // Chromium blurs the new focal target on the second mouse-down over the decoration.
        const repeat = new MouseEvent('mousedown', { bubbles: true, cancelable: true, detail: 2 });
        if (find('step-decoration').dispatchEvent(repeat)) find('ready-heading').blur();
        expect(document.activeElement).toBe(find('ready-heading'));
        expect(find('next').dispatchEvent(new MouseEvent('mousedown', {
            bubbles: true, cancelable: true, detail: 2,
        }))).toBe(true);

        pointerDown(find('next'), 3);
        click(find('next'), 3);
        expect(cancel).toHaveBeenCalledTimes(animate.mock.results.length);
        expect(paintCopies()).toEqual([]);
        expect(destinationClick).toHaveBeenCalledOnce();
        expect(motionEnd).toHaveBeenCalledExactlyOnceWith('skipped');
        expect(find('step-motion-glyphs')).toBe(renderer);
        await act(async () => reportStageRendererReady?.());
        await act(async () => container.querySelector('button')!.click());
        expect(document.activeElement).toBe(find('approve'));
        expect(find('step-motion-glyphs')).toBe(renderer);
        await act(async () => root.render(<StepMotionStage />));
        expect(find('step-motion-glyphs')).toBeNull();
    } finally {
        await act(async () => root.unmount());
        container.remove();
        window.matchMedia = previousMatchMedia;
        setReducedMotionPreferenceOverride(null);
        stageRendererWaiting = false;
        reportStageRendererReady = undefined;
        bounds.mockRestore();
        Object.defineProperty(HTMLElement.prototype, 'animate', { configurable: true, value: previousAnimate });
        vi.unstubAllGlobals();
    }
});

it('moves focus to a heading that arrives after the step, then to its later focal element', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('CSS', { escape: (id: string) => id });
    setReducedMotionPreferenceOverride(true);
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    let show = (_stage: number) => {};
    function Scan() {
        const heading = useStepFocal('heading');
        const focal = useStepFocal();
        const [stage, setStage] = React.useState(0);
        show = setStage;
        return <>
            {stage > 0 && <h1 ref={heading} data-testid="late-heading">Point at your computer</h1>}
            {stage > 1 && <div ref={focal} data-testid="late-camera" />}
        </>;
    }
    function Journey() {
        const [scan, setScan] = React.useState(false);
        return <StepMotionStage><StepMotionLayer layerKey="workflow" stepKey={scan ? 'scan' : 'welcome'}>
            {scan ? <Scan /> : <button data-testid="open-scan" onClick={() => runStepMove({
                layer: 'workflow', kind: 'step', commit: () => setScan(true),
            })}>Log in</button>}
        </StepMotionLayer></StepMotionStage>;
    }
    const find = (testID: string) => container.querySelector<HTMLElement>(`[data-testid="${testID}"]`)!;
    try {
        await act(async () => root.render(<Journey />));
        await act(async () => { await vi.dynamicImportSettled(); });
        await act(async () => { find('open-scan').focus(); find('open-scan').click(); });
        await act(async () => show(1));
        expect(document.activeElement).toBe(find('late-heading'));
        await act(async () => show(2));
        expect(document.activeElement).toBe(find('late-camera'));
    } finally {
        await act(async () => root.unmount());
        container.remove();
        setReducedMotionPreferenceOverride(null);
        vi.unstubAllGlobals();
    }
});

it('returns focus to a pressed button that the page draws outside the step', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('CSS', { escape: (id: string) => id });
    setReducedMotionPreferenceOverride(true);
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    // As the desktop Welcome does: the step hands its button to the page's corner once it stands.
    function Welcome({ place }: { place: (shown: boolean) => void }) {
        React.useLayoutEffect(() => { place(true); return () => place(false); }, [place]);
        return <h1>Welcome</h1>;
    }
    function Journey() {
        const [open, setOpen] = React.useState(false);
        const [corner, setCorner] = React.useState(false);
        const chrome = React.useRef<HTMLDivElement>(null);
        const webChrome = React.useCallback(() => chrome.current ? [chrome.current] : [], []);
        const move = (kind: 'step' | 'back', next: boolean) => runStepMove({ layer: 'workflow', kind, commit: () => setOpen(next) });
        return <StepMotionStage>
            <div ref={chrome}>{corner && <button data-testid="own-home" onClick={() => move('step', true)}>Run your own Home</button>}</div>
            <StepMotionLayer layerKey="workflow" stepKey={open ? 'home' : 'welcome'} webChrome={webChrome}>
                {open ? <><h1>Where should your Home live?</h1><button data-testid="go-back" onClick={() => move('back', false)}>Back</button></>
                    : <Welcome place={setCorner} />}
            </StepMotionLayer>
        </StepMotionStage>;
    }
    const find = (testID: string) => container.querySelector<HTMLElement>(`[data-testid="${testID}"]`)!;
    try {
        await act(async () => root.render(<Journey />));
        await act(async () => { await vi.dynamicImportSettled(); });
        await act(async () => { find('own-home').focus(); pointerDown(find('own-home'), 1); click(find('own-home'), 1); });
        await act(async () => { find('go-back').focus(); pointerDown(find('go-back'), 1); click(find('go-back'), 1); });
        expect(document.activeElement).toBe(find('own-home'));
    } finally {
        await act(async () => root.unmount());
        container.remove();
        setReducedMotionPreferenceOverride(null);
        vi.unstubAllGlobals();
    }
});

it.each(['back', 'blur', 'settle'] as const)('keeps stage continuity when a late QR is followed by %s', async (interruption) => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('CSS', { escape: (id: string) => id });
    setReducedMotionPreferenceOverride(false);
    const previousAnimate = HTMLElement.prototype.animate;
    const animated = new Map<HTMLElement, {
        frames: Keyframe[]; timing: KeyframeAnimationOptions; effect: { onfinish: (() => void) | null };
    }>();
    Object.defineProperty(HTMLElement.prototype, 'animate', {
        configurable: true, value(this: HTMLElement, frames: Keyframe[], timing: KeyframeAnimationOptions) {
            const effect = { onfinish: null, cancel() {} };
            animated.set(this, { frames, timing, effect });
            return effect;
        },
    });
    const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
        if (this.dataset.testid === 'open-approval') return new DOMRect(30, 100, 120, 32);
        if (this.dataset.testid === 'approval-title') return new DOMRect(60, 130, 240, 42);
        if (this.dataset.testid === 'late-qr') return new DOMRect(80, 210, 228, 228);
        return new DOMRect(20, 40, 400, 520);
    });
    const clock = vi.spyOn(performance, 'now').mockReturnValue(1000);
    const paints = vi.fn();
    const frames = new Map<number, FrameRequestCallback>();
    if (interruption === 'settle') {
        stageRendererWaiting = true;
        countStageFrame = paints;
        let frameId = 0;
        vi.stubGlobal('requestAnimationFrame', (draw: FrameRequestCallback) => {
            frames.set(++frameId, draw);
            return frameId;
        });
        vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id));
    }
    const drawFrame = () => {
        const callbacks = Array.from(frames.values());
        frames.clear();
        for (const draw of callbacks) draw(performance.now());
    };
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    const settled = vi.fn();
    let showQr = () => {};
    let hideWelcomeCorner = () => {};
    function Approve() {
        const focal = useStepFocal();
        const [ready, setReady] = React.useState(false);
        showQr = () => setReady(true);
        return <>
            <h1 data-testid="approval-title">Approve</h1>
            <p data-testid="late-host">{ready ? 'Personal Home' : '\u00a0'}</p>
            {ready && <>
                <div ref={focal} data-testid="late-qr" />
                <p data-testid="late-status">Waiting for approval</p>
            </>}
        </>;
    }
    const readWebChrome = () => Array.from(container.querySelectorAll<HTMLElement>(
        '[data-testid="welcome-links"], [data-testid="welcome-corner"]',
    ));
    function Journey() {
        const [approve, setApprove] = React.useState(false);
        const [notice, setNotice] = React.useState(false);
        const [showCorner, setShowCorner] = React.useState(true);
        hideWelcomeCorner = () => setShowCorner(false);
        return <StepMotionStage>
            <button data-testid="back" onClick={() => runStepMove({ layer: 'workflow', kind: 'back', commit: () => setApprove(false) })}>Back</button>
            {interruption === 'settle' && <button data-testid="notice" onClick={() => runStepMove({
                layer: 'workflow', kind: 'notice', commit: () => setNotice(true),
            })}>Notice</button>}
            {!approve && <footer data-testid="welcome-links"><a href="/help">Help</a></footer>}
            {!approve && showCorner && <header data-testid="welcome-corner">Run your own Home</header>}
            <StepMotionLayer layerKey="workflow" stepKey={approve ? 'approve' : notice ? 'notice' : 'welcome'} backTestID="back"
                webChrome={readWebChrome} testID="welcome-workflow">
                {notice && !approve && <p>Notice ready</p>}
                {approve ? <Approve /> : <button data-testid="open-approval" onClick={() => runStepMove({
                    layer: 'workflow', kind: 'step', commit: () => setApprove(true), onSettled: settled,
                })}>Log in</button>}
            </StepMotionLayer>
        </StepMotionStage>;
    }
    const find = (testID: string) => container.querySelector<HTMLElement>(`[data-testid="${testID}"]`)!;
    const travellerAt = (elapsed: number) => typeof stageScene === 'function' ? stageScene(elapsed).find(layer => layer.kind === 'traveller') : undefined;
    try {
        await act(async () => root.render(<Journey />));
        await act(async () => { await vi.dynamicImportSettled(); });
        const renderer = find('step-motion-glyphs');
        if (interruption === 'settle') {
            await act(async () => { find('notice').click(); });
            const fade = animated.get(find('welcome-workflow'))?.effect.onfinish;
            expect(fade).toBeTypeOf('function');
            await act(async () => { fade?.(); });
            expect(find('step-motion-glyphs')).toBe(renderer);
            await act(async () => reportStageRendererReady?.());
        }
        await act(async () => pointerDown(find('open-approval'), 1));
        // The active-Home lookup may remove the corner door before Login commits the new step.
        await act(async () => hideWelcomeCorner());
        await act(async () => click(find('open-approval'), 1));
        const forward = travellerAt(0.368);
        expect(forward).toBeDefined();
        expect(find('welcome-links')).toBeNull();
        const frozenSteps = [...document.querySelectorAll<HTMLElement>('body > [aria-hidden="true"]')].filter(node => node.inert);
        expect(frozenSteps).toHaveLength(1);
        expect(frozenSteps[0].inert).toBe(true);
        const departing = frozenSteps[0].querySelector('footer');
        expect(departing?.textContent).toBe('Help');
        expect(departing?.querySelector('a')?.hasAttribute('href')).toBe(false);
        expect(departing && animated.get(departing)?.frames.some(frame => Number(frame.opacity) > 0 && Number(frame.opacity) < 1)).toBe(true);
        const corner = frozenSteps[0].querySelector('header');
        expect(corner?.textContent).toBe('Run your own Home');
        expect(corner && animated.get(corner)?.frames.at(-1)?.opacity).toBe(0);
        clock.mockReturnValue(1070);
        await act(async () => showQr());
        expect(document.activeElement).toBe(find('late-qr'));
        for (const id of ['late-qr', 'late-host', 'late-status']) {
            const reveal = animated.get(find(id));
            expect(reveal?.frames.at(0)?.opacity).toBe(0);
            expect(reveal?.frames.at(-1)?.opacity).toBe(1);
            expect(reveal?.timing.delay).toBe(-70);
        }
        clock.mockReturnValue(1368);
        if (interruption === 'back') {
            await act(async () => { find('back').click(); });
            const reverse = travellerAt(0);
            assert(typeof forward?.stepMorphProgress === 'number');
            expect(reverse?.stepMorphProgress).toBeCloseTo(forward.stepMorphProgress);
            expect(reverse?.particles.length).toBe(forward.particles.length);
            expect(reverse?.particles.every((value, index) => value === forward.particles[index])).toBe(true);
            expect(document.activeElement).toBe(find('open-approval'));
        } else if (interruption === 'blur') {
            expect(document.visibilityState).toBe('visible');
            expect(desktopEvents.has('tauri://blur')).toBe(true);
            await act(async () => { desktopEvents.get('tauri://blur')?.(); });
            // Focus is not presence: a visible unfocused window keeps its motion. Only the window leaving the screen settles it.
            expect(document.querySelector('[aria-hidden="true"][style*="position: fixed"]')).not.toBeNull();
            const hidden = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
            try {
                await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
                expect(document.querySelector('[aria-hidden="true"][style*="position: fixed"]')).toBeNull();
            } finally { hidden.mockRestore(); }
            expect(document.activeElement).toBe(find('late-qr'));
        } else {
            expect(renderer).not.toBeNull();
            expect(paints).toHaveBeenCalled();
            clock.mockReturnValue(1001 + stepMotionTiming.forwardS * 1000);
            await act(async () => drawFrame());
            expect(settled).toHaveBeenCalledExactlyOnceWith('settled');
            paints.mockClear();
            await act(async () => drawFrame());
            expect(paints).not.toHaveBeenCalled();
            expect(find('step-motion-glyphs')).toBe(renderer);
            expect(document.querySelector('body > [aria-hidden="true"][style*="position: fixed"]')).toBeNull();
            await act(async () => { find('back').click(); });
            expect(stageMotion?.kind).toBe('transition');
            expect(find('step-motion-glyphs')).toBe(renderer);
            await act(async () => root.render(<StepMotionStage />));
            expect(find('step-motion-glyphs')).toBeNull();
            return;
        }
        expect(settled).toHaveBeenCalledExactlyOnceWith('skipped');
    } finally {
        await act(async () => { desktopEvents.get('tauri://focus')?.(); root.unmount(); });
        countStageFrame = null;
        stageRendererWaiting = false;
        reportStageRendererReady = undefined;
        container.remove();
        rect.mockRestore();
        clock.mockRestore();
        Object.defineProperty(HTMLElement.prototype, 'animate', { value: previousAnimate });
        setReducedMotionPreferenceOverride(null);
        vi.unstubAllGlobals();
    }
});

it.each(['new-layer', 'same-layer'] as const)('continues the cold-link opening when the loading content resolves in a %s', async (replacement) => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    setReducedMotionPreferenceOverride(false);
    const previousAnimate = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'animate');
    const animate = vi.fn(function (this: HTMLElement, _frames: Keyframe[], timing: KeyframeAnimationOptions) {
        return { element: this, timing, onfinish: null, cancel() {} };
    });
    Object.defineProperty(HTMLElement.prototype, 'animate', { configurable: true, value: animate });
    const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 800, 600));
    const clock = vi.spyOn(performance, 'now').mockReturnValue(1000);
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    const opening: { current: ReturnType<typeof useOpeningBuildGlyphs> } = { current: null };
    const settled = vi.fn();
    function Link({ ready }: { ready: boolean }) {
        opening.current = useOpeningBuildGlyphs();
        const step = ready ? 'offer' : 'loading';
        return <StepMotionLayer key={replacement === 'new-layer' ? step : 'link'} layerKey="workflow" stepKey={step}>
            <h1>{ready ? 'Team invitation' : 'Loading'}</h1>
        </StepMotionLayer>;
    }
    try {
        await act(async () => root.render(<StepMotionStage><Link ready={false} /></StepMotionStage>));
        await act(async () => { await vi.dynamicImportSettled(); });
        await act(async () => {
            void playBuild({ layer: 'workflow', choreography: 'opening', epoch: 1000, leadSeconds: 2.7, interactive: true }).then(settled);
        });
        const epoch = opening.current?.animation.epoch;
        expect(epoch).toBe(3700);
        clock.mockReturnValue(2000);
        await act(async () => root.render(<StepMotionStage><Link ready /></StepMotionStage>));
        expect(container.querySelector('h1')?.textContent).toBe('Team invitation');
        expect(settled).not.toHaveBeenCalled();
        expect(opening.current?.animation.epoch).toBe(epoch);
        expect(animate.mock.results.map(result => result.value).some(effect =>
            effect.element === container.querySelector('h1') && effect.timing.delay === 1700)).toBe(true);
        await act(async () => opening.current?.finish());
        expect(settled).toHaveBeenCalledExactlyOnceWith('settled');
    } finally {
        await act(async () => root.unmount());
        container.remove();
        clock.mockRestore();
        rect.mockRestore();
        if (previousAnimate) Object.defineProperty(HTMLElement.prototype, 'animate', previousAnimate);
        else Reflect.deleteProperty(HTMLElement.prototype, 'animate');
        setReducedMotionPreferenceOverride(null);
        vi.unstubAllGlobals();
    }
});

it.each(['mouse', 'touch', 'keyboard', 'background'] as const)('uses the opening paint as the input boundary for %s', async (input) => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    setReducedMotionPreferenceOverride(false);
    const previousAnimate = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'animate');
    const animate = vi.fn(function (this: HTMLElement, frames: Keyframe[]) {
        return { element: this, frames, onfinish: null, cancel() {} };
    });
    Object.defineProperty(HTMLElement.prototype, 'animate', { configurable: true, value: animate });
    const bounds = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 390, 844));
    const clock = vi.spyOn(performance, 'now').mockReturnValue(1000);
    const container = document.body.appendChild(document.createElement('div'));
    const root = createRoot(container);
    const startSignup = vi.fn();
    try {
        await act(async () => root.render(<StepMotionStage>
            <StepMotionLayer layerKey="workflow" stepKey="welcome">
                <div data-testid="opening-background" />
                <button onClick={startSignup}><span>First time here</span></button>
            </StepMotionLayer>
        </StepMotionStage>));
        await act(async () => { await vi.dynamicImportSettled(); });
        const settled = vi.fn();
        await act(async () => {
            void playBuild({ layer: 'workflow', choreography: 'opening', epoch: 1000, leadSeconds: 2.7, interactive: true }).then(settled);
        });
        const door = container.querySelector('button')!;
        const frames: Keyframe[] = animate.mock.results.find(({ value }) => value.element === door)?.value.frames ?? [];
        const reveal = frames.findIndex(frame => Number(frame.opacity) > 0);
        expect(reveal).toBeGreaterThan(0);
        // An unbuilt control takes no pointer, but the keyboard and a screen reader reach it from the first frame.
        expect(frames.slice(0, reveal).every(frame => frame.clipPath === 'inset(50%)')).toBe(true);
        expect(frames[reveal].clipPath).not.toBe('inset(50%)');
        expect(frames.some(frame => 'visibility' in frame)).toBe(false);
        if (input === 'background') {
            const background = container.querySelector<HTMLElement>('[data-testid="opening-background"]')!;
            await act(async () => {
                pointerDown(background, 1);
                // Skip made the door visible between down and click; the old press still cannot act.
                click(door, 1);
            });
            expect(startSignup).not.toHaveBeenCalled();
            expect(settled).toHaveBeenCalledExactlyOnceWith('skipped');
        } else if (input === 'keyboard') {
            await act(async () => {
                document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab' }));
                door.focus();
            });
            expect(document.activeElement).toBe(door);
            expect(settled).not.toHaveBeenCalled();
            await act(async () => {
                door.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
                door.click();
            });
            expect(startSignup).toHaveBeenCalledOnce();
        } else {
            // Deliver the browser hit on the revealed control while the document clock still reads before it.
            const label = door.querySelector('span')!;
            await act(async () => {
                const down = new MouseEvent('pointerdown', { bubbles: true, cancelable: true });
                Object.assign(down, { pointerId: 1, pointerType: input });
                label.dispatchEvent(down);
                click(label, 1);
            });
            expect(startSignup).toHaveBeenCalledOnce();
            expect(settled).not.toHaveBeenCalled();
        }
    } finally {
        await act(async () => root.unmount());
        container.remove();
        clock.mockRestore();
        bounds.mockRestore();
        if (previousAnimate) Object.defineProperty(HTMLElement.prototype, 'animate', previousAnimate);
        else Reflect.deleteProperty(HTMLElement.prototype, 'animate');
        setReducedMotionPreferenceOverride(null);
        vi.unstubAllGlobals();
    }
});

it.each([false, true])('keeps Welcome → Approve choreography available after the opening (compact: %s)', async (compact) => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('CSS', { escape: (id: string) => id });
    setReducedMotionPreferenceOverride(false);
    const originalAnimate = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'animate');
    Object.defineProperty(HTMLElement.prototype, 'animate', {
        configurable: true, value: () => ({ onfinish: null, cancel() {} }),
    });
    const bounds = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 390, 600));
    const container = document.body.appendChild(document.createElement('div'));
    const root = createRoot(container);
    let startOpening = false;
    let finishOpening: (() => void) | undefined;
    function Journey({ opening }: { opening: boolean }) {
        usePrepareStepBuild(opening);
        finishOpening = useOpeningBuildGlyphs()?.finish;
        const [approve, setApprove] = React.useState(false);
        return startOpening ? <StepMotionLayer layerKey="workflow" stepKey={approve ? 'approve' : 'welcome'} compact={compact}>
            {approve ? <h1>Approve</h1> : <button data-testid="already-use-happier" onClick={() => runStepMove({
                layer: 'workflow', kind: 'step', fromWelcome: true, commit: () => setApprove(true),
            })}>I already use Happier</button>}
        </StepMotionLayer> : null;
    }
    try {
        await act(async () => root.render(<StepMotionStage><Journey opening /></StepMotionStage>));
        await act(async () => { await vi.dynamicImportSettled(); });
        startOpening = true;
        await act(async () => root.render(<StepMotionStage><Journey opening /></StepMotionStage>));
        let build: ReturnType<typeof playBuild> | undefined;
        await act(async () => { build = playBuild({ layer: 'workflow', choreography: 'opening', interactive: true }); });
        expect(finishOpening).toBeTypeOf('function');
        await act(async () => finishOpening?.());
        expect(await build).toBe('settled');
        await act(async () => root.render(<StepMotionStage><Journey opening={false} /></StepMotionStage>));

        const door = container.querySelector('button')!;
        await act(async () => { pointerDown(door, 1); click(door, 1); });
        expect(container.querySelector('h1')?.textContent).toBe('Approve');
        expect(stageMotion).toMatchObject({ kind: 'transition', durationS: stepMotionTiming.forwardS });
        const layers = typeof stageScene === 'function' ? stageScene(stepMotionTiming.forwardS * 0.4) : stageScene;
        expect(layers.some(layer => layer.kind === 'traveller')).toBe(!compact);
    } finally {
        await act(async () => root.unmount());
        container.remove();
        bounds.mockRestore();
        if (originalAnimate) Object.defineProperty(HTMLElement.prototype, 'animate', originalAnimate);
        else Reflect.deleteProperty(HTMLElement.prototype, 'animate');
        setReducedMotionPreferenceOverride(null);
        vi.unstubAllGlobals();
    }
});

it('can focus Welcome after the opening build has settled through the entrance animation', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    setReducedMotionPreferenceOverride(false);
    const previousAnimate = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'animate');
    const entrance: { onfinish: (() => void) | null; cancel: () => void } = { onfinish: null, cancel() {} };
    Object.defineProperty(HTMLElement.prototype, 'animate', { configurable: true, value: () => entrance });
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    try {
        await act(async () => root.render(<StepMotionStage>
            <StepMotionLayer layerKey={FIRST_RUN_WORKFLOW_LAYER}><h1>Welcome</h1></StepMotionLayer>
        </StepMotionStage>));
        await act(async () => { await vi.dynamicImportSettled(); });
        const settled = vi.fn();
        await act(async () => { void playBuild({ layer: FIRST_RUN_WORKFLOW_LAYER, choreography: 'opening' }).then(settled); });
        expect(entrance.onfinish).toBeTypeOf('function');
        await act(async () => entrance.onfinish?.());
        expect(settled).toHaveBeenCalledExactlyOnceWith('settled');
        const heading = container.querySelector('h1');
        expect(heading).not.toBeNull();
        expect(document.activeElement).not.toBe(heading);
        await act(async () => skipFirstOpenDestination({ focusDestination: true }));
        expect(document.activeElement).toBe(heading);
    } finally {
        await act(async () => root.unmount());
        container.remove();
        if (previousAnimate) Object.defineProperty(HTMLElement.prototype, 'animate', previousAnimate);
        else Reflect.deleteProperty(HTMLElement.prototype, 'animate');
        setReducedMotionPreferenceOverride(null);
        vi.unstubAllGlobals();
    }
});

it.each([
    { heading: true, userMoved: false },
    { heading: true, userMoved: true },
    { heading: false, userMoved: false },
    { heading: false, userMoved: true },
])('hands focus to a late QR without stealing moved focus (heading: $heading, user moved: $userMoved)', async ({ heading, userMoved }) => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    setReducedMotionPreferenceOverride(true);
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    let showQr = () => {};
    function Approve() {
        const focal = useStepFocal();
        const [ready, setReady] = React.useState(false);
        showQr = () => setReady(true);
        return <>
            {heading && <h1>Approve</h1>}
            {ready && <div ref={focal} data-testid="approval-code" />}
            <button>Use a recovery key</button>
        </>;
    }
    function Journey() {
        const [approve, setApprove] = React.useState(false);
        return <StepMotionStage>
            <StepMotionLayer layerKey="workflow" stepKey={approve ? 'approve' : 'welcome'}>
                {approve ? <Approve /> : <button onClick={() => runStepMove({
                    layer: 'workflow', kind: 'step', commit: () => setApprove(true),
                })}>Log in</button>}
            </StepMotionLayer>
        </StepMotionStage>;
    }
    try {
        await act(async () => root.render(<Journey />));
        await act(async () => container.querySelector('button')!.click());
        expect(document.activeElement).toBe(heading ? container.querySelector('h1') : document.body);
        if (userMoved) container.querySelector('button')!.focus();
        await act(async () => showQr());
        expect(document.activeElement).toBe(container.querySelector(userMoved ? 'button' : '[data-testid="approval-code"]'));
    } finally {
        await act(async () => root.unmount());
        container.remove();
        setReducedMotionPreferenceOverride(null);
        vi.unstubAllGlobals();
    }
});

it.each([true, false])('moves between retained standalone routes and restores the opener through the same stage (window focused: %s)', async (windowFocused) => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('CSS', { escape: (id: string) => id });
    setReducedMotionPreferenceOverride(true);
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    function Routes() {
        const [manual, setManual] = React.useState(false);
        return <StepMotionStage>
            <StepMotionLayer layerKey="workflow" active={!manual}>
                <button data-testid="restore-manual" onClick={() => runStepMove({
                    layer: 'workflow', kind: 'step', commit: () => setManual(true),
                })}>Use a recovery key</button>
            </StepMotionLayer>
            <StepMotionLayer layerKey="workflow" active={manual} backTestID="restore-manual-back">
                <h1>Recovery key</h1>
                <button data-testid="restore-manual-back" onClick={() => runStepMove({
                    layer: 'workflow', kind: 'back', commit: () => setManual(false),
                })}>Back</button>
            </StepMotionLayer>
        </StepMotionStage>;
    }
    try {
        await act(async () => root.render(<Routes />));
        // A desktop window can take the press before it reports the keyboard.
        if (!windowFocused) await act(async () => { desktopEvents.get('tauri://blur')?.(); });
        const opener = container.querySelector<HTMLButtonElement>('[data-testid="restore-manual"]')!;
        await act(async () => { pointerDown(opener, 1); click(opener, 1); });
        expect(document.activeElement).toBe(container.querySelector('h1'));
        await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="restore-manual-back"]')!.click());
        expect(document.activeElement).toBe(opener);
    } finally {
        await act(async () => { desktopEvents.get('tauri://focus')?.(); root.unmount(); });
        container.remove();
        setReducedMotionPreferenceOverride(null);
        vi.unstubAllGlobals();
    }
});

it('keeps the shared planet outside the recovery step’s Back transition', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('CSS', { escape: (id: string) => id });
    setReducedMotionPreferenceOverride(false);
    const originalAnimate = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'animate');
    Object.defineProperty(HTMLElement.prototype, 'animate', {
        configurable: true, value: () => ({ onfinish: null, cancel() {} }),
    });
    const bounds = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 800, 600));
    const container = document.body.appendChild(document.createElement('div'));
    const root = createRoot(container);
    function Journey() {
        const [atWelcome, setAtWelcome] = React.useState(false);
        const atmosphere = React.useRef<HTMLDivElement>(null);
        const readAtmosphere = React.useCallback(() => atmosphere.current ?? undefined, []);
        return <>
            <div ref={atmosphere} aria-hidden>Recovery planet</div>
            <StepMotionLayer layerKey="workflow" stepKey={atWelcome ? 'welcome' : 'recovery'} webAtmosphere={readAtmosphere}>
                {atWelcome ? <h1>Welcome</h1> : <>
                    <h1>Password recovery</h1>
                    <button onClick={() => runStepMove({
                        layer: 'workflow', kind: 'back', toWelcome: true, commit: () => setAtWelcome(true),
                    })}>Back</button>
                </>}
            </StepMotionLayer>
        </>;
    }
    try {
        await act(async () => root.render(<StepMotionStage><Journey /></StepMotionStage>));
        await act(async () => { await vi.dynamicImportSettled(); });
        const planet = container.firstElementChild;
        await act(async () => container.querySelector('button')!.click());
        expect(container.firstElementChild).toBe(planet);
        expect(document.activeElement).toBe(container.querySelector('h1'));
        expect(document.body.textContent?.match(/Recovery planet/g)).toHaveLength(1);
        expect(container.querySelector('h1')?.textContent).toBe('Welcome');
        await act(async () => skipStepMotion());
    } finally {
        await act(async () => root.unmount());
        container.remove();
        bounds.mockRestore();
        if (originalAnimate) Object.defineProperty(HTMLElement.prototype, 'animate', originalAnimate);
        else Reflect.deleteProperty(HTMLElement.prototype, 'animate');
        setReducedMotionPreferenceOverride(null);
        vi.unstubAllGlobals();
    }
});

it('captures the approved step before the presentation loads and dissolves it when Home paints', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    setReducedMotionPreferenceOverride(true);
    const previousAnimate = HTMLElement.prototype.animate;
    const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(20, 40, 280, 420));
    const paints = new Map<number, FrameRequestCallback>();
    let nextFrame = 0;
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
        paints.set(++nextFrame, callback);
        return nextFrame;
    });
    vi.stubGlobal('cancelAnimationFrame', (handle: number) => { paints.delete(handle); });
    const paintFrame = async () => {
        const callbacks = [...paints.values()];
        paints.clear();
        await act(async () => { for (const callback of callbacks) callback(performance.now()); });
    };
    const frozenEffects: Array<ReturnType<typeof collectEffect>> = [];
    function collectEffect(frames: Keyframe[], duration: number) {
        return { frames, duration, animation: { onfinish: null as (() => void) | null, cancel() {} } };
    }
    Object.defineProperty(HTMLElement.prototype, 'animate', {
        configurable: true,
        value(this: HTMLElement, frames: Keyframe[], options: KeyframeAnimationOptions) {
            const effect = collectEffect(frames, Number(options.duration));
            if (this.style.position === 'fixed' && this.parentElement?.inert) frozenEffects.push(effect);
            return effect.animation;
        },
    });
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    const copies: HTMLElement[] = [];
    const observer = new MutationObserver(records => {
        for (const record of records) {
            for (const node of record.addedNodes) {
                if (node instanceof HTMLElement && node.inert && node.getAttribute('aria-hidden') === 'true') copies.push(node);
            }
        }
    });
    observer.observe(document.body, { childList: true });
    const applyHome = vi.fn();
    let wordmark: HTMLElement | null = null;
    let atmosphere: HTMLElement | undefined;
    let land: () => void;
    let presentHome: () => void;
    let spinner: HTMLSpanElement | null = null;
    const previousGetAnimations = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'getAnimations');
    class SpinnerEffect {
        constructor(readonly target: HTMLSpanElement) {}
        getKeyframes() { return [{ transform: 'none' }, { transform: 'translateX(-80px)' }]; }
    }
    vi.stubGlobal('KeyframeEffect', SpinnerEffect);
    Object.defineProperty(HTMLElement.prototype, 'getAnimations', {
        configurable: true,
        value(this: HTMLElement) {
            return spinner && this.contains(spinner) ? [{ effect: new SpinnerEffect(spinner) }] : [];
        },
    });
    const webChrome = (scope?: 'shell') => scope === 'shell' && wordmark ? [wordmark] : [];
    const webAtmosphere = () => atmosphere;
    function Journey() {
        const [signedIn, setSignedIn] = React.useState(false);
        const [home, setHome] = React.useState(false);
        const [adopting, setAdopting] = React.useState(false);
        land = () => resolvePostAuthLanding({ replace: href => {
            applyHome(href);
            setSignedIn(true);
        } });
        presentHome = () => setHome(true);
        return <StepMotionStage>{signedIn ? (
            <main>{home ? <StepMotionLayer key="home" layerKey="home" warmOnMount={false}><h1>Home</h1></StepMotionLayer> : 'Loading Home'}</main>
        ) : (
            <section>
                <style>{'#live-spinner { transform: translateX(-40px) }'}</style>
                <div ref={node => { atmosphere = node ?? undefined; }}>Planet</div>
                <header ref={node => { wordmark = node; }}>Happier</header>
                <StepMotionLayer layerKey="workflow" webChrome={webChrome} webAtmosphere={webAtmosphere}>
                    {createPortal(<div role="tooltip">Sign-in help</div>, document.body)}
                    {createPortal(<div style={{ visibility: 'hidden' }} role="tooltip">Hidden help</div>, document.body)}
                    <input aria-label="Pairing link" defaultValue="a long pairing link" />
                    <button onClick={() => {
                        holdFirstArrivalStep();
                        setAdopting(true);
                    }}>{adopting ? 'First time here' : 'Approved'}<span id="live-spinner" data-spinner="" ref={node => { spinner = node; }} /></button>
                </StepMotionLayer>
            </section>
        )}</StepMotionStage>;
    }
    try {
        stageRendererWaiting = true;
        await act(async () => root.render(<Journey />));
        setReducedMotionPreferenceOverride(false);
        const liveInput = container.querySelector('input')!;
        liveInput.scrollLeft = 72;
        await act(async () => container.querySelector('button')!.click());
        const copy = document.body.querySelector<HTMLElement>('[aria-hidden="true"][style*="position: fixed"]');
        expect(copy?.isConnected).toBe(true);
        expect(copy?.style.backgroundColor).toBeTruthy();
        expect(copy?.textContent).toContain('Happier');
        expect(copy?.textContent).toContain('Planet');
        expect(copy?.textContent).toContain('Approved');
        const heldTooltip = copy?.querySelector<HTMLElement>('[role="tooltip"]');
        expect(heldTooltip?.textContent).toBe('Sign-in help');
        expect(heldTooltip?.style.left).toBe('20px');
        expect(heldTooltip?.style.top).toBe('40px');
        expect(copy?.textContent).not.toContain('Hidden help');
        expect(copy?.querySelector('input')?.scrollLeft).toBe(liveInput.scrollLeft);
        const heldSpinner = copy?.querySelector('[data-spinner]');
        assert(heldSpinner);
        expect(getComputedStyle(heldSpinner).transform).toBe('translateX(-40px)');
        expect(container.querySelector('button')?.textContent).toBe('First time here');
        await act(async () => { await vi.dynamicImportSettled(); });
        await act(async () => land());
        expect(copies).toEqual([copy]);
        expect(applyHome).toHaveBeenCalledTimes(1);
        expect(isHomeArrivalMotionPending()).toBe(true);
        expect(container.querySelector('button')).toBeNull();
        expect([...document.body.querySelectorAll('[role="tooltip"]')]).toEqual([heldTooltip]);
        expect(frozenEffects).toHaveLength(0);
        expect(copy?.isConnected).toBe(true);
        await act(async () => presentHome());
        expect(container.querySelector('h1')?.textContent).toBe('Home');
        expect(frozenEffects).toHaveLength(0);
        await paintFrame();
        expect(frozenEffects).toHaveLength(0);
        expect(copy?.isConnected).toBe(true);
        assert(reportStageRendererReady, 'The renderer starts warming while the workflow is mounted');
        await act(async () => reportStageRendererReady?.());
        await paintFrame();
        const dissolve = frozenEffects.find(effect => effect.frames.some(frame => frame.clipPath));
        assert(dissolve, 'The backed step leaves through the digit dissolve');
        expect(dissolve.frames[0]?.opacity).toBe(1);
        expect(dissolve.frames.at(-1)?.opacity).toBe(0);
        expect(dissolve.duration).toBeLessThan(1_050);
        if (stageMotion?.kind !== 'transition') throw new Error('Expected the outgoing dissolve with Home in place');
        const arrival = stageMotion;
        await act(async () => dissolve.animation.onfinish?.());
        expect(copy?.isConnected).toBe(false);
        expect(stageMotion).toBe(arrival);
        expect(isHomeArrivalMotionPending()).toBe(true);
        await act(async () => skipStepMotion());
        expect(isHomeArrivalMotionPending()).toBe(false);
    } finally {
        stageRendererWaiting = false;
        reportStageRendererReady = undefined;
        observer.disconnect();
        await act(async () => root.unmount());
        container.remove();
        rect.mockRestore();
        Object.defineProperty(HTMLElement.prototype, 'animate', { configurable: true, value: previousAnimate });
        if (previousGetAnimations) Object.defineProperty(HTMLElement.prototype, 'getAnimations', previousGetAnimations);
        else Reflect.deleteProperty(HTMLElement.prototype, 'getAnimations');
        setReducedMotionPreferenceOverride(null);
        vi.unstubAllGlobals();
    }
});

// A phone lands on its Session list, where the layer named "home" never mounts.
it('takes the held sign-in step away when another page stands where Home would', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('CSS', { escape: (id: string) => id });
    vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 390, 844));
    const previousAnimate = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'animate');
    const fades: Array<{ element: HTMLElement; onfinish: (() => void) | null; cancel(): void }> = [];
    Object.defineProperty(HTMLElement.prototype, 'animate', { configurable: true, value(this: HTMLElement) {
        const fade = { element: this, onfinish: null, cancel() {} };
        fades.push(fade);
        return fade;
    } });
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    const heldCopy = () => document.body.querySelector<HTMLElement>('[aria-hidden="true"][style*="position: fixed"]');
    let land: () => void;
    let decide: () => void;
    function SessionsPage() {
        const [decided, setDecided] = React.useState(false);
        decide = () => setDecided(true);
        useArrivalOnAnotherPage(decided);
        return <h1>Sessions</h1>;
    }
    function Journey() {
        const [signedIn, setSignedIn] = React.useState(false);
        land = () => resolvePostAuthLanding({ replace: () => setSignedIn(true) });
        return <StepMotionStage>{signedIn ? <SessionsPage /> : (
            <StepMotionLayer layerKey="workflow">
                <h1>Your recovery key</h1><button>Restore</button>
            </StepMotionLayer>
        )}</StepMotionStage>;
    }
    try {
        await act(async () => root.render(<Journey />));
        await act(async () => { await vi.dynamicImportSettled(); });
        await act(async () => land());
        expect(heldCopy()?.textContent).toContain('Your recovery key');
        expect(isHomeArrivalMotionPending()).toBe(true);
        await act(async () => decide());
        await vi.waitFor(() => expect(fades.some(fade => fade.element === heldCopy())).toBe(true));
        await act(async () => fades.find(fade => fade.element === heldCopy())?.onfinish?.());
        expect(heldCopy()).toBeNull();
        expect(isHomeArrivalMotionPending()).toBe(false);
        expect(container.textContent).toContain('Sessions');
    } finally {
        await act(async () => root.unmount());
        container.remove();
        rect.mockRestore();
        if (previousAnimate) Object.defineProperty(HTMLElement.prototype, 'animate', previousAnimate);
        else Reflect.deleteProperty(HTMLElement.prototype, 'animate');
        vi.unstubAllGlobals();
    }
});
