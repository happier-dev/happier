// @vitest-environment jsdom
import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { act, renderScreen, standardCleanup } from '@/dev/testkit';
import type { PageEditorEntry, PageEditorOperationResult } from '@/sync/domains/browser/pageEdits/types';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());

const { PageEventPanel } = await import('./PageEventPanel');
const { usePageEditorScreen } = await import('./pageEditorScreen');
const { createTestPage, pagePart } = await import('./pageEditorTestEditor.testHelpers');

afterEach(standardCleanup);

function open(page: ReturnType<typeof createTestPage>, onPublish: (name: string) => Promise<PageEditorOperationResult> = async () => ({ kind: 'ok' }), counted: React.ComponentProps<typeof PageEventPanel>['counted'] = () => null, event?: React.ComponentProps<typeof PageEventPanel>['event']) {
    function Panel() {
        const screen = usePageEditorScreen(page.useEditor());
        return <PageEventPanel screen={screen} path="/shop/teapot" counted={counted} event={event} onCancel={() => {}} onPublish={onPublish} />;
    }
    return renderScreen(<Panel />);
}
const rules = (page: ReturnType<typeof createTestPage>) => page.entries().flatMap((entry) => entry.payload.kind === 'event' ? [entry.payload.rule] : []);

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
        await screen.pressByTestIdAsync('page-event.anyway');
        expect(rules(page)).toHaveLength(1);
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
