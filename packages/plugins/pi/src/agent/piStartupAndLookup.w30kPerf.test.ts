import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AgentRuntimeContext } from '@happier-dev/plugin-sdk/agents/runtime';

const lookupProbe = vi.hoisted(() => ({
  inFlight: 0,
  peakConcurrent: 0,
  delayMs: 0,
  reset() {
    this.inFlight = 0;
    this.peakConcurrent = 0;
    this.delayMs = 0;
  },
}));

vi.mock('@happier-dev/plugin-sdk/sessions/file-stores', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@happier-dev/plugin-sdk/sessions/file-stores')>();
  return {
    ...actual,
    findNewestSessionFileInDir: async (params: Parameters<typeof actual.findNewestSessionFileInDir>[0]) => {
      lookupProbe.inFlight += 1;
      if (lookupProbe.inFlight > lookupProbe.peakConcurrent) {
        lookupProbe.peakConcurrent = lookupProbe.inFlight;
      }
      try {
        if (lookupProbe.delayMs > 0) {
          await new Promise((resolve) => setTimeout(resolve, lookupProbe.delayMs));
        }
        return await actual.findNewestSessionFileInDir(params);
      } finally {
        lookupProbe.inFlight -= 1;
      }
    },
  };
});

import { PI_QUALIFIED_CONNECTED_ACCOUNT_PURPOSES } from './auth/services/qualifiedPurposes.js';
import { preparePiQualifiedConnectedAccounts } from './runtime/qualifiedConnectedAccounts.js';
import { findPiSessionFileForId } from './sessionFiles.js';

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe('Pi startup materialization and resume lookup W30-K cost contracts', () => {
  it('materializes multiple bound Connected Account purposes concurrently while preserving deterministic auth and env output', async () => {
    const agentDir = await mkdtemp(join(tmpdir(), 'happier-pi-materialize-w30k-'));
    roots.push(agentDir);

    const boundPurposes = new Map(
      PI_QUALIFIED_CONNECTED_ACCOUNT_PURPOSES
        .filter((row) => 'environmentKeys' in row.native && row.purpose !== 'anthropic-api-key')
        .map((row) => [row.purpose, row]),
    );
    expect(boundPurposes.size).toBeGreaterThanOrEqual(5);

    let inFlightMaterialize = 0;
    let peakConcurrentMaterialize = 0;

    type Accounts = AgentRuntimeContext['services']['connectedAccounts'];
    const accounts: Pick<Accounts, 'getBinding' | 'materialize' | 'watch'> = {
      async getBinding(purpose) {
        const row = boundPurposes.get(purpose);
        if (!row) return null;
        return {
          purpose,
          service: row.service,
          account: { service: row.service, accountId: `acct-${purpose}` },
          target: { kind: 'account', displayName: `Account ${purpose}` },
        };
      },
      async materialize(purpose) {
        const row = boundPurposes.get(purpose);
        if (!row || !('environmentKeys' in row.native)) {
          throw new Error(`Unexpected materialize for ${purpose}`);
        }
        inFlightMaterialize += 1;
        if (inFlightMaterialize > peakConcurrentMaterialize) {
          peakConcurrentMaterialize = inFlightMaterialize;
        }
        try {
          await new Promise((resolve) => setTimeout(resolve, 12));
          const env: Record<string, string> = {
            [row.native.apiKeyEnvironmentKey]: `token-${purpose}`,
          };
          if ('baseUrlEnvironmentKey' in row.native) {
            env[row.native.baseUrlEnvironmentKey] = 'https://api.kimi.com/coding/v1';
          }
          return { kind: 'environment', env };
        } finally {
          inFlightMaterialize -= 1;
        }
      },
      watch(_purpose, listener) {
        void listener({ kind: 'resync', authorityChanged: false });
        return { dispose() {} };
      },
    };

    const prepared = await preparePiQualifiedConnectedAccounts({
      launchEnvironment: { values: { PI_CODING_AGENT_DIR: agentDir }, unset: [] },
      request: {
        kind: 'create',
        configuration: {
          model: { value: 'openai/gpt-5.4', updatedAtMs: 1 },
          mode: { value: null, updatedAtMs: 0 },
          permissionIntent: { value: 'read-only', updatedAtMs: 0 },
          options: {},
        },
      },
      context: {
        signal: new AbortController().signal,
        services: { connectedAccounts: accounts },
      },
    });

    try {
      expect(peakConcurrentMaterialize).toBeGreaterThanOrEqual(4);
      expect(prepared.launchEnvironment.values.OPENAI_API_KEY).toBe('token-openai-api-key');
      expect(prepared.launchEnvironment.values.XAI_API_KEY).toBe('token-xai-api-key');
      expect(prepared.launchEnvironment.values.GEMINI_API_KEY).toBe('token-gemini');
      const authJson = JSON.parse(await readFile(join(agentDir, 'auth.json'), 'utf8')) as Record<string, unknown>;
      expect(authJson.openai).toEqual({ type: 'api_key', key: 'token-openai-api-key' });
      expect(authJson['github-copilot']).toEqual({ type: 'oauth', refresh: 'token-github-copilot', access: '', expires: 0 });
    } finally {
      await prepared.dispose();
    }
  });

  it('searches Pi resume roots with bounded concurrency while preserving deterministic first-root precedence', async () => {
    const base = await mkdtemp(join(tmpdir(), 'happier-pi-roots-w30k-'));
    roots.push(base);

    const sessionId = 'pi-resume-target';
    const searchRoots: string[] = [];
    for (let i = 0; i < 16; i += 1) {
      const dir = join(base, `root-${String(i).padStart(2, '0')}`);
      await mkdir(dir, { recursive: true });
      searchRoots.push(dir);
      if (i === 10 || i === 14) {
        await writeFile(join(dir, `2026-10-20T10-00-00-000Z_${sessionId}.jsonl`), '{}\n');
      }
    }

    lookupProbe.reset();
    lookupProbe.delayMs = 10;

    const found = await findPiSessionFileForId({
      sessionId,
      roots: searchRoots,
    });

    expect(found).toContain('root-10');
    expect(lookupProbe.peakConcurrent).toBeGreaterThanOrEqual(3);
    expect(lookupProbe.peakConcurrent).toBeLessThanOrEqual(8);
  });
});
