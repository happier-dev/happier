import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';
import type { SessionRuntimeIssueV1 } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';

import {
  listRealCliAgentIds,
  readRealCliSelection,
  REAL_CLI_CHECK_MODELS,
  realCliDaemonEnv,
  resolveCheckModelId,
  selectRealCliAgentIds,
} from '../../src/testkit/providers/realCli/agents';
import { assertCheckedRoute, isMissingAccount, readUnavailableStatus, summarizeRealCliOutcomes, writeRealCliOutcomes, type RealCliOutcome } from '../../src/testkit/providers/realCli/outcome';

const authIssue: SessionRuntimeIssueV1 = {
  v: 1, scope: 'primary_session', status: 'failed', code: 'provider_endpoint_auth_required', source: 'auth_error', occurredAt: 1,
};
const outcome = (agentId: string, status: RealCliOutcome['status']): RealCliOutcome => ({ agentId, status, detail: `${agentId} detail` });

describe('real CLI check selection', () => {
  it('has one entry for every catalog Agent that holds a conversation, and no other', () => {
    expect(Object.keys(REAL_CLI_CHECK_MODELS).sort()).toEqual(listRealCliAgentIds().sort());
    expect(listRealCliAgentIds()).toEqual(expect.arrayContaining(['claude', 'codex', 'cursor', 'muse', 'copilot', 'kiro', 'ohMyPi']));
    expect(listRealCliAgentIds()).not.toContain('custom-acp');
    expect(listRealCliAgentIds()).not.toContain('coderabbit');
  });

  it('selects all, one or several, and refuses an unknown Agent', () => {
    expect(selectRealCliAgentIds('all')).toEqual(listRealCliAgentIds());
    expect(selectRealCliAgentIds('cursor, codex')).toEqual(['codex', 'cursor']);
    expect(() => selectRealCliAgentIds('codex,nobody')).toThrow(/nobody/);
    expect(() => selectRealCliAgentIds(',')).toThrow(/none named/);
  });

  it('is skipped only when nobody asked for it', () => {
    expect(readRealCliSelection({ HAPPIER_E2E_REAL_CLI_JOURNEY: 'neither' })).toBeNull();
    expect(readRealCliSelection({ HAPPIER_E2E_REAL_CLI_CHECK: ' all ' })).toEqual({ chosen: listRealCliAgentIds(), journeys: ['session', 'run'], all: true });
    expect(readRealCliSelection({ HAPPIER_E2E_REAL_CLI_CHECK: 'codex', HAPPIER_E2E_REAL_CLI_JOURNEY: 'run' }))
      .toEqual({ chosen: ['codex'], journeys: ['run'], all: false });
    expect(() => readRealCliSelection({ HAPPIER_E2E_REAL_CLI_CHECK: ' ' })).toThrow(/none named/);
    expect(() => readRealCliSelection({ HAPPIER_E2E_REAL_CLI_CHECK: 'codex', HAPPIER_E2E_REAL_CLI_JOURNEY: 'neither' })).toThrow(/neither session nor run/);
  });

  it('starts the daemon with the default Codex and OpenCode routes', () => {
    const inherited = {
      HAPPIER_CODEX_BACKEND_MODE: 'acp', CODEX_BACKEND_MODE: 'acp',
      HAPPIER_OPENCODE_BACKEND_MODE: 'acp', CLAUDE_CONFIG_DIR: '/claude',
    };
    expect({ ...inherited, ...realCliDaemonEnv(inherited) }).toMatchObject({
      HAPPIER_CODEX_BACKEND_MODE: undefined, CODEX_BACKEND_MODE: undefined,
      HAPPIER_OPENCODE_BACKEND_MODE: undefined, HAPPIER_CLAUDE_CONFIG_DIR: '/claude',
    });
  });

  it('uses the low-cost model unless the environment names one', async () => {
    const readModels = async () => [{ id: 'large', costTier: 'standard' }, { id: 'small', costTier: 'low' }];
    const resolve = (agentId: 'codex' | 'cursor' | 'gemini', env: Record<string, string> = {}) => resolveCheckModelId({ agentId, env, readModels });
    await expect(resolve('codex')).resolves.toBe('small');
    await expect(resolve('gemini')).resolves.toBe('gemini-2.5-flash-lite');
    await expect(resolve('cursor')).resolves.toBeNull();
    await expect(resolve('codex', { HAPPIER_E2E_PROVIDER_MODELS: 'cursor=a,codex=b' })).resolves.toBe('b');
    await expect(resolve('codex', { HAPPIER_E2E_PROVIDER_MODEL_CODEX: 'c', HAPPIER_E2E_PROVIDER_MODELS: 'codex=b' })).resolves.toBe('c');
    await expect(resolveCheckModelId({ agentId: 'codex', env: {}, readModels: async () => [{ id: 'large' }] })).rejects.toThrow(/no low-cost model/);
  });
});

describe('real CLI check result', () => {
  it('separates a missing CLI, a missing account and an unsupported computer from an Agent that can run', () => {
    expect((['needsSignIn', 'notInstalled', 'unsupported', 'ready', 'unknown'] as const).map(readUnavailableStatus))
      .toEqual(['no account', 'not installed', 'not supported', null, null]);
  });

  it('reads a sign-in refusal as no account only when the Agent could not report its sign-in', () => {
    expect(isMissingAccount('unknown', authIssue)).toBe(true);
    expect(isMissingAccount('ready', authIssue)).toBe(false);
    expect(isMissingAccount('unknown', { ...authIssue, source: 'stream_error' })).toBe(false);
    expect(isMissingAccount('unknown', null)).toBe(false);
  });

  it('accepts Codex only through its app server', () => {
    expect(() => assertCheckedRoute('codex', 'appServer')).not.toThrow();
    expect(() => assertCheckedRoute('codex', 'acp')).toThrow(/acp/);
    expect(() => assertCheckedRoute('codex', undefined)).toThrow(/not recorded/);
    expect(() => assertCheckedRoute('cursor', undefined)).not.toThrow();
  });

  it('writes Run outcomes alongside Session outcomes and identifies a missing Run route', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'real-cli-outcomes-'));
    const session = { ...outcome('codex', 'passed'), route: 'appServer' };
    const recordedRun = { ...outcome('codex', 'passed'), route: 'appServer' };
    const unrecordedRun = outcome('muse', 'passed');
    const failedRun = outcome('kiro', 'failed');
    try {
      await writeRealCliOutcomes(dir, 'session', [session]);
      await writeRealCliOutcomes(dir, 'run', [recordedRun, unrecordedRun, failedRun]);
      expect(JSON.parse(await readFile(join(dir, 'session-results.json'), 'utf8'))).toEqual([session]);
      expect(JSON.parse(await readFile(join(dir, 'run-results.json'), 'utf8'))).toEqual([
        recordedRun,
        { ...unrecordedRun, route: null, detail: expect.stringContaining('route not recorded') },
        { ...failedRun, route: null, detail: expect.stringContaining('route not recorded') },
      ]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('succeeds only when nothing failed and at least one Agent ran', () => {
    const ok = (...outcomes: RealCliOutcome[]) => summarizeRealCliOutcomes(outcomes, outcomes.map(({ agentId }) => agentId), { all: true }).ok;
    expect(ok(outcome('codex', 'passed'), outcome('muse', 'no account'), outcome('kiro', 'not installed'))).toBe(true);
    expect(ok(outcome('codex', 'passed'), outcome('muse', 'failed'))).toBe(false);
    expect(ok(outcome('muse', 'no account'), outcome('kiro', 'not installed'))).toBe(false);
    expect(ok()).toBe(false);
  });

  it('fails when an Agent named for the check did not run', () => {
    const outcomes = [outcome('codex', 'passed'), outcome('muse', 'no account')];
    expect(summarizeRealCliOutcomes(outcomes, ['codex', 'muse']).ok).toBe(false);
    expect(summarizeRealCliOutcomes(outcomes.slice(0, 1), ['codex']).ok).toBe(true);
  });

  it('fails when a chosen Agent has no result at all, also among all', () => {
    for (const options of [{}, { all: true }]) {
      const { ok, table } = summarizeRealCliOutcomes([outcome('codex', 'passed')], ['codex', 'muse'], options);
      expect(ok).toBe(false);
      expect(table).toContain('Checked 1 of 2. NOT checked: muse (not run)');
    }
  });

  it('says how many Agents were checked and names the others with their reason', () => {
    const { table } = summarizeRealCliOutcomes([outcome('codex', 'passed'), outcome('muse', 'no account'), outcome('kiro', 'not installed')], ['codex', 'muse', 'kiro'], { all: true });
    expect(table).toContain('Checked 1 of 3. NOT checked: muse (no account), kiro (not installed)');
  });

  it('names every Agent with its result in the closing table', () => {
    const { table } = summarizeRealCliOutcomes([outcome('codex', 'passed'), outcome('muse', 'no account')], ['codex', 'muse'], { all: true });
    expect(table).toMatch(/codex\s+passed\s+codex detail/);
    expect(table).toMatch(/muse\s+no account\s+muse detail/);
    expect(table).toContain('1 passed, 0 failed, 1 no account, 0 not installed, 0 not supported');
  });
});
