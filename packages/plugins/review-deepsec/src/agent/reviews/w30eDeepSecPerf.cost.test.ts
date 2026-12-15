import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

const counters = { readdirCalls: 0 };

vi.mock('node:fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...actual,
    readdir: vi.fn(async (...args: Parameters<typeof actual.readdir>) => {
      counters.readdirCalls += 1;
      const entries = await actual.readdir(...args);
      if (String(args[0]).endsWith('.pnpm') && Array.isArray(entries)) {
        // Place @anthropic-ai+ entries last so any linear scan without prioritization must traverse every unrelated entry.
        return [...entries].sort((a, b) => {
          const nameA = typeof a === 'string' ? a : String((a as { name: unknown }).name);
          const nameB = typeof b === 'string' ? b : String((b as { name: unknown }).name);
          const aIsTarget = nameA.startsWith('@anthropic-ai+') ? 1 : 0;
          const bIsTarget = nameB.startsWith('@anthropic-ai+') ? 1 : 0;
          return aIsTarget - bIsTarget || nameA.localeCompare(nameB);
        }) as typeof entries;
      }
      return entries;
    }),
  };
});

import { findDeepSecBundledClaude } from './claudeLauncher.js';

const roots: string[] = [];
afterEach(async () => {
  counters.readdirCalls = 0;
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })));
});

describe('DeepSec findDeepSecBundledClaude pnpm scan cost contract (W30-E)', () => {
  it('prioritizes @anthropic-ai+ entries in .pnpm instead of serially scanning every unrelated package', async () => {
    const root = await mkdtemp(join(tmpdir(), 'deepsec-perf-'));
    roots.push(root);
    const pnpmRoot = join(root, 'deepsec', 'current', 'workspace', 'node_modules', '.pnpm');
    await mkdir(pnpmRoot, { recursive: true });
    await mkdir(join(root, 'deepsec', 'current', 'bin'), { recursive: true });
    const executable = join(root, 'deepsec', 'current', 'bin', 'deepsec');
    await writeFile(executable, '#!/bin/sh\n');

    // Create 120 unrelated .pnpm package directories (ordered alphabetically before & after @anthropic-ai).
    await Promise.all(
      Array.from({ length: 120 }, (_, i) =>
        mkdir(join(pnpmRoot, `pkg-${String(i).padStart(3, '0')}@1.0.0`, 'node_modules'), { recursive: true }),
      ),
    );
    const binary = process.platform === 'win32' ? 'claude.exe' : 'claude';
    const pkgName = `claude-agent-sdk-${process.platform}-${process.arch}`;
    const targetDir = join(pnpmRoot, `@anthropic-ai+${pkgName}@1.2.3`, 'node_modules', '@anthropic-ai', pkgName);
    await mkdir(targetDir, { recursive: true });
    const expectedBinary = join(targetDir, binary);
    await writeFile(expectedBinary, '');

    counters.readdirCalls = 0;
    const found = await findDeepSecBundledClaude(executable);

    expect(found).toBe(expectedBinary);
    // Cost contract: must NOT scan all 120 unrelated .pnpm entries serially (old baseline: > 120 readdir calls).
    expect(counters.readdirCalls).toBeLessThanOrEqual(6);
  });

  it('stops fallback filesystem reads after the first matching install', async () => {
    const root = await mkdtemp(join(tmpdir(), 'deepsec-fallback-first-'));
    roots.push(root);
    const install = join(root, 'deepsec', 'current');
    const executable = join(install, 'bin', 'deepsec');
    await mkdir(join(install, 'bin'), { recursive: true });
    await writeFile(executable, '');
    const pnpmRoot = join(install, 'workspace', 'node_modules', '.pnpm');
    const target = join(pnpmRoot, 'a-wrapper@1.0.0', 'node_modules', '@anthropic-ai',
      `claude-agent-sdk-${process.platform}-${process.arch}`);
    const binary = join(target, process.platform === 'win32' ? 'claude.exe' : 'claude');
    await mkdir(target, { recursive: true });
    await writeFile(binary, '');
    await mkdir(join(pnpmRoot, 'z-other@1.0.0'), { recursive: true });

    expect(await findDeepSecBundledClaude(executable)).toBe(binary);
    // One hoisted lookup, one .pnpm listing and one successful candidate lookup.
    expect(counters.readdirCalls).toBe(3);
  });

  it('still finds a Claude binary nested under a non-@anthropic-ai .pnpm package via bounded fallback scan', async () => {
    const root = await mkdtemp(join(tmpdir(), 'deepsec-fallback-perf-'));
    roots.push(root);
    const pnpmRoot = join(root, 'deepsec', 'current', 'workspace', 'node_modules', '.pnpm');
    await mkdir(pnpmRoot, { recursive: true });
    await mkdir(join(root, 'deepsec', 'current', 'bin'), { recursive: true });
    const executable = join(root, 'deepsec', 'current', 'bin', 'deepsec');
    await writeFile(executable, '#!/bin/sh\n');

    await Promise.all(
      Array.from({ length: 30 }, (_, i) =>
        mkdir(join(pnpmRoot, `dep-${String(i).padStart(2, '0')}@1.0.0`, 'node_modules'), { recursive: true }),
      ),
    );
    const binary = process.platform === 'win32' ? 'claude.exe' : 'claude';
    const pkgName = `claude-agent-sdk-${process.platform}-${process.arch}`;
    const nestedDir = join(pnpmRoot, 'z-wrapper@1.0.0', 'node_modules', '@anthropic-ai', pkgName);
    await mkdir(nestedDir, { recursive: true });
    const expectedBinary = join(nestedDir, binary);
    await writeFile(expectedBinary, '');

    const found = await findDeepSecBundledClaude(executable);
    expect(found).toBe(expectedBinary);
  });
});
