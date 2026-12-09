import { describe, expect, it, vi } from 'vitest';
import { runWithBackendRuntimeServices, type BackendRuntimeServices } from '@happier-dev/plugin-sdk/scm/backend';
import { getSaplingSnapshot } from './repository.js';

describe('Sapling getSaplingSnapshot parallel subprocess cost contract (W30-E)', () => {
  it('runs all 5 independent read-only sl commands concurrently and preserves exact snapshot output', async () => {
    let inFlight = 0;
    let maxInFlight = 0;

    const runCommand = vi.fn<BackendRuntimeServices['runCommand']>(async input => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise(resolve => setTimeout(resolve, 15));
      inFlight -= 1;

      const sub = input.args[0];
      if (sub === 'status') {
        return { success: true, stdout: 'M a.ts\n? b.ts\n', stderr: '', exitCode: 0 };
      }
      if (sub === 'resolve') {
        return { success: true, stdout: '', stderr: '', exitCode: 0 };
      }
      if (sub === 'diff') {
        return {
          success: true,
          stdout: 'diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -1 +1,2 @@\n-old\n+new\n+line\n',
          stderr: '',
          exitCode: 0,
        };
      }
      if (sub === 'paths') {
        return { success: true, stdout: 'default = ssh://example.com/repo\n', stderr: '', exitCode: 0 };
      }
      if (sub === 'whereami') {
        return { success: true, stdout: 'abc123def456\n', stderr: '', exitCode: 0 };
      }
      throw new Error(`Unexpected sl args: ${input.args.join(' ')}`);
    });

    const repositoryFileSystem = {
      lstat: vi.fn(async () => ({ isFile: () => true, isSymbolicLink: () => false, size: 6 })),
      readFile: vi.fn(async () => Buffer.from('x\ny\n')),
    } as unknown as NonNullable<BackendRuntimeServices['repositoryFileSystem']>;

    const snapshot = await runWithBackendRuntimeServices({ runCommand, repositoryFileSystem }, () =>
      getSaplingSnapshot({
        cwd: '/repo',
        projectKey: 'machine:/repo',
        detection: { isRepo: true, rootPath: '/repo', mode: '.sl' },
      }),
    );

    // Cost contract: all 5 independent read-only sl spawns overlap concurrently (old baseline: 1).
    expect(maxInFlight).toBe(5);
    expect(snapshot.branch.head).toBe('abc123def456');
    expect(snapshot.repo.remotes).toEqual([{ name: 'default', fetchUrl: 'ssh://example.com/repo' }]);
    expect(snapshot.entries.map(e => e.path)).toEqual(['a.ts', 'b.ts']);
    expect(snapshot.totals.pendingAdded).toBe(4);
    expect(snapshot.totals.pendingRemoved).toBe(1);
  });
});
