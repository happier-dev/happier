import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { collectTestFiles } from './utils/test/collect_test_files.mjs';
import { collectStackUnitTestFiles } from './utils/test/test_collection.mjs';
import { runStackTestFiles, withPackageSources } from './utils/test/test_process.mjs';
import { createTestTempDirectory } from '../../../scripts/testing/process/temporaryDirectories.mjs';
import { resolveSignalExitCode } from '../../../scripts/testing/process/managedChildLifecycle.mjs';
import { prepareStackTestRuntime } from './utils/test/preparation.mjs';
import { sanitizeStackTestRunnerEnv } from './utils/test/test_env.mjs';

async function main() {
  const { packageRoot, scriptsDir, testsDir, testFiles } = await collectStackUnitTestFiles(import.meta.url, {
    collect: collectTestFiles,
    args: process.argv.slice(2),
  });

  if (testFiles.length === 0) {
    process.stderr.write(`[stack:test] no .test.mjs files found under ${scriptsDir} or ${testsDir}\n`);
    process.exit(1);
  }

  // Node 20 does not expand globs for `--test`, so we enumerate files.
  // Run serially: stack tests spawn real `node` subprocesses and mutate local fixture dirs; running
  // them concurrently makes failures non-deterministic (and can race bundled-deps preparation).
  const temporary = createTestTempDirectory('happier-stack-unit-');
  try {
    const env = sanitizeStackTestRunnerEnv(process.env, {
      isolatedStackRoot: temporary.root,
      repoDir: fileURLToPath(new URL('../../../', import.meta.url)),
    });
    // Only these read built packages; to build them takes minutes.
    const built = testFiles.filter(file => /^\/\/ needs built packages$/mu.test(readFileSync(file, 'utf8')));
    const batches = [[testFiles.filter(file => !built.includes(file)), withPackageSources(env)], [built, env]];
    process.exitCode = 0;
    for (const [files, batchEnv] of batches) {
      if (files.length === 0) continue;
      if (files === built) await prepareStackTestRuntime(packageRoot);
      const res = await runStackTestFiles(files, { cwd: packageRoot, env: batchEnv });
      process.exitCode ||= res.ok ? res.code ?? resolveSignalExitCode(res.signal) : 1;
    }
  } finally {
    temporary.cleanup();
  }
}

main().catch((e) => {
  process.stderr.write(`[stack:test] ${String(e?.stack ?? e)}\n`);
  process.exit(1);
});
