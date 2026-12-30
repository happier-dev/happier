#!/usr/bin/env node
// Runs every integration suite that `test:integration:local` names, also after a red one, and says at the end which were red.
// On GitHub each App part runs its share of the first suite, by far the largest. The others run once, on the first part.
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { runManagedChildCommand } from '../../../scripts/testing/process/managedChildLifecycle.mjs';
import { resolveVitestNodeCommand } from '../../../scripts/testing/vitestNodeCommand.mjs';

export function planIntegrationSuites({ configs, scripts, part = 1, parts = 1 }) {
  const suites = [
    ...configs.map(name => ({ name, kind: 'config', args: ['run', '--config', name] })),
    ...scripts.map(name => ({ name, kind: 'script', args: ['run', name] })),
  ];
  if (parts === 1) return suites;
  const [first, ...others] = suites;
  return [{ ...first, args: [...first.args, `--shard=${part}/${parts}`] }, ...(part === 1 ? others : [])];
}

/** Runs them one after the other. A suite that could not start counts as red. */
export async function runSuites(suites, run) {
  const red = [];
  for (const suite of suites) {
    let result;
    try { result = await run(suite); } catch (error) { result = { code: 1, reason: error.message }; }
    if (result.code !== 0) red.push(`${suite.name} (${result.reason ?? result.signal ?? `exit ${result.code}`})`);
  }
  return red;
}

async function main() {
  const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const { values } = parseArgs({ options: { config: { type: 'string', multiple: true, default: [] }, script: { type: 'string', multiple: true, default: [] } } });
  const suites = planIntegrationSuites({
    configs: values.config, scripts: values.script,
    part: Number(process.env.HAPPIER_UI_VITEST_PART || 1), parts: Number(process.env.HAPPIER_UI_VITEST_PARTS || 1),
  });
  const vitest = resolveVitestNodeCommand(packageRoot);
  const red = await runSuites(suites, ({ name, kind, args }) => {
    console.log(`[ui-integration] ${name}`);
    return runManagedChildCommand({
      ...(kind === 'config' ? { command: vitest.command, args: [...vitest.argsPrefix, ...args] } : { command: 'pnpm', args }),
      spawnOptions: { cwd: packageRoot, stdio: 'inherit', env: process.env },
    });
  });
  console.log(`[ui-integration] ${suites.length} suites ran, ${red.length} red${red.length ? `: ${red.join(', ')}` : ''}`);
  process.exitCode = red.length ? 1 : 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
