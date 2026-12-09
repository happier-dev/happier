import { describe, expect, it } from 'vitest';
import { buildUsageCoachRemedies, type UsageCoachRemedySession } from './buildUsageCoachRemedies.js';
import type { UsageCoachFinding } from './coachFinding.js';
import type { UsageMcpBindingUsage } from './usageMcpBindingUsage.js';
import type { McpServerCatalogSnapshotV1 } from '../../mcp/servers/serverCatalogV1.js';
import { buildBackendTargetKeyV2 } from '../../backends/targets/backendTargetRefV2.js';
import type { AgentExecutionTargetV1 } from '../../agents/executionTargetV1.js';
import { SessionModelSelectionIntentV1Schema } from '../../providers/selection/v1.js';

function countArrayReads<T>(arr: readonly T[]): { proxy: readonly T[]; getReads: () => number } {
  let reads = 0;
  const proxy = new Proxy(arr as T[], {
    get(target, prop, receiver) {
      if (typeof prop === 'string' && /^\d+$/.test(prop)) {
        reads += 1;
      }
      return Reflect.get(target, prop, receiver);
    },
  });
  return { proxy, getReads: () => reads };
}

function makeBaseFinding(overrides: Partial<UsageCoachFinding>): UsageCoachFinding {
  return {
    detectorId: 'mcp_overhead',
    evidenceKey: 'ev-key',
    queryKey: 'query',
    period: { startMs: 100, endMs: 200 },
    asOfMs: 200,
    currentness: 'current',
    coverage: 'complete',
    severity: 'warning',
    classification: 'cost_linked',
    basis: {
      method: 'observed',
      kind: 'observation',
      citations: [{ url: 'https://example.com', sourceKind: 'vendor_docs', asOf: '2026-01-01' }],
      limitations: [],
      advice: [],
    },
    summaryCode: 'unused_mcp_binding_observed',
    evidence: [{ kind: 'mcp_usage', id: 'ev-0', observedAtMs: 150 }],
    measurements: [],
    remedy: null,
    action: null,
    state: { dismissed: false, snoozedUntilMs: null, applied: null },
    ...overrides,
  };
}

describe('buildUsageCoachRemedies cost contract (W39-P1)', () => {
  it('eliminates O(F*M*E) and O(F*B*C) linear scans in mcp_overhead via pre-indexed maps', () => {
    const F = 100;
    const M = 200;
    const findings: UsageCoachFinding[] = [];
    const mcpUsageRaw: UsageMcpBindingUsage[] = [];
    const sessions: UsageCoachRemedySession[] = [];
    const servers = [];
    const bindings = [];

    for (let i = 0; i < M; i += 1) {
      const serverId = `server-${i}`;
      const bindingId = `binding-${i}`;
      const sessionId = `session-${i}`;
      const evidenceId = `ev-${i}`;
      servers.push({
        id: serverId,
        name: `srv-${i}`,
        transport: 'stdio' as const,
        stdio: { command: 'cmd', args: [] },
        env: {},
        createdAt: 1,
        updatedAt: 10 + i,
      });
      bindings.push({
        id: bindingId,
        serverId,
        enabled: true,
        target: { t: 'allMachines' as const },
        agentId: 'codex',
        createdAt: 1,
        updatedAt: 20 + i,
      });
      sessions.push({
        id: sessionId,
        serverId: 'home',
        active: false,
        access: { capabilities: { submitAgentInput: true } },
        ownerMetadata: i === 0 ? { mcpSelectionV1: { v: 1, forceIncludeServerIds: [serverId] } } : {},
        agentTarget: null,
      });
      mcpUsageRaw.push({
        v: 2,
        evidenceId,
        sessionId,
        turnId: `turn-${i}`,
        observedAtMs: 150,
        window: { startMs: 100, endMs: 150 },
        coverage: 'complete',
        bindings: [
          {
            serverId,
            bindingId,
            serverRevision: 10 + i,
            bindingRevision: 20 + i,
            catalogRevision: 40,
            toolCallCount: 0,
            schemaBytes: null,
          },
        ],
      });
    }

    for (let i = 0; i < F; i += 1) {
      findings.push(
        makeBaseFinding({
          evidenceKey: `ev-key-${i}`,
          evidence: [{ kind: 'mcp_usage', id: `ev-${i}`, observedAtMs: 150 }],
        }),
      );
    }

    const mcpUsageTracked = countArrayReads(mcpUsageRaw);
    const bindingsTracked = countArrayReads(bindings);
    const serversTracked = countArrayReads(servers);

    const mcpCatalog = {
      status: 'ready',
      authority: 'active',
      revision: 40,
      diagnostics: [],
      catalog: {
        v: 1 as const,
        servers: serversTracked.proxy as typeof servers,
        bindings: bindingsTracked.proxy as typeof bindings,
      },
    } satisfies McpServerCatalogSnapshotV1;

    const remedies = buildUsageCoachRemedies({
      findings,
      composition: [],
      mcpUsage: mcpUsageTracked.proxy,
      mcpCatalog,
      sessions,
      serverId: 'home',
    });

    // i=0 is excluded by forceIncludeServerIds, i=1..99 produce 99 remedies.
    expect(remedies).toHaveLength(F - 1);
    expect(remedies[0]!.remedy).toMatchObject({ kind: 'mcp_binding', bindingId: 'binding-1', serverId: 'server-1' });
    expect(remedies[remedies.length - 1]!.remedy).toMatchObject({
      kind: 'mcp_binding',
      bindingId: `binding-${F - 1}`,
      serverId: `server-${F - 1}`,
    });

    // Linear indexing contract: each array scanned at most once (+ direct index lookups), NOT O(F*M) or O(F*B).
    // Before fix: mcpUsage ~20,000 reads, bindings ~5,050 reads, servers ~5,050 reads (total >30,000).
    expect(mcpUsageTracked.getReads()).toBeLessThanOrEqual(M * 3);
    expect(bindingsTracked.getReads()).toBeLessThanOrEqual(M * 2);
    expect(serversTracked.getReads()).toBeLessThanOrEqual(M * 2);
  });

  it('hoists createStoredReadSchema(SessionModelSelectionIntentV1Schema) out of the per-finding loop', () => {
    const F = 80;
    const findings: UsageCoachFinding[] = [];
    const sessions: UsageCoachRemedySession[] = [];
    const agentTarget: AgentExecutionTargetV1 = { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } };
    const agentTargetKey = buildBackendTargetKeyV2(agentTarget);

    for (let i = 0; i < F; i += 1) {
      const sessionId = `model-session-${i}`;
      sessions.push({
        id: sessionId,
        serverId: 'home',
        active: false,
        access: { capabilities: { submitAgentInput: true } },
        ownerMetadata: {
          modelSelectionIntentV1: {
            v: 1,
            updatedAt: 1000 + i,
            selection: {
              agentTargetKey,
              providerConnectionId: null,
              modelId: 'gpt-5',
            },
          },
        },
        agentTarget,
      });
      findings.push(
        makeBaseFinding({
          detectorId: 'model_misfit',
          summaryCode: 'comparable_completed_request_cost_difference',
          evidenceKey: `model-ev-key-${i}`,
          evidence: [{ kind: 'model_comparison', id: `mc-${i}`, observedAtMs: 150 }],
          modelComparison: {
            basis: 'matched_completed_host_request_v1',
            sessionId,
            agentTargetKey,
            providerConnectionId: null,
            modelId: 'gpt-5',
            candidateModelId: 'gpt-5-mini',
            modelTurnId: `t1-${i}`,
            candidateTurnId: `t2-${i}`,
            requestKey: `rk-${i}`,
            requestScopeKey: `rsk-${i}`,
            modelCost: 2,
            candidateCost: 1,
            currency: 'USD',
            costKind: 'estimated',
          },
        }),
      );
    }

    // Track WeakMap.prototype.get calls triggered by createStoredReadSchema per finding.
    // Warm up once first so lazy Zod initialization does not skew the count.
    const warm = buildUsageCoachRemedies({
      findings: findings.slice(0, 1),
      composition: [],
      sessions,
      serverId: 'home',
      accountId: 'acct-1',
    });
    expect(warm).toHaveLength(1);

    const origWeakMapGet = WeakMap.prototype.get;
    let weakMapGets = 0;
    WeakMap.prototype.get = function (key: WeakKey) {
      if (key === SessionModelSelectionIntentV1Schema) {
        weakMapGets += 1;
      }
      return origWeakMapGet.call(this, key);
    };
    try {
      const remedies = buildUsageCoachRemedies({
        findings,
        composition: [],
        sessions,
        serverId: 'home',
        accountId: 'acct-1',
      });
      expect(remedies).toHaveLength(F);
      expect(remedies[0]!.remedy).toMatchObject({ kind: 'model', modelId: 'gpt-5-mini' });
    } finally {
      WeakMap.prototype.get = origWeakMapGet;
    }

    // Without hoisting, createStoredReadSchema runs WeakMap.get(SessionModelSelectionIntentV1Schema) >= 80 times.
    // With lazy module singleton, createStoredReadSchema is NOT invoked again after warmup (0 reads).
    expect(weakMapGets).toBe(0);
  });
});
