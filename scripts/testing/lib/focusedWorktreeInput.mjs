import { execFileSync } from 'node:child_process';
import { copyFileSync, lstatSync, statSync, utimesSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isFiniteVitestHeartbeatCommand, isReadOnlyFiniteVitestCommand } from '../../../apps/stack/scripts/utils/proc/admission_client.mjs';
import { runCapture } from '../../../apps/stack/scripts/utils/proc/proc.mjs';
import { directVitestSelection } from '../../../apps/stack/scripts/utils/dev_targets/remote_commands.mjs';
import { allocateRegisteredScratch, removeRegisteredScratch } from '../../../apps/stack/scripts/utils/dev_targets/registered_scratch.mjs';
import { exactLiteralTestPaths, readExactTreeCommand } from './exactTreeInput.mjs';

function focusedGitEnvironment() {
  const env = { ...process.env };
  for (const key of ['GIT_INDEX_FILE', 'GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR']) delete env[key];
  return env;
}

export function canPrepareFocusedWorktree(repo, component, command) {
  const { argv } = readExactTreeCommand(command);
  const canRunOnPreparedSource = isReadOnlyFiniteVitestCommand(argv, component) || isFiniteVitestHeartbeatCommand(argv, component);
  if (!canRunOnPreparedSource || !exactLiteralTestPaths(directVitestSelection(command, component, { readOnly: true }))) return false;

  try {
    return execFileSync('git', ['config', '--bool', 'core.sparseCheckout'], {
      cwd: repo, env: focusedGitEnvironment(), encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
    }).trimEnd() === 'true';
  } catch (error) {
    if (error.status === 1 && !error.stderr) return false;
    throw error;
  }
}

// Git lists the files of a folder, then reads them. In a shared checkout another session's
// temporary file can disappear in between, and Git gives up on the whole capture.
function namesDeletedFile(repo, error) {
  const path = /(?:unable to stat '|open\(")(.+?)(?:'|"\)): No such file or directory/u.exec(error.message)?.[1];
  return path !== undefined && !lstatSync(join(repo, path), { throwIfNoEntry: false });
}

export async function captureFocusedWorktree(repo, { signal } = {}) {
  const env = focusedGitEnvironment();
  const git = async (args, indexEnv = env) => {
    signal?.throwIfAborted();
    const output = await runCapture('git', args, {
      cwd: repo, env: indexEnv, signal, ownedProcessGroup: true, forwardParentSignals: false,
    });
    signal?.throwIfAborted();
    return output.trimEnd();
  };
  const base = await git(['rev-parse', '--verify', 'HEAD']);
  const laneIndex = await git(['rev-parse', '--path-format=absolute', '--git-path', 'index']);
  const scratch = allocateRegisteredScratch('commit-scratch');
  try {
    const index = join(scratch, 'index');
    // The lane's index carries the base entries and skip-worktree bits for
    // omitted paths. Git captures lane edits without treating those omissions
    // as deletions or consulting the coordinating checkout's working files.
    const { atime, mtime } = statSync(laneIndex);
    copyFileSync(laneIndex, index);
    // Keep Git's racy-clean check tied to when its stat cache was written.
    utimesSync(index, atime, mtime);
    const indexEnv = { ...env, GIT_INDEX_FILE: index };
    for (;;) {
      try {
        await git(['-c', 'core.splitIndex=false', 'add', '--all', '--sparse'], indexEnv);
        break;
      } catch (error) {
        if (signal?.aborted || !namesDeletedFile(repo, error)) throw error;
      }
    }
    return { base, tree: await git(['write-tree'], indexEnv) };
  } finally {
    try { removeRegisteredScratch(scratch); }
    catch (error) { console.error(`[preferred-execution] focused worktree index cleanup failed: ${error.message}`); }
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url) && process.argv[2] === '--probe') {
  const [repo, component, ...command] = process.argv.slice(3);
  try {
    process.exitCode = canPrepareFocusedWorktree(repo, component, command) ? 0 : 1;
  } catch (error) {
    console.error(`[preferred-execution] focused worktree input failed: ${error.stderr?.trim() || error.message}`);
    process.exitCode = 2;
  }
}
