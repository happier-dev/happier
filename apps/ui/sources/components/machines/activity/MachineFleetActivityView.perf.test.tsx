/** @vitest-environment jsdom */
import * as React from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import {
  createHomeGovernanceHarness,
  installHomeGovernanceBoundaries,
} from '@/dev/testkit/harness/homeGovernanceHarness';
import { act, renderScreen, standardCleanup } from '@/dev/testkit';
import { createMachineFixture, createMachineMetadataFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { reactNativeWebAppState } from '@/dev/testkit/mocks/reactNative';
import { resolveServerScopedMachine } from '@/sync/domains/machines/resolveServerScopedMachine';
import { createDeploymentEnvironmentDetailV1, createDeploymentReceiptDetailV1 } from '@happier-dev/deployments/testing/v1';
import { createDeploymentEnvironmentHeaderV1, createDeploymentReceiptHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import { buildDeploymentAccountChangeV1, DEPLOYMENT_RECEIPTS_READ_BATCH_HTTP_PATH_V1, DeploymentReceiptReadBatchInputV1Schema } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import {
  DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1,
  DEPLOYMENT_RECEIPT_ARTIFACT_KIND_V1,
} from '@happier-dev/deployment-protocol/v1';

const machineRpc = vi.hoisted(() => vi.fn());
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', () => ({
  machineRpcWithServerScope: machineRpc,
}));
vi.mock('@/utils/web/reactDomCjs', async () =>
  (await import('@/dev/testkit/mocks/reactDomCjs')).createReactDomCjsRendererMock());
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);
// The test renderer has no DOM anchor geometry. Keep the actual list and its selection handling.
vi.mock('@/components/ui/popover/Popover', async importOriginal =>
  (await import('@/dev/testkit/mocks/popover')).createInlinePopoverModuleMock(importOriginal));
vi.mock('@legendapp/list/react-native', async importOriginal => {
  const { createCapturingLegendListMock } = await import('@/dev/testkit/mocks/legendList');
  return {
    ...(await importOriginal<typeof import('@legendapp/list/react-native')>()),
    LegendList: createCapturingLegendListMock({ renderItems: true }).module.LegendList,
  };
});
const push = vi.hoisted(() => vi.fn());
const activityReaders = vi.hoisted(() => ({ active: 0 }));
vi.mock('@/sync/store/hooks', async importOriginal => {
  const actual = await importOriginal<typeof import('@/sync/store/hooks')>();
  const { useEffect } = await import('react');
  return {
    ...actual,
    useServerScopedMachineLabel: (...args: Parameters<typeof actual.useServerScopedMachineLabel>) => {
      useEffect(() => {
        if (args[1] !== 'machine-a') return;
        activityReaders.active++;
        return () => { activityReaders.active--; };
      }, [args[1]]);
      return actual.useServerScopedMachineLabel(...args);
    },
  };
});
vi.mock('expo-router', async () => {
  const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
  return createExpoRouterMock({ router: { push } }).module;
});
vi.mock('@/utils/navigation/useOptionalScreenIsFocused', async importOriginal => ({
  ...await importOriginal<typeof import('@/utils/navigation/useOptionalScreenIsFocused')>(),
  useOptionalScreenIsFocused: () => true,
}));

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const { MachineFleetActivityView } = await import('./MachineFleetActivityView');
const { PluginSurfaceFocusEligibilityProvider } = await import('@/components/ui/presentation/PluginSurfaceFocusEligibility');
const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
const { getVisibleSessionListSurfaces } = await import('@/sync/domains/session/sessionSurfaceVisibility');
const { createSessionListRenderableSessionFixture } = await import('@/dev/testkit/fixtures/sessionFixtures');
const { buildBackendTargetKeyV2 } = await import('@happier-dev/protocol/backends/targets/backendTargetRefV2');
const { storage } = await import('@/sync/domains/state/storageStore');
const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
const { publishAppliedActiveServerSnapshot } = await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
const { flushHookEffects } = await import('@/dev/testkit/hooks/flushHookEffects');
// Load the real Action entry before timing viewport behavior in a cold worker.
await import('@/sync/ops/actions/defaultActionExecutor');

beforeEach(async () => {
  await homes.reset();
  machineRpc.mockReset();
});
afterEach(async () => {
  await standardCleanup();
});

it.each([390, 860])('windows 330 real Activity receipts and opens a revealed receipt at %i px', async (width) => {
  const accountId = 'account-owner';
  const serverId = await homes.addHome({
    name: 'Paged Activity', serverUrl: 'https://fleet-activity-paged.test', serverIdentityId: 'srv_fleet_activity_paged',
    accountId, currentAccount: true, accountEncryptionMode: 'plain',
  });
  const scope = { serverId, accountId };
  publishAppliedActiveServerSnapshot(getActiveServerSnapshot(), true);
  storage.getState().activateProfileScope(scope);
  storage.setState({ users: {} });
  const machine = createMachineFixture({
    id: 'machine-a', active: true, activeAt: Date.now(),
    metadata: createMachineMetadataFixture({ displayName: 'Release Machine' }),
  });
  await publishMachineInventoryForTest(scope, [machine]);
  await homes.setActionPolicy(serverId, 'machines.activity.list', 'ui', 'allowed');
  machineRpc.mockResolvedValue({ items: [], nextCursor: null });
  const environments = Array.from({ length: 330 }, (_, index) => createDeploymentEnvironmentHeaderV1({
    serverId: 'srv_fleet_activity_paged',
    id: `activity-environment-${index}`,
    contentArtifactId: `activity-environment-header-${index}`,
  }));
  const baseTime = Date.UTC(2026, 11, 8, 3);
  const timestampAt = (index: number) => baseTime - index * 300_000;
  const receipt = createDeploymentReceiptDetailV1();
  const account = await captureLazyActionAccountContext(serverId);
  try {
    for (let index = 0; index < environments.length; index++) {
      await account.createArtifactDocument({
        artifactId: environments[index]!.contentArtifactId,
        header: { kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: `History target ${index}` },
        body: '{}',
      });
    }
    for (let index = 0; index < environments.length; index++) {
      await account.createArtifactDocument({
        artifactId: `activity-receipt-artifact-${index}`,
        header: { kind: DEPLOYMENT_RECEIPT_ARTIFACT_KIND_V1, title: 'Release history', steps: receipt.content.steps },
        body: JSON.stringify({ ...receipt.content, actor: index === 1 || index === 2 || index === 4
          ? { actorKind: 'person', accountId: `activity-person-${index === 4 ? 2 : index}` }
          : { actorKind: 'agent', sessionId: `activity-actor-${index}`,
              ...(index === 5 ? { onBehalfOf: { serverId, accountId: 'activity-person-3' } } : {}) } }),
      });
    }
  } finally {
    account.dispose();
  }
  const rows = Array.from({ length: 330 }, (_, index) => createDeploymentReceiptHeaderV1({
    ...receipt.deployment, id: `release-${index}`, environmentId: environments[index]!.id,
    contentArtifactId: `activity-receipt-artifact-${index}`,
    requestKey: `release-request-${index}`, actionOperationId: `release-operation-${index}`,
    requestedByAccountId: `activity-person-${index}`,
    requestedAtMs: timestampAt(index),
    startedAtMs: timestampAt(index) + 1,
    settledAtMs: timestampAt(index) + 2,
  }));
  const claude = buildBackendTargetKeyV2({ kind: 'backend', backendId: 'claude' });
  const codex = buildBackendTargetKeyV2({ kind: 'backend', backendId: 'codex' });
  let targetVisits = 0;
  const makeActor = (id: string, agentTargetKey = claude) => ({
    ...createSessionListRenderableSessionFixture({ id, agentTargetKey }),
    get agentTargetKey() { targetVisits++; return agentTargetKey; },
  });
  const actorRows = Object.fromEntries(rows.map((_, index) => {
    const id = `activity-actor-${index}`;
    return [id, makeActor(id)];
  }));
  storage.setState({ sessionListRowsByServerId: { [serverId]: actorRows } });
  const actorDemand = () => getVisibleSessionListSurfaces().filter(({ sessionId }) => sessionId.startsWith('activity-actor-'));
  const timestamps = new Set(rows.map(row => row.requestedAtMs));
  const namesVectors: string[][] = [];
  homes.answer(serverId, '/v1/deployments/environments', {
    select: (_input, request) => {
      const ids = new URL(request.url).searchParams.getAll('environmentIds');
      if (ids.length > 0) namesVectors.push(ids);
      const wanted = new Set(ids);
      return { body: { ok: true, items: ids.length === 0 ? environments : environments.filter(row => wanted.has(row.id)),
        nextCursor: null, coverage: 'complete' } };
    },
  });
  const avatarUrl = 'https://fleet-activity-paged.test/person-1.png';
  const person = (id: string, name = id.replace('activity-person-', 'Activity person ')) => ({
    id, name, firstName: '', lastName: null, username: '',
    avatar: id === 'activity-person-1' ? { path: '/person-1.png', url: avatarUrl } : null,
    bio: null, status: 'none' as const, publicKey: null, badges: [],
  });
  const profileVectors: string[][] = [];
  homes.answer(serverId, 'POST /v1/user/profiles', {
    select: (input) => {
      const ids = (input as { ids: string[] }).ids;
      profileVectors.push(ids);
      return { body: { users: ids.map(id => person(id)) } };
    },
  });
  let pageReads = 0;
  homes.answer(serverId, `POST ${DEPLOYMENT_RECEIPTS_READ_BATCH_HTTP_PATH_V1}`, {
    select: input => {
      const { limitPerEnvironment = 30, requestedAtToMs, actorAccountId } = DeploymentReceiptReadBatchInputV1Schema.parse(input);
      const eligible = rows.filter(row => (requestedAtToMs === undefined || row.requestedAtMs < requestedAtToMs)
        && (actorAccountId === undefined || row.requestedByAccountId === actorAccountId));
      pageReads++;
      const advancing = eligible.slice(0, limitPerEnvironment + 1);
      return { body: { ok: true, results: advancing.map(row => ({ environmentId: row.environmentId,
        items: [row], nextCursor: null })) } };
    },
  });
  const dates = await import('@/utils/datetime/cachedIntlFormatters');
  const formats = vi.spyOn(dates, 'formatWithCachedDateTimeFormatter');
  const scrollTo = vi.fn();
  let offset = 0;
  const rect = (height: number) => ({ getBoundingClientRect: () => ({ top: -offset, left: 0, width, height }) });
  // The renderer owns the row content. Give the web focus bridge a DOM host for its platform events.
  const timeline = document.createElement('div');
  timeline.getBoundingClientRect = () => new DOMRect(0, -offset, width, 18_480);
  const focusedRow = document.createElement('div');
  focusedRow.dataset.collectionRow = 'receipt:release-1';
  const focusLink = document.createElement('a');
  focusLink.href = '#release-1';
  focusedRow.append(focusLink);
  timeline.append(focusedRow);
  const outside = document.createElement('button');
  document.body.append(timeline, outside);
  const addSetMember = Set.prototype.add;
  let closedWhoVisits = 0;
  const membership = vi.spyOn(Set.prototype, 'add').mockImplementation(function (this: Set<unknown>, value: unknown) {
    // The drawn actor rows legitimately read these three accounts.
    if (typeof value === 'string' && /^activity-person-(?![123]$)\d+$/.test(value)) closedWhoVisits++;
    return Reflect.apply(addSetMember, this, [value]);
  });
  const screen = await renderScreen(<PluginSurfaceFocusEligibilityProvider active><MachineFleetActivityView /></PluginSurfaceFocusEligibilityProvider>, {
    createNodeMock: element => {
      if (String(element.type) === 'ScrollView') return { getInnerViewNode: () => rect(22_000), scrollTo };
      if (element.props.testID === 'machines.activity.timeline') return timeline;
      return null;
    },
  });
  try {
    const older = 'machines.activity.older';
    const first = 'machines.activity.receipt.release-0';
    const reading = 'machines.activity.receipt.release-3';
    const reveal = 'machines.activity.receipt.release-210';
    await vi.waitFor(() => expect(Boolean(screen.findHostByTestId(first))).toBe(true), { timeout: 25_000 });
    const scroller = screen.findAll(node => String(node.type) === 'ScrollView' && typeof node.props.onScroll === 'function')[0]!;
    await act(async () => scroller.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width, height: 640 } } }));
    for (let page = 2; page <= 10; page++) {
      await act(async () => screen.pressByTestId(older));
      await vi.waitFor(() => expect(pageReads).toBe(page));
      await vi.waitFor(() => expect(screen.findHostByTestId(older)?.props.accessibilityState?.busy).not.toBe(true));
    }
    const mounted = () => screen.findAll(node => typeof node.type === 'string'
      && typeof node.props.testID === 'string' && node.props.testID.startsWith('machines.activity.receipt.release-'));
    expect.soft(pageReads).toBe(10);
    await vi.waitFor(() => expect(screen.getTextContent()).toContain('Activity person 1'));
    await vi.waitFor(() => expect(screen.getTextContent()).toContain('History target 4'));
    expect.soft(profileVectors.flat(), 'closed Who reads drawn people and the on-behalf person').toEqual([
      'activity-person-1', 'activity-person-2', 'activity-person-3',
    ]);
    await vi.waitFor(() => expect(screen.getTextContent()).toContain('Activity person 3'));
    const rowRenders = () => formats.mock.calls.flatMap(([value]) =>
      typeof value === 'number' && timestamps.has(value) ? [value] : []);
    formats.mockClear();
    await act(async () => storage.setState({ users: { 'activity-person-1': person('activity-person-1', 'Renamed activity person') } }));
    expect.soft(screen.getTextContent()).toContain('Renamed activity person');
    expect.soft(screen.getTextContent()).toContain('Activity person 2');
    expect.soft(rowRenders(), 'renaming one person prepares only their receipt body').toEqual([timestampAt(1)]);
    formats.mockClear();
    await act(async () => storage.setState(state => ({ users: { ...state.users,
      'activity-person-2': person('activity-person-2', 'Shared actor renamed'),
    } })));
    expect.soft(rowRenders(), 'a shared actor prepares both of their receipt bodies').toEqual([timestampAt(2), timestampAt(4)]);
    expect.soft(screen.getTextContent().split('Shared actor renamed')).toHaveLength(3);
    formats.mockClear();
    await act(async () => storage.setState(state => ({ users: { ...state.users, 'activity-person-2': null } })));
    expect.soft(rowRenders(), 'withdrawal prepares only the two affected receipt bodies').toEqual([timestampAt(2), timestampAt(4)]);
    expect.soft(screen.getTextContent()).not.toContain('Shared actor renamed');
    expect.soft(screen.getTextContent()).toContain('Activity person 3');
    await act(async () => storage.setState(state => ({ users: { ...state.users,
      'activity-person-2': person('activity-person-2'),
    } })));

    await vi.waitFor(() => expect(screen.getTextContent()).toContain('History target 0'));
    expect.soft(Math.max(...namesVectors.map(ids => ids.length)), 'largest names vector after 300 receipts').toBeLessThan(35);
    const actorsAfterTen = actorDemand().length;
    expect.soft(actorsAfterTen, 'display demand after 300 distinct actors').toBeLessThan(35);
    targetVisits = 0;
    await act(async () => storage.setState({ sessionListRowsByServerId: {
      [serverId]: { ...actorRows, unrelated: createSessionListRenderableSessionFixture({ id: 'unrelated' }) },
    } }));
    const unrelatedTargets = targetVisits;
    expect.soft(unrelatedTargets, 'target visits after an unrelated Session row changes').toBe(0);
    await act(async () => storage.setState({ sessionListRowsByServerId: {
      [serverId]: { ...actorRows, 'activity-actor-0': makeActor('activity-actor-0', codex) },
    } }));
    expect.soft(screen.getTextContent().includes('Codex'), 'visible actor rename').toBe(true);
    const mountedAfterTen = mounted().length;
    expect.soft(mountedAfterTen, 'mounted row bodies after 300 receipts').toBeLessThan(35);
    expect.soft(activityReaders.active, 'at most two passive tab endpoints').toBeGreaterThanOrEqual(mounted().length - 2);
    expect.soft(activityReaders.active, 'offscreen rows have no name readers').toBeLessThan(35);
    expect(Boolean(screen.findHostByTestId(reveal))).toBe(false);
    const scroll = async (position: number) => await act(async () => {
      offset = position;
      scroller.props.onScroll({ nativeEvent: { contentOffset: { x: 0, y: offset } } });
    });
    await scroll(56 * 3);
    scrollTo.mockClear();
    expect(screen.findHostByTestId(reading)).not.toBeNull();
    await vi.waitFor(() => expect(screen.getTextContent()).toContain('History target 3'));
    await act(async () => reactNativeWebAppState.emit('background'));
    await act(async () => reactNativeWebAppState.emit('active'));
    expect.soft(pageReads, 'returning with Older available issues no head read').toBe(10);
    expect(screen.findHostByTestId(older)).not.toBeNull();
    const vectorsBeforeOlder = namesVectors.length;
    formats.mockClear();
    await act(async () => screen.pressByTestId(older));
    await vi.waitFor(() => expect(screen.findHostByTestId(older)).toBeNull());
    expect.soft(pageReads).toBe(11);
    const growthOnOlder = namesVectors.slice(vectorsBeforeOlder).map(ids => ids.length);
    expect.soft(growthOnOlder, 'Older adds no title query when the drawn keys hold').toEqual([]);
    const preparations = formats.mock.calls.filter(([value]) => typeof value === 'number' && timestamps.has(value)).length;
    expect.soft(preparations, 'row preparations on Older').toBeLessThan(35);
    console.info('Activity viewport cost', { width, mountedAfterTen, mountedAfterOlder: mounted().length,
      activeNameReaders: activityReaders.active, preparations, actorsAfterTen, unrelatedTargets, nameVectorSizes: namesVectors.map(ids => ids.length), growthOnOlder });
    expect(scrollTo).not.toHaveBeenCalled();
    expect(screen.findHostByTestId(reading)).not.toBeNull();
    await scroll(210 * 56);
    await vi.waitFor(() => expect(screen.findHostByTestId(reveal)).not.toBeNull());
    expect.soft(Boolean(screen.findHostByTestId(first)), 'passive first tab endpoint remains mounted').toBe(true);
    expect.soft(actorDemand().some(({ sessionId }) => sessionId === 'activity-actor-0'), 'passive endpoints do not demand actors').toBe(false);
    expect(actorDemand().some(({ sessionId }) => sessionId === 'activity-actor-210')).toBe(true);
    await vi.waitFor(() => expect(screen.getTextContent()).toContain('Claude'));
    await vi.waitFor(() => expect(screen.getTextContent()).toContain('History target 210'));
    await act(async () => reactNativeWebAppState.emit('background'));
    await act(async () => reactNativeWebAppState.emit('active'));
    expect.soft(pageReads, 'returning to settled history issues no head read').toBe(11);
    expect.soft(screen.findHostByTestId(reveal), 'returning keeps the settled interior row').not.toBeNull();
    expect.soft(scrollTo).not.toHaveBeenCalled();
    expect.soft(namesVectors.at(-1)?.length, 'drawn title vector after scrolling').toBeLessThan(40);
    await act(async () => screen.pressByTestId(reveal));
    const environment = environments[210]!;
    expect(push).toHaveBeenLastCalledWith({
      pathname: '/deployments/[projectSourceId]',
      params: {
        serverId: environment.serverId, projectSourceId: environment.projectSourceId,
        deploymentEnvironment: environment.id, deployment: 'release-210',
      },
    });
    const beforeReturn = namesVectors.length;
    await scroll(56 * 3);
    await vi.waitFor(() => expect(screen.getTextContent()).toContain('History target 3'));
    expect.soft(namesVectors.length, 're-admit the current selection on return').toBe(beforeReturn + 1);
    expect.soft(namesVectors.at(-1), 'return asks only for the same drawn keys').toEqual(namesVectors[vectorsBeforeOlder - 1]);
    const titleHeaderBatches = homes.requests.flatMap(({ path, input }) =>
      path === '/v1/artifacts/read' && input && typeof input === 'object'
        && 'projection' in input && input.projection === 'headers'
        && 'artifactIds' in input && Array.isArray(input.artifactIds)
        ? [input.artifactIds.filter((id: unknown) => typeof id === 'string' && id.startsWith('activity-environment-header-')).length] : []);
    expect.soft(Math.max(...titleHeaderBatches), 'Environment title header batches').toBeLessThan(40);
    expect.soft(titleHeaderBatches.slice(0, -1).reduce((total, count) => total + count, 0), 'overlapping admitted title headers are opened once')
      .toBe(new Set(namesVectors.slice(0, -1).flat()).size);
    console.info('Activity title header batches', { width, titleHeaderBatches });
    const namedReceipt = 'machines.activity.receipt.release-1';
    const hasAvatar = () => screen.findAll(node => typeof node.type === 'string' && node.props.source?.uri === avatarUrl).length > 0;
    expect.soft(hasAvatar()).toBe(true);
    await act(async () => focusLink.focus());
    const beforeFocusWheel = namesVectors.length;
    await scroll(56 * 200);
    await vi.waitFor(() => expect(screen.getTextContent()).toContain('History target 200'));
    expect(document.activeElement).toBe(focusLink);
    expect.soft(screen.getTextContent()).toContain('Renamed activity person');
    expect.soft(screen.getTextContent()).toContain('History target 1');
    expect.soft(hasAvatar()).toBe(true);
    const focusedIds = namesVectors.slice(beforeFocusWheel).at(-1) ?? [];
    expect.soft(focusedIds.filter(id => id === 'activity-environment-1')).toHaveLength(1);
    expect.soft(focusedIds).not.toContain('activity-environment-0');
    expect.soft(focusedIds).not.toContain('activity-environment-329');
    expect.soft(focusedIds.length).toBeLessThan(40);
    await act(async () => screen.pressByTestId(namedReceipt));
    expect(push).toHaveBeenLastCalledWith(expect.objectContaining({
      params: expect.objectContaining({ deployment: 'release-1', deploymentEnvironment: environments[1]!.id }),
    }));
    await scroll(56 * 3);
    await vi.waitFor(() => expect(screen.getTextContent()).toContain('History target 3'));
    expect(document.activeElement).toBe(focusLink);
    expect(hasAvatar()).toBe(true);
    await act(async () => outside.focus());
    await scroll(210 * 56);
    await vi.waitFor(() => expect(screen.getTextContent()).toContain('History target 210'));
    const visibleEnvironment = environments[210]!;
    const sendEnvironmentWake = async (environment: typeof visibleEnvironment) => {
      await act(async () => publishHomeAccountChange(serverId, [buildDeploymentAccountChangeV1({
        projectSourceId: environment.projectSourceId, environmentId: environment.id, revision: environment.revision,
      }).entityId], { changeKinds: ['account'] }));
      await flushHookEffects({ cycles: 20 });
    };
    const titleHeaderReads = () => homes.requests.filter(({ path, input }) => path === '/v1/artifacts/read'
      && input && typeof input === 'object' && 'projection' in input && input.projection === 'headers'
      && 'artifactIds' in input && Array.isArray(input.artifactIds)
      && input.artifactIds.includes(visibleEnvironment.contentArtifactId)).length;
    const visibleIds = namesVectors.at(-1);
    const beforeWake = namesVectors.length;
    const beforeHeaders = titleHeaderReads();
    await sendEnvironmentWake(environments[0]!);
    expect.soft(namesVectors.length, 'an unrelated Environment wake does not re-read drawn titles').toBe(beforeWake);
    await act(async () => reactNativeWebAppState.emit('background'));
    const renameAccount = await captureLazyActionAccountContext(serverId);
    try {
      const saved = await renameAccount.updateArtifactDocument({
        artifactId: visibleEnvironment.contentArtifactId,
        expectedRevision: { headerVersion: visibleEnvironment.contentHeaderVersion, bodyVersion: visibleEnvironment.contentBodyVersion },
        header: { kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: 'Renamed drawn Environment' }, body: '{}',
      });
      if (!saved.ok) throw new Error(saved.errorCode);
      environments[210] = { ...visibleEnvironment, revision: visibleEnvironment.revision + 1,
        contentHeaderVersion: saved.revision.headerVersion, contentBodyVersion: saved.revision.bodyVersion };
    } finally { renameAccount.dispose(); }
    await sendEnvironmentWake(environments[210]!);
    expect.soft(namesVectors.slice(beforeWake), 'the hidden host admits no title list').toEqual([]);
    expect.soft(titleHeaderReads(), 'the hidden host opens no renamed title headers').toBe(beforeHeaders);
    expect.soft(screen.getTextContent()).toContain('History target 210');
    await act(async () => reactNativeWebAppState.emit('active'));
    await vi.waitFor(() => expect(screen.getTextContent()).toContain('Renamed drawn Environment'));
    expect.soft(namesVectors.slice(beforeWake), 'one exact title refresh on return').toEqual([visibleIds]);
    expect.soft(titleHeaderReads()).toBe(beforeHeaders + 1);
    membership.mockRestore();
    expect.soft(closedWhoVisits, 'offscreen requester membership visits while Who is closed').toBe(0);
    const who = 'machines.activity.filter.who';
    await act(async () => screen.pressByTestId(who));
    await vi.waitFor(() => expect(screen.getTextContent()).toContain('Activity person 300'));
    const readPeople = profileVectors.flat();
    expect.soft(readPeople).toHaveLength(330);
    expect.soft(new Set(readPeople).size).toBe(330);
    expect.soft(profileVectors).toHaveLength(2);
    await act(async () => screen.pressByTestId(`${who}:activity-person-2`));
    await vi.waitFor(() => expect(screen.findHostByTestId(who)?.props.accessibilityLabel).toContain('Activity person 2'));
    expect.soft(profileVectors).toHaveLength(2);
    console.info('Activity viewport and Who demand', { width, focusedIds: focusedIds.length, closedWhoVisits,
      profileVectorSizes: profileVectors.map(ids => ids.length) });

  } finally {
    await act(async () => reactNativeWebAppState.emit('active'));
    await screen.unmount();
    membership.mockRestore();
    timeline.remove();
    outside.remove();
    formats.mockRestore();
  }
}, 45_000);

it.each([390, 860])('pauses actor display work and offers the exact failed page again at %i px', async (width) => {
  await loadSyncSingletonForTests();
  await act(async () => reactNativeWebAppState.emit('active'));
  const accountId = 'r44-activity-owner';
  const serverId = await homes.addHome({ name: 'Activity retry', serverUrl: 'https://activity-retry.test',
    serverIdentityId: 'srv_activity_retry', accountId, currentAccount: true, accountEncryptionMode: 'plain' });
  const scope = { serverId, accountId };
  publishAppliedActiveServerSnapshot(getActiveServerSnapshot(), true);
  storage.getState().activateProfileScope(scope);
  await publishMachineInventoryForTest(scope, [createMachineFixture({ id: 'release-machine', active: true, activeAt: Date.now(),
    metadata: createMachineMetadataFixture({ displayName: 'Release Machine' }) })]);
  machineRpc.mockRejectedValue(new Error('machine_rpc_unavailable'));
  await homes.setActionPolicy(serverId, 'machines.activity.list', 'ui', 'allowed');

  const automationId = 'paused-activity-automation';
  const runId = 'paused-activity-run';
  const title = 'Fallback label after return';
  homes.answer(serverId, '/v1/account/encryption/currentness', { body: createPlainAccountEncryptionCurrentnessFixture() });
  const runReply = { runs: [], acceptedEnvelopesByRunId: {}, keyCensusByRunId: {} };
  const releaseRun = createDeferred<void>();
  const runRoute = '/v3/automations/runs/workflow-storage';
  homes.answer(serverId, `POST ${runRoute}`, { select: async () => { await releaseRun.promise; return { body: runReply }; } });
  const definitionRoute = '/v3/automations/query';
  homes.answer(serverId, `POST ${definitionRoute}`, { body: { automations: [{
    id: automationId, name: 'Automation', description: null, enabled: true,
    targetType: null, existingSessionId: null, templateVersion: 1, lastRunAt: null,
    createdAt: 1, updatedAt: 1, assignments: [], triggers: [],
    executionRecipe: { v: 1, templateVersion: 1, triggerEvidence: null,
      template: { t: 'plain', v: { v: 1, prompt: '', actionInput: { kind: 'literal', value: {} },
        display: { name: title, description: null } } },
      target: { kind: 'contributedAction', action: { pluginId: 'com.example.deploy', localId: 'publish' } },
    },
  }], nextCursor: null } });

  const environments = Array.from({ length: 31 }, (_, index) => createDeploymentEnvironmentHeaderV1({
    serverId: 'srv_activity_retry', id: `retry-environment-${index}`, contentArtifactId: `retry-environment-header-${index}`,
  }));
  const receipt = createDeploymentReceiptDetailV1();
  const now = Date.now();
  const rows = environments.map((environment, index) => createDeploymentReceiptHeaderV1({
    ...receipt.deployment, id: `retry-receipt-${index}`, environmentId: environment.id,
    contentArtifactId: `retry-artifact-${index}`, requestKey: `retry-key-${index}`, actionOperationId: `retry-operation-${index}`,
    requestedAtMs: now - index * 1000, startedAtMs: now - index * 1000 + 1, settledAtMs: now - index * 1000 + 2,
  }));
  const account = await captureLazyActionAccountContext(serverId);
  try {
    for (const environment of environments) await account.createArtifactDocument({ artifactId: environment.contentArtifactId,
      header: { kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: 'Retry target' }, body: '{}' });
    for (const [index, row] of rows.entries()) {
      if (!row.contentArtifactId) throw new Error('Retry receipt fixture requires a content Artifact');
      await account.createArtifactDocument({ artifactId: row.contentArtifactId,
        header: { kind: DEPLOYMENT_RECEIPT_ARTIFACT_KIND_V1, title: 'Retry release', steps: receipt.content.steps },
        body: JSON.stringify({ ...receipt.content, actor: index === 0 ? { actorKind: 'workflow', runId, automationId } : undefined }) });
    }
  } finally { account.dispose(); }
  homes.answer(serverId, '/v1/deployments/environments', { body: { ok: true, items: environments, nextCursor: null } });
  const cutoffs: Array<number | undefined> = [];
  const releasePage = createDeferred<void>();
  const releaseRetry = createDeferred<void>();
  const releaseEmptyRetry = createDeferred<void>();
  const retrySignals: Array<AbortSignal | null | undefined> = [];
  let holdRetry = false;
  let noReceipts = false;
  let holdEmptyRetry = false;
  homes.answer(serverId, `POST ${DEPLOYMENT_RECEIPTS_READ_BATCH_HTTP_PATH_V1}`, { select: async (input, request) => {
    const { requestedAtToMs } = DeploymentReceiptReadBatchInputV1Schema.parse(input);
    cutoffs.push(requestedAtToMs);
    await releasePage.promise;
    if (holdRetry && requestedAtToMs === undefined) {
      retrySignals.push(request.signal);
      await releaseRetry.promise;
    }
    if (holdEmptyRetry) await releaseEmptyRetry.promise;
    const remaining = noReceipts ? [] : rows.filter(row => requestedAtToMs === undefined || row.requestedAtMs < requestedAtToMs);
    return { body: { ok: true, results: remaining.map(row => ({ environmentId: row.environmentId, items: [row], nextCursor: null })) } };
  } });
  const rect = () => ({ getBoundingClientRect: () => new DOMRect(0, 0, width, 2_000) });
  const timeline = document.createElement('div');
  timeline.getBoundingClientRect = rect().getBoundingClientRect;
  const focusedRow = document.createElement('div');
  focusedRow.dataset.collectionRow = 'receipt:retry-receipt-0';
  const focusLink = document.createElement('a');
  focusLink.href = '#retry-receipt-0';
  focusedRow.append(focusLink);
  timeline.append(focusedRow);
  document.body.append(timeline);
  const screen = await renderScreen(<PluginSurfaceFocusEligibilityProvider active currentUiContextActive><MachineFleetActivityView /></PluginSurfaceFocusEligibilityProvider>,
    { createNodeMock: element => element.props.testID === 'machines.activity.timeline' ? timeline
      : String(element.type) === 'ScrollView' ? { getInnerViewNode: rect } : rect() });
  try {
    const older = 'machines.activity.older';
    const first = 'machines.activity.receipt.retry-receipt-0';
    const notice = 'machines.activity.pageFailure';
    const details = `${notice}-details-toggle`;
    const press = async (testID: string) => await act(async () => screen.pressByTestId(testID));
    const expectRefusal = async (label: string) => {
      await expect.soft(vi.waitFor(() => {
        expect(screen.findHostByTestId(details)).not.toBeNull();
      }), label).resolves.toBeUndefined();
      if (screen.findHostByTestId(details)) {
        await press(details);
        expect(screen.findHostByTestId(`${notice}-details-code`)?.props.children).toBe('action_disabled');
      }
    };
    const scroller = screen.findAll(node => String(node.type) === 'ScrollView' && typeof node.props.onScroll === 'function')[0]!;
    await act(async () => scroller.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width, height: 640 } } }));
    expect(screen.findHostByTestId('machines.activity.loading')).not.toBeNull();
    await act(async () => releasePage.resolve());
    await vi.waitFor(() => expect(homes.requestsFor(runRoute)).toHaveLength(1), { timeout: 10_000 });
    await act(async () => reactNativeWebAppState.emit('background'));
    await act(async () => releaseRun.resolve());
    expect.soft(homes.requestsFor(definitionRoute), 'hidden Run settlement starts no Automation work').toHaveLength(0);
    await act(async () => reactNativeWebAppState.emit('active'));
    await vi.waitFor(() => expect(screen.getTextContent()).toContain(title));
    expect(homes.requestsFor(runRoute)).toHaveLength(1);
    expect(homes.requestsFor(definitionRoute).map(request => request.input)).toEqual([expect.objectContaining({ automationIds: [automationId] })]);
    expect(cutoffs).toEqual([undefined]);
    const olderControl = screen.findHostByTestId(older);
    expect(olderControl).not.toBeNull();
    await homes.setActionPolicy(serverId, 'machines.activity.list', 'ui', 'off');
    await press(older);
    await expectRefusal('failed Older makes the scoped error available next to the retained history');
    expect(screen.findHostByTestId(older)).toBe(olderControl);
    expect(screen.findHostByTestId(first)).not.toBeNull();
    expect(cutoffs).toEqual([undefined]);
    await press(first);
    expect(push).toHaveBeenLastCalledWith(expect.objectContaining({ params: expect.objectContaining({ deployment: rows[0]!.id }) }));
    await homes.setActionPolicy(serverId, 'machines.activity.list', 'ui', 'allowed');
    await press(older);
    await vi.waitFor(() => expect(screen.findHostByTestId(older)).toBeNull());
    expect(cutoffs).toEqual([undefined, rows[29]!.requestedAtMs + 1]);
    expect(screen.findByTestId(notice)).toBeNull();

    await homes.setActionPolicy(serverId, 'machines.activity.list', 'ui', 'off');
    await press('machines.activity.partial-action');
    await expectRefusal('failed head Retry makes the scoped error available over settled history');
    expect(screen.findHostByTestId(first)).not.toBeNull();
    expect(screen.findHostByTestId(older)).toBeNull();
    await homes.setActionPolicy(serverId, 'machines.activity.list', 'ui', 'allowed');
    const retry = 'machines.activity.retry';
    const warning = 'machines.activity.partial-action';
    const receiptLink = screen.findHostByTestId(first);
    await act(async () => focusLink.focus());
    holdRetry = true;
    await press(retry);
    await vi.waitFor(() => expect(retrySignals).toHaveLength(1));
    const signal = retrySignals[0];
    expect.soft(screen.findHostByTestId(retry)?.props.accessibilityState?.busy, 'head Retry footer is busy').toBe(true);
    expect.soft(screen.findHostByTestId(warning)?.props.accessibilityState?.busy, 'partial-coverage Retry is busy').toBe(true);
    await press(retry);
    await flushHookEffects({ cycles: 20 });
    await press(warning);
    await flushHookEffects({ cycles: 20 });
    expect.soft(retrySignals, 'both controls share one head attempt').toHaveLength(1);
    expect.soft(signal?.aborted, 'a repeated Retry does not cancel the attempt').toBe(false);
    expect.soft(screen.findHostByTestId(first)).toBe(receiptLink);
    expect.soft(document.activeElement).toBe(focusLink);
    await act(async () => releaseRetry.resolve());
    await vi.waitFor(() => expect(screen.findHostByTestId(older)).not.toBeNull());
    expect(cutoffs).toEqual([undefined, rows[29]!.requestedAtMs + 1, undefined]);
    expect(screen.findByTestId(notice)).toBeNull();

    noReceipts = true;
    await press(warning);
    const emptyRetry = 'machines.activity.partialEmpty.retry';
    await vi.waitFor(() => expect(screen.findHostByTestId(emptyRetry)).not.toBeNull());
    expect.soft(screen.getTextContent(), 'the unread Machine is named').toContain('Release Machine');
    noReceipts = false;
    holdEmptyRetry = true;
    await press(emptyRetry);
    expect.soft(screen.findHostByTestId(emptyRetry)?.props.accessibilityState?.busy, 'empty partial coverage also reports the pending head').toBe(true);
    await act(async () => releaseEmptyRetry.resolve());
    await vi.waitFor(() => expect(screen.findHostByTestId(first)).not.toBeNull());
  } finally {
    releasePage.resolve();
    releaseRetry.resolve();
    releaseEmptyRetry.resolve();
    releaseRun.resolve();
    await act(async () => reactNativeWebAppState.emit('active'));
    await screen.unmount();
    timeline.remove();
  }
}, 35_000);

it('holds 400 Machine filter labels on a non-name receipt and offers current disambiguated choices', async () => {
  const serverId = await homes.addHome({
    name: 'Activity name projection',
    serverUrl: 'https://fleet-activity-names.test',
    serverIdentityId: 'srv_fleet_activity_names',
    accountId: 'account-owner',
    currentAccount: true,
    accountEncryptionMode: 'plain',
  });
  const scope = { serverId, accountId: 'account-owner' };
  const machines = Array.from({ length: 400 }, (_, index) => createMachineFixture({
    id: `fleet-${index}`,
    activeAt: Date.now(),
    metadataVersion: 1,
    metadata: createMachineMetadataFixture({
      displayName: index < 2 ? 'Build Box' : `Activity Fleet Member ${index}`,
      host: index === 0 ? 'alpha.local' : index === 1 ? 'beta.local' : `fleet-${index}.local`,
    }),
  }));
  publishAppliedActiveServerSnapshot(getActiveServerSnapshot(), true);
  storage.getState().activateProfileScope(scope);
  await publishMachineInventoryForTest(scope, machines);
  homes.answer(serverId, '/v1/deployments/environments', { body: { ok: true, items: [], nextCursor: null } });
  machineRpc.mockResolvedValue({ items: [], nextCursor: null });
  const trimName = String.prototype.trim;
  let coldNames = 0;
  const coldVisits = vi.spyOn(String.prototype, 'trim').mockImplementation(function (this: string) {
    if (this.startsWith('Activity Fleet Member ')) coldNames++;
    return trimName.call(this);
  });
  const screen = await renderScreen(
    <PluginSurfaceFocusEligibilityProvider active={true}>
      <MachineFleetActivityView />
    </PluginSurfaceFocusEligibilityProvider>,
  );
  coldVisits.mockRestore();
  try {
    const filter = 'machines.activity.filter.machine';
    expect(screen.findByTestId(filter)).toBeTruthy();
    expect.soft(coldNames, 'cold Machine names with filter closed on All').toBe(0);
    const updateMetadata = async (machine: (typeof machines)[number], metadata: ReturnType<typeof createMachineMetadataFixture>) => {
      await act(async () => storage.getState().applyMachines(
        [{ ...machine, metadataVersion: 2, metadata }], false,
        { sourceServerId: serverId, sourceAccountId: scope.accountId },
      ));
    };
    const trim = String.prototype.trim;
    const map = Array.prototype.map;
    let unchangedNames = 0;
    let choiceBuilds = 0;
    const visits = vi.spyOn(String.prototype, 'trim').mockImplementation(function (this: string) {
      if (this.startsWith('Activity Fleet Member ') && this !== 'Activity Fleet Member 399') unchangedNames++;
      return trim.call(this);
    });
    const builds = vi.spyOn(Array.prototype, 'map').mockImplementation(function (this: unknown[], callback, thisArg) {
      const result = map.call(this, callback, thisArg);
      if (result.length >= 400 && result.some((choice) => choice !== null && typeof choice === 'object'
        && 'id' in choice && choice.id === 'fleet-0' && 'label' in choice && typeof choice.label === 'string')) {
        choiceBuilds++;
      }
      return result;
    });
    try {
      const other = machines[399]!;
      await updateMetadata(other, { ...other.metadata!, homeDir: '/new-home-dir' });
    } finally {
      visits.mockRestore();
      builds.mockRestore();
    }
    expect(resolveServerScopedMachine(storage.getState(), serverId, 'fleet-399')?.metadata?.homeDir).toBe('/new-home-dir');
    expect.soft(unchangedNames, 'unchanged name sources on metadata receipt').toBe(0);
    expect.soft(choiceBuilds, 'Machine choice rebuilds with filter closed').toBe(0);

    const peer = machines[1]!;
    await updateMetadata(peer, { ...peer.metadata!, displayName: 'Renamed Builder' });
    await act(async () => screen.pressByTestId(filter));
    await vi.waitFor(() => expect(screen.findByTestId(`${filter}:fleet-0`)).toBeTruthy());
    await act(async () => screen.pressByTestId(`${filter}:fleet-0`));
    expect(screen.findHostByTestId(filter)?.props.accessibilityLabel).toMatch(/: Build Box$/);
  } finally {
    await screen.unmount();
  }
});

it('does not issue a duplicate GET /v1/deployments/environments when fleet activity has no deployment receipts', async () => {
  const serverId = await homes.addHome({
    name: 'Activity empty',
    serverUrl: 'https://fleet-activity-ph4a-empty.test',
    serverIdentityId: 'srv_fleet_activity_ph4a_empty',
    accountId: 'account-owner',
    currentAccount: true,
    accountEncryptionMode: 'plain',
  });
  const scope = { serverId, accountId: 'account-owner' };
  publishAppliedActiveServerSnapshot(getActiveServerSnapshot(), true);
  storage.getState().activateProfileScope(scope);
  const machine = createMachineFixture({ id: 'machine-1', active: true, activeAt: Date.now() });
  await publishMachineInventoryForTest(scope, [machine]);
  homes.answer(serverId, '/v1/deployments/environments', { body: { ok: true, items: [], nextCursor: null } });
  machineRpc.mockResolvedValue({ items: [], nextCursor: null });

  const screen = await renderScreen(
    <PluginSurfaceFocusEligibilityProvider active={true}>
      <MachineFleetActivityView />
    </PluginSurfaceFocusEligibilityProvider>,
  );
  try {
    await vi.waitFor(() => {
      expect(screen.findByTestId('machines.activity.loading')).toBeNull();
    });
    const envReads = homes.requests.filter(
      (request) => request.method === 'GET' && request.path.split('?')[0] === '/v1/deployments/environments',
    );
    expect(envReads).toHaveLength(1);
  } finally {
    await screen.unmount();
  }
});

it('loads deployment environment titles once a receipt row is present in fleet activity', async () => {
  const serverId = await homes.addHome({
    name: 'Activity receipt',
    serverUrl: 'https://fleet-activity-ph4a-receipt.test',
    serverIdentityId: 'srv_fleet_activity_ph4a_receipt',
    accountId: 'account-owner',
    currentAccount: true,
    accountEncryptionMode: 'plain',
  });
  const scope = { serverId, accountId: 'account-owner' };
  publishAppliedActiveServerSnapshot(getActiveServerSnapshot(), true);
  storage.getState().activateProfileScope(scope);
  const machine = createMachineFixture({ id: 'machine-2', active: true, activeAt: Date.now() });
  await publishMachineInventoryForTest(scope, [machine]);
  const detail = createDeploymentEnvironmentDetailV1({
    environment: createDeploymentEnvironmentHeaderV1({ serverId }),
  });
  const receipt = createDeploymentReceiptDetailV1();
  const account = await captureLazyActionAccountContext(serverId);
  try {
    await account.createArtifactDocument({
      artifactId: detail.environment.contentArtifactId,
      header: {
        kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1,
        title: 'Production Web',
      },
      body: JSON.stringify({ ...detail.content, name: 'Production Web' }),
    });
    await account.createArtifactDocument({
      artifactId: receipt.deployment.contentArtifactId,
      header: {
        kind: DEPLOYMENT_RECEIPT_ARTIFACT_KIND_V1,
        title: 'Deploy',
        steps: receipt.content.steps,
      },
      body: JSON.stringify(receipt.content),
    });
  } finally {
    account.dispose();
  }
  homes.answer(serverId, '/v1/deployments/environments', {
    body: { ok: true, items: [detail.environment], nextCursor: null },
  });
  homes.answer(serverId, `/v1/deployments/environments/${detail.environment.id}`, {
    body: { ok: true, environment: detail.environment, targetLinks: detail.targetLinks.map((item) => item.targetLink) },
  });
  homes.answer(serverId, `POST ${DEPLOYMENT_RECEIPTS_READ_BATCH_HTTP_PATH_V1}`, {
    body: { ok: true, results: [{ environmentId: detail.environment.id, items: [receipt.deployment], nextCursor: null }] },
  });
  machineRpc.mockResolvedValue({ items: [], nextCursor: null });

  const screen = await renderScreen(
    <PluginSurfaceFocusEligibilityProvider active={true}>
      <MachineFleetActivityView />
    </PluginSurfaceFocusEligibilityProvider>,
  );
  try {
    await vi.waitFor(() => {
      const envReads = homes.requests.filter(
        (request) => request.method === 'GET' && request.path.split('?')[0] === '/v1/deployments/environments',
      );
      expect(envReads).toHaveLength(2);
      expect(screen.findByTestId(`machines.activity.receipt.${receipt.deployment.id}`)).toBeTruthy();
    });
  } finally {
    await screen.unmount();
  }
});

it('stays O(1) on deployment receipt reads and artifacts/read across a 60-Environment fleet on mount', async () => {
  const serverId = await homes.addHome({
    name: 'Activity large fleet',
    serverUrl: 'https://fleet-activity-large-fleet.test',
    serverIdentityId: 'srv_fleet_activity_large_fleet',
    accountId: 'account-owner',
    currentAccount: true,
    accountEncryptionMode: 'plain',
  });
  const scope = { serverId, accountId: 'account-owner' };
  publishAppliedActiveServerSnapshot(getActiveServerSnapshot(), true);
  storage.getState().activateProfileScope(scope);
  const machines = Array.from({ length: 10 }, (_, index) =>
    createMachineFixture({ id: `fleet-machine-${index}`, active: index === 0, activeAt: index === 0 ? Date.now() : 1 }),
  );
  await publishMachineInventoryForTest(scope, machines);

  const envCount = 60;
  const deployedCount = 40;
  const details = Array.from({ length: envCount }, (_, index) =>
    createDeploymentEnvironmentDetailV1({
      environment: createDeploymentEnvironmentHeaderV1({
        id: `fleet-env-${index}`,
        serverId,
        projectSourceId: `fleet-src-${index}`,
        contentArtifactId: `fleet-env-art-${index}`,
      }),
    }),
  );
  const receipts = Array.from({ length: deployedCount }, (_, index) => {
    const base = createDeploymentReceiptDetailV1();
    const env = details[index]!.environment;
    const at = 1_700_000_000_000 + index * 2_000;
    return {
      ...base,
      deployment: {
        ...base.deployment,
        id: `fleet-dep-${index}`,
        environmentId: env.id,
        requestedAtMs: at,
        startedAtMs: at + 1,
        settledAtMs: at + 2,
        actionOperationId: `fleet-op-${index}`,
        contentArtifactId: `fleet-dep-art-${index}`,
      },
    };
  });
  // Add an older historical deployment on the newest Environment to verify multi-deployment history is preserved.
  const newestEnv = details[deployedCount - 1]!.environment;
  const newestAt = receipts[deployedCount - 1]!.deployment.requestedAtMs;
  const historicalBase = createDeploymentReceiptDetailV1();
  const historicalReceipt = {
    ...historicalBase,
    deployment: {
      ...historicalBase.deployment,
      id: `fleet-dep-${deployedCount - 1}-older`,
      environmentId: newestEnv.id,
      requestedAtMs: newestAt - 500,
      startedAtMs: newestAt - 499,
      settledAtMs: newestAt - 498,
      actionOperationId: `fleet-op-${deployedCount - 1}-older`,
      contentArtifactId: `fleet-dep-art-${deployedCount - 1}-older`,
    },
  };
  const allReceipts = [...receipts, historicalReceipt];

  const account = await captureLazyActionAccountContext(serverId);
  try {
    for (let index = 0; index < envCount; index++) {
      const detail = details[index]!;
      await account.createArtifactDocument({
        artifactId: detail.environment.contentArtifactId,
        header: {
          kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1,
          title: `Service ${index}`,
        },
        body: JSON.stringify({ ...detail.content, name: `Service ${index}` }),
      });
    }
    for (let index = 0; index < allReceipts.length; index++) {
      const receipt = allReceipts[index]!;
      await account.createArtifactDocument({
        artifactId: receipt.deployment.contentArtifactId!,
        header: {
          kind: DEPLOYMENT_RECEIPT_ARTIFACT_KIND_V1,
          title: `Deploy ${index}`,
          steps: receipt.content.steps,
        },
        body: JSON.stringify(receipt.content),
      });
    }
  } finally {
    account.dispose();
  }

  homes.answer(serverId, '/v1/deployments/environments', {
    select: (_input, request) => {
      const url = new URL(request.url);
      const requestedIds = url.searchParams.getAll('environmentIds');
      if (requestedIds.length > 0) {
        const wanted = new Set(requestedIds);
        return {
          body: {
            ok: true,
            items: details.map((d) => d.environment).filter((env) => wanted.has(env.id)),
            nextCursor: null,
          },
        };
      }
      return {
        body: {
          ok: true,
          items: details.map((d) => d.environment),
          currentDeployments: receipts.map((r) => r.deployment),
          nextCursor: null,
        },
      };
    },
  });
  homes.answer(serverId, '/v1/deployments/environments/deployments/read-batch', {
    select: (input) => {
      const body = (input ?? {}) as { environmentIds?: readonly string[] };
      const requestedIds = body.environmentIds ?? [];
      return {
        body: {
          ok: true,
          results: requestedIds.map((environmentId) => {
            const items = allReceipts
              .map((r) => r.deployment)
              .filter((d) => d.environmentId === environmentId)
              .sort((a, b) => b.requestedAtMs - a.requestedAtMs);
            return { environmentId, items, nextCursor: null };
          }),
        },
      };
    },
  });
  for (let index = 0; index < envCount; index++) {
    const env = details[index]!.environment;
    const receipt = receipts[index];
    homes.answer(serverId, `/v1/deployments/environments/${env.id}/deployments`, {
      body: { ok: true, items: receipt ? [receipt.deployment] : [], nextCursor: null },
    });
  }
  machineRpc.mockResolvedValue({ items: [], nextCursor: null });
  // Reset recorded requests after fixture setup so we only measure screen mount traffic.
  homes.requests.length = 0;

  const screen = await renderScreen(
    <PluginSurfaceFocusEligibilityProvider active={true}>
      <MachineFleetActivityView />
    </PluginSurfaceFocusEligibilityProvider>,
  );
  try {
    const newestReceipt = receipts[deployedCount - 1]!;
    await vi.waitFor(() => {
      expect(screen.findByTestId(`machines.activity.receipt.${newestReceipt.deployment.id}`)).toBeTruthy();
      expect(screen.findByTestId(`machines.activity.receipt.${historicalReceipt.deployment.id}`)).toBeTruthy();
      expect(screen.findByTestId('machines.activity.older')).toBeTruthy();
      // Wait for the scoped visible-row Environment title read to complete as well.
      const envReads = homes.requests.filter(
        (request) => request.method === 'GET' && request.path.split('?')[0] === '/v1/deployments/environments',
      );
      expect(envReads).toHaveLength(2);
    });

    const batchDeploymentReads = homes.requests.filter(
      (request) =>
        request.method === 'POST' &&
        request.path.split('?')[0] === '/v1/deployments/environments/deployments/read-batch',
    );
    const perEnvDeploymentReads = homes.requests.filter(
      (request) =>
        request.method === 'GET' &&
        /^\/v1\/deployments\/environments\/[^/]+\/deployments$/.test(request.path.split('?')[0] ?? ''),
    );
    const artifactReads = homes.requests.filter(
      (request) => request.path.split('?')[0] === '/v1/artifacts/read',
    );
    const titleEnvRead = homes.requests
      .filter((request) => request.method === 'GET' && request.path.split('?')[0] === '/v1/deployments/environments')
      .at(1);
    const titleEnvIds = titleEnvRead
      ? new URL(titleEnvRead.path, 'https://fleet-activity-large-fleet.test').searchParams.getAll('environmentIds')
      : [];

    // 1 batched history request and zero per-Environment /deployments fan-out across the 60-Environment fleet!
    expect(batchDeploymentReads).toHaveLength(1);
    expect(perEnvDeploymentReads).toHaveLength(0);
    // Bounded O(1) batched artifact reads: 1 for <=30 visible receipts + 1 header-only read for visible Environment titles.
    expect(artifactReads.length).toBeLessThanOrEqual(2);
    const drawnReceiptIds = new Set(screen.findAll(node => typeof node.type === 'string'
      && typeof node.props.testID === 'string' && node.props.testID.startsWith('machines.activity.receipt.'))
      .map(node => String(node.props.testID).slice('machines.activity.receipt.'.length)));
    const drawnEnvironmentIds = new Set(allReceipts.filter(row => drawnReceiptIds.has(row.deployment.id))
      .map(row => row.deployment.environmentId));
    expect(titleEnvIds).toContain(newestEnv.id);
    expect(titleEnvIds.length).toBeLessThan(29);
    expect(titleEnvIds.every(id => drawnEnvironmentIds.has(id))).toBe(true);
    expect(drawnEnvironmentIds.size - titleEnvIds.length).toBeLessThanOrEqual(2);
  } finally {
    await screen.unmount();
  }
});
