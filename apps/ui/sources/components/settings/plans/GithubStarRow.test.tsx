import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import {
  GITHUB_STAR_ACTION_ID_V1,
  GITHUB_STAR_STATUS_ACTION_ID_V1,
  type GithubStarResultV1,
  type GithubStarStatusResultV1,
} from '@happier-dev/protocol/plans/githubStarV1';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { AccessibleMachineAccessV1Schema } from '@happier-dev/protocol/machines/machineAccessV1';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { answerExternalActionAccountForHome } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { createProviderSettingsAccountHarness } from '@/dev/testkit/harness/providerSettingsHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';

// The system browser is the boundary GitHub's web page opens through.
const openBrowser = vi.hoisted(() => vi.fn(async (_url: string) => true));
vi.mock('@/utils/url/openExternalUrl', () => ({
  openExternalUrl: openBrowser,
}));

// The Home and Machine HTTP boundaries install before the component's runtime graph loads.
await loadSyncSingletonForTests();
const account = createProviderSettingsAccountHarness();
const { t } = await import('@/text');
const { HAPPIER_GITHUB_URL } = await import('@/utils/url/happierGithubUrl');
const { GithubStarRow } = await import('./GithubStarRow');

afterEach(async () => {
  openBrowser.mockClear();
  await standardCleanup();
  await account.reset();
});

type MachineReply = Readonly<{
  id: string;
  activeAt: number;
  shared?: boolean;
  /** A function answers when the test lets it, for a lookup still in flight. */
  status: GithubStarStatusResultV1 | (() => Promise<GithubStarStatusResultV1>);
  star?: GithubStarResultV1;
}>;

/** Real row, Action front door and own-Machine HTTP transport; the Home and each Machine's GitHub plugin answers are the fixtures. */
async function renderRow(accountId: string, machines: readonly MachineReply[]) {
  const serverIdentityId = `srv_${accountId}`;
  const home = await account.restore({
    accountId,
    currentAccount: true,
    serverIdentityId,
    features: createRootLayoutFeaturesResponse({
      features: { supporter: { enabled: true } },
      capabilities: { serverIdentity: { serverIdentityId } },
    }),
    // The Home's Machine census: a shared Machine names another Account as its custodian.
    machines: machines.map((machine) =>
      createMachineFixture({
        id: machine.id,
        active: true,
        // Recent enough to be online: the offsets order the Machines by their last activity.
        activeAt: Date.now() - 10_000 + machine.activeAt,
        ...(machine.shared
          ? { access: AccessibleMachineAccessV1Schema.parse({
              custodian: { accountId: 'someone-else', displayName: 'Owner' },
              role: 'use', resourceMode: 'plain', accessState: 'ready',
            }) }
          : {}),
      }),
    ),
  });
  const calls: { machineId: string; actionId: string; input: unknown }[] = [];
  for (const actionId of [
    GITHUB_STAR_STATUS_ACTION_ID_V1,
    GITHUB_STAR_ACTION_ID_V1,
  ] as const) {
    const [first, ...rest] = machines;
    if (!first) break;
    await answerExternalActionAccountForHome(account.home, home.serverId, {
      machineId: first.id,
      additionalMachines: rest.map((machine) => ({ machineId: machine.id })),
      actionId,
      tokenEpoch: 0,
      requesterInvocation: 'optional',
      execute: async (input, { target }) => {
        calls.push({ machineId: target.machineId, actionId, input });
        const machine = machines.find(
          (entry) => entry.id === target.machineId,
        )!;
        if (actionId === GITHUB_STAR_ACTION_ID_V1) return machine.star ?? { status: 'unknown' };
        return typeof machine.status === 'function' ? machine.status() : machine.status;
      },
    });
  }
  const screen = await renderScreen(<GithubStarRow />);
  return { screen, calls };
}

/** Every string the row paints, in order. */
function texts(screen: Awaited<ReturnType<typeof renderScreen>>): string {
    return screen.root.findAll((node) => node.type === 'Text').map((node) => node.props.children).flat(Infinity)
        .filter((value) => typeof value === 'string').join(' | ');
}

async function press(screen: Awaited<ReturnType<typeof renderScreen>>) {
  await act(async () => {
    screen.pressByTestId('plan-star-github');
  });
}

it('stars from the most recently active owned Machine that answers, as the account it named', async () => {
  const { screen, calls } = await renderRow('star-row-owned', [
    {
      id: 'older-owned',
      activeAt: 1_000,
      status: { status: 'unstarred', login: 'old', source: 'gh' },
    },
    {
      id: 'shared',
      activeAt: 9_000,
      shared: true,
      status: { status: 'unstarred', login: 'other', source: 'gh' },
    },
    { id: 'recent-silent', activeAt: 8_000, status: { status: 'unknown' } },
    {
      id: 'recent-owned',
      activeAt: 5_000,
      status: { status: 'unstarred', login: 'ada', source: 'gh' },
      star: { status: 'starred' },
    },
  ]);

  // The first press only finds the account a star would be public under, and names it.
  await press(screen);
  await vi.waitFor(
    () => expect(texts(screen)).toContain(t('supporterAsk.starringAs', { login: 'ada' })),
    { timeout: 30_000 },
  );
  expect(calls.map(({ actionId }) => actionId)).not.toContain(GITHUB_STAR_ACTION_ID_V1);

  await press(screen);
  await vi.waitFor(
    () =>
      expect(texts(screen)).toContain(t('supporterAsk.starredOnGitHub')),
    { timeout: 30_000 },
  );
  expect(
    calls.map(({ machineId, actionId }) => `${actionId}@${machineId}`),
  ).toEqual([
    `${GITHUB_STAR_STATUS_ACTION_ID_V1}@recent-silent`,
    `${GITHUB_STAR_STATUS_ACTION_ID_V1}@recent-owned`,
    `${GITHUB_STAR_ACTION_ID_V1}@recent-owned`,
  ]);
  expect(calls.at(-1)?.input).toEqual({
    machineId: 'recent-owned',
    expectedLogin: 'ada',
  });
  expect(openBrowser).not.toHaveBeenCalled();
});

it('names the new account when the Machine changed accounts, and stars as it only on the next press', async () => {
  const { screen, calls } = await renderRow('star-row-changed', [
    {
      id: 'owned',
      activeAt: 5_000,
      status: { status: 'unstarred', login: 'ada', source: 'gh' },
      star: { status: 'account_changed', login: 'grace', source: 'github' },
    },
  ]);

  await press(screen);
  await vi.waitFor(
    () => expect(texts(screen)).toContain(t('supporterAsk.starringAs', { login: 'ada' })),
    { timeout: 30_000 },
  );
  await press(screen);
  await vi.waitFor(
    () =>
      expect(texts(screen)).toContain(
        t('supporterAsk.starringAsConnected', { login: 'grace' }),
      ),
    { timeout: 30_000 },
  );

  await press(screen);
  await vi.waitFor(
    () =>
      expect(calls.at(-1)?.input).toEqual({
        machineId: 'owned',
        expectedLogin: 'grace',
      }),
    { timeout: 30_000 },
  );
});

it('shows an existing star without starring again', async () => {
  const { screen, calls } = await renderRow('star-row-starred', [
    { id: 'owned', activeAt: 5_000, status: { status: 'starred' } },
  ]);

  await press(screen);

  await vi.waitFor(
    () =>
      expect(texts(screen)).toContain(t('supporterAsk.starredOnGitHub')),
    { timeout: 30_000 },
  );
  expect(calls.map(({ actionId }) => actionId)).toEqual([
    GITHUB_STAR_STATUS_ACTION_ID_V1,
  ]);
});

it('opens GitHub when no owned Machine answers', async () => {
  const { screen, calls } = await renderRow('star-row-web', [
    {
      id: 'shared',
      activeAt: 9_000,
      shared: true,
      status: { status: 'unstarred', login: 'other', source: 'gh' },
    },
    { id: 'owned', activeAt: 5_000, status: { status: 'web' } },
  ]);

  await press(screen);

  await vi.waitFor(
    () => expect(openBrowser).toHaveBeenCalledWith(HAPPIER_GITHUB_URL),
    { timeout: 30_000 },
  );
  expect(calls.map(({ machineId }) => machineId)).toEqual(['owned']);
});

it('does not open GitHub for a lookup that settles after the person left the row', async () => {
  let answer!: (status: GithubStarStatusResultV1) => void;
  const pending = new Promise<GithubStarStatusResultV1>((resolve) => { answer = resolve; });
  const { screen, calls } = await renderRow('star-row-left', [
    { id: 'owned', activeAt: 5_000, status: () => pending },
  ]);

  await press(screen);
  await vi.waitFor(() => expect(calls).toHaveLength(1), { timeout: 30_000 });
  await screen.unmount();
  await act(async () => {
    answer({ status: 'web' });
    await new Promise((resolve) => setTimeout(resolve, 100));
  });

  expect(openBrowser).not.toHaveBeenCalled();
});
