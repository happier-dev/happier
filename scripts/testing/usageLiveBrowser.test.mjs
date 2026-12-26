import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

const launcherUrl = new URL('../../packages/tests/src/testkit/liveQa/usageLiveBrowser.mjs', import.meta.url);
const sourceRuntimeUrl = new URL('../../packages/cli-common/registerSourceRuntime.mjs', import.meta.url);

for (const [reason, code] of [['control-eof', 1], ['SIGTERM', 0]]) {
    test(`Usage browser preserves ${reason} and child status before CDP`, async t => {
        const cwd = await mkdtemp(join(tmpdir(), 'usage-browser-diagnostics-'));
        t.after(() => rm(cwd, { recursive: true, force: true }));
        await mkdir(join(cwd, 'apps/stack/scripts'), { recursive: true });
        await writeFile(join(cwd, 'apps/stack/scripts/repo_local.mjs'), `
            process.stderr.write('[dev-targets] QA browser admission cancelled session=usage-proof pid=123 reason=${reason}\\n');
            process.stderr.write('browser child initialization detail');
            process.exitCode = ${code};
        `);
        const result = spawnSync(process.execPath, ['--import', sourceRuntimeUrl.href, '--input-type=module', '-e', `
            import * as usageBrowser from ${JSON.stringify(launcherUrl.href)};
            import assert from 'node:assert/strict';
            await assert.rejects(
                () => usageBrowser.startWorkerBrowser('usage-proof', 'https://app.example', 'linux1'),
                { message: 'worker_browser_missing_endpoint' },
            );
        `], { cwd, encoding: 'utf8' });
        assert.match(result.stderr, /QA browser admission cancelled .*reason=/u, result.stderr);
        assert.match(result.stderr, /browser child initialization detail/u);
        assert.equal(result.status, 0, result.stderr);
        const diagnostic = result.stderr.split('\n').filter(line => line.startsWith('{'))
            .map(line => JSON.parse(line)).find(entry => entry.step === 'worker_browser_exited_before_endpoint');
        assert.deepEqual(diagnostic, {
            step: 'worker_browser_exited_before_endpoint', session: 'usage-proof', code, signal: null, reason,
        });
        assert.equal(result.stdout, '');
    });
}
