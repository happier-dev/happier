// @ts-check

import { parseArgs } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  assertReleaseSnapshotCurrent, buildRollingReleaseEditArgs, readReleaseSnapshotById, runMutationAndConfirm,
} from './lib/gh-release-commands.mjs';
import {
  downloadReleaseAssetById,
  fileSha256,
  formatExecError,
  isAlreadyUploadedReleaseAssetError,
  isTransientReleaseTransferError,
  readReleaseHttpStatus,
  resolveReleaseAssetTransferPolicy,
  runReleaseAssetUpload,
  transferReleaseAssets,
} from './lib/release-asset-transfer.mjs';

function fail(message) {
  console.error(message);
  process.exit(1);
}

/**
 * @param {string} remoteUrl
 * @returns {string}
 */
function inferRepoFromRemoteUrl(remoteUrl) {
  const raw = String(remoteUrl ?? '').trim();
  if (!raw) return '';

  if (raw.startsWith('https://github.com/')) {
    const suffix = raw.slice('https://github.com/'.length).replace(/\.git$/, '');
    const [owner, repo] = suffix.split('/').filter(Boolean);
    return owner && repo ? `${owner}/${repo}` : '';
  }

  if (raw.startsWith('git@github.com:')) {
    const suffix = raw.slice('git@github.com:'.length).replace(/\.git$/, '');
    const [owner, repo] = suffix.split('/').filter(Boolean);
    return owner && repo ? `${owner}/${repo}` : '';
  }

  return '';
}

/**
 * @returns {string}
 */
function inferRepoFromGitOrigin() {
  try {
    const remoteUrl = execFileSync('git', ['remote', 'get-url', 'origin'], {
      env: process.env,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 5_000,
    }).trim();
    return inferRepoFromRemoteUrl(remoteUrl);
  } catch {
    return '';
  }
}

/**
 * @param {unknown} value
 * @param {string} name
 */
function parseBool(value, name) {
  const raw = String(value ?? '').trim().toLowerCase();
  if (raw === 'true') return true;
  if (raw === 'false') return false;
  fail(`${name} must be 'true' or 'false' (got: ${value})`);
}

/**
 * @param {number} ms
 */
function sleepSync(ms) {
  const buf = new SharedArrayBuffer(4);
  Atomics.wait(new Int32Array(buf), 0, 0, ms);
}

/**
 * @param {string} cmd
 * @param {string[]} args
 * @param {{ env?: Record<string, string>; dryRun?: boolean; allowFailure?: boolean; timeoutMs?: number }} [opts]
 */
function run(cmd, args, opts) {
  const dryRun = opts?.dryRun === true;
  const printable = `${cmd} ${args.map((a) => (a.includes(' ') ? JSON.stringify(a) : a)).join(' ')}`;
  if (dryRun) {
    console.log(`[dry-run] ${printable}`);
    return '';
  }

  try {
    return execFileSync(cmd, args, {
      env: { ...process.env, ...(opts?.env ?? {}) },
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: opts?.timeoutMs ?? 120_000,
    });
  } catch (err) {
    if (opts?.allowFailure) return '';
    throw err;
  }
}

/**
 * @param {string} filePath
 * @returns {string[]}
 */
function listFilesRecursively(filePath) {
  /** @type {string[]} */
  const out = [];
  const stat = fs.statSync(filePath);
  if (stat.isFile()) return [filePath];
  if (!stat.isDirectory()) return [];

  /** @type {string[]} */
  const queue = [filePath];
  while (queue.length > 0) {
    const dir = /** @type {string} */ (queue.pop());
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) queue.push(full);
      else if (entry.isFile()) out.push(full);
    }
  }
  return out;
}

/** @param {{ repo: string; asset: { id: string; name: string; digest?: string }; expectedPath: string; env: Record<string, string>; policy: ReturnType<typeof resolveReleaseAssetTransferPolicy> }} input */
async function assertRemoteAssetMatches({ repo, asset, expectedPath, env, policy }) {
  if (asset.digest) {
    if (asset.digest !== `sha256:${await fileSha256(expectedPath)}`) {
      fail(`Immutable release asset differs from the authorized bytes: ${asset.name}`);
    }
    return;
  }
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'happier-immutable-release-audit-'));
  try {
    const downloadedPath = path.join(scratch, asset.name);
    await downloadReleaseAssetById({ repo, asset, destination: downloadedPath, env, policy });
    const [expectedSha, downloadedSha] = await Promise.all([
      fileSha256(expectedPath),
      fileSha256(downloadedPath),
    ]);
    if (expectedSha !== downloadedSha) {
      throw new Error(`Immutable release asset differs from the authorized bytes: ${asset.name}`);
    }
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

function readImmutableSnapshot(runOptions, localByName) {
  const snapshot = readReleaseSnapshotById(run, runOptions);
  if (!snapshot || snapshot.release.tagName !== runOptions.tag) {
    fail(`GitHub release ${runOptions.releaseId} no longer identifies ${runOptions.tag}.`);
  }
  const names = new Set(snapshot.assets.map(({ name }) => name));
  const unexpected = [...names].filter((name) => !localByName.has(name));
  if (unexpected.length || names.size !== snapshot.assets.length) {
    fail(`Immutable release contains unexpected or duplicate assets: ${unexpected.join(', ')}`);
  }
  return { ...snapshot, names };
}

/**
 * Resolve the current tag ref target SHA via the GitHub API.
 * Returns empty string when the ref is missing or cannot be read.
 *
 * @param {{ repo: string; tag: string; env: Record<string, string>; dryRun: boolean; allowFailure?: boolean }} params
 */
function readTagShaViaGithubApi(params) {
  const repo = String(params.repo ?? '').trim();
  const tag = String(params.tag ?? '').trim();
  if (!repo || !tag) return '';
  return run('gh', ['api', `repos/${repo}/git/ref/tags/${tag}`, '--jq', '.object.sha'], {
    env: params.env,
    dryRun: params.dryRun,
    allowFailure: params.allowFailure ?? true,
  }).trim();
}

/**
 * @param {{ oldSha: string; sha: string; repo: string; dryRun: boolean; maxCommits: number; tag: string }} params
 * @returns {{ compareUrl: string; commitCount: string; commits: string }}
 */
function collectRollingCompareSummary(params) {
  const oldSha = String(params.oldSha ?? '').trim();
  const sha = String(params.sha ?? '').trim();
  if (!oldSha || !sha || oldSha === sha) {
    return { compareUrl: '', commitCount: '', commits: '' };
  }

  const compareRange = `${oldSha}..${sha}`;
  try {
    const commitCount = run('git', ['rev-list', '--count', compareRange], { dryRun: params.dryRun }).trim();
    const commits = run('git', ['log', `--max-count=${params.maxCommits}`, "--pretty=format:- %h %s", compareRange], {
      dryRun: params.dryRun,
    }).trim();
    return {
      compareUrl: `https://github.com/${params.repo}/compare/${oldSha}...${sha}`,
      commitCount,
      commits,
    };
  } catch (err) {
    const detail = formatExecError(err).trim().split('\n')[0] || 'unknown git error';
    console.log(`::warning::Skipping rolling compare summary for ${params.tag}: ${detail}`);
    return { compareUrl: '', commitCount: '', commits: '' };
  }
}

/**
 * Best-effort update for a rolling tag (force) using the GitHub API.
 * This avoids relying on `git push` auth being wired to GH_TOKEN in CI.
 *
 * @param {{ repo: string; tag: string; sha: string; env: Record<string, string>; dryRun: boolean; oldShaHint?: string }} params
 */
function updateRollingTagViaGithubApi(params) {
  const repo = String(params.repo ?? '').trim();
  const tag = String(params.tag ?? '').trim();
  const sha = String(params.sha ?? '').trim();
  if (!repo || !tag || !sha) return false;

  const oldSha = String(params.oldShaHint ?? '').trim() || readTagShaViaGithubApi({
    repo,
    tag,
    env: params.env,
    dryRun: params.dryRun,
  });

  // PATCH existing ref, otherwise POST a new ref.
  if (oldSha) {
    runMutationAndConfirm(run, {
      // `force` must be a JSON boolean; GitHub rejects `-f force=true` with HTTP 422.
      args: ['api', '-X', 'PATCH', `repos/${repo}/git/refs/tags/${tag}`, '-f', `sha=${sha}`, '-F', 'force=true'],
      env: params.env,
      dryRun: params.dryRun,
      retryOnEmptyResponse: true,
      confirmOnSuccess: false,
      confirm: () => readTagShaViaGithubApi({ repo, tag, env: params.env, dryRun: false, allowFailure: false }) === sha,
      failureMessage: `GitHub did not move tag ${tag} to ${sha}.`,
    });
    return true;
  }

  run(
    'gh',
    ['api', '-X', 'POST', `repos/${repo}/git/refs`, '-f', `ref=refs/tags/${tag}`, '-f', `sha=${sha}`],
    { env: params.env, dryRun: params.dryRun },
  );
  return true;
}

/**
 * Ensure a versioned (immutable) tag exists and points at the requested sha.
 * This is required because `gh release create --target <sha>` is rejected by the
 * GitHub API (expects a branch/tag-ish value, not a raw commit SHA).
 *
 * @param {{ repo: string; tag: string; sha: string; env: Record<string, string>; dryRun: boolean }} params
 */
function ensureImmutableTagViaGithubApi(params) {
  const repo = String(params.repo ?? '').trim();
  const tag = String(params.tag ?? '').trim();
  const sha = String(params.sha ?? '').trim();
  if (!repo || !tag || !sha) return false;

  const existingSha = readTagShaViaGithubApi({
    repo,
    tag,
    env: params.env,
    dryRun: params.dryRun,
  });

  if (existingSha) {
    if (existingSha !== sha) {
      fail(`Tag refs/tags/${tag} already exists at a different sha (${existingSha}); refusing to move immutable tag.`);
    }
    return true;
  }

  run(
    'gh',
    ['api', '-X', 'POST', `repos/${repo}/git/refs`, '-f', `ref=refs/tags/${tag}`, '-f', `sha=${sha}`],
    { env: params.env, dryRun: params.dryRun },
  );
  return true;
}

/**
 * Keep the GitHub Release object's target metadata aligned with its rolling tag.
 * `gh release edit --target` cannot accept the raw commit SHA used by the release
 * pipeline, so this exact-SHA mutation belongs at the same GitHub API boundary as
 * the rolling tag update.
 *
 * @param {{ repo: string; tag: string; sha: string; env: Record<string, string>; dryRun: boolean }} params
 */
function updateRollingReleaseTargetViaGithubApi(params) {
  const releaseId = run(
    'gh',
    ['api', `repos/${params.repo}/releases/tags/${params.tag}`, '--jq', '.id'],
    { env: params.env, dryRun: params.dryRun },
  ).trim();
  if (!releaseId && !params.dryRun) {
    fail(`GitHub Release ${params.tag} does not exist after it was created.`);
  }

  const targetReleaseId = releaseId || '{release-id}';
  let actualTarget = '';
  runMutationAndConfirm(run, {
    args: ['api', '-X', 'PATCH', `repos/${params.repo}/releases/${targetReleaseId}`, '-f', `target_commitish=${params.sha}`],
    env: params.env,
    dryRun: params.dryRun,
    retryOnEmptyResponse: true,
    confirm: () => {
      actualTarget = run('gh', ['api', `repos/${params.repo}/releases/${targetReleaseId}`, '--jq', '.target_commitish'], {
        env: params.env,
      }).trim();
      return actualTarget === params.sha;
    },
    failureMessage: () => `GitHub Release ${params.tag} targets ${actualTarget || '<empty>'}, expected ${params.sha}.`,
  });
}

/**
 * gh release view combines two lookups and can mask one failure as missing.
 * Query the authorized tag directly, including any draft, before retrying create.
 *
 * @param {{ repo: string; tag: string; env: Record<string, string>; dryRun: boolean }} input
 * @returns {string | null}
 */
function readReleaseIdAfterCreateError({ repo, tag, env, dryRun }) {
  const [owner, name] = repo.split('/');
  const raw = run('gh', ['api', 'graphql',
    '-f', 'query=query ReleaseAfterCreate($owner: String!, $name: String!, $tag: String!) { repository(owner: $owner, name: $name) { release(tagName: $tag) { databaseId } } }',
    '-f', `owner=${owner}`, '-f', `name=${name}`, '-f', `tag=${tag}`,
  ], { env, dryRun });
  const result = JSON.parse(raw);
  if (result?.errors?.length) {
    throw new Error(`GitHub release lookup failed for ${tag}: ${JSON.stringify(result.errors)}`);
  }
  const release = result?.data?.repository?.release;
  if (release === null) return null;
  if (!Number.isSafeInteger(release?.databaseId) || release.databaseId <= 0) {
    throw new Error(`GitHub returned invalid release lookup metadata for ${tag}.`);
  }
  return String(release.databaseId);
}

async function main() {
  const { values } = parseArgs({
    options: {
      tag: { type: 'string' },
      title: { type: 'string' },
      'target-sha': { type: 'string' },
      prerelease: { type: 'string' },
      'rolling-tag': { type: 'string' },
      'generate-notes': { type: 'string' },
      notes: { type: 'string', default: '' },
      assets: { type: 'string', default: '' },
      'assets-dir': { type: 'string', default: '' },
      clobber: { type: 'string', default: 'false' },
      'prune-assets': { type: 'string', default: 'false' },
      'preserve-assets': { type: 'string', default: '' },
      'release-message': { type: 'string', default: '' },
      'dry-run': { type: 'boolean', default: false },
      'max-commits': { type: 'string', default: '200' },
    },
    allowPositionals: false,
  });

  const tag = String(values.tag ?? '').trim();
  const title = String(values.title ?? '').trim();
  const sha = String(values['target-sha'] ?? '').trim();
  if (!tag) fail('--tag is required');
  if (!title) fail('--title is required');
  if (!sha) fail('--target-sha is required');

  const prerelease = parseBool(values.prerelease, '--prerelease');
  const rollingTag = parseBool(values['rolling-tag'], '--rolling-tag');
  const generateNotes = parseBool(values['generate-notes'], '--generate-notes');
  const clobber = parseBool(values.clobber, '--clobber');
  const pruneAssets = parseBool(values['prune-assets'], '--prune-assets');
  if (!rollingTag && (clobber || pruneAssets)) {
    fail('Immutable version releases forbid --clobber true and --prune-assets true.');
  }
  const notes = String(values.notes ?? '');
  const releaseMessage = String(values['release-message'] ?? '');
  const dryRun = values['dry-run'] === true;
  const maxCommitsRaw = Number(String(values['max-commits'] ?? '200'));
  const maxCommits = Number.isFinite(maxCommitsRaw) ? Math.max(1, Math.floor(maxCommitsRaw)) : 200;

  const repo =
    String(process.env.GH_REPO ?? '').trim() ||
    String(process.env.GITHUB_REPOSITORY ?? '').trim() ||
    inferRepoFromGitOrigin();

  if (!repo && !dryRun) {
    fail('Missing GH_REPO/GITHUB_REPOSITORY and could not infer from git remote; required for release API calls.');
  }

  const ghToken = String(process.env.GH_TOKEN ?? '').trim();
  const transferPolicy = resolveReleaseAssetTransferPolicy();
  const { retries: uploadRetries, retryDelayMs: uploadRetryDelayMs, timeoutMs: transferTimeoutMs } = transferPolicy;
  /** @type {Record<string, string>} */
  const ghEnv = {};
  if (repo) ghEnv.GH_REPO = repo;
  if (ghToken) ghEnv.GH_TOKEN = ghToken;

  let oldSha = '';
  if (rollingTag && repo) {
    oldSha = readTagShaViaGithubApi({ repo, tag, env: ghEnv, dryRun });
  }
  if (!oldSha) {
    oldSha = run('git', ['rev-parse', '-q', '--verify', `refs/tags/${tag}^{commit}`], {
      dryRun,
      allowFailure: true,
    }).trim();
  }

  let pushedRollingTag = true;
  let tagEnsured = false;
  if (rollingTag) {
    try {
      // Prefer GH API so the workflow does not rely on git remote auth being configured.
      if (repo) {
        pushedRollingTag = updateRollingTagViaGithubApi({ repo, tag, sha, env: ghEnv, dryRun, oldShaHint: oldSha });
      } else {
        pushedRollingTag = false;
      }

      if (!pushedRollingTag) {
        // Fall back to git push for local runs where the user has origin auth set up.
        run('git', ['tag', '-f', tag, sha], { dryRun });
        run('git', ['push', 'origin', `refs/tags/${tag}`, '--force'], { dryRun });
        pushedRollingTag = true;
      }
    } catch {
      pushedRollingTag = false;
      console.log('::warning::Rolling tag push failed (tag protections or permissions). Skipping asset upload for rolling tag.');
    }
    tagEnsured = pushedRollingTag;
  } else {
    // Versioned tags must exist before creating a release, since `--target <sha>` is invalid.
    try {
      if (repo) {
        tagEnsured = ensureImmutableTagViaGithubApi({ repo, tag, sha, env: ghEnv, dryRun });
      } else {
        tagEnsured = false;
      }
      if (!tagEnsured) {
        run('git', ['tag', tag, sha], { dryRun });
        run('git', ['push', 'origin', `refs/tags/${tag}`], { dryRun });
        tagEnsured = true;
      }
    } catch (err) {
      if (!dryRun) {
        fail(`Failed to create immutable tag refs/tags/${tag}: ${formatExecError(err)}`);
      }
      tagEnsured = true;
    }
  }

  const prereleaseFlag = prerelease ? ['--prerelease'] : [];
  const approvedReleaseBody = releaseMessage.trim();

  // The tag lookup also resolves existing drafts. Keep its database ID for the audit and publication.
  const viewArgs = ['release', 'view', tag, ...(!rollingTag ? ['--repo', repo, '--json', 'databaseId', '--jq', '.databaseId'] : [])];
  let releaseId = '';
  let releaseExists = true;
  try {
    releaseId = run('gh', viewArgs, { env: ghEnv, dryRun }).trim();
  } catch {
    releaseExists = false;
  }

  if (!releaseExists) {
    if (!tagEnsured && !dryRun) {
      fail(`Cannot create release ${tag}: tag ref could not be ensured.`);
    }
    const createArgs = ['release', 'create', tag, '--latest=false', ...prereleaseFlag,
      ...(!rollingTag ? ['--draft'] : []), '--title', title];
    if (generateNotes && !approvedReleaseBody) {
      createArgs.push('--generate-notes');
    } else {
      const body = approvedReleaseBody || notes.trim();
      if (!body) fail('notes or release_message is required when generate_notes=false');
      createArgs.push('--notes', body);
    }
    const options = { env: ghEnv, dryRun };
    for (let attempt = 1; ; attempt += 1) {
      try {
        run('gh', createArgs, options);
      } catch (error) {
        const status = readReleaseHttpStatus(error);
        if (status === undefined || status < 500) throw error;
        // A server error can arrive after GitHub has created the draft.
        let recoveredId;
        try {
          recoveredId = readReleaseIdAfterCreateError({ repo, tag, ...options });
        } catch (lookupError) {
          throw new AggregateError([error, lookupError],
            `GitHub release create for ${tag} failed: ${formatExecError(error).trim()}\nRead-back failed: ${formatExecError(lookupError).trim()}`);
        }
        if (recoveredId !== null) {
          releaseId = recoveredId;
          console.warn(`[pipeline] GitHub release ${tag} exists after HTTP ${status}; continuing.`);
          break;
        }
        if (attempt === transferPolicy.retries) throw error;
        console.warn(`[pipeline] GitHub release ${tag} is absent after HTTP ${status}; retrying create.`);
        await delay(transferPolicy.retryDelayMs);
        continue;
      }
      if (!rollingTag) releaseId = run('gh', viewArgs, options).trim();
      break;
    }
  }

  if (rollingTag && repo) {
    updateRollingReleaseTargetViaGithubApi({ repo, tag, sha, env: ghEnv, dryRun });
  }

  // Update rolling release notes with commit summary.
  if (rollingTag) {
    if (approvedReleaseBody) {
      run('gh', buildRollingReleaseEditArgs({ tag, title, notes: approvedReleaseBody }), { env: ghEnv, dryRun });
    } else {
      const { compareUrl, commitCount, commits } = collectRollingCompareSummary({
        oldSha,
        sha,
        repo,
        dryRun,
        maxCommits,
        tag,
      });

      const notesPrefix = notes.trim() || 'Rolling release.';
      let body = `${notesPrefix}\n`;

      if (commitCount) {
        body += `\n### Commits (${commitCount})\n\n${commits}\n\nFull diff: ${compareUrl}\n`;
        const parsedCount = Number(commitCount);
        if (Number.isFinite(parsedCount) && parsedCount > maxCommits) {
          body += `\n(Showing first ${maxCommits} commits; see Full diff for the complete list.)\n`;
        }
      }

      run('gh', buildRollingReleaseEditArgs({ tag, title, notes: body }), { env: ghEnv, dryRun });
    }
  }

  // Prune assets (rolling tags typically).
  if (pruneAssets) {
    if (!repo) {
      fail('Cannot prune assets without GH_REPO/GITHUB_REPOSITORY or an inferable git remote.');
    }
    const releaseApi = `repos/${repo}/releases/tags/${tag}`;
    let assetIds = '';
    try {
      const preserved = String(values['preserve-assets'] ?? '').split('\n').filter(Boolean);
      const query = preserved.length
        ? `.assets[] | select(.name as $name | ${JSON.stringify(preserved)} | index($name) | not) | .id`
        : '.assets[].id';
      assetIds = run('gh', ['api', releaseApi, '--jq', query], { env: ghEnv, dryRun }).trim();
    } catch {
      assetIds = '';
    }
    if (assetIds) {
      for (const line of assetIds.split('\n')) {
        const id = line.trim();
        if (!id) continue;
        run('gh', ['api', '-X', 'DELETE', `repos/${repo}/releases/assets/${id}`], { env: ghEnv, dryRun });
      }
    }
  }

  // Upload assets.
  const assetsDir = String(values['assets-dir'] ?? '').trim();
  const assetsRaw = String(values.assets ?? '').trim();
  const clobberFlag = clobber ? ['--clobber'] : [];

  /** @type {string[]} */
  const uploadSpecs = [];
  if (assetsDir) {
    if (!fs.existsSync(assetsDir) || !fs.statSync(assetsDir).isDirectory()) {
      fail(`assets_dir does not exist: ${assetsDir}`);
    }
    const files = listFilesRecursively(assetsDir);
    if (files.length === 0) fail(`No files found in assets_dir: ${assetsDir}`);
    uploadSpecs.push(...files);
  }
  if (assetsRaw) {
    for (const line of assetsRaw.split('\n')) {
      const spec = line.trim();
      if (!spec) continue;
      uploadSpecs.push(spec);
    }
  }

  if (!rollingTag) {
    const localByName = new Map();
    for (const spec of uploadSpecs) {
      const name = path.basename(spec);
      if (localByName.has(name)) {
        fail(`Duplicate immutable release asset name: ${name}`);
      }
      localByName.set(name, spec);
    }
    if (!dryRun && !/^\d+$/.test(releaseId)) fail(`Missing GitHub release ID for ${tag}.`);
    const snapshotOptions = { repo, releaseId, tag, env: ghEnv, dryRun };
    let snapshot = dryRun ? null : readImmutableSnapshot(snapshotOptions, localByName);
    const missing = [...localByName.entries()].filter(([name]) => !snapshot?.names.has(name));
    if (snapshot && !snapshot.release.draft && missing.length > 0) {
      fail(`Published immutable release is missing authorized asset(s): ${missing.map(([name]) => name).join(', ')}. Refusing to mutate it.`);
    }
    for (const asset of snapshot?.assets ?? []) {
      await assertRemoteAssetMatches({
        repo, asset, expectedPath: /** @type {string} */ (localByName.get(asset.name)), env: ghEnv, policy: transferPolicy,
      });
    }
    await transferReleaseAssets(missing, async ([name, spec]) => {
      const args = ['release', 'upload', tag, spec];
      if (dryRun) {
        run('gh', args, { env: ghEnv, dryRun });
        return;
      }
      for (let attempt = 1; attempt <= uploadRetries; attempt += 1) {
        try {
          await runReleaseAssetUpload(args, { env: ghEnv, timeoutMs: transferTimeoutMs });
          return;
        } catch (err) {
          // A timed-out attempt may have landed. The audit below proves it matches.
          if (attempt > 1 && isAlreadyUploadedReleaseAssetError(err)) return;
          if (!isTransientReleaseTransferError(err) || attempt === uploadRetries) throw err;
          await delay(uploadRetryDelayMs);
        }
      }
      throw new Error(`Failed to upload immutable release asset: ${name}`);
    });
    if (snapshot && missing.length > 0) {
      snapshot = readImmutableSnapshot(snapshotOptions, localByName);
      if (snapshot.assets.length !== localByName.size) {
        fail('Immutable release is missing authorized assets after upload.');
      }
      if (!snapshot.release.draft) fail(`GitHub release ${releaseId} is no longer a draft.`);
      for (const asset of snapshot.assets) {
        await assertRemoteAssetMatches({
          repo, asset, expectedPath: /** @type {string} */ (localByName.get(asset.name)), env: ghEnv, policy: transferPolicy,
        });
      }
    }
    // The complete asset set stays private until every remote byte has passed the audit.
    if (snapshot?.release.draft) {
      if (readTagShaViaGithubApi({ repo, tag, env: ghEnv, dryRun }) !== sha) {
        fail(`Immutable tag refs/tags/${tag} no longer points at the authorized SHA ${sha}.`);
      }
      assertReleaseSnapshotCurrent(run, { repo, snapshot, expectedTag: tag, expectedDraft: true, env: ghEnv });
    }
    const auditedDraft = snapshot;
    if (dryRun || auditedDraft?.release.draft) {
      runMutationAndConfirm(run, {
        args: ['api', '-X', 'PATCH', `repos/${repo}/releases/${releaseId || '<release-id>'}`,
          '-F', 'draft=false', '-f', 'make_latest=false'],
        env: ghEnv,
        dryRun,
        retryOnEmptyResponse: true,
        confirmOnSuccess: false,
        confirm: () => {
          if (!auditedDraft || readTagShaViaGithubApi({ repo, tag, env: ghEnv, dryRun, allowFailure: false }) !== sha) {
            throw new Error(`Immutable tag refs/tags/${tag} no longer points at the authorized SHA ${sha}.`);
          }
          const current = assertReleaseSnapshotCurrent(run, {
            repo, snapshot: auditedDraft, expectedTag: tag, expectedDraft: undefined, env: ghEnv,
          });
          return !current.release.draft;
        },
        failureMessage: `GitHub did not publish audited draft release ${releaseId}.`,
      });
    }
    return;
  }

  for (const spec of uploadSpecs) {
    let uploaded = false;
    for (let attempt = 1; attempt <= uploadRetries; attempt += 1) {
      try {
        run('gh', ['release', 'upload', tag, spec, ...clobberFlag], {
          env: ghEnv,
          dryRun,
          timeoutMs: transferTimeoutMs,
        });
        uploaded = true;
        break;
      } catch (err) {
        if (!dryRun && isTransientReleaseTransferError(err) && attempt < uploadRetries) {
          sleepSync(uploadRetryDelayMs);
          continue;
        }
        throw err;
      }
    }
    if (!uploaded) {
      fail(`Failed to upload release asset after ${uploadRetries} attempts: ${spec}`);
    }
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
