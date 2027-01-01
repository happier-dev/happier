// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { View } from 'react-native';
import { useSharedValue } from 'react-native-reanimated';
import { UnistylesRuntime } from 'react-native-unistyles';
import { afterEach, expect, it, vi } from 'vitest';

import { ComposerKeyboardProvider } from '@/components/sessions/keyboardAvoidance/ComposerKeyboardContext';
import { PlanCard } from '@/components/sessions/plans/PlanCard';
import type { PlanCardModel } from '@/components/sessions/plans/planCardModel';
import { createWebDomScrollObservation } from '@/components/sessions/transcript/viewport/driver/webDomObservation';
import { installWebLayoutBridge, measureWebLayout } from '@/dev/testkit/render/measureWebLayout';
import { TranscriptListShell } from './TranscriptListShell';
import { resolveMainTranscriptListShellFrame } from './transcriptListShellCapabilities';

vi.mock('react-native', async () =>
    (await import('@/dev/testkit/render/measureWebLayout')).createReactNativeWebLayoutMock(),
);
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('react-native-reanimated', async () => (await import('@/dev/testkit/mocks/reanimated')).createReanimatedWebHostsMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
installWebLayoutBridge();
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** The browser's observer over the measured boxes: it reports a target when its seen part crosses a threshold. */
const observers = new Set<BoxIntersectionObserver>();
class BoxIntersectionObserver {
    private readonly targets = new Map<Element, number | null>();
    constructor(private readonly callback: IntersectionObserverCallback, private readonly options: IntersectionObserverInit = {}) { observers.add(this); }
    observe(target: Element) { this.targets.set(target, null); }
    unobserve(target: Element) { this.targets.delete(target); }
    disconnect() { this.targets.clear(); observers.delete(this); }
    takeRecords() { return []; }
    deliver() {
        const inset = Number.parseFloat((this.options.rootMargin ?? '0px').split(' ')[2] ?? '0');
        const root = this.options.root instanceof Element ? this.options.root.getBoundingClientRect() : null;
        const thresholds = [this.options.threshold ?? 0].flat();
        const crossed = [...this.targets].flatMap(([target, before]) => {
            const box = target.getBoundingClientRect();
            const seen = Math.min(box.bottom, (root?.bottom ?? innerHeight) + inset) - Math.max(box.top, root?.top ?? 0);
            const ratio = box.height > 0 ? Math.max(0, seen) / box.height : 0;
            const now = seen < 0 ? 0 : 1 + thresholds.filter(threshold => ratio >= threshold).length;
            this.targets.set(target, now);
            return now === before ? [] : [{ target, intersectionRatio: ratio, isIntersecting: seen >= 0, boundingClientRect: box } as IntersectionObserverEntry];
        });
        if (crossed.length) this.callback(crossed, this as unknown as IntersectionObserver);
    }
}

const shots = process.env.HAPPIER_WEB_LAYOUT_SHOTS;
const noop = () => {};
const model: PlanCardModel = {
    lead: { mark: null, name: 'Claude' },
    content: { text: 'Get the stall ready for the fair.', groups: [], watchOut: [], checks: [],
        steps: Array.from({ length: 14 }, (_, index) => ({ id: `s${index}`, title: `Step ${index + 1}`, detail: 'Name and price, readable from far away' })) },
    options: [], primary: 'start', state: { kind: 'waiting' }, onStart: noop, onSave: noop, onDecline: noop, onEdit: async () => true,
};
const ROWS = [{ id: 'before', height: 500 }, { id: 'plan', height: 0 }, { id: 'after', height: 900 }];

function Transcript({ width, height }: Readonly<{ width: number; height: number }>) {
    const zero = useSharedValue(0);
    const still = useSharedValue(false);
    return <ComposerKeyboardProvider layout={{
        availablePanelHeight: zero, bottomInset: zero, composerHeight: zero, isKeyboardLiftSuppressed: still, keyboardHeightForInset: zero,
        keyboardHeightLive: zero, keyboardProgress: zero, listBottomInset: zero, setComposerMeasuredHeight: noop,
    }}>
        <View testID="transcript" style={{ width, height }}>
            <TranscriptListShell<typeof ROWS[number]> data={ROWS} dataKey="plan-foot" keyExtractor={row => row.id}
                webDomObservation={createWebDomScrollObservation()}
                frame={resolveMainTranscriptListShellFrame({ platformOS: 'web', legendInitialScrollAtEnd: false, shortContentAt: 'start' })}
                renderItem={({ item }) => item.id === 'plan'
                    ? <View style={{ paddingHorizontal: 16, width: '100%', maxWidth: 800, alignSelf: 'center' }}><PlanCard model={model} /></View>
                    : <View testID={item.id} style={{ height: item.height }} />}
                jumpToBottom={{ count: 1, onPress: noop }} />
        </View>
    </ComposerKeyboardProvider>;
}

let dispose: (() => Promise<void>) | null = null;
afterEach(async () => { await dispose?.(); dispose = null; });

// 1 January: the round jump button covered "Start work" of a waiting plan for as long as its card reached past the edge.
it.each([
    { width: 390, height: 600, theme: 'light' }, { width: 390, height: 600, theme: 'dark' }, { width: 1440, height: 700, theme: 'light' },
] as const)('keeps the jump button 12 px above a plan\'s answers while they stand at the edge ($width $theme)', async ({ width, height, theme }) => {
    vi.stubGlobal('IntersectionObserver', BoxIntersectionObserver);
    UnistylesRuntime.setTheme(theme);
    const host = document.body.appendChild(document.createElement('div'));
    const root = createRoot(host);
    dispose = async () => { await act(async () => root.unmount()); host.remove(); };
    Object.assign(window, { innerWidth: width, innerHeight: height });
    await act(async () => { window.dispatchEvent(new Event('resize')); root.render(<Transcript width={width} height={height} />); });
    const look = (name: string) => measureWebLayout(document.body, {
        viewport: { width, height }, edgeProbeTestIds: ['plan-card-start', 'plan-card-save'],
        settle: replay => act(async () => { await replay(); for (const observer of [...observers]) observer.deliver(); }),
        ...(shots ? { screenshotPath: `${shots}/${name}-${width}-${theme}.png` } : {}),
    });
    await look('first');
    let scroller = document.querySelector<HTMLElement>('[data-testid="plan-card"]')!.parentElement!;
    while (!/auto|scroll/.test(getComputedStyle(scroller).overflowY)) scroller = scroller.parentElement!;
    let answers = document.querySelector<HTMLElement>('[data-testid="plan-card-start"]')!;
    while (getComputedStyle(answers).position !== 'sticky') answers = answers.parentElement!;
    answers.setAttribute('data-testid', 'answers');
    const scrollTo = async (top: number, name: string) => {
        await act(async () => { scroller.scrollTop = top; scroller.dispatchEvent(new Event('scroll')); });
        const layout = await look(name);
        return { foot: layout.rect('answers'), jump: layout.rect('transcript-jump-to-bottom-keyboard-offset'), start: layout.rect('plan-card-start') };
    };

    const stuck = await scrollTo(300, 'stuck');
    expect(stuck.foot.bottom, 'the answers stand at the edge').toBeCloseTo(height, 0);
    expect(stuck.foot.top - stuck.jump.bottom).toBeCloseTo(12, 0);
    expect(stuck.start.receivesPointerAtEdges).toEqual({ left: true, right: true, top: true, bottom: true });

    // Where the card's own end stands `rest` above the edge.
    const end = 300 + document.querySelector('[data-testid="plan-card"]')!.getBoundingClientRect().bottom - height;
    for (const rest of [20, 45]) {
        const resting = await scrollTo(end + rest, `rest${rest}`);
        expect(height - resting.foot.bottom).toBeGreaterThan(rest - 2);
        expect(resting.foot.top - resting.jump.bottom).toBeCloseTo(12, 0);
        expect(resting.start.receivesPointerAtEdges).toEqual({ left: true, right: true, top: true, bottom: true });
    }

    // Scrolled back up slowly, the last steps before the foot stands at the edge again count too.
    for (const rest of [14, 7, 0]) {
        const returning = await scrollTo(end + rest, `back${rest}`);
        expect(returning.foot.top - returning.jump.bottom, `${rest} px above the edge`).toBeCloseTo(12, 0);
    }

    const past = await scrollTo(end + 120, 'past');
    expect(height - past.jump.bottom, 'its own place again').toBeCloseTo(12, 0);
});
