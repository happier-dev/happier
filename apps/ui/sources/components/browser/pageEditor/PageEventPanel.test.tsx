// @vitest-environment jsdom
import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { act, renderScreen, standardCleanup } from '@/dev/testkit';
import type { PageEditorEntry, PageEditorOperationResult } from '@/sync/domains/browser/pageEdits/types';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());

const { readPresentationNotice } = await import('@/components/sessions/presentation/presentationNotices');
const { PageEventPanel } = await import('./PageEventPanel');
const { usePageEditorScreen } = await import('./pageEditorScreen');
const { createTestPage, pagePart } = await import('./pageEditorTestEditor.testHelpers');

afterEach(standardCleanup);

function open(page: ReturnType<typeof createTestPage>, onPublish: (name: string) => Promise<PageEditorOperationResult> = async () => ({ kind: 'ok' }), counted: React.ComponentProps<typeof PageEventPanel>['counted'] = () => null, event?: React.ComponentProps<typeof PageEventPanel>['event'], onFind?: React.ComponentProps<typeof PageEventPanel>['onFind'], phone = false, onCheckAddress = () => {}, address = 'https://littlekiln.example/shop/teapot') {
    function Panel() {
        const screen = usePageEditorScreen(page.useEditor());
        return <PageEventPanel screen={screen} phone={phone} path="/shop/teapot" address={address} onCheckAddress={onCheckAddress} counted={counted} event={event} onFind={onFind} onCancel={() => {}} onPublish={onPublish} />;
    }
    return renderScreen(<Panel />);
}
const rules = (page: ReturnType<typeof createTestPage>) => page.entries().flatMap((entry) => entry.payload.kind === 'event' ? [entry.payload.rule] : []);

describe('saying what is counted', () => {
    const named = { name: 'When somebody asks about a piece' };

    it('points at the part that was described, under the words the person used', async () => {
        const page = createTestPage([], [pagePart('.buy'), pagePart('.ask', { words: 'Ask about this piece' })]);
        const asked: string[] = [];
        const names: string[] = [];
        const screen = await open(page, async (name) => { names.push(name); return { kind: 'ok' }; }, undefined, named, async (sentence) => { asked.push(sentence); return { kind: 'part', listed: 1, seen: false, agent: 'Claude' }; });
        expect(asked).toEqual(['When somebody asks about a piece']);
        expect(rules(page)).toEqual([expect.objectContaining({ kind: 'press', name: 'ask_about_this_piece_pressed', targets: [expect.objectContaining({ selector: '.ask' })] })]);
        await screen.pressByTestIdAsync('page-event.publish');
        expect(names).toEqual(['When somebody asks about a piece']);
    });

    it('keeps the part the person presses while the page is still searched', async () => {
        const page = createTestPage([], [pagePart('.ask')]);
        let answer: ((found: { kind: 'part'; listed: number; seen: boolean; agent: string }) => void) | undefined;
        let stopped: AbortSignal | undefined;
        await open(page, undefined, undefined, named, (_sentence, signal) => { stopped = signal; return new Promise((resolve) => { answer = resolve; }); });
        await act(async () => page.press(pagePart('.buy')));
        expect(stopped?.aborted).toBe(true);
        await act(async () => answer?.({ kind: 'part', listed: 0, seen: false, agent: 'Claude' }));
        expect(rules(page)).toEqual([expect.objectContaining({ targets: [expect.objectContaining({ selector: '.buy' })] })]);
    });

    it('says which Agent found the part until the person presses another one', async () => {
        const page = createTestPage([], [pagePart('.ask')]);
        await open(page, undefined, undefined, named, async () => ({ kind: 'part', listed: 0, seen: false, agent: 'Codex' }));
        expect(readPresentationNotice()?.message).toContain('Codex');
        await act(async () => page.press(pagePart('.buy')));
        expect(readPresentationNotice()).toBeNull();
    });

    it('leaves it to the person when nothing fits, and searches an event that is counted already never', async () => {
        const page = createTestPage();
        const screen = await open(page, undefined, undefined, named, async () => ({ kind: 'notFound' }));
        expect(rules(page)).toEqual([]);
        await act(async () => page.press(pagePart('.buy')));
        expect(rules(page)).toEqual([expect.objectContaining({ kind: 'press' })]);
        await screen.unmount();

        let searched = 0;
        await open(createTestPage(), undefined, undefined, { ...named, key: 'evask' }, async () => { searched += 1; return { kind: 'notFound' }; });
        expect(searched).toBe(0);
    });
});

describe('pointing at what is counted', () => {
    it('keeps the name in the code when the person calls the event something else', async () => {
        const page = createTestPage();
        const names: string[] = [];
        const screen = await open(page, async (name) => { names.push(name); return { kind: 'ok' }; });
        await act(async () => page.press(pagePart('.buy')));
        await act(async () => screen.changeTextByTestId('page-event.name', 'Wants it'));
        await screen.pressByTestIdAsync('page-event.publish');
        expect(names).toEqual(['Wants it']);
        expect(rules(page)).toEqual([expect.objectContaining({ name: 'take_it_home_pressed' })]);
    });

    it('tries a part that is pressed again instead of starting anew', async () => {
        const page = createTestPage();
        const screen = await open(page);
        await act(async () => page.press(pagePart('.buy')));
        await screen.pressByTestIdAsync('page-event.what.visible');
        await act(async () => page.press(pagePart('.buy')));
        expect(rules(page)).toEqual([expect.objectContaining({ kind: 'visible', name: 'take_it_home_seen' })]);
    });

    it('counts the same event at a second place', async () => {
        const page = createTestPage();
        const screen = await open(page);
        await act(async () => page.press(pagePart('.buy')));
        await screen.pressByTestIdAsync('page-event.another');
        await act(async () => page.press(pagePart('.buy-b', { words: 'Buy it now' })));
        expect(rules(page)).toEqual([expect.objectContaining({ name: 'take_it_home_pressed', targets: [expect.objectContaining({ selector: '.buy' }), expect.objectContaining({ selector: '.buy-b' })] })]);
    });

    it('counts a pressed button and publishes it under the name the person sees', async () => {
        const page = createTestPage();
        const names: string[] = [];
        const screen = await open(page, async (name) => { names.push(name); return { kind: 'ok' }; });
        await act(async () => page.press(pagePart('.buy')));
        expect(rules(page)).toEqual([{ name: 'take_it_home_pressed', kind: 'press', targets: [{ kind: 'selector', selector: '.buy', matchCount: 1 }] }]);
        await screen.pressByTestIdAsync('page-event.publish');
        expect(names).toEqual(['Somebody presses “Take it home”']);
    });

    it('counts a sent form only once the person showed what the page says after it', async () => {
        const page = createTestPage();
        const screen = await open(page);
        await act(async () => page.press(pagePart('#newsletter', { kind: 'form', words: 'Newsletter' })));
        expect(rules(page)).toEqual([]);
        await screen.pressByTestIdAsync('page-event.confirm');
        await act(async () => page.press(pagePart('.thanks', { kind: 'text' })));
        expect(rules(page)).toEqual([expect.objectContaining({ kind: 'submitConfirmed', targets: [expect.objectContaining({ selector: '#newsletter' })], confirmation: expect.objectContaining({ selector: '.thanks' }) })]);
    });

    it('keeps a saved event as it was when it is opened again', async () => {
        const saved: PageEditorEntry = { id: 'e1', by: { kind: 'person' }, hidden: false, device: 'both', partKind: 'button', partName: null,
            payload: { kind: 'event', rule: { name: 'asked', kind: 'visible', targets: [{ kind: 'selector', selector: '.ask', matchCount: 1 }] } } };
        const page = createTestPage([saved]);
        const screen = await open(page, undefined, undefined, { key: 'asked', name: 'Asked' });
        expect(rules(page)).toEqual([saved.payload.kind === 'event' ? saved.payload.rule : null]);
        expect(screen.findByTestId('page-event.new')).not.toBeNull();
    });

    it('says what a part sends already instead of counting it twice', async () => {
        const page = createTestPage();
        const screen = await open(page, undefined, () => ({ name: 'basket_added', perWeek: 382 }));
        await act(async () => page.press(pagePart('.buy')));
        expect(screen.findByTestId('page-event.counted')).not.toBeNull();
        expect(rules(page)).toEqual([]);
        expect(screen.findByTestId('page-event.confirm')).toBeNull();
    });

    it('lets a phone go to the other version from a part that is counted already', async () => {
        const page = createTestPage();
        const screen = await open(page, undefined, () => ({ name: 'basket_added', perWeek: 382 }), undefined, undefined, true);
        await act(async () => page.press(pagePart('.buy')));
        expect(screen.findByTestId('page-event.counted')).not.toBeNull();
        expect(screen.findByTestId('page-editor.version:today')).not.toBeNull();
    });

    it('leads to the check when nobody checked the page\'s address yet', async () => {
        const page = createTestPage();
        const onCheckAddress = vi.fn();
        const screen = await open(page, async () => ({ kind: 'refused', reason: 'addressNotChecked' }), undefined, undefined, undefined, false, onCheckAddress);
        await act(async () => page.press(pagePart('.buy')));
        await screen.pressByTestIdAsync('page-event.publish');
        expect(screen.getTextContent()).toContain('littlekiln.example');
        await screen.pressByTestIdAsync('page-event.unchecked.check');
        expect(onCheckAddress).toHaveBeenCalledOnce();
    });

    it.each(['http://littlekiln.example/shop/teapot', 'http://localhost:3000/', 'https://192.168.1.20/shop'])('says what publishing needs instead of a check that can never pass for %s', async (address) => {
        const page = createTestPage();
        const screen = await open(page, async () => ({ kind: 'refused', reason: 'addressNotChecked' }), undefined, undefined, undefined, false, undefined, address);
        await act(async () => page.press(pagePart('.buy')));
        await screen.pressByTestIdAsync('page-event.publish');
        expect(screen.findByTestId('page-event.unchecked')).not.toBeNull();
        expect(screen.getTextContent()).toContain(new URL(address).origin);
        expect(screen.findByTestId('page-event.unchecked.check')).toBeNull();
    });

    it('stays open and says why when publishing was refused', async () => {
        const page = createTestPage();
        const screen = await open(page, async () => ({ kind: 'refused' }));
        await act(async () => page.press(pagePart('.buy')));
        await screen.pressByTestIdAsync('page-event.publish');
        expect(screen.findByTestId('page-event.refused')).not.toBeNull();
        expect(rules(page)).toHaveLength(1);
    });
});
