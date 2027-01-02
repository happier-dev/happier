import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';

const repoRoot = resolve(new URL('../..', import.meta.url).pathname);
const scriptPath = resolve(repoRoot, 'scripts/pipeline/github/publish-release.mjs');
const publishPatch = /gh api -X PATCH repos\/test\/test\/releases\/55 -F draft=false -f make_latest=false/g;
const targetSha = '0123456789abcdef0123456789abcdef01234567';

function writeExecutable(path, source) {
  writeFileSync(path, source, { encoding: 'utf8', mode: 0o755 });
  chmodSync(path, 0o755);
}

function fixture({ existingSha = targetSha } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'immutable-release-'));
  const bin = join(root, 'bin');
  const local = join(root, 'local');
  const remote = join(root, 'remote');
  mkdirSync(bin);
  mkdirSync(local);
  mkdirSync(remote);
  writeFileSync(join(local, 'archive.tar.gz'), 'authorized bytes\n');
  writeFileSync(join(local, 'checksums.txt'), 'checksums\n');
  writeFileSync(join(remote, 'archive.tar.gz'), 'different bytes\n');
  const log = join(root, 'gh.log');
  const state = join(root, 'release.json');
  writeFileSync(state, JSON.stringify({ draft: true }));
  writeFileSync(log, '');
  writeExecutable(
    join(bin, 'gh'),
    `#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const args = process.argv.slice(2);
const remote = ${JSON.stringify(remote)};
const stateFile = ${JSON.stringify(state)};
const state = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
const save = (value) => fs.writeFileSync(stateFile, JSON.stringify(value));
const assetNames = ['archive.tar.gz', 'checksums.txt'];
const assetId = (name) => assetNames.indexOf(name) + 60;
const assets = () => fs.readdirSync(remote).map((name) => ({
  id: assetId(name) + (name === 'archive.tar.gz' ? state.replaced ?? 0 : 0),
  name,
  digest: process.env.ASSET_DIGESTS
    ? 'sha256:' + createHash('sha256').update(fs.readFileSync(path.join(remote, name))).digest('hex')
    : null,
}));
const replaceAuditedAsset = () => {
  if (process.env.REPLACE_AUDITED_ASSET) save({ ...state, replaced: 10 });
};
fs.appendFileSync(${JSON.stringify(log)}, 'gh ' + args.join(' ') + '\\n');
if (args[0] === 'api') {
  if (args[1].includes('/git/ref/tags/')) console.log(${JSON.stringify(existingSha)});
  else if (args[1] === 'graphql') {
    for (const field of ['owner=test', 'name=test', 'tag=cli-v1.2.3-preview.4']) {
      if (!args.includes(field)) throw new Error('Missing lookup field: ' + field);
    }
    const response = process.env.RECOVERY_VIEW_ERROR
      ? { data: { repository: { release: null } }, errors: [{ message: 'Release lookup unavailable' }] }
      : { data: { repository: { release: state ? { databaseId: 55 } : null } } };
    console.log(JSON.stringify(response));
  } else if (args[1].endsWith('/releases/55') && state) {
    console.log(JSON.stringify({ id: 55, tag_name: 'cli-v1.2.3-preview.4', ...state, assets: assets() }));
    replaceAuditedAsset();
  } else if (args[1].includes('/releases/assets/')) {
    const id = Number(args[1].split('/').at(-1));
    const { name } = assets().find((asset) => asset.id === id);
    process.stdout.write(fs.readFileSync(path.join(remote, name)));
  } else if (args[1] === '-X' && args[2] === 'PATCH' && args[3].endsWith('/releases/55')) {
    if (process.env.PUBLISH_PATCH_EMPTY && !state.emptyPublishResponse) {
      save({ ...state, emptyPublishResponse: true, draft: process.env.PUBLISH_PATCH_EMPTY !== 'applied',
        replaced: process.env.PUBLISH_PATCH_EMPTY === 'changed-assets' ? 10 : state.replaced });
      console.error('unexpected end of JSON input');
      process.exit(1);
    }
    save({ ...state, draft: false });
  } else throw new Error('Unexpected gh api call: ' + args.join(' '));
} else if (args[1] === 'view') {
  const viewCannotConfirm = process.env.RECOVERY_VIEW_ERROR
    || (state && process.env.CREATE_LANDED
      && !fs.readFileSync(${JSON.stringify(log)}, 'utf8').includes('gh api graphql'));
  if (!state || viewCannotConfirm) {
    console.error('release not found');
    process.exit(1);
  }
  if (args.includes('isDraft')) console.log(state.draft);
  if (args.includes('databaseId')) console.log(55);
  if (args.includes('assets')) {
    for (const name of fs.readdirSync(remote)) {
      if (process.env.ASSET_DIGESTS && args.at(-1).includes('.digest')) {
        const digest = createHash('sha256').update(fs.readFileSync(path.join(remote, name))).digest('hex');
        console.log(name + '\\tsha256:' + digest);
      } else console.log(name);
    }
    replaceAuditedAsset();
  }
} else if (args[1] === 'create') {
  if (state) throw new Error('release already exists');
  const firstCreate = fs.readFileSync(${JSON.stringify(log)}, 'utf8').split('gh release create').length === 2;
  if (firstCreate && process.env.CREATE_ERROR) {
    if (process.env.CREATE_LANDED) save({ draft: args.includes('--draft') });
    console.error(process.env.CREATE_ERROR);
    process.exit(1);
  }
  save({ draft: args.includes('--draft') });
} else if (args[1] === 'download') {
  const name = args[args.indexOf('--pattern') + 1];
  const destination = args[args.indexOf('--dir') + 1];
  fs.copyFileSync(path.join(remote, name), path.join(destination, name));
} else if (args[1] === 'upload') {
  const name = path.basename(args[3]);
  if (name === process.env.FAIL_UPLOAD) throw new Error('upload rejected');
  fs.copyFileSync(args[3], path.join(remote, name));
  if (name === process.env.CORRUPT_UPLOAD) fs.writeFileSync(path.join(remote, name), 'corrupted');
} else if (args[1] === 'edit' && args.includes('--draft=false')) {
  save({ draft: false });
} else {
  throw new Error('Unexpected gh call: ' + args.join(' '));
}
`,
  );
  return { root, bin, local, remote, log, state };
}

function args(local) {
  return [
    scriptPath,
    '--tag', 'cli-v1.2.3-preview.4',
    '--title', 'Happier CLI v1.2.3-preview.4',
    '--target-sha', targetSha,
    '--prerelease', 'true',
    '--rolling-tag', 'false',
    '--generate-notes', 'true',
    '--assets-dir', local,
    '--clobber', 'false',
    '--prune-assets', 'false',
  ];
}

for (const [response, calls, status] of [
  ['missing', 2, 0],
  ['applied', 1, 0],
  ['changed-assets', 1, 1],
]) {
  test('immutable release reconciles publication PATCH with ' + response + ' response', () => {
    const f = fixture();
    try {
      writeFileSync(join(f.remote, 'archive.tar.gz'), 'authorized bytes\n');
      const result = spawnSync(process.execPath, args(f.local), {
        cwd: repoRoot,
        env: {
          ...process.env,
          GH_REPO: 'test/test',
          PATH: f.bin + ':' + (process.env.PATH ?? ''),
          PUBLISH_PATCH_EMPTY: response,
          HAPPIER_PIPELINE_GH_MUTATION_CONFIRM_RETRY_DELAY_MS: '0',
        },
        encoding: 'utf8',
      });
      assert.equal(result.status, status, result.stderr);
      assert.equal((readFileSync(f.log, 'utf8').match(publishPatch) ?? []).length, calls);
      assert.equal(JSON.parse(readFileSync(f.state, 'utf8')).draft, status !== 0);
      if (response === 'changed-assets') assert.match(result.stderr, /changed while its assets were being audited/);
    } finally {
      rmSync(f.root, { recursive: true, force: true });
    }
  });
}

test('immutable tag conflict prints the conflicting tag and SHA before refusing publication', () => {
  const existingSha = '59cc5917bcf338f9df7dacf8341f1859eb0fca6e';
  const f = fixture({ existingSha });
  try {
    const publishArgs = args(f.local);
    publishArgs[publishArgs.indexOf('--tag') + 1] = 'ui-web-v0.2.27';
    publishArgs[publishArgs.indexOf('--target-sha') + 1] = 'fec4b7d1016c957aa77a45b189cc196607b24f87';
    const result = spawnSync(process.execPath, publishArgs, {
      cwd: repoRoot,
      env: { ...process.env, GH_REPO: 'test/test', PATH: `${f.bin}:${process.env.PATH ?? ''}` },
      encoding: 'utf8',
    });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /ui-web-v0\.2\.27/);
    assert.ok(result.stderr.includes(existingSha), 'the conflicting commit must reach stderr');
    assert.match(result.stderr, /refusing to move immutable tag/);
    assert.doesNotMatch(readFileSync(f.log, 'utf8'), /-X (?:POST|PATCH|DELETE)|release (?:create|upload|edit)/);
  } finally {
    rmSync(f.root, { recursive: true, force: true });
  }
});

test('an existing immutable draft rejects different bytes and a retry only fills missing assets', () => {
  const testFixture = fixture();
  const env = {
    ...process.env,
    GH_REPO: 'test/test',
    PATH: `${testFixture.bin}:${process.env.PATH ?? ''}`,
  };
  try {
    const mismatched = spawnSync(process.execPath, args(testFixture.local), {
      cwd: repoRoot,
      env,
      encoding: 'utf8',
    });
    assert.notEqual(mismatched.status, 0);
    assert.match(`${mismatched.stdout}\n${mismatched.stderr}`, /immutable|different|mismatch/i);
    assert.doesNotMatch(readFileSync(testFixture.log, 'utf8'), /release upload/);

    writeFileSync(join(testFixture.remote, 'archive.tar.gz'), 'authorized bytes\n');
    writeFileSync(testFixture.log, '');
    execFileSync(process.execPath, args(testFixture.local), {
      cwd: repoRoot,
      env,
      encoding: 'utf8',
    });
    const retryLog = readFileSync(testFixture.log, 'utf8');
    assert.match(retryLog, /release upload cli-v1\.2\.3-preview\.4 .*checksums\.txt/);
    assert.doesNotMatch(retryLog, /release upload cli-v1\.2\.3-preview\.4 .*archive\.tar\.gz/);
    assert.equal(readFileSync(join(testFixture.remote, basename('archive.tar.gz')), 'utf8'), 'authorized bytes\n');
    assert.equal(readFileSync(join(testFixture.remote, basename('checksums.txt')), 'utf8'), 'checksums\n');
  } finally {
    rmSync(testFixture.root, { recursive: true, force: true });
  }
});

for (const failure of ['FAIL_UPLOAD', 'CORRUPT_UPLOAD']) {
  test(`immutable publication stays draft through ${failure} and resumes before publishing once`, () => {
    const f = fixture();
    const env = { ...process.env, GH_REPO: 'test/test', PATH: `${f.bin}:${process.env.PATH ?? ''}` };
    try {
      writeFileSync(f.state, 'null');
      rmSync(join(f.remote, 'archive.tar.gz'));
      const failed = spawnSync(process.execPath, args(f.local), {
        cwd: repoRoot, env: { ...env, [failure]: 'checksums.txt' }, encoding: 'utf8',
      });
      assert.notEqual(failed.status, 0);
      assert.equal(JSON.parse(readFileSync(f.state, 'utf8')).draft, true);
      assert.doesNotMatch(readFileSync(f.log, 'utf8'), publishPatch);
      if (failure === 'CORRUPT_UPLOAD') rmSync(join(f.remote, 'checksums.txt'));
      execFileSync(process.execPath, args(f.local), { cwd: repoRoot, env, encoding: 'utf8' });
      assert.equal(JSON.parse(readFileSync(f.state, 'utf8')).draft, false);
      execFileSync(process.execPath, args(f.local), { cwd: repoRoot, env, encoding: 'utf8' });
      const log = readFileSync(f.log, 'utf8');
      assert.equal(log.match(/release create/g)?.length, 1);
      assert.match(log, /release create .*--latest=false/);
      assert.equal(log.match(publishPatch)?.length, 1);
      assert.equal(log.match(/release upload .*archive.tar.gz/g)?.length, 1);
      const beforePublish = log.slice(0, log.search(publishPatch));
      assert.match(beforePublish, /gh api repos\/test\/test\/releases\/assets\/60 -H Accept: application\/octet-stream/);
      assert.match(beforePublish, /gh api repos\/test\/test\/releases\/assets\/61 -H Accept: application\/octet-stream/);
    } finally {
      rmSync(f.root, { recursive: true, force: true });
    }
  });
}

for (const createLanded of [false, true]) {
  test(`immutable release create recovers from HTTP 500 when the draft ${createLanded ? 'exists' : 'is missing'}`, (t) => {
    const f = fixture();
    t.after(() => rmSync(f.root, { recursive: true, force: true }));
    writeFileSync(f.state, 'null');
    rmSync(join(f.remote, 'archive.tar.gz'));
    const result = spawnSync(process.execPath, args(f.local), {
      cwd: repoRoot,
      env: { ...process.env, GH_REPO: 'test/test', PATH: `${f.bin}:${process.env.PATH ?? ''}`,
        CREATE_ERROR: 'HTTP 500: Internal Server Error', CREATE_LANDED: createLanded ? '1' : '',
        HAPPIER_PIPELINE_GH_RELEASE_UPLOAD_RETRY_DELAY_MS: '1' },
      encoding: 'utf8',
    });

    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(readFileSync(f.state, 'utf8')), { draft: false });
    const commands = readFileSync(f.log, 'utf8').match(/^gh (?:release (?:view|create)|api graphql)/gm);
    assert.deepEqual(commands?.slice(0, 3), ['gh release view', 'gh release create', 'gh api graphql']);
    assert.equal(commands?.filter((line) => line === 'gh release create').length, createLanded ? 1 : 2);
  });
}

for (const createError of ['HTTP 422: Validation Failed', 'HTTP 500: Internal Server Error']) {
  test(`immutable release create stops on ${createError} when no recovery is possible`, (t) => {
    const f = fixture();
    t.after(() => rmSync(f.root, { recursive: true, force: true }));
    writeFileSync(f.state, 'null');
    rmSync(join(f.remote, 'archive.tar.gz'));
    const result = spawnSync(process.execPath, args(f.local), {
      cwd: repoRoot,
      env: { ...process.env, GH_REPO: 'test/test', PATH: `${f.bin}:${process.env.PATH ?? ''}`,
        CREATE_ERROR: createError, RECOVERY_VIEW_ERROR: '1', HAPPIER_PIPELINE_GH_RELEASE_UPLOAD_RETRY_DELAY_MS: '1' },
      encoding: 'utf8',
    });

    assert.equal(result.status, 1, result.stderr);
    assert.ok(result.stderr.includes(createError));
    const commands = readFileSync(f.log, 'utf8').match(/^gh (?:release (?:view|create|upload)|api graphql)/gm);
    const expected = ['gh release view', 'gh release create'];
    if (createError.includes('500')) {
      assert.match(result.stderr, /Release lookup unavailable/);
      expected.push('gh api graphql');
    }
    assert.deepEqual(commands, expected);
  });
}

test('immutable publication checks matching digests before publishing and refuses a different digest', () => {
  const f = fixture();
  const env = { ...process.env, GH_REPO: 'test/test', PATH: `${f.bin}:${process.env.PATH ?? ''}`, ASSET_DIGESTS: '1' };
  try {
    const bad = spawnSync(process.execPath, args(f.local), { cwd: repoRoot, env, encoding: 'utf8' });
    assert.equal(bad.status, 1);
    assert.match(bad.stderr, /differs from the authorized bytes/);
    assert.doesNotMatch(readFileSync(f.log, 'utf8'), /releases\/assets\/|release upload| -X PATCH /);

    writeFileSync(join(f.remote, 'archive.tar.gz'), 'authorized bytes\n');
    execFileSync(process.execPath, args(f.local), { cwd: repoRoot, env, encoding: 'utf8' });
    assert.doesNotMatch(readFileSync(f.log, 'utf8'), /gh api repos\/test\/test\/releases\/assets\//);
    assert.equal(JSON.parse(readFileSync(f.state, 'utf8')).draft, false);
  } finally {
    rmSync(f.root, { recursive: true, force: true });
  }
});

test('an all-assets-present retry keeps the immutable draft private when an audited asset ID changes', (t) => {
  const f = fixture();
  t.after(() => rmSync(f.root, { recursive: true, force: true }));
  writeFileSync(join(f.remote, 'archive.tar.gz'), 'authorized bytes\n');
  writeFileSync(join(f.remote, 'checksums.txt'), 'checksums\n');
  const result = spawnSync(process.execPath, args(f.local), {
    cwd: repoRoot, encoding: 'utf8',
    env: { ...process.env, GH_REPO: 'test/test', PATH: `${f.bin}:${process.env.PATH ?? ''}`,
      ASSET_DIGESTS: '1', REPLACE_AUDITED_ASSET: '1' },
  });
  assert.equal(JSON.parse(readFileSync(f.state, 'utf8')).draft, true, 'the audited asset was replaced with the same bytes');
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /changed while its assets were being audited/);
});

test('a public immutable release is audited without adding, replacing, pruning, or unpublishing assets', () => {
  const f = fixture();
  const env = { ...process.env, GH_REPO: 'test/test', PATH: `${f.bin}:${process.env.PATH ?? ''}` };
  try {
    writeFileSync(f.state, JSON.stringify({ draft: false }));
    writeFileSync(join(f.remote, 'archive.tar.gz'), 'authorized bytes\n');
    const incomplete = spawnSync(process.execPath, args(f.local), { cwd: repoRoot, env, encoding: 'utf8' });
    assert.notEqual(incomplete.status, 0);
    assert.match(incomplete.stderr, /published.*missing|public.*missing/i);
    assert.doesNotMatch(readFileSync(f.log, 'utf8'), /release (upload|create)| -X PATCH /);
    writeFileSync(join(f.remote, 'checksums.txt'), 'checksums\n');
    execFileSync(process.execPath, args(f.local), { cwd: repoRoot, env, encoding: 'utf8' });
    for (const flag of ['--clobber', '--prune-assets']) {
      const forbidden = args(f.local);
      forbidden[forbidden.indexOf(flag) + 1] = 'true';
      assert.notEqual(spawnSync(process.execPath, forbidden, { cwd: repoRoot, env }).status, 0);
    }
    assert.doesNotMatch(readFileSync(f.log, 'utf8'), /release (upload|create)|-X (PATCH|DELETE)/);
    assert.equal(JSON.parse(readFileSync(f.state, 'utf8')).draft, false);
  } finally {
    rmSync(f.root, { recursive: true, force: true });
  }
});
