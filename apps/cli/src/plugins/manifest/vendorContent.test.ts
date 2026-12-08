import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

const fsStats = vi.hoisted(() => ({
  realpathPaths: [] as string[],
  inFlightReads: 0,
  maxInFlightReads: 0,
  delayReadMs: 0,
}));

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...actual,
    realpath: (async (...args: Parameters<typeof actual.realpath>) => {
      fsStats.realpathPaths.push(String(args[0]));
      return actual.realpath(...args);
    }) as typeof actual.realpath,
    readFile: (async (...args: Parameters<typeof actual.readFile>) => {
      fsStats.inFlightReads++;
      fsStats.maxInFlightReads = Math.max(fsStats.maxInFlightReads, fsStats.inFlightReads);
      try {
        if (fsStats.delayReadMs > 0) {
          await new Promise((resolve) => setTimeout(resolve, fsStats.delayReadMs));
        }
        return await actual.readFile(...args);
      } finally {
        fsStats.inFlightReads--;
      }
    }) as typeof actual.readFile,
  };
});

import { projectVendorPluginContent } from './vendorContent';

const tempDirs: string[] = [];

afterEach(async () => {
  fsStats.realpathPaths.length = 0;
  fsStats.inFlightReads = 0;
  fsStats.maxInFlightReads = 0;
  fsStats.delayReadMs = 0;
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

async function createVendorFixture(counts: { skills: number; commands: number; agents: number }) {
  const root = await mkdtemp(join(tmpdir(), 'happier-vendor-content-'));
  tempDirs.push(root);
  await mkdir(join(root, '.cursor-plugin'), { recursive: true });
  await writeFile(
    join(root, '.cursor-plugin', 'plugin.json'),
    JSON.stringify({ name: 'Acme Vendor', version: '1.2.3', description: 'Fixture' }),
  );
  for (let i = 0; i < counts.skills; i++) {
    const dir = join(root, 'skills', `skill-${String(i).padStart(2, '0')}`);
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'SKILL.md'), `---\ndescription: Skill ${i}\n---\nBody ${i}\n`);
  }
  await mkdir(join(root, 'commands', 'nested'), { recursive: true });
  for (let i = 0; i < counts.commands; i++) {
    const target = i % 2 === 0
      ? join(root, 'commands', `cmd-${String(i).padStart(2, '0')}.md`)
      : join(root, 'commands', 'nested', `cmd-${String(i).padStart(2, '0')}.md`);
    await writeFile(target, `---\ndescription: Command ${i}\n---\nCommand body ${i}\n`);
  }
  await mkdir(join(root, 'agents'), { recursive: true });
  for (let i = 0; i < counts.agents; i++) {
    await writeFile(
      join(root, 'agents', `agent-${String(i).padStart(2, '0')}.md`),
      `---\ndescription: Agent ${i}\n---\nAgent body ${i}\n`,
    );
  }
  return root;
}

describe('projectVendorPluginContent', () => {
  it('skips realpath on missing probes and overlaps skill/command/agent file reads concurrently', async () => {
    const root = await createVendorFixture({ skills: 6, commands: 6, agents: 6 });
    fsStats.delayReadMs = 15;

    const projection = await projectVendorPluginContent(root, 'fixture:acme');
    expect(projection).not.toBeNull();
    expect(projection!.contentCounts).toEqual({ skills: 6, commands: 6, agents: 6, mcpServers: 0 });
    expect(projection!.manifest.contributes?.skills).toHaveLength(18);
    expect(projection!.files.size).toBe(12);

    // Missing layout manifests (plugin.json, .claude-plugin/plugin.json, .codex-plugin/plugin.json)
    // and missing sentinels (.mcp.json, hooks/hooks.json, rules, .app.json, .lsp.json) must never invoke realpath.
    const missingProbes = [
      join(root, 'plugin.json'),
      join(root, '.claude-plugin/plugin.json'),
      join(root, '.codex-plugin/plugin.json'),
      join(root, '.mcp.json'),
      join(root, 'hooks/hooks.json'),
      join(root, 'rules'),
      join(root, '.app.json'),
      join(root, '.lsp.json'),
    ];
    for (const probe of missingProbes) {
      expect(fsStats.realpathPaths).not.toContain(probe);
    }

    // All 18 skill/command/agent markdown reads must overlap concurrently rather than running serially.
    expect(fsStats.maxInFlightReads).toBeGreaterThan(4);
  });

  it('rejects symlinks without calling realpath on direct symlink targets', async () => {
    const root = await createVendorFixture({ skills: 1, commands: 0, agents: 0 });
    const outside = await mkdtemp(join(tmpdir(), 'happier-vendor-outside-'));
    tempDirs.push(outside);
    await writeFile(join(outside, 'secret.md'), '# secret');
    await mkdir(join(root, 'commands'), { recursive: true });
    await symlink(join(outside, 'secret.md'), join(root, 'commands', 'escape.md'));

    const projection = await projectVendorPluginContent(root, 'fixture:symlink');
    expect(projection).not.toBeNull();
    expect(projection!.contentCounts.commands).toBe(0);
    expect(fsStats.realpathPaths).not.toContain(join(root, 'commands', 'escape.md'));
  });
});
