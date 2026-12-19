import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';

const repoRoot = path.resolve(import.meta.dirname, '..', '..');
const groupId = '78315e16-c539-43ae-a65e-4f465dccaf68';

for (const outcome of [
  'recovered', 'already-attached', 'group-absent', 'persistent-error',
  'no-wait-valid', 'PROCESSING', 'FAILED', 'INVALID',
]) {
test(`TestFlight distribution reconciles a group attachment 404: ${outcome}`, () => {
  const fixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'happier-testflight-attachment-retry-'));
  const preloadPath = path.join(fixtureRoot, 'mock-asc.mjs');
  const requestsPath = path.join(fixtureRoot, 'requests.jsonl');
  const { privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const privateKeyPem = privateKey.export({ format: 'pem', type: 'pkcs8' }).toString();

  fs.writeFileSync(
    preloadPath,
    `import fs from 'node:fs';
let groupReads = 0;
let buildReads = 0;
let attachmentAttempts = 0;
const outcome = ${JSON.stringify(outcome)};
const start = Date.now();
let now = start;
Date.now = () => now;
globalThis.setTimeout = (callback, delay, ...args) => {
  now += delay;
  return setImmediate(callback, ...args);
};

globalThis.fetch = async (url, init = {}) => {
  const parsed = new URL(url);
  const pathname = parsed.pathname;
  const method = String(init.method ?? 'GET');
  fs.appendFileSync(process.env.HAPPIER_TEST_ASC_REQUESTS_PATH, JSON.stringify({ method, pathname, elapsedMs: now - start }) + '\\n');

  if (pathname === '/v1/apps/6761304097/betaGroups') {
    groupReads += 1;
    if ('${outcome}' === 'group-absent' && groupReads > 1) return Response.json({ data: [] });
    return Response.json({
      data: [{
        type: 'betaGroups',
        id: '${groupId}',
        attributes: { name: 'Happier (dev)', isInternalGroup: false },
      }],
    });
  }
  if (pathname === '/v1/builds' && method === 'GET') {
    buildReads += 1;
    return Response.json({
      data: [{
        type: 'builds',
        id: 'build-1',
        attributes: { version: '305', uploadedDate: '2026-09-22T14:11:00Z', processingState: ['PROCESSING', 'FAILED', 'INVALID'].includes(outcome)
          ? outcome : ['recovered', 'persistent-error'].includes(outcome) && buildReads === 1 ? 'PROCESSING' : 'VALID' },
        relationships: {
          preReleaseVersion: { data: { type: 'preReleaseVersions', id: 'version-1' } },
          betaGroups: { data: [] },
        },
      }],
      included: [{ type: 'preReleaseVersions', id: 'version-1', attributes: { version: '0.2.12' } }],
    });
  }
  if (pathname === '/v1/builds/build-1' && method === 'GET') {
    if (outcome === 'recovered' && attachmentAttempts === 0 && buildReads === 2) {
      buildReads += 1;
      return Response.json({ errors: [{ code: 'NOT_FOUND' }] }, { status: 404 });
    }
    return Response.json({ data: { type: 'builds', id: 'build-1', attributes: { processingState: 'VALID' }, relationships: { betaGroups: {
      data: '${outcome}' === 'already-attached' ? [{ type: 'betaGroups', id: '${groupId}' }] : [],
    } } } });
  }
  if (pathname === '/v1/betaGroups/${groupId}/relationships/builds' && method === 'POST') {
    return Response.json({
      errors: [{ status: '404', code: 'NOT_FOUND', title: 'The specified resource does not exist' }],
    }, { status: 404 });
  }
  if (pathname === '/v1/builds/build-1/relationships/betaGroups' && method === 'POST') {
    attachmentAttempts += 1;
    if (outcome === 'persistent-error' || (outcome === 'recovered' && attachmentAttempts <= 4)) {
      return Response.json({ errors: [{ code: 'NOT_FOUND' }] }, { status: 404 });
    }
    return new Response(null, { status: 204 });
  }
  return Response.json({ errors: [{ code: 'UNEXPECTED_TEST_URL', detail: method + ' ' + pathname }] }, { status: 500 });
};
`,
  );

  try {
    const result = spawnSync(
      process.execPath,
      [
        '--import',
        preloadPath,
        'scripts/pipeline/expo/testflight-distribute.mjs',
        '--environment=dev',
        `--external-groups=${groupId}`,
        '--build-number=305',
        '--app-version=0.2.12',
        `--wait-processing=${['recovered', 'persistent-error'].includes(outcome)}`,
        '--processing-timeout-seconds=300',
        '--submit-beta-review=false',
      ],
      {
        cwd: repoRoot,
        encoding: 'utf8',
        env: {
          ...process.env,
          APPLE_API_PRIVATE_KEY: privateKeyPem,
          HAPPIER_TEST_ASC_REQUESTS_PATH: requestsPath,
        },
      },
    );

    const succeeds = ['recovered', 'already-attached', 'no-wait-valid'].includes(outcome);
    assert.equal(result.status, succeeds ? 0 : 1, `${result.stdout}\n${result.stderr}`);
    const requests = fs.readFileSync(requestsPath, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
    const posts = requests.filter(({ method }) => method === 'POST');
    if (['PROCESSING', 'FAILED', 'INVALID'].includes(outcome)) {
      assert.deepEqual(posts, []);
      assert.match(result.stderr, new RegExp(`processingState=${outcome}`));
    }
    if (outcome === 'recovered') {
      assert.equal(posts.filter(({ pathname }) => pathname.endsWith('/relationships/betaGroups')).length, 5);
      assert.equal(requests.slice(0, requests.indexOf(posts[0])).filter(({ pathname }) => pathname === '/v1/builds').length, 2);
    }
    if (outcome === 'already-attached' || outcome === 'group-absent') assert.equal(posts.length, 1);
    if (outcome === 'group-absent' || outcome === 'persistent-error') assert.match(result.stderr, /POST.*failed \(404\)/);
    if (outcome === 'persistent-error') {
      assert.ok(posts.length > 5, 'the old four-retry limit ended the operation early');
      assert.ok(posts.every(({ elapsedMs }) => elapsedMs >= 30_000 && elapsedMs < 300_000));
      assert.equal(requests.at(-1).elapsedMs, 300_000, 'processing and attachment share the configured deadline');
    }
  } finally {
    fs.rmSync(fixtureRoot, { recursive: true, force: true });
  }
});
}
