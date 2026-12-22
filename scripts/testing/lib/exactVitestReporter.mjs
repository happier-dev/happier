import { realpath, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { relative } from 'node:path';
import { pathToFileURL } from 'node:url';
import { writeJsonAtomic } from '../../../apps/stack/scripts/utils/fs/json.mjs';
import { exactMonotonicMs } from './exactTreeTelemetry.mjs';
import { exactTestFailureKey } from './exactTreeVerdict.mjs';

// Vitest's JSON reporter omits errors outside test cases, including globalSetup.
// Retain the execution facts the exact runner needs. Vitest's human reporter
// already prints the underlying diagnostics.
export default class ExactVitestReporter {
  runnerStartedTick;

  async onInit(context) {
    if (process.env.HAPPIER_EXACT_VITEST_OBSERVE_START === '1') {
      delete process.env.HAPPIER_EXACT_VITEST_OBSERVE_START;
      this.runnerStartedTick = exactMonotonicMs();
      await writeJsonAtomic(process.env.HAPPIER_EXACT_VITEST_REPORT, {
        runnerStartedTick: this.runnerStartedTick,
      }).catch(() => {});
    }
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
    const identifyFailures = process.env.HAPPIER_EXACT_VITEST_IDENTIFY_FAILURES === '1';
    const { phase, cwd, errors: expectedErrors = [] } = JSON.parse(process.env.HAPPIER_EXACT_VITEST_EXPECTED_ERRORS ?? '{}');
    const testResults = modules.map(file => {
      suiteFailure ||= file.errors().length > 0
        || Array.from(file.children.allSuites()).some(suite => suite.errors().length > 0);
      let passed = 0, failed = 0, assertionFailures = 0, executed = 0;
      const namedFailures = [];
      const fileName = cwd && relative(cwd, file.moduleId);
      const project = file.project.name ?? '';
      const declared = fileName && new Map(expectedErrors.filter(error => error.file === fileName && error.project === project)
        .map(error => [error.name, error.message]));
      const matchedDeclarations = [];
      const byName = identifyFailures || declared?.size ? Map.groupBy(file.children.allTests(), test => test.fullName) : undefined;
      for (const test of file.children.allTests()) {
        const result = test.result();
        const expectedMessage = declared?.size && byName.get(test.fullName).length === 1
          ? declared.get(test.fullName) : undefined;
        if (result.state === 'passed') {
          passed++;
          executed++;
          if (phase === 'GREEN' && expectedMessage !== undefined) {
            matchedDeclarations.push(exactTestFailureKey(fileName, project, test.fullName));
          }
        }
        if (result.state === 'failed') {
          failed++;
          const execution = test.meta().happierExactExecution;
          if (execution && !execution.entered) suiteFailure = true;
          else {
            executed++;
            const assertion = result.errors.length > 0 && execution?.callbackErrors === result.errors.length
              && result.errors.every(error => error.name === 'AssertionError' || error.code === 'ERR_ASSERTION');
            if (assertion) assertionFailures++;
            if (phase === 'RED' && expectedMessage !== undefined && !assertion && execution?.singleErrorThrown
              && execution.callbackErrors === 1 && result.errors.length === 1 && result.errors[0].message === expectedMessage) {
              matchedDeclarations.push(exactTestFailureKey(fileName, project, test.fullName));
            }
            // Vitest associates its own timeout and post-body teardown errors
            // with the executed case. They can match the base, but cannot prove RED.
            if (execution?.entered && result.errors.length && byName?.get(test.fullName).length === 1) {
              namedFailures.push({ name: test.fullName, assertion });
            }
          }
        }
      }
      return { name: file.moduleId, project, passed, failed, assertionFailures, executed, namedFailures,
        ...(matchedDeclarations.length ? { matchedDeclarations } : {}) };
    });
    const executed = testResults.some(file => file.passed || file.failed);
    await writeFile(process.env.HAPPIER_EXACT_VITEST_REPORT, JSON.stringify({
      runnerStartedTick: this.runnerStartedTick,
      testResults,
      setupFailure: suiteFailure || (!executed && unhandledErrors.length > 0),
      otherFailure: executed && unhandledErrors.length > 0,
      interrupted: reason === 'interrupted',
    }));
  }
}
