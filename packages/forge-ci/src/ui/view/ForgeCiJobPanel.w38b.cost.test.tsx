// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { defineUiSurface } from '@happier-dev/plugin-ui';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';
import {
  createPluginUiTestkit,
  createSurfaceContextFixture,
  type PluginUiTestkit,
} from '@happier-dev/plugin-sdk/testing';
import type { JsonValue, PluginContributionRef } from '@happier-dev/plugin-sdk';
import {
  ForgeCiActionInputSchemasV1,
  type ForgeCiJobV1,
  type ForgeCiOperationIdV1,
} from '@happier-dev/triage-protocol/ci/v1';
import { createForgeCiConformanceVectorsV1 } from '@happier-dev/triage-protocol/ci/testing/v1';
import { createForgeCiAdapterV1 } from '../../runtime/adapter.js';
import type { ForgeCiLogLineV1 } from '../../runtime/logs/index.js';
import { createForgeCiReadsV1 } from '../../runtime/reads.js';
import { createForgeCiMountedViewV1 } from '../mountedCiIntent.js';
import type { ForgeCiBindingV1 } from './binding.js';
import { ForgeCiJobPanel } from './ForgeCiJobPanel.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const mounted: PluginUiTestkit[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  await act(async () => {
    for (const fixture of mounted.splice(0)) await fixture.dispose();
  });
});

function createCiFixture(options: Readonly<{ logRaw: string; job: ForgeCiJobV1 }>): ForgeCiBindingV1 {
  const native = createForgeCiConformanceVectorsV1().github;
  const run = native.run;
  const actionRefs = Object.fromEntries(
    Object.keys(ForgeCiActionInputSchemasV1).map((key) => [
      key,
      { pluginId: 'fixture.forge', localId: key.toLowerCase() },
    ]),
  ) as Record<ForgeCiOperationIdV1, PluginContributionRef>;
  const operationOf = (action: PluginContributionRef) =>
    (Object.keys(actionRefs) as ForgeCiOperationIdV1[]).find((key) => actionRefs[key].localId === action.localId)!;
  const invoke = async (action: PluginContributionRef, _input: JsonValue) => {
    const operation = operationOf(action);
    if (operation === 'readJob') return { kind: 'value', value: options.job };
    if (operation === 'readJobLog') {
      return {
        kind: 'value',
        value: {
          kind: 'available',
          job: options.job.ref,
          logId: 'log-w38b',
          startLine: 1,
          startByte: 0,
          complete: true,
          continuation: null,
          text: options.logRaw,
        },
      };
    }
    if (operation === 'readRun') return { kind: 'value', value: run };
    return {
      kind: 'value',
      value: {
        rows: operation === 'listJobs' ? [options.job] : [],
        omittedRowCount: 0,
        projectionTruncated: false,
        continuation: null,
        incomplete: null,
      },
    };
  };
  const adapter = createForgeCiAdapterV1({
    actionRefs,
    invoke: invoke as Parameters<typeof createForgeCiAdapterV1>[0]['invoke'],
  });
  return {
    reads: createForgeCiReadsV1({ adapter, scopeKey: 'account/credential/origin' }),
    adapter,
    actionRefs,
    account: null,
    about: { forgeName: 'GitHub', accountLabel: 'tester', machineLabel: null },
  };
}

describe('ForgeCiJobPanel cost contract (W38-B)', () => {
  it('flattens grouped CI logs in O(L) instead of O(G*L) and resolves per-line links in O(1) instead of O(L^2)', async () => {
    const native = createForgeCiConformanceVectorsV1().github;
    const baseStep = native.job.steps.kind === 'available' ? native.job.steps.values[0]! : undefined;
    if (!baseStep) throw new Error('Expected conformance vector step');
    const failedStep = {
      ...baseStep,
      id: 'step-fail',
      number: 1,
      name: 'Run test suite',
      state: {
        phase: 'completed' as const,
        outcome: 'failure' as const,
        nativeLabel: 'failure',
        outcomeBucket: 'failed' as const,
      },
      startedAtMs: Date.parse('2026-01-01T00:00:00.000Z'),
      completedAtMs: Date.parse('2026-01-01T00:30:00.000Z'),
    };
    const job: ForgeCiJobV1 = {
      ...native.job,
      webUrl: 'https://github.com/org/repo/actions/runs/1/job/1',
      state: failedStep.state,
      steps: { kind: 'available', values: [failedStep] },
    };

    const groupCount = 60;
    const linesPerGroup = 4;
    const ungroupedLines = 160;
    const rawLines: string[] = [];
    let sec = 1;
    const ts = () => {
      const m = Math.floor(sec / 60);
      const s = sec % 60;
      sec += 1;
      return `2026-01-01T00:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.000Z`;
    };
    for (let i = 0; i < 8; i += 1) {
      rawLines.push(`${ts()} visible-line-${i}`);
    }
    for (let g = 0; g < groupCount; g += 1) {
      rawLines.push(`${ts()} ##[group]Group ${g}`);
      for (let k = 0; k < linesPerGroup; k += 1) {
        rawLines.push(`${ts()} group-${g}-line-${k}`);
      }
      rawLines.push(`${ts()} ##[endgroup]`);
    }
    for (let i = 8; i < ungroupedLines; i += 1) {
      rawLines.push(`${ts()} visible-line-${i}`);
    }

    const ci = createCiFixture({ logRaw: rawLines.join('\n'), job });
    const view = createForgeCiMountedViewV1({ mountId: 'w38b-cost-panel', phone: false });
    await view.invoke({ mountId: view.mountId, operation: { kind: 'selectAttempt', selection: job.ref.selection } });
    await view.invoke({ mountId: view.mountId, operation: { kind: 'selectJob', job: job.ref } });

    let largeFilterIterations = 0;
    let largeIndexOfCalls = 0;
    const origFilter = Array.prototype.filter;
    const origIndexOf = Array.prototype.indexOf;

    const isLogLineArray = (arr: unknown): arr is readonly ForgeCiLogLineV1[] =>
      Array.isArray(arr) &&
      arr.length >= 200 &&
      typeof (arr[0] as { plainText?: unknown } | undefined)?.plainText === 'string';

    vi.spyOn(Array.prototype, 'filter').mockImplementation(function (this: unknown[], predicate: any, thisArg?: any) {
      if (isLogLineArray(this)) {
        largeFilterIterations += this.length;
      }
      return origFilter.call(this, predicate, thisArg);
    });
    vi.spyOn(Array.prototype, 'indexOf').mockImplementation(function (
      this: unknown[],
      searchElement: any,
      fromIndex?: number,
    ) {
      if (isLogLineArray(this)) {
        largeIndexOfCalls += 1;
      }
      return origIndexOf.call(this, searchElement, fromIndex);
    });

    try {
      await act(async () => {
        const fixture = await createPluginUiTestkit({
          identity: { instanceId: 'w38b-ci-job-panel', mountNonce: 'w38b-ci-job-panel-mount' },
          authorPlugin: { id: 'fixture.forge', version: '0.0.0' },
          surface: defineUiSurface(() => (
            <ForgeCiJobPanel
              ci={ci}
              job={job.ref}
              view={view}
              surfaceId="w38b-ci-job-panel"
              annotationsExpanded={false}
            />
          )),
          surfaceContext: createSurfaceContextFixture(),
          adapter: createPluginUiRnwSemanticSurfaceAdapter(),
        });
        mounted.push(fixture);
      });

      await act(async () => { await new Promise((r) => setTimeout(r, 150)); });
      expect(document.body.textContent).toContain('visible-line-0');

      // O(G*L) on HEAD: largeFilterIterations >= 24,000; O(L) after fix: <= 1,200.
      expect(largeFilterIterations).toBeLessThanOrEqual(1_200);
      // O(L^2) on HEAD: largeIndexOfCalls >= 160; O(1) after fix: 0.
      expect(largeIndexOfCalls).toBe(0);
    } finally {
      await act(async () => {
        view.dispose();
        ci.reads.retire();
      });
    }
  });
});
