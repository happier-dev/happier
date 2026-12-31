import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';

import { projectOhMyPiElicitationPlanReview } from './planReview.js';

const lines = ['# Plan', ...Array.from({ length: 29 }, (_, index) => `Step ${index + 1}`)];
const full = lines.join('\n');
const preview = `${lines.slice(0, 12).join('\n')}\n…`;
const providerSessionId = '01a2c7b6-2d19-77d7-9573-4fb51ec72fca';

function form(body: string) {
  return {
    message: `Approve plan "probe" and start implementation?\n\n${body}`,
    requestedSchema: {
      type: 'object',
      properties: { value: { type: 'string', enum: ['Approve and execute', 'Refine plan'] } },
      required: ['value'],
    },
  };
}

it('uses a short form directly, without resolving a journal', async () => {
  const request = Object.defineProperty(form('# Plan\n…'), 'session', {
    get() { throw new Error('short form must not read the Session source'); },
  });
  expect(await projectOhMyPiElicitationPlanReview(request)).toMatchObject({ plan: '# Plan\n…' });
});

it.each(['unique', 'identical', 'ambiguous', 'missing', 'retained'] as const)(
  'projects the 30-line plan from the verified Session journal only with a unique match (%s)',
  async (kind) => {
    const agentDir = await mkdtemp(join(tmpdir(), 'omp-plan-review-'));
    try {
      const session = join(agentDir, 'sessions', '--workspace--', `2026-12-30T16-08-54-810Z_${providerSessionId}`);
      const local = join(session, 'local');
      await mkdir(local, { recursive: true });
      const entries = [
        { type: 'session', version: 3, id: providerSessionId, cwd: '/workspace' },
        { type: 'mode_change', mode: 'plan', data: { planFilePath: kind === 'retained' ? 'local://current.txt' : 'local://PLAN.md' } },
      ];
      await writeFile(`${session}.jsonl`, entries.map(value => JSON.stringify(value)).join('\n') + '\n');
      if (kind !== 'missing') {
        await writeFile(join(local, kind === 'retained' ? 'current.txt' : 'probe-plan.md'), full);
      }
      if (kind === 'identical' || kind === 'ambiguous') {
        await writeFile(join(local, 'previous-plan.md'), kind === 'identical' ? full : `${full}\nDifferent ending`);
      }
      const result = await projectOhMyPiElicitationPlanReview({
        ...form(preview), session: { providerSessionId, source: { kind: 'ohMyPiAgentDir', agentDir } },
      });
      if (kind === 'ambiguous' || kind === 'missing') {
        expect(result).toMatchObject({ plan: preview, incomplete: { fullPlanLocation: 'agent_session_plan_file' } });
      } else {
        expect(result?.plan).toBe(full);
        expect(result?.incomplete).toBeUndefined();
      }
    } finally {
      await rm(agentDir, { recursive: true, force: true });
    }
  },
);

it.each(['stored', 'other plan', 'missing'] as const)('finds only this plan in the temp directory when the Windows path is too long for Oh My Pi (%s)', async kind => {
  const root = await mkdtemp(join(tmpdir(), 'omp-plan-review-'));
  try {
    const agentDir = join(root, 'a'.repeat(150));
    const session = join(agentDir, 'sessions', '--workspace--', `2026-12-30T16-08-54-810Z_${providerSessionId}`);
    await mkdir(join(agentDir, 'sessions', '--workspace--'), { recursive: true });
    await writeFile(`${session}.jsonl`, [
      { type: 'session', version: 3, id: providerSessionId, cwd: '/workspace' },
      { type: 'mode_change', mode: 'plan', data: { planFilePath: 'local://PLAN.md' } },
    ].map(value => JSON.stringify(value)).join('\n') + '\n');
    vi.stubEnv('TMPDIR', root);
    vi.stubEnv('TEMP', root);
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32');
    if (kind !== 'missing') {
      const local = join(root, 'omp-local', providerSessionId);
      await mkdir(local, { recursive: true });
      await writeFile(join(local, 'probe-plan.md'), kind === 'stored' ? full : full.replace('Step 3', 'Another step'));
    }
    const result = await projectOhMyPiElicitationPlanReview({
      ...form(preview), session: { providerSessionId, source: { kind: 'ohMyPiAgentDir', agentDir } },
    });
    expect(result?.plan).toBe(kind === 'stored' ? full : preview);
    expect(result?.incomplete).toEqual(kind === 'stored' ? undefined : { fullPlanLocation: 'agent_session_plan_file' });
  } finally {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  }
});

it.each(['local', 'external'] as const)('keeps the preview when the slug links to a different matching %s plan', async location => {
  const agentDir = await mkdtemp(join(tmpdir(), 'omp-plan-review-'));
  try {
    const session = join(agentDir, 'sessions', '--workspace--', `2026-12-30T16-08-54-810Z_${providerSessionId}`);
    const local = join(session, 'local');
    await mkdir(local, { recursive: true });
    const retained = [
      { type: 'session', version: 3, id: providerSessionId, cwd: '/workspace' },
      { type: 'mode_change', mode: 'plan', data: { planFilePath: 'local://previous-plan.md' } },
    ];
    await writeFile(`${session}.jsonl`, retained.map(value => JSON.stringify(value)).join('\n') + '\n');
    const linked = join(location === 'local' ? local : agentDir, 'linked.txt');
    await writeFile(linked, `${full}\nThe slug's ending`);
    await symlink(linked, join(local, 'probe-plan.md'), 'file');
    await writeFile(join(local, 'previous-plan.md'), full);

    await expect(projectOhMyPiElicitationPlanReview({
      ...form(preview), session: { providerSessionId, source: { kind: 'ohMyPiAgentDir', agentDir } },
    })).resolves.toMatchObject({ plan: preview, incomplete: { fullPlanLocation: 'agent_session_plan_file' } });
  } finally {
    await rm(agentDir, { recursive: true, force: true });
  }
});
