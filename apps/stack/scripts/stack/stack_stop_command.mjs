import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { assertStackTestLifecycleScope } from '../utils/stack/test_lifecycle_scope.mjs';
import { parseArgs } from '../utils/cli/args.mjs';
import { printResult } from '../utils/cli/cli.mjs';
import { getRepoDir, resolveStackEnvPath } from '../utils/paths/paths.mjs';
import { stopStackWithEnv } from '../utils/stack/stop.mjs';
import { redactFailureDiagnostic } from '../utils/proc/proc.mjs';

import { RETAINED_QA_CUTS_ENV } from './qa_green.mjs';
import { withStackEnv } from './stack_environment.mjs';

export function resolveStackStopOptions(passthrough) {
  const { flags } = parseArgs(passthrough);
  return {
    noDocker: flags.has('--no-docker'),
    aggressive: flags.has('--aggressive'),
    sweepOwned: flags.has('--sweep-owned'),
    preserveDaemon: flags.has('--preserve-daemon'),
  };
}

export async function runStackStopCommand({ rootDir, stackName, passthrough, json }) {
  const { noDocker, aggressive, sweepOwned, preserveDaemon } = resolveStackStopOptions(passthrough);
  const baseDir = resolveStackEnvPath(stackName).baseDir;
  assertStackTestLifecycleScope(process.env, { baseDir });
  const { out, repoDir, sourceMirror } = await withStackEnv({
    stackName,
    fn: async ({ env }) => {
      const repoDir = getRepoDir(rootDir, env);
      // Only an operator's terminal stop revokes the reload request.
      if (process.env.HAPPIER_DEV_TARGET_EXECUTION !== '1') {
        const { releasePendingSourceSelection } = await import('../runtime/shared/pending_source_start.mjs');
        await releasePendingSourceSelection({ stackBaseDir: baseDir, reclaim: false });
      }
      const result = await stopStackWithEnv({
        rootDir,
        stackName,
        baseDir,
        env,
        json,
        noDocker,
        aggressive,
        sweepOwned,
        preserveDaemon,
      });
      for (const failure of result.errors ?? []) {
        failure.error = redactFailureDiagnostic(failure.error, env);
      }
      const sourceMirror = [env.HAPPIER_STACK_SOURCE_MIRROR, process.env.HAPPIER_STACK_SOURCE_MIRROR].includes('1');
      return { out: result, repoDir, sourceMirror };
    },
  });

  // Release the source trees the Stack no longer selects (a restart's incumbent;
  // never the tree the restart just selected), so an unreferenced base is
  // deleted (no timer; owner 2026-11-14).
  if (out.finalization?.finalized !== false) {
    const { releaseStackSourceTrees } = await import('../build/source_revision_tree.mjs');
    await releaseStackSourceTrees({ stackBaseDir: baseDir, repoDir, components: preserveDaemon ? ['server'] : ['server', 'daemon'] });
    const stacksRoot = dirname(baseDir);
    if ((!sourceMirror || process.env[RETAINED_QA_CUTS_ENV]) && existsSync(join(stacksRoot, 'source-bundles'))) {
      try {
        const { reclaimSourceBundles } = await import('../build/build_source_runtime.mjs');
        await reclaimSourceBundles({ stacksRoot, repoDir, dryRun: false });
      } catch (error) {
        console.error(`[source-bundle] Stack stopped; reclamation failed (${error.code ?? error.message})`);
      }
    }
  }
  if (json) {
    printResult({ json, data: { ok: out.finalization?.finalized !== false, stopped: out } });
  }
  if (out.finalization?.finalized === false) {
    if (!json) {
      console.error(`[stack] ${stackName} stop incomplete: ${out.finalization.reason}`);
      for (const failure of out.errors ?? []) {
        console.error(`[stack] ${failure.step}${failure.target ? ` (${failure.target})` : ''}: ${redactFailureDiagnostic(failure.error, process.env)}`);
      }
    }
    process.exitCode = 1;
  }
}
