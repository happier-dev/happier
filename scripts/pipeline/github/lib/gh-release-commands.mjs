// @ts-check

/**
 * @param {string} name
 * @param {number} fallback
 * @param {0 | 1} minimum
 */
function readConfirmationSetting(name, fallback, minimum) {
  const key = 'HAPPIER_PIPELINE_GH_MUTATION_CONFIRM_' + name;
  const raw = process.env[key];
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < minimum) {
    throw new Error(`${key} must be a ${minimum === 1 ? 'positive' : 'non-negative'} integer.`);
  }
  return value;
}

/**
 * Reconcile a GitHub mutation against the desired state. Only an exact PATCH
 * with an ambiguous empty response can replay. Once acknowledged, only read.
 *
 * @param {(cmd: string, args: string[], opts: { env: Record<string, string>; dryRun?: boolean }) => string} run
 * @param {{ args: string[]; env: Record<string, string>; dryRun: boolean; confirm: () => boolean;
 *   failureMessage: string | (() => string); confirmOnSuccess?: boolean }} input
 */
export function runMutationAndConfirm(run, {
  args, env, dryRun, confirm, failureMessage, confirmOnSuccess = true,
}) {
  if (dryRun) {
    run('gh', args, { env, dryRun });
    return;
  }

  const exactPatch = args[0] === 'api' && args[1] === '-X' && args[2] === 'PATCH';
  /** @type {unknown} */
  let mutationError;
  let needsMutation = true;
  let attempts = 1;
  let retryDelayMs = 0;
  let maxRetryDelayMs = 0;

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    if (needsMutation) {
      try {
        run('gh', args, { env });
        if (!confirmOnSuccess && attempt === 1) return;
        mutationError = undefined;
        needsMutation = false;
      } catch (error) {
        mutationError = error;
        const stderr = error instanceof Error && 'stderr' in error ? String(error.stderr ?? '') : '';
        if (exactPatch && /\bHTTP(?:\/\S+)?[\s:]+4\d\d\b/.test(stderr)) throw error;
        needsMutation = exactPatch && /^(?:gh: )?unexpected end of JSON input\r?$/m.test(stderr);
      }
    }

    if (confirm()) return;
    if (mutationError && !needsMutation) throw mutationError;
    if (attempt === 1 && needsMutation) {
      attempts = readConfirmationSetting('ATTEMPTS', 8, 1);
      retryDelayMs = readConfirmationSetting('RETRY_DELAY_MS', 1_000, 0);
      maxRetryDelayMs = readConfirmationSetting('MAX_RETRY_DELAY_MS', 5_000, 0);
    }
    if (attempt < attempts) {
      const delayMs = Math.min(retryDelayMs * (2 ** (attempt - 1)), maxRetryDelayMs);
      const action = needsMutation ? 'the PATCH' : 'confirmation';
      console.warn(`[pipeline] GitHub mutation is not visible yet; retrying ${action} (${attempt + 1}/${attempts})`);
      if (delayMs > 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, delayMs);
    }
  }

  if (mutationError) throw mutationError;
  throw new Error(typeof failureMessage === 'function' ? failureMessage() : failureMessage);
}

/**
 * `gh release edit --target <commitish>` is forwarded to the GitHub Releases API as
 * `target_commitish`, which rejects raw commit SHAs. Keep release targeting driven
 * by the tag ref itself and only edit title/notes here.
 *
 * @param {{ tag: string; title: string; notes: string }} input
 * @returns {string[]}
 */
export function buildRollingReleaseEditArgs(input) {
  const tag = String(input.tag ?? '').trim();
  const title = String(input.title ?? '').trim();
  const notes = String(input.notes ?? '');

  if (!tag) throw new Error('tag is required');
  if (!title) throw new Error('title is required');

  return ['release', 'edit', tag, '--latest=false', '--title', title, '--notes', notes];
}
