import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi, onTestFinished } from 'vitest';
import {
  ScmComparisonSchema,
  ScmDiffSummaryGenerateSuccessSchema,
  ScmDiffSummaryMetadataSchema,
} from '@happier-dev/protocol/scm/diffSummary';

import {
  advanceDiffSummaryAnalysis,
  planDiffSummaryAnalysis,
} from '@/agent/runtime/bridges/executionRun/kinds/scmDiffSummary/advanceDiffSummaryAnalysis';
import { createScmDiffSummaryResultStore } from './resultStore';

function buildLargeComparison(hunkCount: number) {
  const diffLines: string[] = ['diff --git a/src/big.ts b/src/big.ts', '--- a/src/big.ts', '+++ b/src/big.ts'];
  const occurrences = [];
  for (let i = 0; i < hunkCount; i += 1) {
    const lineNo = i * 5 + 1;
    diffLines.push(`@@ -${lineNo},1 +${lineNo},1 @@`, `-const v${i} = ${i};`, `+const v${i} = ${i + 1}; // payload-${'x'.repeat(80)}`);
    occurrences.push({
      id: `change-${i}`,
      alias: `c${i + 1}`,
      path: 'src/big.ts',
      before: { startLine: lineNo, lineCount: 1 },
      after: { startLine: lineNo, lineCount: 1 },
      position: i,
    });
  }
  return ScmComparisonSchema.parse({
    id: 'comparison-perf',
    source: { kind: 'workingTree' },
    repository: { rootPath: '/repo' },
    endpoints: {},
    inventory: {
      state: 'complete',
      reasons: [],
      files: [{
        path: 'src/big.ts',
        changeKind: 'modified',
        binary: false,
        generated: false,
        lockfile: false,
        evidence: { state: 'available', unifiedDiff: diffLines.join('\n') },
        occurrences,
      }],
    },
  });
}

describe('scmDiffSummary hot-path cost contracts', () => {
  it('planDiffSummaryAnalysis measures UTF-8 byte length without TextEncoder allocations', () => {
    const comparison = buildLargeComparison(32);
    const metadata = ScmDiffSummaryMetadataSchema.parse({ source: comparison.source, sourceKey: comparison.id });
    const encodeSpy = vi.spyOn(TextEncoder.prototype, 'encode');
    try {
      const planned = planDiffSummaryAnalysis({
        comparison,
        metadata,
        outputs: ['summary'],
        prompt: 'x'.repeat(25_000),
        contextWindowTokens: 6_000,
      });

      expect(planned).not.toBeNull();
      expect(planned!.state.totalParts).toBeGreaterThan(1);
      expect(encodeSpy).not.toHaveBeenCalled();
    } finally {
      encodeSpy.mockRestore();
    }
  });

  it('advanceDiffSummaryAnalysis combine() avoids O(S^2) changeRef rescans across many parts', () => {
    const partCount = 60;
    const stopsPerPart = 4;
    const totalRefs = partCount * stopsPerPart;
    const comparison = buildLargeComparison(totalRefs);
    const metadata = ScmDiffSummaryMetadataSchema.parse({ source: comparison.source, sourceKey: comparison.id });

    let includesCount = 0;
    const origIncludes = Array.prototype.includes;
    const includesSpy = vi.spyOn(Array.prototype, 'includes').mockImplementation(function (this: unknown[], ...args) {
      if (typeof args[0] === 'string' && args[0].startsWith('change-')) {
        includesCount += 1;
      }
      return origIncludes.apply(this, args as [unknown, number?]);
    });

    try {
      const parts = Array.from({ length: partCount - 1 }, (_, p) => ({
        walkthrough: {
          title: 'Perf walkthrough',
          intro: `Part ${p}`,
          stops: Array.from({ length: stopsPerPart }, (__, s) => {
            const idx = p * stopsPerPart + s;
            return {
              id: `stop-${idx}`,
              title: `Stop ${idx}`,
              explanationMarkdown: `Explains change-${idx}`,
              changeRefs: [`change-${idx}`],
            };
          }),
          otherChangeRefs: [],
        },
        commitPlan: {
          groups: Array.from({ length: stopsPerPart }, (__, s) => {
            const idx = p * stopsPerPart + s;
            return {
              id: `group-${idx}`,
              message: `chore: change ${idx}`,
              rationale: `Rationale ${idx}`,
              changeRefs: [`change-${idx}`],
            };
          }),
          leftOutChangeRefs: [],
        },
      }));

      const lastStart = (partCount - 1) * stopsPerPart;
      const lastRefs = Array.from({ length: stopsPerPart }, (__, s) => `change-${lastStart + s}`);
      const lastOutput = {
        walkthrough: {
          title: 'Perf walkthrough',
          intro: 'Final part',
          stops: Array.from({ length: stopsPerPart }, (__, s) => ({
            id: `stop-${lastStart + s}`,
            title: `Stop ${lastStart + s}`,
            explanationMarkdown: `Explains c${lastStart + s + 1}`,
            changeRefs: [`c${lastStart + s + 1}`],
          })),
          otherChangeRefs: [],
        },
        commitPlan: {
          groups: Array.from({ length: stopsPerPart }, (__, s) => ({
            id: `group-${lastStart + s}`,
            message: `chore: change ${lastStart + s}`,
            rationale: `Rationale ${lastStart + s}`,
            changeRefs: [`c${lastStart + s + 1}`],
          })),
          leftOutChangeRefs: [],
        },
      };

      const advanced = advanceDiffSummaryAnalysis({
        start: {
          sessionId: null,
          runId: 'run-perf',
          callId: 'call-perf',
          sidechainId: 'sidechain-perf',
          intent: 'scm_diff_summary',
          backendId: 'codex',
          backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
          instructions: 'Summarize',
          permissionMode: 'read_only',
          retentionPolicy: 'resumable',
          runClass: 'bounded',
          ioMode: 'request_response',
          startedAtMs: 1,
          intentInput: {
            comparison,
            metadata,
            outputs: ['walkthrough', 'commitPlan'],
            scmAnalysis: {
              phase: 'evidence',
              current: lastRefs,
              pending: [],
              parts,
              supplied: Array.from({ length: lastStart }, (_, i) => `change-${i}`),
              analysed: Array.from({ length: lastStart }, (_, i) => `change-${i}`),
              failures: [],
              failedRefs: [],
              completed: partCount - 1,
              totalParts: partCount,
            },
          },
        },
        turnId: 'turn-1',
        rawText: JSON.stringify(lastOutput),
        finishedAtMs: 2,
      });

      expect(advanced).not.toBeNull();
      // O(S^2) runs ~57,000+ Array.includes('change-*') calls across 240 stops + 240 groups;
      // O(S) indexed lookup should keep change-ref Array.includes calls near zero.
      expect(includesCount).toBeLessThan(1_000);
    } finally {
      includesSpy.mockRestore();
    }
  });

  it('resultStore.publishProgress avoids O(N^2) JSON.stringify stop comparisons on large walkthroughs', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'happier-scm-resultstore-perf-'));
    onTestFinished(async () => {
      await rm(dir, { recursive: true, force: true });
    });

    const stopCount = 120;
    const comparison = buildLargeComparison(stopCount);
    const stops = Array.from({ length: stopCount }, (_, i) => ({
      id: `stop-${i}`,
      title: `Stop ${i}`,
      explanationMarkdown: `Explanation for stop ${i}`,
      changeRefs: [`change-${i}`],
    }));

    const baseOutput = ScmDiffSummaryGenerateSuccessSchema.parse({
      success: true,
      sourceKey: comparison.id,
      comparison,
      metadata: { source: comparison.source, sourceKey: comparison.id },
      requestedOutputs: ['walkthrough'],
      outputs: {
        walkthrough: {
          state: 'complete',
          value: { title: 'Large Walkthrough', intro: 'Intro', stops, otherChangeRefs: [] },
        },
      },
      analysis: {
        suppliedChangeRefs: stops.map((s) => s.changeRefs[0]!),
        analysedChangeRefs: stops.map((s) => s.changeRefs[0]!),
        remainingChangeRefs: [],
      },
    });

    const store = createScmDiffSummaryResultStore({ directory: dir });
    const created = await store.create({ cwd: '/repo', sessionId: 'session-1', output: baseOutput });

    // Edit just one stop and publish progress.
    const nextStops = stops.map((stop, index) => (
      index === 60 ? { ...stop, title: 'Updated Stop 60' } : stop
    ));
    const nextOutput = {
      ...baseOutput,
      outputs: {
        walkthrough: {
          state: 'complete' as const,
          value: { title: 'Large Walkthrough', intro: 'Intro', stops: nextStops, otherChangeRefs: [] },
        },
      },
    };

    const stringifySpy = vi.spyOn(JSON, 'stringify');
    try {
      const res = await store.publishProgress({
        cwd: '/repo',
        sessionId: 'session-1',
        resultId: created.resultId,
        expectedRevision: created.revision,
        output: nextOutput,
      });

      expect(res.success).toBe(true);
      if (!res.success) return;
      expect(res.result.updateNotice?.affectedStopIds).toEqual(['stop-60']);
      expect(res.result.walkthroughProvenance?.stops[60]?.changedAtRevision).toBe(created.revision + 1);
      // O(N^2) in publishProgress + updated runs > 14,000 JSON.stringify calls for 120 stops.
      // O(N) indexed comparison stays well under 1,000 calls.
      expect(stringifySpy.mock.calls.length).toBeLessThan(1_000);
    } finally {
      stringifySpy.mockRestore();
    }
  });
});
