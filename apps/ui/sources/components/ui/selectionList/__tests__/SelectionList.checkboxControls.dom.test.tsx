// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { SessionServerStartSpawnDraftV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { installWebLayoutBridge } from '@/dev/testkit/render/measureWebLayout';

import type { SelectionListOption, SelectionListStep, SelectionListVirtualizedOptionSource } from '../_types';

// Real React Native Web in a DOM: focus, key propagation and the press responder are what these tests are about.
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
const legend = vi.hoisted(() => ({ scrollToIndex: null as null | { mock: { calls: unknown[][] }; mockClear: () => void } }));
vi.mock('@legendapp/list/react-native', async () =>
    (await import('@/dev/testkit/mocks/legendList')).createLegendListModuleMock({ renderItems: true, memoizeItems: true }, (state) => {
        legend.scrollToIndex = state.refHandle.scrollToIndex;
    }));

installWebLayoutBridge();
const { ACTION_FAMILIES, ActionPickerConsumer, EMPTY_DRAFT, familyTitle, isGrantable } = await import('./actionPickerConsumer.testSupport');
const { SelectionList } = await import('../SelectionList');
const { ContextualStartComposerBody, useContextualStartComposer, useContextualStartParticipantSource } =
    await import('@/components/sessions/authoring/ContextualStartComposer');
const { View } = await import('react-native');
const { GRID_CELL_ROLE } = await import('../buildSelectionListOptionA11yProps');
const { IconButton } = await import('@/components/ui/buttons/IconButton');
const { RoundButton } = await import('@/components/ui/buttons/RoundButton');
const { TextLinkButton } = await import('@/components/ui/buttons/TextLinkButton');
const { Switch } = await import('@/components/ui/forms/Switch.web');
const { SegmentedTabBar } = await import('@/components/ui/navigation/SegmentedTabBar');
const { Popover } = await import('@/components/ui/popover/Popover');

const PER_FAMILY = 6;
const shown = ACTION_FAMILIES.map((family) => ({ ...family, entries: family.entries.slice(0, PER_FAMILY) }));
const usable = shown.flatMap((family) => family.entries).filter(isGrantable).map((entry) => entry.actionId as string);
const blocked = shown.flatMap((family) => family.entries).find((entry) => !isGrantable(entry))!.actionId as string;
const [first, second, third] = usable as [string, string, string];

const unmounts: Array<() => void> = [];
afterEach(() => { for (const unmount of unmounts.splice(0)) unmount(); });

function mount(element: React.ReactElement) {
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    act(() => root.render(element));
    unmounts.push(() => { act(() => root.unmount()); host.remove(); });
    const get = (testId: string) => host.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
    const must = (testId: string) => {
        const node = get(testId);
        if (!node) throw new Error(`missing ${testId}`);
        return node;
    };
    const key = (target: Element, name: string, init: KeyboardEventInit = {}) => {
        const event = new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true, ...init });
        act(() => { target.dispatchEvent(event); });
        act(() => { target.dispatchEvent(new KeyboardEvent('keyup', { key: name, bubbles: true, cancelable: true, ...init })); });
        return event;
    };
    // A mouse press on a control: the press is the last input, and the browser focuses the control.
    const press = (target: HTMLElement) => act(() => {
        target.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
        target.focus();
        target.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true }));
        target.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    });
    const click = (target: Element) => act(() => { target.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })); });
    return { host, get, must, key, press, click, render: (next: React.ReactElement) => act(() => root.render(next)) };
}

type HostApi = Readonly<{ setOpen: (open: boolean) => void; setNarrow: (narrow: boolean) => void }>;

function mountPicker(options: Readonly<{ searchable?: boolean; draft?: typeof EMPTY_DRAFT }> = {}) {
    const onOpenDetails = vi.fn();
    const onRequestClose = vi.fn();
    let api!: HostApi;
    let latest = options.draft ?? EMPTY_DRAFT;
    function Host() {
        const [draft, setDraft] = React.useState(latest);
        const [open, setOpen] = React.useState(true);
        const [narrow, setNarrow] = React.useState(false);
        latest = draft;
        api = { setOpen, setNarrow };
        return open ? (
            <ActionPickerConsumer draft={draft} onDraft={setDraft} narrow={narrow} entriesPerFamily={PER_FAMILY}
                searchable={options.searchable} onOpenDetails={onOpenDetails} onRequestClose={onRequestClose} />
        ) : null;
    }
    const dom = mount(<Host />);
    const row = (id: string) => dom.must(`picker:root:option:${id}`);
    const cell = (id: string) => dom.must(`picker:root:option-wrapper:${id}`).querySelector<HTMLElement>('[role="gridcell"]')!;
    const input = () => dom.must('picker:header:input');
    const active = () => document.getElementById(input().getAttribute('aria-activedescendant') ?? '');
    const segment = (id: string, value: string) => dom.must(`control:${id}:mode:${value}`);
    return { ...dom, row, cell, input, active, segment, onOpenDetails, onRequestClose, selected: () => [...latest.selectedIds],
        host: (change: (api: HostApi) => void) => act(() => change(api)) };
}

describe('SelectionList rows with a checkbox and an inline control', () => {
    it('toggles the row the keyboard is on with Space, twice on the same row, and types a space before any row is chosen', () => {
        const picker = mountPicker();
        picker.input().focus();
        expect(picker.key(picker.input(), ' ').defaultPrevented).toBe(false);
        expect(picker.selected()).toEqual([]);

        picker.key(picker.input(), 'ArrowDown');
        picker.key(picker.input(), 'ArrowDown');
        const at = picker.active()!;
        expect(picker.key(picker.input(), ' ').defaultPrevented).toBe(true);
        const [toggled] = picker.selected();
        expect(picker.cell(toggled!)).toBe(at);
        expect(picker.row(toggled!).getAttribute('aria-checked')).toBe('true');

        // The second input lands on the same row: a toggle never moves the cursor.
        picker.key(picker.input(), ' ');
        expect(picker.selected()).toEqual([]);
        expect(picker.active()).toBe(at);
    });

    it('keeps the cursor on its row when an earlier row is already selected', () => {
        const picker = mountPicker({ draft: { ...EMPTY_DRAFT, selectedIds: new Set([first]) } });
        picker.input().focus();
        expect(picker.active()).toBe(picker.cell(first));
        picker.key(picker.input(), 'ArrowDown');
        picker.key(picker.input(), 'ArrowDown');
        expect(picker.active()).toBe(picker.cell(third));
        // Turning the first selected row off changes which row opened the list; the cursor is elsewhere and stays there.
        picker.click(picker.row(first));
        expect(picker.active()).toBe(picker.cell(third));
        picker.key(picker.input(), ' ');
        expect(picker.selected()).toEqual([third]);
        expect(picker.active()).toBe(picker.cell(third));
    });

    it('does not scroll the list to the first selected row when a heading selects its section', () => {
        const picker = mountPicker({ draft: { ...EMPTY_DRAFT, selectedIds: new Set([usable.at(-1)!]) } });
        const family = shown.find((candidate) => candidate.entries.some(isGrantable))!;
        legend.scrollToIndex!.mockClear();
        picker.click(picker.must(`select-all:${family.key}`));
        expect(picker.selected()).toContain(first);
        expect(legend.scrollToIndex!.mock.calls).toEqual([]);
    });

    it.each(['Tab', 'ArrowRight'])('%s enters the row\'s control, whose own keys stay with it, and Escape returns without closing', (enter) => {
        const picker = mountPicker({ draft: { ...EMPTY_DRAFT, selectedIds: new Set([first, second]) } });
        picker.input().focus();
        picker.key(picker.input(), 'ArrowDown');
        expect(picker.active()).toBe(picker.cell(second));
        expect(picker.key(picker.input(), enter).defaultPrevented).toBe(true);
        const focused = document.activeElement as HTMLElement;
        expect(picker.must(`control:${second}:mode`).contains(focused)).toBe(true);

        const before = picker.selected();
        for (const name of ['ArrowDown', 'ArrowRight', ' ', 'Enter']) {
            picker.key(document.activeElement!, name);
            expect(picker.must(`control:${second}:mode`).contains(document.activeElement)).toBe(true);
            expect(picker.active()).toBe(picker.cell(second));
            expect(picker.selected()).toEqual(before);
        }
        picker.key(document.activeElement!, 'Escape');
        expect(document.activeElement).toBe(picker.input());
        expect(picker.onRequestClose).not.toHaveBeenCalled();
        picker.key(picker.input(), ' ');
        expect(picker.selected()).toEqual([first]);
    });

    it('never toggles a row through Tab, and gives the cursor to the row whose control took focus', () => {
        const picker = mountPicker({ draft: { ...EMPTY_DRAFT, selectedIds: new Set([first, third]) } });
        picker.input().focus();
        picker.key(picker.input(), 'ArrowDown');
        picker.key(picker.input(), 'Tab');
        expect(picker.selected()).toEqual([first, third]);
        // Native Tab order moved on to another row's control.
        act(() => picker.segment(third, 'allowed').focus());
        expect(picker.active()).toBe(picker.cell(third));
    });

    it('leaves Space to the search field after a control was used with the mouse', () => {
        const picker = mountPicker({ draft: { ...EMPTY_DRAFT, selectedIds: new Set([first, second]) } });
        picker.press(picker.segment(second, 'ask_first'));
        expect(picker.segment(second, 'ask_first').getAttribute('aria-checked')).toBe('true');
        expect(picker.active()).toBe(picker.cell(second));
        picker.press(picker.input());
        expect(picker.key(picker.input(), ' ').defaultPrevented).toBe(false);
        expect(picker.selected()).toEqual([first, second]);
        // The keyboard takes the cursor back from there.
        picker.key(picker.input(), 'ArrowUp');
        expect(picker.active()).toBe(picker.cell(first));
        picker.key(picker.input(), ' ');
        expect(picker.selected()).toEqual([second]);
    });

    it('is one Tab stop: only the active row\'s controls, and those of rows the cursor skips, are in the Tab order', () => {
        const picker = mountPicker({ draft: { ...EMPTY_DRAFT, selectedIds: new Set([first, second, third]) } });
        const skipped = shown.flatMap((family) => family.entries).filter((entry) => !isGrantable(entry)).map((entry) => entry.actionId as string);
        const stops = () => [...picker.must('picker:body').querySelectorAll<HTMLElement>('[role="gridcell"] [tabindex="0"]')]
            .map((node) => node.closest('[data-testid^="picker:root:option-wrapper:"]')!.getAttribute('data-testid')!.slice('picker:root:option-wrapper:'.length));
        const rowsWithStops = () => new Set(stops().filter((id) => !skipped.includes(id)));
        // With its own value set, the row's control also offers the way back to the default. Choosing the answer it
        // inherits restores inheritance, so the row takes whichever of Ask first and Allowed it does not inherit.
        const own = picker.segment(second, 'ask_first').getAttribute('aria-checked') === 'true' ? 'allowed' : 'ask_first';
        picker.click(picker.segment(second, own));
        expect(picker.get(`control:${second}:mode:useDefault`)).not.toBeNull();
        picker.input().focus();
        expect(rowsWithStops()).toEqual(new Set([first]));
        picker.key(picker.input(), 'ArrowDown');
        expect(rowsWithStops()).toEqual(new Set([second]));
        // The way back to the default, the chosen segment and the details: the active row's controls all stay reachable.
        expect(stops().filter((id) => id === second)).toHaveLength(3);
        expect(new Set(stops())).toEqual(new Set([second, ...skipped]));
    });

    it('changes only the setting when the control is pressed, and opens details without toggling', () => {
        const picker = mountPicker({ draft: { ...EMPTY_DRAFT, selectedIds: new Set([first]) } });
        picker.click(picker.segment(first, 'ask_first'));
        expect(picker.segment(first, 'ask_first').getAttribute('aria-checked')).toBe('true');
        picker.click(picker.must(`details:${first}`));
        picker.click(picker.must(`details:${blocked}`));
        expect(picker.onOpenDetails.mock.calls).toEqual([[first], [blocked]]);
        expect(picker.selected()).toEqual([first]);
        expect(picker.row(first).contains(picker.segment(first, 'ask_first'))).toBe(false);
        // A row that cannot be chosen keeps its details but never toggles.
        picker.click(picker.row(blocked));
        expect(picker.selected()).toEqual([first]);
    });

    it('names a row by its own words and announces it as a checkbox inside one grid cell', () => {
        const picker = mountPicker({ draft: { ...EMPTY_DRAFT, selectedIds: new Set([first]) } });
        const entry = ACTION_FAMILIES.flatMap((family) => family.entries).find((candidate) => candidate.actionId === first)!;
        const row = picker.row(first);
        expect(row.getAttribute('role')).toBe('checkbox');
        expect(row.getAttribute('aria-checked')).toBe('true');
        expect(picker.row(second).getAttribute('aria-checked')).toBe('false');
        const name = document.getElementById(picker.cell(first).getAttribute('aria-labelledby') ?? '')?.getAttribute('aria-label') ?? '';
        expect(name).toContain(entry.title);
        expect(name).not.toContain('Details');
        expect(picker.must('picker:body').getAttribute('role')).toBe('grid');
        expect(picker.must('picker:body').getAttribute('aria-multiselectable')).toBe('true');
    });

    it('draws a heading\'s partial selection as a mixed checkbox that runs the section\'s one action', () => {
        const family = shown.find((candidate) => candidate.entries.filter(isGrantable).length > 1)!;
        const ids = family.entries.filter(isGrantable).map((entry) => entry.actionId as string);
        const picker = mountPicker({ draft: { ...EMPTY_DRAFT, selectedIds: new Set([ids[0]!]) } });
        const box = () => picker.must(`picker:section:${family.key}:header:selection`);
        expect(box().getAttribute('role')).toBe('checkbox');
        expect(box().getAttribute('aria-checked')).toBe('mixed');
        expect(box().getAttribute('aria-label')).toBe(familyTitle(family));
        expect(picker.must(`select-all:${family.key}`).getAttribute('aria-label')).toContain(familyTitle(family));
        picker.click(box());
        expect(new Set(picker.selected())).toEqual(new Set(ids));
        expect(box().getAttribute('aria-checked')).toBe('true');
        picker.click(box());
        expect(picker.selected()).toEqual([]);
        expect(box().getAttribute('aria-checked')).toBe('false');
        // From the keyboard the box answers Space and Enter itself, once per key.
        act(() => box().focus());
        picker.key(box(), ' ');
        expect(new Set(picker.selected())).toEqual(new Set(ids));
        picker.key(box(), 'Enter');
        expect(picker.selected()).toEqual([]);
    });

    it('leaves the keys of a heading\'s box to the box when the list has no search field', () => {
        const family = shown.find((candidate) => candidate.entries.some(isGrantable))!;
        const ids = family.entries.filter(isGrantable).map((entry) => entry.actionId as string);
        const picker = mountPicker({ searchable: false });
        act(() => picker.row(first).focus());
        picker.key(document.activeElement!, 'ArrowDown');
        const box = picker.must(`picker:section:${family.key}:header:selection`);
        act(() => box.focus());
        picker.key(box, 'Enter');
        expect(new Set(picker.selected())).toEqual(new Set(ids));
        expect(picker.key(box, 'Tab').defaultPrevented).toBe(false);
        expect(document.activeElement).toBe(box);
    });

    it('opens again with the host\'s search, filter and selection, and toggles on from there', () => {
        const picker = mountPicker({ draft: { ...EMPTY_DRAFT, query: first, onlySelected: true, selectedIds: new Set([first, third]) } });
        const visible = () => [...document.querySelectorAll('[data-testid^="picker:root:option:"]')].map((node) => node.getAttribute('data-testid'));
        const before = visible();
        expect(before).toEqual([`picker:root:option:${first}`]);
        picker.host((api) => api.setOpen(false));
        expect(visible()).toEqual([]);
        picker.host((api) => api.setOpen(true));
        expect(visible()).toEqual(before);
        expect((picker.input() as HTMLInputElement).value).toBe(first);
        expect(picker.row(first).getAttribute('aria-checked')).toBe('true');
        picker.click(picker.row(first));
        expect(picker.selected()).toEqual([third]);
    });

    it('keeps the selection, the setting, the search and the cursor when the host goes from wide to narrow', () => {
        const picker = mountPicker({ draft: { ...EMPTY_DRAFT, selectedIds: new Set([first, second]) } });
        picker.input().focus();
        picker.click(picker.segment(second, 'ask_first'));
        picker.key(picker.input(), 'ArrowDown');
        picker.host((api) => api.setNarrow(true));
        expect(picker.active()).toBe(picker.cell(second));
        expect(picker.segment(second, 'ask_first').getAttribute('aria-checked')).toBe('true');
        // The stacked control lives in the row's cell, outside its press target, and is still reached from the row.
        expect(picker.cell(second).contains(picker.segment(second, 'ask_first'))).toBe(true);
        picker.click(picker.segment(second, 'allowed'));
        expect(picker.selected()).toEqual([first, second]);
        picker.key(picker.input(), 'Tab');
        expect(picker.cell(second).contains(document.activeElement)).toBe(true);
        expect(document.activeElement).not.toBe(picker.row(second));
    });

    it('runs one toggle per key when the list has no search field', () => {
        const picker = mountPicker({ searchable: false });
        act(() => picker.row(first).focus());
        picker.key(document.activeElement!, 'ArrowDown');
        expect(document.activeElement).toBe(picker.row(second));
        picker.key(document.activeElement!, ' ');
        expect(picker.selected()).toEqual([second]);
        picker.key(document.activeElement!, 'Enter');
        expect(picker.selected()).toEqual([]);
        picker.key(document.activeElement!, ' ');
        picker.key(document.activeElement!, 'ArrowRight');
        expect(picker.must(`control:${second}:mode`).contains(document.activeElement)).toBe(true);
        picker.key(document.activeElement!, 'ArrowDown');
        expect(picker.must(`control:${second}:mode`).contains(document.activeElement)).toBe(true);
        picker.key(document.activeElement!, 'Escape');
        expect(document.activeElement).toBe(picker.row(second));
        expect(picker.onRequestClose).not.toHaveBeenCalled();
    });
});

// A control that a later host puts in a row: none of them is told about the list's Tab order.
it.each([
    ['IconButton', () => <IconButton accessibilityLabel="Open" iconName="caret-right" onPress={() => {}} />],
    ['TextLinkButton', () => <TextLinkButton label="Reset" onPress={() => {}} />],
    ['RoundButton', () => <RoundButton title="Connect" size="small" onPress={() => {}} />],
    ['Switch', () => <Switch accessibilityLabel="On" value onValueChange={() => {}} />],
    ['SegmentedTabBar', () => <SegmentedTabBar role="radiogroup" accessibilityLabel="Mode" activeTabId="a" onSelectTab={() => {}}
        tabs={[{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }]} />],
])('%s in a row is a Tab stop only while its row is the active one', (_name, control) => {
    const options = ['a', 'b'].map((id) => ({ id, label: id, rightAccessory: control, rightAccessoryOutsidePressable: true }));
    const dom = mount(<SelectionList testID="plain" rootStep={{ id: 'root', inputPlaceholder: 'Search', sections: [{ kind: 'static', id: 's', options }] }}
        selection={{ kind: 'multiple', selectedIds: new Set(['a']) }} selectionMark="checkbox" optionsHostInlineControls
        onSelect={() => {}} onRequestClose={() => {}} keyboardHintsEnabled={false} disableTransitions />);
    const stops = () => ['a', 'b'].map((id) => dom.must(`plain:root:option-wrapper:${id}`).querySelectorAll('[tabindex="0"]').length);
    expect(stops()).toEqual([1, 0]);
    dom.key(dom.must('plain:header:input'), 'ArrowDown');
    expect(stops()).toEqual([0, 1]);
});

// React passes both context and key events through a portal, so what a row's control opens must be cut off from the row.
describe.each([['a search field', 'Search'], ['no search field', undefined]])('a menu opened from a row\'s control, in a list with %s', (_name, inputPlaceholder) => {
    function MenuButton(props: Readonly<{ id: string }>) {
        const anchorRef = React.useRef<React.ComponentRef<typeof View>>(null);
        const [open, setOpen] = React.useState(false);
        return <View ref={anchorRef}>
            <IconButton testID={`menu:${props.id}`} accessibilityLabel={`Menu ${props.id}`} iconName="dots-three" onPress={() => setOpen(true)} />
            <Popover open={open} anchorRef={anchorRef} portal={{ web: { target: 'body' } }} onRequestClose={() => setOpen(false)}>
                {() => <View role={GRID_CELL_ROLE}>
                    <IconButton testID="inside:first" accessibilityLabel="First" iconName="check" onPress={() => {}} />
                    <TextLinkButton testID="inside:second" label="Second" onPress={() => {}} />
                </View>}
            </Popover>
        </View>;
    }

    it('keeps its controls in the Tab order and its keys, also after another row becomes the active one', () => {
        const options = ['a', 'b', 'c'].map((id) => ({ id, label: id, rightAccessory: () => <MenuButton id={id} />, rightAccessoryOutsidePressable: true }));
        const dom = mount(<SelectionList testID="plain" rootStep={{ id: 'root', inputPlaceholder, sections: [{ kind: 'static', id: 's', options }] }}
            selection={{ kind: 'multiple', selectedIds: new Set(['a']) }} selectionMark="checkbox" optionsHostInlineControls
            onSelect={() => {}} onRequestClose={() => {}} keyboardHintsEnabled={false} disableTransitions />);
        const button = (id: string) => dom.must(`menu:${id}`).getAttribute('tabindex');
        const inside = () => ['first', 'second'].map((id) => document.querySelector<HTMLElement>(`[data-testid="inside:${id}"]`)!);
        expect([button('a'), button('b')]).toEqual(['0', '-1']);

        // The press makes the menu's own row the active one, and the menu opens.
        dom.press(dom.must('menu:b'));
        expect([button('a'), button('b')]).toEqual(['-1', '0']);
        expect(inside().map((node) => node.getAttribute('tabindex'))).toEqual(['0', '0']);
        expect(dom.host.contains(inside()[0]!)).toBe(false);

        // The menu's keys are its own: the list neither takes them nor moves.
        act(() => inside()[0]!.focus());
        for (const name of ['ArrowDown', 'Tab']) expect(dom.key(inside()[0]!, name).defaultPrevented).toBe(false);
        expect([button('b'), button('c')]).toEqual(['0', '-1']);

        // Another row becomes active while the menu is open.
        act(() => dom.must('menu:c').focus());
        expect([button('b'), button('c')]).toEqual(['-1', '0']);
        expect(inside().map((node) => node.getAttribute('tabindex'))).toEqual(['0', '0']);
    });
});

// Who reviews: each option is known by its own logo, so the box ends the row, after a control the row hosts.
describe('a checkbox list whose options keep their own mark', () => {
    function mountWho(selectionMark: 'checkbox' | 'trailingCheckbox') {
        const runs = { toggled: vi.fn(), changed: vi.fn(), showAll: vi.fn() };
        const logo = (id: string) => <View testID={`logo:${id}`} />;
        const dom = mount(<SelectionList testID="who" selectionMark={selectionMark} optionsHostInlineControls
            rootStep={{ id: 'root', inputPlaceholder: 'Search', sections: [{ kind: 'static', id: 's', options: [
                { id: 'claude', label: 'Claude', icon: logo('claude'), rightAccessoryOutsidePressable: true,
                    rightAccessory: () => <TextLinkButton testID="change" label="Change" onPress={runs.changed} /> },
                { id: 'codex', label: 'Codex', icon: logo('codex') },
                { id: 'show-all', label: 'Show all', icon: logo('show-all'), command: true, onSelect: runs.showAll },
            ] }] }}
            selection={{ kind: 'multiple', selectedIds: new Set(['codex']) }}
            onSelect={runs.toggled} onRequestClose={() => {}} keyboardHintsEnabled={false} disableTransitions />);
        const row = (id: string) => dom.must(`who:root:option:${id}`);
        const input = () => dom.must('who:header:input');
        const onRow = (id: string) => document.getElementById(input().getAttribute('aria-activedescendant') ?? '')?.contains(row(id)) === true;
        const reach = (id: string, arrow: 'ArrowUp' | 'ArrowDown') => {
            let presses = 0;
            do dom.key(input(), arrow); while (!onRow(id) && ++presses < 4);
            expect(onRow(id)).toBe(true);
        };
        return { ...dom, ...runs, row, input, reach,
            box: (id: string) => dom.get(`who:root:option-checkbox:${id}`) };
    }

    it('keeps each logo at the start of its row and draws its box at the end', () => {
        const who = mountWho('trailingCheckbox');
        for (const id of ['claude', 'codex']) {
            expect(who.row(id).getAttribute('role')).toBe('checkbox');
            expect(who.must(`logo:${id}`).compareDocumentPosition(who.box(id)!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        }
        expect(['claude', 'codex'].map((id) => who.row(id).getAttribute('aria-checked'))).toEqual(['false', 'true']);
    });

    it('chooses the row once when its box is pressed beside a control, without taking focus or a Tab stop', () => {
        const who = mountWho('trailingCheckbox');
        who.input().focus();
        const target = who.box('claude')!.querySelector<HTMLElement>('[tabindex]')!;
        expect(who.row('claude').contains(target)).toBe(false);
        expect(target.getAttribute('tabindex')).toBe('-1');
        expect(target.closest('[aria-hidden="true"]')).not.toBeNull();
        const down = new MouseEvent('pointerdown', { bubbles: true, cancelable: true });
        act(() => { target.dispatchEvent(down); });
        expect(down.defaultPrevented).toBe(true);
        who.click(target);
        expect(who.toggled.mock.calls.map(([id]) => id)).toEqual(['claude']);
        who.click(who.must('change'));
        expect(who.changed).toHaveBeenCalledTimes(1);
        expect(who.toggled).toHaveBeenCalledTimes(1);
        // Tab goes from the row to its control, never to the box.
        who.reach('claude', 'ArrowUp');
        who.key(who.input(), 'Tab');
        expect(who.must('change').contains(document.activeElement)).toBe(true);
    });

    it.each(['checkbox', 'trailingCheckbox'] as const)('leaves a command row a button with its own icon and no box (%s)', (mark) => {
        const who = mountWho(mark);
        expect(who.row('show-all').getAttribute('role')).toBe('button');
        expect(who.row('show-all').hasAttribute('aria-checked')).toBe(false);
        expect(who.get('logo:show-all')).not.toBeNull();
        expect(who.box('show-all')).toBeNull();
        who.reach('show-all', 'ArrowDown');
        who.key(who.input(), ' ');
        expect(who.showAll).toHaveBeenCalledTimes(1);
    });
});

it('says an added reviewer\'s setup on its own row, and moves to its Change control with ArrowDown and Tab', () => {
    const accountLifetime: ServerAccountScopeLifetime = {
        scope: { serverId: 'review-home', accountId: 'owner' },
        isCurrent: () => true,
        onRetire: () => ({ dispose() {} }),
    };
    const selected = ['First reviewer', 'Second reviewer'].map(title => ({
        kind: 'model' as const,
        launch: SessionServerStartSpawnDraftV1Schema.parse({
            executionTarget: { serverId: accountLifetime.scope.serverId, machineId: 'review-machine' },
            directory: { kind: 'path', path: '/review' }, permissionMode: 'read-only', title,
            agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
        }),
    }));
    function Reviewers() {
        const source = useContextualStartParticipantSource({
            accountLifetime, enabled: true, selected, query: 'reviewer', sessionsContext: '',
            showWhere: false, question: '', onChoose() {}, onReplace() {}, onProject() {}, onQuestionChange() {},
        });
        const model = useContextualStartComposer(source, { who: ['newAgent'], machine: 'fixed', folder: 'fixed' });
        return <ContextualStartComposerBody model={model} form="short" />;
    }
    const dom = mount(<Reviewers />);
    const second = dom.must('contextual-start-who:contextual-start-who:option-wrapper:who:added:1');
    const change = second.querySelector('[data-testid="second-opinion.change-model"]');
    expect(change).not.toBeNull();
    expect(second.querySelector('[role="checkbox"]')!.textContent).toContain('/review');
    expect(change!.textContent).not.toContain('/review');
    const search = dom.must('contextual-start-who:header:input');
    search.focus();
    expect(dom.key(search, 'ArrowDown').defaultPrevented).toBe(true);
    expect(dom.key(search, 'Tab').defaultPrevented).toBe(true);
    expect(change!.contains(document.activeElement)).toBe(true);
});

describe('SelectionList multiple selection without inline controls', () => {
    const options = [{ id: 'a', label: 'Alpha', disabled: true }, { id: 'b', label: 'Bravo' }, { id: 'c', label: 'Charlie' }];
    const list = (selectedIds: ReadonlySet<string>, onSelect: (id: string) => void) => (
        <SelectionList testID="plain" rootStep={{ id: 'root', inputPlaceholder: 'Search', sections: [{ kind: 'static', id: 's', options }] }}
            selection={{ kind: 'multiple', selectedIds }} onSelect={onSelect} onRequestClose={() => {}} keyboardHintsEnabled={false} disableTransitions />
    );

    it('opens with no active row when the first cannot be used, also after a row is chosen with the mouse (D6-5)', () => {
        const onSelect = vi.fn();
        const dom = mount(list(new Set(), onSelect));
        const active = () => dom.must('plain:header:input').getAttribute('aria-activedescendant');
        expect(active()).toBeNull();
        dom.key(dom.must('plain:header:input'), 'Enter');
        expect(onSelect).not.toHaveBeenCalled();
        dom.render(list(new Set(['c']), onSelect));
        expect(active()).toBeNull();
    });

    it('leaves Space to the search field and Enter to the row', () => {
        const onSelect = vi.fn();
        const dom = mount(list(new Set(), onSelect));
        const input = dom.must('plain:header:input');
        dom.key(input, 'ArrowDown');
        expect(dom.key(input, ' ').defaultPrevented).toBe(false);
        expect(onSelect).not.toHaveBeenCalled();
        dom.key(input, 'Enter');
        expect(onSelect.mock.calls.map(([id]) => id)).toEqual(['b']);
    });
});

describe('SelectionList row controls take the row that hosts them, whichever way the rows are supplied', () => {
    const ROWS = 12;
    // A row's DOM id is its own `testID`, which says nothing of its option id: the cell has to carry the option.
    const row = (index: number): SelectionListOption => ({
        id: `row-${index}`,
        testID: `custom-cell-${index}`,
        label: `Row ${index}`,
        rightAccessoryOutsidePressable: true,
        rightAccessory: () => (
            <IconButton testID={`details:row-${index}`} variant="plain" iconName="caret-right" accessibilityLabel={`Details, row ${index}`} onPress={() => {}} />
        ),
    });
    const rows = Array.from({ length: ROWS }, (_, index) => row(index));
    const directSource = (): SelectionListVirtualizedOptionSource => ({
        items: rows.map((option, optionIndex) => ({ kind: 'option', key: option.id, optionIndex, positionInSet: optionIndex + 1 })),
        optionCount: rows.length,
        stateKey: 'direct',
        getOption: (index) => rows[index]!,
        getOptionId: (index) => rows[index]?.id ?? '',
        findItemIndexByOptionIndex: (index) => (index >= 0 && index < rows.length ? index : -1),
        findOptionIndexById: (id) => rows.findIndex((option) => option.id === id),
        getFirstFocusableOptionIndex: () => 0,
        getNextFocusableOptionIndex: (current, direction) => (current + direction + rows.length) % rows.length,
        isFocusableOptionIndex: (index) => index >= 0 && index < rows.length,
        getHeader: () => ({ id: 'rows' }),
    });
    const steps: Record<string, () => SelectionListStep> = {
        'a static section': () => ({ id: 'root', inputPlaceholder: 'Search', sections: [{ kind: 'static', id: 'rows', options: rows }] }),
        'a direct virtualized source': () => ({ id: 'root', inputPlaceholder: 'Search', sections: [], virtualizedOptionSource: directSource() }),
    };

    it.each(Object.keys(steps))('makes the row of a control that took focus the active row, across rows, in %s', (name) => {
        const dom = mount(
            <SelectionList testID="rows" rootStep={steps[name]!()} selection={{ kind: 'multiple', selectedIds: new Set() }} selectionMark="checkbox"
                optionsHostInlineControls onSelect={() => {}} onRequestClose={() => {}} keyboardHintsEnabled={false} disableTransitions />,
        );
        const active = () => document.getElementById(dom.must('rows:header:input').getAttribute('aria-activedescendant') ?? '');
        const cellOf = (index: number) => dom.must(`rows:root:option-wrapper:row-${index}`).querySelector<HTMLElement>('[role="gridcell"]')!;
        for (const index of [ROWS - 2, 3, ROWS - 1]) {
            act(() => dom.must(`details:row-${index}`).focus());
            expect(cellOf(index).id).toBe(`custom-cell-${index}`);
            expect(active()).toBe(cellOf(index));
        }
    });
});
