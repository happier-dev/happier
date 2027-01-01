import { appendHeartbeatDiagnostic } from './heartbeatDiagnostic.mjs';

export default class VitestHeartbeatReporter {
  onInit(ctx) {
    this.logger = ctx.logger;
    this.context = ctx;
  }

  onTestModuleEnd(testModule) {
    const report = (name, errors) => {
      if (!errors?.length) return;
      this.logger.error(`\n[${testModule.relativeModuleId}] ${name}`);
      for (const error of errors) {
        this.logger.printError(error, { project: testModule.project });
      }
    };
    report('module', testModule.errors());
    for (const suite of testModule.children.allSuites()) {
      report(suite.fullName, suite.errors());
    }
    for (const testCase of testModule.children.allTests('failed')) {
      report(testCase.fullName, testCase.result().errors);
    }
  }

  async onTestModuleStart(testModule) {
    const diagnosticPath = process.env.HAPPIER_CI_DIAGNOSTIC_PATH;
    if (!diagnosticPath) return;
    await appendHeartbeatDiagnostic(diagnosticPath, {
      event: 'module-start',
      moduleId: testModule.moduleId,
    });
  }

  async onTestCaseReady(testCase) {
    const diagnosticPath = process.env.HAPPIER_CI_DIAGNOSTIC_PATH;
    if (!diagnosticPath) return;
    await appendHeartbeatDiagnostic(diagnosticPath, {
      event: 'test-case-ready',
      moduleId: testCase.module.moduleId,
      testName: testCase.fullName,
    });
  }

  async onTestCaseResult(testCase) {
    const diagnosticPath = process.env.HAPPIER_CI_DIAGNOSTIC_PATH;
    if (!diagnosticPath) return;
    const result = testCase.result();
    await appendHeartbeatDiagnostic(diagnosticPath, {
      event: 'test-case-result',
      moduleId: testCase.module.moduleId,
      testName: testCase.fullName,
      state: result.state,
    });
  }

  async onTestRunEnd(testModules) {
    const counts = { passed: 0, expectedFailures: 0, skipped: 0, failed: 0, pending: 0 };
    const unproven = [];
    const testNamePattern = this.context.getGlobalTestNamePattern();
    for (const testModule of testModules) {
      for (const testCase of testModule.children.allTests()) {
        const { state } = testCase.result();
        const verdict = state === 'passed' && testCase.options.fails ? 'expectedFailures' : state;
        counts[verdict] += 1;
        // Vitest reports name-filtered cases as skipped, including in focused reruns.
        if (verdict === 'skipped' && testNamePattern && !testCase.fullName.match(testNamePattern)) {
          continue;
        }
        if (testCase.tags.includes('decisive') && verdict !== 'passed' && verdict !== 'failed') {
          unproven.push(`${testModule.moduleId} > ${testCase.fullName} (${verdict === 'expectedFailures' ? 'expected failure' : verdict})`);
        }
      }
    }
    const diagnosticPath = process.env.HAPPIER_CI_DIAGNOSTIC_PATH;
    if (diagnosticPath) {
      await appendHeartbeatDiagnostic(diagnosticPath, { event: 'test-run-verdict', ...counts, unproven });
    }
    if (unproven.length > 0) {
      process.stderr.write(`Decisive Vitest scenarios without passing assertions:\n${unproven.join('\n')}\n`);
      process.exitCode = 1;
    }
  }
}
