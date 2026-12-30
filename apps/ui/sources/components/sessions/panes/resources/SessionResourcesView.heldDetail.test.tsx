import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { renderHook, renderScreen } from '@/dev/testkit';
import { measureMountedCollections, renderScreenWithHappierUi } from '@/dev/testkit/render/renderInCollectionLayout';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { t } from '@/text';

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
await loadSyncSingletonForTests();
const { upsertAndActivateServer } = await import('@/sync/domains/server/serverRuntime');
const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
const { SESSION_RESOURCES_SPECIMEN_SCENES, SPECIMEN_SESSION_ID, withSpecimenProcess } = await import('@/components/dev/sessionResources/sessionResourcesSpecimenFixtures');
const { DestinationInstanceHost } = await import('@/components/appShell/workspace/DestinationInstanceHost');
const { PaneHeaderSlotProvider, PaneHeaderSlotScope } = await import('@/components/appShell/panes/paneHeaderSlot');
const { CorePluginUiPresentationScope } = await import('@/components/plugins/surfaces/CorePluginUiPresentationScope');
const { PluginSurfaceFocusEligibilityProvider } = await import('@/components/ui/presentation/PluginSurfaceFocusEligibility');
const { useProcessesController } = await import('@/components/machines/processes/useProcessesController');
const { buildMachineProcessesView } = await import('@/components/machines/processes/processesPresentation');
const { createProcessesAnswer, processRow } = await import('@/components/machines/processes/testkit/processesAnswerFixture');
const { SessionResourcesBody } = await import('./SessionResourcesView');
// The hosted Session's viewer scope is selected by a lazy import in the real destination.
await import('@/components/sessions/viewer/SessionViewerDestinationScope');

beforeEach(async () => { await upsertAndActivateServer({ serverUrl: 'https://home', name: 'home' }); });
afterEach(standardCleanup);

const navigation = { push() {}, replace() {}, back() {} };
// The pane's host, as the Session's right panel mounts it.
const hosted = (children: React.ReactNode) => <InjectedAuthProvider credentials={null}><DestinationInstanceHost
    tabId="session-tab" pathname={`/session/${SPECIMEN_SESSION_ID}`} visible focused navigation={navigation}
    ref={{ kind: 'session', params: { id: SPECIMEN_SESSION_ID, serverId: 'home' } }}>
    <PaneHeaderSlotProvider><PaneHeaderSlotScope slotKey="resources">{children}</PaneHeaderSlotScope></PaneHeaderSlotProvider>
</DestinationInstanceHost></InjectedAuthProvider>;

it('offers only Session Stop when the live Resources owner is hosted and has no native root', async () => {
  const live = SESSION_RESOURCES_SPECIMEN_SCENES['tab-live']!.detail;
  if (live?.state !== 'live' || !live.sessionOwner?.root) throw new Error('Expected a live Session and native root');
  const { root: _nativeRoot, ...sessionOwner } = live.sessionOwner;
  const renderBody = (detail: typeof live) => hosted(
    <SessionResourcesBody serverId="home" machineId="m1" sessionId={SPECIMEN_SESSION_ID} machineName="build-box"
      memoryTotal={null} cores={null} detail={detail} connection="live" active binding={null}
      onRetry={() => {}} processRef={null} onProcessRefChange={() => {}} />);
  const screen = await renderScreenWithHappierUi(renderBody(live));
  const stop = () => screen.findHostByTestId('session-resources-stop');
  const killTree = () => screen.findHostByTestId('session-resources-kill-tree');
  try {
    expect(stop()).not.toBeNull();
    expect(killTree()).not.toBeNull();
    expect(stop()?.props.accessibilityState?.disabled).not.toBe(true);
    expect(killTree()?.props.accessibilityState?.disabled).not.toBe(true);

    // The daemon's scoped answer names the shared process as root: Stop is aimed there, and it is nobody's own tree to kill.
    await screen.update(renderBody({ ...live, sessionOwner: { ...live.sessionOwner, hostedSession: true } }));
    expect(stop()?.props.accessibilityState?.disabled).not.toBe(true);
    expect(killTree()).toBeNull();
    expect(screen.findHostByTestId('session-resources-open-processes')).not.toBeNull();

    await screen.update(renderBody({ ...live, sessionOwner }));
    expect(stop()?.props.accessibilityState?.disabled).toBe(true);
    expect(killTree()).toBeNull();
  } finally { await screen.unmount(); }
});

it('holds both actions, disabled, until the first answer arrives', async () => {
  const screen = await renderScreenWithHappierUi(hosted(
    <SessionResourcesBody serverId="home" machineId="m1" sessionId={SPECIMEN_SESSION_ID} machineName="Unknown" machineNamePending
      memoryTotal={null} cores={null} detail={null} connection="live" presentation="page" active binding={null}
      onRetry={() => {}} processRef={null} onProcessRefChange={() => {}} />));
  try {
    for (const id of ['session-resources-stop', 'session-resources-kill-tree']) {
      expect(screen.findHostByTestId(id)?.props.accessibilityState?.disabled).toBe(true);
    }
    // The computer isn't known yet either: the facts line says what it does and names none.
    expect(screen.getTextContent()).toContain(t('machineProcesses.states.loading'));
    expect(screen.getTextContent()).not.toContain('Unknown');
  } finally { await screen.unmount(); }
});

it('offers Session Stop when the Session runs in the shared process and has no process of its own', async () => {
  const scene = SESSION_RESOURCES_SPECIMEN_SCENES['tab-shared-process']!;
  const screen = await renderScreenWithHappierUi(hosted(
    <SessionResourcesBody serverId="home" machineId="m1" sessionId={SPECIMEN_SESSION_ID} machineName="build-box"
      memoryTotal={null} cores={null} detail={scene.detail} connection="live" active binding={null}
      onRetry={() => {}} processRef={null} onProcessRefChange={() => {}} />));
  try {
    const stop = screen.findHostByTestId('session-resources-stop');
    expect(stop).not.toBeNull();
    expect(stop?.props.accessibilityState?.disabled).not.toBe(true);
    expect(screen.findHostByTestId('session-resources-kill-tree')).toBeNull();
    expect(screen.findHostByTestId('session-resources-open-processes')).not.toBeNull();
    expect(screen.getTextContent()).not.toContain(t('session.rightPanel.resources.emptyTitle'));
  } finally { await screen.unmount(); }
});

it.each(['tab-live', 'tab-shared-process'])('says a Session its computer is ending is stopping, and offers no Stop (%s)', async (name) => {
  const { detail } = SESSION_RESOURCES_SPECIMEN_SCENES[name]!;
  if (detail?.state !== 'live' || !detail.sessionOwner) throw new Error('Expected a live Session');
  const screen = await renderScreenWithHappierUi(hosted(
    <SessionResourcesBody serverId="home" machineId="m1" sessionId={SPECIMEN_SESSION_ID} machineName="build-box" presentation="page"
      memoryTotal={null} cores={null} detail={{ ...detail, sessionOwner: { ...detail.sessionOwner, state: 'stopping' } }} connection="live" active
      binding={null} onRetry={() => {}} processRef={null} onProcessRefChange={() => {}} />));
  try {
    expect(screen.getTextContent()).toContain(t('machineProcesses.owners.stopping'));
    expect(screen.getTextContent()).not.toContain(t('session.rightPanel.resources.sharedProcess'));
    expect(screen.findHostByTestId('session-resources-stop')?.props.accessibilityState?.disabled).toBe(true);
  } finally { await screen.unmount(); }
});

it('withdraws the CPU rate from an open Process Detail once the connection drops', async () => {
  const live = SESSION_RESOURCES_SPECIMEN_SCENES['tab-live']!.detail;
  const row = live?.state === 'live' ? live.sessionOwner?.members.find(member => member.name === 'vitest') : undefined;
  if (!row) throw new Error('Expected the live scene to run vitest');
  const body = (connection: 'live' | 'reconnecting') => hosted(
    <SessionResourcesBody serverId="home" machineId="m1" sessionId={SPECIMEN_SESSION_ID} machineName="build-box"
      memoryTotal={64 * 1024 ** 3} cores={32} detail={withSpecimenProcess(live, row.ref)} connection={connection} active binding={null}
      onRetry={() => {}} processRef={row.ref} onProcessRefChange={() => {}} />);
  const screen = await renderScreenWithHappierUi(body('live'));
  try {
    await vi.waitFor(() => expect(screen.findByTestId(`machine-processes-detail-${row.ref}`)).not.toBeNull());
    expect(screen.getTextContent()).toContain('12%');
    await screen.update(body('reconnecting'));
    expect(screen.findByTestId(`machine-processes-detail-${row.ref}`)).not.toBeNull();
    expect(screen.getTextContent()).not.toContain('12%');
  } finally { await screen.unmount(); }
});

it.each(['inline detail', 'pushed page'] as const)('returns from Resources Process Detail to its opener with %s', async (navigation) => {
  const live = SESSION_RESOURCES_SPECIMEN_SCENES['tab-live']!.detail;
  const row = live?.state === 'live' ? live.sessionOwner?.members.find(member => member.name === 'vitest') : undefined;
  if (!row) throw new Error('Expected the live scene to run vitest');
  const rowId = `machine-processes-row-p:${row.rowId}`;
  const focused: string[] = [];
  function Resources() {
    const [processRef, setProcessRef] = React.useState<string | null>(null);
    const renderBody = (ref: string | null) => (
      <SessionResourcesBody serverId="home" machineId="m1" sessionId={SPECIMEN_SESSION_ID} machineName="build-box"
        presentation="page" memoryTotal={null} cores={null} detail={withSpecimenProcess(live, ref)}
        connection="live" active binding={null} onRetry={() => {}}
        processRef={ref} onProcessRefChange={setProcessRef} />
    );
    if (navigation === 'inline detail') return renderBody(processRef);
    // The phone's stack keeps the list mounted under the pushed detail page.
    return <>
      <PluginSurfaceFocusEligibilityProvider active={processRef === null}>
        {renderBody(null)}
      </PluginSurfaceFocusEligibilityProvider>
      {processRef ? renderBody(processRef) : null}
    </>;
  }
  const screen = await renderScreen(hosted(<CorePluginUiPresentationScope><Resources /></CorePluginUiPresentationScope>), {
    createNodeMock: ({ props }) => ({
      scrollTo: () => {},
      focus: () => { if (typeof props.testID === 'string') focused.push(props.testID); },
    }),
  });
  try {
    await measureMountedCollections(screen, { width: 390, height: 844 });
    // The person is already in this Session, so its rows don't offer to open it.
    const menu = screen.root.findAll(node => node.props.testID === `machine-processes-menu-p:${row.rowId}` && Array.isArray(node.props.items))[0];
    expect(menu?.props.items.map((entry: { id: string }) => entry.id)).toEqual(['details', 'copy', 'kill']);
    await screen.pressByTestIdAsync(rowId);
    expect(screen.findHostByTestId(`machine-processes-detail-${row.ref}`)).not.toBeNull();
    focused.length = 0;
    await screen.pressByTestIdAsync('machine-processes-back');
    await measureMountedCollections(screen, { width: 390, height: 844 });
    expect(screen.findHostByTestId('session-resources-detail')).toBeNull();
    await vi.waitFor(() => expect(focused).toContain(rowId));
  } finally { await screen.unmount(); }
});

it('keeps rows in place under the pointer when a sample changes their memory', async () => {
  const live = SESSION_RESOURCES_SPECIMEN_SCENES['tab-live']!.detail;
  if (live?.state !== 'live' || !live.sessionOwner) throw new Error('Expected a live Session');
  const { sessionOwner } = live;
  // The next sample: the smallest process is now the largest.
  const smallest = sessionOwner.members.at(-1)!;
  const next = { ...live, sessionOwner: { ...sessionOwner, members: sessionOwner.members.map(member => member === smallest
    ? { ...member, memoryBytes: { state: 'known' as const, value: 8 * 1024 ** 3 } } : member) } };
  const body = (detail: typeof live) => hosted(<CorePluginUiPresentationScope>
    <SessionResourcesBody serverId="home" machineId="m1" sessionId={SPECIMEN_SESSION_ID} machineName="build-box"
      memoryTotal={null} cores={null} detail={detail} connection="live" active binding={null}
      onRetry={() => {}} processRef={null} onProcessRefChange={() => {}} />
  </CorePluginUiPresentationScope>);
  const screen = await renderScreen(body(live));
  const rows = () => screen.root.findAll(node => typeof node.type === 'string' && /^machine-processes-row-p:/u.test(String(node.props.testID)))
    .map(node => node.props.testID as string);
  try {
    await measureMountedCollections(screen, { width: 390, height: 844 });
    const before = rows();
    expect(before.at(-1)).toBe(`machine-processes-row-p:${smallest.rowId}`);
    await act(async () => { screen.findHostByTestId('session-resources-list')?.props.onPointerMove(); });
    await screen.update(body(next));
    expect(rows()).toEqual(before);
  } finally { await screen.unmount(); }
});

it('shows the cause, not loading, for a process opened while the connection is stale', async () => {
  const live = SESSION_RESOURCES_SPECIMEN_SCENES['tab-live']!.detail;
  const body = (connection: 'live' | 'stale') => hosted(
    <SessionResourcesBody serverId="home" machineId="m1" sessionId={SPECIMEN_SESSION_ID} machineName="build-box"
      memoryTotal={64 * 1024 ** 3} cores={32} detail={live} connection={connection} active binding={null} processPending
      onRetry={() => {}} processRef="opened" onProcessRefChange={() => {}} />);
  const screen = await renderScreenWithHappierUi(body('live'));
  try {
    await vi.waitFor(() => expect(screen.findByTestId('machine-processes-loading')).not.toBeNull());
    await screen.update(body('stale'));
    expect(screen.findByTestId('machine-processes-loading')).toBeNull();
    expect(screen.findByTestId('machine-processes-error')).not.toBeNull();
  } finally { await screen.unmount(); }
});

// DESIGN-ACCEPT-1221 N4: no page header here says the Machine is offline, so the pane's notice names it.
it('names the offline Machine when it has nothing from before to show', async () => {
  const screen = await renderScreenWithHappierUi(hosted(
    <SessionResourcesBody serverId="home" machineId="m1" sessionId={SPECIMEN_SESSION_ID} machineName="build-box"
      memoryTotal={64 * 1024 ** 3} cores={32} detail={null} connection="offline" active binding={null}
      onRetry={() => {}} processRef={null} onProcessRefChange={() => {}} />));
  try {
    await vi.waitFor(() => expect(screen.findByTestId('machine-processes-offline-empty')).not.toBeNull());
    expect(screen.getTextContent()).toContain('build-box is offline');
  } finally { await screen.unmount(); }
});

it('names a process in its menu and confirmations as its Session row does', async () => {
  const answer = createProcessesAnswer({ owners: [{ rowId: 'session:s1', owner: { kind: 'session', sessionId: 's1' }, state: 'running',
    totals: { memoryBytes: 1, cpuPercent: 0, processCount: 1 },
    members: [processRow('seed', 'session:s1', { name: 'node', command: 'node scripts/seed.js' })] }] });
  const item = buildMachineProcessesView({ answer, scope: 'happier', sessionId: 's1',
    sort: { key: 'memory', direction: 'descending' } }).items.find(candidate => candidate.kind === 'process');
  if (!item) throw new Error('Expected the Session process row');
  const named = async (listIdentity: boolean) => {
    const hook = await renderHook(() => useProcessesController({ serverId: 'home', machineId: 'm1', machineName: 'build-box', answer,
      titles: new Map(), listIdentity, binding: null, unavailableReason: null, focusAfter: () => {} }),
    { wrapper: ({ children }: React.PropsWithChildren) => hosted(children) });
    try {
      await vi.waitFor(() => expect(hook.getCurrent()).toBeDefined());
      return hook.getCurrent().titleOf(item);
    } finally {
      await hook.unmount();
    }
  };
  expect(await named(true)).toBe('node scripts/seed.js');
  expect(await named(false)).toBe('node');
});

it.each([true, false])('says that the next message starts the Session only when it does (%s)', async (messageStartsSession) => {
  const empty = SESSION_RESOURCES_SPECIMEN_SCENES['tab-empty']!.detail;
  const screen = await renderScreenWithHappierUi(hosted(
    <SessionResourcesBody serverId="home" machineId="m1" sessionId={SPECIMEN_SESSION_ID} machineName="build-box"
      messageStartsSession={messageStartsSession} memoryTotal={null} cores={null} detail={empty} connection="live" active binding={null}
      onRetry={() => {}} processRef={null} onProcessRefChange={() => {}} />));
  try {
    expect(screen.findHostByTestId('session-resources-empty')).not.toBeNull();
    expect(screen.getTextContent().includes(t('session.rightPanel.resources.emptyReason'))).toBe(messageStartsSession);
  } finally { await screen.unmount(); }
});
