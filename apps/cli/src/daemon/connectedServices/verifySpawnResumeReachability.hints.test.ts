import fileSystem, { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { HAPPIER_CONNECTED_SERVICE_TARGET_MATERIALIZED_ROOT_ENV_KEY } from './connectedServiceChildEnvironment';
import { verifySpawnResumeReachability } from './verifySpawnResumeReachability';

vi.mock('node:fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return { ...actual, readdir: (...args: Parameters<typeof actual.readdir>) => actual.readdir(...args) };
});

const id = '019e7327-46cc-7dca-bb14-8473727db321';
const cases = [
  { agentId: 'claude', path: `projects/-project/${id}.jsonl` },
  { agentId: 'codex', path: `sessions/2026/11/09/rollout-2026-11-09T06-00-00-${id}.jsonl` },
  { agentId: 'pi', path: `sessions/-project/2026-11-09T06-00-00-000Z_${id}.jsonl` },
  { agentId: 'ohMyPi', path: `sessions/-project/2026-11-09T06-00-00-000Z_${id}.jsonl` },
  { agentId: 'antigravity', path: `antigravity-acp/conversations/${id}.db` },
] as const;

describe('spawn resume hints through every installed reachability hook', () => {
  let runtime: Awaited<ReturnType<typeof createAdmittedPluginRuntimeFixture>>;
  beforeAll(async () => {
    runtime = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController,
      runtimeOptions: { pluginIds: ['happier.agent.claude', 'happier.agent.codex', 'happier.agent.pi',
        'happier.agent.ohmypi', 'happier.agent.antigravity'] } });
  });
  afterAll(async () => { await runtime?.dispose(); await pluginReloadController.shutdown(); });

  it('resolves only the selected archived Codex thread for App Server', async () => {
    const target = await mkdtemp(join(tmpdir(), 'codex-archived-resume-'));
    const archive = join(target, 'archived_sessions');
    const exact = join(archive, `rollout-2026-11-09T06-00-00-${id}.jsonl`);
    const siblingId = '019e7327-46cc-7dca-bb14-8473727db322';
    const sibling = join(archive, `rollout-2026-11-09T06-00-00-${siblingId}.jsonl`);
    const verify = (backendMode: 'appServer' | 'acp') => verifySpawnResumeReachability({
      agentId: 'codex',
      vendorResumeId: id,
      materializedEnv: { [HAPPIER_CONNECTED_SERVICE_TARGET_MATERIALIZED_ROOT_ENV_KEY]: target },
      runtimeDescriptorV1: { v: 1, agentId: 'codex', agent: { backendMode } },
      candidatePersistedSessionFile: sibling,
    });
    try {
      await mkdir(archive);
      await writeFile(sibling, `${JSON.stringify({ type: 'session_meta', payload: { id: siblingId } })}\n`);
      await expect(verify('appServer')).resolves.toEqual({
        ok: false, reason: 'codex_session_file_not_found', proof: 'conversation_gone',
      });
      await writeFile(exact, `${JSON.stringify({ type: 'session_meta', payload: { id } })}\n`);
      await expect(verify('appServer')).resolves.toEqual({ ok: true, resolvedPath: exact });
      await expect(verify('acp')).resolves.toEqual({ ok: false, reason: 'continuity_unsupported' });
    } finally { await rm(target, { recursive: true, force: true }); }
  });

  it.each(cases)('$agentId uses only a target-contained matching file and still finds it with unusable hints', async ({ agentId, path }) => {
    const root = await mkdtemp(join(tmpdir(), 'spawn-resume-hints-'));
    const target = join(root, 'target');
    const candidate = join(target, path);
    const wrong = join(dirname(candidate), 'unrelated.jsonl');
    const outside = join(root, 'outside', path);
    try {
      await mkdir(dirname(candidate), { recursive: true });
      await mkdir(dirname(outside), { recursive: true });
      await writeFile(candidate, `{"type":"session","id":"${id}"}\n`);
      await writeFile(outside, `{"type":"session","id":"${id}"}\n`);
      await writeFile(wrong, '{"type":"session","id":"different-session"}\n');
      const expected: { ok: true; resolvedPath: string; requiredPaths?: string[]; sqliteSnapshotPaths?: string[] } = { ok: true, resolvedPath: candidate };
      if (agentId === 'antigravity') {
        const metadata = join(dirname(candidate), `${id}.meta`);
        const brain = join(target, 'antigravity-acp', 'brain', id);
        await writeFile(metadata, '{}');
        await mkdir(brain, { recursive: true });
        expected.requiredPaths = [candidate, metadata, brain];
        expected.sqliteSnapshotPaths = [candidate];
      }
      const verify = (hint: string) => verifySpawnResumeReachability({ agentId, vendorResumeId: id,
        materializedEnv: { [HAPPIER_CONNECTED_SERVICE_TARGET_MATERIALIZED_ROOT_ENV_KEY]: target },
        candidatePersistedSessionFile: hint,
      });
      const traversal = vi.spyOn(fileSystem, 'readdir');
      syncBuiltinESMExports();
      try {
        await expect(verify(candidate)).resolves.toEqual(expected);
        expect(traversal.mock.calls).toHaveLength(0);
        for (const hint of [join(root, 'stale.jsonl'), outside, wrong]) {
          traversal.mockClear();
          await expect(verify(hint)).resolves.toEqual(expected);
          // Antigravity names its exact files; the others search their store.
          if (agentId === 'antigravity') expect(traversal.mock.calls).toHaveLength(0);
          else expect(traversal.mock.calls.length).toBeGreaterThan(0);
        }
        await rm(candidate);
        // A correct-looking source file must never prove target reachability.
        if (agentId === 'claude') {
          await expect(verify(outside)).resolves.toEqual({ ok: false, reason: 'codex_continuation_unreachable', proof: 'conversation_gone', continuesFromSummary: true });
          traversal.mockRejectedValueOnce(Object.assign(new Error('Read denied'), { code: 'EACCES' }));
          await expect(verify(outside)).resolves.toEqual({ ok: false, reason: 'resume_reachability_check_failed' });
        } else {
          await expect(verify(outside)).resolves.toMatchObject({ ok: false });
        }
      } finally { traversal.mockRestore(); syncBuiltinESMExports(); }
    } finally { await rm(root, { recursive: true, force: true }); }
  });
});
