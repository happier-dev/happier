import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { canAgentCliRunInSessionTarget, installAgentCliForTarget } from './install.js';
import type { AgentCliRuntimeDescriptor } from './resolution.js';

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });

/** The other CPU architecture than this Machine's (a Session target this Machine cannot run its own CLI in). */
const foreign = process.arch === 'arm64' ? 'x64' as const : 'arm64' as const;

function runtime(managedInstall: AgentCliRuntimeDescriptor['managedInstall'], manualInstallRecipes: AgentCliRuntimeDescriptor['manualInstallRecipes'] = null): AgentCliRuntimeDescriptor {
  return { id: 'fixture-rel', title: 'Fixture', binaryName: 'omp', knownUserBinDirSuffixes: null, sourcePreferenceDefault: 'system-first',
    manualInstallKind: manualInstallRecipes ? 'vendor_recipe' : null, manualInstallRecipes, acceptsJavaScriptFileOverride: false, managedInstall } as AgentCliRuntimeDescriptor;
}

describe('canAgentCliRunInSessionTarget (an Agent in a sandbox or a server folder)', () => {
  const run = (cmd: string, requiresAdmin = false) => ({ linux: [{ cmd, args: [], requiresAdmin }] });
  it.each([
    ['its release', runtime({ kind: 'github_release_binary', githubRepo: 'example/omp', binaryName: 'omp' }), false, true],
    ['its install recipe', runtime(null, run('sh')), false, true],
    ['a recipe that needs an administrator', runtime(null, run('sudo', true)), false, false],
    ['a package this Machine unpacks', runtime({ kind: 'managed_package', packageName: 'fixture', binSubpath: 'bin' } as never), false, false],
    ['the native program found here', runtime({ kind: 'managed_package', packageName: 'fixture', binSubpath: 'bin' } as never), true, true],
    ['no declared CLI', null, false, false],
  ])('answers for %s', async (_name, runtimeSpec, native, expected) => {
    expect(await canAgentCliRunInSessionTarget({ runtimeSpec, platform: 'linux', isNativeProgram: async () => native })).toBe(expected);
  });

  it('takes the declaration of an Agent that needs this Machine before its release or its program', async () => {
    expect(await canAgentCliRunInSessionTarget({ sessionTarget: 'unsupported', platform: 'linux', isNativeProgram: async () => true,
      runtimeSpec: runtime({ kind: 'github_release_binary', githubRepo: 'example/omp', binaryName: 'omp' }) })).toBe(false);
  });
});

describe('installAgentCliForTarget (an Agent CLI release for another platform, staged on this Machine)', () => {
  it('updates a staged target when its stable release moves and reuses the same asset', async () => {
    const tools = await mkdtemp(join(tmpdir(), 'cli-target-')); roots.push(tools);
    const downloads: string[] = [];
    let tag = 'v1.2.3';
    const stage = () => installAgentCliForTarget({
      runtimeSpec: runtime({ kind: 'github_release_binary', githubRepo: 'example/omp', binaryName: 'omp' }),
      target: { platform: 'linux', arch: foreign },
      env: { ...process.env, HAPPIER_MANAGED_TOOLS_ROOT: tools, HAPPIER_HOME_DIR: tools },
      deps: {
        // GitHub is the boundary: both architectures are published.
        fetchGitHubLatestRelease: async () => ({ tag_name: tag, assets: ['omp-linux-arm64', 'omp-linux-x64'].map(name => ({
          name, browser_download_url: `https://example.test/${tag}/${name}`,
          digest: `sha256:${(tag === 'v1.2.3' ? 'a' : 'b').repeat(64)}` })) }),
        downloadGitHubReleaseAsset: async params => { downloads.push(params.url); await writeFile(params.destinationPath, 'bin'); },
        extractGitHubReleaseAsset: async params => { await mkdir(dirname(params.outputPath!), { recursive: true }); await writeFile(params.outputPath!, tag); },
      },
    });
    const first = await stage();
    expect(first).toMatchObject({ ok: true, alreadyInstalled: false });
    tag = 'v1.2.4';
    const updated = await stage();
    expect(updated).toMatchObject({ ok: true, alreadyInstalled: false });
    expect(await stage()).toMatchObject({ ok: true, alreadyInstalled: true });
    expect(downloads).toEqual(['v1.2.3', 'v1.2.4'].map(version => `https://example.test/${version}/omp-linux-${foreign}`));
    if (!updated.ok) return;
    expect(updated.command.startsWith(join(tools, 'targets', `linux-${foreign}`, 'providers', 'fixture-rel'))).toBe(true);
    expect(updated.files).toEqual(['bin/omp']);
    await expect(readFile(updated.command, 'utf8')).resolves.toBe('v1.2.4');
  });

  it('a CLI without a GitHub release cannot be staged for another platform (`no-recipe`)', async () => {
    const result = await installAgentCliForTarget({ runtimeSpec: runtime(null, { linux: [{ cmd: 'sh', args: ['-c', 'true'] }] }),
      target: { platform: 'linux', arch: foreign } });
    expect(result).toMatchObject({ ok: false, errorCode: 'no-recipe' });
  });
});
