import * as React from 'react';
import { afterAll, afterEach, expect, it, vi } from 'vitest';
import { WidgetPresentationProvider } from '@happier-dev/plugin-ui';
import { getWidgetSizeFootprintV1 } from '@happier-dev/protocol/widgets';

import { act, createMachineFixture, createSessionFixture, renderScreen, standardCleanup } from '@/dev/testkit';
import { installSessionOpsNetworkBoundary } from '@/dev/testkit/harness/sessionOpsNetworkBoundary';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import type { HomeMachineOutage } from '@/sync/domains/machines/reachability/useHomeMachineReachability';
import { WidgetFrame } from '@/components/widgets/frame/WidgetFrame';
import { WidgetFrameBodyCaptionContext, WidgetFrameBodyMetaContext } from '@/components/widgets/frame/widgetFrameBodyCaption';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/components/atmosphere/glyph/glyphAtlas.native', async () => ({
  glyphAtlas: (await import('@/dev/testkit/mocks/reactNativeSkia')).createGlyphAtlasRasterMock,
}));

const network = await installSessionOpsNetworkBoundary();
const { storage } = await import('@/sync/domains/state/storageStore');
const { setActiveServerId } = await import('@/sync/domains/server/serverProfiles');
const { recordMachineRequestFailed, clearMachineRequestReachabilityForTest } = await import('@/sync/domains/machines/reachability/machineReachability');
const { YourHomeWidgetBody, YourHomeWidgetView } = await import('./YourHomeWidgetBody');
const { buildYourHomeModel } = await import('./yourHomeModel');
const { placeOrbitMoonLabel } = await import('@/components/atmosphere/orbit/homeOrbitScene');
const { HomeOrbitMap } = await import('@/components/atmosphere/orbit/HomeOrbitMap');
const before = storage.getState();

afterEach(async () => {
  await standardCleanup();
  storage.setState(before, true);
  clearMachineRequestReachabilityForTest();
  network.resetRequests();
});
afterAll(() => network.dispose());

it('names the current unnamed Home in the full-width card', async () => {
  const home = await network.addHome('https://unnamed-your-home.test', 'unnamed-your-home.test');
  setActiveServerId(home.id);

  function Card() {
    const [caption, setCaption] = React.useState<string | null>(null);
    return (
      <WidgetFrameBodyCaptionContext.Provider value={setCaption}>
        <WidgetFrame testID="your-home-frame" frameStyle="card" placement="home" title="Your Home"
          source={caption ?? 'Built in'}
          widgetPresentation={{ size: 'full', footprint: getWidgetSizeFootprintV1('home', 'full')! }}
          body={{ kind: 'content', children: <YourHomeWidgetBody testID="your-home" /> }} />
      </WidgetFrameBodyCaptionContext.Provider>
    );
  }

  const screen = await renderScreen(<Card />);
  try {
    expect(screen.getTextContent()).toContain('This Home');
    expect(screen.getTextContent()).not.toContain('Built in');
  } finally { await screen.unmount(); }
});

it('keeps an unanswered roster distinct from an empty Home and shows its offline Machine when it arrives', async () => {
  const home = await network.addHome('https://your-home-cold-roster.test', 'account-home');
  setActiveServerId(home.id);
  const scope = { serverId: home.id, accountId: 'account-home' };
  storage.setState(state => ({ profileScope: scope, profile: { ...state.profile, id: scope.accountId } }));

  function Card() {
    const [meta, setMeta] = React.useState<React.ReactNode>(null);
    return (
      <WidgetPresentationProvider value={{ size: 'full', footprint: getWidgetSizeFootprintV1('home', 'full')!,
        geometry: { width: 900, height: 360 } }}>
        <WidgetFrameBodyMetaContext.Provider value={setMeta}>
          <YourHomeWidgetBody testID="your-home" />
        </WidgetFrameBodyMetaContext.Provider>
        {meta}
      </WidgetPresentationProvider>
    );
  }

  const screen = await renderScreen(<Card />);
  try {
    expect(screen.findByTestId('your-home.loading')).toBeTruthy();
    expect(screen.findByTestId('your-home.empty')).toBeNull();

    await act(async () => storage.getState().markMachineListUnavailable(scope.serverId));
    expect(screen.findByTestId('your-home.unavailable')).toBeTruthy();
    expect(screen.findByTestId('your-home.empty')).toBeNull();

    await act(async () => publishMachineInventoryForTest(scope, []));
    expect(screen.findByTestId('your-home.empty')).toBeTruthy();

    const offline = createMachineFixture({
      id: 'studio', active: false, activeAt: 1, presenceProtocolVersion: 1,
      metadata: { ...createMachineFixture().metadata!, displayName: 'Studio Mac' },
    });
    await act(async () => publishMachineInventoryForTest(scope, [offline]));
    await waitForHomeGovernance(() => {
      expect(screen.findByTestId('your-home.machine.studio')).toBeTruthy();
      expect(screen.findByTestId('your-home.outage')?.props.children).toContain('Studio Mac');
    });

    const online = createMachineFixture({ id: 'air', active: true, activeAt: Date.now() });
    await act(async () => publishMachineInventoryForTest(scope, [offline, online]));
    await waitForHomeGovernance(() => {
      expect(screen.findAllByType(HomeOrbitMap)[0]?.props.scene.moons).toContainEqual(
        expect.objectContaining({ key: 'air', off: false }),
      );
      expect(screen.findByTestId('your-home.outage')).toBeNull();
    });
  } finally { await screen.unmount(); }
});

it('says in its small card once that no Machine is online, and leaves its title whole', async () => {
  const model = {
    ...buildYourHomeModel([{ id: 'studio', name: 'Studio Mac', online: false, lastSeenAt: 1, isThisComputer: false, sessions: [] }]),
    machineAvailability: { kind: 'unreachable' as const, outage: { sentence: 'Studio Mac is offline.' } as HomeMachineOutage },
  };
  function Card({ size, width }: Readonly<{ size: 'small' | 'wide'; width: number }>) {
    const [meta, setMeta] = React.useState<React.ReactNode>(null);
    return (
      <WidgetPresentationProvider value={{ size, footprint: getWidgetSizeFootprintV1('home', size)!, geometry: { width, height: 240 } }}>
        <WidgetFrameBodyMetaContext.Provider value={setMeta}>
          <YourHomeWidgetView model={model} homeName={null} testID="your-home" />
        </WidgetFrameBodyMetaContext.Provider>
        {meta}
      </WidgetPresentationProvider>
    );
  }
  const small = await renderScreen(<Card size="small" width={320} />);
  expect(small.findByTestId('your-home.outage')).toBeNull();
  await small.unmount();
  const wide = await renderScreen(<Card size="wide" width={700} />);
  expect(wide.findByTestId('your-home.outage')).toBeTruthy();
  await wide.unmount();
});

it('keeps the Your Home map and readable Machine legend on the shared reach owner without probing', async () => {
  const home = await network.addHome('https://your-home-shared-map.test', 'account-home');
  setActiveServerId(home.id);
  const scope = { serverId: home.id, accountId: 'account-home' };
  const machine = createMachineFixture({ id: 'studio', active: true, activeAt: Date.now(),
    metadata: { ...createMachineFixture().metadata!, displayName: 'Studio' } });
  storage.setState(state => ({ profileScope: scope, profile: { ...state.profile, id: scope.accountId } }));
  storage.getState().applyMachines([machine], true, { sourceServerId: scope.serverId, sourceAccountId: scope.accountId });
  network.resetRequests();
  const screen = await renderScreen(
    <WidgetPresentationProvider value={{ size: 'full', footprint: getWidgetSizeFootprintV1('home', 'full')!,
      geometry: { width: 900, height: 360 } }}>
      <YourHomeWidgetBody testID="your-home" />
    </WidgetPresentationProvider>,
  );
  try {
    const map = () => screen.findAllByType(HomeOrbitMap)[0]!;
    await waitForHomeGovernance(() => expect(map()?.props.scene.moons).toEqual([expect.objectContaining({ key: 'studio', off: false })]));
    expect(screen.findByTestId('your-home.machine.studio')?.props.accessibilityLabel).toContain('Studio');
    const retained = map();
    await act(async () => recordMachineRequestFailed({ ...scope, machineId: 'studio' }));
    expect(map()).toBe(retained);
    expect(map().props.scene.moons).toEqual([expect.objectContaining({ key: 'studio', off: true })]);
    expect(screen.findByTestId('your-home.machine.studio')).not.toBeNull();
    expect(network.requests).toEqual([]);
  } finally { await screen.unmount(); }
});

it('does not redraw the Your Home map when a Session write changes no Machine\u2019s session states', async () => {
  const home = await network.addHome('https://your-home-quiet-map.test', 'account-home');
  setActiveServerId(home.id);
  const scope = { serverId: home.id, accountId: 'account-home' };
  const machine = createMachineFixture({ id: 'studio', active: true, activeAt: Date.now(),
    metadata: { ...createMachineFixture().metadata!, displayName: 'Studio' } });
  storage.setState(state => ({ profileScope: scope, profile: { ...state.profile, id: scope.accountId } }));
  storage.getState().applyMachines([machine], true, { sourceServerId: scope.serverId, sourceAccountId: scope.accountId });
  const session = createSessionFixture({ id: 'elsewhere', active: false, updatedAt: 10 });
  await act(async () => storage.getState().applySessions([session]));
  let renders = 0;
  const screen = await renderScreen(
    <React.Profiler id="your-home" onRender={() => { renders += 1; }}>
      <WidgetPresentationProvider value={{ size: 'full', footprint: getWidgetSizeFootprintV1('home', 'full')!,
        geometry: { width: 900, height: 360 } }}>
        <YourHomeWidgetBody testID="your-home" />
      </WidgetPresentationProvider>
    </React.Profiler>,
  );
  try {
    await waitForHomeGovernance(() => expect(screen.findAllByType(HomeOrbitMap)[0]?.props.scene.moons).toEqual([expect.objectContaining({ key: 'studio' })]));
    renders = 0;
    for (let i = 1; i <= 3; i++) {
      await act(async () => storage.getState().applySessions([{ ...session, updatedAt: 10 + i, seq: 1 + i }]));
    }
    expect(renders).toBe(0);
  } finally { await screen.unmount(); }
});

it('names its machines whole on the orbit under the summary in a regular-height Small card', async () => {
  const machine = (id: string, name: string, online = true) => ({ id, name, online, lastSeenAt: null, isThisComputer: false, sessions: online ? ['work' as const] : [] });
  const model = buildYourHomeModel([machine('studio', 'Studio Mac'), machine('cabin', 'Cabin server'), machine('air', 'MacBook Air', false)]);
  const screen = await renderScreen(
    <WidgetPresentationProvider value={{ size: 'small', footprint: getWidgetSizeFootprintV1('home', 'medium')!, geometry: { width: 321, height: 232 }, bodyAllowance: 232 }}>
      <YourHomeWidgetView model={model} homeName={null} testID="your-home" />
    </WidgetPresentationProvider>,
  );
  try {
    const { scene, labels } = screen.findByType(HomeOrbitMap).props;
    expect(scene.moons.map((moon: { key: string; x: number; y: number; r: number }) => placeOrbitMoonLabel(moon, labels[moon.key], scene, 12).text))
      .toEqual(['Studio Mac', 'Cabin server', 'MacBook Air']);
    const spoken = () => screen.root.findAll(node => typeof node.type === 'string'
      && node.props.accessible === true && node.props.accessibilityLabel?.includes('Studio Mac'));
    expect(spoken().map(node => node.props.accessibilityLabel))
      .toEqual(['Studio Mac, Cabin server, and MacBook Air']);
    const unsettledModel = buildYourHomeModel([
      machine('studio', 'Studio Mac'), { ...machine('unknown', 'Unknown host'), online: null },
    ]);
    await screen.update(
      <WidgetPresentationProvider value={{ size: 'small', footprint: getWidgetSizeFootprintV1('home', 'medium')!,
        geometry: { width: 321, height: 232 }, bodyAllowance: 232 }}>
        <YourHomeWidgetView model={unsettledModel} homeName={null} testID="your-home" />
      </WidgetPresentationProvider>,
    );
    expect(spoken().map(node => node.props.accessibilityLabel)).toEqual(['Studio Mac']);
    await screen.update(
      <WidgetPresentationProvider value={{ size: 'small', footprint: getWidgetSizeFootprintV1('home', 'small')!,
        geometry: { width: 321, height: 100 }, bodyAllowance: 100 }}>
        <YourHomeWidgetView model={model} homeName={null} testID="your-home" />
      </WidgetPresentationProvider>,
    );
    expect(spoken()).toHaveLength(0);
  } finally { await screen.unmount(); }
});

it('shows the Small card’s online summary and orbit without mounting a Machine legend', async () => {
  const home = await network.addHome('https://your-home-small-summary.test', 'account-home');
  setActiveServerId(home.id);
  const scope = { serverId: home.id, accountId: 'account-home' };
  const online = createMachineFixture({ id: 'studio', active: true, activeAt: Date.now() });
  const offline = createMachineFixture({ id: 'air', active: false, activeAt: 1 });
  storage.setState(state => ({ profileScope: scope, profile: { ...state.profile, id: scope.accountId } }));
  storage.getState().applyMachines([online, offline], true, { sourceServerId: scope.serverId, sourceAccountId: scope.accountId });
  const screen = await renderScreen(
    <WidgetPresentationProvider value={{ size: 'small', footprint: getWidgetSizeFootprintV1('home', 'small')!,
      geometry: { width: 479, height: 80 } }}>
      <YourHomeWidgetBody testID="your-home" />
    </WidgetPresentationProvider>,
  );
  try {
    await waitForHomeGovernance(() => expect(screen.findByTestId('your-home.summary')).toBeTruthy());
    expect(screen.findAllByType(HomeOrbitMap)).toHaveLength(1);
    expect(screen.findByTestId('your-home.machine.studio')).toBeNull();
  } finally { await screen.unmount(); }
});
