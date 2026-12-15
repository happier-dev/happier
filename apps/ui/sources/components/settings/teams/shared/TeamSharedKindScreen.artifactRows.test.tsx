import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PROMPT_DOC_ARTIFACT_KIND_V2, REVIEW_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';

import {
  act,
  renderScreen,
  standardCleanup,
  teamCapabilitiesFixture,
  teamSummaryFixture,
} from '@/dev/testkit';
import { createPlainArtifactHttpFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import {
  createHomeGovernanceHarness,
  installHomeGovernanceBoundaries,
  waitForHomeGovernance,
} from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';

import { installSettingsViewCommonModuleMocks } from '../../settingsViewTestHelpers';

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('socket.io-client', async (importOriginal) =>
  (
    await import('@/dev/testkit/harness/serverAccountConnectionHarness')
  ).createSocketIoClientBoundary(importOriginal),
);
const push = vi.hoisted(() => vi.fn());
installSettingsViewCommonModuleMocks({
  storage: 'real',
  router: async () => ({
    useRouter: () => ({ push, back: vi.fn(), replace: vi.fn() }),
    useNavigation: () => ({ setOptions: vi.fn() }),
    useLocalSearchParams: () => ({}),
  }),
});

// The Home (its HTTP routes) is the boundary; the Team list, the Artifact and Review list owners stay real.
const harness = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(harness);
installDisconnectedServerSocketBoundary();
const { resetTeamsSnapshotsForTests } =
  await import('@/sync/store/teams/teamsSnapshots');
const { resetTeamsDirectoryEngineForTests } =
  await import('@/sync/engine/teams/teamsDirectoryEngine');
const { resetTeamActionClientForTests } =
  await import('@/sync/ops/teams/teamActionClient');
const { TeamSharedKindScreen } = await import('./TeamSharedKindScreen');
const { t } = await import('@/text');
const { formatShortRelativeTimeAt } = await import('@/utils/time/formatShortRelativeTime');

const NOW = Date.UTC(2026, 10, 21, 12);
const HOME_URL = 'https://shared-rows.example';
let connection: Awaited<ReturnType<typeof restoreServerAccountForTest>> | undefined;
const FIRST_PAGE_FILLERS = Array.from({ length: 49 }, (_, index) => `review-filler-${index}`);

async function addHome(): Promise<string> {
  const serverId = await harness.addHome({
    name: 'Home A',
    serverUrl: HOME_URL,
    accountId: 'account-ada',
    currentAccount: true,
    teamsEnabled: true,
  });
  harness.answer(serverId, '/v1/teams/get', {
    body: teamSummaryFixture({
      capabilities: teamCapabilitiesFixture({ viewRoster: true }),
    }),
  });
  const home = harness.findByServerUrl(HOME_URL);
  if (!home?.token) throw new Error('Expected the Team Home credential');
  connection = await restoreServerAccountForTest({ serverUrl: HOME_URL, accountId: 'account-ada',
    credentials: { token: home.token }, request: harness.request });
  installHomeGovernanceBoundaries(harness);
  await harness.selectHomes([serverId]);
  return serverId;
}

function answerArtifacts(
  serverId: string,
  header: Record<string, unknown>,
  id: string,
  continuation?: Readonly<{ id: string; title: string }>,
) {
  harness.answer(serverId, '/v1/artifacts', {
    select: (_input, request) => {
      const next = new URL(request.url).searchParams.has('cursor') ? continuation : undefined;
      const ids = next ? [next.id] : continuation ? [id, ...FIRST_PAGE_FILLERS] : [id];
      return {
        body: {
          items: ids.map(artifactId =>
            createPlainArtifactHttpFixture(
              {
                id: artifactId,
                title: null,
                header: { ...header, title: null },
                rawHeader: continuation ? { ...header, reviewId: artifactId, ...(next ? { title: next.title } : {}) } : header,
                isDecrypted: true,
                headerVersion: 1,
                bodyVersion: 1,
                seq: 1,
                createdAt: NOW - 2 * 60 * 60 * 1000,
                updatedAt: NOW,
              },
              'account-ada',
            )),
          hasUnclassified: false,
          coverage: { status: 'complete', unclassifiedCount: 0 },
        },
      };
    },
  });
}

beforeEach(async () => {
  push.mockClear();
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  resetTeamsSnapshotsForTests();
  resetTeamsDirectoryEngineForTests();
  resetTeamActionClientForTests();
  await harness.reset();
  await harness.selectHomes([]);
});
afterEach(async () => {
  standardCleanup();
  vi.useRealTimers();
  await connection?.dispose();
  connection = undefined;
});

describe('Team shared Artifact rows', () => {
  it('keeps the selected Home when opening a Team Project Source row', async () => {
    const serverId = await addHome();
    const id = 'source-on-two-homes';
    harness.answer(serverId, '/v1/projects/sources', {
      body: { ok: true, sources: [{ id, revision: 1, name: 'Selected Source',
        owner: { kind: 'team', teamId: 'team-1' }, audience: [], createdByAccountId: 'account-ada' }],
        coverage: { complete: true, nextCursor: null } },
    });
    const screen = await renderScreen(<TeamSharedKindScreen serverId={serverId} teamId="team-1" kind="projectSources" />);
    const rowId = `team-shared-kind-row:${id}`;
    await waitForHomeGovernance(() => expect(screen.findHostByTestId(rowId)).toBeTruthy());
    await act(async () => { screen.findHostByTestId(rowId)!.props.onPress(); });
    const [href] = push.mock.calls[0]!;
    const destination = new URL(href, HOME_URL);
    expect(destination.pathname).toBe('/projects/sources');
    expect(destination.searchParams.get('source')).toBe(id);
    expect(destination.searchParams.get('serverId'), 'Team Source row carries its Home to the ordinary editor').toBe(serverId);
  });

  it('requests one existing Team-list page at a time and opens a Source from the next page', async () => {
    const serverId = await addHome();
    const rows = Array.from({ length: 51 }, (_, index) => ({
      id: `source-${index}`, revision: 1, name: `Source ${index}`,
      owner: { kind: 'team', teamId: 'team-1' }, audience: [], createdByAccountId: 'account-ada',
    }));
    const path = '/v1/projects/sources';
    const requests: { limit: string | null; cursor: string | null; team: string | null }[] = [];
    harness.answer(serverId, path, {
      select: (_input, request) => {
        const query = new URL(request.url).searchParams;
        const cursor = query.get('cursor');
        const limit = query.get('limit');
        requests.push({ limit, cursor, team: query.get('sharedWithTeamId') });
        const start = cursor === null ? 0 : rows.findIndex(row => row.id === cursor) + 1;
        const sources = rows.slice(start, start + (limit === null ? rows.length : Number(limit)));
        const complete = start + sources.length === rows.length;
        return { body: { ok: true, sources, coverage: { complete, nextCursor: complete ? null : sources.at(-1)?.id } } };
      },
    });
    const screen = await renderScreen(<TeamSharedKindScreen serverId={serverId} teamId="team-1" kind="projectSources" />);
    await waitForHomeGovernance(() => expect(screen.findHostByTestId('team-shared-kind-row:source-0')).toBeTruthy());
    expect(requests, 'initial open fetches only the first Team-list page').toEqual([
      { limit: '50', cursor: null, team: 'team-1' },
    ]);
    expect(screen.findHostByTestId('team-shared-kind-row:source-50')).toBeFalsy();

    await screen.pressByTestIdAsync('team-shared-kind-more');
    await waitForHomeGovernance(() => expect(screen.findHostByTestId('team-shared-kind-row:source-50')).toBeTruthy());
    expect(requests).toEqual([
      { limit: '50', cursor: null, team: 'team-1' },
      { limit: '50', cursor: 'source-49', team: 'team-1' },
    ]);
    expect(screen.findHostByTestId('team-shared-kind-row:source-0')).toBeTruthy();
    expect(screen.findHostByTestId('team-shared-kind-more')).toBeFalsy();
    await screen.pressByTestIdAsync('team-shared-kind-row:source-50');
    const destination = new URL(push.mock.calls[0]![0], HOME_URL);
    expect(destination.searchParams.get('source')).toBe('source-50');
    expect(destination.searchParams.get('serverId')).toBe(serverId);
  });

  it.each([
    ['projectDocuments', { kind: 'markdown', title: 'Selected notes' }],
    ['prompts', { kind: PROMPT_DOC_ARTIFACT_KIND_V2, title: 'Selected prompt' }],
    ['reviews', { kind: REVIEW_ARTIFACT_KIND_V1, v: 1, reviewId: 'on-two-homes', title: 'Selected review' }],
    ['otherArtifacts', { kind: 'markdown', title: 'Another shared document' }],
  ] as const)('opens a %s row with the selected Home', async (kind, header) => {
    const serverId = await addHome();
    const id = 'on-two-homes';
    answerArtifacts(serverId, header, id);
    const screen = await renderScreen(<TeamSharedKindScreen serverId={serverId} teamId="team-1" kind={kind} />);
    const rowId = `team-shared-kind-row:${id}`;
    await waitForHomeGovernance(() => expect(screen.findHostByTestId(rowId)).toBeTruthy());
    await screen.pressByTestIdAsync(rowId);
    const [href] = push.mock.calls[0]!;
    const destination = new URL(href, HOME_URL);
    expect(destination.pathname).toBe(`/artifacts/${id}`);
    expect(destination.searchParams.get('serverId')).toBe(serverId);
  });

  it('names a shared workflow by its authored title', async () => {
    const serverId = await addHome();
    answerArtifacts(
      serverId,
      {
        kind: 'workflow-definition.v1',
        definitionId: 'wf-1',
        revision: 1,
        metadata: { title: 'Repository correctness Hunt' },
      },
      'wf-1',
    );
    const screen = await renderScreen(
      <TeamSharedKindScreen
        serverId={serverId}
        teamId="team-1"
        kind="workflows"
      />,
    );
    await waitForHomeGovernance(() =>
      expect(screen.getTextContent()).toContain('Repository correctness Hunt'),
    );
    expect(screen.getTextContent()).not.toContain(
      t('teams.overview.shared.untitled'),
    );
    expect(harness.requestsFor('/v1/reviews/list')).toEqual([]);
  });

  it.each([['phone', 390], ['desktop', 1440]] as const)('a failed shared Review keeps one meta line, status then when, on a %s', async (_label, width) => {
    const { Dimensions } = await import('react-native');
    vi.spyOn(Dimensions, 'get').mockReturnValue({ width, height: 900, scale: 1, fontScale: 1 });
    const serverId = await addHome();
    const reviewId = 'review-failed';
    const createdAt = NOW - 26 * 60 * 60 * 1000;
    answerArtifacts(serverId, { kind: REVIEW_ARTIFACT_KIND_V1, v: 1, reviewId, title: 'Selected proposals' }, reviewId);
    harness.answer(serverId, 'POST /v1/reviews/list', {
      body: {
        items: [{
          reviewId, projectSourceId: null, workflowId: null, subjectKind: 'repository', sourceKind: 'direct',
          state: 'failed', currentRoundOrdinal: 1, startedAt: 1, finishedAt: 2, createdAt, updatedAt: NOW,
          counts: { total: 0, needsDecision: 0 },
          needsYou: { reviewId, roundOrdinal: 1, reason: 'review_needs_you', needsYou: false, requestedVerdict: false,
            pendingDecisions: false, canSubmitVerdict: false },
        }],
        cursor: null,
      },
    });
    const screen = await renderScreen(<TeamSharedKindScreen serverId={serverId} teamId="team-1" kind="reviews" />);
    const failed = t('reviewWalkthrough.collection.stateFailed');
    await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(failed));
    const age = formatShortRelativeTimeAt(NOW - 2 * 60 * 60 * 1000, NOW);
    const row = screen.findHostByTestId(`team-shared-kind-row:${reviewId}`)!;
    const texts = row.findAll((node) => typeof node.type === 'string' && typeof node.props.children === 'string')
      .map((node) => node.props.children as string);
    if (width === 390) {
      // DESIGN.md "One meta line": the status leads, then when; the age is not a second line of its own.
      expect(texts).toContain(`${failed} · ${age}`);
      expect(texts).not.toContain(age);
    } else {
      // Wide, the age stands in the row's right-aligned meta column and the status line says only the status.
      expect(texts).toContain(failed);
      expect(texts).toContain(age);
    }
  });

  it('reads Review facts for the exact Artifact page, including later pages', async () => {
    const serverId = await addHome();
    const reviewId = 'review-1';
    answerArtifacts(
      serverId,
      {
        kind: REVIEW_ARTIFACT_KIND_V1,
        v: 1,
        reviewId,
        title: 'Relay handshake',
      },
      reviewId,
      { id: 'review-2', title: 'Queue repair' },
    );
    harness.answer(serverId, 'POST /v1/reviews/list', {
      select: (input) => {
        const ids = (input as { reviewIds?: readonly string[] }).reviewIds;
        const selected = ids?.includes('review-2') ? 'review-2' : reviewId;
        const count = selected === reviewId ? 2 : 3;
        return {
          body: {
            items: [{
              reviewId: selected,
              projectSourceId: null,
              workflowId: null,
              subjectKind: 'repository',
              sourceKind: 'direct',
              state: 'completed',
              currentRoundOrdinal: 1,
              startedAt: 1,
              finishedAt: 2,
              createdAt: NOW - 2 * 60 * 60 * 1000,
              updatedAt: NOW,
              counts: { total: 3, needsDecision: count },
              needsYou: {
                reviewId: selected,
                roundOrdinal: 1,
                reason: 'review_needs_you',
                needsYou: true,
                requestedVerdict: false,
                pendingDecisions: true,
                canSubmitVerdict: false,
              },
            }],
            cursor: null,
          },
        };
      },
    });
    const screen = await renderScreen(
      <TeamSharedKindScreen
        serverId={serverId}
        teamId="team-1"
        kind="reviews"
      />,
    );
    await waitForHomeGovernance(() =>
      expect(screen.getTextContent()).toContain('Relay handshake'),
    );
    await waitForHomeGovernance(() =>
      expect(screen.getTextContent()).toContain(
        t('reviewWalkthrough.detail.glanceToDecide', { count: 2 }),
      ),
    );
    expect(screen.getTextContent()).toContain(formatShortRelativeTimeAt(NOW - 2 * 60 * 60 * 1000, NOW));
    await screen.pressByTestIdAsync('team-shared-kind-more');
    await waitForHomeGovernance(() => {
      expect(screen.getTextContent()).toContain('Queue repair');
      expect(screen.getTextContent()).toContain(t('reviewWalkthrough.detail.glanceToDecide', { count: 3 }));
    });
    expect(harness.requestsFor('/v1/reviews/list').map((request) => request.input))
      .toEqual([
        expect.objectContaining({ reviewIds: [reviewId, ...FIRST_PAGE_FILLERS] }),
        expect.objectContaining({ reviewIds: ['review-2'] }),
      ]);
  });
});
