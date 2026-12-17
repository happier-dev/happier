import { realpath, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

// Vitest's JSON reporter omits errors outside test cases, including globalSetup.
// Retain the execution facts the exact runner needs. Vitest's human reporter
// already prints the underlying diagnostics.
export default class ExactVitestReporter {
  async onInit(context) {
    const projects = context.projects.filter(project => !project.config.runner && !project.config.browser.enabled);
    if (!projects.length) return;
    const require = createRequire(await realpath(process.argv[1]));
    const manifest = require.resolve('vitest/package.json');
    if (require(manifest).version !== '5.1.2') return;
    process.env.HAPPIER_EXACT_VITEST_MANIFEST = pathToFileURL(manifest).href;
    const preload = '--import=' + new URL('./exactVitestTestBody.mjs', import.meta.url).href;
    for (const project of projects) project.config.execArgv = [...(project.config.execArgv ?? []), preload];
  }

  async onTestRunEnd(modules, unhandledErrors, reason) {
    let suiteFailure = false;
    const testResults = modules.map(file => {
      suiteFailure ||= file.errors().length > 0
        || Array.from(file.children.allSuites()).some(suite => suite.errors().length > 0);
      let passed = 0, failed = 0, assertionFailures = 0, executed = 0;
      for (const test of file.children.allTests()) {
        const result = test.result();
        if (result.state === 'passed') {
          passed++;
          executed++;
        }
        if (result.state === 'failed') {
          failed++;
          const execution = test.meta().happierExactExecution;
          if (execution && !execution.entered) suiteFailure = true;
          else {
            executed++;
            if (result.errors.length > 0
              && execution?.callbackErrors === result.errors.length
              && result.errors.every(error => error.name === 'AssertionError' || error.code === 'ERR_ASSERTION')) {
              assertionFailures++;
            }
          }
        }
      }
      return { name: file.moduleId, passed, failed, assertionFailures, executed };
    });
    const executed = testResults.some(file => file.passed || file.failed);
    await writeFile(process.env.HAPPIER_EXACT_VITEST_REPORT, JSON.stringify({
      testResults,
      setupFailure: suiteFailure || (!executed && unhandledErrors.length > 0),
      otherFailure: executed && unhandledErrors.length > 0,
      interrupted: reason === 'interrupted',
    }));
  }
}
