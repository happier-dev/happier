// @ts-check

import { readReleaseHttpStatus } from './release-asset-transfer.mjs';

/**
 * @param {string} name
 * @param {number} fallback
 * @param {0 | 1} minimum
 */
function readConfirmationSetting(name, fallback, minimum) {
  const raw = process.env['HAPPIER_PIPELINE_GH_MUTATION_CONFIRM_' + name];
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < minimum) {
    const requirement = minimum === 1 ? 'positive' : 'non-negative';
    throw new Error('HAPPIER_PIPELINE_GH_MUTATION_CONFIRM_' + name + ' must be a ' + requirement + ' integer.');
  }
  return value;
}

/**
 * Reconcile ambiguous gh responses against the exact object before replaying an
 * opted-in PATCH. An acknowledged mutation only retries the read.
 *
 * @param {(cmd: string, args: string[], opts: { env: Record<string, string>; dryRun?: boolean }) => string} run
 * @param {{ args: string[]; env: Record<string, string>; dryRun: boolean; confirm: () => boolean;
 *   failureMessage?: string | (() => string); retryOnEmptyResponse?: boolean; confirmOnSuccess?: boolean }} input
 */
export function runMutationAndConfirm(run, {
  args, env, dryRun, confirm, failureMessage, retryOnEmptyResponse = false, confirmOnSuccess = true,
}) {
  if (dryRun) {
    run('gh', args, { env, dryRun });
    return;
  }

  /** @type {unknown} */
  let mutationError;
  let needsMutation = true;
  const canReplay = retryOnEmptyResponse && args[1] === '-X' && args[2] === 'PATCH';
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
        const status = canReplay ? readReleaseHttpStatus(error) : undefined;
        if (status !== undefined && status >= 400 && status < 500) throw error;
        mutationError = error;
        const stderr = error instanceof Error && 'stderr' in error ? String(error.stderr ?? '') : '';
        needsMutation = canReplay && /^(?:gh: )?unexpected end of JSON input\r?$/m.test(stderr);
      }
    }

    if (confirm()) return;
    if (mutationError && !needsMutation) throw mutationError;
    if (attempt === 1) {
      attempts = readConfirmationSetting('ATTEMPTS', 8, 1);
      retryDelayMs = readConfirmationSetting('RETRY_DELAY_MS', 1_000, 0);
      maxRetryDelayMs = readConfirmationSetting('MAX_RETRY_DELAY_MS', 5_000, 0);
    }
    if (attempt < attempts) {
      const delayMs = Math.min(retryDelayMs * (2 ** (attempt - 1)), maxRetryDelayMs);
      const action = needsMutation ? 'the PATCH' : 'confirmation';
      console.warn('[pipeline] GitHub mutation is not visible yet; retrying ' + action + ' (' + (attempt + 1) + '/' + attempts + ')');
      if (delayMs > 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, delayMs);
    }
  }
  if (mutationError) throw mutationError;
  throw new Error(typeof failureMessage === 'function'
    ? failureMessage()
    : failureMessage ?? 'GitHub did not confirm the mutation.');
}

/**
 * `gh release edit --target <commitish>` is forwarded to the GitHub Releases API as
 * `target_commitish`, which rejects raw commit SHAs. We keep release targeting
 * driven by the tag ref itself and only edit title/notes here.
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

export function parseRelease(raw, label) {
  const value = String(raw ?? '').trim();
  if (!value) return null;
  try {
    const release = JSON.parse(value);
    return {
      id: String(release.id ?? '').trim(),
      tagName: String(release.tag_name ?? '').trim(),
      name: String(release.name ?? ''),
      body: String(release.body ?? ''),
      prerelease: release.prerelease === true,
      draft: release.draft === true,
      assets: release.assets,
    };
  } catch {
    throw new Error(`GitHub returned invalid release metadata for ${label}.`);
  }
}

function assetRowsEqual(left, right) {
  return left.length === right.length
    && left.every((entry, index) => entry.id === right[index]?.id && entry.name === right[index]?.name && entry.digest === right[index]?.digest);
}

export function readReleaseSnapshotById(run, { repo, releaseId, env, dryRun }) {
  const label = `release ${releaseId}`;
  const parsed = parseRelease(run('gh', ['api', `repos/${repo}/releases/${releaseId}`], {
    env, dryRun, allowNotFound: true,
  }), label);
  if (!parsed) return null;
  const { assets: rawAssets, ...release } = parsed;
  if (release.id !== releaseId || !Array.isArray(rawAssets)) {
    throw new Error(`GitHub returned invalid snapshot metadata for ${label}.`);
  }
  const assets = rawAssets.map(({ id: rawId, name, digest }) => {
    const id = String(rawId ?? '');
    if (!/^[A-Za-z0-9._-]+$/u.test(id) || typeof name !== 'string'
      || !name || name === '.' || name === '..' || name.includes('/') || name.includes('\\')) {
      throw new Error(`Invalid release asset row in ${label}.`);
    }
    return { id, name, digest: digest ?? undefined };
  });
  assets.sort((left, right) => left.id.localeCompare(right.id));
  return { release, assets };
}

export function assertReleaseSnapshotCurrent(run, { repo, snapshot, expectedTag, expectedDraft, env }) {
  const current = readReleaseSnapshotById(run, { repo, releaseId: snapshot.release.id, env, dryRun: false });
  if (!current
    || current.release.tagName !== expectedTag
    || (expectedDraft !== undefined && current.release.draft !== expectedDraft)
    || !assetRowsEqual(current.assets, snapshot.assets)) {
    throw new Error(`GitHub release ${snapshot.release.id} changed while its assets were being audited.`);
  }
  return current;
}
