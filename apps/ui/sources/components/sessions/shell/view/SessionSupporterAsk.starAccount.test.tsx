import * as React from 'react';
import { MMKV } from 'react-native-mmkv';
import { act } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import {
  GITHUB_STAR_ACTION_ID_V1,
  GITHUB_STAR_STATUS_ACTION_ID_V1,
  type GithubStarResultV1,
  type GithubStarStatusResultV1,
} from '@happier-dev/protocol/plans/githubStarV1';

import {
  createSessionFixture,
  renderScreen,
  standardCleanup,
} from '@/dev/testkit';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { answerExternalActionAccountForHome } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { createProviderSettingsAccountHarness } from '@/dev/testkit/harness/providerSettingsHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';

// The Home and Machine HTTP boundaries install before the component's runtime graph loads.
await loadSyncSingletonForTests();
const account = createProviderSettingsAccountHarness();
const { t } = await import('@/text');
const { getStorage } = await import('@/sync/domains/state/storageStore');
const { getPersistenceStorage } = await import('@/sync/domains/state/persistenceStorage');
const { createConstantSessionSurfacePresenceSignal } =
  await import('../sessionSurfacePresence');
const { publishSessionSupporterAskSignal } =
  await import('@/sync/domains/session/realtime/sessionSupporterAskSignal');
const { SessionSupporterAsk } = await import('./SessionSupporterAsk');

type Source = Extract<
  GithubStarStatusResultV1,
  { status: 'unstarred' }
>['source'];
const label = (source: Source, login: string) =>
  t(
    source === 'gh'
      ? 'supporterAsk.starringAs'
      : 'supporterAsk.starringAsConnected',
    { login },
  );
const machineId = 'star-machine';

afterEach(async () => {
  await standardCleanup();
  await account.reset();
});

function textOf(
  screen: Awaited<ReturnType<typeof renderScreen>>,
  testID: string,
): string | null {
  const node = screen.root.findAll(
    (candidate) => candidate.props.testID === testID,
  )[0];
  if (!node) return null;
  const parts: string[] = [];
  const walk = (value: unknown): void => {
    if (typeof value === 'string' || typeof value === 'number')
      parts.push(String(value));
    else if (Array.isArray(value)) value.forEach(walk);
    else if (value && typeof value === 'object' && 'children' in value)
      walk((value as { children: unknown }).children);
  };
  walk(
    node
      .findAll((candidate) => typeof candidate.type === 'string')
      .map((host) => host.children),
  );
  return parts.join(' ');
}

/**
 * Real component, Action front door and own-Machine HTTP transport; the Home's admission and the
 * Machine's GitHub plugin answers are the only fixtures (genuine network boundaries).
 */
async function showStarAsk(
  accountId: string,
  status: GithubStarStatusResultV1,
  star: GithubStarResultV1 | (() => Promise<GithubStarResultV1>),
  options: Readonly<{ expectCard?: boolean }> = {},
) {
  const serverIdentityId = `srv_${accountId}`;
  const home = await account.restore({
    accountId,
    currentAccount: true,
    serverIdentityId,
    features: createRootLayoutFeaturesResponse({
      features: {
        supporter: { enabled: true },
        providers: {
          enabled: true,
          localDiscovery: { enabled: true },
          localModelManagement: { enabled: true },
        },
      },
      capabilities: { serverIdentity: { serverIdentityId } },
    }),
  });
  account.home.answer(home.serverId, '/v1/account/asks', {
    body: { due: 'star' },
  });
  const machineCalls: { actionId: string; input: unknown }[] = [];
  for (const [actionId, reply] of [
    [GITHUB_STAR_STATUS_ACTION_ID_V1, status],
    [GITHUB_STAR_ACTION_ID_V1, star],
  ] as const) {
    await answerExternalActionAccountForHome(account.home, home.serverId, {
      machineId,
      actionId,
      tokenEpoch: 0,
      requesterInvocation: 'optional',
      execute: async (input) => {
        machineCalls.push({ actionId, input });
        return typeof reply === 'function' ? reply() : reply;
      },
    });
  }
  // The public star count is a third-party read; only it leaves the Home boundary.
  const runtimeFetch = globalThis.fetch;
  vi.stubGlobal(
    'fetch',
    async (input: RequestInfo | URL, init?: RequestInit) =>
      String(input instanceof Request ? input.url : input).startsWith(
        'https://stats.happier.dev/',
      )
        ? Response.json({ stars: 2304 })
        : runtimeFetch(input, init),
  );
  await vi.waitFor(
    () => expect(getStorage().getState().isDataReady).toBe(true),
    { timeout: 30_000 },
  );
  const sessionId = `${accountId}-session`;
  getStorage()
    .getState()
    .applySessions([
      createSessionFixture({
        id: sessionId,
        serverId: home.serverId,
        metadata: { machineId, path: '/repo', host: 'Star host' },
      }),
    ]);
  const presence = createConstantSessionSurfacePresenceSignal({
    focused: true,
    visible: true,
    routeAnchor: true,
    paneUrlSyncRouteActive: true,
    presented: true,
  });
  const screen = await renderScreen(
    <SessionSupporterAsk
      sessionId={sessionId}
      serverId={home.serverId}
      presence={presence}
    />,
  );
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'],
  });
  await act(async () => {
    publishSessionSupporterAskSignal(home.serverId, sessionId, 'task_complete');
    await vi.advanceTimersByTimeAsync(30_000);
  });
  if (options.expectCard !== false) {
    await vi.waitFor(
      () =>
        expect(textOf(screen, 'session-supporter-ask-account')).not.toBeNull(),
      { timeout: 30_000 },
    );
  }
  return { screen, machineCalls, home };
}

it.each([
  ['github', 'gh'],
  ['gh', 'github'],
] as const)(
  'names the %s account the Machine reports, then the %s account it changed to',
  async (initial, changed) => {
    expect(label('gh', 'ada')).not.toBe(label('github', 'ada'));
    const { screen, machineCalls } = await showStarAsk(
      `star-${initial}`,
      { status: 'unstarred', login: 'ada', source: initial },
      { status: 'account_changed', login: 'grace', source: changed },
    );
    expect(textOf(screen, 'session-supporter-ask-account')).toBe(
      label(initial, 'ada'),
    );

    await act(async () => {
      screen.pressByTestId('session-supporter-ask-star');
    });
    await vi.waitFor(
      () =>
        expect(textOf(screen, 'session-supporter-ask-account')).toBe(
          label(changed, 'grace'),
        ),
      { timeout: 30_000 },
    );
    expect(machineCalls.map((call) => call.actionId)).toEqual([
      GITHUB_STAR_STATUS_ACTION_ID_V1,
      GITHUB_STAR_ACTION_ID_V1,
    ]);
    expect(machineCalls[1]?.input).toMatchObject({ expectedLogin: 'ada' });
  },
);

it('stays dismissed when the star answer arrives after the person closed the card', async () => {
  let answer!: (result: GithubStarResultV1) => void;
  const { screen, machineCalls } = await showStarAsk(
    'star-dismissed-in-flight',
    { status: 'unstarred', login: 'ada', source: 'github' },
    () => new Promise<GithubStarResultV1>((resolve) => { answer = resolve; }),
  );
  await act(async () => {
    screen.pressByTestId('session-supporter-ask-star');
  });
  await vi.waitFor(() => expect(machineCalls).toHaveLength(2), { timeout: 30_000 });
  await act(async () => {
    screen.pressByTestId('session-supporter-ask-close');
  });
  expect(screen.findAllByTestId('session-supporter-ask')).toHaveLength(0);

  await act(async () => {
    answer({ status: 'account_changed', login: 'grace', source: 'gh' });
    await Promise.resolve();
  });
  expect(screen.findAllByTestId('session-supporter-ask')).toHaveLength(0);
});

it('does not ask again on this device for another Account once the person closed it', async () => {
  const first = await showStarAsk(
    'star-device-first',
    { status: 'unstarred', login: 'ada', source: 'github' },
    { status: 'starred' },
  );
  await act(async () => {
    first.screen.pressByTestId('session-supporter-ask-close');
  });
  expect(getPersistenceStorage().getString('ui-state:plan-offer-dismissals-v1:supporter.ask.star')).toBe('true');
  await first.screen.unmount();
  vi.useRealTimers();
  // The same device opens another Account on another Home.
  await account.reset();

  const second = await showStarAsk(
    'star-device-second',
    { status: 'unstarred', login: 'ada', source: 'github' },
    { status: 'starred' },
    { expectCard: false },
  );
  // The second Home says the ask is due; without the device's close the card reads the Machine next.
  await vi.waitFor(
    () => expect(account.home.requestsFor('/v1/account/asks').filter((request) => request.serverId === second.home.serverId)).toHaveLength(1),
    { timeout: 30_000 },
  );
  vi.useRealTimers();
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 1_500)); });
  expect(second.machineCalls).toHaveLength(0);
  expect(second.screen.findAllByTestId('session-supporter-ask')).toHaveLength(0);
});

it('keeps a 0.2 dismissal scoped to the Account that closed the ask', async () => {
  const accountId = 'star-upgraded-account';
  const legacy = new MMKV();
  legacy.set(`supporter.ask.${accountId}.star`, true);
  const first = await showStarAsk(
    accountId,
    { status: 'unstarred', login: 'ada', source: 'github' },
    { status: 'starred' },
    { expectCard: false },
  );
  await vi.waitFor(() => expect(getPersistenceStorage().getString(`ui-state:plan-offer-dismissals-v1:supporter.ask.${accountId}.star`)).toBe('true'));
  expect(first.machineCalls).toHaveLength(0);
  expect(first.screen.findAllByTestId('session-supporter-ask')).toHaveLength(0);
  await first.screen.unmount();
  vi.useRealTimers();
  await account.reset();

  const second = await showStarAsk(
    'star-upgraded-other-account',
    { status: 'unstarred', login: 'ada', source: 'github' },
    { status: 'starred' },
  );
  expect(second.machineCalls.map((call) => call.actionId)).toEqual([GITHUB_STAR_STATUS_ACTION_ID_V1]);
  await second.screen.unmount();
});
