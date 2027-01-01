// A Vitest reporter. The launcher adds it to every `vitest run`: Vitest itself ends green when it left out a file
// that was named, or when no test has the name asked for with -t.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

/** Whether no case of a file ran. A file that failed to load has no cases and counts as failed, not here. */
export const noneRan = states => !states.some(state => state === 'passed' || state === 'failed');

/** The setups named by a package's test script, in the order it runs them. */
export const testScriptSetups = script => [...(script ?? '').matchAll(/(?:-c|--config)[ =](\S+)/gu)]
  .map(([, setup]) => setup);

export const integrationSetups = packageJson => testScriptSetups(JSON.parse(packageJson).scripts?.['test:integration:local']);

/** What was asked for and did not run, one line each. */
export function notRun({ names, pattern, files, setups = () => [] }) {
  const lines = [];
  for (const name of names.filter(name => /\.(?:test|spec)\.[cm]?[jt]sx?(?::\d+)?$/u.test(name))) {
    const path = name.replace(/^(?:\.\/)+|:\d+$/gu, '');
    const found = files.filter(file => `/${file.path}`.endsWith(`/${path}`));
    const others = path.includes('.integration.') ? setups() : [];
    if (!found.length) lines.push(`${name}: this configuration leaves it out${others.length ? `; name another one: --config ${others.join(' or --config ')}` : ''}`);
    else if (!pattern && found.every(({ failed, states }) => !failed && noneRan(states))) lines.push(`${name}: every test in it is skipped`);
  }
  if (pattern && files.length && files.every(({ failed, states }) => !failed && noneRan(states))) lines.push(`no test has a name that matches -t ${pattern.source}`);
  return lines;
}

export default class NamedTests {
  async onInit(vitest) {
    this.vitest = vitest;
    // Naming a reporter on the command line turns the usual one off. This is the one Vitest would have taken.
    if (vitest.reporters.length > 1) return;
    // Its version is the tested project's, not that of the folder this file is in: another branch may use an older one.
    const project = createRequire(join(vitest.config.root, 'package.json'));
    const load = name => import(pathToFileURL(project.resolve(name)).href);
    const [{ configDefaults }, node] = await Promise.all([load('vitest/config'), load('vitest/node')]);
    // Vitest 3 keeps the reporters elsewhere and fills in the name of the usual one later.
    const { ReportersMap } = node.ReportersMap ? node : await load('vitest/reporters');
    const usual = (configDefaults.reporters.length ? configDefaults.reporters : ['default']).map(name => new ReportersMap[name]({}));
    vitest.reporters.push(...usual);
    await Promise.all(usual.map(reporter => reporter.onInit?.(vitest)));
  }

  onTestRunEnd(modules, _errors, reason) {
    const { config, filenamePattern } = this.vitest;
    // Whoever allows a run without tests, or runs one part of many, expects files that are left out.
    if (reason === 'interrupted' || config.passWithNoTests || config.shard) return;
    const lines = notRun({
      names: filenamePattern ?? [], pattern: config.testNamePattern,
      files: modules.map(module => ({ path: module.moduleId, failed: module.state() === 'failed', states: [...module.children.allTests()].map(test => test.result().state) })),
      setups: () => { try { return integrationSetups(readFileSync('package.json', 'utf8')); } catch { return []; } },
    });
    if (!lines.length) return;
    // At the very end, below the summary that says "passed".
    process.once('exit', () => {
      process.exitCode = process.exitCode || 1;
      for (const line of lines) process.stderr.write(`[hstack-exec] NOT RUN: ${line}\n`);
    });
  }
}
