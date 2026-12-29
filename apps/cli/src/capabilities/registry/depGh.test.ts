import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';

import { GH_DEP_ID } from '@happier-dev/protocol/installables/definitions/gh';
import { CHECKLIST_IDS } from '../checklistIds';

it('preserves the rate-limit refusal and install log when upgrading GitHub CLI', async () => {
  const home = await mkdtemp(join(tmpdir(), 'happier-gh-capability-'));
  vi.stubEnv('HAPPIER_HOME_DIR', home);
  vi.stubGlobal('fetch', vi.fn(async () => new Response(null, {
    status: 403,
    headers: { 'x-ratelimit-remaining': '0' },
  })));
  try {
    const { ghDepCapability } = await import('./depGh');
    const { createCapabilitiesService } = await import('../service');
    const service = createCapabilitiesService({
      capabilities: [ghDepCapability],
      checklists: { [CHECKLIST_IDS.MACHINE_DETAILS]: [], [CHECKLIST_IDS.NEW_SESSION]: [] },
      buildContext: async () => ({ cliSnapshot: null }),
    });

    const result = await service.invoke({ id: GH_DEP_ID, method: 'upgrade' });
    expect(result).toMatchObject({ ok: false, error: { code: 'rate-limited' } });
    if (result.ok || !result.logPath) throw new Error('Expected an install log');
    expect(await readFile(result.logPath, 'utf8')).toContain(result.error.message);
  } finally {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    await rm(home, { recursive: true, force: true });
  }
});
