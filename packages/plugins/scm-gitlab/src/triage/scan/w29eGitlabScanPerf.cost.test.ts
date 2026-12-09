import { describe, expect, it, vi } from 'vitest';
import type { GitlabAuthorizedInvocation, GitlabHttpFetcher } from '../http/gitlabClient.js';
import { createGitlabResponseHeaders } from '../http/gitlabHeaders.js';
import type { GitlabLaneRequest } from '../mapping/gitlabInvolvement.js';
import { normalizeGitlabConfiguredBaseUrl } from '../origin.js';
import { createGitlabScanFrontier, runGitlabScan } from './gitlabScanFrontier.js';

const NOW_MS = 1_700_000_000_000;
const GITLAB_COM = normalizeGitlabConfiguredBaseUrl('https://gitlab.com')!;
const AUTHORIZED: GitlabAuthorizedInvocation = {
  origin: GITLAB_COM,
  headers: { Authorization: 'Bearer test-only', Accept: 'application/json' },
};

function makeTrackedRow(laneIndex: number, rowIndex: number, counters: Map<string, number>) {
  const iid = laneIndex * 100 + rowIndex + 1;
  const key = `${laneIndex}:${iid}`;
  const updatedMs = NOW_MS - (rowIndex * 1000 + laneIndex * 17) * 1000;
  const raw = {
    id: iid * 1000,
    iid,
    project_id: laneIndex + 1,
    title: `MR ${iid}`,
    state: 'opened',
    draft: false,
    labels: [],
    assignees: [],
    reviewers: [],
    updated_at: new Date(updatedMs).toISOString(),
    created_at: new Date(updatedMs - 60_000).toISOString(),
    user_notes_count: 0,
    references: { short: `!${iid}`, relative: `!${iid}`, full: `org/repo-${laneIndex}!${iid}` },
    _webUrl: `https://gitlab.com/org/repo-${laneIndex}/-/merge_requests/${iid}`,
  };
  Object.defineProperty(raw, 'web_url', {
    enumerable: true,
    get() {
      counters.set(key, (counters.get(key) ?? 0) + 1);
      return raw._webUrl;
    },
  });
  return raw;
}

const LANE_IDS: readonly GitlabLaneRequest['laneId'][] = ['assigned', 'authored', 'mentioned', 'review-requested', 'reviewed', 'subscribed'];

function makeSortedLanes(count: number): GitlabLaneRequest[] {
  return Array.from({ length: count }, (_, i) => ({
    laneId: LANE_IDS[i % LANE_IDS.length]!,
    kindId: 'merge-request',
    path: `/api/v4/projects/${i + 1}/merge_requests`,
    query: [['scope', 'assigned_to_me']],
    involvement: 'assignee',
    sort: { field: 'updated', direction: 'desc' },
  }));
}

describe('w29e gitlab scan frontier cost contracts', () => {
  it('decodes each sorted lane row O(1) times instead of O(N*L) times during multi-lane merge', async () => {
    const laneCount = 12;
    const rowsPerLane = 5;
    const lanes = makeSortedLanes(laneCount);
    const frontier = createGitlabScanFrontier({
      scanLimit: 48,
      origin: GITLAB_COM,
      lanes,
    });
    const webUrlReads = new Map<string, number>();
    const rowsByUrl = new Map<string, unknown[]>();
    frontier.lanes.forEach((lane, laneIndex) => {
      rowsByUrl.set(
        lane.nextUrl,
        Array.from({ length: rowsPerLane }, (_, rowIndex) => makeTrackedRow(laneIndex, rowIndex, webUrlReads)),
      );
    });

    const fetcher = vi.fn<GitlabHttpFetcher>(async (url) => ({
      status: 200,
      statusText: '',
      headers: createGitlabResponseHeaders({}),
      text: async () => JSON.stringify(rowsByUrl.get(url) ?? []),
    }));

    // Pre-populate pending directly with tracked row objects so getters stay live across merge comparisons.
    frontier.lanes.forEach((lane, laneIndex) => {
      lane.pending.push(...(rowsByUrl.get(lane.nextUrl) ?? []));
      lane.ended = true;
    });

    const result = await runGitlabScan({
      invocation: AUTHORIZED,
      frontier,
      unavailableLanes: [],
      fetcher,
      signal: new AbortController().signal,
      nowMs: NOW_MS,
    });

    expect(result.kind).toBe('settled');
    if (result.kind !== 'settled') throw new Error('expected settled');
    expect(result.entries).toHaveLength(48);
    // Verify strictly descending updated timestamp order.
    for (let i = 1; i < result.entries.length; i += 1) {
      expect(result.entries[i - 1]!.snapshot.sourceUpdatedAtMs!)
        .toBeGreaterThanOrEqual(result.entries[i]!.snapshot.sourceUpdatedAtMs!);
    }

    const maxReadsForAnyRow = Math.max(...webUrlReads.values());
    // Before fix: lane heads are re-decoded on every comparison (~40-100+ reads per row).
    // After fix: each row's head is decoded once (<= 2 reads).
    expect(maxReadsForAnyRow).toBeLessThanOrEqual(2);
  });

  it('bounds concurrent HTTP requests when fetching many empty sorted lanes', async () => {
    const lanes = makeSortedLanes(18);
    const frontier = createGitlabScanFrontier({
      scanLimit: 18,
      origin: GITLAB_COM,
      lanes,
    });
    let inFlight = 0;
    let maxInFlight = 0;

    const fetcher = vi.fn<GitlabHttpFetcher>(async () => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 10));
      inFlight -= 1;
      return {
        status: 200,
        statusText: '',
        headers: createGitlabResponseHeaders({}),
        text: async () => '[]',
      };
    });

    const result = await runGitlabScan({
      invocation: AUTHORIZED,
      frontier,
      unavailableLanes: [],
      fetcher,
      signal: new AbortController().signal,
      nowMs: NOW_MS,
    });

    expect(result.kind).toBe('settled');
    expect(fetcher).toHaveBeenCalledTimes(18);
    expect(maxInFlight).toBeLessThanOrEqual(6);
    expect(maxInFlight).toBeGreaterThanOrEqual(4);
  });
});
