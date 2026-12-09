import { lstat, readFile, realpath } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { canonicalAbsolutePathsEqual, canonicalizePath } from '@happier-dev/plugin-sdk/fs';

function missing(error: unknown): boolean {
  return Boolean(error && typeof error === 'object' && Reflect.get(error, 'code') === 'ENOENT');
}

/** Claude keys private project data by the main checkout of a linked worktree. */
export async function resolveClaudeProjectScope(directory: string): Promise<Readonly<{ workspaceRoot: string; settingsRoot: string }>> {
  const start = await canonicalizePath(directory);
  let current = start;
  while (true) {
    const git = join(current, '.git');
    try {
      const metadata = await lstat(git);
      if (metadata.isFile()) {
        const declaration = (await readFile(git, 'utf8')).match(/^gitdir:\s*(.+)\s*$/u);
        if (!declaration) throw new TypeError('Invalid Claude project worktree identity');
        const gitdir = resolve(current, declaration[1]!.trim());
        let common: string;
        try { common = resolve(gitdir, (await readFile(join(gitdir, 'commondir'), 'utf8')).trim()); }
        catch (error) { if (!missing(error)) throw error; return { workspaceRoot: current, settingsRoot: current }; }
        let backlink: string;
        try { backlink = await realpath(resolve(gitdir, (await readFile(join(gitdir, 'gitdir'), 'utf8')).trim())); }
        catch (error) { if (!missing(error)) throw error; return { workspaceRoot: current, settingsRoot: current }; }
        if (!canonicalAbsolutePathsEqual(dirname(gitdir), join(common, 'worktrees'))
          || !canonicalAbsolutePathsEqual(backlink, await realpath(git))) return { workspaceRoot: current, settingsRoot: current };
        const main = await canonicalizePath(dirname(common));
        return { workspaceRoot: current, settingsRoot: main };
      }
      return { workspaceRoot: current, settingsRoot: current };
    } catch (error) { if (!missing(error)) throw error; }
    const parent = dirname(current);
    if (parent === current) return { workspaceRoot: start, settingsRoot: start };
    current = parent;
  }
}
