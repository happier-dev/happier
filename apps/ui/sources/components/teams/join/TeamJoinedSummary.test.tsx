import * as React from 'react';
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest';
import {
  renderScreen,
  standardCleanup,
  teamPolicyFixture,
  teamSummaryFixture,
} from '@/dev/testkit';
import {
  createHomeGovernanceHarness,
  installHomeGovernanceBoundaries,
  waitForHomeGovernance,
} from '@/dev/testkit/harness/homeGovernanceHarness';
import { installRealActionExecutorModuleLoader } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { bindHomeDomainActionHttpRequestV1 } from '@happier-dev/protocol/actions/homeDomainActionFamily';
import { TEAM_SHARED_RESOURCES_SUMMARY_ACTION_ID_V1 } from '@happier-dev/protocol/teams/actionIdsV1';

vi.mock('react-native', async () =>
  (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock(),
);
vi.mock('react-native-unistyles', async () =>
  (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock(),
);
vi.mock(
  '@/modal',
  async () =>
    (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({
      renderCustomModals: true,
    }).module,
);
vi.mock(
  'expo-router',
  async () =>
    (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module,
);

// Only Home HTTP is scripted; the Team binding, summary and Joined owners run as in production.
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const { storage } = await import('@/sync/domains/state/storageStore');
const { getActiveServerSnapshot } =
  await import('@/sync/domains/server/serverRuntime');
const { publishAppliedActiveServerSnapshot } =
  await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
const { resolveServerProfileScopeIdForIdentifier } =
  await import('@/sync/domains/server/serverProfiles');
const { TeamJoinedCard } = await import('./TeamJoinedCard');
const { t } = await import('@/text');

beforeEach(async () => {
  await homes.reset();
});
afterEach(async () => {
  standardCleanup();
  await homes.reset();
});

const TEAM_ID = 'joined-cold-team';
const summaryPath = bindHomeDomainActionHttpRequestV1(
  TEAM_SHARED_RESOURCES_SUMMARY_ACTION_ID_V1,
  { v: 1, teamId: TEAM_ID },
).path;

async function joinedHome(name: string) {
  onTestFinished(await installRealActionExecutorModuleLoader());
  const serverId = await homes.addHome({
    name: 'Joined Home',
    serverUrl: `https://${name}.example.test`,
    serverIdentityId: `srv_${name}`,
    accountId: 'member',
    currentAccount: true,
    teamsEnabled: true,
  });
  const scope = {
    serverId: resolveServerProfileScopeIdForIdentifier(serverId),
    accountId: 'member',
  };
  storage.getState().activateProfileScope(scope);
  publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
  homes.answer(serverId, '/v1/projects/sources', {
    body: {
      ok: true,
      sources: [],
      coverage: { complete: true, nextCursor: null },
    },
  });
  return { serverId, scope };
}

/** The live Joined composition: the summary binds its Team while the name and both ways on stay the card's own. */
async function renderJoined(
  scope: Readonly<{ serverId: string; accountId: string }>,
) {
  const onOpenTeam = vi.fn();
  const onSetup = vi.fn();
  const screen = await renderScreen(
    <TeamJoinedCard
      testID="joined"
      result={{ outcome: 'already_member', teamId: TEAM_ID }}
      teamName="Product Reliability"
      accountScope={scope}
      onOpenTeam={onOpenTeam}
      setupContinuation={{
        label: 'Set up for Product Reliability',
        onContinue: onSetup,
      }}
    />,
  );
  return { screen, onOpenTeam, onSetup };
}

function expectWaysOnKept(screen: Awaited<ReturnType<typeof renderScreen>>) {
  expect(screen.findByTestId('joined-action')).not.toBeNull();
  expect(screen.findByTestId('joined-setup') ?? screen.findByTestId('joined-open-team')).not.toBeNull();
}

it('says a cold refused summary read in its own place, keeps both ways on, and holds that place through Retry', async () => {
  const { serverId, scope } = await joinedHome('joined-cold-summary');
  homes.answer(serverId, '/v1/teams/get', {
    body: teamSummaryFixture({
      id: TEAM_ID,
      policy: teamPolicyFixture({ managedDefaults: null }),
    }),
  });
  homes.answer(serverId, summaryPath, {
    status: 503,
    body: { error: 'service_unavailable' },
  });
  const { screen, onOpenTeam } = await renderJoined(scope);
  try {
    await waitForHomeGovernance(() =>
      expect(
        screen.findByTestId('team-join-joined-summary-failed'),
        screen.getTextContent(),
      ).not.toBeNull(),
    );
    expect(screen.getTextContent()).toContain(t('teams.join.summary.title'));
    expectWaysOnKept(screen);

    let release!: () => void;
    const respondAfter = new Promise<void>((resolve) => {
      release = resolve;
    });
    homes.answer(serverId, summaryPath, {
      respondAfter,
      body: {
        teamId: TEAM_ID,
        kinds: [{ kind: 'sessions', status: 'available', count: 2 }],
      },
    });
    const reads = homes.requestsFor(summaryPath).length;
    await screen.pressByTestIdAsync('team-join-joined-summary-failed-retry');
    await waitForHomeGovernance(() =>
      expect(homes.requestsFor(summaryPath)).toHaveLength(reads + 1),
    );
    // The retried read is still out: the failure keeps its place rather than leaving a gap.
    expect(screen.findByTestId('team-join-joined-summary-failed')).not.toBeNull();
    release();
    await waitForHomeGovernance(() =>
      expect(screen.getTextContent()).toContain(
        t('teams.join.summary.sessions', { count: 2 }),
      ),
    );
    expect(screen.findByTestId('team-join-joined-summary-failed')).toBeNull();

    await screen.pressByTestIdAsync('joined-action');
    await waitForHomeGovernance(() =>
      expect(onOpenTeam).toHaveBeenCalledOnce(),
    );
  } finally {
    await screen.unmount();
  }
});

it('says a cold refused Team read with the owner’s settled answer and keeps both ways on', async () => {
  const { serverId, scope } = await joinedHome('joined-cold-team');
  homes.answer(serverId, '/v1/teams/get', {
    status: 403,
    body: { error: 'forbidden' },
  });
  const { screen } = await renderJoined(scope);
  try {
    await waitForHomeGovernance(() =>
      expect(
        screen.findByTestId('team-join-joined-summary-failed'),
        screen.getTextContent(),
      ).not.toBeNull(),
    );
    // A settled refusal is not offered a Retry that would ask the same question again.
    expect(screen.findByTestId('team-join-joined-summary-failed-retry')).toBeNull();
    expect(homes.requestsFor(summaryPath)).toHaveLength(0);
    expectWaysOnKept(screen);
  } finally {
    await screen.unmount();
  }
});

it('says the setup belongs to the Account that joined when another one is active, without reading for it', async () => {
  const { scope } = await joinedHome('joined-other-account');
  const joinedScope = { ...scope, accountId: 'joined-elsewhere' };
  const { screen } = await renderJoined(joinedScope);
  try {
    await waitForHomeGovernance(() =>
      expect(
        screen.findByTestId('team-join-joined-summary-other-account'),
        screen.getTextContent(),
      ).not.toBeNull(),
    );
    expect(screen.getTextContent()).toContain(
      t('teams.join.setupPage.otherAccount'),
    );
    expect(homes.requestsFor('/v1/teams/get')).toHaveLength(0);
    expect(homes.requestsFor(summaryPath)).toHaveLength(0);
    expectWaysOnKept(screen);
  } finally {
    await screen.unmount();
  }
});

it('names every kind the Team shares, not only sessions, setups, sources and keys', async () => {
  const { serverId, scope } = await joinedHome('joined-every-kind');
  homes.answer(serverId, '/v1/teams/get', {
    body: teamSummaryFixture({ id: TEAM_ID, policy: teamPolicyFixture({ managedDefaults: null }) }),
  });
  homes.answer(serverId, summaryPath, { body: { teamId: TEAM_ID, kinds: [
    { kind: 'machines', status: 'available', count: 2 },
    { kind: 'prompts', status: 'available', count: 0 },
    { kind: 'discussions', status: 'unavailable', count: null, reason: 'discussions_unavailable' },
    { kind: 'otherArtifacts', status: 'available', count: 4 },
    { kind: 'sessions', status: 'available', count: 1 },
  ] } });
  const { screen } = await renderJoined(scope);
  try {
    await waitForHomeGovernance(() =>
      expect(screen.getTextContent()).toContain(t('teams.join.summary.sessions', { count: 1 })));
    const rows = ['sessions', 'machines', 'otherArtifacts', 'prompts', 'discussions']
      .filter(kind => screen.findByTestId(`team-join-joined-summary-${kind}`) !== null);
    // Nothing shared of a kind, or a kind this Home doesn't offer, is no part of what the person gets.
    expect(rows).toEqual(['sessions', 'machines', 'otherArtifacts']);
    expect(screen.getTextContent()).toContain(t('teams.overview.shared.kinds.machines'));
  } finally {
    await screen.unmount();
  }
});

function readWaysOn(screen: Awaited<ReturnType<typeof renderScreen>>) {
  return ['joined-action', 'joined-open-team', 'joined-setup'].filter(testID => screen.findByTestId(testID) !== null);
}

it.each([
  ['leaves setup out when the Team shares none', [], false],
  ['offers setup second once the Team turns out to share a key', [{ kind: 'credentials', status: 'available', count: 1 }], true],
] as const)('opens with Open Team leading and %s', async (_name, kinds, offered) => {
  const { serverId, scope } = await joinedHome(offered ? 'joined-keys' : 'joined-nothing');
  homes.answer(serverId, '/v1/teams/get', {
    body: teamSummaryFixture({ id: TEAM_ID, policy: teamPolicyFixture({ managedDefaults: null }) }),
  });
  let release!: () => void;
  const respondAfter = new Promise<void>((resolve) => { release = resolve; });
  homes.answer(serverId, summaryPath, { respondAfter, body: { teamId: TEAM_ID,
    kinds: [{ kind: 'sessions', status: 'available', count: 2 }, ...kinds] } });
  const { screen, onOpenTeam, onSetup } = await renderJoined(scope);
  try {
    await waitForHomeGovernance(() => expect(homes.requestsFor(summaryPath)).toHaveLength(1));
    expect(readWaysOn(screen)).toEqual(['joined-action']);
    release();
    await waitForHomeGovernance(() =>
      expect(screen.getTextContent()).toContain(t('teams.join.summary.sessions', { count: 2 })));
    await waitForHomeGovernance(() => expect(homes.requests.some(({ path }) => path.startsWith('/v1/projects/sources'))).toBe(true));
    await waitForHomeGovernance(() =>
      expect(readWaysOn(screen)).toEqual(offered ? ['joined-action', 'joined-setup'] : ['joined-action']));
    await screen.pressByTestIdAsync('joined-action');
    await waitForHomeGovernance(() => expect(onOpenTeam).toHaveBeenCalledOnce());
    expect(onSetup).not.toHaveBeenCalled();
  } finally {
    await screen.unmount();
  }
});
