import { execFileSync } from 'node:child_process';
import { globSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { resolveControlOnlySourceContracts } from '../../ci/classify-source-ci-paths.mjs';
import { allowlistReleaseBuildEnv } from '../secrets/load-secrets.mjs';

export async function runSourceContracts() {
  const { GITHUB_REPOSITORY, SOURCE_SHA, SOURCE_BRANCH, SOURCE_PROFILE } = process.env;
  const proof = await resolveControlOnlySourceContracts({
    repoRoot: process.cwd(), repository: GITHUB_REPOSITORY ?? '', sourceSha: SOURCE_SHA ?? '',
    sourceBranch: SOURCE_BRANCH ?? '', sourceProfile: SOURCE_PROFILE ?? '',
  });
  const controlOnly = proof.source_contracts_production === 'success';
  const env = { ...allowlistReleaseBuildEnv(process.env), HAPPIER_FEATURE_POLICY_ENV: '', HAPPIER_EMBEDDED_POLICY_ENV: 'production' };
  const tests = controlOnly
    ? ['scripts/release/*.test.mjs', 'scripts/release/*/*.test.mjs',
      'scripts/pipeline/ci/workflow_yarn_install_action.contract.test.mjs']
    : ['scripts/release/*.test.mjs', 'scripts/release/*/*.test.mjs', 'scripts/pipeline/**/*.test.mjs'];
  execFileSync(process.execPath, ['--test', '--test-concurrency=4', ...globSync(tests)], { stdio: 'inherit', env });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await runSourceContracts();
