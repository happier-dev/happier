import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RegistryFetchErrorV1 } from '@happier-dev/protocol/registries';

import * as scm from '@/scm/runtime';
import { createPluginManifestV2Fixture } from '@/plugins/testkit/manifestV2Fixture';
import { previewGitPluginSource, withResolvedGitPluginSource } from './git';

const { releaseFetch } = vi.hoisted(() => ({
  releaseFetch: vi.fn<typeof fetch>(async () => new Response(null, { status: 404 })),
}));

vi.mock('@happier-dev/release-runtime', async (importOriginal) => {
  const runtime = await importOriginal<typeof import('@happier-dev/release-runtime')>();
  return {
    ...runtime,
    fetchGitHubLatestRelease: (params: Parameters<typeof runtime.fetchGitHubLatestRelease>[0]) =>
      runtime.fetchGitHubLatestRelease({ ...params, fetchImpl: releaseFetch }),
  };
});

function gitSubcommandOf(args: readonly string[]): string {
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]!;
    if (arg === '-c' || arg === '-C' || arg === '--work-tree' || arg === '--git-dir') {
      index += 1;
      continue;
    }
    if (arg.startsWith('-')) continue;
    return arg;
  }
  return '';
}

async function readUploadPackEvents(tracePath: string): Promise<string[]> {
  let raw = '';
  try {
    raw = await readFile(tracePath, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return [];
    throw error;
  }
  const hierarchies: string[] = [];
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    const event = JSON.parse(line) as { event?: string; name?: string; hierarchy?: string };
    if (event.event === 'cmd_name' && event.name === 'upload-pack') {
      hierarchies.push(event.hierarchy ?? 'upload-pack');
    }
  }
  return hierarchies;
}

describe('Git plugin source acquisition', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    releaseFetch.mockReset();
  });

  it('fetches qualified release refs directly without cloning default HEAD and preserves semantics across all selection paths', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-git-preview-perf-'));
    const repo = join(root, 'repo');
    const githubLocator = 'https://github.com/example/perf-plugin';
    const otherHostLocator = 'https://git.example.org/example/perf-plugin';
    const pluginRoot = join(repo, 'plugins', 'kit');
    const realRunScmCommand = scm.runScmCommand;
    const runRepo = async (args: string[]) => {
      const result = await realRunScmCommand({ bin: 'git', cwd: repo, args });
      if (!result.success) throw new Error(result.stderr);
      return result.stdout.trim();
    };

    try {
      await mkdir(join(pluginRoot, '.codex-plugin'), { recursive: true });
      await mkdir(join(pluginRoot, 'commands'), { recursive: true });
      await writeFile(join(pluginRoot, 'commands', 'runbook.md'), 'Follow the runbook.\n');
      await runRepo(['init', '-qb', 'main']);
      await runRepo(['config', 'uploadpack.allowFilter', 'true']);

      const commitPlugin = async (version: string, message: string) => {
        await writeFile(
          join(pluginRoot, '.codex-plugin', 'plugin.json'),
          JSON.stringify({ name: 'perf-kit', version, hooks: { PostToolUse: [] } }),
        );
        await runRepo(['add', '.']);
        await runRepo(['-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-qm', message]);
        return runRepo(['rev-parse', 'HEAD']);
      };

      // 1. Lightweight tag v1.0.0 (behind HEAD, and will share its name with a branch at a different commit)
      const lightweightCommit = await commitPlugin('1.0.0', 'release 1.0.0');
      await runRepo(['tag', 'v1.0.0']);

      // 2. Annotated tag v1.1.0 (behind HEAD; tag object SHA != commit SHA)
      const annotatedCommit = await commitPlugin('1.1.0', 'release 1.1.0');
      await runRepo(['-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'tag', '-a', 'v1.1.0', '-m', 'Release 1.1.0']);
      const annotatedTagObject = await runRepo(['rev-parse', 'refs/tags/v1.1.0']);
      expect(annotatedTagObject).not.toBe(annotatedCommit);

      // 3. Same-named branch refs/heads/v1.0.0 pointing to a different commit (2.0.0)
      const branchCommit = await commitPlugin('2.0.0', 'branch v1.0.0');
      await runRepo(['branch', 'v1.0.0', branchCommit]);

      // 4. Invalid selected tree on tag v1.2.0-symlink (contains symlink 120000 inside plugins/kit)
      await runRepo(['checkout', '-qb', 'invalid-tree', branchCommit]);
      const linkTarget = join(root, 'link-target');
      await writeFile(linkTarget, '../commands');
      const linkBlob = await runRepo(['hash-object', '-w', linkTarget]);
      await runRepo(['update-index', '--add', '--cacheinfo', `120000,${linkBlob},plugins/kit/.cursor/skills`]);
      await runRepo(['-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-qm', 'invalid symlink']);
      await runRepo(['tag', 'v1.2.0-symlink']);

      // 5. Default branch HEAD advances to 3.0.0 (valid tree)
      await runRepo(['checkout', '-q', 'main']);
      const headCommit = await commitPlugin('3.0.0', 'default HEAD 3.0.0');

      const repoFileUrl = pathToFileURL(repo).href;
      let caseIndex = 0;

      const observeCase = async <T>(fn: () => Promise<T>) => {
        const tracePath = join(root, `trace-${++caseIndex}.jsonl`);
        const packetsPath = join(root, `packets-${caseIndex}.log`);
        vi.stubEnv('GIT_CONFIG_COUNT', '3');
        vi.stubEnv('GIT_CONFIG_KEY_0', `url.${repoFileUrl}.insteadOf`);
        vi.stubEnv('GIT_CONFIG_VALUE_0', githubLocator);
        vi.stubEnv('GIT_CONFIG_KEY_1', `url.${repoFileUrl}.insteadOf`);
        vi.stubEnv('GIT_CONFIG_VALUE_1', otherHostLocator);
        vi.stubEnv('GIT_CONFIG_KEY_2', 'protocol.file.allow');
        vi.stubEnv('GIT_CONFIG_VALUE_2', 'always');
        vi.stubEnv('GIT_TRACE2_EVENT', tracePath);
        vi.stubEnv('GIT_TRACE_PACKET', packetsPath);

        const commandCounts: Record<string, number> = {};
        const spy = vi.spyOn(scm, 'runScmCommand').mockImplementation(async (input) => {
          if (input.bin === 'git') {
            const subcommand = gitSubcommandOf(input.args);
            commandCounts[subcommand] = (commandCounts[subcommand] ?? 0) + 1;
          }
          return realRunScmCommand(input);
        });
        try {
          const result = await fn();
          const uploadPacks = await readUploadPackEvents(tracePath);
          return { result, commandCounts, uploadPacks, packetsPath };
        } finally {
          spy.mockRestore();
        }
      };

      // Case A: Stable release behind HEAD + same-named branch/tag disambiguation (tag wins over branch and HEAD)
      releaseFetch.mockResolvedValueOnce(Response.json({ tag_name: 'v1.0.0' }));
      const stableTag = await observeCase(() =>
        previewGitPluginSource({ locator: githubLocator, subdirectory: 'plugins/kit' }),
      );
      expect(stableTag.result).toMatchObject({
        ok: true,
        resolvedCommit: lightweightCommit,
        release: { kind: 'stableRelease', tag: 'v1.0.0' },
        summary: { version: '1.0.0' },
      });
      expect(stableTag.commandCounts).toEqual({
        'check-ref-format': 1,
        init: 1,
        remote: 1,
        fetch: 2,
        'rev-parse': 1,
        'ls-tree': 1,
        'rev-list': 1,
        checkout: 1,
      });
      expect(stableTag.uploadPacks).toEqual(['fetch/upload-pack', 'fetch/upload-pack']);

      // Case B: Annotated release tag behind HEAD (peels FETCH_HEAD^{commit} to commit SHA, not tag SHA)
      releaseFetch.mockResolvedValueOnce(Response.json({ tag_name: 'v1.1.0' }));
      const annotatedTag = await observeCase(() =>
        previewGitPluginSource({ locator: githubLocator, subdirectory: 'plugins/kit' }),
      );
      expect(annotatedTag.result).toMatchObject({
        ok: true,
        resolvedCommit: annotatedCommit,
        release: { kind: 'stableRelease', tag: 'v1.1.0' },
        summary: { version: '1.1.0' },
      });
      expect(annotatedTag.commandCounts).toEqual({
        'check-ref-format': 1,
        init: 1,
        remote: 1,
        fetch: 2,
        'rev-parse': 1,
        'ls-tree': 1,
        'rev-list': 1,
        checkout: 1,
      });
      expect(annotatedTag.uploadPacks).toEqual(['fetch/upload-pack', 'fetch/upload-pack']);

      // Case C: Same-named branch via explicit qualified ref (shared preview + install resolver)
      const branchSelection = await observeCase(() =>
        withResolvedGitPluginSource(
          { kind: 'gitCatalog', sourceId: 'vendor', itemId: 'kit' },
          {
            readCatalogPointer: async () => ({
              locator: githubLocator,
              subdirectory: 'plugins/kit',
              ref: 'refs/heads/v1.0.0',
            }),
          },
          async ({ resolved, commit }) => ({
            commit,
            version: resolved.ok ? resolved.manifest.version : null,
          }),
        ),
      );
      expect(branchSelection.result).toEqual({ commit: branchCommit, version: '2.0.0' });
      expect(branchSelection.commandCounts).toEqual({
        'check-ref-format': 1,
        init: 1,
        remote: 1,
        fetch: 2,
        'rev-parse': 1,
        'ls-tree': 1,
        'rev-list': 1,
        checkout: 1,
      });
      expect(branchSelection.uploadPacks).toEqual(['fetch/upload-pack', 'fetch/upload-pack']);

      // Case D: Missing GitHub release (404) falls back to default HEAD
      releaseFetch.mockResolvedValueOnce(new Response(null, { status: 404 }));
      const missingRelease = await observeCase(() =>
        previewGitPluginSource({ locator: githubLocator, subdirectory: 'plugins/kit' }),
      );
      expect(missingRelease.result).toMatchObject({
        ok: true,
        resolvedCommit: headCommit,
        release: { kind: 'defaultBranch' },
        summary: { version: '3.0.0' },
      });
      expect(missingRelease.commandCounts).toEqual({
        clone: 1,
        'rev-parse': 1,
        'ls-tree': 1,
        'rev-list': 1,
        fetch: 1,
        checkout: 1,
      });
      expect(missingRelease.uploadPacks).toEqual(['clone/upload-pack', 'fetch/upload-pack']);

      // Case E: Non-GitHub host falls back to default HEAD without calling GitHub release API
      const nonGithub = await observeCase(() =>
        previewGitPluginSource({ locator: otherHostLocator, subdirectory: 'plugins/kit' }),
      );
      expect(nonGithub.result).toMatchObject({
        ok: true,
        resolvedCommit: headCommit,
        release: { kind: 'defaultBranch' },
        summary: { version: '3.0.0' },
      });
      expect(nonGithub.commandCounts).toEqual({
        clone: 1,
        'rev-parse': 1,
        'ls-tree': 1,
        'rev-list': 1,
        fetch: 1,
        checkout: 1,
      });
      expect(nonGithub.uploadPacks).toEqual(['clone/upload-pack', 'fetch/upload-pack']);

      // Case F: Invalid selected tree (symlink in selected subdirectory on release tag) — 1 upload-pack, no clone, no checkout
      releaseFetch.mockResolvedValueOnce(Response.json({ tag_name: 'v1.2.0-symlink' }));
      const invalidTree = await observeCase(() =>
        previewGitPluginSource({ locator: githubLocator, subdirectory: 'plugins/kit' }),
      );
      expect(invalidTree.result).toEqual({
        ok: false,
        errorCode: 'invalid_source',
        error: 'invalid_source',
      });
      expect(invalidTree.commandCounts).toEqual({
        'check-ref-format': 1,
        init: 1,
        remote: 1,
        fetch: 1,
        'rev-parse': 1,
        'ls-tree': 1,
      });
      expect(invalidTree.uploadPacks).toEqual(['fetch/upload-pack']);

      // Case G: Missing selected subdirectory on release tag — typed invalid_source, 1 upload-pack, no checkout
      releaseFetch.mockResolvedValueOnce(Response.json({ tag_name: 'v1.0.0' }));
      await expect(
        withResolvedGitPluginSource(
          { kind: 'git', locator: githubLocator, subdirectory: 'plugins/does-not-exist' },
          {},
          async () => 'unreachable',
        ),
      ).rejects.toSatisfy((error: unknown) => error instanceof RegistryFetchErrorV1 && error.status.state === 'invalid_source');

      // Case H: Pre-aborted cancellation — zero Git subprocesses and zero upload-pack transfers
      const preAborted = new AbortController();
      preAborted.abort();
      const cancelled = await observeCase(async () => {
        await expect(
          previewGitPluginSource({ locator: otherHostLocator, subdirectory: 'plugins/kit' }, preAborted.signal),
        ).rejects.toMatchObject({ name: 'AbortError' });
      });
      expect(cancelled.commandCounts).toEqual({});
      expect(cancelled.uploadPacks).toEqual([]);

      // Case I: Mid-flight cancellation during qualified-ref acquisition
      const midFlight = new AbortController();
      releaseFetch.mockResolvedValueOnce(Response.json({ tag_name: 'v1.0.0' }));
      const midFlightCommands: string[] = [];
      const midFlightSpy = vi.spyOn(scm, 'runScmCommand').mockImplementation(async (input) => {
        if (input.bin === 'git') {
          const subcommand = gitSubcommandOf(input.args);
          midFlightCommands.push(subcommand);
          if (subcommand === 'remote') midFlight.abort();
        }
        return realRunScmCommand(input);
      });
      try {
        await expect(
          previewGitPluginSource({ locator: githubLocator, subdirectory: 'plugins/kit' }, midFlight.signal),
        ).rejects.toMatchObject({ name: 'AbortError' });
        expect(midFlightCommands).toEqual(['check-ref-format', 'init', 'remote']);
      } finally {
        midFlightSpy.mockRestore();
      }

      const selectedCommands = 32;
      for (let index = 0; index < selectedCommands; index += 1) {
        await writeFile(join(pluginRoot, 'commands', `step-${index}.md`), `Run step ${index}.\n`);
      }
      await writeFile(join(repo, 'unrelated.txt'), 'This blob is outside the selected plugin.');
      await mkdir(join(repo, '.codex-plugin'));
      await writeFile(join(repo, '.codex-plugin', 'plugin.json'), JSON.stringify({ name: 'perf-root', version: '4.0.0' }));
      const wideCommit = await commitPlugin('4.0.0', 'release 4.0.0');
      await runRepo(['tag', 'v4.0.0']);
      const selectedBlob = await runRepo(['rev-parse', 'HEAD:plugins/kit/commands/step-31.md']);
      const siblingBlob = await runRepo(['rev-parse', 'HEAD:unrelated.txt']);
      const wide = await observeCase(async () => {
        releaseFetch.mockResolvedValueOnce(Response.json({ tag_name: 'v4.0.0' }));
        return previewGitPluginSource({ locator: githubLocator, subdirectory: 'plugins/kit' });
      });
      expect(wide.result).toMatchObject({
        ok: true,
        resolvedCommit: wideCommit,
        summary: { version: '4.0.0', vendorPlugin: { contentCounts: { commands: selectedCommands + 1 } } },
      });
      const packets = await readFile(wide.packetsPath, 'utf8');
      expect(packets).toContain(`want ${selectedBlob}`);
      expect(packets).not.toContain(`want ${siblingBlob}`);
      expect(wide.uploadPacks).toHaveLength(2);

      const rootCheckout = await observeCase(async () => {
        releaseFetch.mockResolvedValueOnce(Response.json({ tag_name: 'v4.0.0' }));
        return previewGitPluginSource({ locator: githubLocator });
      });
      expect(rootCheckout.result).toMatchObject({
        ok: true, resolvedCommit: wideCommit, summary: { version: '4.0.0' },
      });
      expect(rootCheckout.uploadPacks).toHaveLength(2);

      await runRepo(['config', 'uploadpack.allowFilter', 'false']);
      const completePack = await observeCase(async () => {
        releaseFetch.mockResolvedValueOnce(Response.json({ tag_name: 'v4.0.0' }));
        return previewGitPluginSource({ locator: githubLocator, subdirectory: 'plugins/kit' });
      });
      expect(completePack.result).toEqual(wide.result);
      expect(completePack.uploadPacks).toHaveLength(1);

      const localizedRoot = join(repo, 'localized');
      await mkdir(join(localizedRoot, '.happier-plugin'), { recursive: true });
      await writeFile(join(localizedRoot, '.happier-plugin', 'plugin.json'), JSON.stringify(createPluginManifestV2Fixture({
        id: 'example.localized',
        version: '1.0.0',
        displayName: { key: 'preview.title', fallback: 'Preview kit' },
        description: { key: 'preview.description', fallback: 'Preview the kit' },
      })));
      await runRepo(['add', 'localized']);
      await runRepo(['-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-qm', 'localized preview']);
      const localized = await observeCase(() => previewGitPluginSource({ locator: otherHostLocator, subdirectory: 'localized' }));
      expect(localized.result).toMatchObject({
        ok: true, summary: { title: 'Preview kit', description: 'Preview the kit' },
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
