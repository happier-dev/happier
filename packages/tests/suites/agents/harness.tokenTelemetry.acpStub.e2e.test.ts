import { readFile, rm, mkdtemp } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import { describe, expect, it, vi } from 'vitest';

import { extractToolTraceFixturesFromJsonlLines } from '../../../../apps/cli/src/agent/tools/trace/extractToolTraceFixtures';
import { validateNormalizedToolFixturesV2 } from '../../src/testkit/providers/toolSchemas/validateToolSchemas';
import { hasTraceForKey } from '../../src/testkit/providers/satisfaction/traceSatisfaction';

import { diffProviderBaseline, projectProviderFixtureExamples } from '../../src/testkit/providers/baselines';
import { shapeOf } from '../../src/testkit/providers/shape';
import { providerTraceSourceMatches } from '../../src/testkit/providers/harness/providerTraceProtocolMatcher';
import { runProviderContractMatrix } from '../../src/testkit/providers/harness';

type LedgerEntry = {
  providerId: string;
  source: string;
  tokens: Record<string, number>;
};

it('validates a qualified result against a legacy provider baseline', () => {
  const source = { protocol: 'acp', agent: { pluginId: 'happier.agent.codex', localId: 'codex' } } as const;
  const event = { v: 2, source, sessionId: 'trace-session', ts: 1, direction: 'outbound' } as const;
  const name = 'mcp__fixture__ping';
  const meta = { v: 3, ...source, rawToolName: name, canonicalToolName: name };
  const events = [
    { ...event, kind: 'tool-call', payload: { callId: 'ping', name, input: { _happier: meta } } },
    { ...event, kind: 'tool-result', payload: { callId: 'ping', output: { _happier: meta } } },
  ];
  const fixtures = extractToolTraceFixturesFromJsonlLines(events.map(entry => JSON.stringify(entry)));
  expect(validateNormalizedToolFixturesV2({ fixturesExamples: fixtures.examples })).toEqual({ ok: true });
  const qualifiedKey = `acp/happier.agent.codex/codex/tool-result/${name}`;
  const legacyKey = `acp/codex/tool-result/${name}`;
  expect(hasTraceForKey(events, qualifiedKey)).toBe(true);
  expect(hasTraceForKey(events.slice(0, 1), qualifiedKey)).toBe(false);
  expect(hasTraceForKey(events, legacyKey)).toBe(true);

  const legacyMeta = { v: 2, protocol: 'acp', provider: 'codex', rawToolName: name, canonicalToolName: name };
  const observedExamples = projectProviderFixtureExamples(fixtures.examples);
  expect(diffProviderBaseline({
    baseline: {
      v: 1, providerId: 'codex', scenarioId: 'fixture', createdAt: '2026-01-01',
      fixtureKeys: [`acp/codex/tool-call/${name}`, legacyKey],
      shapesByKey: { [legacyKey]: shapeOf({ callId: 'ping', output: { _happier: legacyMeta } }) },
    },
    observedFixtureKeys: Object.keys(observedExamples),
    observedExamples,
    allowExtraKeys: false,
  })).toEqual({ ok: true });

  const provider = { id: 'codex_acp_stub', protocol: 'acp', traceProvider: 'codex' } as const;
  expect(providerTraceSourceMatches(events[0], provider)).toBe(true);
  expect(providerTraceSourceMatches({
    ...events[0], source: { ...source, agent: { ...source.agent, pluginId: 'example.agent.codex' } },
  }, provider)).toBe(false);
});

describe('providers harness: token telemetry (acp stub provider)', () => {
  const providersEnabled = (process.env.HAPPIER_E2E_PROVIDERS ?? '').toString().trim() === '1';
  const stubEnabled = (process.env.HAPPIER_E2E_PROVIDER_CODEX_ACP_STUB ?? '').toString().trim() === '1';

  it.skipIf(!(providersEnabled && stubEnabled))(
    'captures token telemetry entries with tokens for an ACP provider',
    async () => {
      const tempDir = await mkdtemp(join(tmpdir(), 'happier-providers-token-ledger-'));
      const ledgerPath = join(tempDir, 'provider-token-ledger.v1.json');
      await rm(ledgerPath, { force: true }).catch(() => undefined);

      vi.stubEnv('HAPPIER_E2E_PROVIDER_TOKEN_LEDGER_PATH', ledgerPath);
      try {
        const res = await runProviderContractMatrix({ providerIds: ['codex_acp_stub'], scenarioIds: ['acp_stub_usage_update'] });
        if (!res.ok) throw new Error(res.error);
        expect(res.ok).toBe(true);

        expect(existsSync(ledgerPath)).toBe(true);
        const raw = await readFile(ledgerPath, 'utf8');
        const parsed = JSON.parse(raw) as { entries?: unknown };
        const entries = Array.isArray(parsed.entries) ? (parsed.entries as LedgerEntry[]) : [];

        const stubEntries = entries.filter((entry) => entry.providerId === 'codex_acp_stub');
        expect(stubEntries.length).toBeGreaterThan(0);

        const withTokens = stubEntries.filter((entry) => (entry.tokens?.total ?? 0) > 0);
        expect(withTokens.length).toBeGreaterThan(0);
      } finally {
        vi.unstubAllEnvs();
      }
    },
    900_000,
  );
});
