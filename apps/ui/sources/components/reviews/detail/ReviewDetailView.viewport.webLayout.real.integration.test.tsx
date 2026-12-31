// @vitest-environment jsdom

import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { Dimensions, View, ScrollView } from 'react-native';

import { installWebLayoutBridge, measureWebLayout } from '@/dev/testkit/render/measureWebLayout';
import { initializeRealAppRuntimeForTests } from '@/dev/testkit/harness/realAppRuntimeHarness';

vi.mock('react-native', async () => vi.importActual('react-native-web'));
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());

const navigation = vi.hoisted(() => ({ setOptions: vi.fn() }));
vi.mock('@/components/appShell/workspace/destinationInstanceContext', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/components/appShell/workspace/destinationInstanceContext')>(),
  useDestinationRouteNavigation: () => navigation,
}));

// Prepare the real Sync graph behind its network boundaries before loading the mounted page.
await initializeRealAppRuntimeForTests();
const { ReviewDetailView } = await import('./ReviewDetailView');
const { NavigationTitleChromeProvider } = await import('@/components/ui/layout/navigationTitleChrome');
const { useScmComparisonLayout } = await import('@/components/projects/scm/useScmComparisonLayout');
const { resolveScmChangeCompactRowHeight } = await import('@/components/workspaces/scm/changes/ScmChangeRow');

installWebLayoutBridge();
let root: Root | null = null;
let host: HTMLElement | null = null;
afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  host?.remove();
  host = null;
});

it.each([390, 1440])('keeps a large Changes comparison inside the physical page viewport at %s px', async width => {
  let demand: number | null = null;
  function Comparison() {
    const layout = useScmComparisonLayout();
    demand = layout.visibleFileRowCount;
    return <View testID="comparison" style={{ flex: 1, minHeight: 0 }} onLayout={layout.onLayout}>
      <ScrollView style={{ flex: 1, minHeight: 0 }}><View style={{ height: 8_802_633 }} /></ScrollView>
    </View>;
  }
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  for (const height of [600, 360, 600]) {
    await act(async () => root!.render(<View style={{ width, height }}>
      <ReviewDetailView title="Large review" meta={[]} menu={[]} glance={null} rounds={[]} selectedRound={1}
        onSelectRound={() => {}} tabs={[{ id: 'changes' }]} activeTab="changes" onSelectTab={() => {}}>
        <Comparison />
      </ReviewDetailView>
    </View>));
    const layout = await measureWebLayout(host, { viewport: { width, height: 700 }, settle: replay => act(replay) });
    const page = layout.rect('review-detail');
    const comparison = layout.rect('comparison');
    expect(demand).toBe(Math.ceil(page.height / resolveScmChangeCompactRowHeight(false)));
    expect(comparison.height).toBeCloseTo(page.height, 0);
  }
});

it.each([
  { label: 'Submit arrives', settledPrimary: true },
  { label: 'no primary arrives', settledPrimary: false },
])('holds the warm phone header and body in place when the review read adds the subject fact and $label', async ({ settledPrimary }) => {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  const viewport = { width: 390, height: 844 };
  const dimensions = vi.spyOn(Dimensions, 'get').mockReturnValue({ ...Dimensions.get('window'), ...viewport });
  const action = { title: 'Submit review', testID: 'submit-review', onPress: vi.fn() };
  const heldMeta = [
    { key: 'round', text: 'Round 1' },
    { key: 'started', text: 'Started 2d' },
  ];
  const settledMeta = [
    { key: 'subject', text: 'Pull request' },
    ...heldMeta,
  ];
  function PhoneShell({ pending }: { pending: boolean }) {
    const [right, setRight] = React.useState<React.ReactNode>(null);
    React.useLayoutEffect(() => {
      navigation.setOptions.mockImplementation((options: { headerRight?: () => React.ReactNode }) => {
        setRight(options.headerRight?.() ?? null);
      });
      return () => { navigation.setOptions.mockReset(); };
    }, []);
    return (
      <NavigationTitleChromeProvider showsTitle>
        <View style={viewport}>
          <View style={{ width: 60, alignSelf: 'flex-end' }}>{right}</View>
          <ReviewDetailView title="Private access and invoice totals" meta={pending ? heldMeta : settledMeta}
            menu={[]} glance={null} detailPending={pending} primaryAction={pending || !settledPrimary ? null : action}
            rounds={[]} selectedRound={1} onSelectRound={() => {}} tabs={[{ id: 'findings' }]}
            activeTab="findings" onSelectTab={() => {}}>
            <View />
          </ReviewDetailView>
        </View>
      </NavigationTitleChromeProvider>
    );
  }
  const render = (pending: boolean) => act(async () => root!.render(<PhoneShell pending={pending} />));
  const measure = () => measureWebLayout(host!, { viewport, settle: replay => act(replay) });
  try {
    await render(true);
    expect(host.querySelector('[data-testid="submit-review"]')).toBeNull();
    const held = (await measure()).rect('review-detail:header');
    await render(false);
    const settled = await measure();
    if (settledPrimary) {
      expect(host.querySelector('[data-testid="review-detail:header"] [data-testid="submit-review"]')).not.toBeNull();
    } else {
      expect(host.querySelector('[data-testid="review-detail:header"] [data-testid="submit-review"]')).toBeNull();
    }
    expect(settled.rect('review-detail:header').height).toBe(held.height);
    expect(settled.rect('review-detail:header').bottom).toBe(held.bottom);
  } finally {
    dimensions.mockRestore();
  }
});

it('keeps the facts line as tall as before when its round becomes a choice, inside the page on a phone', async () => {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  const viewport = { width: 390, height: 844 };
  const dimensions = vi.spyOn(Dimensions, 'get').mockReturnValue({ ...Dimensions.get('window'), ...viewport });
  const measureRounds = async (count: number) => {
    const rounds = Array.from({ length: count }, (_, index) => ({ ordinal: index + 1, state: 'completed' as const,
      groups: [{ id: 'agents', title: 'Agents', status: 'done' as const, participants: [] }] }));
    await act(async () => root!.render(<View style={viewport}>
      <ReviewDetailView title="Private access" meta={[{ key: 'commit', text: 'a5c09e2', mono: true }, { key: 'round', text: `Round ${count}` }]} menu={[]}
        glance={null} rounds={rounds} roundChoices={rounds.map(({ ordinal }) => ({ ordinal, at: null, line: '' }))} selectedRound={count}
        onSelectRound={() => {}} tabs={[{ id: 'findings' }]} activeTab="findings" onSelectTab={() => {}}>
        <View />
      </ReviewDetailView>
    </View>));
    return await measureWebLayout(host!, { viewport, settle: replay => act(replay) });
  };
  try {
    const only = (await measureRounds(1)).rect('review-detail:header').height;
    const many = await measureRounds(6);
    expect(many.rect('review-detail:header').height).toBe(only);
    const [header, picker] = [many.rect('review-detail:header'), many.rect('review-detail:rounds')];
    expect(picker.right).toBeLessThanOrEqual(viewport.width);
    // It stands on the facts line, not over the reviewers below.
    expect((picker.top + picker.bottom) / 2).toBeLessThan(header.bottom);
  } finally {
    dimensions.mockRestore();
  }
});
