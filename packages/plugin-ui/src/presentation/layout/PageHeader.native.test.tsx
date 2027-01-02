import { useEffect, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

// Native layout delivery is the platform boundary; the responsive header and control stay real.
vi.mock('react-native', () => ({
  View: 'View', Text: 'Text', Pressable: 'Pressable', Platform: { OS: 'ios' }, I18nManager: { isRTL: false }, Dimensions: { get: () => ({ width: 0 }) },
  // A pending fact's bar pulses through the platform's animation driver; the test only needs it to mount.
  Animated: {
    Value: class { constructor(readonly value: number) {} },
    View: 'AnimatedView',
    loop: () => ({ start: () => {}, stop: () => {} }),
    sequence: (items: unknown[]) => items,
    timing: (_value: unknown, config: unknown) => config,
  },
}));

import type { HappierLayoutChangeEvent } from '../portableTypes.js';
import { HappierPageHeader } from './PageHeader.js';
import { HAPPIER_PAGE_METRICS } from './pageMetrics.js';
import { HAPPIER_SPACE_STEPS } from '../../environment/spacing.js';

const HAPPIER_SPACE_STEPS_S16 = HAPPIER_SPACE_STEPS.s16;

function deliverLayout(node: ReactTestInstance, width: number, height: number) {
  const event: HappierLayoutChangeEvent = { nativeEvent: { layout: { x: 0, y: 0, width, height } } };
  act(() => node.props.onLayout(event));
}

function measuringAncestor(node: ReactTestInstance): ReactTestInstance {
  const parent = node.parent;
  if (!parent) throw new Error('Expected a native layout owner above the control.');
  return typeof parent.props.onLayout === 'function' ? parent : measuringAncestor(parent);
}

// D6-7: a phone page whose only control is "⋯" also holds the Side Chat launcher on its Back line. Stacked, the two
// outgrew the line and "⋯" was cut above it.
it('keeps everything that ends the Back line side by side on it', () => {
  let renderer!: ReactTestRenderer;
  act(() => {
    renderer = create(<HappierPageHeader testID="header" title="Studio" overflowOnly initialFrameWidthPx={390}
      columnMaxWidthPx={760} renderBack={() => <Pressable testID="back" />}
      actions={<><Pressable testID="more" /><View testID="launcher" /></>} />);
  });
  onTestFinished(() => { act(() => renderer.unmount()); });
  const line = renderer.root.findAllByType('View').find(node => node.props.testID === 'header-back-line')!;
  const slot = line.findByProps({ testID: 'more' }).parent!;
  expect(slot.findAllByProps({ testID: 'launcher' })).toHaveLength(1);
  // React Native stacks children unless told otherwise.
  expect(slot.props.style.flexDirection).toBe('row');
});

// A Machine's page at 390: "Start session", "Free memory" and "⋯" filled the row under its name and the launcher
// wrapped onto one of its own.
it('stands the corner control on the Back line once the actions stack under the name', () => {
  const header = (initialFrameWidthPx: number) => <HappierPageHeader testID="header" title="Studio" initialFrameWidthPx={initialFrameWidthPx}
    columnMaxWidthPx={760} actionsLayout="hang" markSpan="title" leading={<View testID="mark" />} renderBack={() => <Pressable testID="back" />}
    actions={<Pressable testID="start" />} corner={<View testID="launcher" />} />;
  let renderer!: ReactTestRenderer;
  act(() => { renderer = create(header(390)); });
  onTestFinished(() => { act(() => renderer.unmount()); });
  const within = (testID: string) => renderer.root.findAllByType('View').find(node => node.props.testID === testID)!;
  expect(within('header-back-line').findAllByProps({ testID: 'launcher' })).toHaveLength(1);
  expect(within('header-actions-below').findAllByProps({ testID: 'launcher' })).toHaveLength(0);
  // Beside the name there is room: it ends the actions as before.
  act(() => renderer.update(header(1100)));
  expect(renderer.root.findAllByProps({ testID: 'launcher' })).toHaveLength(1);
  expect(within('header-title-row').findAllByProps({ testID: 'launcher' })).toHaveLength(1);
});

describe('page header action continuity', () => {
  it.each(['plain', 'leading identity', 'compact centered'] as const)('keeps an open control mounted while a %s header narrows and widens', presentation => {
    let mounts = 0;
    let unmounts = 0;
    function StatefulControl() {
      const [open, setOpen] = useState(false);
      useEffect(() => { mounts += 1; return () => { unmounts += 1; }; }, []);
      return <Pressable testID="control" onPress={() => setOpen(current => !current)}>
        <Text>{open ? 'Open' : 'Closed'}</Text>
      </Pressable>;
    }

    let renderer!: ReactTestRenderer;
    act(() => {
      renderer = create(<HappierPageHeader testID="header"
        title={<Text testID="title">Prepare the release</Text>}
        description="Review before publishing."
        leading={presentation === 'plain' ? undefined : <View testID="mark" />}
        compactPresentation={presentation === 'compact centered' ? 'centered' : undefined}
        meta={[{ key: 'machine', text: 'Development machine' }]}
        actions={<StatefulControl />} />);
    });
    try {
      const root = () => renderer.root;
      const host = () => root().findAllByType('View').find(node => node.props.testID === 'header')!;
      const split = () => root().findAllByType('View').find(node => node.props.onLayout && node.props.style?.flexBasis === HAPPIER_PAGE_METRICS.sectionTextMinWidthPx);
      deliverLayout(host(), 800, 100);
      deliverLayout(measuringAncestor(root().findByProps({ testID: 'title' })), 300, 30);
      deliverLayout(measuringAncestor(root().findByProps({ testID: 'control' })), 300, 34);
      deliverLayout(split()!, 800, 60);
      act(() => root().findByProps({ testID: 'control' }).props.onPress());
      expect(root().findByProps({ testID: 'control' }).findByType('Text').props.children).toBe('Open');

      for (const width of [400, 800]) {
        deliverLayout(host(), width, 100);
        const identity = split();
        if (identity) deliverLayout(identity, width, 60);
        expect(root().findByProps({ testID: 'control' }).findByType('Text').props.children).toBe('Open');
        expect({ mounts, unmounts }).toEqual({ mounts: 1, unmounts: 0 });
      }
    } finally {
      act(() => renderer.unmount());
    }
    expect(unmounts).toBe(1);
  });
});

describe('page header wrapped actions room', () => {
  it('stops reserving the wrapped actions row once the header no longer has actions', () => {
    const header = (actions: boolean) => <HappierPageHeader testID="header"
      title={<Text testID="title">Cafe opening plan</Text>}
      actions={actions ? <Pressable testID="control"><Text>Save</Text></Pressable> : undefined} />;
    let renderer!: ReactTestRenderer;
    act(() => { renderer = create(header(true)); });
    try {
      const root = () => renderer.root;
      const reserve = () => root().findAll(node => node.props.testID === 'header-actions-reserve');
      const split = () => root().findAllByType('View').find(node => node.props.onLayout && node.props.style?.flexBasis === HAPPIER_PAGE_METRICS.sectionTextMinWidthPx)!;
      deliverLayout(root().findAllByType('View').find(node => node.props.testID === 'header')!, 1440, 100);
      deliverLayout(measuringAncestor(root().findByProps({ testID: 'title' })), 186, 28);
      deliverLayout(measuringAncestor(root().findByProps({ testID: 'control' })), 150, 32);
      deliverLayout(split(), 860, 32);
      expect(reserve()).toHaveLength(0);
      // A narrow window: the actions wrap beneath the identity and their row keeps its room.
      deliverLayout(split(), 300, 32);
      expect(reserve()).toHaveLength(1);
      // The phone's navigation chrome takes Save and Cancel: nothing is left to reserve room for.
      act(() => renderer.update(header(false)));
      expect(reserve()).toHaveLength(0);
    } finally {
      act(() => renderer.unmount());
    }
  });
});

describe('page header hanging actions', () => {
  it('hangs a lone ⋯ from the title once wider actions leave it, instead of keeping their old width', () => {
    // #143 phone Environment page: Deploy moved to the phone's bar, leaving ⋯ alone, yet ⋯ kept a row of its own.
    const header = (wide: boolean) => <HappierPageHeader testID="header" actionsLayout="hang" leading={<View testID="mark" />}
      title={<Text testID="title">DEF-EDITOR-1110-stored-r121</Text>}
      actions={<View testID="controls">{wide ? <Pressable testID="deploy"><Text>Deploy</Text></Pressable> : null}
        <Pressable testID="more"><Text>…</Text></Pressable></View>} />;
    let renderer!: ReactTestRenderer;
    act(() => { renderer = create(header(true)); });
    try {
      const root = () => renderer.root;
      const below = () => root().findAll(node => node.props.testID === 'header-actions-below');
      const views = () => root().findAllByType('View');
      const split = () => views().find(node => node.props.onLayout && node.props.style?.flexBasis === HAPPIER_PAGE_METRICS.sectionTextMinWidthPx)!;
      const titleNatural = () => views().find(node => node.props.onLayout && node.props.style?.alignSelf === 'flex-start');
      const actions = () => measuringAncestor(root().findByProps({ testID: 'controls' }));
      deliverLayout(views().find(node => node.props.testID === 'header')!, 390, 100);
      deliverLayout(actions(), 130, 32);
      deliverLayout(split(), 304, 76);
      deliverLayout(titleNatural()!, 280, 38);
      deliverLayout(split(), 304, 76);
      // Deploy and ⋯ leave the name less than its column: they wait beneath the identity.
      expect(below()).toHaveLength(1);
      act(() => renderer.update(header(false)));
      deliverLayout(actions(), 28, 28);
      deliverLayout(split(), 304, 76);
      expect(below()).toHaveLength(0);
    } finally {
      act(() => renderer.unmount());
    }
  });
});

describe('page header entrance parts', () => {
  it('lets an entrance hold the mark and the title apart from the lines and actions that support them', () => {
    const parts: string[] = [];
    let renderer!: ReactTestRenderer;
    act(() => {
      renderer = create(<HappierPageHeader testID="header" title="studio-mac" description="Calm. 2 sessions working."
        leading={<View testID="mark" />} meta={[{ key: 'presence', text: 'Online' }]} actionsLayout="inline"
        actions={<Pressable testID="start"><Text>Start session</Text></Pressable>}
        wrapPart={(part, node) => { parts.push(part); return <View testID={`part-${part}`}>{node}</View>; }} />);
    });
    onTestFinished(() => { act(() => renderer.unmount()); });
    const part = (name: string) => renderer.root.findAll(node => node.props.testID === `part-${name}`);
    const inside = (name: string, testID: string) => part(name).some(wrapper => wrapper.findAll(node => node.props.testID === testID).length > 0);
    expect(inside('mark', 'mark')).toBe(true);
    expect(part('title').some(wrapper => wrapper.findAllByType('Text').some(text => text.props.children === 'studio-mac'))).toBe(true);
    // The identity never carries its facts or its actions: they fade, they do not travel.
    expect(part('title').some(wrapper => wrapper.findAllByType('Text').some(text => text.props.children === 'Online'))).toBe(false);
    expect(part('supporting').some(wrapper => wrapper.findAllByType('Text').some(text => text.props.children === 'Online'))).toBe(true);
    expect(inside('supporting', 'start')).toBe(true);
    expect(inside('mark', 'start') || inside('title', 'start')).toBe(false);
    expect(new Set(parts)).toEqual(new Set(['mark', 'title', 'supporting']));
  });
});

describe('page header facts line', () => {
  it('hides the separator at the new row boundary when native layout moves a fact', () => {
    // A fact whose text grows pushes the following fact down without remounting it.
    const mounted = new Set<string>();
    function Glyph(props: Readonly<{ id: string }>) {
      useEffect(() => { mounted.add(props.id); }, [props.id]);
      return null;
    }
    // A mixed line (not every fact carries a glyph) keeps its "·" separators.
    const facts = (uptime: string) => ['presence', 'uptime', 'cores'].map(key => ({
      key, testID: `fact-${key}`, ...(key === 'uptime' ? {} : { icon: <Glyph id={key} /> }), text: key === 'uptime' ? uptime : key,
    }));
    let renderer!: ReactTestRenderer;
    act(() => {
      renderer = create(<HappierPageHeader testID="header" title="studio-mac" meta={facts('Up 5 min')} />);
    });
    onTestFinished(() => { act(() => renderer.unmount()); });
    const fact = (key: string) => renderer.root.findAllByType('View').find(node => node.props.testID === `fact-${key}`)!;
    const separatorHidden = (key: string) => fact(key).findAll(node => node.props['aria-hidden'] === true)
      .some(node => node.props.style?.opacity === 0);
    const place = (key: string, row: number) => act(() => fact(key).props.onLayout(
      { nativeEvent: { layout: { x: 0, y: row * 18, width: 80, height: 18 } } } satisfies HappierLayoutChangeEvent));
    for (const key of ['presence', 'uptime', 'cores']) place(key, 0);
    expect(separatorHidden('presence')).toBe(false);
    expect(separatorHidden('uptime')).toBe(false);

    mounted.clear();
    act(() => renderer.update(<HappierPageHeader testID="header" title="studio-mac" meta={facts('Up 5 hours 19 minutes')} />));
    expect(mounted.size).toBe(0);
    // The layout event includes the new y coordinate even when the fact keeps its own width.
    place('uptime', 0);
    place('cores', 1);

    expect(separatorHidden('presence')).toBe(false);
    expect(separatorHidden('uptime')).toBe(true);
  });

  it('lets all-glyph facts wrap without separator geometry, keeping each fact mounted across a resize or a changed fact', () => {
    // Glyphs part these facts, so no separator is drawn and nothing needs to know where a line ends.
    let mounts = 0;
    function Glyph() {
      useEffect(() => { mounts += 1; }, []);
      return null;
    }
    const facts = (uptime: string) => ['presence', 'uptime', 'cores'].map(key => ({
      key, testID: `fact-${key}`, icon: <Glyph />, text: key === 'uptime' ? uptime : key,
    }));
    let renderer!: ReactTestRenderer;
    act(() => {
      renderer = create(<HappierPageHeader testID="header" title="studio-mac" meta={facts('Up 5 min')} />);
    });
    onTestFinished(() => { act(() => renderer.unmount()); });
    const line = renderer.root.findAll(node => node.props.testID === 'header-meta' && typeof node.type === 'string')[0]!;
    const factNodes = () => ['presence', 'uptime', 'cores'].map(key => renderer.root.findAllByType('View').find(node => node.props.testID === `fact-${key}`)!);
    // Each fact reports only its own width (for balancing the wrap) and the line's room is read once above it; no
    // fact is keyed on the line's geometry, so none remounts.
    expect([line, ...factNodes()].filter(node => typeof node.props.onLayout === 'function')).toHaveLength(3);
    expect(typeof measuringAncestor(line).props.onLayout).toBe('function');
    expect(mounts).toBe(3);
    const before = factNodes();
    act(() => renderer.update(<HappierPageHeader testID="header" title="studio-mac" meta={facts('Up 5 hours 19 minutes')} />));
    expect(mounts).toBe(3);
    expect(factNodes().every((node, index) => node === before[index])).toBe(true);
    expect(factNodes()[1]!.findAll(node => node.props.children === 'Up 5 hours 19 minutes').length).toBeGreaterThan(0);
  });

  it('balances a wrapped facts line so its last fact never stands alone (Machine header "CLI 0.3.0", review N9)', () => {
    const keys = ['presence', 'os', 'cores', 'memory', 'cli'];
    const widths: Record<string, number> = { presence: 100, os: 100, cores: 100, memory: 100, cli: 60 };
    let renderer!: ReactTestRenderer;
    act(() => {
      renderer = create(<HappierPageHeader testID="header" title="NODE3-5-36-33"
        meta={keys.map(key => ({ key, testID: `fact-${key}`, icon: <View />, text: key }))} />);
    });
    onTestFinished(() => { act(() => renderer.unmount()); });
    const line = () => renderer.root.findAll(node => node.props.testID === 'header-meta' && typeof node.type === 'string')[0]!;
    const maxWidth = () => [line().props.style].flat(3).reduce<number | undefined>(
      (found, style) => (style && typeof style.maxWidth === 'number' ? style.maxWidth : found), undefined);
    const fact = (key: string) => renderer.root.findAll(node => node.props.testID === `fact-${key}` && typeof node.type === 'string')[0]!;
    for (const key of keys) deliverLayout(fact(key), widths[key]!, 18);
    // Room for everything on one line: no balancing.
    deliverLayout(measuringAncestor(line()), 900, 18);
    expect(maxWidth()).toBeUndefined();
    // 480 px fills four facts and leaves "cli" alone on the second line; the balanced line wraps two over three.
    deliverLayout(measuringAncestor(line()), 480, 40);
    const balanced = maxWidth();
    expect(balanced).toBeDefined();
    const gap = HAPPIER_SPACE_STEPS_S16;
    const rows: number[] = [];
    let x = 0;
    for (const key of keys) {
      const w = widths[key]!;
      if (x > 0 && x + gap + w > balanced!) { rows.push(0); x = w; } else x = x > 0 ? x + gap + w : w;
      if (rows.length === 0) rows.push(0);
      rows[rows.length - 1]! += 1;
    }
    expect(rows).toHaveLength(2);
    expect(rows[rows.length - 1]).toBeGreaterThanOrEqual(2);
  });

  it('holds a pending fact\'s place with its representative words hidden, before the facts that follow it', () => {
    let renderer!: ReactTestRenderer;
    act(() => {
      renderer = create(<HappierPageHeader testID="header" title="Northwind"
        meta={[{ key: 'role', testID: 'role', text: 'Member', pending: true }, { key: 'home', testID: 'home', text: 'Studio' }]} />);
    });
    onTestFinished(() => { act(() => renderer.unmount()); });
    const role = renderer.root.find(node => node.props.testID === 'role' && typeof node.type === 'string');
    const home = renderer.root.find(node => node.props.testID === 'home' && typeof node.type === 'string');
    const line = role.parent!;
    // The pending fact is first on the line, so the Home after it stands where it will stand.
    expect(line.children.indexOf(role)).toBeLessThan(line.children.indexOf(home));
    // Its stand-in words keep their width but are neither drawn nor read.
    const hidden = role.findAll(node => node.props['aria-hidden'] === true && node.props.accessibilityElementsHidden === true);
    expect(hidden.length).toBeGreaterThan(0);
    expect(hidden[0]!.findAll(node => node.props.style?.opacity === 0).length).toBeGreaterThan(0);
    // A fact that is known draws its words.
    expect(home.findAll(node => node.props['aria-hidden'] === true)).toHaveLength(0);
  });

  it('draws no meta line for an empty list of facts', () => {
    let renderer!: ReactTestRenderer;
    act(() => {
      renderer = create(<HappierPageHeader testID="header" title="Northwind" description="Your Home." meta={[]} />);
    });
    onTestFinished(() => { act(() => renderer.unmount()); });
    expect(renderer.root.findAll(node => node.props.testID === 'header-meta')).toHaveLength(0);
  });

  it('draws nothing when an empty list of facts is all a hidden-title header has', () => {
    let renderer!: ReactTestRenderer;
    act(() => {
      renderer = create(<HappierPageHeader testID="header" title="Northwind" showTitle={false} meta={[]} />);
    });
    onTestFinished(() => { act(() => renderer.unmount()); });
    expect(renderer.toJSON()).toBeNull();
  });
});

describe('page header status without actions', () => {
  it('gives a lone status its own line under the summary at every title width, not a block beside the title', () => {
    // FIN-DESIGN-ACCEPT-4 A: on a phone the actions leave for the navigation bar; "Saved" floated beside a short
    // title and under a long one. It sits in one place, under the summary.
    for (const title of ['Plan', 'Prepare the 0.3 release and share the update']) {
      let renderer!: ReactTestRenderer;
      act(() => {
        renderer = create(<HappierPageHeader testID="header" title={<Text testID="title">{title}</Text>}
          description="When you press Run now → run the selected Review steps"
          status={<Text testID="status">Saved</Text>} />);
      });
      try {
        const root = renderer.root;
        const views = () => root.findAllByType('View');
        deliverLayout(views().find(node => node.props.testID === 'header')!, 390, 120);
        deliverLayout(measuringAncestor(root.findByProps({ testID: 'title' })), 120, 32);
        const split = views().find(node => node.props.onLayout && node.props.style?.flexBasis === HAPPIER_PAGE_METRICS.sectionTextMinWidthPx)!;
        deliverLayout(split, 326, 80);
        // In the identity column, after the summary: the status's line comes after the description's.
        const lineIn = (node: ReactTestInstance): ReactTestInstance => node.parent === split ? node : lineIn(node.parent!);
        const lines = split.children as ReactTestInstance[];
        const descriptionLine = lineIn(root.findAll(node => node.props.children === 'When you press Run now → run the selected Review steps')[0]!);
        const statusLine = lineIn(root.findByProps({ testID: 'status' }));
        expect(lines.indexOf(statusLine)).toBeGreaterThan(lines.indexOf(descriptionLine));
        expect(root.findAll(node => node.props.testID === 'header-actions-below')).toHaveLength(0);
      } finally {
        act(() => renderer.unmount());
      }
    }
  });
});

describe('page header status on a narrow column with actions', () => {
  it('gives the status the column under the summary, never the width of the actions', () => {
    let renderer!: ReactTestRenderer;
    act(() => {
      renderer = create(<HappierPageHeader testID="header" initialFrameWidthPx={390} title={<Text testID="title">Plan</Text>} description="Runs every night"
        actions={<View testID="run" />} status={<Text testID="status">The trigger now runs something else</Text>} />);
    });
    onTestFinished(() => { act(() => renderer.unmount()); });
    const below = renderer.root.findAll(node => node.type === 'View' && node.props.testID === 'header-actions-below');
    expect(below).toHaveLength(1);
    expect(below[0]!.findAllByProps({ testID: 'run' }).length).toBeGreaterThan(0);
    expect(below[0]!.findAllByProps({ testID: 'status' })).toHaveLength(0);
    expect(renderer.root.findAllByProps({ testID: 'status' }).length).toBeGreaterThan(0);
  });

  it('gives it the column too while the actions stay beside the name', () => {
    let renderer!: ReactTestRenderer;
    act(() => {
      renderer = create(<HappierPageHeader testID="header" initialFrameWidthPx={390} actionsLayout="inline" title={<Text testID="title">Plan</Text>}
        actions={<View testID="run" />} status={<Text testID="status">On when a new issue arrives</Text>} />);
    });
    onTestFinished(() => { act(() => renderer.unmount()); });
    const status = renderer.root.findByProps({ testID: 'status' });
    const split = renderer.root.findAll(node => node.type === 'View' && node.props.style?.flexBasis === HAPPIER_PAGE_METRICS.sectionTextMinWidthPx)[0]!;
    const inside = (node: ReactTestInstance | null): boolean => node !== null && (node === split || inside(node.parent));
    expect(inside(status)).toBe(true);
  });
});

describe('page header link fact', () => {
  it('keeps a plain prefix before the underlined link words (f-g1 "Server: vps-1 · looked after by Happier Cloud")', () => {
    const seen: Array<Readonly<{ text: string; link?: boolean }>> = [];
    const open = vi.fn();
    let renderer: ReactTestRenderer | undefined;
    act(() => {
      renderer = create(<HappierPageHeader title="Production" renderText={(input) => {
        seen.push({ text: input.text, ...(input.link ? { link: true } : {}) });
        return <Text>{input.text}</Text>;
      }} meta={[{ key: 'server', prefix: 'Server:', text: 'vps-1 · looked after by Happier Cloud', onPress: open }]} />);
    });
    onTestFinished(() => act(() => renderer!.unmount()));
    expect(seen).toContainEqual({ text: 'Server:' });
    expect(seen).toContainEqual({ text: 'vps-1 · looked after by Happier Cloud', link: true });
    const link = renderer!.root.findAll((node) => node.props.accessibilityRole === 'link')[0]!;
    const linkWords = link.findAllByType('Text' as never).map((node) => node.props.children);
    expect(linkWords).toEqual(['vps-1 · looked after by Happier Cloud']);
    act(() => link.props.onPress());
    expect(open).toHaveBeenCalledOnce();
  });
});
