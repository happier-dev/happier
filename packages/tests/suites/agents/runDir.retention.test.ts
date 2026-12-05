import { mkdtempSync, mkdirSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import { afterEach, describe, expect, it } from 'vitest';

import { createRunDirs } from '../../src/testkit/runDir';

const createdRoots: string[] = [];

function makeTempRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'happy-rundir-retention-'));
  createdRoots.push(root);
  return root;
}

function listRunDirs(root: string): string[] {
  return readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
}

describe('createRunDirs retention', () => {
  afterEach(() => {
    for (const root of createdRoots.splice(0)) {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('removes expired runs across labels while retaining recent captures', () => {
    const root = makeTempRoot();

    const old = new Date(Date.now() - 49 * 60 * 60 * 1000);
    for (const name of ['old-providers-aaaa1111', 'old-smoke-bbbb2222', 'recent-providers-cccc3333']) {
      mkdirSync(join(root, name), { recursive: true });
      if (name.startsWith('old-')) utimesSync(join(root, name), old, old);
    }

    createRunDirs({ runLabel: 'providers', logsDir: root });

    const providerDirs = listRunDirs(root).filter((name) => name.includes('-providers-'));
    expect(providerDirs).toHaveLength(2);
    expect(providerDirs).toContain('recent-providers-cccc3333');
    expect(listRunDirs(root).some(name => name.startsWith('old-'))).toBe(false);
  });

  it('preserves active nested evidence even when its run directory is old', () => {
    const root = makeTempRoot();

    const name = 'old-smoke-cccc3333';
    mkdirSync(join(root, name), { recursive: true });
    writeFileSync(join(root, name, 'active.log'), 'current output');
    const old = new Date(Date.now() - 49 * 60 * 60 * 1000);
    utimesSync(join(root, name), old, old);

    createRunDirs({ runLabel: 'providers', logsDir: root });

    const all = listRunDirs(root);
    expect(all.some((name) => name.includes('-smoke-'))).toBe(true);
  });
});
