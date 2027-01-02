import * as React from 'react';
import { act } from 'react';
import { create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { Pressable, StyleSheet, View } from 'react-native';
import { afterEach, expect, it, vi } from 'vitest';
import { formatTriageTimestampV1 } from '@happier-dev/triage-protocol/v1';
import { HAPPIER_CATALOG_LIST_ROLE } from '../presentation/capabilities/CapabilityAddBody.js';

const platform = vi.hoisted(() => ({ os: 'ios' as 'android' | 'ios' | 'web', fontScale: 1 }));

// The native SDK is the boundary. Keep the real host barrel, Collection row,
// virtualizer adapter and the author's accessibility callback beneath it.
vi.mock('react-native', () => ({
  Platform: {
    get OS() { return platform.os; },
    select: <T,>(values: { android?: T; ios?: T; web?: T; native?: T; default?: T }) => values[platform.os] ?? values.native ?? values.default,
  },
  Easing: { bezier: () => (value: number) => value },
  Dimensions: { get: () => ({ width: 402, height: 800, scale: 3, fontScale: platform.fontScale }) },
  PanResponder: { create: (handlers: Record<string, unknown>) => ({ panHandlers: handlers }) },
  StyleSheet: {
    hairlineWidth: 0.5,
    create: <T,>(styles: T) => styles,
    flatten: (style: unknown) => Object.assign({}, ...[style].flat(Infinity).filter(Boolean)),
  },
  I18nManager: { isRTL: false },
  FlatList: function NativeFlatList(props: { data: readonly unknown[]; renderItem: (input: { item: unknown; index: number }) => React.ReactNode }) {
    return <>{props.data.map((item, index) => <React.Fragment key={index}>{props.renderItem({ item, index })}</React.Fragment>)}</>;
  },
  SectionList: function NativeSectionList({ sections, keyExtractor, renderItem, ref }: Readonly<{
    sections: readonly Readonly<{ key: string; data: readonly unknown[] }>[];
    keyExtractor: (item: unknown, index: number) => string;
    renderItem: (input: { item: unknown; index: number; section: unknown }) => React.ReactNode;
    ref?: React.Ref<{ scrollToLocation(): void; getScrollResponder(): null }>;
  }>) {
    React.useImperativeHandle(ref, () => ({ scrollToLocation() {}, getScrollResponder() { return null; } }), []);
    return <>{sections.map(section => (
      <React.Fragment key={section.key}>{section.data.map((item, index) => (
        <React.Fragment key={keyExtractor(item, index)}>{renderItem({ item, index, section })}</React.Fragment>
      ))}</React.Fragment>
    ))}</>;
  },
  Pressable: 'Pressable',
  ScrollView: 'ScrollView',
  Text: 'Text',
  TextInput: 'TextInput',
  View: 'View',
}));

import { Collection, HostCollection, Icon, NavigationList, Text, useHappierCollection } from '../index.js';
import { PluginUiProvider } from './PluginUiProvider.js';
import { createHostApiStub, createSurfaceContext } from '../surfaceFixture.testSupport.js';
import { Row } from './Layout.js';

let renderer: ReactTestRenderer | undefined;
afterEach(() => {
  act(() => renderer?.unmount());
  renderer = undefined;
  platform.os = 'ios';
  platform.fontScale = 1;
  vi.unstubAllGlobals();
});

it('opens a compound NavigationList row in a web renderer without DOM nodes', () => {
  platform.os = 'web';
  vi.stubGlobal('HTMLElement', undefined);
  const context = createSurfaceContext({ platform: 'web' });
  const open = vi.fn();

  act(() => {
    renderer = create(
      <PluginUiProvider context={context} hostApi={createHostApiStub(context)}>
        <NavigationList title="Database" rovingFocus>
          <NavigationList.Row title="Overview" onPress={open} testID="db-overview" />
        </NavigationList>
      </PluginUiProvider>,
      { createNodeMock: () => ({}) },
    );
  });
  const control = renderer!.root.find(node => node.type === 'Pressable' && node.props.testID === 'db-overview');
  act(() => control.props.onPress());
  expect(open).toHaveBeenCalledOnce();
});

it.each([['public', Collection], ['host', HostCollection]] as const)(
  'mounts the %s Collection from the host barrel on native and announces its row',
  (_name, Component) => {
    const context = createSurfaceContext({ platform: 'ios' });
    function NativeList() {
      const model = useHappierCollection({ items: ['task'], keyOf: item => item, openKey: null, onOpenChange: () => {} });
      return <Component model={model} presentation="list" detail="none" accessibilityLabel="Tasks"
        anatomy={{ glyph: () => null, title: item => item, accessibilityLabel: item => item,
          accessibilityHint: item => `${item} is ready`, testID: item => item, columnTitles: { title: 'Task' } }} />;
    }
    act(() => {
      renderer = create(<PluginUiProvider context={context} hostApi={createHostApiStub(context)}><NativeList /></PluginUiProvider>);
    });
    expect(renderer!.root.find(node => node.type === 'Pressable' && node.props.testID === 'task').props.accessibilityHint).toBe('task is ready');
  },
);

it('opens the remote address detail in a two-row Android dialog collection', () => {
  platform.os = 'android';
  // Android View refs are HTMLElements without the DOM selector methods.
  class NativeHTMLElement {}
  vi.stubGlobal('HTMLElement', NativeHTMLElement);
  const context = createSurfaceContext({ platform: 'android' });

  function TransportChoices() {
    const [chosen, setChosen] = React.useState<string | null>(null);
    const model = useHappierCollection({
      items: ['command', 'remote'],
      keyOf: item => item,
      groups: { axis: [{ key: 'reach', title: 'Ways to reach the server' }], groupOf: () => 'reach' },
      openKey: chosen ?? 'command',
      onOpenChange: setChosen,
    });
    return <HostCollection model={model} presentation="list" detail="auto"
      minListWidth={HAPPIER_CATALOG_LIST_ROLE.minListWidthPx}
      minDetailWidth={HAPPIER_CATALOG_LIST_ROLE.minDetailWidthPx}
      preferredListRatio={HAPPIER_CATALOG_LIST_ROLE.preferredListRatio}
      detailOpenIntent={chosen === null ? 'landing' : 'explicit'}
      renderDetail={key => <View testID={`transport-detail:${key}`} />}
      testID="transports" accessibilityLabel="MCP servers"
      anatomy={{ glyph: () => null, title: item => item, accessibilityLabel: item => item,
        testID: item => item, columnTitles: { title: 'Transport' } }} />;
  }

  act(() => {
    renderer = create(
      <PluginUiProvider context={context} hostApi={createHostApiStub(context)}><TransportChoices /></PluginUiProvider>,
      { createNodeMock: element => element.type === 'View' ? new NativeHTMLElement() : null },
    );
  });
  const stage = renderer!.root.find(node => String(node.type) === 'View' && node.props.testID === 'transports:stage');
  act(() => stage.props.onLayout({ nativeEvent: { layout: { width: 402, height: 800 } } }));
  const detail = (key: string) => renderer!.root.findAll(node => String(node.type) === 'View' && node.props.testID === `transport-detail:${key}`);
  expect(detail('remote')).toHaveLength(0);
  const remote = renderer!.root.find(node => String(node.type) === 'Pressable' && node.props.testID === 'remote');
  act(() => remote.props.onPress({}));
  expect(detail('remote')).toHaveLength(1);
});

it('grows a native Collection glyph and its column once with the inherited text size', () => {
  platform.fontScale = 1.5;
  const context = createSurfaceContext({ platform: 'ios', textScale: 1.5 });
  const hostApi = createHostApiStub(context);
  function Connections() {
    const model = useHappierCollection({ items: ['Database'], keyOf: item => item, openKey: null, onOpenChange: () => {} });
    return <Collection model={model} presentation="list" detail="none" accessibilityLabel="Connections"
      anatomy={{ glyph: () => <Icon name="file" testID="connection-glyph" />,
        title: item => <Text testID="connection-label">{item}</Text>, accessibilityLabel: item => item,
        testID: () => 'connection', columnTitles: { title: 'Connection' } }} />;
  }
  act(() => {
    renderer = create(<PluginUiProvider context={context} hostApi={hostApi}><Connections /></PluginUiProvider>);
  });

  const glyph = renderer!.root.find(node => node.type === 'View' && node.props.testID === 'connection-glyph');
  const label = renderer!.root.find(node => node.type === 'Text' && node.props.testID === 'connection-label');
  expect(label.props.allowFontScaling).toBe(false);
  expect(StyleSheet.flatten(glyph.props.style).width).toBe(30);
  let column = glyph.parent;
  while (column && column.type !== 'View') column = column.parent;
  expect(StyleSheet.flatten(column?.props.style).minWidth).toBeGreaterThanOrEqual(30);
});

it('keeps a native Collection row readable when its timestamp hint has no RelativeTimeFormat', () => {
  const intl = globalThis.Intl;
  vi.stubGlobal('Intl', { DateTimeFormat: intl.DateTimeFormat, NumberFormat: intl.NumberFormat });
  const context = createSurfaceContext({ platform: 'ios' });
  const now = Date.UTC(2026, 10, 11, 1);
  const at = now - 4 * 60_000;
  function TimestampList() {
    const model = useHappierCollection({ items: ['task'], keyOf: item => item, openKey: null, onOpenChange: () => {} });
    return <HostCollection model={model} presentation="list" detail="none" accessibilityLabel="Tasks"
      anatomy={{ glyph: () => null, title: item => item, accessibilityLabel: item => item,
        accessibilityHint: () => formatTriageTimestampV1('en', at, 'relative', now),
        testID: item => item, columnTitles: { title: 'Task' } }} />;
  }
  act(() => {
    renderer = create(<PluginUiProvider context={context} hostApi={createHostApiStub(context)}><TimestampList /></PluginUiProvider>);
  });
  expect(renderer!.root.find(node => node.type === 'Pressable' && node.props.testID === 'task').props.accessibilityHint)
    .toBe(new intl.DateTimeFormat('en', { dateStyle: 'medium', timeStyle: 'short' }).format(at));
});

it('lets a tap on a native grid card preview reach the open target beneath its content', () => {
  const context = createSurfaceContext({ platform: 'ios' });
  const opened: Array<string | null> = [];
  function Designs() {
    const model = useHappierCollection({ items: ['work'], keyOf: item => item, openKey: null, onOpenChange: key => opened.push(key) });
    return <Collection model={model} presentation="grid" detail="none" accessibilityLabel="Designs" testID="designs"
      anatomy={{ glyph: () => null, title: item => item, accessibilityLabel: item => item, testID: item => item,
        preview: () => <View />, previewAspectRatio: 1.25, columnTitles: { title: 'Name' } }} />;
  }
  act(() => {
    renderer = create(<PluginUiProvider context={context} hostApi={createHostApiStub(context)}><Designs /></PluginUiProvider>);
  });
  const stage = renderer!.root.find(node => node.type === 'View' && node.props.testID === 'designs:stage');
  act(() => stage.props.onLayout({ nativeEvent: { layout: { width: 402, height: 800 } } }));
  const target = renderer!.root.find(node => node.type === 'Pressable' && node.props.testID === 'work');
  const preview = renderer!.root.find(node => node.type === 'View' && node.props.testID === 'work:preview');
  const chrome = renderer!.root.find(node => node.type === 'View' && node.props.testID === 'work:chrome');
  // The preview sits over the card's padded surface. Unlike CSS, native hit testing stops at
  // every auto View, even when its parent is box-none. Inspect the whole stack above the button.
  const pointerEvents = (node: typeof chrome) => node.props.pointerEvents ?? StyleSheet.flatten(node.props.style)?.pointerEvents ?? 'auto';
  expect(pointerEvents(preview)).toBe('none');
  const blockers: string[] = [];
  for (let node: typeof chrome | null = chrome; node && !node.findAll(child => child === target).length; node = node.parent) {
    if (node.type === 'View' && !['none', 'box-none'].includes(pointerEvents(node))) blockers.push(node.props.testID ?? 'content');
  }
  expect(blockers).toEqual([]);
  act(() => target.props.onPress());
  expect(opened).toEqual(['work']);
});

it.each([
  { name: 'table', presentation: 'table', control: 'leading' },
  { name: 'table title and suffix', presentation: 'table', control: 'leading', suffix: true },
  { name: 'table with an empty title control slot', presentation: 'table', control: 'empty' },
  { name: 'table with title controls', presentation: 'table', control: 'title' },
  { name: 'single-line list', presentation: 'list', control: 'leading' },
  { name: 'grouped list', presentation: 'list', grouped: true, control: 'title' },
  { name: 'grid', presentation: 'grid' },
  { name: 'board', presentation: 'board', grouped: true },
  { name: 'dense stacked board card', presentation: 'board', grouped: true, dense: true },
] as const)('opens a native $name from its title', (scenario) => {
  platform.os = 'android';
  const context = createSurfaceContext({ platform: 'android' });
  const opened = vi.fn();
  const controlPressed = vi.fn();
  const grouped = 'grouped' in scenario;
  const dense = 'dense' in scenario;
  const control = 'control' in scenario ? scenario.control : null;
  const rowControl = () => <Pressable testID="row-control" onPress={controlPressed} />;

  function Tasks() {
    const model = useHappierCollection({
      items: ['Review plans'], keyOf: item => item, openKey: null, onOpenChange: opened,
      ...(grouped ? { groups: { axis: [{ key: 'todo', title: 'To do' }], groupOf: () => 'todo' } } : {}),
    });
    return <Collection model={model} presentation={scenario.presentation} detail="none" minListWidth={240} minDetailWidth={400} preferredListRatio={0.3}
      accessibilityLabel="Tasks" testID="tasks"
      anatomy={{
        glyph: () => null, title: item => item, accessibilityLabel: item => item, testID: () => 'task', columnTitles: { title: 'Task' },
        ...('suffix' in scenario ? { titleSuffix: () => 'Waiting' } : {}),
        ...(control === 'leading' ? { leadingControl: rowControl } : {}),
        ...(control === 'empty' ? { titleControls: () => null } : {}),
        ...(control === 'title' ? { titleControls: rowControl, titleControlsOnTitleLine: true } : {}),
        ...(scenario.name === 'grouped list' ? { description: () => 'Ready' } : {}),
        ...(dense ? { card: { dense: true as const, stacked: () => true, headerRight: rowControl } } : {}),
      }} />;
  }

  act(() => {
    renderer = create(<PluginUiProvider context={context} hostApi={createHostApiStub(context)}><Tasks /></PluginUiProvider>);
  });
  const stage = renderer!.root.find(node => node.type === 'View' && node.props.testID === 'tasks:stage');
  act(() => stage.props.onLayout({ nativeEvent: { layout: { width: 1280, height: 800 } } }));
  const target = renderer!.root.find(node => node.type === 'Pressable' && node.props.testID === 'task');
  const textOf = (node: ReactTestInstance | string): string => typeof node === 'string' ? node : node.children.map(textOf).join('');
  const label = renderer!.root.find(node => node.type === 'Text' && textOf(node) === 'Review plans');
  const pointerEvents = (node: typeof label) => node.props.pointerEvents ?? StyleSheet.flatten(node.props.style)?.pointerEvents ?? 'auto';

  // Native Text claims the hit itself except under a pointer-inert View.
  // Every covering View above that leaf must also yield to the row target.
  const hitPath: string[] = [];
  let blocked = true;
  for (let node = label.parent; node; node = node.parent) {
    if (node === target) { blocked = false; break; }
    if (node.findAll(child => child === target).length) break;
    if (node.type !== 'View') continue;
    hitPath.push(`${node.props.testID ?? node.type}:${pointerEvents(node)}`);
    if (pointerEvents(node) === 'none') blocked = false;
    else if (pointerEvents(node) !== 'box-none') blocked = true;
  }
  expect(blocked, hitPath.join(' → ')).toBe(false);
  act(() => target.props.onPress({}));
  expect(opened).toHaveBeenCalledExactlyOnceWith('Review plans');

  if (control === 'title' || control === 'leading' || dense) {
    const ownTarget = renderer!.root.find(node => node.type === 'Pressable' && node.props.testID === 'row-control');
    for (let node = ownTarget.parent; node && !node.findAll(child => child === target).length; node = node.parent) {
      if (node.type === 'View') expect(pointerEvents(node)).not.toBe('none');
    }
    act(() => ownTarget.props.onPress());
    expect(controlPressed).toHaveBeenCalledOnce();
    expect(opened).toHaveBeenCalledOnce();
  }
});

it('exposes native branch disclosure separately from activation and announces the expanded state', () => {
  const context = createSurfaceContext({ platform: 'ios' });
  const activations: Array<string | null> = [];
  function NestedList() {
    const [open, setOpen] = React.useState<ReadonlySet<string>>(new Set());
    const model = useHappierCollection({
      items: ['lead', 'report'], keyOf: item => item,
      parentKey: item => item === 'report' ? 'lead' : null,
      branches: { open, onOpenChange: (key, expanded) => setOpen(expanded ? new Set([key]) : new Set()) },
      openKey: null, onOpenChange: key => { activations.push(key); },
    });
    return <HostCollection model={model} presentation="list" responsiveBranches detail="none" scroll="page" accessibilityLabel="Sessions"
      anatomy={{ glyph: () => null, title: item => item, accessibilityLabel: item => item,
        testID: item => item, columnTitles: { title: 'Session' } }} />;
  }
  act(() => {
    renderer = create(<PluginUiProvider context={context} hostApi={createHostApiStub(context)}><NestedList /></PluginUiProvider>);
  });
  const pressable = (id: string) => renderer!.root.find(node => node.type === 'Pressable' && node.props.testID === id);
  const branch = pressable('lead:branch');
  expect(branch.props.accessibilityRole).toBe('button');
  expect(branch.props.accessibilityState.expanded).toBe(false);
  expect(renderer!.root.findAll(node => node.type === 'Pressable' && node.props.testID === 'report')).toHaveLength(0);
  act(() => { branch.props.onPress(); });
  expect(branch.props.accessibilityState.expanded).toBe(true);
  expect(pressable('report')).toBeDefined();
  expect(activations).toEqual([]);
});

it('mounts the native task-detail layout through the current HappierStack owner', () => {
  const context = createSurfaceContext({ platform: 'ios' });
  act(() => {
    renderer = create(
      <PluginUiProvider context={context} hostApi={createHostApiStub(context)}>
        <Row testID="task-detail-layout"><View testID="task-detail-child" /></Row>
      </PluginUiProvider>,
    );
  });
  expect(renderer!.root.find(node => node.type === 'View' && node.props.testID === 'task-detail-layout').props.style).toEqual(
    expect.arrayContaining([expect.objectContaining({ flexDirection: 'row' })]),
  );
});

// Yoga resolves `flex: 1` to a zero basis, so in a content-sized parent (DBW Structure's Stack) a page collection
// and its page scroller measured 0 px high on iOS and Android while web CSS sized them to their rows.
it('sizes a page-scrolling table to its rows on native, in a content-sized parent', () => {
  const context = createSurfaceContext({ platform: 'ios' });
  function ColumnsTable() {
    const model = useHappierCollection({ items: ['id', 'name'], keyOf: item => item, openKey: null, onOpenChange: () => {} });
    return <Collection model={model} presentation="table" detail="none" scroll="page" testID="columns" accessibilityLabel="Columns"
      anatomy={{ glyph: () => null, title: item => item, accessibilityLabel: item => item, columnTitles: { title: 'Name' } }} />;
  }
  act(() => {
    renderer = create(<PluginUiProvider context={context} hostApi={createHostApiStub(context)}><View><ColumnsTable /></View></PluginUiProvider>);
  });
  const root = StyleSheet.flatten(renderer!.root.find(node => node.type === 'View' && node.props.testID === 'columns').props.style);
  const scroller = StyleSheet.flatten(renderer!.root.find(node => node.type === 'ScrollView').props.style);
  for (const style of [root, scroller]) {
    expect(style.flex).toBeUndefined();
    expect(style).toMatchObject({ flexGrow: 1, flexShrink: 1, flexBasis: 'auto', minHeight: 0 });
  }
});
