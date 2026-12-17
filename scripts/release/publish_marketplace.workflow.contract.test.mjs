import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { parse } from 'yaml';

const root = new URL('../../', import.meta.url);

async function loadWorkflow() {
  const path = new URL('.github/workflows/publish-marketplace.yml', root);
  const source = await readFile(path, 'utf8').catch((error) => {
    if (error.code === 'ENOENT') assert.fail('The marketplace needs an independent deploy workflow');
    throw error;
  });
  return parse(source);
}

test('the v0.3 catalog workflow builds the website generator without deploy credentials', async () => {
  const workflow = await loadWorkflow();
  assert.deepEqual(workflow.on.push.branches, ['v0.3']);
  for (const path of [
    'apps/website/marketplace/catalog.source.json',
    'apps/website/scripts/generate-marketplace-catalog.mjs',
    'packages/protocol/src/marketplace/**',
  ]) {
    assert.ok(workflow.on.push.paths.includes(path), `Missing deploy trigger for ${path}`);
  }
  const input = workflow.on.workflow_dispatch.inputs.deploy_target;
  assert.equal(input.default, 'workers_dev');
  assert.deepEqual(input.options, ['workers_dev', 'custom_domain']);

  const website = JSON.parse(await readFile(new URL('apps/website/package.json', root), 'utf8'));
  const [command] = Object.entries(website.scripts).find(([, run]) =>
    run === 'node scripts/generate-marketplace-catalog.mjs');
  assert.ok(website.scripts.prebuild.includes(`run ${command}`));
  const { build, deploy } = workflow.jobs;
  assert.ok(build.steps.some((step) => step.run?.includes(`run ${command}`)));
  assert.doesNotMatch(JSON.stringify(build), /CLOUDFLARE_(?:ACCOUNT_ID|API_TOKEN)/);
  assert.ok(deploy.needs.includes('build'));
  assert.ok(deploy.needs.includes('release_actor_guard'));
  assert.equal(deploy.environment, 'cloudflare-deploy');
  const upload = build.steps.find((step) => step.uses?.startsWith('actions/upload-artifact@'));
  const download = deploy.steps.find((step) => step.uses?.startsWith('actions/download-artifact@'));
  assert.ok(upload && download);
  assert.equal(download.with.name, upload.with.name);
  const publish = deploy.steps.find((step) => step.run?.includes('scripts/pipeline/cloudflare/publish-worker.sh'));
  assert.ok(publish);
  const sha = 'a'.repeat(40);
  for (const [target, args] of [['workers_dev', 'deploy'], ['custom_domain', 'deploy --env custom']]) {
    const result = spawnSync('bash', ['-c', `npx() { printf '%s ' "$@"; }; export -f npx;\n${publish.run}`], {
      cwd: fileURLToPath(new URL(publish['working-directory'], root)),
      encoding: 'utf8',
      env: { ...process.env, DEPLOY_TARGET: target, RELEASE_SHA: sha },
    });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout.trim(), `--yes wrangler@4 ${args} --message promote ${sha}`);
  }
});

test('the catalog verifier checks the chosen endpoint, media type and exact deployed bytes', async (t) => {
  const workflow = await loadWorkflow();
  const verify = workflow.jobs.deploy.steps.find((step) => step.name === 'Verify the deployed curated catalog');
  assert.ok(verify?.run);
  const scratch = await mkdtemp(join(tmpdir(), 'marketplace-verify-'));
  t.after(() => rm(scratch, { recursive: true, force: true }));
  await mkdir(join(scratch, 'dist'));
  await writeFile(join(scratch, 'dist/catalog.json'), '{"entries":[]}\n');
  const output = join(scratch, 'wrangler.jsonl');
  const workersDev = 'https://happier-marketplace.example.workers.dev';
  await writeFile(output, JSON.stringify({ type: 'deploy', targets: [workersDev] }) + '\n');

  const httpBoundary = `
    curl() {
      local headers body url
      while (( $# )); do
        case "$1" in
          --dump-header) headers="$2"; shift ;;
          --output) body="$2"; shift ;;
          https://*) url="$1" ;;
        esac
        shift
      done
      test "$url" = "$EXPECTED_URL" || return 92
      printf 'HTTP/2 200\\r\\ncontent-type: %s\\r\\n\\r\\n' "$MEDIA_TYPE" > "$headers"
      printf '%s\\n' "$LIVE_BODY" > "$body"
      printf '%s' "$HTTP_STATUS"
    }
  `;
  for (const [target, url, type, body, status, expected] of [
    ['workers_dev', workersDev, 'application/json', '{"entries":[]}', '200', 0],
    ['custom_domain', 'https://marketplace.happier.dev', 'application/json; charset=utf-8', '{"entries":[]}', '200', 0],
    ['workers_dev', workersDev, 'text/html', '{"entries":[]}', '200', 1],
    ['workers_dev', workersDev, 'application/json', '{ "entries": [] }', '200', 1],
    ['workers_dev', workersDev, 'application/json', '{"entries":[]}', '302', 1],
  ]) {
    const result = spawnSync('bash', ['-c', httpBoundary + verify.run], {
      cwd: scratch, encoding: 'utf8',
      env: { ...process.env, DEPLOY_TARGET: target, WRANGLER_OUTPUT_FILE_PATH: output,
        EXPECTED_URL: `${url}/catalog.json`, MEDIA_TYPE: type, LIVE_BODY: body, HTTP_STATUS: status },
    });
    assert.equal(result.status, expected, `${target} ${type} ${body} ${status}: ${result.stderr}`);
  }
});
