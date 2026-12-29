// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';

import { installWebLayoutBridge } from '@/dev/testkit/render/measureWebLayout';
import { listWebFocusableElements } from '@/keyboard/webFocusableElements';
import { t } from '@/text';

import { ACTION_SETTINGS_FAMILY_TITLE_KEYS } from '../actionSettingsFamily';

const viewport = vi.hoisted(() => ({ width: 1440, height: 900, fontScale: 1, scale: 1 }));
vi.mock('react-native', async () => {
    const native = await (await import('@/dev/testkit/render/measureWebLayout')).createReactNativeWebLayoutMock();
    // The testkit loads the real React Native Web exports at this platform boundary.
    const dimensions = native.Dimensions as typeof import('react-native').Dimensions;
    return {
        ...native,
        Dimensions: {
            ...dimensions,
            get: () => viewport,
            addEventListener: dimensions.addEventListener.bind(dimensions),
        },
        useWindowDimensions: () => viewport,
    };
});
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('react-native-reanimated', async () => {
    const { createReanimatedModuleMock } = await import('@/dev/testkit/mocks/reanimated');
    const native = await import('react-native');
    const mock = createReanimatedModuleMock();
    const Animated = { ...mock.default, View: native.View, ScrollView: native.ScrollView, Text: native.Text };
    return { ...mock, ...Animated, default: Animated };
});
vi.mock('@legendapp/list/react-native', async () =>
    (await import('@/dev/testkit/mocks/legendList')).createLegendListModuleMock({ renderItems: true, memoizeItems: true }));

installWebLayoutBridge();
const { ActionPicker } = await import('./ActionPicker');
const { buildActionPickerCatalog } = await import('./actionPickerCatalog');

let unmount: (() => void) | undefined;
afterEach(() => {
    unmount?.();
    viewport.width = 1440;
    viewport.height = 900;
});

it('moves focus into details, skips the covered picker, and restores the invoking caret', async () => {
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    unmount = () => { act(() => root.unmount()); host.remove(); };
    const catalog = buildActionPickerCatalog([getActionSpec('session.list')]);
    await act(async () => root.render(<ActionPicker catalog={catalog} value={{ families: [], ids: [] }} onChange={() => {}} />));
    const control = (id: string) => {
        const node = host.querySelector<HTMLElement>(`[data-testid="${id}"]`);
        if (!node) throw new Error(`Missing control ${id}`);
        return node;
    };
    const caret = control('action-picker.details:session.list');
    caret.focus();
    expect(document.activeElement).toBe(caret);
    await act(async () => caret.click());
    const back = control('action-picker.details.back');
    expect(document.activeElement).toBe(back);
    expect(listWebFocusableElements(host)).not.toContain(caret);
    await act(async () => back.click());
    expect(document.activeElement).toBe(caret);
});

it('scrolls the Manage header, single search input and Action rows in that order', async () => {
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    unmount = () => { act(() => root.unmount()); host.remove(); };
    const catalog = buildActionPickerCatalog([getActionSpec('session.list')]);
    await act(async () => root.render(
        <ActionPicker catalog={catalog} value={{ families: [], ids: [] }} onChange={() => {}}
            manage={{ onOpen: () => {}, renderControl: () => null, head: <div data-testid="manage-header" /> }} />,
    ));

    const header = host.querySelector('[data-testid="manage-header"]');
    const inputs = host.querySelectorAll('input[data-testid="action-picker.search"]');
    const row = host.querySelector('[data-testid="action-picker.action:session.list"]');
    expect(header).not.toBeNull();
    expect(inputs).toHaveLength(1);
    expect(row).not.toBeNull();
    expect(header!.compareDocumentPosition(inputs[0]!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(inputs[0]!.compareDocumentPosition(row!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const resultsScroller = row!.closest('legendlist');
    expect(resultsScroller).not.toBeNull();
    expect(resultsScroller!.contains(header)).toBe(true);
    expect(resultsScroller!.contains(inputs[0]!)).toBe(true);
});


it('applies one draft change across the filtered categories and restores it with Undo', async () => {
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    unmount = () => { act(() => root.unmount()); host.remove(); };
    const catalog = buildActionPickerCatalog([
        getActionSpec('session.list'), getActionSpec('artifact.list'), getActionSpec('artifact.create'),
    ]);
    const onChange = vi.fn();
    function Picker() {
        const [value, setValue] = React.useState<Parameters<typeof ActionPicker>[0]['value']>({ families: [], ids: [] });
        return <ActionPicker catalog={catalog} value={value} onChange={(next) => {
            onChange(next);
            setValue(next);
        }} />;
    }
    await act(async () => root.render(<Picker />));
    const control = (id: string) => {
        const node = host.querySelector<HTMLElement>(`[data-testid="${id}"]`);
        if (!node) throw new Error(`Missing control ${id}`);
        return node;
    };
    await act(async () => control('action-picker.filter:reads').click());
    expect(control('action-picker.action:session.list')).toBeDefined();
    expect(control('action-picker.action:artifact.list')).toBeDefined();
    await act(async () => control('action-picker.summary.select-results').click());
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(new Set(onChange.mock.calls[0]![0].ids)).toEqual(new Set(['session.list', 'artifact.list']));
    await act(async () => control('action-picker.summary.undo').click());
    expect(onChange).toHaveBeenLastCalledWith({ families: [], ids: [] });
});

it('shows selected and eligible counts on the Category choices', async () => {
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    unmount = () => { act(() => root.unmount()); host.remove(); };
    const catalog = buildActionPickerCatalog([
        getActionSpec('session.list'), getActionSpec('artifact.list'), getActionSpec('artifact.create'),
    ]);
    await act(async () => root.render(
        <ActionPicker catalog={catalog} value={{ families: [], ids: ['artifact.list'] }} onChange={() => {}} />,
    ));

    const category = catalog.byId.get('artifact.list')!.category;
    await act(async () => host.querySelector<HTMLElement>('[data-testid="action-picker.filter:category"]')?.click());
    const option = document.querySelector<HTMLElement>(`[data-testid="action-picker.filter:category:${category}"]`);
    expect(option?.textContent).toContain(t('actionPicker.countOf', { count: 1, total: 2 }));
});

it.each([[1440, 900], [390, 844]])('searches Category and applies the choice at %i px', async (width, height) => {
    viewport.width = width;
    viewport.height = height;
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    unmount = () => { act(() => root.unmount()); host.remove(); };
    const catalog = buildActionPickerCatalog([getActionSpec('session.list'), getActionSpec('artifact.list')]);
    await act(async () => root.render(
        <ActionPicker catalog={catalog} value={{ families: [], ids: [] }} onChange={() => {}} />,
    ));

    const byId = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
    const trigger = byId('action-picker.filter:category')!;
    const category = catalog.byId.get('artifact.list')!.category;
    const sessionCategory = catalog.byId.get('session.list')!.category;
    const option = (id: string) => byId(`action-picker.filter:category:${id}`);
    await act(async () => trigger.click());
    expect(option(category)).not.toBeNull();
    expect(option(sessionCategory)).not.toBeNull();
    const input = byId('action-picker.filter:category.list')?.querySelector('input');
    expect(input).toBeTruthy();
    // The phone sheet declares its height, so narrowing the list never moves the field under the person's finger.
    const sheetHeight = () => Number.parseFloat(getComputedStyle(byId('popover-phone-sheet')!).height);
    const heightBefore = width === 390 ? sheetHeight() : 0;
    const label = t(ACTION_SETTINGS_FAMILY_TITLE_KEYS.artifacts);
    await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, label);
        input!.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(option(sessionCategory)).toBeNull();
    if (width === 390) {
        expect(heightBefore).toBeGreaterThan(height / 2);
        expect(sheetHeight()).toBe(heightBefore);
    }
    const choice = option(category)!;
    expect(choice.closest('[role="dialog"]') !== null).toBe(width === 390);
    await act(async () => choice.click());

    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(byId('action-picker.action:artifact.list')).not.toBeNull();
    expect(byId('action-picker.action:session.list')).toBeNull();

    if (width === 390) {
        const showOnly = byId('action-picker.filter:show-only')!;
        await act(async () => showOnly.click());
        const dialog = byId('action-picker.filter:show-only.list')?.closest('[role="dialog"]');
        expect(dialog).toBeTruthy();
        const close = dialog!.querySelector<HTMLElement>('[data-testid="popover-sheet.close"]');
        expect(close).toBeTruthy();
        await act(async () => close!.click());
        expect(showOnly.getAttribute('aria-expanded')).toBe('false');
        expect(byId('action-picker.action:artifact.list')).not.toBeNull();
        expect(byId('action-picker.action:session.list')).toBeNull();
    }
});

it('resets the Category filter when a different catalog no longer offers the selected category', async () => {
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    unmount = () => { act(() => root.unmount()); host.remove(); };
    const catalog = buildActionPickerCatalog([getActionSpec('session.list'), getActionSpec('artifact.list')]);
    const replacement = buildActionPickerCatalog([getActionSpec('session.list')]);
    const value = { families: [], ids: [] };
    const render = async (active: typeof catalog) => act(async () => root.render(
        <ActionPicker catalog={active} value={value} onChange={() => {}} />,
    ));
    const byId = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
    const category = catalog.byId.get('artifact.list')!.category;
    await render(catalog);
    await act(async () => byId('action-picker.filter:category')!.click());
    await act(async () => byId(`action-picker.filter:category:${category}`)!.click());
    expect(byId('action-picker.action:artifact.list')).not.toBeNull();
    expect(byId('action-picker.action:session.list')).toBeNull();

    await render(replacement);
    expect(byId('action-picker.action:session.list')).not.toBeNull();
    await render(catalog);
    expect(byId('action-picker.action:session.list')).not.toBeNull();
    expect(byId('action-picker.action:artifact.list')).not.toBeNull();
});

it('offers Clear only for independently selected Actions in a category', async () => {
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    unmount = () => { act(() => root.unmount()); host.remove(); };
    const covered = getActionSpec('artifact.folders.list');
    const independent = getActionSpec('artifact.list');
    const coveredCatalog = buildActionPickerCatalog([covered]);
    const mixedCatalog = buildActionPickerCatalog([covered, independent]);
    const category = mixedCatalog.byId.get(independent.id)!.category;
    expect(coveredCatalog.byId.get(covered.id)?.category).toBe(category);
    const family = coveredCatalog.byId.get(covered.id)!.family!;
    const value = { families: [family], ids: [independent.id] };
    const onChange = vi.fn();
    const render = async (catalog: typeof mixedCatalog) => act(async () => root.render(
        <ActionPicker catalog={catalog} value={value} onChange={onChange} />,
    ));
    const bulkControl = () => host.querySelector<HTMLElement>(`[data-testid="action-picker.select:${category}"]`);

    await render(coveredCatalog);
    expect(bulkControl()).toBeNull();
    await render(mixedCatalog);
    expect(bulkControl()?.textContent).toBe(t('actionPicker.clear'));
    await act(async () => bulkControl()!.click());
    expect(onChange).toHaveBeenLastCalledWith({ families: [family], ids: [] });
});
