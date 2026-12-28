// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';

import { installWebLayoutBridge } from '@/dev/testkit/render/measureWebLayout';

// Real React Native Web in a DOM: where focus stands after a step replaces the focused row is what this is about.
vi.mock('react-native', async () => (await import('@/dev/testkit/render/measureWebLayout')).createReactNativeWebLayoutMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('react-native-reanimated', async () => {
    const { createReanimatedModuleMock } = await import('@/dev/testkit/mocks/reanimated');
    const native = await import('react-native');
    const mock = createReanimatedModuleMock();
    const Animated = { ...mock.default, View: native.View, ScrollView: native.ScrollView, Text: native.Text };
    return { ...mock, ...Animated, default: Animated };
});

installWebLayoutBridge();
const { SelectionList } = await import('../SelectionList');

const unmounts: Array<() => void> = [];
afterEach(() => { for (const unmount of unmounts.splice(0)) unmount(); });

it('gives a headerless action list a Tab stop without automatically moving focus', () => {
    const host = document.createElement('div');
    const trigger = document.createElement('button');
    document.body.append(trigger, host);
    const root = createRoot(host);
    unmounts.push(() => { act(() => root.unmount()); host.remove(); trigger.remove(); });
    trigger.focus();
    act(() => root.render(<SelectionList
        rootStep={{
            id: 'widget-actions',
            autoFocusFirstOption: false,
            sections: [{ kind: 'static', id: 'actions', options: [
                { id: 'unavailable', label: 'Unavailable widget', disabled: true },
                { id: 'add', label: 'Add widget' },
                { id: 'remove', label: 'Remove widget' },
            ] }],
        }}
        selection={{ kind: 'single', selectedId: null }}
        onSelect={() => undefined} onRequestClose={() => undefined} listAccessibilityLabel="Widget actions" disableTransitions
    />));
    expect(document.activeElement).toBe(trigger);
    const tabStops = Array.from(host.querySelectorAll('[tabindex="0"]'));
    expect(tabStops.map(node => node.textContent)).toEqual(['Add widget']);
});

/** A list that folds to its chosen row: the row opens the choices, and a choice replaces the root. */
function FoldedList(): React.ReactElement {
    const [chosen, setChosen] = React.useState({ id: 'first', folds: 0 });
    const rootStep = React.useMemo(() => ({
        id: `folded:${chosen.folds}`,
        sections: [{ kind: 'static' as const, id: 'chosen', options: [{ id: 'chosen', testID: 'chosen', label: chosen.id, openStep: {
            id: 'choices',
            sections: [{ kind: 'static' as const, id: 'choices', options: ['first', 'second'].map(id => ({
                id, testID: id, label: id, onSelect: () => setChosen(previous => ({ id, folds: previous.folds + 1 })),
            })) }],
        } }] }],
    }), [chosen]);
    return <SelectionList testID="list" rootStep={rootStep} selection={{ kind: 'single', selectedId: chosen.id }}
        onSelect={() => undefined} onRequestClose={() => undefined} listAccessibilityLabel="Choices" disableTransitions />;
}

it('keeps keyboard focus in a list without a search field when a step replaces the focused row', () => {
    const host = document.createElement('div');
    const outside = document.createElement('button');
    document.body.append(host, outside);
    const root = createRoot(host);
    act(() => root.render(<FoldedList />));
    unmounts.push(() => { act(() => root.unmount()); host.remove(); outside.remove(); });
    const row = (id: string) => {
        const node = host.querySelector<HTMLElement>(`[data-testid="${id}"]`);
        if (!node) throw new Error(`missing ${id}`);
        return node;
    };
    const focusable = (id: string) => row(id).tabIndex >= 0 ? row(id) : row(id).querySelector<HTMLElement>('[tabindex="0"]')!;
    const click = (id: string) => act(() => { row(id).dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })); });

    const pointAt = (id: string) => act(() => {
        row(id).dispatchEvent(new MouseEvent(typeof PointerEvent === 'undefined' ? 'mouseenter' : 'pointerenter'));
        row(id).dispatchEvent(new MouseEvent('mousemove', { bubbles: true }));
    });

    focusable('chosen').focus();
    click('chosen');
    expect(row('first').contains(document.activeElement)).toBe(true);
    // The pointer makes its row the active one without moving focus there; the choice still keeps focus in the list.
    pointAt('second');
    expect(focusable('second')).not.toBeNull();
    expect(row('first').contains(document.activeElement)).toBe(true);
    click('second');
    expect(row('chosen').textContent).toContain('second');
    expect(row('chosen').contains(document.activeElement)).toBe(true);

    // A list that doesn't hold focus never takes it.
    act(() => outside.focus());
    click('chosen');
    expect(document.activeElement).toBe(outside);
});
