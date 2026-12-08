import { execFileSync } from 'node:child_process';
import { readdir, lstat, rm } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { hasOpenHandles } from './laneWorktree.mjs';
import { isDirectoryTreeOlderThan } from '../../apps/stack/scripts/utils/fs/directory_retention.mjs';
import { withWorkspaceBundleLock, WORKSPACE_BUNDLE_LOCK_BUSY_ERROR_CODE } from './workspaceBundleLock.mjs';

// Match the existing host workspace-output retention. Progress, verdicts and
// pending attribution remain; only compiler-reconstructible data expires.
const RETENTION_MS = 48 * 60 * 60 * 1000;
const directories = async path => (await readdir(path, { withFileTypes: true }).catch(error => {
  if (error.code !== 'ENOENT') throw error;
  return [];
})).filter(entry => entry.isDirectory()).map(entry => join(path, entry.name));

export async function reclaimCommitTypecheckCaches({ cacheRoot, apply = false, now = Date.now() }) {
  const result = { candidates: [], removed: [] };
  for (const kind of ['commit-typecheck', 'commit-typecheck-worker']) {
    for (const slug of await directories(join(cacheRoot, kind))) {
      if (kind === 'commit-typecheck-worker' && /^git-worker\.[A-Za-z0-9]+$/u.test(basename(slug))) {
        // Interrupted transport teardown can leave its unique tool checkout.
        // Reuse the compiler-cache retention boundary and system-wide handle
        // owner; an old runner can still be serving an admitted long check.
        if (await isDirectoryTreeOlderThan(slug, now - RETENTION_MS)) {
          result.candidates.push(slug);
          if (apply) {
            try {
              await withWorkspaceBundleLock(async ({ assertOwned }) => {
                if (!await isDirectoryTreeOlderThan(slug, now - RETENTION_MS) || await hasOpenHandles(slug)) return;
                assertOwned();
                await rm(slug, { recursive: true, force: true });
                result.removed.push(slug);
              }, { lockPath: `${slug}.lock`, wait: false, env: {} });
            } catch (error) {
              if (error.code !== WORKSPACE_BUNDLE_LOCK_BUSY_ERROR_CODE) throw error;
            }
          }
        }
        continue;
      }
      const states = [slug, ...(await directories(slug)).filter(path => /\/(?:lane-[a-z0-9-]+|local-replay)$/u.test(path.replaceAll('\\', '/')))];
      for (const state of states) {
        const cutoff = now - RETENTION_MS;
        const candidates = [];
        const payloads = [join(state, 'worktree'), ...await directories(join(state, 'declarations')),
          ...await directories(join(state, 'results'))];
        for (const path of payloads) {
          if (await isDirectoryTreeOlderThan(path, cutoff)) candidates.push(path);
        }
        result.candidates.push(...candidates);
        if (!apply || !candidates.length) continue;
        try {
          await withWorkspaceBundleLock(async ({ assertOwned }) => {
            for (const path of candidates) {
              if (!await isDirectoryTreeOlderThan(path, cutoff)) continue;
              assertOwned();
              if (path === join(state, 'worktree')) {
                const marker = await lstat(join(path, '.git')).catch(error => {
                  if (error.code !== 'ENOENT') throw error;
                  return null;
                });
                if (!marker?.isFile()) continue;
                // Use Git's worktree owner to retire both files and registration.
                // Resolve the common repository before removing its worktree.
                const env = { ...process.env };
                for (const key of ['GIT_INDEX_FILE', 'GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR']) delete env[key];
                const common = execFileSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd: path, env, encoding: 'utf8' }).trim();
                execFileSync('git', [`--git-dir=${common}`, 'worktree', 'remove', '--force', '--force', path], { env });
                for (const name of ['dependencies-generation', 'worktree-tree']) await rm(join(state, name), { force: true });
              } else {
                await rm(path, { recursive: true, force: true });
              }
              result.removed.push(path);
            }
          }, { lockPath: join(state, 'worktree.lock'), wait: false, env: {} });
        } catch (error) {
          if (error.code !== WORKSPACE_BUNDLE_LOCK_BUSY_ERROR_CODE) throw error;
        }
      }
    }
  }
  return result;
}
