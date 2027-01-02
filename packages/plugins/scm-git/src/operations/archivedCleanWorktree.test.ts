import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, writeFile, rm, access, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createRealGitScmBackendRuntimeServices, runWithGitScmCommandRunner, runWithRealGitScmRuntime } from '../testkit/scmRuntime.test-support.js';
import { createGitBackend } from '../backend.js';

const removeArchivedClean = (input: Parameters<NonNullable<ReturnType<typeof createGitBackend>['worktreeRemoveArchivedClean']>>[0]) =>
  createGitBackend().worktreeRemoveArchivedClean?.(input) ?? Promise.resolve({ status: 'unavailable' as const });

const roots: string[] = [];
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
afterEach(async () => { await Promise.all(roots.splice(0).map(path => rm(path, { recursive: true, force: true }))); });

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'happier-archive-git-')); roots.push(root);
  const remote = join(root, 'remote.git'); const repo = join(root, 'repository'); const path = join(root, 'session-checkout');
  await mkdir(repo);
  git(root, 'init', '--bare', remote);
  git(repo, 'init', '-b', 'main');
  git(repo, 'config', 'user.name', 'Fixture'); git(repo, 'config', 'user.email', 'fixture@example.invalid');
  await writeFile(join(repo, 'tracked'), 'original');
  await writeFile(join(repo, '.gitignore'), 'ignored\n');
  git(repo, 'add', '.'); git(repo, 'commit', '-m', 'initial');
  git(repo, 'remote', 'add', 'origin', `file://${remote}`); git(repo, 'push', '-u', 'origin', 'main');
  git(repo, 'fetch', 'origin'); git(repo, 'worktree', 'add', '-b', 'session-exact', path, 'main');
  git(repo, 'remote', 'set-url', 'origin', 'https://github.com/acme/repo.git');
  const context = { cwd: repo, projectKey: repo, detection: { isRepo: true, rootPath: repo, mode: '.git' as const },
    beforeFilesystemMutation: async () => {} };
  const request = { worktreePath: path, expectedBranchName: 'session-exact', expectedRemoteUrl: 'https://github.com/acme/repo.git' };
  return { root, remote, repo, path, context, request };
}

describe('archived Session Git worktree cleanup', () => {
  it('retires from the exact checkout when its repository root is not carried by the target', async () => {
    const f = await fixture();
    const result = await runWithRealGitScmRuntime(() => removeArchivedClean({
      context: { ...f.context, cwd: f.path }, request: f.request,
    }));
    expect(result).toEqual({ status: 'removed' });
    await expect(access(f.path)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('removes only a clean exact linked checkout and preserves its branch', async () => {
    const f = await fixture();
    const result = await runWithRealGitScmRuntime(() => removeArchivedClean({ context: f.context, request: f.request }));
    expect(result).toEqual({ status: 'removed' });
    await expect(access(f.path)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(git(f.repo, 'rev-parse', '--verify', 'refs/heads/session-exact')).toBeTruthy();
  });

  it.each(['tracked', 'untracked', 'ignored', 'unpublished', 'occupied', 'foreign'] as const)('retains %s user work', async kind => {
    const f = await fixture();
    if (kind === 'tracked') await writeFile(join(f.path, 'tracked'), 'changed');
    if (kind === 'untracked') await writeFile(join(f.path, 'new-file'), 'saved');
    if (kind === 'ignored') await writeFile(join(f.path, 'ignored'), 'saved');
    if (kind === 'unpublished') { await writeFile(join(f.path, 'tracked'), 'commit'); git(f.path, 'add', '.'); git(f.path, 'commit', '-m', 'unpublished'); }
    const request = kind === 'foreign' ? { ...f.request, expectedRemoteUrl: 'https://other.invalid/repository' }
      : kind === 'occupied' ? { ...f.request, expectedBranchName: 'another-session' } : f.request;
    const result = await runWithRealGitScmRuntime(() => removeArchivedClean({ context: f.context, request }));
    expect(result.status).toBe('retained');
    await expect(access(f.path)).resolves.toBeUndefined();
  });

  it('keeps a file that arrives after the last read, also when Git is set not to show untracked files', async () => {
    const f = await fixture();
    git(f.repo, 'config', 'status.showUntrackedFiles', 'no');
    const gitRuntime = createRealGitScmBackendRuntimeServices();
    let removals = 0;
    const result = await runWithRealGitScmRuntime(() => runWithGitScmCommandRunner(async input => {
      if (input.args.includes('worktree') && input.args.includes('remove')) {
        removals += 1;
        await writeFile(join(f.path, 'new-file'), 'saved');
      }
      return 'stdoutConsumer' in input ? gitRuntime.runCommandStreaming!(input) : gitRuntime.runCommand(input);
    }, () => removeArchivedClean({ context: f.context, request: f.request })));

    expect(removals).toBe(1);
    expect(await readFile(join(f.path, 'new-file'), 'utf8')).toBe('saved');
    expect(result).toEqual({ status: 'retained', reason: 'changed_files' });
  });

  it.each(['assume-unchanged', 'skip-worktree'])('retains an edit hidden by %s', async flag => {
    const f = await fixture();
    git(f.path, 'update-index', `--${flag}`, 'tracked');
    await writeFile(join(f.path, 'tracked'), 'hidden edit');
    expect(git(f.path, 'status', '--porcelain')).toBe('');

    const result = await runWithRealGitScmRuntime(() => removeArchivedClean({ context: f.context, request: f.request }));
    expect(result).toEqual({ status: 'retained', reason: 'changed_files' });
    expect(await readFile(join(f.path, 'tracked'), 'utf8')).toBe('hidden edit');
  });

  it('removes a clean checkout with an unchanged skip-worktree file', async () => {
    const f = await fixture();
    git(f.path, 'update-index', '--skip-worktree', 'tracked');
    expect(git(f.path, 'ls-files', '-v', 'tracked')).toBe('S tracked');

    const result = await runWithRealGitScmRuntime(() => removeArchivedClean({ context: f.context, request: f.request }));
    expect(result).toEqual({ status: 'removed' });
    await expect(access(f.path)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('removes a clean sparse checkout with absent tracked files', async () => {
    const f = await fixture();
    git(f.path, 'sparse-checkout', 'set', '--no-cone', '/.gitignore');
    expect(git(f.path, 'ls-files', '-v', 'tracked')).toBe('S tracked');
    await expect(access(join(f.path, 'tracked'))).rejects.toMatchObject({ code: 'ENOENT' });

    const result = await runWithRealGitScmRuntime(() => removeArchivedClean({ context: f.context, request: f.request }));
    expect(result).toEqual({ status: 'removed' });
    await expect(access(f.path)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it.each(['same', 'swapped', 'older Git'] as const)('compares each archived commit to the same literal path: %s', async mode => {
    const f = await fixture();
    const paths = ['word space', 'wordspace'] as const;
    for (const name of paths) await writeFile(join(f.repo, name), 'old\n');
    git(f.repo, 'add', '.');
    git(f.repo, 'commit', '-m', 'both files');
    git(f.path, 'merge', '--ff-only', 'main');
    const changes = ['first', 'second'] as const;
    for (const [index, path] of paths.entries()) {
      await writeFile(join(f.path, path), changes[index] + '\n');
      git(f.path, 'commit', '-am', `Session change ${index}`);
      const landedPath = mode === 'swapped' ? paths[1 - index]! : path;
      await writeFile(join(f.repo, landedPath), changes[index] + '\n');
      git(f.repo, 'commit', '-am', `Independent review change ${index}`);
    }
    git(f.repo, 'update-ref', 'refs/remotes/origin/main', 'main');
    // Both branches change the same set of paths and Git marks every patch as landed.
    expect(git(f.path, 'cherry', 'origin/main').split('\n').map(line => line.slice(0, 1))).toEqual(['-', '-']);

    const cleanup = () => removeArchivedClean({ context: f.context, request: f.request });
    const gitRuntime = createRealGitScmBackendRuntimeServices();
    const result = mode === 'older Git' ? await runWithRealGitScmRuntime(() => runWithGitScmCommandRunner(input => {
      if (input.args[0] === 'patch-id' && input.args.includes('--verbatim')) {
        return Promise.resolve({ success: false, stdout: '', stderr: "error: unknown option 'verbatim'", exitCode: 129 });
      }
      return 'stdoutConsumer' in input ? gitRuntime.runCommandStreaming!(input) : gitRuntime.runCommand(input);
    }, cleanup)) : await runWithRealGitScmRuntime(cleanup);
    if (mode === 'same') {
      expect(result).toEqual({ status: 'removed' });
    } else {
      // An older Git can't compare the patches, so it has no answer about the commits.
      expect(result).toEqual(mode === 'swapped' ? { status: 'retained', reason: 'unpublished_commits' } : { status: 'unavailable' });
      await expect(access(f.path)).resolves.toBeUndefined();
    }
  });

  const removeWithFailedRead = (f: Awaited<ReturnType<typeof fixture>>, fails: (args: readonly string[]) => boolean) => {
    const gitRuntime = createRealGitScmBackendRuntimeServices();
    return runWithRealGitScmRuntime(() => runWithGitScmCommandRunner(input => {
      if (fails(input.args)) return Promise.resolve({ success: false, stdout: '', stderr: 'fatal: unable to read', exitCode: 128 });
      return 'stdoutConsumer' in input ? gitRuntime.runCommandStreaming!(input) : gitRuntime.runCommand(input);
    }, () => removeArchivedClean({ context: f.context, request: f.request })));
  };

  it.each([
    ['nothing', () => false, { status: 'removed' }],
    ['the list of landed patches', (args: readonly string[]) => args[0] === 'cherry', { status: 'unavailable' }],
    ['the search for merge commits', (args: readonly string[]) => args[0] === 'rev-list' && args.includes('--merges'), { status: 'unavailable' }],
    ['the branches of origin', (args: readonly string[]) => args[0] === 'for-each-ref' && args.at(-1) === 'refs/remotes/origin', { status: 'unavailable' }],
  ] as const)('does not call rebased commits unpublished when Git fails to read %s', async (_read, fails, expected) => {
    const f = await fixture();
    git(f.repo, 'update-ref', '--no-deref', '-d', 'refs/remotes/origin/HEAD');
    for (const name of ['first', 'second']) {
      await writeFile(join(f.path, name), name);
      git(f.path, 'add', name);
      git(f.path, 'commit', '-m', name);
    }
    await writeFile(join(f.repo, 'other'), 'other');
    git(f.repo, 'add', 'other');
    git(f.repo, 'commit', '-m', 'other work');
    git(f.repo, 'cherry-pick', 'main..session-exact');
    git(f.repo, 'update-ref', 'refs/remotes/origin/main', 'main');

    expect(await removeWithFailedRead(f, fails)).toEqual(expected);
    if (expected.status === 'unavailable') expect(await readFile(join(f.path, 'second'), 'utf8')).toBe('second');
  });

  it.each([true, false])('lets a later origin branch answer after one that could not be read (landed there: %s)', async landed => {
    const f = await fixture();
    git(f.repo, 'update-ref', '--no-deref', '-d', 'refs/remotes/origin/HEAD');
    await writeFile(join(f.path, 'session-work'), 'saved');
    git(f.path, 'add', 'session-work');
    git(f.path, 'commit', '-m', 'session work');
    // Git lists this branch before main. It changes the same file, so each branch needs its own comparison.
    git(f.repo, 'switch', '-c', 'earlier');
    await writeFile(join(f.repo, 'session-work'), 'different');
    git(f.repo, 'add', 'session-work');
    git(f.repo, 'commit', '-m', 'different work');
    const earlier = git(f.repo, 'rev-parse', 'HEAD');
    git(f.repo, 'update-ref', 'refs/remotes/origin/earlier', earlier);
    git(f.repo, 'switch', 'main');
    await writeFile(join(f.repo, 'session-work'), landed ? 'saved' : 'something else');
    git(f.repo, 'add', 'session-work');
    git(f.repo, 'commit', '-m', 'published work');
    git(f.repo, 'update-ref', 'refs/remotes/origin/main', 'main');

    let failed = 0;
    const result = await removeWithFailedRead(f, args => {
      const fails = args[0] === 'cherry' && args[1] === earlier;
      if (fails) failed += 1;
      return fails;
    });
    expect(failed).toBeGreaterThan(0);
    expect(result).toEqual(landed ? { status: 'removed' } : { status: 'unavailable' });
  });

  it('still calls commits unpublished when another origin branch has an unrelated history', async () => {
    const f = await fixture();
    git(f.repo, 'update-ref', '--no-deref', '-d', 'refs/remotes/origin/HEAD');
    git(f.repo, 'update-ref', 'refs/remotes/origin/pages', git(f.repo, 'commit-tree', '-m', 'pages', 'main^{tree}'));
    await writeFile(join(f.path, 'session-work'), 'saved');
    git(f.path, 'add', 'session-work');
    git(f.path, 'commit', '-m', 'session work');

    const result = await runWithRealGitScmRuntime(() => removeArchivedClean({ context: f.context, request: f.request }));
    expect(result).toEqual({ status: 'retained', reason: 'unpublished_commits' });
  });

  it.each(['rebase', 'squash'] as const)('retains an archived checkout when a %s changes only the indentation', async mode => {
    const f = await fixture();
    const filename = 'example.py';
    await writeFile(join(f.repo, filename), 'def run():\n    if ready:\n        wait()\n');
    git(f.repo, 'add', filename);
    git(f.repo, 'commit', '-m', 'Base Python file');
    git(f.path, 'merge', '--ff-only', 'main');

    if (mode === 'squash') {
      await writeFile(join(f.path, filename), 'def run():\n    if ready:\n        begin()\n');
      git(f.path, 'commit', '-am', 'Begin');
    }
    const sessionContents = 'def run():\n    if ready:\n        finish()\n';
    await writeFile(join(f.path, filename), sessionContents);
    git(f.path, 'commit', '-am', 'Finish conditionally');
    await writeFile(join(f.repo, filename), 'def run():\n    if ready:\n    finish()\n');
    git(f.repo, 'commit', '-am', 'Finish with different indentation');
    git(f.repo, 'update-ref', 'refs/remotes/origin/main', 'main');

    const result = await runWithRealGitScmRuntime(() => removeArchivedClean({ context: f.context, request: f.request }));
    expect(result).toEqual({ status: 'retained', reason: 'unpublished_commits' });
    expect(await readFile(join(f.path, filename), 'utf8')).toBe(sessionContents);
  });

  it('retains a checkout after archive authority withdraws or ignored files appear at the final effect boundary', async () => {
    const f = await fixture();
    const denied = await runWithRealGitScmRuntime(() => removeArchivedClean({
      context: { ...f.context, beforeFilesystemMutation: async () => { throw new Error('in use'); } }, request: f.request,
    }));
    expect(denied).toEqual({ status: 'retained', reason: 'in_use' });
    const changed = await runWithRealGitScmRuntime(() => removeArchivedClean({
      context: { ...f.context, beforeFilesystemMutation: async () => { await writeFile(join(f.path, 'ignored'), 'late user work'); } },
      request: f.request,
    }));
    expect(changed).toEqual({ status: 'retained', reason: 'changed_files' });
    await expect(access(join(f.path, 'ignored'))).resolves.toBeUndefined();
  });

  it('refuses another repository worktree even when its branch and remote match', async () => {
    const source = await fixture(); const foreign = await fixture();
    const result = await runWithRealGitScmRuntime(() => removeArchivedClean({ context: source.context,
      request: { ...source.request, worktreePath: foreign.path } }));
    expect(result).toEqual({ status: 'retained', reason: 'checkout_mismatch' });
    await expect(access(foreign.path)).resolves.toBeUndefined();
  });

  it.each(['origin', 'secondary'] as const)('uses verified origin tips for a squash published to %s', async publishedRemote => {
    const f = await fixture();
    const secondary = join(f.root, 'secondary.git');
    git(f.root, 'init', '--bare', secondary);
    git(f.repo, 'remote', 'add', 'secondary', secondary);
    git(f.repo, 'push', 'secondary', 'main');
    git(f.repo, 'symbolic-ref', 'refs/remotes/secondary/HEAD', 'refs/remotes/secondary/main');
    expect(git(f.repo, 'for-each-ref', 'refs/remotes/origin/HEAD')).toBe('');

    await writeFile(join(f.path, 'session-work'), 'saved\n');
    git(f.path, 'add', 'session-work');
    git(f.path, 'commit', '-m', 'session work');
    git(f.repo, 'merge', '--squash', 'session-exact');
    git(f.repo, 'commit', '-m', 'published work');
    if (publishedRemote === 'origin') {
      git(f.repo, 'push', f.remote, 'main');
      git(f.repo, 'fetch', f.remote, 'refs/heads/main:refs/remotes/origin/main');
    } else {
      git(f.repo, 'push', 'secondary', 'main');
    }

    expect(git(f.path, 'for-each-ref', '--contains', 'HEAD', 'refs/remotes')).toBe('');
    const result = await runWithRealGitScmRuntime(() => removeArchivedClean({ context: f.context, request: f.request }));
    if (publishedRemote === 'origin') {
      expect(result).toEqual({ status: 'removed' });
      await expect(access(f.path)).rejects.toMatchObject({ code: 'ENOENT' });
    } else {
      expect(result).toEqual({ status: 'retained', reason: 'unpublished_commits' });
      await expect(access(f.path)).resolves.toBeUndefined();
    }
  });

  it('prunes disjoint origin tips in one Git observation and still removes an exact equivalent checkout', async () => {
    const f = await fixture();
    git(f.repo, 'update-ref', '--no-deref', '-d', 'refs/remotes/origin/HEAD');
    const base = git(f.repo, 'rev-parse', 'main');
    await writeFile(join(f.path, 'session-work'), 'saved');
    git(f.path, 'add', 'session-work');
    git(f.path, 'commit', '-m', 'session work');
    const gitRuntime = createRealGitScmBackendRuntimeServices();
    const census = async () => {
      const commands: string[][] = [];
      const result = await runWithRealGitScmRuntime(() => runWithGitScmCommandRunner(input => {
        commands.push([...input.args]);
        return 'stdoutConsumer' in input ? gitRuntime.runCommandStreaming!(input) : gitRuntime.runCommand(input);
      }, () => removeArchivedClean({ context: f.context, request: f.request })));
      return { result, commands };
    };
    const addOrigins = async (start: number, end: number) => {
      for (let index = start; index < end; index += 1) {
        git(f.repo, 'switch', '-c', `unrelated-${index}`, base);
        await writeFile(join(f.repo, `unrelated-${index}`), 'unrelated');
        git(f.repo, 'add', `unrelated-${index}`);
        git(f.repo, 'commit', '-m', `unrelated ${index}`);
        git(f.repo, 'update-ref', `refs/remotes/origin/unrelated-${index}`, 'HEAD');
        git(f.repo, 'switch', 'main');
      }
    };
    await addOrigins(0, 2);
    const few = await census();
    await addOrigins(2, 20);
    const many = await census();
    expect(few.result).toEqual({ status: 'retained', reason: 'unpublished_commits' });
    expect(many.result).toEqual(few.result);
    expect(many.commands).toHaveLength(few.commands.length);
    expect(many.commands.filter(args => args[0] === 'cherry')).toEqual([]);

    git(f.repo, 'switch', '-c', 'equivalent', base);
    git(f.repo, 'merge', '--squash', 'session-exact');
    git(f.repo, 'commit', '-m', 'published work');
    git(f.repo, 'update-ref', 'refs/remotes/origin/equivalent', 'HEAD');
    git(f.repo, 'switch', 'main');
    const landed = await census();
    expect(landed.result).toEqual({ status: 'removed' });
    await expect(access(f.path)).rejects.toMatchObject({ code: 'ENOENT' });
  }, 60_000);

  it('skips repeated remote/patch-id publication scan on second pass when HEAD OID is unchanged', async () => {
    const f = await fixture();
    const invokedArgs: string[][] = [];
    const result = await runWithGitScmCommandRunner(async (input) => {
      invokedArgs.push(input.args);
      const stdout = execFileSync(input.command, input.args, {
        cwd: input.cwd,
        input: input.stdin,
        encoding: 'utf8',
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      return { success: true, stdout, stderr: '', exitCode: 0 };
    }, () => removeArchivedClean({ context: f.context, request: f.request }));

    expect(result).toEqual({ status: 'removed' });
    const publishedChecks = invokedArgs.filter((args) => args[0] === 'for-each-ref' && args.includes('--contains'));
    expect(publishedChecks).toHaveLength(1);
  });
});
