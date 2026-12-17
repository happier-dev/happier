import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { access, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import test from 'node:test';
import { createTempFixture } from './testkit/core/temp_fixture.mjs';

const run = promisify(execFile);

test('repo-local dev-target commands resolve placement without installing controller dependencies', async t => {
  const fixture = await createTempFixture(t, { prefix: 'hstack-repo-local-target-startup-' });
  const configPath = fixture.path('dev-targets.json');
  const installAttempt = fixture.path('install-attempt');
  const packageManager = fixture.path('pnpm.mjs');
  await writeFile(fixture.path('package.json'), JSON.stringify({ name: 'cold-controller', private: true }));
  await writeFile(configPath, JSON.stringify({ version: 3, targets: [], commandExecution: { mode: 'local' } }));
  await writeFile(packageManager, `
    import { appendFileSync } from 'node:fs';
    const args = process.argv.slice(2);
    if (args.includes('install')) {
      appendFileSync(${JSON.stringify(installAttempt)}, args.join(' '));
      process.exitCode = 87;
    } else if (args.includes('--version')) {
      console.log('12.28.0');
    }
  `);
  const entry = fileURLToPath(new URL('./repo_local.mjs', import.meta.url));
  const env = {
    ...process.env,
    NODE_OPTIONS: '',
    npm_execpath: packageManager,
    HAPPIER_STACK_HOME_DIR: fixture.path('home'),
    HAPPIER_STACK_STORAGE_DIR: fixture.path('stacks'),
    HAPPIER_STACK_REPO_DIR: '',
    HAPPIER_STACK_ENV_FILE: '',
    HAPPIER_STACK_DISABLE_STACK_ENV_AUTOLOAD: '1',
    HAPPIER_EXEC_CONFIG_PATH: configPath,
    // The test's controller fixture owns its own cold dependency tree.
    HAPPIER_STACK_SKIP_REFRESH_DEPS: '',
    HAPPIER_STACK_DISABLE_REFRESH_DEPS: '',
    HAPPIER_STACK_REPO_LOCAL_AUTO_INSTALL: '1',
    HAPPIER_STACK_REPO_LOCAL_PREFLIGHT_ROOT: fixture.root,
    HAPPIER_STACK_REPO_LOCAL_PREFLIGHT_ONLY: '',
  };
  for (const args of [
    ['exec', 'absent-worker', '--', 'node', '--version'],
    ['--cwd=.', 'exec', 'absent-worker', '--', 'node', '--version'],
    ['ssh', 'absent-worker'],
  ]) {
    const result = await run(process.execPath, [entry, 'dev-targets', ...args], {
      cwd: fileURLToPath(new URL('../../../', import.meta.url)),
      env,
    }).catch(error => error);
    assert.equal(result.code, 1, result.stderr || result.stdout);
    await assert.rejects(access(installAttempt), { code: 'ENOENT' }, result.stderr || result.stdout);
    assert.match(result.stderr, /target not found: absent-worker/);
  }
});

test('dev-targets exec loads only the command controller before dispatch validation', async t => {
  const fixture = await createTempFixture(t, { prefix: 'hstack-dev-targets-startup-' });
  const configPath = fixture.path('dev-targets.json');
  const metricsPath = fixture.path('startup.json');
  await writeFile(configPath, JSON.stringify({ version: 3, targets: [], commandExecution: { mode: 'local' } }));
  // Observe the real Node loader boundary, including source registration. No
  // internal Stack helpers or source-runtime decisions are replaced.
  const probe = `
    import { registerHooks } from 'node:module';
    import { writeFileSync } from 'node:fs';
    import { fileURLToPath } from 'node:url';
    const started = performance.now();
    let resolutions = 0, loads = 0, registration;
    const edges = new Map();
    registerHooks({
      resolve(specifier, context, next) {
        resolutions++;
        const result = next(specifier, context);
        if (context.parentURL) {
          if (!edges.has(context.parentURL)) edges.set(context.parentURL, new Set());
          edges.get(context.parentURL).add(result.url);
        }
        return result;
      },
      load(url, context, next) { loads++; return next(url, context); },
    });
    let firstWorkMs;
    const stderrWrite = process.stderr.write.bind(process.stderr);
    process.stderr.write = (...args) => {
      firstWorkMs ??= performance.now() - started;
      return stderrWrite(...args);
    };
    const entry = ${JSON.stringify(new URL('./dev_targets.mjs', import.meta.url).href)};
    process.on('exit', () => {
      const reachable = root => {
        const visited = new Set();
        const visit = url => { if (visited.has(url)) return; visited.add(url); for (const child of edges.get(url) ?? []) visit(child); };
        visit(root);
        return visited.size;
      };
      const roots = [...(edges.get(entry) ?? [])].map(url => ({
        module: url.split('/scripts/').at(-1), reachable: reachable(url),
      })).sort((a,b) => b.reachable - a.reachable).slice(0, 8);
      writeFileSync(${JSON.stringify(metricsPath)}, JSON.stringify({ resolutions, loads, registration, firstWorkMs, roots }));
    });
    await import(${JSON.stringify(new URL('../../../packages/cli-common/registerSourceRuntime.mjs', import.meta.url).href)});
    registration = { resolutions, loads, ms: performance.now() - started };
    process.argv = [process.execPath, fileURLToPath(entry), 'exec', 'auto', '--json'];
    await import(entry);
  `;
  const result = await run(process.execPath, ['--input-type=module', '--eval', probe], {
    env: { ...process.env, NODE_OPTIONS: '',
      HAPPIER_STACK_HOME_DIR: fixture.path('home'), HAPPIER_STACK_STORAGE_DIR: fixture.root,
      HAPPIER_STACK_REPO_DIR: '', HAPPIER_STACK_ENV_FILE: '',
      HAPPIER_STACK_DISABLE_STACK_ENV_AUTOLOAD: '1', HAPPIER_EXEC_CONFIG_PATH: configPath },
  }).catch(error => error);
  assert.equal(result.code, 1);
  assert.match(result.stderr, /exec streams command output/);
  const metrics = JSON.parse(await readFile(metricsPath, 'utf8'));
  t.diagnostic(JSON.stringify(metrics));
  // Cold nl3 baseline: 2,088 loads; even the smallest unused provisioning
  // graph reached 1,780 modules. Dispatch must not activate that graph.
  assert.ok(metrics.loads < 1_780, `controller loaded ${metrics.loads} modules before dispatch validation`);
});
