import * as fsPromises from 'node:fs/promises';
import { mkdtemp, mkdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createClaudeSessionSkillCatalog } from './skillCatalog.js';

vi.mock('node:fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return { ...actual, readdir: vi.fn(actual.readdir) };
});

describe('Claude skillCatalog startup & short-circuit cost contract (W88-P6 W6)', () => {
  const tempDirs: string[] = [];
  afterEach(async () => {
    vi.restoreAllMocks();
    for (const dir of tempDirs.splice(0)) await rm(dir, { recursive: true, force: true });
  });

  it('overlaps settings.snapshot() with systemTools.resolve() and skips disk skill scanning when all native skills already carry paths', async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'claude-skill-catalog-w88p6-')));
    tempDirs.push(root);
    const home = join(root, 'home');
    const cwd = join(root, 'workspace');
    const skillsDir = join(cwd, '.claude', 'skills', 'alpha');
    await mkdir(skillsDir, { recursive: true });
    await writeFile(join(skillsDir, 'SKILL.md'), '---\nname: alpha\n---\nbody\n');

    let inFlightPreExec = 0;
    let maxInFlightPreExec = 0;
    const catalog = createClaudeSessionSkillCatalog();
    const binding = catalog.bind({
      sessionId: 'sess-w88p6',
      cwd,
      launchEnvironment: { values: { HOME: home, USERPROFILE: home }, unset: [] },
      skills: {
        skillsRoot: join(root, 'delivered'),
        items: [{ skillId: 'skill-1', name: 'delivered', directory: join(root, 'delivered', 'delivered') }],
        nativeDisables: [],
      },
    } as never);

    try {
      const nativePayload = JSON.stringify({
        type: 'control_response',
        response: {
          request_id: 'happier-preflight-catalogs',
          subtype: 'success',
          response: {
            commands: [
              { name: 'alpha', description: 'Alpha (project)', path: join(skillsDir, 'SKILL.md') },
              { name: 'happier:delivered', description: 'Delivered (plugin)', path: join(root, 'delivered', 'delivered', 'SKILL.md') },
            ],
          },
        },
      });

      vi.mocked(fsPromises.readdir).mockClear();
      const result = await catalog.control.list(
        { kind: 'skills' } as never,
        {
          session: { id: 'sess-w88p6' },
          signal: new AbortController().signal,
          services: {
            settings: {
              forScope: () => ({
                snapshot: async () => {
                  inFlightPreExec++;
                  maxInFlightPreExec = Math.max(maxInFlightPreExec, inFlightPreExec);
                  await new Promise(resolve => setTimeout(resolve, 10));
                  inFlightPreExec--;
                  return { values: {} };
                },
              }),
            },
            exec: {
              readEnvironment: () => ({ HOME: home, USERPROFILE: home }),
              systemTools: {
                resolve: async () => {
                  inFlightPreExec++;
                  maxInFlightPreExec = Math.max(maxInFlightPreExec, inFlightPreExec);
                  await new Promise(resolve => setTimeout(resolve, 10));
                  inFlightPreExec--;
                  return { executable: '/usr/bin/claude' };
                },
              },
              run: async () => ({
                termination: { observed: { kind: 'exit', exitCode: 0 } },
                stdout: new TextEncoder().encode(`${nativePayload}\n`),
                stderr: new Uint8Array(),
              }),
            },
          },
        } as never,
      );

      expect(result.status).toBe('ok');
      if (result.status === 'ok') {
        expect(result.items).toHaveLength(2);
        expect(result.items[1]).toMatchObject({ id: 'skill-1', origin: 'happier' });
      }
      expect(maxInFlightPreExec).toBe(2);
      expect(fsPromises.readdir).toHaveBeenCalledTimes(0);
    } finally {
      binding.dispose();
    }
  });
});
