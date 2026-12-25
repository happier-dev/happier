import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDaemonPluginDevelopmentRootsOwner } from './developmentRoots';

const tempDirs: string[] = [];

async function createDir(prefix: string): Promise<string> {
  const dir = await realpath(await mkdtemp(join(tmpdir(), prefix)));
  tempDirs.push(dir);
  return dir;
}

describe('W8-LOCAL-7: daemon developmentRoots parallel candidate attach and removal', () => {
  afterEach(async () => {
    await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
  });

  it('attaches and removes D=4 independent collection candidates in parallel waves', async () => {
    const happyHomeDir = await createDir('happier-devroots-parallel-home-');
    const pluginsDir = join(happyHomeDir, 'plugins');
    const candidateNames = ['alpha', 'beta', 'gamma', 'delta'];
    const candidatePaths: string[] = [];
    for (const name of candidateNames) {
      const dir = join(pluginsDir, name);
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, 'package.json'), JSON.stringify({ name: `dev-${name}`, version: '1.0.0' }));
      candidatePaths.push(await realpath(dir));
    }

    let inFlightAttach = 0;
    let maxConcurrentAttach = 0;
    let releaseAttachBarrier!: () => void;
    const attachBarrier = new Promise<void>((resolve) => {
      releaseAttachBarrier = resolve;
    });

    let inFlightRemove = 0;
    let maxConcurrentRemove = 0;
    let releaseRemoveBarrier!: () => void;
    const removeBarrier = new Promise<void>((resolve) => {
      releaseRemoveBarrier = resolve;
    });

    const collectionObserver: { onChange: (() => void) | null } = { onChange: null };

    const owner = createDaemonPluginDevelopmentRootsOwner({
      happyHomeDir,
      submitObservation: async ({ request }) => ({
        kind: 'committed',
        pluginId: `dev.${request.projectRoot.split('/').pop()}`,
        occurrenceId: `occ-${request.projectRoot.split('/').pop()}`,
      }),
      startCollectionObserver: async (_rootPath, onChange) => {
        collectionObserver.onChange = onChange;
        return { stop() {} };
      },
      startSourceObserver: async (rootPath, onObservation) => {
        inFlightAttach += 1;
        maxConcurrentAttach = Math.max(maxConcurrentAttach, inFlightAttach);
        if (inFlightAttach === candidateNames.length) {
          releaseAttachBarrier();
        }
        // Wait briefly so concurrent callers overlap; serial callers will never overlap.
        await Promise.race([
          attachBarrier,
          new Promise<void>((resolve) => setTimeout(resolve, 60)),
        ]);
        inFlightAttach -= 1;
        await onObservation({
          ok: true,
          sourceKind: 'packageRoot',
          sourceRootPath: rootPath,
          request: {
            kind: 'development',
            projectRoot: rootPath,
            pluginId: `dev.${rootPath.split('/').pop()}`,
          },
          observedRelativePaths: [],
          declaredDependencies: {},
          observedDirectoryPaths: [],
        });
        return {
          stop: async () => undefined,
          failure: new Promise<never>(() => {}),
        };
      },
      prepareSourceRemoval: async () => {
        inFlightRemove += 1;
        maxConcurrentRemove = Math.max(maxConcurrentRemove, inFlightRemove);
        if (inFlightRemove === candidateNames.length) {
          releaseRemoveBarrier();
        }
        await Promise.race([
          removeBarrier,
          new Promise<void>((resolve) => setTimeout(resolve, 60)),
        ]);
        inFlightRemove -= 1;
        return {
          abort: async () => undefined,
          adopt: async () => undefined,
        };
      },
    });

    try {
      await owner.initialize();
      expect(owner.readStatus().plugins).toHaveLength(candidateNames.length);
      expect(maxConcurrentAttach).toBe(candidateNames.length);

      // Remove all 4 candidate directories and trigger collection reconciliation.
      await Promise.all(candidatePaths.map((dir) => rm(dir, { recursive: true, force: true })));
      if (!collectionObserver.onChange) throw new Error('Expected the collection observer to start');
      collectionObserver.onChange();
      // Wait for collection reconciliation to finish.
      await vi.waitFor(() => {
        expect(owner.readStatus().plugins).toHaveLength(0);
      });
      expect(maxConcurrentRemove).toBe(candidateNames.length);
    } finally {
      await owner.stop();
    }
  });
});
