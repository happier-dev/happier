/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { installModalComponentCommonModuleMocks } from './modalComponentTestHelpers';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const viewport = vi.hoisted(() => ({ width: 1440, height: 900, scale: 1, fontScale: 1 }));
installModalComponentCommonModuleMocks({
    reactNative: async () => {
        const { getVitestNodeBuiltin } = await import('@/dev/vitestNodeBuiltins');
        const { createRequire } = getVitestNodeBuiltin<Pick<typeof import('node:module'), 'createRequire'>>('node:module');
        // The real RNW DOM hosts and modal logic run beneath the platform geometry boundary.
        const native = await vi.importActual<typeof import('react-native-web')>(createRequire(import.meta.url).resolve('react-native-web'));
        return { ...native, Dimensions: { ...native.Dimensions, get: () => viewport,
            addEventListener: native.Dimensions.addEventListener.bind(native.Dimensions) }, useWindowDimensions: () => viewport };
    },
});
vi.mock('@/utils/web/radixCjs', async () => (await import('@/dev/testkit/mocks/radixCjs')).createRadixCjsRealModule());
vi.mock('react-native-keyboard-controller', async () => ({
    KeyboardAvoidingView: (await vi.importActual<typeof import('react-native-web')>('react-native-web')).View,
}));

const { CustomModal } = await import('./CustomModal');
const { useSheetDismiss } = await import('./card/sheetDragDismiss');
const { motionTokens } = await import('@/components/ui/motion/motionTokens');
const { setReducedMotionPreferenceOverride } = await import('@/hooks/ui/useReducedMotionPreference');

function Form() { return <input data-testid="held-draft" defaultValue="Keep this draft" />; }
const formProps = {};
const config = (contentReady: boolean) => ({
    id: 'held-connect', type: 'custom' as const, component: Form, props: formProps,
    chrome: { kind: 'card' as const, title: 'Connect', contentReady, testID: 'held-card',
        phonePresentation: 'sheet' as const, scrollHost: 'bounded' as const },
});

afterEach(() => {
    viewport.width = 1440;
    setReducedMotionPreferenceOverride(null);
    vi.restoreAllMocks();
});

it('explains the held form with one visible localized loading line while keeping the form inaccessible', async () => {
    const host = document.body.appendChild(document.createElement('div'));
    const root = createRoot(host);
    try {
        await act(async () => root.render(<CustomModal visible onClose={() => {}} config={config(false)} />));
        const progress = document.querySelector<HTMLElement>('[role="progressbar"]')!;
        expect(progress).not.toBeNull();
        expect(progress.textContent?.trim()).toBe(progress.getAttribute('aria-label'));
        const card = document.querySelector<HTMLElement>('[data-testid="held-card"]')!;
        expect(card.getAttribute('aria-hidden')).toBe('true');
        expect(card.inert).toBe(true);
    } finally {
        await act(async () => root.unmount());
        host.remove();
    }
});

it.each(['Escape', 'backdrop'] as const)('dismisses the held form through %s', async (action) => {
    const host = document.body.appendChild(document.createElement('div'));
    const root = createRoot(host);
    const close = vi.fn();
    try {
        await act(async () => root.render(<CustomModal visible onClose={close} config={config(false)} />));
        await act(async () => {
            if (action === 'Escape') document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
            else document.querySelector<HTMLElement>('[role="dialog"]')!.click();
        });
        expect(close).toHaveBeenCalledOnce();
    } finally {
        await act(async () => root.unmount());
        host.remove();
    }
});

it.each([
    { width: 1440, anchored: false },
    { width: 1440, anchored: true },
    { width: 390, anchored: false },
])('goes back one flow step at $width px (anchored=$anchored), then closes on Escape', async ({ width, anchored }) => {
    viewport.width = width;
    const host = document.body.appendChild(document.createElement('div'));
    const root = createRoot(host);
    const close = vi.fn();
    const back = vi.fn();
    const escape = () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    try {
        const base = config(true);
        const initial = { ...base, chrome: {
            ...base.chrome, ...(anchored ? { anchor: { kind: 'rect' as const, rect: { left: 80, top: 80, width: 32, height: 24 } } } : {}),
        } };
        await act(async () => root.render(<CustomModal visible onClose={close} config={{
            ...initial, chrome: { ...initial.chrome, header: 'question', back: { onPress: back, testID: 'flow-back' } },
        }} />));
        await act(async () => {
            if (width === 390) document.querySelector<HTMLElement>('[data-testid="flow-back-head"]')!.click();
            else escape();
        });
        expect(back).toHaveBeenCalledOnce();
        expect(close).not.toHaveBeenCalled();
        await act(async () => root.render(<CustomModal visible onClose={close} config={initial} />));
        await act(async () => { escape(); });
        expect(close).toHaveBeenCalledOnce();
    } finally {
        await act(async () => root.unmount());
        host.remove();
    }
});

it.each([
    { width: 1440, reducedMotion: false },
    { width: 390, reducedMotion: false },
    { width: 390, reducedMotion: true },
])('reveals the settled $width form through canonical motion, reduced=$reducedMotion, without remounting its draft', async ({ width, reducedMotion }) => {
    viewport.width = width;
    setReducedMotionPreferenceOverride(reducedMotion);
    const host = document.body.appendChild(document.createElement('div'));
    const root = createRoot(host);
    const runs: { target: HTMLElement; frames: Keyframe[]; options: KeyframeAnimationOptions }[] = [];
    // WAAPI and geometry are browser boundaries; the motion and card owners remain real.
    const originalAnimate = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'animate');
    Object.defineProperty(HTMLElement.prototype, 'animate', { configurable: true, value: function (this: HTMLElement, frames: Keyframe[], options: KeyframeAnimationOptions) {
        runs.push({ target: this, frames, options });
        return { playState: 'finished', cancel: () => {} } as unknown as Animation;
    } });
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ height: 320 } as DOMRect);
    try {
        await act(async () => root.render(<CustomModal visible onClose={() => {}} config={config(false)} />));
        const card = document.querySelector<HTMLElement>('[data-testid="held-card"]')!;
        const draft = document.querySelector<HTMLInputElement>('[data-testid="held-draft"]')!;
        expect(runs.filter(run => run.target === card)).toHaveLength(0);
        draft.value = 'Draft from before readiness';
        runs.length = 0;
        await act(async () => root.render(<CustomModal visible onClose={() => {}} config={config(true)} />));
        expect(document.querySelector('[data-testid="held-draft"]')).toBe(draft);
        expect(draft.value).toBe('Draft from before readiness');
        expect(document.querySelector('[role="progressbar"]')).toBeNull();
        expect(card.inert).toBe(false);
        const reveal = runs.filter(run => run.target === card);
        if (reducedMotion) expect(reveal).toHaveLength(0);
        else {
            expect(reveal).toHaveLength(1);
            expect(reveal[0]!.options.duration).toBe(motionTokens.overlay.modal.enterMs);
            expect(reveal[0]!.frames[0]!.transform).not.toBe(reveal[0]!.frames[1]!.transform);
            if (width === 390) expect(reveal[0]!.frames[0]!.transform).toContain('translate(0px, 320px) scale(1)');
        }
    } finally {
        await act(async () => root.unmount());
        if (originalAnimate) Object.defineProperty(HTMLElement.prototype, 'animate', originalAnimate);
        else delete (HTMLElement.prototype as Partial<HTMLElement>).animate;
        host.remove();
    }
});

it('tells a phone sheet drawn by a retained body whether closing was refused, so a dragged sheet can return', async () => {
    viewport.width = 390;
    const host = document.body.appendChild(document.createElement('div'));
    const root = createRoot(host);
    const close = vi.fn();
    const guard = vi.fn<() => Promise<boolean>>().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    let dismiss: ReturnType<typeof useSheetDismiss> = null;
    function Draft() { dismiss = useSheetDismiss(); return null; }
    try {
        await act(async () => root.render(<CustomModal visible onClose={close}
            config={{ ...config(true), component: Draft, onDismissRequest: guard }} />));
        let answer: unknown;
        await act(async () => { answer = await dismiss!(); });
        expect(answer).toBe(false);
        expect(close).not.toHaveBeenCalled();
        await act(async () => { answer = await dismiss!(); });
        expect(answer).toBe(true);
        expect(close).toHaveBeenCalledOnce();
    } finally {
        await act(async () => root.unmount());
        host.remove();
    }
});
