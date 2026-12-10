import { describe, expect, it, vi } from 'vitest';
import { decodeGithubScanContinuation } from './continuation.js';
import { GITHUB_SCAN_LANE_ORDER_V1, type GithubScanLaneIdV1 } from './query.js';
import { githubScanNativePageSize, githubScanSortedStreamCount } from './frontier.js';

describe('decodeGithubScanContinuation decomposed sorted scope validation cost contract (W73)', () => {
  it('validates decomposed sorted lanes in linear O(L) passes without O(G*L + G*R^2) Array.prototype.filter scans', () => {
    const groupCount = 10;
    const reposPerGroup = 25;
    const repositoryGroups = Array.from({ length: groupCount }, (_, g) =>
      Array.from({ length: reposPerGroup }, (__, r) => `acme/repo-${g}-${r}`),
    );
    const sort = { field: 'updated' as const, direction: 'desc' as const };
    const scanLimit = 50;
    const nativePageSize = githubScanNativePageSize(scanLimit, githubScanSortedStreamCount(repositoryGroups));

    const lanes = [];
    for (let scopeIndex = 0; scopeIndex < groupCount; scopeIndex += 1) {
      for (const laneId of GITHUB_SCAN_LANE_ORDER_V1) {
        for (let repositoryIndex = 0; repositoryIndex < reposPerGroup; repositoryIndex += 1) {
          lanes.push({
            scopeIndex,
            laneId,
            nextUrl: null,
            pagesConsumed: 0,
            ended: false,
            repositoryIndex,
            pending: [],
          });
        }
      }
    }

    const token = JSON.stringify({
      v: 2,
      scopeKey: 'sorted-scope',
      groupIndex: 0,
      scanLimit,
      nativePageSize,
      nextLaneIndex: 0,
      walkHealth: [],
      lanes,
    });

    const filterSpy = vi.spyOn(Array.prototype, 'filter');
    try {
      const decoded = decodeGithubScanContinuation(token, {
        buildLaneQuery: (laneId: GithubScanLaneIdV1) => `${laneId} is:open`,
        repositoryGroups,
        scopeKey: 'sorted-scope',
        sort,
      });
      expect(decoded).not.toBeNull();
      expect(decoded?.lanes).toHaveLength(lanes.length);
      expect(filterSpy.mock.calls.length).toBeLessThan(10);
    } finally {
      filterSpy.mockRestore();
    }
  });
});
