import { describe, expect, it, vi } from 'vitest';
import type { ConnectedAccountUiProjectionEntryV1 } from '@happier-dev/protocol/connect/connectedAccountUiProjectionV1';
import {
  buildWorkBoardItemKeyV1,
  createWorkBoardV1,
  type BoardItemRefV1,
  type WorkBoardV1,
} from '@happier-dev/protocol/boards/workBoardV1';
import { ApprovalRequestV1Schema } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { buildApprovalRequestArtifactHeaderV1 } from '@happier-dev/protocol/approvals/approvalArtifactHeaderV1';
import { createToolCallMessageFixture } from '@/dev/testkit/fixtures/transcriptFixtures';
import { listTranscriptApprovalArtifactsForSession, type OpenApprovalArtifactForSession } from '@/sync/domains/artifacts/approvalArtifacts';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import {
  createConnectedAccountDescriptorProjectionPublication,
  mergeConnectedAccountDescriptorProjections,
  type ConnectedAccountDescriptorMachineProjection,
} from './connectedAccountDescriptorProjection';
import {
  buildSessionOrganizationListViewState,
  buildSessionOrganizationListViewStateForServers,
} from '@/sync/domains/session/organization/viewState';
import { buildSessionOrganizationProjection } from '@/sync/domains/session/organization/projection';
import {
  buildUsageAgentTrends,
  buildUsageLeaderTrend,
  buildUsageLeaderTrends,
  type UsageAnalyticsTimelineBucket,
} from '@/sync/api/account/usageAnalytics';
import { projectBoardMembership, resolveBoardPruneMembership } from '@/components/boards/model/boardMembership';
import {
  doesApprovalMatchToolCall,
  selectToolApprovalRequestsForMessages,
} from '@/components/tools/shell/views/toolApprovalPromptMatching';

function makeDescriptor(serviceIndex: number, overrides: Partial<ConnectedAccountUiProjectionEntryV1> = {}): ConnectedAccountUiProjectionEntryV1 {
  return {
    id: `svc-${serviceIndex}`,
    serviceId: `service-${serviceIndex}`,
    pluginId: `acme.plugin.${serviceIndex}`,
    provenance: 'external',
    sourceKind: 'bundled',
    title: `Service ${serviceIndex}`,
    description: `Connect service ${serviceIndex}`,
    authentication: {
      defaultModeId: 'manual',
      modes: [{
        id: 'manual',
        kind: 'manual',
        outcomeReconciliation: 'none',
        fields: [{
          id: 'token',
          title: 'Token',
          schema: { type: 'string' },
          secret: true,
        }],
      }],
    },
    capabilities: ['account.connect'],
    availability: { state: 'available', reason: 'resolved' },
    diagnostics: [],
    ...overrides,
  };
}

describe('W39-U4 UI engine cost contracts and semantic equivalence', () => {
  it('merges 150 machines × 20 connected-account descriptors without recursive Object.entries storms', () => {
    const projections: ConnectedAccountDescriptorMachineProjection[] = Array.from({ length: 150 }, (_, m) => ({
      kind: 'ready',
      descriptors: Array.from({ length: 20 }, (_, d) => makeDescriptor(d, {
        diagnostics: m % 5 === 0 ? [`diag-${m % 3}`] : [],
      })),
    }));

    const entriesSpy = vi.spyOn(Object, 'entries');
    try {
      const start = performance.now();
      const merged = mergeConnectedAccountDescriptorProjections(projections);
      const elapsedMs = performance.now() - start;
      const entriesCalls = entriesSpy.mock.calls.length;

      console.info(JSON.stringify({
        w39u4ConnectedAccountsBench: true,
        machines: 150,
        descriptorsPerMachine: 20,
        elapsedMs: Number(elapsedMs.toFixed(3)),
        objectEntriesCalls: entriesCalls,
      }));

      expect(merged.kind).toBe('ready');
      expect(merged.descriptors).toHaveLength(20);
      expect(merged.descriptors?.[0]?.diagnostics).toEqual(['diag-0', 'diag-1', 'diag-2']);
      // Previously >100,000 Object.entries calls inside equalFact; now zero-alloc traversal + fingerprint
      expect(entriesCalls).toBeLessThanOrEqual(250);
    } finally {
      entriesSpy.mockRestore();
    }

    // Semantic equivalence: undefined fields equal omitted fields, conflicts sort deterministically, publication retains identity
    const left = makeDescriptor(1, { description: undefined });
    const right = makeDescriptor(1);
    delete (right as Record<string, unknown>).description;
    const agreed = mergeConnectedAccountDescriptorProjections([
      { kind: 'ready', descriptors: [left] },
      { kind: 'ready', descriptors: [right] },
    ]);
    expect(agreed.kind).toBe('ready');
    expect(agreed.descriptors).toHaveLength(1);

    const divergent = mergeConnectedAccountDescriptorProjections([
      { kind: 'ready', descriptors: [makeDescriptor(1, { title: 'Bravo' })] },
      { kind: 'ready', descriptors: [makeDescriptor(1, { title: 'Alpha' })] },
    ]);
    expect(divergent.kind).toBe('conflict');
    expect(divergent.descriptors?.map((d) => d.title)).toEqual(['Alpha', 'Bravo']);

    const pub = createConnectedAccountDescriptorProjectionPublication();
    const first = pub.publish([{ kind: 'ready', descriptors: [makeDescriptor(2)] }]);
    const second = pub.publish([{ kind: 'ready', descriptors: [makeDescriptor(2)] }]);
    expect(second).toBe(first);
  });

  it('builds session organization list viewState for 500 sessions without O(N^2) bucket.includes or redundant JSON.stringify', () => {
    const serverId = 'home-1';
    const N = 500;
    const sessionIds: string[] = [];
    const tagAssignmentsBySessionId: Record<string, readonly string[]> = {};
    const attentionStandingsBySessionId: Record<string, any> = {};
    const folderAssignmentsBySessionId: Record<string, string | null> = {};
    const orderEntries: any[] = [];

    for (let i = 0; i < N; i += 1) {
      const sessionId = `session-${i}`;
      sessionIds.push(sessionId);
      tagAssignmentsBySessionId[sessionId] = ['tag-1'];
      attentionStandingsBySessionId[sessionId] = {
        sessionId,
        standing: 'pinned',
        updatedAt: 1,
      };
      folderAssignmentsBySessionId[sessionId] = 'folder-1';
      orderEntries.push({
        scopeKind: 'group',
        scopeKey: 'group-main',
        itemKind: 'session',
        itemKey: sessionId,
        sortKey: String(i + 1).padStart(8, '0'),
        updatedAt: 1,
      });
    }
    // Add duplicate entry to verify first-seen deduplication
    orderEntries.push({
      scopeKind: 'group',
      scopeKey: 'group-main',
      itemKind: 'session',
      itemKey: 'session-0',
      sortKey: '99999999',
      updatedAt: 1,
    });

    const baseProjection = buildSessionOrganizationProjection({
      schemaVersionByServerId: { [serverId]: 1 },
      snapshotVersionByServerId: { [serverId]: 1 },
      pinsBySessionKey: {},
      foldersByFolderKey: {},
      folderAssignmentsBySessionKey: {},
      tagsByTagKey: {},
      tagAssignmentsBySessionKey: {},
      attentionStandingsBySessionKey: {},
      appearancesBySessionKey: {},
      sessionAppearancesSupportedByServerId: {},
      orderEntriesByScopeKey: {},
      labelsByLabelKey: {},
    }, serverId);

    const projection = {
      ...baseProjection,
      orderedPinSessionIds: sessionIds,
      pinnedSessionIds: sessionIds,
      tagsById: {
        'tag-1': {
          tagId: 'tag-1',
          tagKey: 'tag-1',
          display: { t: 'plain' as const, v: { label: 'Urgent' } },
          displayState: { status: 'available' as const, value: { label: 'Urgent' } },
          sortKey: null,
          archivedAt: null,
          createdAt: 1,
          updatedAt: 1,
        },
      },
      tagAssignmentsBySessionId,
      attentionStandingsBySessionId,
      folderAssignmentsBySessionId,
      orderEntriesByScopeKey: { 'group:group-main': orderEntries },
    };

    const includesSpy = vi.spyOn(Array.prototype, 'includes');
    const stringifySpy = vi.spyOn(JSON, 'stringify');
    try {
      const start = performance.now();
      const state = buildSessionOrganizationListViewState({ serverId, projection });
      const elapsedMs = performance.now() - start;
      const stringifyCalls = stringifySpy.mock.calls.length;
      const largeIncludesCalls = includesSpy.mock.contexts.filter(
        (ctx) => Array.isArray(ctx) && ctx.length >= 25,
      ).length;

      console.info(JSON.stringify({
        w39u4ViewStateBench: true,
        sessions: N,
        elapsedMs: Number(elapsedMs.toFixed(3)),
        stringifyCalls,
        largeIncludesCalls,
      }));

      expect(state.pinnedSessionKeysV1).toHaveLength(N);
      expect(state.sessionListGroupOrderV1['group-main']).toHaveLength(N);
      expect(state.sessionListGroupOrderV1['group-main']![0]).toBe(state.pinnedSessionKeysV1[0]);
      // Zero O(N^2) bucket.includes scans on ordered buckets
      expect(largeIncludesCalls).toBe(0);
      // Local mintSessionItemKey memoization cuts ~4,501 JSON.stringify calls to 1,500
      // (500 inside viewState.ts + 1,000 inside untouched sections.ts)
      expect(stringifyCalls).toBeLessThanOrEqual(N * 3 + 50);
    } finally {
      includesSpy.mockRestore();
      stringifySpy.mockRestore();
    }

    // Multi-server composition preserves merged order across servers
    const merged = buildSessionOrganizationListViewStateForServers({
      serverIds: ['home-1', 'home-2'],
      projectionsByServerId: { 'home-1': projection, 'home-2': null },
    });
    expect(merged.sessionListGroupOrderV1['group-main']).toHaveLength(N);
  });

  it('accumulates usage leader & agent trends for 100 leaders × 90 buckets in a single O(B×L) pass', () => {
    const K = 100;
    const B = 90;
    const timeline: UsageAnalyticsTimelineBucket[] = Array.from({ length: B }, (_, b) => ({
      bucketStartMs: b * 86_400_000,
      bucketEndMs: (b + 1) * 86_400_000,
      leaders: Array.from({ length: K }, (_, k) => ({
        key: `agent-${k % 25}:mode-${Math.floor(k / 25)}`,
        label: `Agent ${k}`,
        eventCount: 1,
        totalTokens: (b + 1) * (k + 1),
        totalCost: 0.01 * (k + 1),
      })),
    }));

    const filterSpy = vi.spyOn(Array.prototype, 'filter');
    const findSpy = vi.spyOn(Array.prototype, 'find');
    try {
      const t0 = performance.now();
      const leaderTrends = buildUsageLeaderTrends(timeline);
      const leaderMs = performance.now() - t0;

      const t1 = performance.now();
      const agentTrends = buildUsageAgentTrends(timeline);
      const agentMs = performance.now() - t1;

      const filterCalls = filterSpy.mock.calls.length;
      const findCalls = findSpy.mock.calls.length;

      console.info(JSON.stringify({
        w39u4UsageTrendsBench: true,
        leaders: K,
        buckets: B,
        leaderMs: Number(leaderMs.toFixed(3)),
        agentMs: Number(agentMs.toFixed(3)),
        filterCalls,
        findCalls,
      }));

      expect(Object.keys(leaderTrends)).toHaveLength(K);
      expect(Object.keys(agentTrends)).toHaveLength(25);
      expect(filterCalls).toBe(0);
      expect(findCalls).toBe(0);

      // Exact equivalence check against single-key reference
      expect(leaderTrends['agent-0:mode-0']).toEqual(buildUsageLeaderTrend(timeline, 'agent-0:mode-0'));
      // Agent 0 sums modes 0, 1, 2, 3 (keys 0, 25, 50, 75) -> bucket 0: 1 + 26 + 51 + 76 = 154
      expect(agentTrends['agent-0']![0]).toBe(1 + 26 + 51 + 76);
    } finally {
      filterSpy.mockRestore();
      findSpy.mockRestore();
    }

    // Duplicate key in one bucket: first entry wins even when its totalTokens is null (matches .find semantics)
    const dupTimeline: UsageAnalyticsTimelineBucket[] = [{
      bucketStartMs: 0,
      bucketEndMs: 1000,
      leaders: [
        { key: 'm1', label: 'M1', eventCount: 1, totalTokens: null, totalCost: null },
        { key: 'm1', label: 'M1', eventCount: 1, totalTokens: 42, totalCost: null },
      ],
    }];
    expect(buildUsageLeaderTrends(dupTimeline)).toEqual({
      m1: buildUsageLeaderTrend(dupTimeline, 'm1'),
    });
  });

  it('skips JSON.parse in projectBoardMembership and resolveBoardPruneMembership for 500 known board items', () => {
    const N = 500;
    const refs: BoardItemRefV1[] = Array.from({ length: N }, (_, i) => ({
      kind: 'session',
      qualifiedId: { serverId: 'home-a', id: `s-${i}` },
    }));
    const positionsByItemRef: WorkBoardV1['positionsByItemRef'] = Object.fromEntries(
      refs.map((ref, i) => [buildWorkBoardItemKeyV1(ref), { x: i * 10, y: i * 10 }]),
    );
    const unavailableRef: BoardItemRefV1 = { kind: 'session', qualifiedId: { serverId: 'home-off', id: 's-off' } };
    const unavailableKey = buildWorkBoardItemKeyV1(unavailableRef);
    const board: WorkBoardV1 = {
      ...createWorkBoardV1({ id: 'b-perf', name: 'Perf Board' }),
      source: { sections: ['needs_you'], picked: refs.slice(0, 50) },
      positionsByItemRef: { ...positionsByItemRef, [unavailableKey]: { x: 999, y: 999 } },
    };
    const isHomeMounted = (serverId: string) => serverId === 'home-a';

    const parseSpy = vi.spyOn(JSON, 'parse');
    try {
      const start = performance.now();
      const membership = projectBoardMembership(board, {
        isHomeMounted,
        sections: { needs_you: refs },
        filtered: undefined,
      });
      const elapsedMs = performance.now() - start;
      const projectParseCalls = parseSpy.mock.calls.length;

      parseSpy.mockClear();
      const prune = resolveBoardPruneMembership(board, membership, isHomeMounted);
      const pruneParseCalls = parseSpy.mock.calls.length;

      console.info(JSON.stringify({
        w39u4BoardMembershipBench: true,
        items: N,
        elapsedMs: Number(elapsedMs.toFixed(3)),
        projectParseCalls,
        pruneParseCalls,
      }));

      // All 500 mounted items + 1 unavailable placed item retained
      expect(membership.members).toHaveLength(N + 1);
      expect(membership.members[N]!.available).toBe(false);
      expect(membership.members[N]!.key).toBe(unavailableKey);
      expect(prune.unavailableServerIds).toEqual(['home-off']);
      // Only the 1 unknown/unavailable position key needed JSON.parse (not the 500 already in byKey)
      expect(projectParseCalls).toBe(1);
      expect(pruneParseCalls).toBe(0);
    } finally {
      parseSpy.mockRestore();
    }
  });

  it('skips redundant JSON.stringify and rendering normalization on 500 tool messages in selectToolApprovalRequestsForMessages', () => {
    const fixtureSession = { serverId: 'fixture-home', sessionId: 'fixture' };
    const makeArtifact = (index: number): Extract<DecryptedArtifact, { isDecrypted: true }> => {
      const approval = ApprovalRequestV1Schema.parse({
        v: 1,
        status: 'open',
        createdAtMs: 1,
        updatedAtMs: 1,
        createdBy: { surface: 'agent', sessionId: 'fixture' },
        actionId: 'skills.rules.set',
        actionArgs: { id: String(index), state: 'on' },
        summary: 'Change reach',
        origin: { kind: 'transcript_tool_call', sessionId: 'fixture', toolName: 'action_execute' },
      });
      return {
        id: `approval-${index}`,
        title: approval.summary,
        isDecrypted: true,
        headerVersion: 1,
        bodyVersion: 1,
        header: buildApprovalRequestArtifactHeaderV1(approval, { legacyServerId: fixtureSession.serverId }),
        body: JSON.stringify(approval),
        seq: index,
        createdAt: 1,
        updatedAt: 1,
      };
    };

    const requests: readonly OpenApprovalArtifactForSession[] = listTranscriptApprovalArtifactsForSession(
      Array.from({ length: 10 }, (_, i) => makeArtifact(i)),
      fixtureSession,
    );

    const messages = Array.from({ length: 500 }, (_, i) =>
      i < 5
        ? createToolCallMessageFixture({
            id: `msg-${i}`,
            tool: {
              ...createToolCallMessageFixture({ id: `base-${i}` }).tool,
              id: `tool-${i}`,
              name: 'mcp__happier__action_execute',
              input: { actionId: 'skills.rules.set', input: { id: String(i), state: 'on' } },
            },
          })
        : createToolCallMessageFixture({
            id: `msg-${i}`,
            tool: {
              ...createToolCallMessageFixture({ id: `base-${i}` }).tool,
              id: `tool-${i}`,
              name: 'Bash',
              input: { command: `echo "step ${i}" && ls -la /tmp` },
            },
          }),
    );

    const stringifySpy = vi.spyOn(JSON, 'stringify');
    try {
      const start = performance.now();
      const matched: OpenApprovalArtifactForSession[] = [];
      for (let i = 0; i < messages.length; i += 1) {
        const result = selectToolApprovalRequestsForMessages({
          requests,
          sessionId: 'fixture',
          rowId: `row-${i}`,
          messages: [messages[i]!],
        });
        matched.push(...result);
      }
      const elapsedMs = performance.now() - start;
      const stringifyCalls = stringifySpy.mock.calls.length;

      console.info(JSON.stringify({
        w39u4ToolApprovalBench: true,
        messages: 500,
        fallbackRequests: 10,
        matchedCount: matched.length,
        elapsedMs: Number(elapsedMs.toFixed(3)),
        stringifyCalls,
      }));

      expect(matched).toHaveLength(5);
      // 10 fallback approval inputs + 5 matching action_execute tools = 15 (NOT 510!)
      expect(stringifyCalls).toBeLessThanOrEqual(20);
    } finally {
      stringifySpy.mockRestore();
    }

    // Exact-only approvals (no fallback requests) perform 0 JSON.stringify calls across 500 messages
    const exactRequests = requests.map((req, i) => ({
      ...req,
      approval: {
        ...req.approval,
        origin: { ...req.approval.origin!, messageId: `msg-${i}` },
      },
    }));
    const exactSpy = vi.spyOn(JSON, 'stringify');
    try {
      let exactMatched = 0;
      for (let i = 0; i < messages.length; i += 1) {
        const res = selectToolApprovalRequestsForMessages({
          requests: exactRequests,
          sessionId: 'fixture',
          rowId: `exact-row-${i}`,
          messages: [messages[i]!],
        });
        exactMatched += res.length;
        for (const r of res) {
          expect(doesApprovalMatchToolCall({
            request: r,
            sessionId: 'fixture',
            messageId: messages[i]!.id,
            tool: messages[i]!.tool,
            normalizedToolName: messages[i]!.tool.name,
          })).toBe(true);
        }
      }
      expect(exactMatched).toBe(10);
      expect(exactSpy).not.toHaveBeenCalled();
    } finally {
      exactSpy.mockRestore();
    }
  });
});
