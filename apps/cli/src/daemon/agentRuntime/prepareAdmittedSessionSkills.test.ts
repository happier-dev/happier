import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { publishRunnerSkillNotice } from '@/prompts/skills/runtime/publishRunnerSkillNotice';

import { prepareAdmittedSessionSkills } from './prepareAdmittedSessionSkills';

const dirs: string[] = [];
afterEach(async () => { for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true }); });

describe('prepareAdmittedSessionSkills', () => {
  const prepare = async (options: Readonly<{ runId?: string; lifecycle: 'start' | 'reapply' }>) => {
    const directory = await mkdtemp(join(tmpdir(), 'happier-admitted-skills-')); dirs.push(directory);
    await mkdir(join(directory, 'project'));
    await writeFile(join(directory, 'project', '.native'), 'This root is a file, so it cannot be scanned');
    const files = [{ path: 'SKILL.md', contentKind: 'utf8' as const,
      contentBase64: Buffer.from('---\nname: release-notes\ndescription: Writes them\n---\nSteps').toString('base64') }];
    return await prepareAdmittedSessionSkills({
      ...options, sessionId: 'session', signal: new AbortController().signal, machineId: 'machine', directory: join(directory, 'project'), agentId: 'test',
      agentHasActionChannel: true, isCurrent: async () => true,
      contributes: { catalogEntriesById: { test: { skills: { delivery: 'session_dir', nativeDisable: 'supported', liveReload: 'supported',
        nativeRoots: { project: [['.native']] } } } } },
      startSkills: { chosen: [{ skillId: 'library', name: 'release-notes', digest: 'version' }],
        contents: new Map([['library', { skillId: 'library', files }]]) },
      skillStore: { ensureSkillSessionDir: async () => { throw new Error('must_not_deliver'); } },
    });
  };

  it('opens a Session whose Skill folders cannot be read, without its Skills and with one notice', async () => {
    const facts = await prepare({ lifecycle: 'start' });
    expect(facts).toMatchObject({ kind: 'selected_skills', plan: { items: expect.arrayContaining([
      expect.objectContaining({ skillId: 'library', state: 'unavailable', reason: 'native_scan_failed' }),
    ]) } });
    expect(facts!.delivery).toBeUndefined();
    const notices: unknown[] = [];
    // The Session's journal is the boundary; the notice itself is built for real.
    await publishRunnerSkillNotice({ enqueueSessionEventCommitted: async event => { notices.push(event); return { persisted: true } as never; } }, facts!);
    expect(notices).toHaveLength(1);
  });

  it('still refuses a live change of Skills and a Run it cannot serve', async () => {
    await expect(prepare({ lifecycle: 'reapply' })).rejects.toMatchObject({ code: 'native_scan_failed' });
    await expect(prepare({ lifecycle: 'start', runId: 'run' })).rejects.toMatchObject({ code: 'native_scan_failed' });
  });
});
