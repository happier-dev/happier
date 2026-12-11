import * as fs from 'node:fs';
import { Session } from 'node:inspector';
import { describe, expect, it, vi } from 'vitest';

import { findCatalogEntry } from '@/agent/catalog/registry';
import { readAgentCatalogSnapshot } from '@/agent/catalog/snapshot';
import { resolveAgentSkillsCapability } from '@/agent/skills/resolveAgentSkillsCapability';
import { resolveAgentToolsDelivery } from '@/agent/tools/happierTools/runtime/resolveAgentToolsDelivery';
import { preloadSessionRunner } from './sessionRunnerPreload';

type Coverage = { result: Array<{ functions: Array<{ functionName: string; ranges: Array<{ count: number }> }> }> };

// Precise coverage resets its counters on every take: a take before and after counts the run.
async function countBuiltInRegistryBuilds(run: () => unknown): Promise<number> {
  const inspector = new Session();
  const post = <R>(method: string, params?: Record<string, unknown>) => new Promise<R>((resolve, reject) => {
    inspector.post(method, params ?? {}, (error, result) => error ? reject(error) : resolve(result as R));
  });
  inspector.connect();
  try {
    await post('Profiler.enable');
    await post('Profiler.startPreciseCoverage', { callCount: true, detailed: false });
    await post('Profiler.takePreciseCoverage');
    await run();
    const coverage = await post<Coverage>('Profiler.takePreciseCoverage');
    return coverage.result.flatMap(script => script.functions)
      .filter(fn => fn.functionName === 'resolveBuiltInContributions')
      .reduce((sum, fn) => sum + (fn.ranges[0]?.count ?? 0), 0);
  } finally {
    await new Promise<void>(resolve => inspector.post('Profiler.stopPreciseCoverage', () => resolve()));
    inspector.disconnect();
  }
}

describe('session host runner preload (New Session intent hold)', () => {
  it('holds without projecting manifests, then reads only the selected Agent plugin', async () => {
    const open = vi.spyOn(fs, 'openSync');
    try {
      const declarations = () => open.mock.calls.flatMap(([path]) => {
        const parts = String(path).split(/[\\/]/);
        return parts.includes('bundled-plugin-manifests') && parts.at(-1)?.endsWith('.json')
          ? [parts.at(-1)] : [];
      });
      expect.soft(await countBuiltInRegistryBuilds(() => preloadSessionRunner())).toBe(0);
      expect.soft(declarations()).toEqual([]);
      const codex = findCatalogEntry('codex');
      expect(codex).toMatchObject({ id: 'codex', cliSubcommand: 'codex', skills: expect.any(Object) });
      // Codex references the Kimi and OpenAI Connected Account services.
      const selected = ['codex.json', 'kimi.json', 'openai.json'];
      expect.soft(declarations()).toEqual(selected);
      expect(findCatalogEntry('codex')).toBe(codex);
      expect(resolveAgentToolsDelivery('codex', codex ?? null)).toBe(codex?.toolDelivery);
      expect(resolveAgentSkillsCapability('codex')).toEqual(codex?.skills);
      expect.soft(declarations()).toEqual(selected);

      const full = readAgentCatalogSnapshot();
      expect(full.catalogEntriesById.codex).toMatchObject({ id: codex?.id, cliSubcommand: codex?.cliSubcommand });
      expect(full.catalogEntriesById.claude).toMatchObject({ id: 'claude' });
    } finally {
      open.mockRestore();
    }
  }, 120_000);
});
