import { describe, expect, it, vi } from 'vitest';
import type { BitbucketTriageApiClient } from '../apiClient.js';
import { scanSortedBitbucketSource } from './sortedScan.js';

const WORKSPACE_UUID = '{11111111-1111-4111-8111-111111111111}';
const ACCOUNT_UUID = '{22222222-2222-4222-8222-222222222222}';

function makeRepoUuid(index: number): string {
  const hex = String(index).padStart(12, '0');
  return `{33333333-3333-4333-8333-${hex}}`;
}

function makePrRow(repoUuid: string, repoSlug: string, prId: number, updatedEpochMs: number) {
  const iso = new Date(updatedEpochMs).toISOString();
  return {
    id: prId,
    title: `PR ${repoSlug}#${prId}`,
    state: 'OPEN',
    created_on: iso,
    updated_on: iso,
    author: { uuid: ACCOUNT_UUID, display_name: 'Reviewer' },
    destination: {
      branch: { name: 'main' },
      repository: { uuid: repoUuid, name: repoSlug, full_name: `acme/${repoSlug}` },
    },
    source: {
      branch: { name: `feat-${prId}` },
      commit: { hash: 'abcdef123456' },
      repository: { uuid: repoUuid, name: repoSlug, full_name: `acme/${repoSlug}` },
    },
    reviewers: [{ uuid: ACCOUNT_UUID, display_name: 'Reviewer' }],
    participants: [{ user: { uuid: ACCOUNT_UUID, display_name: 'Reviewer' }, role: 'REVIEWER', approved: false, state: null }],
  };
}

describe('Bitbucket sorted scan bounded concurrency & zero-shift merge cost contract (W30-E)', () => {
  it('bounds concurrent lane HTTP fetches at <= 6 and merges 15 lanes without Array.prototype.shift', async () => {
    const repoCount = 14; // + 1 authored lane = 15 lanes total
    const repos = Array.from({ length: repoCount }, (_, i) => ({
      uuid: makeRepoUuid(i + 1),
      name: `repo-${i + 1}`,
      full_name: `acme/repo-${i + 1}`,
    }));

    let inFlight = 0;
    let maxInFlight = 0;
    const baseMs = Date.UTC(2026, 7, 1);

    const client: BitbucketTriageApiClient = {
      async requestJson({ url }) {
        if (url.includes(`/repositories/${encodeURIComponent(WORKSPACE_UUID)}`) && !url.includes('/pullrequests')) {
          return { ok: true, status: 200, headers: {}, body: { values: repos } };
        }
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await new Promise(resolve => setTimeout(resolve, 10));
        inFlight -= 1;

        // Authored lane
        if (url.includes(`/workspaces/${encodeURIComponent(WORKSPACE_UUID)}/pullrequests/`)) {
          return {
            ok: true,
            status: 200,
            headers: {},
            body: {
              values: [
                makePrRow(repos[0]!.uuid, 'repo-1', 9001, baseMs + 500_000),
                makePrRow(repos[0]!.uuid, 'repo-1', 9002, baseMs + 200_000),
                makePrRow(repos[0]!.uuid, 'repo-1', 9003, baseMs + 100_000),
              ],
            },
          };
        }
        // Repository review lanes
        const repoIndex = repos.findIndex(r => url.includes(encodeURIComponent(r.uuid)));
        if (repoIndex >= 0) {
          const repo = repos[repoIndex]!;
          return {
            ok: true,
            status: 200,
            headers: {},
            body: {
              values: Array.from({ length: 4 }, (_, k) =>
                makePrRow(repo.uuid, repo.name, (repoIndex + 1) * 100 + k + 1, baseMs + (4 - k) * 100_000 + repoIndex * 1000),
              ),
            },
          };
        }
        throw new Error(`Unexpected URL: ${url}`);
      },
      async requestRawDiff() {
        throw new Error('unused');
      },
    };

    let shiftCalls = 0;
    const origShift = Array.prototype.shift;
    Array.prototype.shift = function shiftCounter(this: unknown[]) {
      shiftCalls += 1;
      return origShift.call(this);
    };

    try {
      const result = await scanSortedBitbucketSource({
        client,
        scan: {
          v: 1,
          instance: {} as never,
          sort: { field: 'updated', direction: 'desc' },
          page: { kind: 'initial', limit: 1000 },
        },
        sort: { field: 'updated', direction: 'desc' },
        continuationScope: 'scope-1',
        workspaceUuid: WORKSPACE_UUID,
        accountUuid: ACCOUNT_UUID,
      });

      expect(result.kind).toBe('complete');
      if (result.kind !== 'complete') return;

      // 3 authored + 14 * 4 repo rows = 59 rows, all sorted strictly descending by updated timestamp.
      expect(result.observations).toHaveLength(59);
      const timestamps = result.observations.map(o => o.sourceUpdatedAtMs ?? 0);
      for (let i = 1; i < timestamps.length; i += 1) {
        expect(timestamps[i - 1]!).toBeGreaterThanOrEqual(timestamps[i]!);
      }

      // Cost contracts:
      // 1. Bounded lane HTTP concurrency <= 6 (old baseline: unbounded 15 simultaneous requests).
      expect(maxInFlight).toBeGreaterThanOrEqual(2);
      expect(maxInFlight).toBeLessThanOrEqual(6);
      // 2. Zero Array.prototype.shift calls during sorted merge (old baseline: 59 shift() calls).
      expect(shiftCalls).toBe(0);
    } finally {
      Array.prototype.shift = origShift;
    }
  });
});
