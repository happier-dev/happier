import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { createUsageWorkTurn } from './usageWorkTurn.mjs';

test('the Work turn matches only its exact cherry-pick in the supplied worktree', () => {
  const worktree = join(tmpdir(), 'usage-work-fixture', 'forge');
  const head = 'a'.repeat(40);
  const turn = createUsageWorkTurn({ worktree, head });
  const request = (command, cwd) => ({ arguments: { command, cwd } });

  assert.ok(turn.prompt.includes(worktree));
  assert.ok(turn.prompt.includes(turn.command));
  assert.equal(turn.command, `git cherry-pick ${head}`);
  assert.equal(turn.matches(request(turn.command, worktree)), true);
  assert.equal(turn.matches(request(['git', 'cherry-pick', head], worktree)), true);
  assert.equal(turn.matches(request(['/bin/bash', '-lc', turn.command], worktree)), true);
  for (const outsideGrant of [
    request(`/bin/bash -lc 'cat /outside/skills/SKILL.md && ${turn.command}'`, worktree),
    request(`${turn.command} && git status`, worktree),
    request('git cherry-pick ' + 'b'.repeat(40), worktree),
    request(turn.command, worktree + '-other'),
    request(turn.command),
  ]) {
    assert.equal(turn.matches(outsideGrant), false);
  }
});

test('the forge requires the expected signed owner before creating a fixture', async (t) => {
  const { run, calls } = await forgeBoundary(t);
  const result = run('prepare', { FIXTURE_OWNER: 'someone-else' });
  assert.notEqual(result.status, 0);
  assert.deepEqual(await calls(), ['auth token', 'api user']);
});

test('the forge retires only the recorded private fixture and confirms its signed 404', async (t) => {
  const { run, calls, nameFile, idFile, repoFile } = await forgeBoundary(t);
  const repository = {
    full_name: 'hapier-qa/usage-muse-example-000000000000',
    description: 'Disposable Usage Work QA example 000000000000',
    id: 2,
    private: true,
    permissions: { admin: true },
  };
  await writeFile(nameFile, repository.full_name);
  await writeFile(idFile, '1');
  await writeFile(repoFile, JSON.stringify(repository));

  const refused = run('retire');
  assert.notEqual(refused.status, 0);
  assert.ok(!(await calls()).some((call) => call.startsWith('api -X DELETE')));
  assert.equal(await readFile(nameFile, 'utf8'), repository.full_name);

  await writeFile(repoFile, JSON.stringify({ ...repository, id: 1 }));
  const retired = run('retire');
  assert.equal(retired.status, 0, retired.stderr);
  assert.deepEqual(JSON.parse(retired.stdout), { repoDeleted: true, signedReadBack: 404 });
  await assert.rejects(readFile(nameFile, 'utf8'), { code: 'ENOENT' });
  await assert.rejects(readFile(idFile, 'utf8'), { code: 'ENOENT' });
});

async function forgeBoundary(t) {
  const directory = await mkdtemp(join(tmpdir(), 'usage-work-forge-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const repoFile = join(directory, 'repo.json');
  const traceFile = join(directory, 'calls');
  await writeFile(join(directory, 'gh'), `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
const trace = (value) => fs.appendFileSync(process.env.FIXTURE_TRACE_FILE, value + '\\n');
const repo = process.env.FIXTURE_REPO_FILE;
if (args[0] === 'auth') {
  trace(args.slice(0, 2).join(' '));
  if (process.env.GH_TOKEN || args.join(' ') !== 'auth token --hostname github.com --user fixture-owner') process.exit(1);
  console.log('synthetic-token');
} else {
  if (process.env.GH_TOKEN !== 'synthetic-token' || process.env.GH_HOST !== 'github.com') process.exit(1);
  trace(args.join(' '));
  if (args[1] === 'user') {
    console.log(process.env.FIXTURE_OWNER);
  } else if (args[1] === '-X' && args[2] === 'DELETE') {
    fs.unlinkSync(repo);
  } else if (args[1] === '-i' && !fs.existsSync(repo)) {
    console.log('HTTP/2.0 404 Not Found');
    process.exitCode = 1;
  } else if (args[1].startsWith('repos/') && fs.existsSync(repo)) {
    console.log(fs.readFileSync(repo, 'utf8'));
  } else {
    process.exitCode = 1;
  }
}
`, { mode: 0o700 });
  const script = fileURLToPath(new URL('./usageWorkForge.sh', import.meta.url));
  return {
    nameFile: join(directory, 'forge-name.private'),
    idFile: join(directory, 'forge-id.private'),
    repoFile,
    run: (mode, env = {}) => spawnSync('bash', [script, mode, directory, 'fixture-owner', 'usage-muse-example'], {
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: directory + delimiter + process.env.PATH,
        GH_TOKEN: 'active-account-token',
        FIXTURE_OWNER: 'fixture-owner',
        FIXTURE_REPO_FILE: repoFile,
        FIXTURE_TRACE_FILE: traceFile,
        ...env,
      },
    }),
    calls: async () => (await readFile(traceFile, 'utf8')).trim().split('\n')
      .map((call) => call === 'api user --jq .login' ? 'api user' : call),
  };
}
