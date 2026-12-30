import { act, createRef, useLayoutEffect, type ReactNode, type RefObject } from 'react';
import { Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import { describe, expect, it, vi } from 'vitest';

import { mountThroughReactNativeWeb } from '../../rnwMount.testSupport.js';
import { HappierUiPlatformProvider } from '../../environment/context.js';
import { createHappierCollectionDraftTitleStore } from './collectionModel.js';
import { readHitAreaReach } from '../interaction/hitArea.testSupport.js';
import { NATIVE_COLLECTION_VIRTUALIZER } from './nativeCollectionVirtualizer.js';
import {
  HAPPIER_COLLECTION_LIST_METRICS,
  HappierCollectionList,
  HappierCollectionListGroupLabel,
  useHappierCollectionDraftRowTitle,
  type HappierCollectionListHost,
} from './CollectionList.js';

// The host primitives are the injected boundary; the anatomy under test is the presentation's own.
const host: HappierCollectionListHost = {
  Text: (props) => (
    <Text testID={`text-${props.role}`} {...(props.accessibilityRole ? { role: 'heading' as const } : {})}>
      {props.children}
    </Text>
  ),
  Scroller: (props: Readonly<{ children: ReactNode }>) => <ScrollView testID="scroller">{props.children}</ScrollView>,
  SearchField: (props) => <TextInput testID={props.testID ?? 'search'} value={props.value} placeholder={props.placeholder} />,
  surfaceStyle: null,
};

function textOf(container: HTMLElement, testID: string) {
  return container.querySelector(`[data-testid="${testID}"]`)?.textContent ?? null;
}

describe('HappierCollectionList (list presentation)', () => {
  it('renders the header slot: title, a count only once known, the add control, and search only when asked', async () => {
    const mount = mountThroughReactNativeWeb(
      <HappierCollectionList host={host} title="Agents" count={null} headerAction={<View testID="add" />}>
        <Text>row</Text>
      </HappierCollectionList>,
    );
    expect(textOf(mount.container, 'text-title')).toBe('Agents');
    expect(textOf(mount.container, 'text-count')).toBeNull();
    expect(mount.container.querySelector('[data-testid="add"]')).not.toBeNull();
    expect(mount.container.querySelector('[data-testid="search"]')).toBeNull();

    await mount.render(
      <HappierCollectionList
        host={host}
        title="Agents"
        count={20}
        search={{ value: '', onChangeText: () => {}, placeholder: 'Search agents' }}
      >
        <Text>row</Text>
      </HappierCollectionList>,
    );
    expect(textOf(mount.container, 'text-count')).toBe('20');
    expect(mount.container.querySelector('[data-testid="search"]')).not.toBeNull();
    mount.unmount();
  });

  it('omits the heading for a list its surface already names, keeping its search', () => {
    const mount = mountThroughReactNativeWeb(
      <HappierCollectionList host={host} search={{ value: '', onChangeText: () => {}, placeholder: 'Search sources' }}>
        <Text>row</Text>
      </HappierCollectionList>,
    );
    expect(mount.container.querySelector('[data-testid="text-title"]')).toBeNull();
    expect(mount.container.querySelector('[role="heading"]')).toBeNull();
    expect(mount.container.querySelector('[data-testid="search"]')).not.toBeNull();
    mount.unmount();
  });

  it('keeps the count and add action when the surrounding page already names the collection', () => {
    const mount = mountThroughReactNativeWeb(
      <HappierCollectionList host={host} count={9} headerAction={<View testID="add" />} />,
    );
    expect(mount.container.querySelector('[role="heading"]')).toBeNull();
    expect(textOf(mount.container, 'text-count')).toBe('9');
    expect(mount.container.querySelector('[data-testid="add"]')).not.toBeNull();
    mount.unmount();
  });

  it('lets rows that own their scrolling replace the host scroller', () => {
    const mount = mountThroughReactNativeWeb(
      <HappierCollectionList host={host} title="Teams" scrollContent={<ScrollView testID="virtualized" />} />,
    );
    expect(mount.container.querySelector('[data-testid="virtualized"]')).not.toBeNull();
    expect(mount.container.querySelector('[data-testid="scroller"]')).toBeNull();
    mount.unmount();
  });

  it('scrolls a column head with its rows: one scroller under a sticky title row, with a rule only once rows pass under it', () => {
    const columnHost: HappierCollectionListHost = {
      ...host,
      scrollHead: { useStyle: () => ({ surface: { backgroundColor: 'rgb(1, 2, 3)' }, ruleColor: 'rgb(4, 5, 6)' }) },
    };
    const mount = mountThroughReactNativeWeb(
      <HappierCollectionList host={columnHost} title="Boards" createAction={<View testID="new" />}
        strip={<Text testID="band">band</Text>} filters={{ targetCount: 1, content: <Text testID="filter">filter</Text> }}>
        <Text testID="row">row</Text>
      </HappierCollectionList>,
    );
    const scroller = mount.container.querySelector('[data-testid="scroller"]')!;
    // Everything under the title row scrolls with the rows in the one scroller.
    for (const id of ['text-title', 'new', 'band', 'filter', 'row']) {
      expect(scroller.querySelector(`[data-testid="${id}"]`), id).not.toBeNull();
    }
    // The title row (title, New) sticks at the scroller's top, painted, so it stays one click away.
    const head = scroller.querySelector('[data-testid="collection-list-sticky-head"]') as HTMLElement;
    expect(head.contains(scroller.querySelector('[data-testid="new"]'))).toBe(true);
    expect(head.contains(scroller.querySelector('[data-testid="band"]'))).toBe(false);
    expect(getComputedStyle(head).position).toBe('sticky');
    expect(getComputedStyle(head).top).toBe('0px');
    // At rest the head paints nothing over the column's plane, which may be glass: no ground of its own, no rule.
    const ground = head.querySelector('[data-testid="collection-list-sticky-head:ground"]') as HTMLElement;
    expect(getComputedStyle(head).backgroundColor).not.toBe('rgb(1, 2, 3)');
    expect(getComputedStyle(ground).backgroundColor).toBe('rgb(1, 2, 3)');
    expect(getComputedStyle(ground).opacity).toBe('0');
    expect(ground.querySelector('[data-testid="collection-list-sticky-head:rule"]')).not.toBeNull();
    // Once rows pass beneath, the ground covers them and the rule parts them from the title.
    const sentinel = head.previousElementSibling as HTMLElement;
    sentinel.getBoundingClientRect = () => ({ top: -40 }) as DOMRect;
    scroller.dispatchEvent(new Event('scroll'));
    expect(getComputedStyle(ground).opacity).toBe('1');
    mount.unmount();
  });

  it('hands its head to the React Native list that scrolls its rows: drawn once, the title row sticking over the whole list', () => {
    const columnHost: HappierCollectionListHost = {
      ...host,
      scrollHead: { useStyle: () => ({ surface: { backgroundColor: 'rgb(1, 2, 3)' }, ruleColor: 'rgb(4, 5, 6)' }) },
    };
    const rows = NATIVE_COLLECTION_VIRTUALIZER.render({
      kind: 'sections',
      sections: [{ key: 'recent', data: [{ id: 'a' }, { id: 'b' }] }],
      renderSectionHeader: () => <Text testID="group-label">Recent</Text>,
      keyForItem: (item: { id: string }) => item.id,
      renderItem: (item: { id: string }) => <Text testID={`row-${item.id}`}>{item.id}</Text>,
      role: 'list', testID: 'column-rows', onHandle: () => undefined,
    });
    const mount = mountThroughReactNativeWeb(
      <HappierCollectionList host={columnHost} title="Reviews" createAction={<View testID="new" />}
        strip={<Text testID="band">band</Text>} scrollContent={rows} />,
    );
    const list = mount.container.querySelector('[data-testid="column-rows"]')!;
    // One scroller: the title row, the band and the rows all scroll in the list; nothing is drawn above it.
    expect(mount.container.querySelectorAll('[data-testid="collection-list-sticky-head"]')).toHaveLength(1);
    expect(mount.container.querySelectorAll('[data-testid="text-title"]')).toHaveLength(1);
    for (const id of ['text-title', 'new', 'band', 'row-a']) {
      expect(list.querySelector(`[data-testid="${id}"]`), id).not.toBeNull();
    }
    const head = list.querySelector('[data-testid="collection-list-sticky-head"]') as HTMLElement;
    expect(getComputedStyle(head).position).toBe('sticky');
    // Its list-header cell takes no box, so the title row sticks against the whole list, not inside its own cell.
    expect(getComputedStyle(head.parentElement!).display).toBe('contents');
    // A group label pinned at the top would slide under the title row: under a column head, labels scroll.
    let label: HTMLElement | null = list.querySelector('[data-testid="group-label"]');
    while (label && label !== list) {
      expect(getComputedStyle(label).position).not.toBe('sticky');
      label = label.parentElement;
    }
    mount.unmount();
  });

  describe('the title a column head offers to its list', () => {
    const columnHost: HappierCollectionListHost = {
      ...host,
      scrollHead: { useStyle: () => ({ surface: {}, ruleColor: 'rgb(4, 5, 6)' }) },
    };
    const columnRows = (kind: 'flat' | 'sections', items: readonly Readonly<{ id: string }>[] = [{ id: 'a' }]) =>
      NATIVE_COLLECTION_VIRTUALIZER.render({
        ...(kind === 'flat'
          ? { kind: 'flat', items } as const
          : { kind: 'sections', sections: [{ key: 'recent', data: items }], renderSectionHeader: () => null } as const),
        keyForItem: (item: Readonly<{ id: string }>) => item.id,
        renderItem: (item: Readonly<{ id: string }>) => <Text testID={`row-${item.id}`}>{item.id}</Text>,
        role: 'list', testID: 'column-rows', onHandle: () => undefined,
      });
    // What a menu or a form opened from the title hangs from, and how often the title's content was mounted.
    const setup = () => {
      const anchor = createRef<View>();
      const count = { mounts: 0 };
      function Title() {
        useLayoutEffect(() => { count.mounts += 1; }, []);
        return <View ref={anchor} testID="title-anchor" />;
      }
      const column = (scrollContent: ReactNode) => (
        <HappierCollectionList host={columnHost} titleControl={<Title />} scrollContent={scrollContent} />
      );
      const shown = (container: HTMLElement) => [...container.querySelectorAll<HTMLElement>('[data-testid="title-anchor"]')];
      return { anchor, count, column, shown };
    };

    it.each([
      { kind: 'flat', items: [{ id: 'a' }], rows: 'ungrouped' },
      { kind: 'flat', items: [], rows: 'no' },
      { kind: 'sections', items: [{ id: 'a' }], rows: 'grouped' },
    ] as const)('mounts once with $rows rows, and its ref holds the title the list draws', ({ kind, items }) => {
      const { anchor, count, column, shown } = setup();
      const mount = mountThroughReactNativeWeb(column(columnRows(kind, items)));
      expect(shown(mount.container)).toHaveLength(1);
      expect(mount.container.querySelector('[data-testid="column-rows"]')!.contains(shown(mount.container)[0]!)).toBe(true);
      expect(anchor.current).toBe(shown(mount.container)[0]);
      expect(count.mounts).toBe(1);
      mount.unmount();
    });

    it('stays one title, held by its ref, from a state that draws no list to rows and back', async () => {
      const { anchor, column, shown } = setup();
      const state = <View testID="state" />;
      const mount = mountThroughReactNativeWeb(column(state));
      // Nothing claims the head: the list draws it above the state.
      expect(shown(mount.container)).toHaveLength(1);
      expect(anchor.current).toBe(shown(mount.container)[0]);
      for (const kind of ['flat', 'sections'] as const) {
        await mount.render(column(columnRows(kind)));
        expect(shown(mount.container), kind).toHaveLength(1);
        expect(mount.container.querySelector('[data-testid="column-rows"]')!.contains(shown(mount.container)[0]!), kind).toBe(true);
        expect(anchor.current, kind).toBe(shown(mount.container)[0]);
        await mount.render(column(state));
        expect(shown(mount.container), kind).toHaveLength(1);
        expect(anchor.current, kind).toBe(shown(mount.container)[0]);
      }
      mount.unmount();
    });

    // Reviews, live 2026-12-15: "zqx" matched nothing after "z", the grouped rows gave way to an empty list, and the
    // rest of the word went nowhere.
    it('keeps the search focused while its query takes a grouped list to no rows and back', async () => {
      const searchHost: HappierCollectionListHost = {
        ...columnHost,
        SearchToggle: () => <View testID="magnifier" />,
        SearchField: (props) => (
          <TextInput ref={props.inputRef as RefObject<TextInput | null> | undefined} testID="field" value={props.value} />
        ),
      };
      const column = (query: string, rows: ReactNode) => (
        <HappierCollectionList host={searchHost} title="Reviews" scrollContent={rows}
          search={{ value: query, onChangeText: () => undefined, placeholder: 'Search', collapsible: true }} />
      );
      const mount = mountThroughReactNativeWeb(column('z', columnRows('sections')));
      const fields = () => [...mount.container.querySelectorAll<HTMLInputElement>('[data-testid="field"]')];
      act(() => { fields()[0]!.focus(); });
      for (const [query, rows] of [['zq', columnRows('flat', [])], ['z', columnRows('sections')]] as const) {
        await mount.render(column(query, rows));
        expect(fields(), query).toHaveLength(1);
        expect(fields()[0]!.value).toBe(query);
        expect(document.activeElement, query).toBe(fields()[0]);
      }
      mount.unmount();
    });
  });

  it('shows filters only while they have something to act on', async () => {
    const filters = (targetCount: number) => ({ targetCount, content: <Text testID="show-archived">Show archived</Text> });
    const mount = mountThroughReactNativeWeb(
      <HappierCollectionList host={host} title="Teams" filters={filters(0)} />,
    );
    expect(mount.container.querySelector('[data-testid="show-archived"]')).toBeNull();
    await mount.render(<HappierCollectionList host={host} title="Teams" filters={filters(2)} />);
    expect(mount.container.querySelector('[data-testid="show-archived"]')).not.toBeNull();
    mount.unmount();
  });

  it("sets the search field and the filters on the page's gutter when a page lists under its own title", () => {
    const leftMargin = (el: Element | null) => (el ? getComputedStyle(el).marginLeft : null);
    // This host draws the field's frame from the style the list hands it, as the app's field does.
    const styledHost: HappierCollectionListHost = {
      ...host,
      SearchField: (props) => <TextInput testID={props.testID ?? 'search'} style={props.style as never} value={props.value} />,
    };
    const tools = (toolsInsetPx?: number) => (
      <HappierCollectionList
        host={styledHost}
        testID="list"
        {...(toolsInsetPx === undefined ? {} : { toolsInsetPx })}
        search={{ testID: 'search', value: '', onChangeText: () => {}, placeholder: 'Search' }}
        filters={{ targetCount: 2, content: <Text testID="switch">All</Text> }}
      />
    );
    const column = mountThroughReactNativeWeb(tools());
    // In a column the tools keep the rows' gutter.
    const gutter = `${HAPPIER_COLLECTION_LIST_METRICS.toolsInset}px`;
    expect(leftMargin(column.container.querySelector('[data-testid="search"]'))).toBe(gutter);
    const columnFilters = column.container.querySelector('[data-testid="switch"]')?.parentElement ?? null;
    expect(leftMargin(columnFilters)).toBe(gutter);
    column.unmount();
    const page = mountThroughReactNativeWeb(tools(16));
    expect(leftMargin(page.container.querySelector('[data-testid="switch"]')?.parentElement ?? null)).toBe('16px');
    expect(leftMargin(page.container.querySelector('[data-testid="search"]'))).toBe('16px');
    page.unmount();
  });

  it('keeps a collapsible search behind its magnifier until opened, and closing it clears the query', async () => {
    let query = '';
    const searchHost: HappierCollectionListHost = {
      ...host,
      SearchToggle: (props) => <Pressable testID={props.testID} accessibilityState={{ selected: props.open }} onPress={props.onPress}><Text>find</Text></Pressable>,
      // The field opens in the title row in place of the title, with its own close.
      SearchField: (props) => (
        <View>
          <TextInput testID={props.testID ?? 'search'} value={props.value} placeholder={props.placeholder} />
          {props.onClose ? <Pressable testID="search:close" onPress={props.onClose}><Text>close</Text></Pressable> : null}
        </View>
      ),
    };
    const list = () => (
      <HappierCollectionList host={searchHost} title="Discussions"
        search={{ testID: 'search', value: query, onChangeText: (next) => { query = next; }, placeholder: 'Search discussions', collapsible: true }}>
        <Text>row</Text>
      </HappierCollectionList>
    );
    const mount = mountThroughReactNativeWeb(list());
    const toggle = () => mount.container.querySelector<HTMLElement>('[data-testid="search:toggle"]');
    expect(toggle()).not.toBeNull();
    expect(mount.container.querySelector('[data-testid="search"]')).toBeNull();

    act(() => { toggle()!.click(); });
    expect(mount.container.querySelector('[data-testid="search"]')).not.toBeNull();

    expect(textOf(mount.container, 'text-title')).toBeNull();
    query = 'release';
    await mount.render(list());
    act(() => { mount.container.querySelector<HTMLElement>('[data-testid="search:close"]')!.click(); });
    expect(query).toBe('');
    await mount.render(list());
    expect(mount.container.querySelector('[data-testid="search"]')).toBeNull();
    mount.unmount();
  });

  it('hands focus back to the magnifier that returns when the field closes, so the magnifier sees its focus', async () => {
    // The magnifier is gone while the field stands in its place and mounts again on close; the focus it is handed
    // must reach it as a focus event, or its keyboard ring never draws (J28, Visual Check p311).
    let query = 'release';
    const focusEvents: string[] = [];
    const searchHost: HappierCollectionListHost = {
      ...host,
      SearchToggle: (props) => (
        <Pressable testID={props.testID} onPress={props.onPress} onFocus={() => { focusEvents.push('toggle'); }}
          ref={(node: unknown) => {
            const element = node as { focus?: () => void } | null;
            props.controlRef?.(element ? { focus: () => element.focus?.() } : null);
          }}><Text>find</Text></Pressable>
      ),
      SearchField: (props) => (
        <View>
          <TextInput testID={props.testID ?? 'search'} value={props.value} placeholder={props.placeholder} />
          {props.onClose ? <Pressable testID="search:close" onPress={props.onClose}><Text>close</Text></Pressable> : null}
        </View>
      ),
    };
    const list = () => (
      <HappierCollectionList host={searchHost} title="Sessions"
        search={{ testID: 'search', value: query, onChangeText: (next) => { query = next; }, placeholder: 'Search sessions', collapsible: true }}>
        <Text>row</Text>
      </HappierCollectionList>
    );
    const mount = mountThroughReactNativeWeb(list());
    expect(mount.container.querySelector('[data-testid="search:toggle"]')).toBeNull();
    await act(async () => { mount.container.querySelector<HTMLElement>('[data-testid="search:close"]')!.click(); });
    await mount.render(list());
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    const toggle = mount.container.querySelector<HTMLElement>('[data-testid="search:toggle"]');
    expect(toggle).not.toBeNull();
    expect(document.activeElement).toBe(toggle);
    expect(focusEvents).toEqual(['toggle']);
    mount.unmount();
  });

  it('keeps the magnifier and the add control together at the title row\'s end', () => {
    const searchHost: HappierCollectionListHost = {
      ...host,
      SearchToggle: (props) => <Pressable testID={props.testID} onPress={props.onPress}><Text>find</Text></Pressable>,
    };
    const mount = mountThroughReactNativeWeb(
      <HappierCollectionList host={searchHost} title="Boards" headerAction={<View testID="add" />}
        search={{ testID: 'search', value: '', onChangeText: () => {}, placeholder: 'Search', collapsible: true }} />,
    );
    const toggle = mount.container.querySelector<HTMLElement>('[data-testid="search:toggle"]')!;
    const add = mount.container.querySelector<HTMLElement>('[data-testid="add"]')!;
    // One trailing cluster: the title row spreads the heading from it, never the magnifier from the "+".
    expect(toggle.parentElement!.contains(add)).toBe(true);
    expect(toggle.parentElement!.contains(mount.container.querySelector('[data-testid="text-title"]'))).toBe(false);
    mount.unmount();
  });

  it('paints the list ground the host reads while rendering, so a theme switch repaints a mounted list', async () => {
    let ground = 'rgb(20, 20, 20)';
    const themedHost: HappierCollectionListHost = {
      ...host,
      Scroller: (props) => <ScrollView testID="scroller" style={props.style as never}>{props.children}</ScrollView>,
      surfaceStyle: { backgroundColor: 'rgb(1, 1, 1)' },
      useSurfaceStyle: () => ({ backgroundColor: ground }),
    };
    const list = () => <HappierCollectionList testID="list" host={themedHost} title="Boards"><Text>row</Text></HappierCollectionList>;
    const mount = mountThroughReactNativeWeb(list());
    const paint = (testID: string) => getComputedStyle(mount.container.querySelector<HTMLElement>(`[data-testid="${testID}"]`)!).backgroundColor;
    expect(paint('list')).toBe('rgb(20, 20, 20)');
    expect(paint('scroller')).toBe('rgb(20, 20, 20)');
    ground = 'rgb(250, 250, 250)';
    await mount.render(list());
    expect(paint('list')).toBe('rgb(250, 250, 250)');
    expect(paint('scroller')).toBe('rgb(250, 250, 250)');
    mount.unmount();
  });

  it('ends a plain label\'s own operation ("+") on the header\'s edge, and a trailing state on the rows\' text edge', () => {
    const mount = mountThroughReactNativeWeb(
      <HappierCollectionListGroupLabel host={host} testID="group" title="Presets" actions={<View testID="add" />}
        trailing={<Text testID="state">Loaded when used</Text>} />,
    );
    const add = mount.container.querySelector<HTMLElement>('[data-testid="add"]');
    const state = mount.container.querySelector<HTMLElement>('[data-testid="state"]');
    expect(add).not.toBeNull();
    // The header's "+" ends its square on the gutter (the label's own padding); the label's operation does too.
    expect(getComputedStyle(add!.parentElement!).marginRight).toBe('0px');
    expect(getComputedStyle(state!.parentElement!).marginRight).not.toBe('0px');
    mount.unmount();
  });

  it('announces a group label one level below the page title, folding or not', async () => {
    const glyphHost: HappierCollectionListHost = { ...host, useGroupGlyphColor: () => '#000' };
    const mount = mountThroughReactNativeWeb(<HappierCollectionListGroupLabel host={host} testID="group" title="Chats" />);
    const level = () => mount.container.querySelector('[data-testid="group"]')?.getAttribute('aria-level');
    expect(level()).toBe('2');
    await mount.render(<HappierCollectionListGroupLabel host={glyphHost} testID="group" title="Chats"
      disclosure={{ expanded: true, onToggle: () => {} }} />);
    expect(level()).toBe('2');
    mount.unmount();
  });

  // One section-header anatomy (owner 2026-12-10): under a precise pointer the count and the fold chevron wait for the
  // label's hover or keyboard focus, so the column's labels read as quiet titles at rest; they keep their place and
  // stay in the accessibility tree while hidden.
  it('reveals a label\'s count and chevron only while it is hovered or focused under a precise pointer', async () => {
    const previousMatchMedia = globalThis.matchMedia;
    // Browser input capability is the boundary; the label owner stays real.
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(pointer: fine)' || query === '(hover: hover)',
      addEventListener: () => {}, removeEventListener: () => {} }));
    const glyphHost: HappierCollectionListHost = { ...host, useGroupGlyphColor: () => '#000' };
    const mount = mountThroughReactNativeWeb(
      <HappierCollectionListGroupLabel host={glyphHost} testID="group" title="Pinned" count={7} countTestID="count"
        disclosure={{ expanded: true, onToggle: () => {} }} />,
    );
    try {
      const hiddenFrom = (testID: string) => {
        const target = mount.container.querySelector<HTMLElement>(`[data-testid="${testID}"]`);
        expect(target).not.toBeNull();
        for (let node: HTMLElement | null = target; node && node !== mount.container; node = node.parentElement) {
          if (getComputedStyle(node).opacity === '0') return true;
        }
        return false;
      };
      const label = mount.container.querySelector<HTMLElement>('[data-testid="group"]')!;
      expect(hiddenFrom('text-groupCount')).toBe(true);
      expect(hiddenFrom('group:chevron')).toBe(true);
      act(() => { label.dispatchEvent(new Event('pointerover', { bubbles: true })); });
      expect(hiddenFrom('text-groupCount')).toBe(false);
      expect(hiddenFrom('group:chevron')).toBe(false);
      act(() => { label.dispatchEvent(new Event('pointerout', { bubbles: true })); });
      expect(hiddenFrom('text-groupCount')).toBe(true);
      const press = mount.container.querySelector<HTMLElement>('[data-testid="group:open"]')!;
      act(() => { press.focus(); });
      expect(hiddenFrom('text-groupCount')).toBe(false);
      act(() => { press.blur(); });
      expect(hiddenFrom('text-groupCount')).toBe(true);

      await mount.render(<HappierCollectionListGroupLabel host={glyphHost} testID="folder" title="geometry" count={3}
        disclosure={{ expanded: false, onToggle: () => {}, alwaysShowChevron: true }} />);
      // Folded, a folder says how many rows it hides; open, its rows are listed and no empty place parts name and chevron.
      expect(hiddenFrom('text-groupCount')).toBe(false);
      expect(hiddenFrom('folder:chevron')).toBe(false);
      await mount.render(<HappierCollectionListGroupLabel host={glyphHost} testID="folder" title="geometry" count={3}
        disclosure={{ expanded: true, onToggle: () => {}, alwaysShowChevron: true }} />);
      expect(mount.container.querySelector('[data-testid="text-groupCount"]')).toBeNull();
      expect(hiddenFrom('folder:chevron')).toBe(false);

      // A plain label says its count the same way.
      await mount.render(<HappierCollectionListGroupLabel host={glyphHost} testID="group" title="Library" count={343} countTestID="count" />);
      expect(hiddenFrom('text-groupCount')).toBe(true);
      act(() => { mount.container.querySelector<HTMLElement>('[data-testid="group"]')!.dispatchEvent(new Event('pointerover', { bubbles: true })); });
      expect(hiddenFrom('text-groupCount')).toBe(false);
    } finally {
      mount.unmount();
      vi.stubGlobal('matchMedia', previousMatchMedia);
    }
  });

  // BR-2 (boundary review 2026-12-11): a section heading's own operations (⋯, "+") are tier-three controls. Under a
  // precise pointer they wait for the label's hover or focus, or while one of their menus is open; a browser that
  // cannot hover (a finger) always shows them.
  it('shows a disclosure label\'s actions only while it is hovered, focused or held open under a precise pointer, and always on touch', async () => {
    const previousMatchMedia = globalThis.matchMedia;
    const setPointer = (fine: boolean) => vi.stubGlobal('matchMedia', (query: string) => ({
      matches: fine && (query === '(pointer: fine)' || query === '(hover: hover)'),
      addEventListener: () => {}, removeEventListener: () => {} }));
    const glyphHost: HappierCollectionListHost = { ...host, useGroupGlyphColor: () => '#000' };
    const label = (held = false) => (
      <HappierCollectionListGroupLabel host={glyphHost} testID="group" title="Leads" count={0}
        disclosure={{ expanded: true, onToggle: () => {}, onOpen: () => {} }}
        actions={<Pressable testID="group-actions-probe" accessibilityRole="button" onPress={() => {}} />}
        actionsHeld={held} />
    );
    const hiddenFrom = (container: HTMLElement, testID: string) => {
      const target = container.querySelector<HTMLElement>(`[data-testid="${testID}"]`);
      expect(target).not.toBeNull();
      for (let node: HTMLElement | null = target; node && node !== container; node = node.parentElement) {
        if (getComputedStyle(node).opacity === '0') return true;
      }
      return false;
    };
    setPointer(true);
    const mount = mountThroughReactNativeWeb(label());
    try {
      const root = mount.container.querySelector<HTMLElement>('[data-testid="group"]')!;
      expect(hiddenFrom(mount.container, 'group-actions-probe')).toBe(true);
      act(() => { root.dispatchEvent(new Event('pointerover', { bubbles: true })); });
      expect(hiddenFrom(mount.container, 'group-actions-probe')).toBe(false);
      act(() => { root.dispatchEvent(new Event('pointerout', { bubbles: true })); });
      expect(hiddenFrom(mount.container, 'group-actions-probe')).toBe(true);
      const target = (testID: string) => mount.container.querySelector<HTMLElement>(`[data-testid="${testID}"]`)!;
      act(() => target('group:open').focus());
      expect(hiddenFrom(mount.container, 'group-actions-probe')).toBe(false);
      act(() => target('group:fold').focus());
      expect(document.activeElement).toBe(target('group:fold'));
      expect(hiddenFrom(mount.container, 'group:chevron')).toBe(false);
      act(() => target('group-actions-probe').focus());
      expect(document.activeElement).toBe(target('group-actions-probe'));
      expect(hiddenFrom(mount.container, 'group-actions-probe')).toBe(false);
      act(() => target('group-actions-probe').blur());
      expect(hiddenFrom(mount.container, 'group-actions-probe')).toBe(true);
      await mount.render(label(true));
      expect(hiddenFrom(mount.container, 'group-actions-probe')).toBe(false);
    } finally {
      mount.unmount();
    }
    setPointer(false);
    const touch = mountThroughReactNativeWeb(label());
    try {
      expect(hiddenFrom(touch.container, 'group-actions-probe')).toBe(false);
    } finally {
      touch.unmount();
      vi.stubGlobal('matchMedia', previousMatchMedia);
    }
  });

  it('labels a group with its title and count', () => {
    const mount = mountThroughReactNativeWeb(
      <HappierCollectionListGroupLabel host={host} title="Available to install" count={4} first />,
    );
    expect(textOf(mount.container, 'text-groupTitle')).toBe('Available to install');
    expect(textOf(mount.container, 'text-groupCount')).toBe('4');
    mount.unmount();
  });

  // A colliding group names its Machine: a narrow column shortens the shared host name, never the end that
  // tells two same-named groups apart (its short id, Offline).
  it('shortens a long detail before the end that tells same-named groups apart', () => {
    const glyphHost: HappierCollectionListHost = { ...host, useGroupGlyphColor: () => '#000' };
    const mount = mountThroughReactNativeWeb(
      <HappierCollectionListGroupLabel host={glyphHost} testID="group" title="Chats" detail="NLDW3-5-36-33"
        detailEnd="e3b5 · Offline" disclosure={{ expanded: true, onToggle: () => {} }} />,
    );
    const texts = [...mount.container.querySelectorAll('[data-testid="text-groupCount"]')] as HTMLElement[];
    const name = texts.find(element => element.textContent === 'NLDW3-5-36-33');
    const end = texts.find(element => element.textContent?.includes('e3b5 · Offline'));
    expect(name).toBeTruthy();
    expect(end).toBeTruthy();
    const slotShrink = (element: HTMLElement) => Number(getComputedStyle(element.parentElement!).flexShrink);
    expect(slotShrink(name!)).toBeGreaterThan(0);
    expect(slotShrink(end!)).toBe(0);
    mount.unmount();
  });

  it('folds its rows from the label, or opens what it stands for while a separate control folds', async () => {
    const calls: string[] = [];
    const glyphHost: HappierCollectionListHost = { ...host, useGroupGlyphColor: () => '#000' };
    const press = (container: HTMLElement, testID: string) => {
      const target = container.querySelector(`[data-testid="${testID}"]`) as HTMLElement | null;
      expect(target).not.toBeNull();
      act(() => { target!.click(); });
    };
    const mount = mountThroughReactNativeWeb(
      <HappierCollectionListGroupLabel host={glyphHost} testID="group" title="happier" count={3}
        disclosure={{ expanded: true, onToggle: () => calls.push('toggle') }} rollup={<Text testID="rollup">3/5</Text>} />,
    );
    // Expanded: the rollup is redundant with the rows below, so it is not drawn.
    expect(mount.container.querySelector('[data-testid="rollup"]')).toBeNull();
    expect(mount.container.querySelector('[data-testid="group:open"]')?.getAttribute('aria-expanded')).toBe('true');
    press(mount.container, 'group:open');
    expect(calls).toEqual(['toggle']);
    expect(mount.container.querySelector('[data-testid="group:fold"]')).toBeNull();

    await mount.render(
      <HappierCollectionListGroupLabel host={glyphHost} testID="group" title="Needs you" count={4}
        disclosure={{ expanded: false, onToggle: () => calls.push('toggle'), onOpen: () => calls.push('open') }}
        rollup={<Text testID="rollup">4</Text>} />,
    );
    expect(mount.container.querySelector('[data-testid="rollup"]')).not.toBeNull();
    press(mount.container, 'group:open');
    press(mount.container, 'group:fold');
    expect(calls).toEqual(['toggle', 'open', 'toggle']);
    expect(mount.container.querySelector('[data-testid="group:fold"]')?.getAttribute('aria-expanded')).toBe('false');
    mount.unmount();
  });

  // The fold chevron abuts the lead it folds (no gap between the two targets): its hit area never reaches back
  // into the lead, and still reaches the WCAG floor by taking the share the lead's side cannot give from the
  // spacer after it.
  it("keeps the separate fold control's hit area off the lead and on the pointer floor", () => {
    const glyphHost: HappierCollectionListHost = { ...host, useGroupGlyphColor: () => '#000' };
    const mount = mountThroughReactNativeWeb(
      <HappierCollectionListGroupLabel host={glyphHost} testID="group" title="Needs you" count={4}
        disclosure={{ expanded: true, onToggle: () => {}, onOpen: () => {} }} />,
    );
    try {
      const fold = mount.container.querySelector<HTMLElement>('[data-testid="group:fold"]')!;
      const reach = readHitAreaReach(fold);
      expect(reach).not.toBeNull();
      expect(reach!.left).toBeCloseTo(0);
      expect(reach!.top).toBeGreaterThan(0);
      expect(16 + reach!.left + reach!.right).toBeGreaterThanOrEqual(24);
    } finally {
      mount.unmount();
    }
  });

  it("keeps a finger's fold hit area off the lead", () => {
    const glyphHost: HappierCollectionListHost = { ...host, useGroupGlyphColor: () => '#000' };
    const mount = mountThroughReactNativeWeb(
      <HappierUiPlatformProvider platform={{ platform: 'ios', colorScheme: 'light' }}>
        <HappierCollectionListGroupLabel host={glyphHost} testID="group" title="Needs you" count={4}
          disclosure={{ expanded: true, onToggle: () => {}, onOpen: () => {} }} />
      </HappierUiPlatformProvider>,
    );
    try {
      const fold = mount.container.querySelector<HTMLElement>('[data-testid="group:fold"]')!;
      const frame = fold.querySelector<HTMLElement>(':scope > [data-happier-hit-area="true"]');
      expect(frame).not.toBeNull();
      const style = getComputedStyle(frame!);
      expect(Number.parseFloat(style.left)).toBeCloseTo(0);
      // Away from the lead it still reaches toward the 44 pt target.
      expect(-Number.parseFloat(style.right)).toBeGreaterThan(0);
      expect(-Number.parseFloat(style.top)).toBeGreaterThan(0);
    } finally {
      mount.unmount();
    }
  });

  it('titles the draft row from the typed name, falling back to the placeholder', () => {
    const titles = createHappierCollectionDraftTitleStore();
    function DraftRow() {
      const draft = useHappierCollectionDraftRowTitle(titles, 'New pool');
      return <Text testID="draft">{`${draft.title}|${draft.untitled}`}</Text>;
    }
    const mount = mountThroughReactNativeWeb(<DraftRow />);
    expect(textOf(mount.container, 'draft')).toBe('New pool|true');
    act(() => titles.publish('  Build box '));
    expect(textOf(mount.container, 'draft')).toBe('Build box|false');
    mount.unmount();
  });
});
