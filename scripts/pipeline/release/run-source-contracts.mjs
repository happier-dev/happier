import { execFileSync } from 'node:child_process';
import { globSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export function runSourceContracts() {
  const root = mkdtempSync(join(tmpdir(), 'release-source-contracts-'));
  try {
    const output = join(root, 'proof');
    const classifier = fileURLToPath(new URL('../../ci/classify-source-ci-paths.mjs', import.meta.url));
    execFileSync(process.execPath, [classifier, '--source-contract-reuse', '--github-output', output], { stdio: 'inherit' });
    const controlOnly = readFileSync(output, 'utf8').split(/\r?\n/u).includes('source_contracts_production=success');
    const env = { ...process.env, HAPPIER_FEATURE_POLICY_ENV: '', HAPPIER_EMBEDDED_POLICY_ENV: 'production' };
    const tests = controlOnly
      ? ['scripts/release/*.test.mjs', 'scripts/release/*/*.test.mjs',
        'scripts/pipeline/ci/workflow_yarn_install_action.contract.test.mjs']
      : ['scripts/release/*.test.mjs', 'scripts/release/*/*.test.mjs', 'scripts/pipeline/**/*.test.mjs'];
    execFileSync(process.execPath, ['--test', '--test-concurrency=1', ...globSync(tests)], { stdio: 'inherit', env });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) runSourceContracts();
