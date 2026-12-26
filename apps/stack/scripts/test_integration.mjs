import { fileURLToPath } from 'node:url';

import { collectTestFiles } from './utils/test/collect_test_files.mjs';
import { collectStackIntegrationTestFiles } from './utils/test/test_collection.mjs';
import {
  formatRealIntegrationSkipMessage,
  resolveIntegrationRunPlan,
} from './utils/test/integration_test_runner.mjs';
import { runStackTestFiles } from './utils/test/test_process.mjs';
import { sanitizeStackTestRunnerEnv } from './utils/test/test_env.mjs';
import { createTestTempDirectory } from '../../../scripts/testing/process/temporaryDirectories.mjs';
import { resolveSignalExitCode } from '../../../scripts/testing/process/managedChildLifecycle.mjs';

async function main() {
  const { packageRoot, testFiles } = await collectStackIntegrationTestFiles(import.meta.url, {
    collect: collectTestFiles,
    args: process.argv.slice(2),
  });

  if (testFiles.length === 0) {
    process.stdout.write('[stack:test:integration] no integration test files found; skipping\n');
    process.exit(0);
  }

  const { regular, real, runReal } = resolveIntegrationRunPlan(testFiles, process.env);
  const repoDir = fileURLToPath(new URL('../../../', import.meta.url));
  const loader = new URL('../../../packages/cli-common/registerSourceRuntime.mjs', import.meta.url);
  const temporary = createTestTempDirectory('happier-stack-integration-');
  try {
    const testEnv = sanitizeStackTestRunnerEnv(process.env, {
      isolatedStackRoot: temporary.root,
      repoDir,
    });
    testEnv.NODE_OPTIONS = [testEnv.NODE_OPTIONS, '--conditions=happier-source', `--import=${loader.href}`]
      .filter(Boolean).join(' ');
    testEnv.TSX_TSCONFIG_PATH = fileURLToPath(new URL('../../cli/tsconfig.json', import.meta.url));
    // Keep each opted-in real fixture in its own test process.
    const batches = [...(regular.length ? [regular] : []), ...(runReal ? real.map(file => [file]) : [])];
    for (const files of batches) {
      const res = await runStackTestFiles(files, {
        cwd: packageRoot,
        env: testEnv,
      });
      const code = res.ok ? res.code ?? resolveSignalExitCode(res.signal) : 1;
      if (code !== 0) {
        process.exitCode = code;
        return;
      }
    }
    if (real.length > 0 && !runReal) process.stdout.write(formatRealIntegrationSkipMessage(real.length));
  } finally {
    temporary.cleanup();
  }
}

main().catch((e) => {
  process.stderr.write(`[stack:test:integration] ${String(e?.stack ?? e)}\n`);
  process.exit(1);
});
