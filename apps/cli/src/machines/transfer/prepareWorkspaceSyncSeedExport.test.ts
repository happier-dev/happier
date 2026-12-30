import { mkdir, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { getHappierTempRoot } from '@happier-dev/cli-common/tempDirs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createScmBackendRegistry } from '@/scm/registry';
import { materializeWorkspaceExportArtifactsWithScmWorkspace } from '@/scm/workspace/workspaceExportMaterialization';
import { removeTempDir } from '@/testkit/fs/tempDir';
import { createWorkspaceSyncSeedExport, materializeWorkspaceSyncSeedExport } from '@/workspaces/sync/workspaceSyncSeedTransfer';
import { createDirectTransferServerLifecycle } from './directTransferServerLifecycle';
import { prepareWorkspaceSyncSeedExport } from './prepareWorkspaceSyncSeedExport';

afterEach(() => { vi.unstubAllEnvs(); });

describe('the first copy of a project', () => {
  it.each([
    { name: 'a list of files above the in-memory limit', folder: Array.from({ length: 4 }, (_, part) => `${part}`.repeat(200)).join('/'), text: () => 'same' },
    { name: 'thousands of different files', folder: 'src', text: (index: number) => `file ${index}` },
  ])('reaches the other computer with $name, and leaves nothing behind', async ({ folder, text }) => {
    const files = 3_000;
    const root = await mkdtemp(join(tmpdir(), 'happier-first-copy-'));
    const temporary = join(root, 'temporary');
    const sourcePath = join(root, 'source');
    const targetPath = join(root, 'target');
    await mkdir(temporary);
    vi.stubEnv('TMPDIR', temporary);
    vi.stubEnv('TMP', temporary);
    vi.stubEnv('TEMP', temporary);
    const registry = createScmBackendRegistry([]);
    const lifecycle = createDirectTransferServerLifecycle({ bindPort: 0, listenerClasses: ['loopback_http'] });
    const operationId = 'first-copy';
    try {
      await mkdir(join(sourcePath, folder), { recursive: true });
      for (let index = 0; index < files; index += 1) await writeFile(join(sourcePath, folder, `${index}.txt`), text(index));

      const published = await prepareWorkspaceSyncSeedExport({ lifecycle,
        request: { operationId, sourceWorkspaceRefId: 'source', targetMachineId: 'target', seedRequestKey: 'a'.repeat(64), contentPolicy: {
          v: 1, selection: 'all_files', extraIgnorePatterns: [], extraIncludePatterns: [], policyDigest: 'policy' } },
        prepareSourceSeedExport: async () => await createWorkspaceSyncSeedExport({ operationId, activeServerDir: root, sourcePath, registry,
          workspaceTransfer: { includeIgnoredMode: 'exclude', ignoredIncludeGlobs: [] } }) });
      const custody = await materializeWorkspaceSyncSeedExport({ operationId, targetPath,
        requestPayload: async request => await lifecycle.requestPayloadFile({ ...request, envelope: null,
          endpointCandidates: published.endpointCandidates }),
        materializeWorkspaceExportArtifacts: async request => await materializeWorkspaceExportArtifactsWithScmWorkspace({ ...request, registry }) });
      await custody.commit();

      expect(await readdir(join(targetPath, folder))).toHaveLength(files);
      expect(await readFile(join(targetPath, folder, `${files - 1}.txt`), 'utf8')).toBe(text(files - 1));
      lifecycle.clearPublishedTransfer(operationId);
      await vi.waitFor(async () => expect(await readdir(getHappierTempRoot(temporary))).toEqual([]));
    } finally {
      await lifecycle.stop();
      vi.unstubAllEnvs();
      await removeTempDir(root);
    }
  }, 120_000);
});
