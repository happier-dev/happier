import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import YAML from 'yaml';

import { SERVER_MIGRATION_DIRECTORIES } from './server-migration-consolidation-admission.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const checkerPath = resolve(repoRoot, 'scripts/release/server-migration-consolidation-admission.mjs');
const checkerName = 'scripts/release/server-migration-consolidation-admission.mjs';

async function createFixtureRepository(t) {
  const gitRoot = await mkdtemp(join(tmpdir(), 'server-migration-consolidation-'));
  t.after(async () => rm(gitRoot, { recursive: true, force: true }));
  const git = (...args) => {
    const result = spawnSync('git', args, { cwd: gitRoot, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    return String(result.stdout).trim();
  };
  const write = async (path, content) => {
    await mkdir(dirname(join(gitRoot, path)), { recursive: true });
    await writeFile(join(gitRoot, path), content);
  };
  const setVersion = (version) =>
    write('apps/server/package.json', `${JSON.stringify({ name: '@happier-dev/server', version }, null, 2)}\n`);
  const addMigration = (directory, name, sql = `-- ${name}\n`) =>
    write(`${directory}/${name}/migration.sql`, sql);
  const commit = (message) => {
    git('add', '-A');
    git('commit', '--quiet', '-m', message);
    return git('rev-parse', 'HEAD');
  };
  const run = (candidateRef) => spawnSync(process.execPath, [
    checkerPath,
    '--repo-root', gitRoot,
    '--candidate-ref', candidateRef,
  ], { encoding: 'utf8' });

  git('init', '--quiet');
  git('config', 'user.email', 'release-contract@example.invalid');
  git('config', 'user.name', 'Release Contract');

  // An older stable 0.2 release.
  await setVersion('0.2.9');
  for (const directory of SERVER_MIGRATION_DIRECTORIES) {
    await write(`${directory}/migration_lock.toml`, 'provider = "x"\n');
    await addMigration(directory, '20250101000000_init');
  }
  commit('0.2.9');
  git('tag', 'server-v0.2.9');

  // The newest stable 0.2 release is the baseline.
  await setVersion('0.2.28');
  for (const directory of SERVER_MIGRATION_DIRECTORIES) {
    await addMigration(directory, '20250601000000_released');
  }
  const baseline = commit('0.2.28');
  git('tag', 'server-v0.2.28');

  // A later 0.2 prerelease must not move the baseline.
  for (const directory of SERVER_MIGRATION_DIRECTORIES) {
    await addMigration(directory, '20250701000000_preview_only');
  }
  commit('0.2.29 preview');
  git('tag', 'server-v0.2.29-preview.1');
  git('checkout', '--quiet', '--detach', baseline);

  const released = Object.fromEntries(['20250101000000_init', '20250601000000_released'].map(
    (name) => [name, createHash('sha256').update(`-- ${name}\n`).digest('hex')],
  ));
  const setReleasedFixture = (overrides = {}) => write('apps/server/scripts/migrationsConsistency.released.json',
    JSON.stringify({
      tag: 'server-v0.2.28',
      commit: baseline,
      providers: { postgres: released, sqlite: released, mysql: released },
      ...overrides,
    }),
  );
  await setReleasedFixture();

  return { git, setVersion, addMigration, commit, run, setReleasedFixture, released };
}

test('admits the D412 provider-specific consolidation counts', async (t) => {
  const repo = await createFixtureRepository(t);
  await repo.setVersion('0.3.0');
  for (const [directory, count] of [
    ['apps/server/prisma/migrations', 8],
    ['apps/server/prisma/sqlite/migrations', 3],
    ['apps/server/prisma/mysql/migrations', 2],
  ]) {
    for (let i = 1; i <= count; i++) {
      await repo.addMigration(directory, `2026121400000${i}_v03_consolidated`);
    }
  }
  const admitted = repo.run(repo.commit('0.3 D412 consolidation'));
  assert.equal(admitted.status, 0, admitted.stderr);
  assert.match(admitted.stdout, /server-v0\.2\.28/);
  assert.match(admitted.stdout, /status: `consolidated`/);

  await repo.addMigration('apps/server/prisma/sqlite/migrations', '20261215000000_extra_sqlite');
  await repo.addMigration('apps/server/prisma/mysql/migrations', '20261215000000_extra_mysql');
  const refused = repo.run(repo.commit('0.3 with four SQLite and three MySQL migrations'));
  assert.equal(refused.status, 1, refused.stdout);
  assert.match(refused.stderr, /4 migrations added.*maximum 3/);
  assert.match(refused.stderr, /3 migrations added.*maximum 2/);
  assert.doesNotMatch(refused.stderr, /- apps\/server\/prisma\/migrations:/);
});

test('server migration consolidation refuses a 0.3 release that changes a migration released in 0.2', async (t) => {
  const repo = await createFixtureRepository(t);
  await repo.setVersion('0.3.0');
  await repo.addMigration('apps/server/prisma/sqlite/migrations', '20250601000000_released', '-- edited\n');
  const candidate = repo.commit('0.3 edits a released sqlite migration');

  const refused = repo.run(candidate);
  assert.equal(refused.status, 1, refused.stdout);
  assert.match(refused.stderr, /apps\/server\/prisma\/sqlite\/migrations/);
  assert.match(refused.stderr, /20250601000000_released/);
  assert.match(refused.stderr, /0\.2 migrations are never changed/);
});

test('server migration consolidation refuses a stale released fixture at the candidate ref', async (t) => {
  const repo = await createFixtureRepository(t);
  await repo.setVersion('0.3.0');
  const initial = { '20250101000000_init': repo.released['20250101000000_init'] };
  await repo.setReleasedFixture({
    tag: 'server-v0.2.9',
    commit: repo.git('rev-parse', 'server-v0.2.9'),
    providers: { postgres: initial, sqlite: initial, mysql: initial },
  });
  const candidate = repo.commit('0.3 with a stale released fixture');
  await repo.setReleasedFixture();

  const refused = repo.run(candidate);
  assert.equal(refused.status, 1, refused.stdout);
  assert.match(refused.stderr, /server-v0\.2\.9\b.*server-v0\.2\.28\b/);
  assert.match(refused.stderr, /apps\/server\/scripts\/migrationsConsistency\.spec\.ts/);
});

test('server migration consolidation refuses different fixture folders for the current tag', async (t) => {
  const repo = await createFixtureRepository(t);
  await repo.setVersion('0.3.0');
  const sqlite = {
    '20250101000000_init': repo.released['20250101000000_init'],
    '20250701000000_preview_only': repo.released['20250601000000_released'],
  };
  await repo.setReleasedFixture({ providers: { postgres: repo.released, sqlite, mysql: repo.released } });

  const refused = repo.run(repo.commit('0.3 with a wrong released SQLite migration name'));
  assert.equal(refused.status, 1, refused.stdout);
  assert.match(refused.stderr, /sqlite.*server-v0\.2\.28/);
  assert.match(refused.stderr, /apps\/server\/scripts\/migrationsConsistency\.spec\.ts/);
});

test('server migration consolidation leaves 0.2 releases unaffected', async (t) => {
  const repo = await createFixtureRepository(t);
  await repo.setVersion('0.2.29');
  await repo.setReleasedFixture({ tag: 'server-v0.2.9' });
  for (const directory of SERVER_MIGRATION_DIRECTORIES) {
    await repo.addMigration(directory, '20261214000000_a');
    await repo.addMigration(directory, '20261215000000_b');
  }
  const candidate = repo.commit('0.2 patch release');

  const admitted = repo.run(candidate);
  assert.equal(admitted.status, 0, admitted.stderr);
  assert.match(admitted.stdout, /status: `not-applicable`/);
});

test('every orchestrated release channel plan runs the consolidation check and nothing else does', async () => {
  const workflowsDir = resolve(repoRoot, '.github/workflows');
  const invokers = [];
  for (const name of (await readdir(workflowsDir)).filter((file) => file.endsWith('.yml')).sort()) {
    const text = await readFile(join(workflowsDir, name), 'utf8');
    if (text.includes(checkerName)) invokers.push(name);
  }
  assert.deepEqual(invokers, ['release-channel-plan.yml']);

  const plan = YAML.parse(await readFile(join(workflowsDir, 'release-channel-plan.yml'), 'utf8'));
  const steps = plan.jobs.plan.steps;
  const checkout = steps.find((step) => step.with?.path === 'release-source');
  assert.equal(checkout?.with['fetch-depth'], 0, 'the baseline tag must be present in the planning checkout');
  const step = steps.find((candidate) => candidate.run?.includes(checkerName));
  assert.equal(step['working-directory'], 'release-source');
  assert.equal(step.if, undefined, 'the version owner, not a workflow condition, decides applicability');
  assert.ok(steps.indexOf(step) > steps.indexOf(checkout));

  for (const [workflow, job] of [['release.yml', 'plan_production'], ['release.yml', 'plan_dev']]) {
    const parsed = YAML.parse(await readFile(join(workflowsDir, workflow), 'utf8'));
    assert.equal(parsed.jobs[job]?.uses, './.github/workflows/release-channel-plan.yml', `${workflow} ${job}`);
  }
});
