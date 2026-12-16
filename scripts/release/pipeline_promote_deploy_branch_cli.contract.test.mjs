import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const target = 'refs/heads/deploy/production/server';
const gitIdentity = {
  GIT_AUTHOR_NAME: 'Happier Test',
  GIT_AUTHOR_EMAIL: 'test@happier.dev',
  GIT_COMMITTER_NAME: 'Happier Test',
  GIT_COMMITTER_EMAIL: 'test@happier.dev',
};

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'happier-promote-deploy-branch-'));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  const remote = join(root, 'remote.git');
  const work = join(root, 'work');
  const bin = join(root, 'bin');
  mkdirSync(work);
  mkdirSync(bin);
  const git = (...args) => execFileSync('git', args, {
    cwd: work, env: { ...process.env, ...gitIdentity }, encoding: 'utf8',
  }).trim();
  git('init', '--bare', '--quiet', remote);
  git('init', '--quiet');
  const commit = (name) => {
    git('commit', '--allow-empty', '--quiet', '-m', name);
    return git('rev-parse', 'HEAD');
  };
  const original = commit('original');
  const candidate = commit('candidate');
  const competing = commit('competing');
  git('remote', 'add', 'origin', remote);
  git('push', '--quiet', 'origin', `${candidate}:refs/heads/candidate`, `${competing}:refs/heads/competing`, `${original}:${target}`);
  const realGit = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
  const env = {
    ...process.env,
    PATH: `${bin}:${process.env.PATH ?? ''}`,
    GH_REPO: 'example/repo',
    GH_TOKEN: '',
    HAPPIER_GIT_AUTHORIZATION_HEADER: '',
    REAL_GIT: realGit,
    FIXTURE_GIT_DIR: remote,
    FIXTURE_TARGET: target,
    FIXTURE_COMPETING: competing,
  };
  const update = `const update = (sha) => git('--git-dir', process.env.FIXTURE_GIT_DIR, 'update-ref', process.env.FIXTURE_TARGET, sha);`;
  const preamble = `#!/usr/bin/env node
const { spawnSync } = require('node:child_process');
const git = (...args) => spawnSync(process.env.REAL_GIT, args, { stdio: 'inherit' }).status;
const args = process.argv.slice(2);
${update}
`;
  writeFileSync(join(bin, 'git'), `${preamble}
if (args.includes('push') && process.env.FIXTURE_RACE) {
  const status = update(process.env.FIXTURE_COMPETING);
  if (status !== 0) process.exit(status);
}
const status = git(...args);
process.exit(args.includes('push') && process.env.FIXTURE_LOST_RESPONSE ? 1 : status);
`, { mode: 0o755 });
  writeFileSync(join(bin, 'gh'), `${preamble}
const sha = args.find((value) => value.startsWith('sha='));
if (!sha) process.exit(1);
if (process.env.FIXTURE_RACE && update(process.env.FIXTURE_COMPETING) !== 0) process.exit(2);
process.exit(update(sha.slice(4)));
`, { mode: 0o755 });
  const promote = (component = 'server', extraEnv = {}) => spawnSync(process.execPath, [
    resolve(repoRoot, 'scripts/pipeline/github/promote-deploy-branch.mjs'),
    '--deploy-environment', 'production', '--component', component, '--sha', candidate,
  ], { cwd: work, env: { ...env, ...extraEnv }, encoding: 'utf8' });
  return { promote, candidate, competing, current: (ref = target) => git('--git-dir', remote, 'rev-parse', ref) };
}

test('pipeline CLI previews deploy branch promotion without writing a ref', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'happier-promote-deploy-dry-run-'));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  const summaryPath = join(root, 'summary.md');
  const out = execFileSync(process.execPath, [
    resolve(repoRoot, 'scripts/pipeline/run.mjs'), 'promote-deploy-branch',
    '--deploy-environment', 'production', '--component', 'server', '--source-ref', 'dev',
    '--summary-file', summaryPath, '--dry-run', '--secrets-source', 'env',
  ], { cwd: repoRoot, env: { ...process.env, GH_TOKEN: '' }, encoding: 'utf8' });
  assert.match(out, /promote deploy branch: deploy\/production\/server <= dev/);
  assert.match(out, /git push --force-with-lease=refs\/heads\/deploy\/production\/server:/);
  assert.match(readFileSync(summaryPath, 'utf8'), /target: `deploy\/production\/server`/);
});

test('a deploy ref moved by another publisher survives promotion', { skip: process.platform === 'win32' }, (t) => {
  const { promote, current, competing } = fixture(t);
  const result = promote('server', { FIXTURE_RACE: '1' });
  assert.equal(current(), competing);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Deploy ref verification failed/);
});

test('the exact promoted ref settles a push whose response was lost', { skip: process.platform === 'win32' }, (t) => {
  const { promote, current, candidate } = fixture(t);
  const result = promote('server', { FIXTURE_LOST_RESPONSE: '1' });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(current(), candidate);
});

test('promoting a missing deploy branch creates only the selected component ref', { skip: process.platform === 'win32' }, (t) => {
  const { promote, current, candidate } = fixture(t);
  const serverBefore = current();
  const result = promote('docs');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(current('refs/heads/deploy/production/docs'), candidate);
  assert.equal(current(), serverBefore);
});
