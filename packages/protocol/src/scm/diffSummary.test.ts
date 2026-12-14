import { describe, expect, it } from 'vitest';
import type { z } from 'zod/mini';
import * as diffSummary from './diffSummary.js';
import { ScmDiffSummaryResultSchema } from './diffSummaryResult.js';

describe('personal reviewed marks', () => {
  it('stores explicit exact occurrences and rejects aliases or another comparison', () => {
    const owner = diffSummary;
    const comparison: diffSummary.ScmComparison = {
      id: 'pair', source: { kind: 'workingTree' }, repository: { rootPath: '/repo' }, endpoints: { before: 'a', after: 'b' },
      inventory: { state: 'complete', reasons: [], files: [{ path: 'a.ts', changeKind: 'modified', binary: false,
        generated: false, lockfile: false, evidence: { state: 'available', unifiedDiff: 'patch' },
        occurrences: [0, 1].map(position => ({ id: `pair:${position}`, alias: `c${position}`, path: 'a.ts', position,
          before: { startLine: position, lineCount: 1 }, after: { startLine: position, lineCount: 1 } })) }] },
    };
    comparison.inventory.files[0]!.evidence = { state: 'available', unifiedDiff: '@@ -1 +1 @@\n-old\n+new\n@@ -5 +5 @@\n-before\n+after\n' };
    const first = owner.applyScmReviewedMarkIntent(comparison, null, ['pair:0'], true);
    expect(first).toMatchObject({ v: 1, scopeId: expect.any(String), reviewedChangeKeys: [expect.any(String)] });
    expect(() => owner.applyScmReviewedMarkIntent(comparison, null, ['c0'], true)).toThrow();
    expect(() => owner.applyScmReviewedMarkIntent(comparison, { ...first, scopeId: 'other' }, ['pair:0'], true)).toThrow();
    expect(owner.applyScmReviewedMarkIntent(comparison, owner.applyScmReviewedMarkIntent(comparison, null, ['pair:0', 'pair:1'], true), ['pair:0'], false))
      .toEqual(owner.applyScmReviewedMarkIntent(comparison, null, ['pair:1'], true));
  });
});

describe('comparison evidence and analysis contracts', () => {
  it('reads an exact retained comparison without guessing its source while fresh capture still requires one', () => {
    expect(diffSummary.ScmComparisonCaptureInputSchema.safeParse({ cwd: '/repo', comparisonId: 'a'.repeat(64) }).success).toBe(true);
    expect(diffSummary.ScmComparisonCaptureInputSchema.safeParse({ cwd: '/repo' }).success).toBe(false);
    expect(diffSummary.ScmComparisonCaptureInputSchema.safeParse({ cwd: '/repo', comparisonId: 'invalid' }).success).toBe(false);
  });
  it('keeps included and pending captures distinct while preserving the legacy whole-worktree identity', () => {
    const sources = ['included', 'pending', 'both'].map(area =>
      diffSummary.ScmComparisonSourceSchema.parse({ kind: 'workingTree', area }));
    const legacy = diffSummary.ScmComparisonSourceSchema.parse({ kind: 'workingTree' });
    const [included, pending, both] = sources;
    if (!included || !pending || !both) throw new Error('Missing working-tree selectors');
    const key = (source: diffSummary.ScmComparisonSource) => diffSummary.buildScmComparisonSourceKey({ cwd: '/repo', source });
    const identity = (source: diffSummary.ScmComparisonSource) => diffSummary.buildScmComparisonIdentity({
      source, repositoryRootPath: '/repo', beforeOid: 'before', afterOid: 'after', indexOid: 'index',
    });
    expect(new Set(sources.map(key)).size).toBe(3);
    expect(new Set(sources.map(identity)).size).toBe(3);
    expect(key(both)).toBe(key(legacy));
    expect(identity(both)).toBe(identity(legacy));
    expect(diffSummary.scmComparisonSourceMatches(included, pending)).toBe(false);
    expect(diffSummary.scmComparisonSourceMatches(legacy, pending)).toBe(false);
    expect(diffSummary.scmComparisonSourceMatches(both, legacy)).toBe(true);
  });
  it.each(['included', 'pending'] as const)('keeps a %s-only review capture out of whole-worktree commit proposals', area => {
    const source = diffSummary.ScmComparisonSourceSchema.parse({ kind: 'workingTree', area });
    const comparison: diffSummary.ScmComparison = { id: 'subset', source,
      repository: { rootPath: '/repo' }, endpoints: { before: 'before', after: 'after' },
      inventory: { state: 'complete', reasons: [], files: [] } };
    expect(diffSummary.ScmDiffSummaryGenerateInputSchema.safeParse({ cwd: '/repo', source, outputs: ['commitPlan'] }).success).toBe(false);
    expect(() => diffSummary.normalizeScmDiffSummaryModelOutput({ commitPlan: { groups: [], leftOutChangeRefs: [] } }, { comparison })).toThrow();
    const whole = { ...comparison, source: { kind: 'workingTree' as const } };
    expect(diffSummary.ScmDiffSummaryGenerateInputSchema.safeParse({ cwd: '/repo', source: whole.source, outputs: ['commitPlan'] }).success).toBe(true);
    expect(() => diffSummary.normalizeScmDiffSummaryModelOutput({ commitPlan: { groups: [], leftOutChangeRefs: [] } }, { comparison: whole })).not.toThrow();
  });
  it('qualifies contextual turn selectors while retaining an explicit source Session as authority', () => {
    const context = { cwd: '/repo', sessionId: 'session', turnId: 'turn', checkpointReceiptId: 'receipt', turnEvidenceMode: 'checkpoint' };
    const resolved = { kind: 'turnCheckpoint' as const, sessionId: 'session', turnId: 'turn', checkpointReceiptId: 'receipt', evidenceMode: 'checkpoint' as const };
    const key = diffSummary.buildScmComparisonSourceKey({ cwd: '/repo', source: resolved });
    expect(diffSummary.buildScmComparisonSourceKey({ ...context, source: { kind: 'turnCheckpoint' } })).toBe(key);
    expect(diffSummary.buildScmComparisonSourceKey({ ...context, source: { ...resolved, sessionId: 'another-session' } })).not.toBe(key);
  });
  it('admits an exact retained comparison for first generation without accepting fabricated comparison bytes', () => {
    const input = { cwd: '/repo', source: { kind: 'branch', head: 'topic', base: 'main' },
      comparisonId: 'c'.repeat(64), outputs: ['walkthrough'] };
    expect(diffSummary.ScmDiffSummaryGenerateInputSchema.safeParse(input).success).toBe(true);
    expect(diffSummary.ScmDiffSummaryGenerateInputSchema.safeParse({ ...input, comparisonId: 'not-a-captured-id' }).success).toBe(false);
    expect(diffSummary.ScmDiffSummaryGenerateInputSchema.safeParse({ ...input, comparison: { id: input.comparisonId } }).success).toBe(false);
  });
  it('preserves selected source Action routing without treating routing tokens as code identity', () => {
    const source = { kind: 'pullRequest' as const, locator: {
      providerId: 'github', repository: 'org/repo', number: 4,
      sourceAction: { action: { pluginId: 'happier.scm.forge.github', localId: 'triage/list-github-changed-files' },
        input: { v: 1, routingToken: 'token-a', limit: 100 } },
    } };
    expect(diffSummary.ScmDiffSummaryGenerateInputSchema.safeParse({ cwd: '/repo', source }).success).toBe(true);
    const descriptor = { source, repositoryRootPath: '/repo', beforeOid: 'base', afterOid: 'head' };
    expect(diffSummary.buildScmComparisonIdentity(descriptor)).toBe(diffSummary.buildScmComparisonIdentity({
      ...descriptor, source: { ...source, locator: { ...source.locator,
        sourceAction: { ...source.locator.sourceAction, input: { v: 1, routingToken: 'token-b', limit: 100 } } } },
    }));
  });
  it('represents unknown hosted binary status without guessing from an absent patch', () => {
    expect(diffSummary.ScmComparisonSchema.safeParse({ id: 'hosted', source: { kind: 'pullRequest', locator: {
      providerId: 'github', repository: 'org/repo', number: 4 } }, repository: { rootPath: '/repo' },
      endpoints: { before: 'base', after: 'head' }, inventory: { state: 'complete', reasons: [], files: [{
        path: 'unknown.bin', changeKind: 'modified', binary: null, generated: false, lockfile: false,
        evidence: { state: 'unavailable', reason: 'provider_patch_missing' }, occurrences: [],
      }] } }).success).toBe(true);
  });
  it('binds comparison identity to exact endpoints, pending index and evidence mode', () => {
    const build = (diffSummary as Record<string, unknown>).buildScmComparisonIdentity as ((value: Record<string, unknown>) => string) | undefined;
    const descriptor = { source: { kind: 'workingTree' }, repositoryRootPath: '/repo', beforeOid: 'base', afterOid: 'worktree', indexOid: 'index-a' };
    expect(build).toBeTypeOf('function');
    expect(build?.(descriptor)).toBe(build?.({ ...descriptor }));
    expect(build?.(descriptor)).not.toBe(build?.({ ...descriptor, indexOid: 'index-b' }));
    const turn = { ...descriptor, source: { kind: 'turnCheckpoint' }, sessionId: 's', turnId: 't', checkpointReceiptId: 'r', turnEvidenceMode: 'checkpoint' };
    expect(build?.(turn)).not.toBe(build?.({ ...turn, turnEvidenceMode: 'agent_reported' }));
    const reported = { ...turn, beforeOid: undefined, afterOid: undefined, turnEvidenceMode: 'agent_reported' };
    expect(build?.({ ...reported, evidenceIdentity: 'canonical-fragment-a' }))
      .not.toBe(build?.({ ...reported, evidenceIdentity: 'canonical-fragment-b' }));
  });
  it('admits all six explicit source selectors while rejecting fabricated evidence', () => {
    for (const source of [
      { kind: 'session', sessionId: 'session-1' },
      { kind: 'branch', head: 'topic', base: 'main' },
      { kind: 'commit', commit: 'abc', parent: 'def' },
      { kind: 'pullRequest', locator: { providerId: 'forge', repository: 'org/repo', number: 4 } },
    ]) {
      expect(diffSummary.ScmDiffSummaryGenerateInputSchema.safeParse({ cwd: '/repo', source, outputs: ['walkthrough'] }).success).toBe(true);
    }
    expect(diffSummary.ScmDiffSummaryGenerateInputSchema.safeParse({
      cwd: '/repo', source: { kind: 'workingTree' }, turnChangeSet: { files: [] },
    }).success).toBe(false);
    for (const selector of [
      { turnId: 'other-turn' }, { checkpointReceiptId: 'other-receipt' }, { turnEvidenceMode: 'agent_reported' },
    ]) {
      expect(diffSummary.ScmDiffSummaryGenerateInputSchema.safeParse({
        cwd: '/repo', source: { kind: 'turnCheckpoint', turnId: 'turn', checkpointReceiptId: 'receipt', evidenceMode: 'checkpoint' },
        ...selector,
      }).success).toBe(false);
    }
  });

  it('keeps complete inventory readable before requested prose exists', () => {
    const result = diffSummary.ScmDiffSummaryGenerateOutputSchema.safeParse({
      success: true,
      sourceKey: 'comparison-1',
      metadata: { source: { kind: 'workingTree' }, sourceKey: 'comparison-1' },
      comparison: {
        id: 'comparison-1', source: { kind: 'workingTree' }, repository: { rootPath: '/repo' },
        endpoints: { before: 'tree-a', after: 'tree-b' },
        inventory: { state: 'complete', files: [], reasons: [] },
      },
      requestedOutputs: ['walkthrough'], outputs: { walkthrough: { state: 'pending' } },
      analysis: { suppliedChangeRefs: [], analysedChangeRefs: [], remainingChangeRefs: [] },
    });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(diffSummary.ScmDiffSummaryGenerateOutputSchema.safeParse({ ...result.data, analysis: undefined }).success).toBe(false);
      expect(diffSummary.ScmDiffSummaryGenerateOutputSchema.safeParse({ ...result.data,
        metadata: { ...result.data.metadata, sourceKey: 'different-comparison' } }).success).toBe(false);
    }
  });

  it('rejects unexpected model authority and does not cap valid prose', () => {
    const schema = (diffSummary as Record<string, unknown>).ScmDiffSummaryModelOutputSchema as z.ZodMiniType;
    expect(schema?.safeParse({ summaryMarkdown: 'x'.repeat(120_000) }).success).toBe(true);
    expect(schema?.safeParse({ summaryMarkdown: 'done', command: 'git commit' }).success).toBe(false);
  });

  it('accepts optional plain suggested questions while keeping stop inputs strict', () => {
    const stop = { id: 's1', title: 'Preserve selection', explanationMarkdown: 'Keep the selected change.', changeRefs: [] };
    const walkthrough = { title: 'Selection', intro: '', stops: [stop], otherChangeRefs: [] };
    expect(diffSummary.ScmDiffSummaryWalkthroughSchema.parse(walkthrough)).toEqual(walkthrough);
    const suggestedQuestions = ['Why preserve the selection across refresh?', 'Which test exercises a stale selection?'];
    const value = { ...walkthrough, stops: [{ ...stop, suggestedQuestions }] };
    expect(diffSummary.ScmDiffSummaryModelOutputSchema.parse({ walkthrough: value })).toEqual({ walkthrough: value });
    for (const invalid of [['   '], [{ text: suggestedQuestions[0] }], 'Question?']) {
      expect(diffSummary.ScmDiffSummaryWalkthroughSchema.safeParse({ ...walkthrough,
        stops: [{ ...stop, suggestedQuestions: invalid }] }).success).toBe(false);
    }
    expect(diffSummary.ScmDiffSummaryWalkthroughSchema.safeParse({ ...walkthrough,
      stops: [{ ...stop, suggestedQuestions, command: 'change the checkout' }] }).success).toBe(false);
  });

  it('keeps omitted walkthrough changes reachable while rejecting invalid references and incomplete canonical outputs', () => {
    const comparison: diffSummary.ScmComparison = {
      id: 'pair-1', source: { kind: 'workingTree' }, repository: { rootPath: '/repo' },
      endpoints: { before: 'a', after: 'b' }, inventory: {
        state: 'complete', reasons: [], files: [{
          path: 'a.ts', changeKind: 'modified', binary: false, generated: false, lockfile: false,
          evidence: { state: 'available', unifiedDiff: '@@ -1 +1 @@\n-old\n+new\n@@ -9 +9 @@\n-old\n+new' },
          occurrences: [1, 9].map((line, index) => ({
            id: `pair-1:a:${index}`, alias: `c${index + 1}`, path: 'a.ts', position: index,
            before: { startLine: line, lineCount: 1 }, after: { startLine: line, lineCount: 1 },
          })),
        }],
      },
    };
    const stop = { id: 'stop-1', title: 'Change', explanationMarkdown: 'Changed logic.', changeRefs: ['c1'] };
    const value = { walkthrough: { title: 'Title', intro: '', stops: [stop], otherChangeRefs: ['c2'] } };
    const options = { comparison, requireCompleteCoverage: true };
    expect(diffSummary.normalizeScmDiffSummaryModelOutput(value, options).walkthrough).toMatchObject({
      stops: [{ changeRefs: ['pair-1:a:0'] }], otherChangeRefs: ['pair-1:a:1'],
    });
    const caption = { changeRef: 'c1', side: 'after', startLine: 1, endLine: 1, text: 'This branch handles the retry.' };
    const withCaption = (lineCaption: typeof caption) => ({ walkthrough: {
      ...value.walkthrough, stops: [{ ...stop, captions: [lineCaption] }],
    } });
    const captioned = diffSummary.normalizeScmDiffSummaryModelOutput(withCaption(caption), options);
    expect(captioned.walkthrough?.stops[0]).toMatchObject({ captions: [{ ...caption, changeRef: 'pair-1:a:0' }] });
    expect(diffSummary.normalizeScmDiffSummaryModelOutput(captioned, { ...options, referenceMode: 'canonical' }))
      .toEqual(captioned);
    expect(() => diffSummary.normalizeScmDiffSummaryModelOutput(withCaption({ ...caption, changeRef: 'c2', startLine: 9, endLine: 9 }), options))
      .toThrow(/caption.*stop/i);
    expect(() => diffSummary.normalizeScmDiffSummaryModelOutput(withCaption({ ...caption, endLine: 9 }), options))
      .toThrow(/caption.*range/i);
    const omitted = { walkthrough: { ...value.walkthrough, otherChangeRefs: [] } };
    expect(diffSummary.normalizeScmDiffSummaryModelOutput(omitted, options).walkthrough).toMatchObject({
      stops: [{ changeRefs: ['pair-1:a:0'] }], otherChangeRefs: ['pair-1:a:1'],
    });
    expect(diffSummary.normalizeScmDiffSummaryModelOutput(omitted, { ...options, requireCompleteCoverage: false })
      .walkthrough?.otherChangeRefs).toEqual([]);
    const stored = { walkthrough: { ...value.walkthrough, stops: [{ ...stop, changeRefs: ['pair-1:a:0'] }],
      otherChangeRefs: ['pair-1:a:1'] } };
    expect(() => diffSummary.normalizeScmDiffSummaryModelOutput(stored, options)).toThrow();
    expect(() => diffSummary.normalizeScmDiffSummaryModelOutput({ walkthrough: { ...stored.walkthrough, otherChangeRefs: [] } },
      { ...options, referenceMode: 'canonical' })).toThrow();
    const published = { success: true, sourceKey: comparison.id,
      metadata: { source: comparison.source, sourceKey: comparison.id }, comparison, requestedOutputs: ['walkthrough'],
      analysis: { suppliedChangeRefs: ['pair-1:a:0', 'pair-1:a:1'], analysedChangeRefs: ['pair-1:a:0', 'pair-1:a:1'], remainingChangeRefs: [] },
    };
    const legacyWalkthrough = {
      ...stored.walkthrough,
      stops: [{ ...stored.walkthrough.stops[0], captions: [caption] }],
    };
    for (const [resultId, revision, walkthrough] of [
      ['older-walkthrough', 1, legacyWalkthrough],
      ['new-walkthrough', 2, captioned.walkthrough],
    ] as const) {
      const output = { ...published, resultId, revision, outputs: { walkthrough: { state: 'complete', value: walkthrough } } };
      const saved = { resultId, revision, canUndo: false, output };
      expect(ScmDiffSummaryResultSchema.parse(JSON.parse(JSON.stringify(saved)))).toEqual(saved);
    }
    for (const refs of [['c1'], ['c3']]) {
      expect(() => diffSummary.normalizeScmDiffSummaryModelOutput({ walkthrough: { ...value.walkthrough, otherChangeRefs: refs } }, options)).toThrow();
    }
    expect(() => diffSummary.normalizeScmDiffSummaryModelOutput({ commitPlan: { groups: [], leftOutChangeRefs: ['c1'] } }, options)).toThrow();
    expect(() => diffSummary.normalizeScmDiffSummaryModelOutput({
      commitPlan: { groups: [], leftOutChangeRefs: ['c1', 'c2'] },
    }, { ...options, comparison: { ...comparison, source: { kind: 'commit', commit: 'abc' } } })).toThrow();
    expect(() => diffSummary.normalizeScmDiffSummaryModelOutput({ ...value, risks: ['Unrequested summary prose'] },
      { ...options, requestedOutputs: ['walkthrough'] })).toThrow();
  });
});

describe('SCM diff-summary protocol schemas', () => {
  it('accepts checkpoint-backed summary requests keyed by TurnChangeSet metadata', async () => {
    const protocol = await import('./diffSummary.js') as Record<string, unknown>;
    const schema = protocol.ScmDiffSummaryGenerateInputSchema as z.ZodMiniType | undefined;

    expect(schema).toMatchObject({ parse: expect.any(Function) });
    expect(schema?.parse({
      cwd: '/repo',
      source: { kind: 'turnCheckpoint' },
      turnId: 'turn-1',
      checkpointReceiptId: 'checkpoint.diff_computed',
      modelSelector: { profileId: 'fast-summary' },
    })).toEqual({
      cwd: '/repo',
      source: { kind: 'turnCheckpoint' },
      turnId: 'turn-1',
      checkpointReceiptId: 'checkpoint.diff_computed',
      modelSelector: { profileId: 'fast-summary' },
    });
  });

  it('rejects checkpoint-backed summary requests without turn or receipt identity', async () => {
    const protocol = await import('./diffSummary.js') as Record<string, unknown>;
    const schema = protocol.ScmDiffSummaryGenerateInputSchema as z.ZodMiniType | undefined;

    expect(schema).toMatchObject({ safeParse: expect.any(Function) });
    const result = schema?.safeParse({
      cwd: '/repo',
      source: { kind: 'turnCheckpoint' },
    });

    expect(result?.success).toBe(false);
  });

  it('preserves buffered output metadata for later execution-run and UI packets', async () => {
    const protocol = await import('./diffSummary.js') as Record<string, unknown>;
    const schema = protocol.ScmDiffSummaryGenerateOutputSchema as z.ZodMiniType | undefined;

    expect(schema).toMatchObject({ parse: expect.any(Function) });
    expect(schema?.parse({
      success: true,
      summaryMarkdown: '## Summary\n\nUpdated checkpoint projection.',
      sourceKey: 'turn:turn-1',
      checkpointReceiptId: 'checkpoint.diff_computed',
      metadata: {
        source: { kind: 'turnCheckpoint' },
        sourceKey: 'turn:turn-1',
        turnId: 'turn-1',
        checkpointReceiptId: 'checkpoint.diff_computed',
        contentConfidence: 'exact',
        attributionScope: 'shared_worktree',
      },
      risks: ['Attribution is shared with another active writer.'],
      testImpact: 'Protocol tests only.',
      suggestedPrBody: 'Adds summary schema.',
    })).toMatchObject({
      success: true,
      summaryMarkdown: expect.stringContaining('Updated checkpoint projection'),
      sourceKey: 'turn:turn-1',
      metadata: {
        contentConfidence: 'exact',
        attributionScope: 'shared_worktree',
      },
    });
  });

  it('rejects workingTree summaries that carry a checkpointReceiptId (cache-key-pollution guard)', async () => {
    const protocol = await import('./diffSummary.js') as Record<string, unknown>;
    const schema = protocol.ScmDiffSummaryGenerateInputSchema as z.ZodMiniType | undefined;

    expect(schema).toMatchObject({ safeParse: expect.any(Function) });
    const result = schema?.safeParse({
      cwd: '/repo',
      source: { kind: 'workingTree' },
      checkpointReceiptId: 'checkpoint.diff_computed',
    });

    expect(result?.success).toBe(false);
  });

  it('keeps sourceKey purity: receipt-keyed inputs do not vary with modelSelector (Q12 cache-anti-pollution invariant)', () => {
    const baseInput = {
      cwd: '/repo',
      source: { kind: 'turnCheckpoint' as const },
      turnId: 'turn-1',
      checkpointReceiptId: 'checkpoint.diff_computed',
    };
    const withSelectorA = diffSummary.ScmDiffSummaryGenerateInputSchema.parse({
      ...baseInput,
      modelSelector: { profileId: 'fast-summary' },
    });
    const withSelectorB = diffSummary.ScmDiffSummaryGenerateInputSchema.parse({
      ...baseInput,
      modelSelector: { profileId: 'thorough-summary', backendTargetKey: 'gpt-4' },
    });

    expect(withSelectorA.modelSelector).not.toEqual(withSelectorB.modelSelector);
    expect(diffSummary.buildScmComparisonSourceKey(withSelectorA))
      .toBe(diffSummary.buildScmComparisonSourceKey(withSelectorB));
  });

  it('rejects unknown fields in authority-bearing input and output envelopes', () => {
    expect(diffSummary.ScmDiffSummaryGenerateInputSchema.safeParse({
      cwd: '/repo', source: { kind: 'turnCheckpoint', forgedRef: 'HEAD' }, turnId: 'turn-1',
    }).success).toBe(false);
    expect(diffSummary.ScmDiffSummaryGenerateOutputSchema.safeParse({
      success: true, summaryMarkdown: 'Done', sourceKey: 'turn:turn-1',
      metadata: { source: { kind: 'turnCheckpoint' }, sourceKey: 'turn:turn-1' },
      command: 'git commit',
    }).success).toBe(false);
  });
});
