import { appendHeartbeatDiagnostic } from './heartbeatDiagnostic.mjs';

export default class VitestHeartbeatReporter {
  async onTestModuleStart(testModule) {
    // The core suites build CLI and server dependencies in global setup.
    // Only the directly admitted wrapper owns this handoff.
    if (process.env.HAPPIER_VITEST_YIELD_AFTER_SETUP) {
      delete process.env.HAPPIER_VITEST_YIELD_AFTER_SETUP;
      try {
        const { setCommitAdmissionDiskIdle } = await import('../../../apps/stack/scripts/utils/proc/admission_client.mjs');
        await setCommitAdmissionDiskIdle(process.env, true);
      } catch (error) {
        console.warn('Vitest could not yield its disk writer after setup:', error.message);
      }
    }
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
    for (const testModule of testModules) {
      for (const testCase of testModule.children.allTests()) {
        const { state } = testCase.result();
        const verdict = state === 'passed' && testCase.options.fails ? 'expectedFailures' : state;
        counts[verdict] += 1;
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
