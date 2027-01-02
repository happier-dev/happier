/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { buildVoicePresenceFixture } from '@/components/dev/voicePresence/voicePresenceFixtures';
import { getStorage } from '@/sync/domains/state/storage';

import { VoiceIsland } from './VoiceIsland';
import { VoicePresenceFloat } from './VoicePresenceFloat';

vi.mock('react-native', async () => vi.importActual('react-native-web'));
vi.mock('react-native-reanimated', async () => (await import('@/dev/testkit/mocks/reanimated')).createReanimatedWebHostsMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// The browser's layout: the float's host and the Island. jsdom has none.
const MARK = { left: 608, top: 720, right: 648, bottom: 760 };
const BODY = { x: 760, y: 740 };
const boxOf = (element: Element) => element.getAttribute('data-testid') === 'island-float' ? { width: 1440, height: 900 } : { width: 330, height: 56 };
class ImmediateResizeObserver {
    constructor(private readonly callback: (entries: readonly { target: Element }[]) => void) {}
    observe(target: Element) { this.callback([{ target }]); }
    unobserve() {}
    disconnect() {}
}

type PointerKind = 'mouse' | 'touch';

describe('VoiceIsland on the web, held to talk', () => {
    let root: Root;
    let host: HTMLElement;
    let islandX: () => number;
    let wasEnabled: boolean;
    const held = { ready: Promise.resolve(true), release: vi.fn(async () => {}), cancel: vi.fn(async () => {}) };
    const beginHoldToTalk = vi.fn(() => held);
    const onPrimaryAction = vi.fn();
    const onOpenSection = vi.fn();
    const setHoldEnabled = (enabled: boolean) => act(async () => { getStorage().setState(state => ({
        localSettings: { ...state.localSettings, voiceHoldToTalkEnabled: enabled },
    })); });

    beforeEach(async () => {
        vi.useFakeTimers();
        vi.stubGlobal('ResizeObserver', ImmediateResizeObserver);
        vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (this: HTMLElement) { return boxOf(this).width; });
        vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) { return boxOf(this).height; });
        vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(() =>
            ({ ...MARK, x: MARK.left, y: MARK.top, width: 40, height: 40, toJSON: () => ({}) }));
        Object.assign(HTMLElement.prototype, { setPointerCapture() {}, releasePointerCapture() {} });
        for (const spy of [held.release, held.cancel, beginHoldToTalk, onPrimaryAction, onOpenSection]) spy.mockClear();
        wasEnabled = getStorage().getState().localSettings.voiceHoldToTalkEnabled;
        host = document.createElement('div');
        document.body.append(host);
        root = createRoot(host);
    });
    afterEach(async () => {
        await act(async () => root.unmount());
        host.remove();
        await setHoldEnabled(wasEnabled);
        vi.useRealTimers();
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });

    async function show(phone: boolean, holdEnabled = true) {
        await setHoldEnabled(holdEnabled);
        const voice = { ...buildVoicePresenceFixture('listening'), canHoldToTalk: true, beginHoldToTalk, onPrimaryAction };
        const anchorRef = React.createRef<React.ComponentRef<typeof import('react-native').View>>();
        await act(async () => root.render(
            <VoicePresenceFloat width={330} height={56} restingBottomInset={60} edgeInset={14} minimumTop={60} anchors="island" testID="island-float">
                {(render) => {
                    islandX = () => render.translateX.get();
                    return <VoiceIsland voice={voice} phone={phone} width={330} anchorRef={anchorRef} sectionOpen={false} onOpenSection={onOpenSection}
                        shouldSuppressPress={render.shouldSuppressPress} onHoldStart={render.yieldPress} />;
                }}
            </VoicePresenceFloat>));
        await act(async () => { await vi.advanceTimersByTimeAsync(50); });
    }
    const element = (testID: string) => {
        const found = [...host.querySelectorAll<HTMLElement>(`[data-testid="${testID}"]`)].at(-1);
        if (!found) throw new Error(`no ${testID}`);
        return found;
    };

    /** The browser's own events for one pointer: its pointer events, and the mouse or touch events beside them. */
    const fire = (target: HTMLElement, type: 'down' | 'move' | 'up', kind: PointerKind, x: number, y: number) => act(async () => {
        const point = { clientX: x, clientY: y, screenX: x, screenY: y };
        const common = { bubbles: true, cancelable: true, button: type === 'move' ? -1 : 0, buttons: type === 'up' ? 0 : 1, ...point };
        target.dispatchEvent(Object.assign(new MouseEvent(`pointer${type}`, common), { pointerId: 7, pointerType: kind, isPrimary: true }));
        if (kind === 'mouse') {
            target.dispatchEvent(new MouseEvent(`mouse${type}`, { ...common, button: 0 }));
            return;
        }
        const touch = { identifier: 1, target, pageX: x, pageY: y, force: 1, ...point };
        const down = type === 'up' ? [] : [touch];
        target.dispatchEvent(Object.assign(new Event(`touch${type === 'down' ? 'start' : type === 'up' ? 'end' : 'move'}`, { bubbles: true, cancelable: true }),
            { touches: down, targetTouches: down, changedTouches: [touch] }));
    });
    const click = (target: HTMLElement) => act(async () => { target.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 })); });
    const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

    const windows = [
        { phone: false, kind: 'mouse' }, { phone: false, kind: 'touch' }, { phone: true, kind: 'mouse' }, { phone: true, kind: 'touch' },
    ] as const;

    it.each(windows)('a press on the mark talks and its release there sends, with the call going on (phone: $phone, $kind)', async ({ phone, kind }) => {
        await show(phone);
        const mark = element('voice-island-mark');
        const resting = islandX();
        expect(resting).toBeGreaterThan(14);
        await fire(mark, 'down', kind, 628, 740);
        await wait(900);
        expect(beginHoldToTalk).toHaveBeenCalledOnce();
        await fire(mark, 'move', kind, 634, 744);
        expect(islandX()).toBe(resting);
        expect(held.release).not.toHaveBeenCalled();
        await fire(mark, 'up', kind, 634, 744);
        await click(mark);
        expect(held.release).toHaveBeenCalledOnce();
        expect(held.cancel).not.toHaveBeenCalled();
        expect(onPrimaryAction).not.toHaveBeenCalled();
    });

    it.each(windows)('sliding off the mark drops the words and leaves the Island where it stands (phone: $phone, $kind)', async ({ phone, kind }) => {
        await show(phone);
        const mark = element('voice-island-mark');
        const resting = islandX();
        await fire(mark, 'down', kind, 628, 740);
        await wait(900);
        await fire(mark, 'move', kind, 738, 740);
        expect(islandX()).toBe(resting);
        await fire(mark, 'up', kind, 738, 740);
        await wait(900);
        expect(islandX()).toBe(resting);
        expect(held.cancel).toHaveBeenCalledOnce();
        expect(held.release).not.toHaveBeenCalled();
        expect(onPrimaryAction).not.toHaveBeenCalled();
    });

    it.each(windows)('a tap on the mark is still the call\'s own press, with and without the hold (phone: $phone, $kind)', async ({ phone, kind }) => {
        for (const [index, holdEnabled] of [true, false].entries()) {
            await show(phone, holdEnabled);
            const mark = element('voice-island-mark');
            await fire(mark, 'down', kind, 628, 740);
            await wait(80);
            await fire(mark, 'up', kind, 628, 740);
            await click(mark);
            await wait(900);
            expect(onPrimaryAction).toHaveBeenCalledTimes(index + 1);
        }
        expect(beginHoldToTalk).not.toHaveBeenCalled();
    });

    it.each(windows)('its body still moves it, and the next hold on the mark talks (phone: $phone, $kind)', async ({ phone, kind }) => {
        await show(phone);
        const body = element('voice-island-body');
        const resting = islandX();
        await fire(body, 'down', kind, BODY.x, BODY.y);
        await fire(body, 'move', kind, BODY.x - 110, BODY.y);
        expect(islandX()).toBe(resting - 110);
        // The float captured the pointer, so no click reaches the body.
        await fire(body, 'up', kind, BODY.x - 110, BODY.y);
        await wait(900);
        expect(onOpenSection).not.toHaveBeenCalled();

        const mark = element('voice-island-mark');
        await fire(mark, 'down', kind, 628, 740);
        await wait(900);
        await fire(mark, 'up', kind, 628, 740);
        expect(beginHoldToTalk).toHaveBeenCalledOnce();
        expect(held.release).toHaveBeenCalledOnce();
    });

    it('moves by its mark too while the hold is off', async () => {
        await show(false, false);
        const mark = element('voice-island-mark');
        const resting = islandX();
        await fire(mark, 'down', 'mouse', 628, 740);
        await fire(mark, 'move', 'mouse', 518, 740);
        expect(islandX()).toBe(resting - 110);
    });
});
