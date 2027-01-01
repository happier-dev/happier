import { mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { Script } from 'node:vm';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { withTempDir } from '@/testkit/fs/tempDir';

const { loggerDebug, loggerWarn } = vi.hoisted(() => ({
  loggerDebug: vi.fn(),
  loggerWarn: vi.fn(),
}));

vi.mock('@/ui/logger', () => ({
  logger: {
    debug: loggerDebug,
    warn: loggerWarn,
  },
}));

import { logAutomationWarn } from './automationTelemetry';

describe('automation telemetry', () => {
  beforeEach(() => {
    loggerWarn.mockReset();
  });

  it('keeps raw Run failure detail out of telemetry', () => {
    const privateDetail = 'The worker failed while reading /private/customer-project.';

    logAutomationWarn('Automation Run failed before settlement', new Error(privateDetail), {
      automationId: 'automation-1',
      runId: 'run-1',
      errorCode: 'worker_crashed',
    });

    expect(loggerWarn).toHaveBeenCalledWith(
      '[DAEMON AUTOMATION] Automation Run failed before settlement',
      expect.objectContaining({
        automationId: 'automation-1',
        runId: 'run-1',
        errorCode: 'worker_crashed',
        error: 'redacted',
      }),
    );
    expect(JSON.stringify(loggerWarn.mock.calls)).not.toContain(privateDetail);
  });

  it('preserves typed failure identity and code locations without error content', () => {
    const privateDetail = 'Private prompt\nat injected (/private/apps/cli/src/customer-project.ts:12:4)';
    const error = Object.assign(new TypeError(privateDetail), { code: 'ERR_WORKFLOW_STORAGE' });
    error.stack = `TypeError: ${privateDetail}\n    at execute (/home/user/happier/apps/cli/src/daemon/workflows/production.ts:1280:9)\n    at async tick (/home/user/happier/apps/cli/src/daemon/automation/automationWorker.ts:475:7)`;

    logAutomationWarn('Run execution failed', error, { operation: 'execute', runId: 'run-1' });

    expect(loggerWarn).toHaveBeenCalledWith('[DAEMON AUTOMATION] Run execution failed', {
      operation: 'execute', runId: 'run-1', error: 'redacted', errorOperation: 'Run execution failed',
      errorName: 'TypeError', errorCode: 'ERR_WORKFLOW_STORAGE',
      errorStack: [
        'apps/cli/src/daemon/workflows/production.ts:1280:9',
        'apps/cli/src/daemon/automation/automationWorker.ts:475:7',
      ],
    });
    expect(JSON.stringify(loggerWarn.mock.calls)).not.toContain(privateDetail);
    expect(JSON.stringify(loggerWarn.mock.calls)).not.toContain('/home/user');
    expect(JSON.stringify(loggerWarn.mock.calls)).not.toContain('customer-project');
  });

  it.each([
    { suffix: '', sourceLocation: 'apps/cli/src/workflow-fixture.mjs:1' },
    { suffix: '?fixture=/apps/cli/src/privateFixtureQuery.mjs', sourceLocation: undefined },
  ])('keeps safe native module-link locations with URL suffix "$suffix"', async ({ suffix, sourceLocation }) => {
    await withTempDir('automation-telemetry-', async (root) => {
      const folder = join(root, 'apps', 'cli', 'src');
      mkdirSync(folder, { recursive: true });
      writeFileSync(join(folder, 'workflow-fixture.mjs'), "import { privateFixtureExport } from './dependency.mjs';\n");
      writeFileSync(join(folder, 'dependency.mjs'), 'export const present = 1;');
      // Load outside Vitest so Node produces the same stack as daemon module linkage.
      const loader = join(folder, 'load.cjs');
      writeFileSync(loader, 'module.exports = (specifier) => import(specifier);');
      const nativeImport: (specifier: string) => Promise<unknown> = createRequire(import.meta.url)(loader);
      await nativeImport(`./workflow-fixture.mjs${suffix}`).catch((error: unknown) => logAutomationWarn('Run execution failed', error));

      const diagnostic = loggerWarn.mock.calls[0]?.[1];
      expect(diagnostic).toMatchObject({ errorName: 'SyntaxError', error: 'redacted' });
      const frameIndex = sourceLocation === undefined ? 0 : 1;
      if (sourceLocation !== undefined) expect(diagnostic?.errorStack?.[0]).toBe(sourceLocation);
      expect(diagnostic?.errorStack?.[frameIndex]).toMatch(/^node:internal\/modules\/esm\/module_job:\d+:\d+$/);
      expect(JSON.stringify(diagnostic)).not.toMatch(/privateFixtureExport|privateFixtureQuery|does not provide an export/);
    });
  });

  it('keeps the native script syntax location when the prelude ends with a blank line', () => {
    try {
      new Script('const privateFixtureSource = ;', {
        filename: 'C:\\Users\\alice\\happier\\apps\\cli\\src\\workflow-fixture.ts',
      });
    } catch (error) {
      logAutomationWarn('Run execution failed', error);
    }

    const diagnostic = loggerWarn.mock.calls[0]?.[1];
    expect(diagnostic).toMatchObject({ errorName: 'SyntaxError', error: 'redacted' });
    expect(diagnostic?.errorStack?.[0]).toBe('apps/cli/src/workflow-fixture.ts:1');
    expect(diagnostic?.errorStack?.[1]).toMatch(/^node:vm:\d+:\d+$/);
    expect(JSON.stringify(diagnostic)).not.toMatch(/privateFixtureSource|Unexpected token|alice/);
  });

  it('keeps bundled and Windows code locations while dropping private stack paths', () => {
    const error = Object.assign(new Error('private server response'), { code: 'ECONNABORTED' });
    error.stack = `${error.name}: ${error.message}\n    at refresh (file:///private/snapshot/package-dist/daemon-833jhsNv.mjs:4831:7)\n    at tick (C:\\Users\\alice\\happier\\apps\\cli\\src\\daemon\\automation\\automationWorker.ts:333:9)\n    at process.processTicksAndRejections (node:internal/process/task_queues:104:5)\n    at customer (/private/customer/code.js:2:1)`;
    logAutomationWarn('Failed to refresh automation assignments', error);
    expect(loggerWarn.mock.calls[0]?.[1]).toMatchObject({ errorName: 'Error', errorCode: 'ECONNABORTED',
      errorStack: ['package-dist/daemon-833jhsNv.mjs:4831:7',
        'apps/cli/src/daemon/automation/automationWorker.ts:333:9', 'node:internal/process/task_queues:104:5'] });
    expect(JSON.stringify(loggerWarn.mock.calls)).not.toMatch(/private|alice|customer/);
  });
});
