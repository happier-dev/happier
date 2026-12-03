// @ts-check

import { parseArgs } from 'node:util';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { resolveAuthorizedReleaseSource } from './resolve-authorized-release-source.mjs';

const FULL_GIT_SHA = /^[a-f0-9]{40}$/;

function fail(message) {
  console.error(message);
  process.exit(1);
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
 * @param {string} cmd
 * @param {string[]} args
 * @param {{ env?: Record<string, string>; dryRun?: boolean }} [opts]
 */
function run(cmd, args, opts) {
  const dryRun = opts?.dryRun === true;
  const printable = `${cmd} ${args.map((a) => (a.includes(' ') ? JSON.stringify(a) : a)).join(' ')}`;
  if (dryRun) {
    console.log(`[dry-run] ${printable}`);
    return '';
  }

  return execFileSync(cmd, args, {
    env: { ...process.env, ...(opts?.env ?? {}) },
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 120_000,
  });
}

/**
 * @param {unknown} err
 * @returns {{ stdout: string; stderr: string; message: string }}
 */
function normalizeExecError(err) {
  const anyErr = /** @type {{ stdout?: unknown; stderr?: unknown; message?: unknown }} */ (err ?? {});
  return {
    stdout: typeof anyErr?.stdout === 'string' ? anyErr.stdout : '',
    stderr: typeof anyErr?.stderr === 'string' ? anyErr.stderr : '',
    message: typeof anyErr?.message === 'string' ? anyErr.message : String(err ?? ''),
  };
}

/**
 * @param {unknown} err
 * @returns {boolean}
 */
function isGhNotFoundError(err) {
  const { stderr, message } = normalizeExecError(err);
  return stderr.includes('(HTTP 404)') || message.includes('(HTTP 404)');
}

/**
 * @param {unknown} err
 * @returns {string}
 */
function formatExecError(err) {
  const { stdout, stderr, message } = normalizeExecError(err);
  const parts = [];
  if (message) parts.push(message.trim());
  if (stderr) parts.push(stderr.trim());
  if (stdout) parts.push(stdout.trim());
  return parts.filter(Boolean).join('\n');
}

/**
 * @param {string[]} files
 */
function classifyChangedComponents(files) {
  let changedUi = false;
  let changedCli = false;
  let changedServer = false;
  let changedWebsite = false;
  let changedDocs = false;
  let changedShared = false;

  for (const filename of files) {
    if (filename.startsWith('apps/ui/')) changedUi = true;
    else if (filename.startsWith('apps/cli/')) changedCli = true;
    else if (filename.startsWith('apps/server/') || filename.startsWith('packages/privacy-kit/')) changedServer = true;
    else if (filename.startsWith('apps/website/')) changedWebsite = true;
    else if (filename.startsWith('apps/docs/')) changedDocs = true;
    else if (filename.startsWith('packages/agents/') || filename.startsWith('packages/protocol/')) changedShared = true;
  }

  return { changedUi, changedCli, changedServer, changedWebsite, changedDocs, changedShared };
}

/**
 * @param {string} filePath
 * @param {string} markdown
 */
function appendSummary(filePath, markdown) {
  if (!filePath) return;
  fs.appendFileSync(filePath, markdown, 'utf8');
}

async function main() {
  const { values } = parseArgs({
    options: {
      source: { type: 'string' },
      'source-sha': { type: 'string', default: '' },
      target: { type: 'string' },
      mode: { type: 'string' },
      'dry-run': { type: 'boolean', default: false },
      'allow-reset': { type: 'string', default: 'false' },
      'preserve-target-descendant': { type: 'boolean', default: false },
      confirm: { type: 'string', default: '' },
      'summary-file': { type: 'string', default: '' },
    },
    allowPositionals: false,
  });

  const source = String(values.source ?? '').trim();
  const authorizedSourceSha = String(values['source-sha'] ?? '').trim().toLowerCase();
  const target = String(values.target ?? '').trim();
  const mode = String(values.mode ?? '').trim();
  const dryRun = values['dry-run'] === true;
  const allowReset = parseBool(values['allow-reset'], '--allow-reset');
  const confirm = String(values.confirm ?? '').trim();
  const summaryFile = String(values['summary-file'] ?? '').trim();

  if (!source || !target) fail('--source and --target are required');
  if (source === target) fail(`Refusing to promote a branch onto itself (${target}).`);
  if (mode !== 'fast_forward' && mode !== 'reset') fail(`--mode must be 'fast_forward' or 'reset' (got: ${mode})`);
  if (authorizedSourceSha && !FULL_GIT_SHA.test(authorizedSourceSha)) {
    fail('--source-sha must be a full 40-character commit SHA when provided.');
  }
  if (FULL_GIT_SHA.test(source) && source !== authorizedSourceSha) {
    fail('Exact source must equal --source-sha.');
  }
  if (!dryRun && !authorizedSourceSha) {
    fail('--source-sha is required unless --dry-run is used.');
  }

  const expectedConfirm = mode === 'fast_forward' ? `promote ${target} from ${source}` : `reset ${target} from ${source}`;
  if (confirm !== expectedConfirm) {
    fail(`Confirmation mismatch. Expected: ${expectedConfirm}`);
  }

  if (mode === 'reset' && !allowReset) {
    fail('Refusing to reset without --allow-reset true.');
  }

  const repo =
    String(process.env.GH_REPO ?? '').trim() ||
    String(process.env.GITHUB_REPOSITORY ?? '').trim() ||
    inferRepoFromGitOrigin();
  if (!repo && !dryRun) {
    fail('Missing GH_REPO/GITHUB_REPOSITORY and could not infer from git remote.');
  }

  /** @type {Record<string, string>} */
  const ghEnv = {};
  if (repo) ghEnv.GH_REPO = repo;
  const token = String(process.env.GH_TOKEN ?? '').trim();
  if (token) ghEnv.GH_TOKEN = token;

  const sourceRefApi = repo ? `repos/${repo}/git/ref/heads/${source}` : `repos/OWNER/REPO/git/ref/heads/${source}`;
  const targetRefApi = repo ? `repos/${repo}/git/ref/heads/${target}` : `repos/OWNER/REPO/git/ref/heads/${target}`;

  const targetSha = run('gh', ['api', targetRefApi, '--jq', '.object.sha'], { env: ghEnv, dryRun }).trim().toLowerCase();
  if (!dryRun && targetSha === authorizedSourceSha) {
    appendSummary(
      summaryFile,
      `## Promote Branch\n\n- source: \`${source}\`\n- target: \`${target}\`\n- mode: \`${mode}\`\n- dry_run: \`false\`\n- origin/${target}: \`${targetSha}\`\n- authorized source: \`${authorizedSourceSha}\`\n- result: \`already promoted\`\n\n`,
    );
    console.log(`[pipeline] ${target} already resolves to the authorized source SHA; no branch mutation required.`);
    return;
  }

  const assertSourceStillAuthorized = () => resolveAuthorizedReleaseSource({
    repoRoot: process.cwd(),
    remoteUrl: 'origin',
    sourceRef: FULL_GIT_SHA.test(source) ? source : `refs/heads/${source}`,
    authorizedSha: authorizedSourceSha,
    allowSourceAncestor: true,
  });
  const sourceSha = FULL_GIT_SHA.test(source) ? source : dryRun
    ? run('gh', ['api', sourceRefApi, '--jq', '.object.sha'], { env: ghEnv, dryRun }).trim().toLowerCase()
    : (await assertSourceStillAuthorized()).sha;
  const mutationSourceSha = authorizedSourceSha || sourceSha;

  const compareApi = repo
    ? `repos/${repo}/compare/${targetSha}...${mutationSourceSha}`
    : `repos/OWNER/REPO/compare/${targetSha}...${mutationSourceSha}`;
  const compareJson = run(
    'gh',
    [
      'api',
      compareApi,
      '--jq',
      '{status:.status,ahead_by:.ahead_by,behind_by:.behind_by,files:[.files[].filename]}',
    ],
    { env: ghEnv, dryRun },
  ).trim();

  /** @type {{ status: string; ahead_by: number; behind_by: number; files: string[] }} */
  const compare = dryRun
    ? { status: 'ahead', ahead_by: 0, behind_by: 0, files: [] }
    : JSON.parse(compareJson);

  const commitCount = Number(compare.ahead_by ?? 0);
  const changed = classifyChangedComponents(Array.isArray(compare.files) ? compare.files : []);

  const markdown = `## Promote Branch

- source: \`${source}\`
- target: \`${target}\`
- mode: \`${mode}\`
- dry_run: \`${dryRun}\`
- origin/${target}: \`${targetSha || '(unavailable)'}\`
- ${source}: \`${mutationSourceSha || '(unavailable)'}\`
- commits to promote: \`${String(commitCount)}\`

### Changed components (${target}..${source})
- ui: \`${changed.changedUi}\`
- cli: \`${changed.changedCli}\`
- server: \`${changed.changedServer}\`
- website: \`${changed.changedWebsite}\`
- docs: \`${changed.changedDocs}\`
- shared (agents/protocol): \`${changed.changedShared}\`

`;

  appendSummary(summaryFile, markdown);

  if (mode === 'fast_forward') {
    const status = String(compare.status ?? '').trim();
    // Syncing a published release back to dev must retain later dev commits.
    // Release destinations do not opt in: they must equal the candidate.
    if (!dryRun && status === 'behind' && values['preserve-target-descendant'] === true) {
      console.log(`[pipeline] ${target} already contains the authorized source SHA; preserving newer target commits.`);
      appendSummary(summaryFile, '- result: `candidate already included; newer target preserved`\n\n');
      return;
    }
    if (!dryRun && status !== 'ahead' && status !== 'identical') {
      fail(`Cannot fast-forward: compare status is '${status}'. Use mode=reset or resolve divergence first.`);
    }
  }

  if (dryRun) return;

  if (!repo) fail('Missing repo for update operation.');

  const updateApi = `repos/${repo}/git/refs/heads/${target}`;
  const force = mode === 'reset';

  try {
    await assertSourceStillAuthorized();
    run('gh', ['api', '-X', 'PATCH', updateApi, '-F', `sha=${mutationSourceSha}`, '-F', `force=${force}`], { env: ghEnv });
  } catch (err) {
    if (!isGhNotFoundError(err)) {
      fail(`Failed to update refs/heads/${target}.\n${formatExecError(err)}`);
    }

    // If ref doesn't exist yet, create it.
    const createApi = `repos/${repo}/git/refs`;
    await assertSourceStillAuthorized();
    run('gh', ['api', '-X', 'POST', createApi, '-f', `ref=refs/heads/${target}`, '-f', `sha=${mutationSourceSha}`], {
      env: ghEnv,
    });
  }
}

main().catch((error) => fail(error instanceof Error ? error.message : String(error)));
