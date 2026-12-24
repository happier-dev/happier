import { readFile, rm, mkdtemp } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import { describe, expect, it, vi } from 'vitest';

import { runProviderContractMatrix } from '../../src/testkit/providers/harness';

type LedgerEntry = {
  providerId: string;
  source: string;
  tokens: Record<string, number>;
};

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
