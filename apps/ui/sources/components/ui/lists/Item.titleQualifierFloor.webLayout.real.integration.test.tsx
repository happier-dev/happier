// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Text, View } from 'react-native';
import { expect, it, vi } from 'vitest';

import {
  installWebLayoutBridge,
  measureWebLayout,
} from '@/dev/testkit/render/measureWebLayout';

vi.mock('react-native', async () => vi.importActual('react-native-web'));
vi.mock('react-native-unistyles', async () =>
  (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock(),
);
vi.mock(
  'expo-router',
  async () =>
    (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module,
);
vi.mock('react-native-reanimated', async () => {
  const { createReanimatedModuleMock } =
    await import('@/dev/testkit/mocks/reanimated');
  const native = await import('react-native');
  const mock = createReanimatedModuleMock();
  const Animated = {
    ...mock.default,
    View: native.View,
    ScrollView: native.ScrollView,
    Text: native.Text,
  };
  return { ...mock, ...Animated, default: Animated };
});

installWebLayoutBridge();
const { Item } = await import('./Item');
const { ListPresentationProvider } = await import('./listPresentation');

const TITLE = 'sweep-a1-preview148-starter-app';
const QUALIFIER = 'NODE3-5-36-33 · eadc';

// LABPARITY-ACCEPT-B fix 1: in a narrow column the qualifier kept half the line and the name read "sweep-a1…".
// The name keeps its width up to the title floor before its qualifier ellipsizes (owner choice "floor", 11-18).
it('keeps a qualified title at the title floor before its qualifier ellipsizes', async () => {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  try {
    await act(async () =>
      root.render(
        <View style={{ width: 240 }}>
          <Item
            testID="row"
            title={TITLE}
            titleQualifier={QUALIFIER}
            density="compact"
            showChevron={false}
            onPress={() => {}}
          />
        </View>,
      ),
    );
    const layout = await measureWebLayout(host, {
      viewport: { width: 400, height: 200 },
      texts: [TITLE, QUALIFIER],
      settle: (replay) => act(replay),
    });
    const title = layout.textRects(TITLE)[0]!;
    expect(title.width).toBeGreaterThanOrEqual(119);
    // The qualifier still shows what it can beside the name rather than vanishing.
    expect(layout.textRects(QUALIFIER)[0]!.width).toBeGreaterThan(0);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

// Settings > Skills: a long description pushed "Only in emil-skills" off the line and left its dot alone.
it.each([
  { kind: 'a long description', speaking: false, whole: 'fact', composed: false },
  { kind: 'a long description, composed', speaking: false, whole: 'fact', composed: true },
  { kind: 'a speaking status', speaking: true, whole: 'lead', composed: false },
] as const)('gives the joined column line to what matters beside $kind', async ({ speaking, whole, composed }) => {
  const { HappierCollectionListRowScope } = await import('@happier-dev/plugin-ui/presentation');
  const lead = speaking ? 'Unreachable · API key here' : 'Build animations in React Native and Expo with springs and gestures';
  const fact = 'Only in docs';
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(
      <View style={{ width: 240 }}>
        <HappierCollectionListRowScope>
          <Item testID="row" rowRole="catalogRow" density="compact" title="animate-expo" titleMeta={composed ? <Text numberOfLines={1} style={{ flexShrink: 1 }}>{fact}</Text> : fact}
            subtitle={speaking ? <Text numberOfLines={1}>{lead}</Text> : lead} showChevron={false} onPress={() => {}} />
        </HappierCollectionListRowScope>
      </View>,
    ));
    const joined = composed ? fact : `\u00a0· ${fact}`;
    const layout = await measureWebLayout(host, { viewport: { width: 400, height: 200 }, texts: [lead, joined], settle: (replay) => act(replay) });
    const text = layout.textRects(whole === 'fact' ? joined : lead)[0]!;
    expect(text.width).toBeGreaterThan(20);
    expect(text.scrollWidth!).toBeLessThanOrEqual(Math.ceil(text.width));
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it('keeps a short Machine identifier whole beside a truncated Settings rail title', async () => {
    const name = 'NODE3-5-36-32 Workshop Build Desk With An Extra Long Name';
    const qualifier = '5060';
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    try {
        await act(async () => root.render(
            <View style={{ width: 256 }}>
                <Item testID="machine" rowRole="catalogRow" density="compact" title={name} titleLines={1}
                    titleQualifier={qualifier} icon={<View style={{ width: 20, height: 20 }} />}
                    showChevron={false} onPress={() => {}} />
            </View>,
        ));
        const layout = await measureWebLayout(host, {
            viewport: { width: 1440, height: 400 }, texts: [name, qualifier], settle: (replay) => act(replay),
        });
        const title = layout.textRects(name)[0]!;
        const identifier = layout.textRects(qualifier)[0]!;
        expect(title.width).toBeGreaterThanOrEqual(119);
        expect(title.scrollWidth).toBeGreaterThan(title.width);
        expect(identifier.scrollWidth).toBeLessThanOrEqual(identifier.width + 1);
        expect(identifier.left).toBeGreaterThanOrEqual(title.right);
        expect(identifier.right).toBeLessThanOrEqual(layout.rect('machine').right);
    } finally {
        await act(async () => root.unmount());
        host.remove();
    }
});

it.each([
    { width: 404, stacked: false },
    { width: 336, stacked: true },
    { width: 258, stacked: true },
])('keeps both same-name Machine IDs whole with three readings in a $width px roster', async ({ width, stacked }) => {
    const { MachineSummaryStrip } = await import('@/components/machines/summary/MachineSummaryStrip');
    const { MACHINE_SUMMARY_PREVIEW } = await import('@/components/machines/summary/machineSummaryPreview');
    const { collectionListStyles } = await import('./collection/CollectionList');
    const name = 'NODE3-5-36-32 Workshop Build Desk With An Extra Long Name';
    const identifiers = ['· 68d3', '· a249'];
    const metrics = ['cpu', 'memory', 'disk'] as const;
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    try {
        await act(async () => root.render(
            <View style={{ width }}>
                {identifiers.map((id, index) => (
                    <Item key={id} testID={`machine-${index}`} rowRole="item" density="compact"
                        title={name} titleQualifier={id} titleQualifierWhole titleLines={1} subtitle="No work"
                        icon={<View style={{ width: 20, height: 20 }} />}
                        titleMeta={<MachineSummaryStrip testID={`summary-${index}`} availability={MACHINE_SUMMARY_PREVIEW.calm}
                            style="bars" metrics={metrics} layout="columns" />}
                        showChevron={false} pressableStyle={collectionListStyles.row} onPress={() => {}} />
                ))}
            </View>,
        ));
        const layout = await measureWebLayout(host, {
            viewport: { width: 1440, height: 900 }, texts: [name, ...identifiers], settle: (replay) => act(replay),
        });
        for (const [index, id] of identifiers.entries()) {
            const title = layout.textRects(name)[index]!;
            const identifier = layout.textRects(id)[0]!;
            const readings = layout.rect(`summary-${index}`);
            expect(title.scrollWidth).toBeGreaterThan(title.width);
            expect(identifier.scrollWidth).toBeLessThanOrEqual(identifier.width + 1);
            expect(identifier.right - title.left).toBeGreaterThanOrEqual(119);
            if (stacked) {
                expect(readings.top).toBeGreaterThanOrEqual(identifier.bottom - 1);
            } else {
                expect(identifier.right).toBeLessThanOrEqual(readings.left);
                expect(readings.top).toBeLessThan(identifier.bottom);
            }
            expect(readings.right).toBeLessThanOrEqual(layout.rect(`machine-${index}`).right);
        }
    } finally {
        await act(async () => root.unmount());
        host.remove();
    }
});

// LABPARITY-ACCEPT-D-1118: a folded Project read "SWEEP-A1 D…" beside its quiet end fact. A passive end (facts that
// only draw) gives way first: the name keeps the title floor, then the fact ellipsizes (UI refinements 14:58Z).
it('keeps a title at the title floor before a quiet end fact ellipsizes', async () => {
    const { Text } = await import('react-native');
    const name = 'SWEEP-A1 DJ28 private registry preview';
    const fact = 'NODE3-5-36-33 · eadc · 2 environments';
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    try {
        await act(async () => root.render(
            <View style={{ width: 272 }}>
                <Item testID="row" title={name} density="compact" showChevron={false} onPress={() => {}}
                    rightElementPassive rightElement={<Text numberOfLines={1} style={{ flexShrink: 1, minWidth: 0 }}>{fact}</Text>} />
            </View>,
        ));
        const layout = await measureWebLayout(host, {
            viewport: { width: 400, height: 200 }, texts: [name, fact], settle: (replay) => act(replay),
        });
        expect(layout.textRects(name)[0]!.width).toBeGreaterThanOrEqual(119);
        expect(layout.textRects(fact)[0]!.width).toBeGreaterThan(0);
    } finally {
        await act(async () => root.unmount());
        host.remove();
    }
});

// The Projects tree's rows are split: the press target and the end facts share the line as siblings
// (`rightElementOutsidePressable`). The floor holds there too, and the end fact never draws over the name.
it('keeps the floor in a split row, the end fact starting after the name', async () => {
    const { Text } = await import('react-native');
    const name = 'sweep-a1-1113-starter-registry';
    const fact = 'Running, not verified';
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    try {
        await act(async () => root.render(
            <View style={{ width: 272 }}>
                <Item testID="row" title={name} density="compact" showChevron={false} onPress={() => {}}
                    rightElementPassive rightElementOutsidePressable
                    rightElement={<Text numberOfLines={1} style={{ flexShrink: 1, minWidth: 0 }}>{fact}</Text>} />
            </View>,
        ));
        const layout = await measureWebLayout(host, {
            viewport: { width: 400, height: 200 }, texts: [name, fact], settle: (replay) => act(replay),
        });
        const title = layout.textRects(name)[0]!;
        const end = layout.textRects(fact)[0]!;
        expect(title.width).toBeGreaterThanOrEqual(119);
        expect(end.left).toBeGreaterThanOrEqual(title.right);
    } finally {
        await act(async () => root.unmount());
        host.remove();
    }
});

it('aligns read-only field values on the right when a long value wraps', async () => {
    const repository = 'From the folder';
    const branch = 'feature/automaticallygeneratedbranchnamewithoutspacesandreallylong';
    const description = 'The agent works on a new branch from it, ready for a pull request.';
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    try {
        await act(async () => root.render(
            <View style={{ width: 356 }}>
                <ListPresentationProvider value="page">
                    <Item title="Repository" subtitle="The repository for this session" mode="info" detail={repository} wrapDetail />
                    <Item title="Branch" subtitle={description} mode="info" detail={branch} wrapDetail />
                </ListPresentationProvider>
            </View>,
        ));
        const layout = await measureWebLayout(host, {
            viewport: { width: 390, height: 400 },
            texts: [repository, branch, description],
            settle: (replay) => act(replay),
        });
        const branchBox = layout.textRects(branch)[0]!;
        const descriptionBox = layout.textRects(description)[0]!;
        expect(branchBox.left).toBeGreaterThanOrEqual(descriptionBox.right);
        expect(branchBox.right).toBeCloseTo(layout.textRects(repository)[0]!.right);
        expect(branchBox.height).toBeGreaterThan(branchBox.lineHeight!);
        expect(branchBox.scrollWidth).toBeLessThanOrEqual(branchBox.width + 1);
    } finally {
        await act(async () => root.unmount());
        host.remove();
    }
});

it('grows a first-line row with a control taller than its line, so the next row starts below it', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    try {
        await act(async () => root.render(
            <View style={{ width: 600 }}>
                <ListPresentationProvider value="page">
                    <Item title="Agents" mode="info" showChevron={false} contentAlign="start"
                        rightElement={<View testID="control" style={{ width: 240, height: 76 }} />} />
                    <Item testID="next" title="Machines" mode="info" showChevron={false} />
                </ListPresentationProvider>
            </View>,
        ));
        const layout = await measureWebLayout(host, {
            viewport: { width: 800, height: 400 }, texts: [], settle: (replay) => act(replay),
        });
        expect(layout.rect('control').bottom).toBeLessThanOrEqual(layout.rect('next').top);
        expect(layout.rect('control').top).toBeGreaterThanOrEqual(0);
    } finally {
        await act(async () => root.unmount());
        host.remove();
    }
});
