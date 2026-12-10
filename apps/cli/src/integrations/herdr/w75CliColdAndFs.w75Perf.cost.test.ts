import { execFile } from 'node:child_process';
import { createHook } from 'node:async_hooks';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';

import {
  hasLocalConnectedServiceResumeState,
  removeConnectedServiceStateSharingManifestEntries,
} from '@/daemon/connectedServices/stateSharing/connectedServiceStateSharingManifest';
import { SessionSecretFileOperationSchema } from '@/daemon/sessions/sessionSecretFile';

const execFileAsync = promisify(execFile);
const cliRoot = resolve(fileURLToPath(new URL('../../..', import.meta.url)));

async function probeLoadedModules(entryRelativePath: string, patterns: readonly string[]): Promise<Record<string, number>> {
  const code = `
    import Module from 'node:module';
    const counts = Object.fromEntries(${JSON.stringify(patterns)}.map(p => [p, 0]));
    Module.registerHooks({
      resolve(spec, ctx, next) {
        const res = next(spec, ctx);
        if (res.url) {
          for (const p of Object.keys(counts)) {
            if (res.url.includes(p)) counts[p] += 1;
          }
        }
        return res;
      },
    });
    await import(${JSON.stringify(entryRelativePath)});
    console.log(JSON.stringify(counts));
  `;
  const { stdout } = await execFileAsync(process.execPath, ['--conditions=happier-source', '--import', 'tsx', '-e', code], {
    cwd: cliRoot,
    env: { ...process.env, NODE_DISABLE_COMPILE_CACHE: '1', HAPPIER_DISABLE_COMPILE_CACHE: '1' },
  });
  return JSON.parse(stdout.trim());
}

async function measureFsConcurrency<T>(fn: () => Promise<T>): Promise<{ result: T; maxInFlight: number }> {
  let inFlight = 0;
  let maxInFlight = 0;
  const active = new Set<number>();
  const hook = createHook({
    init(asyncId, type) {
      if (type === 'FSREQPROMISE' || type === 'FSREQCALLBACK') {
        active.add(asyncId);
        inFlight += 1;
        if (inFlight > maxInFlight) maxInFlight = inFlight;
      }
    },
    after(asyncId) {
      if (active.delete(asyncId)) inFlight -= 1;
    },
    destroy(asyncId) {
      if (active.delete(asyncId)) inFlight -= 1;
    },
  });
  hook.enable();
  try {
    const result = await fn();
    return { result, maxInFlight };
  } finally {
    hook.disable();
  }
}

describe('W75 CLI cold-import and FS concurrency cost contracts', () => {
  it('runtimeBinary.ts loads zero semver modules on cold import', async () => {
    const counts = await probeLoadedModules('./src/integrations/herdr/runtimeBinary.ts', ['/semver/']);
    expect(counts['/semver/']).toBe(0);
  }, 60_000);

  it('sessionSecretFile.ts and backgroundServiceProcessBridge.ts load zero zod/v4/classic modules', async () => {
    const [secretCounts, bridgeCounts] = await Promise.all([
      probeLoadedModules('./src/daemon/sessions/sessionSecretFile.ts', ['zod/v4/classic']),
      probeLoadedModules('./src/plugins/runtime/lifecycle/contributions/backgroundServiceProcessBridge.ts', ['zod/v4/classic']),
    ]);
    expect(secretCounts['zod/v4/classic']).toBe(0);
    expect(bridgeCounts['zod/v4/classic']).toBe(0);

    // Verify zod/mini schema preserves exact strict validation semantics.
    expect(SessionSecretFileOperationSchema.safeParse({
      kind: 'session_secret_file', operation: 'write', path: '/tmp/secret.txt', value: 'token',
    }).success).toBe(true);
    expect(SessionSecretFileOperationSchema.safeParse({
      kind: 'session_secret_file', operation: 'remove', path: '/tmp/secret.txt',
    }).success).toBe(true);
    expect(SessionSecretFileOperationSchema.safeParse({
      kind: 'session_secret_file', operation: 'write', path: 'relative/secret.txt', value: 'token',
    }).success).toBe(false);
    expect(SessionSecretFileOperationSchema.safeParse({
      kind: 'session_secret_file', operation: 'remove', path: '/tmp/secret.txt', extra: true,
    }).success).toBe(false);
  }, 60_000);

  it('connectedServiceStateSharingManifest overlaps entry scans and removals', async () => {
    const root = await mkdtemp(join(tmpdir(), 'w75-cs-manifest-'));
    try {
      const entries = Array.from({ length: 16 }, (_, i) => `dir-${i}`);
      await Promise.all(entries.map((d) => mkdir(join(root, d), { recursive: true })));
      await writeFile(join(root, '.happier-state-sharing.json'), JSON.stringify({
        v: 1,
        stateEntries: entries,
        resumeStateEntries: [],
      }));
      const scan = await measureFsConcurrency(() => hasLocalConnectedServiceResumeState(root));
      expect(scan.result).toBe(false);
      expect(scan.maxInFlight).toBeGreaterThan(1);

      const removal = await measureFsConcurrency(() => removeConnectedServiceStateSharingManifestEntries(root, entries));
      expect(removal.maxInFlight).toBeGreaterThan(1);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
