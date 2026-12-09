import * as fsPromises from 'node:fs/promises';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

import { withTempDir } from '@/testkit/fs/tempDir';
import { createLocalScmRepositoryFixture, runScmExecutable } from '@/testkit/scm/scmBackendContractFixtures';
import { configuration } from '@/configuration';
import { readStoredScmComparison, resolveStoredScmComparisonPath, writeStoredScmComparison, type StoredScmComparison } from '@/scm/comparisons/comparisonStorage';
import { runWithScmAccountScope } from '@/scm/accountScope';
import { materializeGitRepositoryCheckpoint } from '@/scm/checkpoints/materializeGitRepositoryCheckpoint';
import { createScmCommandRunnerFromExecService } from '@/scm/runtime';
import { currentWorkspaceSource, runWithWorkspaceSource, type WorkspaceSource } from '@/workspaces/source/workspaceSource';
import * as comparisonOccurrences from '@happier-dev/protocol/scm/comparisonOccurrences';
import { prepareDiscardAgainstComparison } from '@/scm/actions/discard/discardAgainstComparison';
import * as captureScmComparisonModule from '@/scm/comparisons/captureScmComparison';
import type { ExecService } from '@happier-dev/plugin-sdk/exec';

describe('W31-V SCM storage, checkpoint materialization, discard, and command runtime cost contracts', () => {
  it('writes comparison paths in one packed buffer and reads comparison files in <= N + 6 handle.read calls with bounded concurrency', async () => {
    const fixture = createLocalScmRepositoryFixture({ executable: 'git', repoMode: '.git', prefix: 'w31v-comparison-storage-' });
    const accountId = 'w31v-comparison-storage-account';
    let comparisonId: string | undefined;
    try {
      await writeFile(join(fixture.rootPath, fixture.trackedPath), 'w31v comparison evidence\n');
      const captured = await runWithScmAccountScope(accountId, () =>
        captureScmComparisonModule.captureScmComparison({ cwd: fixture.rootPath, source: { kind: 'workingTree' } }),
      );
      comparisonId = captured.comparison.id;
      const comparisonPath = resolveStoredScmComparisonPath({
        activeServerDir: configuration.activeServerDir,
        comparisonId,
        accountId,
      });
      const template = await readStoredScmComparison(comparisonPath);
      const selected = template.comparison.inventory.files[0]!;
      const fileCount = 24;
      const files = Array.from({ length: fileCount }, (_, index) => ({
        ...selected,
        path: `src/file-${String(index).padStart(4, '0')}.ts`,
      }));
      const value: StoredScmComparison = {
        ...template,
        comparison: {
          ...template.comparison,
          inventory: {
            ...template.comparison.inventory,
            files,
          },
        },
      };

      // Observe writeFile chunk count to prove sorted path records are packed into one buffer (not N 40-byte chunks).
      const origWriteFile = fsPromises.writeFile.bind(fsPromises);
      let yieldedChunkCount = 0;
      const writeSpy = vi.spyOn(fsPromises, 'writeFile').mockImplementation(async (target, data, options) => {
        if (data && typeof data === 'object' && Symbol.iterator in data && !Buffer.isBuffer(data) && !(data instanceof Uint8Array)) {
          const chunks = Array.from(data as Iterable<Uint8Array>);
          yieldedChunkCount = chunks.length;
          return origWriteFile(target, chunks, options as never);
        }
        return origWriteFile(target, data as never, options as never);
      });

      try {
        await writeStoredScmComparison(comparisonPath, value);
      } finally {
        writeSpy.mockRestore();
      }
      // Previously: 1 (magic) + 2*N (records) + 1 (recordTable) + N (40B path chunks!) + 1 (footer) + 1 (trailer) = 3*N + 4 = 76.
      // Packed paths buffer: 2*N + 5 = 53.
      expect(yieldedChunkCount).toBeLessThanOrEqual(2 * fileCount + 5);

      // Observe handle.read count & concurrency on readStoredScmComparison.
      const origOpen = fsPromises.open.bind(fsPromises);
      let readCalls = 0;
      let inFlight = 0;
      let peakInFlight = 0;
      const openSpy = vi.spyOn(fsPromises, 'open').mockImplementation(async (...args) => {
        const handle = await origOpen(...args);
        const origRead = handle.read.bind(handle);
        vi.spyOn(handle, 'read').mockImplementation((async (...readArgs: unknown[]) => {
          readCalls += 1;
          inFlight += 1;
          peakInFlight = Math.max(peakInFlight, inFlight);
          try {
            await new Promise((resolve) => setTimeout(resolve, 4));
            return await (origRead as (...a: unknown[]) => Promise<unknown>)(...readArgs);
          } finally {
            inFlight -= 1;
          }
        }) as never);
        return handle;
      });

      try {
        const loaded = await readStoredScmComparison(comparisonPath);
        expect(loaded.comparison.inventory.files).toHaveLength(fileCount);
        expect(loaded.comparison.inventory.files[0]?.path).toBe('src/file-0000.ts');
        expect(loaded.comparison.inventory.files[fileCount - 1]?.path).toBe(`src/file-${String(fileCount - 1).padStart(4, '0')}.ts`);
        // Previously: 3 (magic, trailer, footer) + 2*N (16B descriptor + payload per file) = 51 serial reads.
        // With single descriptor table read + N concurrent payload reads: 4 + N = 28 reads.
        expect(readCalls).toBeLessThanOrEqual(fileCount + 6);
        expect(peakInFlight).toBeGreaterThan(1);
        expect(peakInFlight).toBeLessThanOrEqual(8);
      } finally {
        openSpy.mockRestore();
      }
    } finally {
      if (comparisonId) {
        await runWithScmAccountScope(accountId, () =>
          captureScmComparisonModule.deleteCapturedScmComparison({ cwd: fixture.rootPath, comparisonId: comparisonId! }),
        ).catch(() => {});
      }
      await fsPromises.rm(fixture.rootPath, { recursive: true, force: true });
    }
  });

  it('verifies materialized checkpoint directory spelling with bounded readdir concurrency instead of serially', async () => {
    const fixture = createLocalScmRepositoryFixture({ executable: 'git', repoMode: '.git', prefix: 'w31v-checkpoint-mat-' });
    try {
      const dirCount = 16;
      for (let i = 0; i < dirCount; i += 1) {
        const dir = join(fixture.rootPath, `pkg-${String(i).padStart(2, '0')}`);
        await mkdir(dir, { recursive: true });
        await writeFile(join(dir, 'index.ts'), `export const v = ${i};\n`, 'utf8');
      }
      runScmExecutable(fixture.rootPath, 'git', ['add', '.']);
      runScmExecutable(fixture.rootPath, 'git', ['commit', '-m', 'multi-dir tree']);
      const headOid = runScmExecutable(fixture.rootPath, 'git', ['rev-parse', 'HEAD']);

      await withTempDir('w31v-checkpoint-dest-', async (destDir) => {
        const baseSource = currentWorkspaceSource();
        let inFlight = 0;
        let peakInFlight = 0;
        const wrappedSource: WorkspaceSource = {
          ...baseSource,
          readdir: async (path) => {
            inFlight += 1;
            peakInFlight = Math.max(peakInFlight, inFlight);
            try {
              await new Promise((resolve) => setTimeout(resolve, 5));
              return await baseSource.readdir(path);
            } finally {
              inFlight -= 1;
            }
          },
        };

        await runWithWorkspaceSource(wrappedSource, async () => {
          await materializeGitRepositoryCheckpoint({
            cwd: fixture.rootPath,
            endpoint: headOid,
            directory: destDir,
          });
        });

        expect(peakInFlight).toBeGreaterThan(1);
        expect(peakInFlight).toBeLessThanOrEqual(8);
      });
    } finally {
      await fsPromises.rm(fixture.rootPath, { recursive: true, force: true });
    }
  });

  it('indexes captured comparison occurrences and change keys once per discard instead of once per changeRef', async () => {
    await withTempDir('w31v-discard-hoist-', async (root) => {
      const hunkCount = 20;
      const beforeLines = Array.from({ length: hunkCount * 5 }, (_, i) => `line ${i + 1}`);
      const afterLines = [...beforeLines];
      for (let h = 0; h < hunkCount; h += 1) {
        afterLines[h * 5 + 2] = `changed ${h}`;
      }
      const targetRelPath = 'src/multi-hunk.ts';
      await mkdir(join(root, 'src'), { recursive: true });
      await writeFile(join(root, targetRelPath), `${afterLines.join('\n')}\n`, 'utf8');

      const patchHunks = Array.from({ length: hunkCount }, (_, h) => {
        const lineNo = h * 5 + 3;
        return `@@ -${lineNo},1 +${lineNo},1 @@\n-line ${lineNo}\n+changed ${h}\n`;
      }).join('');

      const occurrences = Array.from({ length: hunkCount }, (_, h) => {
        const lineNo = h * 5 + 3;
        return {
          id: `occ-${h}`,
          layer: 'combined' as const,
          before: { startLine: lineNo, lineCount: 1 },
          after: { startLine: lineNo, lineCount: 1 },
        };
      });

      const fakeComparison = {
        id: 'b'.repeat(64),
        source: { kind: 'workingTree' as const },
        repository: { rootPath: root, backendId: 'git', mode: '.git' as const },
        capturedAt: 1_700_000_000_000,
        inventory: {
          state: 'complete' as const,
          files: [
            {
              path: targetRelPath,
              changeKind: 'modified' as const,
              beforeBlobId: 'before-oid',
              afterBlobId: 'after-oid',
              occurrences,
              evidence: {
                state: 'available' as const,
                unifiedDiff: `--- a/${targetRelPath}\n+++ b/${targetRelPath}\n${patchHunks}`,
              },
            },
          ],
        },
      };

      const readSpy = vi.spyOn(captureScmComparisonModule, 'readCapturedScmComparison').mockResolvedValue({
        comparison: fakeComparison,
        metadata: {},
        retainedRefs: [],
      } as never);
      const locateSpy = vi.spyOn(comparisonOccurrences, 'locateComparisonOccurrences');
      const keysSpy = vi.spyOn(comparisonOccurrences, 'buildScmChangeKeys');

      try {
        const prepared = await prepareDiscardAgainstComparison({
          entry: {
            path: targetRelPath,
            kind: 'comparison',
            against: { source: { kind: 'workingTree' }, comparisonId: 'b'.repeat(64) },
            changeRefs: occurrences.map((o) => o.id),
          },
          context: {
            cwd: root,
            projectKey: root,
            detection: { isRepo: true, rootPath: root, mode: '.git' },
          },
          backend: {} as never,
        });
        expect(prepared.result.status).toBe('reverted');
        // Previously called 20 times each (once per ref inside changeRefs.flatMap).
        expect(locateSpy).toHaveBeenCalledTimes(1);
        expect(keysSpy).toHaveBeenCalledTimes(1);
      } finally {
        readSpy.mockRestore();
        locateSpy.mockRestore();
        keysSpy.mockRestore();
      }
    });
  });

  it('decodes multi-chunk ExecService stdout once on completion instead of per chunk', async () => {
    const chunkCount = 40;
    const chunks = Array.from({ length: chunkCount }, (_, i) => Buffer.from(`chunk-${i}\n`, 'utf8'));

    let outputListener: ((chunk: { stream: 'stdout' | 'stderr'; data: Uint8Array }) => void) | undefined;
    const execService: ExecService = {
      systemTools: {
        resolve: async () => ({
          grantId: 'scm:git',
          toolId: 'git',
          displayName: 'git',
          source: 'system',
          executable: '/usr/bin/git',
        }),
      },
      spawn: async () => ({
        onOutput: (listener: (chunk: { stream: 'stdout' | 'stderr'; data: Uint8Array }) => void) => {
          outputListener = listener;
          return { dispose: () => {} };
        },
        write: async () => {},
        closeStdin: async () => {},
        wait: async () => {
          for (const chunk of chunks) {
            outputListener?.({ stream: 'stdout', data: chunk });
          }
          return { termination: { observed: { kind: 'exit', exitCode: 0 } } };
        },
        dispose: async () => {},
      }),
    } as never;

    const toStringSpy = vi.spyOn(Buffer.prototype, 'toString');
    try {
      const runner = createScmCommandRunnerFromExecService(execService);
      const result = await runner({ bin: 'git', cwd: '/tmp', args: ['status'] });
      expect(result.success).toBe(true);
      expect(result.stdout).toBe(Buffer.concat(chunks).toString('utf8'));
      // Previously called Buffer.prototype.toString() once per chunk (40+ times).
      // Collecting Buffer chunks and decoding once uses <= 2 toString() calls total.
      expect(toStringSpy.mock.calls.length).toBeLessThanOrEqual(4);
    } finally {
      toStringSpy.mockRestore();
    }
  });
});
