import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

test('cli-common build worker launch fits the Windows command-line limit with the repository manifest', () => {
  const commandLineLimit = 32_767; // CreateProcessW, including the terminating NUL.
  const preload = `
    import { ChildProcess } from 'node:child_process';
    const spawn = ChildProcess.prototype.spawn;
    ChildProcess.prototype.spawn = function (options) {
      if (options.args.some(arg => arg.includes('--workspace-build-worker='))) {
        if (options.args.join(' ').length + 1 > ${commandLineLimit}) {
          throw Object.assign(new Error('spawn ENAMETOOLONG'), { code: 'ENAMETOOLONG' });
        }
        options = {
          ...options,
          file: process.execPath,
          args: [process.execPath, '-e', 'console.log("launched build worker")'],
        };
      }
      return spawn.call(this, options);
    };
  `;
  const workspace = fileURLToPath(new URL('../../packages/cli-common/', import.meta.url));
  const result = spawnSync(process.execPath, [
    '--import', `data:text/javascript,${encodeURIComponent(preload)}`, 'scripts/build.mjs',
  ], {
    cwd: workspace,
    env: { ...process.env, CI: '1', HAPPIER_WORKSPACE_DIST_OUTPUT_DIR: '' },
    encoding: 'utf8',
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /launched build worker/);
});
