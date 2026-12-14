import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { main as verifyResumeCandidate } from '../pipeline/release/verify-release-candidate-identity.mjs';
import { publishBinaryReleaseMain } from '../pipeline/release/publishing/publish-binary-release.mjs';

const sourceSha = 'a'.repeat(40);
const version = '0.2.28-dev.10';
for (const product of ['cli', 'hstack', 'server']) {
  test(`${product}: native rerun reuses the published exact source, and refuses another source`, async (t) => {
    const root = await mkdtemp(join(tmpdir(), 'rerun-contract-'));
    const priorEnv = { ...process.env };
    let tagSha = sourceSha;
    const requests = [];
    t.mock.method(globalThis, 'fetch', async (url) => {
      requests.push(String(url));
      return new Response(JSON.stringify(String(url).includes('/releases/tags/')
        ? { draft: false, tag_name: `${product}-v${version}` }
        : { object: { type: 'commit', sha: tagSha } }), { status: 200 });
    });
    Object.assign(process.env, {
      GH_REPO: 'happier-dev/happier', GH_TOKEN: 'fixture-token',
      HAPPIER_RELEASE_PUBLISHED_VERSIONS_JSON: JSON.stringify({ github: { [product]: [version] }, npm: {} }),
    });
    const output = join(root, 'output');
    const args = ['--channel', 'dev', '--version', version, '--base-version', '0.2.28',
      '--authorized-sha', sourceSha, '--github-output', output, '--run-contracts', 'false', '--check-installers', 'false'];
    try {
      await publishBinaryReleaseMain({ productId: product, argv: [...args, '--resolve-version-only'] });
      await publishBinaryReleaseMain({ productId: product, argv: [...args, '--phase', 'publish-immutable'] });
      assert.equal(await readFile(output, 'utf8'), `version=${version}\nversion=${version}\n`);
      assert.ok(requests.some(url => url.includes('/git/ref/tags/')), 'reuse must verify the immutable source identity');
      await verifyResumeCandidate(['--repository', 'happier-dev/happier', '--channel', 'dev',
        '--candidate-source-sha', sourceSha, '--candidate-product', product, '--candidate-version', version],
        { ...process.env, GITHUB_TOKEN: 'fixture-token' });
      process.env.HAPPIER_RELEASE_PUBLISHED_VERSIONS_JSON = JSON.stringify({ github: { [product]: [version, '0.2.28-dev.11'] }, npm: {} });
      await publishBinaryReleaseMain({ productId: product, argv: [...args, '--resolve-version-only'] });
      tagSha = 'b'.repeat(40);
      await assert.rejects(verifyResumeCandidate(['--repository', 'happier-dev/happier', '--channel', 'dev',
        '--candidate-source-sha', sourceSha, '--candidate-product', product, '--candidate-version', version],
        { ...process.env, GITHUB_TOKEN: 'fixture-token' }), /does not identify the candidate source SHA/);
      await assert.rejects(publishBinaryReleaseMain({ productId: product, argv: [...args, '--resolve-version-only'] }), /does not identify the candidate source SHA/);
    } finally {
      process.env = priorEnv;
      await rm(root, { recursive: true, force: true });
    }
  });
}

test('new or draft candidates still allocate; lookup failures are not treated as absence', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'rerun-new-contract-'));
  const priorEnv = { ...process.env };
  let response = new Response('{}', { status: 404 });
  t.mock.method(globalThis, 'fetch', async () => response.clone());
  Object.assign(process.env, { GH_REPO: 'happier-dev/happier', GH_TOKEN: 'fixture-token',
    HAPPIER_RELEASE_PUBLISHED_VERSIONS_JSON: JSON.stringify({ github: {}, npm: {} }) });
  const output = join(root, 'output');
  const args = ['--channel', 'dev', '--version', version, '--base-version', '0.2.28',
    '--authorized-sha', sourceSha, '--github-output', output, '--resolve-version-only'];
  try {
    await publishBinaryReleaseMain({ productId: 'cli', argv: args });
    response = new Response(JSON.stringify({ draft: true }), { status: 200 });
    await publishBinaryReleaseMain({ productId: 'cli', argv: args });
    assert.equal(await readFile(output, 'utf8'), `version=${version}\nversion=${version}\n`);
    response = new Response('{}', { status: 403 });
    await assert.rejects(publishBinaryReleaseMain({ productId: 'cli', argv: args }), /identity lookup failed \(403\)/);
  } finally {
    process.env = priorEnv;
    await rm(root, { recursive: true, force: true });
  }
});

test('reuse at the default publish phase never moves the rolling channel', async (t) => {
  // Reviewer repro: dev.11 is newer, a re-run of an old publish job carries dev.10.
  const root = await mkdtemp(join(tmpdir(), 'rerun-rolling-contract-'));
  const priorEnv = { ...process.env };
  t.mock.method(globalThis, 'fetch', async (url) => new Response(JSON.stringify(String(url).includes('/releases/tags/')
    ? { draft: false, tag_name: `cli-v${version}` }
    : { object: { type: 'commit', sha: sourceSha } }), { status: 200 }));
  Object.assign(process.env, {
    GH_REPO: 'happier-dev/happier', GH_TOKEN: 'fixture-token',
    HAPPIER_RELEASE_PUBLISHED_VERSIONS_JSON: JSON.stringify({ github: { cli: [version, '0.2.28-dev.11'] }, npm: {} }),
  });
  const output = join(root, 'output');
  try {
    await publishBinaryReleaseMain({ productId: 'cli', argv: ['--channel', 'dev', '--version', version, '--base-version', '0.2.28',
      '--authorized-sha', sourceSha, '--github-output', output, '--run-contracts', 'false', '--check-installers', 'false',
      '--phase', 'publish', '--publish-rolling', 'true'] });
    assert.equal(await readFile(output, 'utf8'), `version=${version}\n`);
  } finally {
    process.env = priorEnv;
    await rm(root, { recursive: true, force: true });
  }
});
