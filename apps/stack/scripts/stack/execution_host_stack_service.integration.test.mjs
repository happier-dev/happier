import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import test from 'node:test';

import { runCommandCapture } from '../testkit/core/run_node_capture.mjs';
import { createTempFixture } from '../testkit/core/temp_fixture.mjs';

const runnerOwner = new URL('./run_script_with_stack_env.mjs', import.meta.url).href;

async function runUserManager(args) {
  return await runCommandCapture('systemctl', ['--user', ...args]);
}

test('the Stack runner outlives its Linux re-entry scope', {
  skip: process.platform !== 'linux',
}, async (t) => {
  const manager = await runUserManager(['show', '--property=Version']).catch(() => null);
  if (manager?.code !== 0) {
    t.skip('requires a reachable systemd user manager');
    return;
  }

  const fixture = await createTempFixture(t);
  const stackName = `stack-placement-test-${randomUUID()}`;
  const scope = `${stackName}.scope`;
  const storageDir = fixture.path('stacks');
  const observation = fixture.path('runner.json');
  await mkdir(fixture.path('stacks', stackName), { recursive: true });
  await mkdir(fixture.path('scripts'));
  await writeFile(fixture.path('stacks', stackName, 'env'), `HAPPIER_STACK_REPO_DIR=${fixture.root}\n`);
  await writeFile(fixture.path('scripts', 'dev.mjs'), `
    import { readFileSync, writeFileSync } from 'node:fs';
    writeFileSync(${JSON.stringify(observation)}, JSON.stringify({
      pid: process.pid, cgroup: readFileSync('/proc/self/cgroup', 'utf8'),
    }));
    setInterval(() => {}, 60_000);
  `);
  const start = `
    import { runStackScriptWithStackEnv } from ${JSON.stringify(runnerOwner)};
    await runStackScriptWithStackEnv({
      rootDir: ${JSON.stringify(fixture.root)}, stackName: ${JSON.stringify(stackName)},
      scriptPath: 'dev.mjs', args: process.argv.slice(4).filter(arg => arg !== '--background'), background: true,
    });
  `;
  await writeFile(fixture.path('scripts', 'stack.mjs'), start);
  await writeFile(fixture.path('reentry.mjs'), start);

  const health = createServer(async (_request, response) => {
    const running = await readFile(observation).then(() => true, () => false);
    response.writeHead(running ? 200 : 503).end();
  });
  await new Promise((resolve, reject) => {
    health.on('error', reject);
    health.listen(0, '127.0.0.1', resolve);
  });
  t.after(() => new Promise(resolve => health.close(resolve)));
  const url = `http://127.0.0.1:${health.address().port}`;
  let service;
  try {
    const launch = await runCommandCapture('systemd-run', [
      '--user', '--scope', '--quiet', `--unit=${scope}`, '--', process.execPath,
      fixture.path('reentry.mjs'), 'dev', stackName, '--no-daemon', '--no-server', '--no-ui', `--server-url=${url}`,
    ], { env: {
      ...process.env,
      HAPPIER_STACK_EXECUTION_HOST_REENTRY: '1',
      HAPPIER_STACK_STORAGE_DIR: storageDir,
    } });
    assert.equal(launch.code, 0, launch.stderr);
    const runner = JSON.parse(await readFile(observation, 'utf8'));
    const observedUnit = runner.cgroup.trim().split('/').at(-1);
    if (observedUnit.startsWith(`happier-stack-${stackName}-`) && observedUnit.endsWith('.service')) {
      service = observedUnit;
    }
    assert.ok(service, `expected a named Stack service but found ${runner.cgroup}`);
    const properties = await runUserManager(['show', '--property=MainPID,ActiveState,KillMode', '--', service]);
    assert.equal(properties.code, 0, properties.stderr);
    assert.match(properties.stdout, /^KillMode=process$/m);
    assert.match(properties.stdout, /^ActiveState=active$/m);
    assert.match(properties.stdout, new RegExp(`^MainPID=${runner.pid}$`, 'm'));
    await runUserManager(['stop', '--', scope]);
    assert.equal(await readFile(`/proc/${runner.pid}/cgroup`, 'utf8'), runner.cgroup);
  } finally {
    await runUserManager(['stop', '--', scope]);
    if (service) await runUserManager(['stop', '--', service]);
  }
});
