import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { test } from 'node:test';

test('the e2e heartbeat owner drops passing run logs and retains failed run logs', t => {
  const parent = mkdtempSync(join(tmpdir(), 'happier-e2e-log-retention-'));
  t.after(() => rmSync(parent, { recursive: true, force: true }));
  const externalTools = mkdtempSync(join(tmpdir(), 'happier-e2e-external-tools-'));
  t.after(() => rmSync(externalTools, { recursive: true, force: true }));
  writeFileSync(join(parent, 'other-run.log'), 'keep');
  const expired = join(parent, 'expired-run');
  mkdirSync(expired);
  writeFileSync(join(expired, 'failure.log'), 'old output');
  const old = new Date(Date.now() - 49 * 60 * 60 * 1000);
  utimesSync(join(expired, 'failure.log'), old, old);
  utimesSync(expired, old, old);
  const evidenceDir = join(parent, 'evidence');
  mkdirSync(evidenceDir);
  for (const { label, code, configured, retained, toolsRoot } of [
    { label: 'default-pass', code: 0, retained: false },
    { label: 'default-fail', code: 1, retained: true },
    { label: 'evidence-pass', code: 0, configured: evidenceDir, retained: true },
    { label: 'empty-explicit-pass', code: 0, configured: '' },
    { label: 'external-tools-fail', code: 1, toolsRoot: externalTools, retained: true },
  ]) {
    const capture = join(parent, label);
    const command = `
      (async () => {
      const { writeFileSync } = require('node:fs');
      const { join } = require('node:path');
      const owned = process.env.HAPPIER_E2E_OWNED_RUN_LOGS_DIR;
      const root = process.env.HAPPIER_E2E_LOGS_DIR || owned;
      writeFileSync(process.argv[1], JSON.stringify({ root, owned, configured: process.env.HAPPIER_E2E_LOGS_DIR }));
      if (root) writeFileSync(join(root, 'test.log'), 'test output');
      const { resolveManagedToolsRoot } = await import(${JSON.stringify(new URL('../../cli-common/src/agents/managedToolsRoot.ts', import.meta.url).href)});
      const tools = resolveManagedToolsRoot({ ...process.env, HAPPIER_HOME_DIR: join(root || process.argv[1], 'cli-home') });
      require('node:fs').mkdirSync(join(tools, 'js-runtime', 'node_modules'), { recursive: true });
      writeFileSync(join(tools, 'js-runtime', 'node_modules', 'fixture.js'), 'runtime dependency');
      writeFileSync(process.argv[1] + '.tools', tools);
      process.exit(Number(process.argv[2]));
      })().catch(error => { console.error(error); process.exit(1); });
    `;
    const wrapper = `
      import { runHeartbeatWrappedCommand } from ${JSON.stringify(new URL('./runPlaywrightWithHeartbeat.shared.mjs', import.meta.url).href)};
      await runHeartbeatWrappedCommand({
        toolName: 'vitest', command: process.execPath,
        args: ['--conditions=happier-source', '--import', ${JSON.stringify(new URL('../../cli-common/registerSourceRuntime.mjs', import.meta.url).href)},
          '-e', ${JSON.stringify(command)}, ${JSON.stringify(capture)}, ${code}],
        runLogBaseDir: ${JSON.stringify(parent)}, spawnOptions: { stdio: 'inherit', env: process.env },
        resolveExitCode: result => result.code,
      });
    `;
    const env = { ...process.env };
    if (configured !== undefined) env.HAPPIER_E2E_LOGS_DIR = configured;
    else delete env.HAPPIER_E2E_LOGS_DIR;
    delete env.HAPPIER_MANAGED_TOOLS_ROOT;
    if (toolsRoot) env.HAPPIER_MANAGED_TOOLS_ROOT = toolsRoot;
    const result = spawnSync(process.execPath, ['--input-type=module', '-e', wrapper], {
      encoding: 'utf8', env,
    });
    assert.equal(result.status, code, result.stderr);
    const { root: runDir, owned, configured: configuredInChild } = JSON.parse(readFileSync(capture, 'utf8'));
    assert.equal(configuredInChild, configured, 'only caller-set overrides reach setup cache readers');
    if (configured !== undefined) assert.equal(owned, undefined, 'caller-defined overrides never create an owned run');
    if (runDir) assert.equal(existsSync(join(runDir, 'test.log')), retained, label);
    if (configured) assert.equal(runDir, configured);
    const tools = readFileSync(capture + '.tools', 'utf8');
    assert.ok(relative(parent, tools).startsWith('..'), 'runtime dependencies live outside retained captures');
    if (toolsRoot) assert.equal(tools, toolsRoot, 'explicit external runtime roots remain caller-owned');
    assert.equal(existsSync(tools), Boolean(toolsRoot), 'the temporary-root owner cleans only run-owned tools');
  }
  assert.equal(existsSync(expired), false, 'expired failed runs are reclaimed after 48 hours');
  assert.equal(readFileSync(join(parent, 'other-run.log'), 'utf8'), 'keep');
});
