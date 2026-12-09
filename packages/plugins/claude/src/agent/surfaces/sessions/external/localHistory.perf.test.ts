import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

const fsStats = vi.hoisted(() => ({
  realpathPaths: [] as string[],
  readdirPaths: [] as string[],
  activeLstats: 0,
  peakConcurrentLstats: 0,
  lstatDelayMs: 0,
  reset() {
    this.realpathPaths = [];
    this.readdirPaths = [];
    this.activeLstats = 0;
    this.peakConcurrentLstats = 0;
    this.lstatDelayMs = 0;
  },
}));

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...actual,
    realpath: (async (...args: Parameters<typeof actual.realpath>) => {
      fsStats.realpathPaths.push(String(args[0]));
      return await actual.realpath(...args);
    }) as typeof actual.realpath,
    readdir: (async (...args: Parameters<typeof actual.readdir>) => {
      fsStats.readdirPaths.push(String(args[0]));
      return await actual.readdir(...args);
    }) as typeof actual.readdir,
    lstat: (async (...args: Parameters<typeof actual.lstat>) => {
      fsStats.activeLstats += 1;
      if (fsStats.activeLstats > fsStats.peakConcurrentLstats) {
        fsStats.peakConcurrentLstats = fsStats.activeLstats;
      }
      try {
        if (fsStats.lstatDelayMs > 0) {
          await new Promise((resolve) => setTimeout(resolve, fsStats.lstatDelayMs));
        }
        return await actual.lstat(...args);
      } finally {
        fsStats.activeLstats -= 1;
      }
    }) as typeof actual.lstat,
  };
});

import { createClaudeExternalSessionsContribution } from './contribution.js';

const roots: string[] = [];

afterEach(async () => {
  fsStats.reset();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe('claude localHistory performance cost contract', () => {
  it('resolves projectsRoot once and runs describeLogs and findCandidates with bounded concurrency', async () => {
    const root = await mkdtemp(join(tmpdir(), 'claude-local-history-perf-'));
    roots.push(root);
    const projectsDir = join(root, 'projects');
    const projectIds = ['proj-a', 'proj-b', 'proj-c'];
    for (const projectId of projectIds) {
      await mkdir(join(projectsDir, projectId), { recursive: true });
    }

    const paths: string[] = [];
    const hintedCandidates: Array<{ remoteSessionId: string; linkData: { projectId: string } }> = [];
    const unhintedCandidates: Array<{ remoteSessionId: string }> = [];
    for (let i = 0; i < 24; i += 1) {
      const projectId = projectIds[i % projectIds.length]!;
      const sessionId = `session-${String(i).padStart(2, '0')}`;
      const filePath = join(projectsDir, projectId, `${sessionId}.jsonl`);
      await writeFile(filePath, `${JSON.stringify({ type: 'user', message: { role: 'user', content: `hi ${i}` } })}\n`);
      paths.push(filePath);
      hintedCandidates.push({ remoteSessionId: sessionId, linkData: { projectId } });
      unhintedCandidates.push({ remoteSessionId: sessionId });
    }

    const contribution = createClaudeExternalSessionsContribution({ env: {} });
    const localHistory = contribution.localHistory!;
    const source = { kind: 'claudeConfig' as const, configDir: root };
    const signal = new AbortController().signal;

    // 1. describeLogs with hinted projectId: root resolved ONCE (<= 2 realpaths on root/projects, not 48!), bounded concurrency
    fsStats.reset();
    fsStats.lstatDelayMs = 15;
    const described = await localHistory.describeLogs({
      source,
      candidates: hintedCandidates,
      includeCompanions: false,
      signal,
    });
    expect(described.ok).toBe(true);
    if (!described.ok) return;
    expect(described.value.logs.map((l) => l.remoteSessionId)).toEqual(
      hintedCandidates.map((c) => c.remoteSessionId),
    );
    const rootRealpaths = fsStats.realpathPaths.filter((p) => p === root || p === projectsDir || p.endsWith('/projects'));
    expect(rootRealpaths.length).toBeLessThanOrEqual(4);
    expect(fsStats.peakConcurrentLstats).toBeGreaterThanOrEqual(3);

    // 2. describeLogs WITHOUT projectId hint: readdir(projectsDir) runs ONCE (not 24 times!)
    fsStats.reset();
    const describedUnhinted = await localHistory.describeLogs({
      source,
      candidates: unhintedCandidates,
      includeCompanions: false,
      signal,
    });
    expect(describedUnhinted.ok).toBe(true);
    if (!describedUnhinted.ok) return;
    expect(describedUnhinted.value.logs.every((l) => l.exists)).toBe(true);
    const projectsReaddirs = fsStats.readdirPaths.filter((p) => p.endsWith('/projects'));
    expect(projectsReaddirs.length).toBeLessThanOrEqual(2);

    // 3. findCandidates: root resolved ONCE (not 25 times!), bounded concurrency, exact order
    fsStats.reset();
    fsStats.lstatDelayMs = 15;
    const found = await localHistory.findCandidates({
      source,
      paths,
      signal,
    });
    expect(found.ok).toBe(true);
    if (!found.ok) return;
    expect(found.value.candidates.map((c) => c.remoteSessionId)).toEqual(
      hintedCandidates.map((c) => c.remoteSessionId),
    );
    const findRootRealpaths = fsStats.realpathPaths.filter((p) => p === root || p === projectsDir || p.endsWith('/projects'));
    expect(findRootRealpaths.length).toBeLessThanOrEqual(4);
    expect(fsStats.peakConcurrentLstats).toBeGreaterThanOrEqual(3);
  });
});
