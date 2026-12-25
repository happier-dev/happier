import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '../../../../..');
const cliRoot = resolve(here, '../../..');

const VERIFIED_ZERO_EXEC_FILES = [
  'packages/cli-common/src/machines/managed/opaquePresetReviewedChild.ts',
  'apps/cli/src/plugins/runtime/invocation/actions/managedProviderCustody.ts',
  'apps/cli/src/providers/broker/teamCredentialActionExecution.ts',
  'apps/cli/src/workspaces/execution/projectWorkerAction.ts',
  'apps/cli/src/deployments/forkPreviewCreateForHost.ts',
] as const;

const RUNTIME_ACTION_EXECUTOR_IMPORT_RE = /^\s*import\s+(?!type\s)[^;]*from\s+['"]@happier-dev\/protocol\/actions\/actionExecutor['"]/m;

describe('CLI & cli-common W78 zero-actionExecutor cold-import cost contracts', () => {
  it('has zero runtime imports of monolithic @happier-dev/protocol/actions/actionExecutor across all 5 modules', () => {
    const offenders = VERIFIED_ZERO_EXEC_FILES.filter((rel) =>
      RUNTIME_ACTION_EXECUTOR_IMPORT_RE.test(readFileSync(resolve(repoRoot, rel), 'utf8')),
    );
    expect(offenders).toEqual([]);
  });

  it('loads zero actions/actionExecutor modules on cold import of all 5 entrypoints', () => {
    const targets = VERIFIED_ZERO_EXEC_FILES.map(rel => ({ rel, url: pathToFileURL(resolve(repoRoot, rel)).href }));
    const code = `
import { registerHooks } from 'node:module';
let execHits = 0;
registerHooks({
  resolve(specifier, context, nextResolve) {
    const res = nextResolve(specifier, context);
    if ((res.url || '').includes('/actions/actionExecutor.')) execHits += 1;
    return res;
  },
});
const loading = [];
for (const { rel, url } of ${JSON.stringify(targets)}) {
  const before = execHits;
  await import(url);
  if (execHits !== before) loading.push(rel);
}
console.log(JSON.stringify(loading));
`;
    const run = spawnSync(
      process.execPath,
      ['--conditions=happier-source', '--import', 'tsx', '--input-type=module', '-e', code],
      {
        cwd: cliRoot,
        env: { ...process.env, NODE_DISABLE_COMPILE_CACHE: '1', HAPPIER_DISABLE_COMPILE_CACHE: '1' },
        encoding: 'utf8',
        timeout: 60_000,
      },
    );
    expect(run.status, run.stderr).toBe(0);
    expect(JSON.parse(run.stdout.trim().split('\n').pop()!)).toEqual([]);
  });
});
