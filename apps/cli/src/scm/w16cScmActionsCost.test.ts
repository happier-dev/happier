import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { PLUGIN_MANIFEST, activate, activateAccount } from '@happier-dev/plugins-scm-github';
import { ScmHostingProviderContributionSchema, type WorkspaceManifest } from '@happier-dev/protocol';

import { OS_USER_FILESYSTEM_ACCESS_POLICY } from '@/rpc/handlers/fileSystem/accessPolicy/filesystemAccessPolicy';
import * as scmRuntime from './runtime';
import * as gitCheckpointCommands from './checkpoints/gitCheckpointCommands';
import { createScmHostingProviderRegistry } from './hostingProviders/registry';
import { createScmBackendRegistry } from './registry';
import { discoverScmRepositories } from './repositoryDiscovery';
import { recoverRepositoryCheckpointEvidence } from './checkpoints/recoverRepositoryCheckpointEvidence';
import { buildWorkspaceExportArtifactsWithSourcePathBlobProviderFromTransferEntries } from './workspace/workspaceExportPackaging/artifacts/fromTransferEntries';
import { createWorkspaceStagingRoot } from './workspace/workspaceExportStaging/createWorkspaceStagingRoot';
import { stageWorkspaceEntries } from './workspace/workspaceExportStaging/stageWorkspaceEntries';
import * as hashWorkspaceFileModule from './workspace/workspaceExportPackaging/hashWorkspaceFile';

const temporaryDirectories: string[] = [];
let testkit: Awaited<ReturnType<typeof createPluginTestkit>>;
let registry: ReturnType<typeof createScmHostingProviderRegistry>;

beforeAll(async () => {
  testkit = await createPluginTestkit({ manifest: PLUGIN_MANIFEST, module: { activate, activateAccount } });
  const registration = testkit.registration('scmHostingProviders', 'github');
  if (!registration) throw new Error('Bundled GitHub hosting provider did not activate');
  registry = createScmHostingProviderRegistry({
    providers: (PLUGIN_MANIFEST.contributes.scmHostingProviders ?? []).map((provider) => {
      const definition = ScmHostingProviderContributionSchema.parse(provider);
      return {
        ...definition,
        pluginId: PLUGIN_MANIFEST.id,
        displayName: typeof definition.title === 'string' ? definition.title : definition.title.fallback,
      };
    }),
    runtimeRegistrations: [{
      pluginId: PLUGIN_MANIFEST.id,
      occurrenceId: 'w16c-discovery-test',
      registration: { id: 'github', ...registration },
    }],
  });
});

afterAll(async () => { await testkit?.dispose(); });
afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(temporaryDirectories.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function tempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  temporaryDirectories.push(dir);
  return dir;
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' });
}

describe('W16-C CLI SCM actions cost contracts', () => {
  it('discoverScmRepositories overlaps candidate git config lookups with bounded concurrency instead of serializing N spawns', async () => {
    const root = await tempDir('w16c-discover-');
    const N = 12;
    for (let i = 0; i < N; i += 1) {
      const repoDir = join(root, `repo-${String(i).padStart(2, '0')}`);
      await mkdir(repoDir, { recursive: true });
      git(repoDir, 'init', '--quiet');
      const url = i === 7
        ? 'https://github.com/happier-dev/target-repo.git'
        : `https://github.com/other-org/repo-${i}.git`;
      git(repoDir, 'config', 'remote.origin.url', url);
    }

    let inFlight = 0;
    let maxConcurrent = 0;
    const realRunScmCommand = scmRuntime.runScmCommand;
    vi.spyOn(scmRuntime, 'runScmCommand').mockImplementation(async (options) => {
      inFlight += 1;
      maxConcurrent = Math.max(maxConcurrent, inFlight);
      try {
        return await realRunScmCommand(options);
      } finally {
        inFlight -= 1;
      }
    });

    const result = await discoverScmRepositories({
      request: {
        cwd: root,
        repositories: [{
          kind: 'github',
          deployment: 'https://github.com',
          repository: 'happier-dev/target-repo',
        }],
      },
      workingDirectory: root,
      accessPolicy: OS_USER_FILESYSTEM_ACCESS_POLICY,
      hostingProviderRegistry: registry,
    });

    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.matches).toHaveLength(1);
      expect(result.matches[0]?.rootPath).toBe(join(root, 'repo-07'));
      expect(result.skipped).toHaveLength(0);
    }
    // Before: sequential for-loop -> maxConcurrent === 1 (and N plugin runtime leases).
    // After: bounded concurrency 16 -> maxConcurrent >= 4!
    expect(maxConcurrent).toBeGreaterThanOrEqual(4);
  });

  it('recoverRepositoryCheckpointEvidence resolves git evidenceRoot once across N=20 turns instead of 2N git rev-parse spawns', async () => {
    const repoDir = await tempDir('w16c-checkpoint-recover-');
    git(repoDir, 'init', '--quiet');

    const N = 20;
    const turns = Array.from({ length: N }, (_, i) => ({
      sessionId: 'sess-1',
      turnId: `turn-${i}`,
      seqRange: { startSeqInclusive: i * 2 + 1, endSeqInclusive: i * 2 + 2 },
      status: 'completed' as const,
      provider: 'codex' as const,
      derivedAt: 1_760_000_000_000 + i,
      files: [{
        filePath: `src/file-${i}.ts`,
        changeKind: 'modified' as const,
        unifiedDiff: `+line ${i}`,
        provider: 'codex' as const,
        source: 'canonical_diff_tool' as const,
        confidence: 'exact' as const,
      }],
    }));

    const gitSpy = vi.spyOn(gitCheckpointCommands, 'runGitCheckpointCommand');
    await recoverRepositoryCheckpointEvidence({
      cwd: repoDir,
      sessionId: 'sess-1',
      scopeId: `sess-1:${repoDir}`,
      readTranscriptPage: async () => ({
        evidence: { turns },
        hasMore: false,
        nextAfterSeq: null,
      }),
    });

    const revParseGitPathCalls = gitSpy.mock.calls.filter(
      ([args]) => args.args[0] === 'rev-parse' && args.args[1] === '--git-path',
    );
    // Before: 2*N + 1 = 41 sequential `git rev-parse --git-path` subprocess spawns!
    // After: 1 single `git rev-parse --git-path` subprocess spawn!
    expect(revParseGitPathCalls.length).toBeLessThanOrEqual(1);
  });

  it('stageWorkspaceEntries deduplicates blob hashing for repeated digests instead of re-hashing every file entry', async () => {
    const root = await tempDir('w16c-stage-');
    const sourceDir = join(root, 'source');
    await mkdir(sourceDir, { recursive: true });

    const K = 20;
    const sharedContent = Buffer.from('shared identical payload\n'.repeat(100));
    const transferEntries = [];
    for (let i = 0; i < K; i += 1) {
      const sourcePath = join(sourceDir, `file-${i}.txt`);
      await writeFile(sourcePath, sharedContent);
      transferEntries.push({
        relativePath: `dir/file-${i}.txt`,
        sourcePath,
        kind: 'file' as const,
      });
    }

    const artifacts = await buildWorkspaceExportArtifactsWithSourcePathBlobProviderFromTransferEntries({
      entries: transferEntries,
    });
    const stagingRoot = await createWorkspaceStagingRoot({
      parentDirectory: join(root, 'staging'),
      stagingId: 'w16c-stage-test',
    });

    const hashSpy = vi.spyOn(hashWorkspaceFileModule, 'hashWorkspaceFile');
    const staged = await stageWorkspaceEntries({
      stagingRoot,
      expectedManifest: artifacts.manifest as WorkspaceManifest,
      blobProvider: artifacts.blobProvider,
      scmRegistry: createScmBackendRegistry([]),
    });

    expect(staged.verification.isVerified).toBe(true);
    expect(staged.stagedBlobs).toHaveLength(1);
    // All 20 files share 1 unique blob digest:
    // Before: 20 per-entry blob re-hashes + 20 scanWorkspaceManifest hashes + 1 blob verify = 41 hashes.
    // After: 1 unique blob hash during staging + 20 scan hashes + 1 blob verify = 22 hashes (19 redundant blob hashes eliminated!).
    expect(hashSpy.mock.calls.length).toBeLessThanOrEqual(K + 2);
  });
});
