import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..', '..');

test('tests workflow runs daemon integration suite on the integration lane', async () => {
  const raw = await readFile(join(repoRoot, '.github', 'workflows', 'tests.yml'), 'utf8');

  assert.match(
    raw,
    /pnpm\s+--dir\s+apps\/cli\s+exec\s+vitest\s+run\s+--config\s+vitest\.integration\.config\.ts\s+src\/daemon\/daemon\.integration\.test\.ts/,
    'tests.yml daemon e2e step should execute daemon.integration.test.ts with vitest.integration.config.ts',
  );
});

test('tests workflow runs daemon spawn/stop stress only with the local server lane', async () => {
  const raw = await readFile(join(repoRoot, '.github', 'workflows', 'tests.yml'), 'utf8');
  const optInOccurrences = raw.match(/HAPPIER_CLI_DAEMON_SPAWN_STOP_STRESS_INTEGRATION/g) ?? [];
  const genericSlowStep = raw.match(/- name: Run slow tests[\s\S]*?run: pnpm --filter @happier-dev\/cli run test:slow/)?.[0] ?? '';

  assert.match(
    raw,
    /HAPPIER_CLI_DAEMON_SPAWN_STOP_STRESS_INTEGRATION:\s*["']1["'][\s\S]*pnpm\s+--dir\s+apps\/cli\s+exec\s+vitest\s+run\s+--config\s+vitest\.slow\.config\.ts\s+src\/daemon\/daemon\.spawnStop\.stress\.slow\.test\.ts/,
    'tests.yml daemon e2e step should explicitly enable and run daemon spawn/stop stress while its local server is alive',
  );
  assert.equal(optInOccurrences.length, 1, 'only the local-server daemon lane should enable daemon spawn/stop stress');
  assert.doesNotMatch(
    genericSlowStep,
    /HAPPIER_CLI_DAEMON_SPAWN_STOP_STRESS_INTEGRATION/,
    'the ordinary CLI slow step has no server fixture and must not enable daemon spawn/stop stress',
  );
});

test('tests workflow names the server of the daemon suite, which signs in by itself', async () => {
  const raw = await readFile(join(repoRoot, '.github', 'workflows', 'tests.yml'), 'utf8');

  assert.match(
    raw,
    /HAPPIER_DAEMON_TEST_SERVER_URL:[\s\S]*src\/daemon\/daemon\.integration\.test\.ts/,
    'without the server named, the integration lanes leave the daemon suite out',
  );

  assert.doesNotMatch(
    raw,
    /node --input-type=module - <<'NODE'[\s\S]*tweetnacl[\s\S]*\/v1\/auth/,
    'tests.yml should not embed the auth bootstrap as an inline heredoc',
  );
});
