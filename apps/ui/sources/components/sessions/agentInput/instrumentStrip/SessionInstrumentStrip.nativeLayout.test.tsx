import * as React from 'react';
import { View } from 'react-native';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';
import { layOutNative, nativeBox, type NativeLayoutBox, type NativeRowBases } from '@/dev/testkit/render/layOutNative';
import { getStorage } from '@/sync/domains/state/storage';
import { preloadTranslations, setPreferredLanguageFromSettings, t } from '@/text';

/** The composer's status row as a phone or tablet App lays it out; the browser's half is `SessionInstrumentStrip.webLayout`. */

vi.mock('react-native', async () => {
    const { createReactNativeNativeMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeNativeMock({ platformOS: 'android' });
});

// The Session store is the boundary: the strip shows three changed files.
vi.mock('./useInstrumentStripModel', async (importOriginal) => {
    const actual = await importOriginal<typeof import('./useInstrumentStripModel')>();
    return { ...actual, useInstrumentStripModel: () => ({ context: null, refreshContextUsage: () => {},
        git: { hasLineChanges: false, hasAnyChanges: true, isComplete: true, linesAdded: 0, linesRemoved: 0, changedFiles: 3 } }) };
});

const { SessionInstrumentStrip } = await import('./SessionInstrumentStrip');

const LINE_HEIGHT = 18;

type Sentence = Readonly<{ text: string; action?: string; wrapText?: boolean; wrapAction?: boolean }>;

async function mountStrip(textScale = 1) {
    await act(async () => { getStorage().getState().applyLocalSettings({ uiFontScale: textScale }, { persist: false }); });
    const strip = (width: number, { text, action, ...status }: Sentence) => (
        <View testID="frame" style={{ width }}>
            <SessionInstrumentStrip
                onGitPress={() => {}}
                connectionStatus={{ text, color: '#888', dotColor: '#888', ...status,
                    ...(action ? { action: { label: action, onPress: () => {} } } : {}) }}
                statusRegions={[{ node: <View testID="region" style={{ width: 75, height: 16 }} /> }]}
            />
        </View>
    );
    const bases: NativeRowBases = new WeakMap();
    const reported = new WeakMap<object, string>();
    let screen: Awaited<ReturnType<typeof renderScreen>> | null = null;
    return async (width: number, sentence: Sentence): Promise<(testID: string) => NativeLayoutBox> => {
        if (screen) await act(async () => { screen!.tree.update(strip(width, sentence)); });
        else screen = await renderScreen(strip(width, sentence));
        for (let pass = 0; pass < 12; pass += 1) {
            const boxes = layOutNative(screen.root, { page: { width }, lineHeight: LINE_HEIGHT * textScale, characterWidth: 6 * textScale, bases });
            // A view reports its box when it is new or changed, as the platform does.
            const changed = [...boxes].filter(([instance, box]) => {
                if (typeof instance.props.onLayout !== 'function' || reported.get(instance) === JSON.stringify(box)) return false;
                reported.set(instance, JSON.stringify(box));
                return true;
            });
            if (changed.length === 0) return (testID) => nativeBox(boxes, testID);
            await act(async () => {
                for (const [instance, box] of changed) instance.props.onLayout({ nativeEvent: { layout: { ...box, x: box.left, y: box.top } } });
            });
        }
        throw new Error('The strip never came to rest');
    };
}

describe('the composer status line in a phone or tablet App', () => {
    afterEach(async () => {
        await setPreferredLanguageFromSettings('en');
        await act(async () => { getStorage().getState().applyLocalSettings({ uiFontScale: 1 }, { persist: false }); });
    });

    describe.each([['en', 1], ['en', 1.3], ['de', 1], ['de', 1.3]] as const)('%s at text size %f', (language, textScale) => {
        it.each([
            ['stands there from the first frame', [359]],
            ['gets narrow because a file opens beside the Session', [712, 359]],
            ['stands on a phone', [358]],
            ['stands in a narrow column', [300]],
        ] as const)('reads a stopped Session\'s sentence in two lines over its action and the files when the strip %s', async (_when, widths) => {
            await preloadTranslations(language);
            await setPreferredLanguageFromSettings(language);
            const lay = await mountStrip(textScale);
            const stopped = { text: t('sessionInfo.inactiveNextMessageCanRestart'), action: t('sessionInfo.keepSessionStopped'), wrapText: true };
            let at = await lay(widths[0], stopped);
            for (const width of widths.slice(1)) at = await lay(width, stopped);
            const sentence = at('agent-input-connection-status-text');
            expect(sentence.height).toBeLessThanOrEqual(Math.ceil(2 * LINE_HEIGHT * textScale));
            for (const id of ['agent-input-connection-recovery', 'session-instrument-git']) {
                const entry = at(id);
                expect(entry.height).toBeLessThanOrEqual(LINE_HEIGHT * textScale + 4);
                expect(entry.left + entry.width).toBeLessThanOrEqual(widths.at(-1)!);
                expect(entry.left >= sentence.left + sentence.width || entry.top >= sentence.top + sentence.height).toBe(true);
            }
        });
    });

    it('goes back to one line when the strip gets wide again', async () => {
        const lay = await mountStrip();
        const stopped = { text: t('sessionInfo.inactiveNextMessageCanRestart'), action: t('sessionInfo.keepSessionStopped'), wrapText: true };
        const wide = await lay(712, stopped);
        const before = ['frame', 'agent-input-connection-status-text', 'agent-input-connection-recovery', 'session-instrument-git'].map(wide);
        await lay(359, stopped);
        const again = await lay(712, stopped);
        expect(['frame', 'agent-input-connection-status-text', 'agent-input-connection-recovery', 'session-instrument-git'].map(again)).toEqual(before);
    });

    it('puts a long action under the sentence it belongs to', async () => {
        const lay = await mountStrip();
        const at = await lay(358, { text: 'This computer can’t start the Session any more.', action: 'New session with same setup', wrapAction: true });
        const sentence = at('agent-input-connection-status-text');
        expect(sentence.height).toBeLessThanOrEqual(3 * LINE_HEIGHT);
        expect(at('agent-input-connection-recovery').top).toBeGreaterThanOrEqual(sentence.top + sentence.height);
    });

    it('stands over the files at the accessibility text sizes, also without an action', async () => {
        const lay = await mountStrip(1.6);
        const at = await lay(359, { text: 'The computer this Session runs on is offline.' });
        const sentence = at('agent-input-connection-status-text');
        expect(sentence.height).toBeLessThanOrEqual(Math.ceil(2 * LINE_HEIGHT * 1.6));
        expect(at('session-instrument-git').top).toBeGreaterThanOrEqual(sentence.top + sentence.height);
    });
});
