import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { readFile, readdir, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { runClawpatchReview } from './run.js';
import { createClawpatchProcessFixture as fixture } from './run.testkit.js';
import { createClawpatchExecutionRunFactory } from './execution.js';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { activate, PLUGIN_MANIFEST } from '../../manifest.js';
import type { AgentExecutionRunEvent, AgentExecutionRunOpenRequest, AgentExecutionRunRuntimeContextV1 } from '@happier-dev/plugin-sdk/agents/runtime';
import { ReviewFindingsV2Schema } from '@happier-dev/plugin-sdk/reviews';
import { computeCanonicalDomainSeparatedDigest, PluginError } from '@happier-dev/plugin-sdk';

describe('native clawpatch review', () => {
  it.each([{ featureIds: ['slice-b'] }, { featureIds: [] }])('passes the requested slice selection ($featureIds)', async ({ featureIds }) => {
    const f = await fixture();
    const list = vi.fn(f.fs.list);
    let featureReads = 0;
    const result = await runClawpatchReview({ exec: f.exec, fs: { ...f.fs, list,
      readFile: async (path, options) => {
        if (path.relativePath.includes('/features/')) featureReads++;
        return f.fs.readFile(path, options);
      } }, cwd: f.directory, stateRelativePath: 'repository-a', featureIds, signal: f.controller.signal });
    expect(result.status).toBe('partial');
    expect(list).not.toHaveBeenCalled();
    expect(featureReads).toBe(0);
    expect(f.selected()).toEqual(featureIds);
    expect(result.findings).toHaveLength(featureIds.length);
  });
  it('gives both providers the maximum common native timeout while keeping provider overrides', async () => {
    const f = await fixture();
    const environment = { CLAWPATCH_CODEX_TIMEOUT_MS: '350000', CLAWPATCH_CLAUDE_TIMEOUT_MS: '360000' };
    await runClawpatchReview({ exec: f.exec, fs: f.fs, cwd: f.directory, stateRelativePath: 'repository-a',
      environment, signal: f.controller.signal });
    expect(f.environments).toHaveLength(3);
    for (const nativeEnv of f.environments) expect(nativeEnv).toMatchObject({
      ...environment, CLAWPATCH_PROVIDER_TIMEOUT_MS: '2147483647',
    });
  });
  it('uses native selection on repeated runs and leaves omitted slices without coverage', async () => {
    const f = await fixture();
    expect((await f.run()).findings).toHaveLength(2);
    const repeated = await f.run();
    expect(f.selected()).toEqual([]);
    expect(repeated).toMatchObject({ status: 'partial', findings: [] });
    expect(f.commands.at(-2)).toEqual(expect.arrayContaining(['clean-locks', '--stale-only']));
    const full = await runClawpatchReview({ exec: f.exec, fs: f.fs, cwd: f.directory, stateRelativePath: 'repository-a',
      reviewAll: true, signal: f.controller.signal });
    expect(full).toMatchObject({ status: 'completed' });
    expect(full.findings).toHaveLength(2);
  });
  it('leaves removed folders out of a scoped Hunt even when their slices are retained', async () => {
    const f = await fixture('success', undefined, false, ['slice-a', 'slice-b'], { 'slice-b': 'fixtures/local/slice-b.ts' });
    const base = await f.git('rev-parse', 'HEAD');
    await f.run();
    await writeFile(join(f.directory, 'slice-a.ts'), 'export const value = 2;');
    await writeFile(join(f.directory, 'fixtures/local/slice-b.ts'), 'export const value = 2;');
    const result = await runClawpatchReview({ exec: f.exec, fs: f.fs, cwd: f.directory, stateRelativePath: 'repository-a',
      changedSince: base, includeDirty: true, excludeFolders: ['fixtures\\local\\'], signal: f.controller.signal });
    expect(result.findings).toHaveLength(1);
    expect(f.selected()).toEqual(['slice-a']);
    expect(f.configs.at(-1)).toMatchObject({ exclude: ['dist/**', 'fixtures/local/**'] });
    expect(await readdir(f.directory)).not.toContain('clawpatch.config.json');
    await runClawpatchReview({ exec: f.exec, fs: f.fs, cwd: f.directory, stateRelativePath: 'repository-a',
      featureIds: ['slice-b', 'slice-a'], excludeFolders: ['fixtures/local'], signal: f.controller.signal });
    expect(f.selected()).toEqual(['slice-a']);
  });
  it.each(['/private', 'C:/private', 'C:private', '..\\private', 'packages/../private'])(
    'refuses a folder outside the repository before mapping (%s)', async folder => {
      const f = await fixture();
      await expect(runClawpatchReview({ exec: f.exec, fs: f.fs, cwd: f.directory, stateRelativePath: 'repository-a',
        excludeFolders: [folder], signal: f.controller.signal }))
        .rejects.toMatchObject({ message: 'Enter folders relative to the repository.' });
      expect(f.commands).toEqual([]);
    });
  it('leaves out descendants of wildcard folders', async () => {
    const f = await fixture('success', undefined, false, ['slice-a', 'slice-b', 'nested'], {
      'slice-a': 'packages/app/fixtures/nested/a.ts', nested: 'src/part/nested/c.ts',
    });
    const result = await runClawpatchReview({ exec: f.exec, fs: f.fs, cwd: f.directory, stateRelativePath: 'repository-a',
      excludeFolders: ['packages/*/fixtures', 'src/*'], signal: f.controller.signal });
    expect(result.findings).toHaveLength(1);
    expect(f.selected()).toEqual(['slice-b']);
    expect(f.configs.at(-1)).toMatchObject({ exclude: ['dist/**', 'packages/*/fixtures/**', 'src/*/**'] });
  });
  it('measures a capped diff against its own eligible slices', async () => {
    const f = await fixture('success', undefined, false, ['slice-a', 'slice-b', 'untouched']);
    await writeFile(join(f.directory, 'slice-a.ts'), 'export const value = 2;');
    await writeFile(join(f.directory, 'slice-b.ts'), 'export const value = 2;');
    const result = await runClawpatchReview({ exec: f.exec, fs: f.fs, cwd: f.directory, stateRelativePath: 'repository-a',
      changedSince: 'HEAD', includeDirty: true, limit: 1, signal: f.controller.signal });
    expect(result).toMatchObject({ status: 'partial', coverage: { reviewed: 1, mapped: 2, limited: true } });
    expect(result.findings).toHaveLength(1);
  });
  it('does not spend the limit on a slice whose files are gone', async () => {
    const f = await fixture('success', undefined, false, ['slice-a', 'slice-b']);
    await f.run();
    await unlink(join(f.directory, 'slice-a.ts'));
    f.unmapped.add('slice-a');
    await writeFile(join(f.directory, 'slice-b.ts'), 'export const value = 2;');
    const result = await runClawpatchReview({ exec: f.exec, fs: f.fs, cwd: f.directory, stateRelativePath: 'repository-a',
      changedSince: 'HEAD', includeDirty: true, limit: 1, signal: f.controller.signal });
    expect(f.selected()).toEqual(['slice-b']);
    // Everything that still exists was reviewed, so nothing is called left.
    expect(result.coverage).toBeUndefined();
  });
  it.each([{ selection: undefined }, { selection: 'HEAD' }, { selection: ['slice-a', 'slice-b'] }] as const)(
    'rotates capped Hunts across dirty slices (selection $selection)', async ({ selection }) => {
      const f = await fixture();
      await writeFile(join(f.directory, 'slice-a.ts'), 'export const value = 2;');
      await writeFile(join(f.directory, 'slice-b.ts'), 'export const value = 3;');
      const run = () => runClawpatchReview({ exec: f.exec, fs: f.fs, cwd: f.directory, stateRelativePath: 'repository-a',
        ...(typeof selection === 'string' ? { changedSince: selection, includeDirty: true } : { featureIds: selection }),
        limit: 1, signal: f.controller.signal });
      expect((await run()).findings.map(finding => finding.title)).toEqual(['Defect one']);
      expect((await run()).findings.map(finding => finding.title)).toEqual(['Defect two']);
      expect((await run()).findings.map(finding => finding.title)).toEqual(['Defect one']);
    });
  it('moves past a failed attempt when a Hunt is capped', async () => {
    const f = await fixture('all-failed');
    const run = () => runClawpatchReview({ exec: f.exec, fs: f.fs, cwd: f.directory, stateRelativePath: 'repository-a',
      limit: 1, signal: f.controller.signal });
    await run();
    expect(f.selected()).toEqual(['slice-a']);
    await run();
    expect(f.selected()).toEqual(['slice-b']);
  });
  it.each(['', 'packages/app'])('joins changed, pending and failed slices in one native review (review folder %j)', async folder => {
    const slices = ['slice-a', 'slice-b', 'open', 'unchanged', 'deleted', 'unknown', 'missing', 'pending', 'failed', 'untracked'];
    const f = await fixture('success', undefined, false, slices, {}, folder);
    await f.git('rm', '--cached', '--', 'untracked.ts');
    await f.git('-c', 'user.name=Review Test', '-c', 'user.email=review@example.test', 'commit', '-qm', 'Untrack local file');
    await f.run();
    await writeFile(join(f.directory, 'untracked.ts'), 'export const value = 2;');
    await writeFile(join(f.directory, 'slice-a.ts'), 'export const value = 2;');
    await writeFile(join(f.directory, 'open.ts'), 'export const value = 2;');
    await f.git('add', '--', 'slice-a.ts', 'open.ts');
    await f.git('-c', 'user.name=Review Test', '-c', 'user.email=review@example.test', 'commit', '-qm', 'Update two files');
    await writeFile(join(f.directory, 'slice-b.ts'), 'export const value = 3;');
    await unlink(join(f.directory, 'deleted.ts'));
    for (const [id, status, runId] of [
      ['open', 'needs-fix', 'native-run'],
      ['unknown', 'reviewed', 'missing-record'],
      ['missing', 'reviewed', 'older-run'],
      ['pending', 'pending', 'native-run'],
      ['failed', 'error', 'native-run'],
    ]) {
      const file = join(f.state, 'features', `${id}.json`);
      const feature = JSON.parse(await readFile(file, 'utf8'));
      await writeFile(file, JSON.stringify({ ...feature, status,
        analysisHistory: [{ ...feature.analysisHistory[0], runId }] }));
    }
    const original = JSON.parse(await readFile(join(f.state, 'runs', 'native-run.json'), 'utf8'));
    await writeFile(join(f.state, 'runs', 'older-run.json'), JSON.stringify({
      ...original, runId: 'older-run', headSha: '1'.repeat(40),
    }));
    const result = await f.run();
    expect(result.coverage?.reviewed).toBe(9);
    expect(f.selected().sort()).toEqual(slices.filter(id => id !== 'unchanged').sort());
    expect(f.commands.filter(([command]) => command === 'review')).toHaveLength(2);
  });
  it('explains partial and empty default Hunts in the Review overview', async () => {
    const f = await fixture();
    const run = async (featureIds?: string[], limit?: number) => {
      const runtime = await createClawpatchExecutionRunFactory().open({ kind: 'create', runId: 'host-run', cwd: f.directory,
        profile: { pluginId: 'happier.review.clawpatch', localId: 'review' },
        input: { text: 'Review', structuredInput: { scope: 'repository', engines: { clawpatch: {
          ...(featureIds && { featureIds }), ...(limit !== undefined && { limit }),
        } }, scmReviewScope: {
          scope: 'repository', status: 'supported', worktreeRoot: f.directory,
        } } },
      }, { agent: { id: 'clawpatch' }, requesterAccount: { accountId: 'alice' }, signal: f.controller.signal, services: { exec: f.exec, fs: f.fs } } as unknown as AgentExecutionRunRuntimeContextV1);
      const output: string[] = [];
      try {
        await new Promise<void>(resolve => { runtime.watch(event => {
          if (event.kind === 'output-delta' && event.channel === 'assistant') output.push(event.text);
          if (event.kind === 'run-complete' || event.kind === 'run-failed') resolve();
        }); });
        return ReviewFindingsV2Schema.parse(JSON.parse(output.join('')));
      } finally { await runtime.dispose(); }
    };
    const capped = await run(undefined, 1);
    expect(capped.findings).toHaveLength(1);
    expect(capped.overviewMarkdown).toBe('Reviewed 1 of 2 slices selected for this Hunt. 1 is left.');
    expect((await run()).overviewMarkdown).toMatch(/Reviewed 1 of 2 slices\./u);
    expect((await run()).overviewMarkdown).toMatch(/^Nothing new to review: /u);
  });
  it('reuses coverage for the same runner and model and gives other reviewers and hunt kinds fresh coverage', async () => {
    const f = await fixture('success', undefined, false, undefined, { 'slice-a': 'src/code/slice-a.ts' });
    const alice = { accountId: 'alice' };
    const bob = { accountId: 'bob' };
    const legacyKey = computeCanonicalDomainSeparatedDigest('review-clawpatch.repository.v2', [f.directory, 'codex', 'legacy-model']);
    await runClawpatchReview({ exec: f.exec, fs: f.fs, cwd: f.directory, stateRelativePath: `repositories/${legacyKey}`,
      signal: f.controller.signal });
    const legacyFeature = join(f.state, 'features', 'slice-a.json');
    const legacyBytes = await readFile(legacyFeature);
    const [codex, claude] = PLUGIN_MANIFEST.contributes.agents[0].runnerAgents;
    const run = async (runId: string, runnerAgentTarget: NonNullable<AgentExecutionRunOpenRequest['runnerAgentTarget']>, modelId: string, mode?: 'default' | 'deslopify', requesterAccount: { accountId: string } | null = alice) => {
      const runtime = await createClawpatchExecutionRunFactory().open({ kind: 'create', runId, cwd: f.directory,
        profile: { pluginId: 'happier.review.clawpatch', localId: 'review' },
        runnerAgentTarget, modelSelection: { modelId },
        input: { text: 'Review', structuredInput: { scope: 'repository', engines: mode ? { clawpatch: { mode } } : {}, scmReviewScope: {
          scope: 'repository', status: 'supported', worktreeRoot: f.directory,
        } } },
      }, { agent: { id: 'clawpatch' }, requesterAccount: requesterAccount ?? undefined, signal: f.controller.signal, services: { exec: f.exec, fs: f.fs } } as unknown as AgentExecutionRunRuntimeContextV1);
      const output: string[] = [];
      try {
        await new Promise<void>(resolve => { runtime.watch(event => {
          if (event.kind === 'output-delta' && event.channel === 'assistant') output.push(event.text);
          if (event.kind === 'run-complete' || event.kind === 'run-failed') resolve();
        }); });
        return ReviewFindingsV2Schema.parse(JSON.parse(output.join('')));
      } finally { await runtime.dispose(); }
    };
    const kit = await createPluginTestkit({ manifest: PLUGIN_MANIFEST, module: { activate } });
    onTestFinished(() => kit.dispose());
    const action = PLUGIN_MANIFEST.contributes.executionRunProfiles.find(profile => profile.id === 'review')?.estimateAction;
    expect(action).toBe('count');
    const beforeCount = f.commands.length;
    const entries = await readdir(f.directory);
    const count = (options = {}, reviewer?: { agentId?: string; modelId?: string }, requesterAccount: { accountId: string } | null = alice) =>
      kit.invokeAction(action!, { cwd: f.directory, options, ...(reviewer ? { reviewer } : {}) },
        { surface: 'plugin', requesterAccount: requesterAccount ?? undefined, signal: f.controller.signal, services: { exec: f.exec, fs: f.fs } });
    const checkCount = async (n: number, options = {}, reviewer?: { agentId?: string; modelId?: string }, requesterAccount: { accountId: string } | null = alice) => {
      const start = f.commands.length;
      await expect(count(options, reviewer, requesterAccount)).resolves.toEqual({ count: n, unit: 'slices' });
      const native = f.commands.slice(start);
      expect(native.some(args => args[0] === 'map')).toBe(true);
      for (const args of native) {
        if (args[0] === 'review') expect(args).toContain('--dry-run');
        const directory = args[args.indexOf('--state-dir') + 1]!;
        await expect(readdir(directory)).rejects.toMatchObject({ code: 'ENOENT' });
      }
      expect(await readdir(f.directory)).toEqual(entries);
    };
    const reviewer = { agentId: 'codex', modelId: 'model-one' };
    await checkCount(2, {}, reviewer);
    expect(f.commands.slice(beforeCount).find(args => args[0] === 'review')).toEqual(expect.arrayContaining(['--dry-run', '--provider', 'codex', '--model', 'model-one']));
    expect((await run('first', codex!.agentTarget, 'model-one')).findings).toHaveLength(2);
    const retained = join(f.state, 'runs', 'native-run.json');
    const retainedBytes = await readFile(retained);
    await checkCount(0, {}, reviewer);
    await checkCount(2, {}, { ...reviewer, modelId: 'model-two' });
    await checkCount(2, {}, { agentId: 'happier.agent.claude/claude', modelId: 'model-one' });
    await checkCount(2);
    await checkCount(2, { mode: 'deslopify' }, reviewer);
    await checkCount(1, { limit: 1, reviewAll: true }, reviewer);
    const sourceFile = join(f.directory, 'src/code/slice-a.ts');
    const sourceBytes = await readFile(sourceFile);
    await writeFile(sourceFile, 'export const value = 2;');
    await checkCount(1, { changedSince: 'HEAD', includeDirty: true }, reviewer);
    await checkCount(0, { changedSince: 'HEAD', includeDirty: true, excludeFolders: ['src/*'] }, reviewer);
    await writeFile(sourceFile, sourceBytes);
    expect(await readFile(retained)).toEqual(retainedBytes);
    expect((await run('repeat', codex!.agentTarget, 'model-one')).findings).toHaveLength(0);
    expect((await run('other-model', codex!.agentTarget, 'model-two')).findings).toHaveLength(2);
    expect((await run('other-runner', claude!.agentTarget, 'model-two')).findings).toHaveLength(2);
    const defaultCommand = f.commands.find(([command]) => command === 'review')!;
    expect(defaultCommand).not.toContain('--mode');
    expect((await run('simplify', codex!.agentTarget, 'model-one', 'deslopify')).findings).toHaveLength(2);
    expect(f.commands.at(-1)).toEqual(expect.arrayContaining(['--mode', 'deslopify']));
    expect((await run('repeat-simplify', codex!.agentTarget, 'model-one', 'deslopify')).findings).toHaveLength(0);
    expect((await run('explicit-default', codex!.agentTarget, 'model-one', 'default')).findings).toHaveLength(0);
    await checkCount(2, {}, reviewer, bob);
    expect((await run('other-account', codex!.agentTarget, 'model-one', undefined, bob)).findings).toHaveLength(2);
    await checkCount(0, {}, reviewer, bob);
    await checkCount(2, {}, reviewer, null);
    for (const runId of ['anonymous-one', 'anonymous-two']) {
      expect((await run(runId, codex!.agentTarget, 'model-one', undefined, null)).findings).toHaveLength(2);
      const review = f.commands.at(-1)!;
      const nativeState = review[review.indexOf('--state-dir') + 1]!;
      await expect(readdir(nativeState)).rejects.toMatchObject({ code: 'ENOENT' });
    }
    await checkCount(2, {}, { ...reviewer, modelId: 'legacy-model' });
    expect((await run('legacy-state', codex!.agentTarget, 'legacy-model')).findings).toHaveLength(2);
    expect(await readFile(legacyFeature)).toEqual(legacyBytes);
  });
  it('recovers unfinished findings only for the Account that started the Hunt', async () => {
    const f = await fixture();
    const open = (runId: string, accountId: string) => createClawpatchExecutionRunFactory().open({
      kind: 'create', runId, cwd: f.directory, profile: { pluginId: 'happier.review.clawpatch', localId: 'review' },
      input: { text: 'Review', structuredInput: { scope: 'repository', engines: {}, scmReviewScope: {
        scope: 'repository', status: 'supported', worktreeRoot: f.directory,
      } } },
    }, { agent: { id: 'clawpatch' }, requesterAccount: { accountId }, signal: f.controller.signal,
      services: { exec: f.exec, fs: f.fs } } as unknown as AgentExecutionRunRuntimeContextV1);
    const started = f.pauseNextReview({ completeFirstSlice: true });
    const first = await open('initial', 'alice');
    await started;
    await first.stop();
    await first.waitForSettlement?.();
    await first.dispose();
    const findingPath = join(f.state, 'findings', 'one.json');
    const finding = JSON.parse(await readFile(findingPath, 'utf8'));
    await writeFile(findingPath, JSON.stringify({ ...finding, title: 'Finding saved during the stopped Hunt' }));

    const finish = async (runId: string, accountId: string) => {
      const runtime = await open(runId, accountId);
      const output: string[] = [];
      try {
        await new Promise<void>(resolve => { runtime.watch(event => {
          if (event.kind === 'output-delta' && event.channel === 'assistant') output.push(event.text);
          if (event.kind === 'run-complete' || event.kind === 'run-failed') resolve();
        }); });
        return ReviewFindingsV2Schema.parse(JSON.parse(output.join('')));
      } finally { await runtime.dispose(); }
    };
    const foreign = await finish('other-account', 'bob');
    expect(foreign.findings.map(item => item.title)).toEqual(['Defect one', 'Defect two']);
    const resumed = await finish('resumed', 'alice');
    expect(resumed.findings.map(item => item.title)).toContain('Finding saved during the stopped Hunt');
  });
  it('keeps a native finding key across rewording and changes it when the evidence or native category changes', async () => {
    const f = await fixture();
    const kit = await createPluginTestkit({ manifest: PLUGIN_MANIFEST, module: { activate } });
    onTestFinished(() => kit.dispose());
    const factory = kit.registration('agents', 'clawpatch')?.factory;
    const agent = await factory?.({ plugin: { id: PLUGIN_MANIFEST.id, version: PLUGIN_MANIFEST.version },
      agent: { id: 'clawpatch' }, signal: f.controller.signal });
    const readFinding = async (runId: string) => {
      const runtime = await agent?.executionRuns?.open({ kind: 'create', runId, cwd: f.directory,
        profile: { pluginId: 'happier.review.clawpatch', localId: 'review' },
        input: { text: 'Review', structuredInput: { scope: 'repository', engines: { clawpatch: { featureIds: ['slice-a'] } },
          scmReviewScope: { scope: 'repository', status: 'supported', worktreeRoot: f.directory } } },
      }, { agent: { id: 'clawpatch' }, requesterAccount: { accountId: 'alice' }, signal: f.controller.signal, services: { exec: f.exec, fs: f.fs } } as unknown as AgentExecutionRunRuntimeContextV1);
      if (!runtime) throw new Error('Expected the registered clawpatch runtime');
      let output = '';
      try {
        await new Promise<void>(resolve => { runtime.watch(event => {
          if (event.kind === 'output-delta' && event.channel === 'assistant') output += event.text;
          if (event.kind === 'run-complete' || event.kind === 'run-failed') resolve();
        }); });
        const { findings } = ReviewFindingsV2Schema.parse(JSON.parse(output));
        expect(findings).toHaveLength(1);
        return findings[0]!;
      } finally { await runtime.dispose(); }
    };
    const original = await readFinding('round-one');
    expect(original.toolFindingKey).toEqual(expect.any(String));
    const nativePath = join(f.state, 'findings', 'one.json');
    const native = JSON.parse(await readFile(nativePath, 'utf8'));
    const updated = { ...native, title: 'The transaction can skip the write', reasoning: 'The commit path bypasses the update.' };
    const save = async (record: unknown) => writeFile(nativePath, JSON.stringify(record));
    await save(updated);
    expect(await readFinding('round-two')).toMatchObject({
      title: updated.title, summary: updated.reasoning, toolFindingKey: original.toolFindingKey,
    });
    const evidence = [{ ...native.evidence[0], quote: 'another write' }];
    await save({ ...updated, evidence });
    const differentEvidence = await readFinding('round-three');
    expect(differentEvidence.toolFindingKey).toEqual(expect.any(String));
    expect(differentEvidence.toolFindingKey).not.toEqual(original.toolFindingKey);
    await save({ ...updated, category: 'api-contract' });
    const differentCategory = await readFinding('round-four');
    expect(differentCategory.category).toBe(original.category);
    expect(differentCategory.toolFindingKey).toEqual(expect.any(String));
    expect(differentCategory.toolFindingKey).not.toEqual(original.toolFindingKey);
    await save({ ...updated, evidence: [{ ...native.evidence[0], quote: '   ' }] });
    const unquoted = await readFinding('round-five');
    expect(unquoted.title).toBe(updated.title);
    expect(unquoted).not.toHaveProperty('toolFindingKey');
  });
  it('stops Count with its caller and removes the interrupted native state', async () => {
    const f = await fixture();
    const kit = await createPluginTestkit({ manifest: PLUGIN_MANIFEST, module: { activate } });
    onTestFinished(() => kit.dispose());
    const action = PLUGIN_MANIFEST.contributes.executionRunProfiles.find(profile => profile.id === 'review')?.estimateAction;
    expect(action).toBe('count');
    let state: string | undefined;
    const request = kit.invokeAction(action!, { cwd: f.directory, options: {} }, {
      surface: 'plugin', signal: f.controller.signal, services: { fs: f.fs, exec: {
        ...f.exec,
        async run(request, options) {
          if (request.args?.[0] !== 'map') return f.exec.run(request, options);
          state = request.args[request.args.indexOf('--state-dir') + 1];
          expect(options?.signal?.aborted).toBe(false);
          const stopped = new Promise<void>(resolve => options?.signal?.addEventListener('abort', () => resolve(), { once: true }));
          f.controller.abort();
          await stopped;
          return { termination: { observed: { kind: 'signal', signal: 'SIGTERM' }, requestedBy: { kind: 'abort' } },
            stdout: new Uint8Array(), stderr: new Uint8Array(), stdoutTruncated: false, stderrTruncated: false };
        },
      } },
    });
    await expect(request).rejects.toMatchObject({ code: 'plugin_action_aborted' });
    expect(state).toBeDefined();
    await expect(readdir(state!)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await f.git('status', '--porcelain')).toBe('');
  });
  it('declares the config, selection and prompt to the native launcher', async () => {
    const f = await fixture();
    const declared: string[][] = [];
    const checkLaunch = async (request: Parameters<typeof f.exec.run>[0]) => {
      if (request.executable.kind !== 'managedDependency') return;
      const args = request.args ?? [];
      const files = ['--config', '--feature-list', '--prompt-file'].flatMap(flag => {
        const index = args.indexOf(flag);
        return index === -1 ? [] : [args[index + 1]!];
      });
      if (!files.length) return;
      expect(request.requiredFiles).toEqual(expect.arrayContaining(files));
      declared.push(await Promise.all(files.map(path => readFile(path, 'utf8'))));
    };
    const result = await runClawpatchReview({
      exec: {
        async run(request, options) { await checkLaunch(request); return f.exec.run(request, options); },
        async spawn(request, options) { await checkLaunch(request); return f.exec.spawn(request, options); },
      },
      fs: f.fs, cwd: f.directory, stateRelativePath: 'repository-a', signal: f.controller.signal,
      codexConfig: { model_provider: 'chosen' }, featureIds: ['slice-a'], instructions: 'Check transaction recovery.',
    });
    expect(result.nativeRunId).toEqual(expect.any(String));
    expect(declared).toEqual([
      [expect.stringContaining('"model_provider":"chosen"')],
      [expect.stringContaining('"model_provider":"chosen"'), 'slice-a\n', 'Check transaction recovery.'],
    ]);
  });
  it('lets the native process release an abandoned slice after Stop and start', async () => {
    const f = await fixture();
    const started = f.pauseNextReview();
    const interrupted = expect(f.run()).rejects.toMatchObject({ name: 'AbortError' });
    await started;
    f.controller.abort();
    await interrupted;

    const restarted = await runClawpatchReview({ exec: f.exec, fs: f.fs, cwd: f.directory, stateRelativePath: 'repository-a',
      signal: new AbortController().signal });
    expect(restarted).toMatchObject({ status: 'completed', findings: [{ title: 'Defect one' }, { title: 'Defect two' }] });
    expect(f.commands.map(([command]) => command)).toEqual(['init', 'map', 'review', 'clean-locks', 'map', 'review']);
  });
  it('delivers the finding from a slice saved before a native process stop', async () => {
    const f = await fixture();
    const started = f.pauseNextReview({ completeFirstSlice: true });
    const interrupted = expect(f.run()).rejects.toMatchObject({ name: 'AbortError' });
    await started;
    f.controller.abort();
    await interrupted;

    const restart = () => runClawpatchReview({ exec: f.exec, fs: f.fs, cwd: f.directory, stateRelativePath: 'repository-a',
      signal: new AbortController().signal });
    const resumed = await restart();
    expect(f.selected()).toEqual(['slice-b']);
    expect(resumed.findingEvidence.map(evidence => evidence.nativeFindingId).sort()).toEqual(['one', 'two']);
    expect(resumed.findingEvidence.find(evidence => evidence.nativeFindingId === 'one')?.runId).toBe('interrupted');
    const repeated = await restart();
    expect(f.selected()).toEqual([]);
    // Native state alone cannot acknowledge Happier's delivery. A replay must
    // preserve the same finding identity and contain each finding just once.
    expect(repeated.findings.map(({ id: _id, ...finding }) => finding)).toEqual(
      resumed.findings.filter(finding => finding.title === 'Defect one').map(({ id: _id, ...finding }) => finding));
  });
  it('forwards a parallel slice count and otherwise uses native defaults', async () => {
    const f = await fixture();
    await f.run();
    expect(f.commands.at(-1)).not.toContain('--jobs');
    await runClawpatchReview({ exec: f.exec, fs: f.fs, cwd: f.directory, stateRelativePath: 'repository-a',
      jobs: 3, reviewAll: true, signal: f.controller.signal });
    const args = f.commands.at(-1)!;
    expect(args.slice(args.indexOf('--jobs'), args.indexOf('--jobs') + 2)).toEqual(['--jobs', '3']);
  });
  it('uses the native folder and git ref selectors and keeps an empty diff partial', async () => {
    const f = await fixture();
    const result = await runClawpatchReview({ exec: f.exec, fs: f.fs, cwd: f.directory, stateRelativePath: 'repository-a',
      folder: 'packages/app', changedSince: 'release/v1', signal: f.controller.signal });
    const args = f.commands.at(-1)!;
    expect(args.slice(args.indexOf('--project'), args.indexOf('--project') + 2)).toEqual(['--project', 'packages/app']);
    expect(args.slice(args.indexOf('--since'), args.indexOf('--since') + 2)).toEqual(['--since', 'release/v1']);
    expect(result).toMatchObject({ status: 'partial', findings: [], nativeRunId: null });
    await expect(runClawpatchReview({ exec: f.exec, fs: f.fs, cwd: f.directory, stateRelativePath: 'repository-a',
      folder: 'packages/app', reviewAll: true, signal: f.controller.signal })).rejects.toMatchObject({
      code: 'clawpatch_scope_unsupported',
    });
  });
  it('includes local changes only when requested with a Git ref', async () => {
    const f = await fixture();
    const options = { exec: f.exec, fs: f.fs, cwd: f.directory, stateRelativePath: 'repository-a',
      signal: f.controller.signal };
    await f.git('rm', '--cached', '--', 'slice-b.ts');
    await f.git('-c', 'user.name=Review Test', '-c', 'user.email=review@example.test', 'commit', '-qm', 'Untrack second slice');
    const base = await f.git('rev-parse', 'HEAD');
    await writeFile(join(f.directory, 'slice-a.ts'), 'export const value = 2;');
    await f.git('add', '--', 'slice-a.ts');
    await f.git('-c', 'user.name=Review Test', '-c', 'user.email=review@example.test', 'commit', '-qm', 'Update first slice');
    const changedSince = 'HEAD';
    expect((await runClawpatchReview({ ...options, changedSince })).findings).toHaveLength(0);
    expect(f.commands.at(-1)).not.toContain('--include-dirty');
    expect((await runClawpatchReview({ ...options, changedSince, includeDirty: true })).findings).toHaveLength(1);
    expect(f.selected()).toEqual(['slice-b']);
    const { findings } = await runClawpatchReview({ ...options, changedSince: base, includeDirty: true });
    expect(findings).toHaveLength(2);
    await runClawpatchReview({ ...options, reviewAll: true, includeDirty: true });
    expect(f.commands.at(-1)).not.toContain('--include-dirty');
  });
  it('returns readable findings and identifies an unreadable native record', async () => {
    const f = await fixture();
    const result = await runClawpatchReview({ exec: f.exec, fs: { ...f.fs, readFile: async (path, options) => {
      if (path.relativePath.endsWith('/findings/one.json')) return Buffer.from('{');
      return f.fs.readFile(path, options);
    } }, cwd: f.directory, stateRelativePath: 'repository-a', signal: f.controller.signal });
    expect(result).toMatchObject({ status: 'partial', findings: [{ title: 'Defect two' }],
      errors: [{ code: 'clawpatch_finding_unreadable', message: expect.stringContaining('one') }] });
  });
  it('preserves the host filesystem refusal when retained native state cannot be read', async () => {
    const f = await fixture();
    const failure = new PluginError({ code: 'plugin_path_unavailable', message: 'State is unavailable.' });
    await expect(runClawpatchReview({ exec: f.exec, fs: { ...f.fs, readFile: async () => { throw failure; } },
      cwd: f.directory, stateRelativePath: 'repository-a', signal: f.controller.signal })).rejects.toBe(failure);
  });
  it('preserves the isolation recovery error when the native review cannot start', async () => {
    const f = await fixture();
    // The host ExecService returns this failed termination when native launch recovery reports unavailable isolation.
    const diagnostic = { code: 'agent_isolation_unavailable', severity: 'error' as const,
      message: 'Native execution was unavailable; retry the command' };
    const runtime = await createClawpatchExecutionRunFactory().open({ kind: 'create', runId: 'process-refused', cwd: f.directory,
      profile: { pluginId: 'happier.review.clawpatch', localId: 'review' },
      input: { text: 'Review', structuredInput: { scope: 'repository', engines: {}, scmReviewScope: {
        scope: 'repository', status: 'supported', worktreeRoot: f.directory,
      } } },
    }, { agent: { id: 'clawpatch' }, signal: f.controller.signal, services: {
      exec: { ...f.exec, run: async () => ({ termination: {
        observed: { kind: 'failed', diagnostic }, requestedBy: { kind: 'none' },
      }, stdout: new Uint8Array(), stderr: new Uint8Array(), stdoutTruncated: false, stderrTruncated: false }) },
      fs: f.fs,
    } } as unknown as AgentExecutionRunRuntimeContextV1);
    try {
      const terminal = await new Promise<AgentExecutionRunEvent>(resolve => { runtime.watch(event => {
        if (event.kind === 'run-complete' || event.kind === 'run-failed') resolve(event);
      }); });
      expect(terminal).toMatchObject({ kind: 'run-failed', diagnostic });
    } finally { await runtime.dispose(); }
  });
  it.each([
    "error: EACCES: permission denied, mkdir '/home/owner/state'\n",
    // Started as another user, the launcher puts its own words on the same line.
    "agent_launch_failed stage=child_exit exitCode=1 signal=none: error: EACCES: permission denied, mkdir '/home/owner/state'\n",
  ])('names the separate user when clawpatch may not open its state: %s', async stderr => {
    const f = await fixture();
    await expect(runClawpatchReview({ exec: { ...f.exec, run: async () => ({
      termination: { observed: { kind: 'exit', exitCode: 1 }, requestedBy: { kind: 'none' } },
      stdout: new Uint8Array(), stderr: Buffer.from(stderr),
      stdoutTruncated: false, stderrTruncated: false,
    }) } as unknown as typeof f.exec, fs: f.fs, cwd: f.directory, stateRelativePath: 'repository-a', signal: f.controller.signal }))
      .rejects.toMatchObject({ code: 'clawpatch_review_failed', message: expect.stringMatching(/finish: EACCES: permission denied.*separate user/s) });
  });
  it('fails instead of completing when the native run failed and reviewed nothing', async () => {
    const f = await fixture('all-failed');
    const runtime = await createClawpatchExecutionRunFactory().open({ kind: 'create', runId: 'reviewed-nothing', cwd: f.directory,
      profile: { pluginId: 'happier.review.clawpatch', localId: 'review' },
      input: { text: 'Review', structuredInput: { scope: 'repository', engines: {}, scmReviewScope: {
        scope: 'repository', status: 'supported', worktreeRoot: f.directory,
      } } },
    }, { agent: { id: 'clawpatch' }, signal: f.controller.signal, services: { exec: f.exec, fs: f.fs } } as unknown as AgentExecutionRunRuntimeContextV1);
    try {
      const terminal = await new Promise<AgentExecutionRunEvent>(resolve => { runtime.watch(event => {
        if (event.kind === 'run-complete' || event.kind === 'run-failed') resolve(event);
      }); });
      expect(terminal).toMatchObject({ kind: 'run-failed', diagnostic: { code: 'clawpatch_review_failed' } });
    } finally { await runtime.dispose(); }
  });
  it('preserves native findings and reports process cleanup failure', async () => {
    const f = await fixture('success', undefined, true);
    const onCleanupFailure = vi.fn();
    const result = await runClawpatchReview({ exec: f.exec, fs: f.fs,
      cwd: f.directory, stateRelativePath: 'repository-a', signal: f.controller.signal, onCleanupFailure });
    expect(result).toMatchObject({ status: 'completed', findings: [expect.objectContaining({ id: expect.any(String) }), expect.objectContaining({ id: expect.any(String) })] });
    expect(onCleanupFailure).toHaveBeenCalledOnce();
  });
  it('refuses missing selected-account materialization despite an ambient Machine home', async () => {
    const f = await fixture();
    const runtime = await createClawpatchExecutionRunFactory().open({ kind: 'create', runId: 'missing-material', cwd: f.directory,
      profile: { pluginId: 'happier.review.clawpatch', localId: 'review' },
      runnerAgentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
      runnerConnectedAccountPurposes: ['openai-api-key'], launchEnvironment: { values: { CODEX_HOME: '/machine/codex' }, unset: [] },
      input: { text: 'Review', structuredInput: { scope: 'repository', engines: {}, scmReviewScope: { scope: 'repository', status: 'supported', worktreeRoot: f.directory } } },
    }, { agent: { id: 'clawpatch' }, signal: f.controller.signal, services: { exec: f.exec, fs: f.fs } } as unknown as AgentExecutionRunRuntimeContextV1);
    try {
      const terminal = await new Promise<AgentExecutionRunEvent>(resolve => { runtime.watch(event => {
        if (event.kind === 'run-complete' || event.kind === 'run-failed') resolve(event);
      }); });
      expect(terminal).toMatchObject({ kind: 'run-failed', diagnostic: { code: 'clawpatch_runner_account_unsupported' } });
      expect(f.commands).toEqual([]);
    } finally { await runtime.dispose(); }
  });
  it.each(['openai-api-key', 'kimi-code-api-key'])('uses the translated Codex %s configuration instead of Machine login', async purpose => {
    const f = await fixture();
    const runtime = await createClawpatchExecutionRunFactory().open({ kind: 'create', runId: purpose, cwd: f.directory,
      profile: { pluginId: 'happier.review.clawpatch', localId: 'review' },
      runnerAgentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
      runnerConnectedAccountPurposes: [purpose], runnerConnectedAccountMaterialization: { v: 1, kind: 'engineConfig', engineConfig: {
        modelProvider: 'selected', config: { 'model_providers.selected': { base_url: 'https://selected.example/v1', env_key: 'SELECTED_KEY', wire_api: 'responses' } },
      } },
      modelSelection: { modelId: 'selected-model' }, launchEnvironment: { values: { SELECTED_KEY: 'selected-key', CODEX_HOME: '/machine/codex' }, unset: ['OPENAI_API_KEY'] },
      input: { text: 'Review', structuredInput: { scope: 'repository', engines: {}, scmReviewScope: { scope: 'repository', status: 'supported', worktreeRoot: f.directory } } },
    }, { agent: { id: 'clawpatch' }, signal: f.controller.signal, services: { exec: f.exec, fs: f.fs } } as unknown as AgentExecutionRunRuntimeContextV1);
    try {
      const terminal = await new Promise<AgentExecutionRunEvent>(resolve => { runtime.watch(event => {
        if (event.kind === 'run-complete' || event.kind === 'run-failed') resolve(event);
      }); });
      expect(terminal.kind).toBe('run-complete');
      expect(f.configs).toContainEqual(expect.objectContaining({ provider: expect.objectContaining({ codexConfig: expect.objectContaining({ model_provider: 'selected', 'model_providers.selected.env_key': 'SELECTED_KEY' }) }) }));
      expect(JSON.stringify(f.configs)).not.toContain('selected-key');
      for (const environment of f.environments) expect(environment).toMatchObject({ SELECTED_KEY: 'selected-key' });
      expect(f.unsets).toEqual(f.commands.map(() => ['OPENAI_API_KEY']));
    } finally { await runtime.dispose(); }
  });
  // U9/F5 replaces the former blanket Provider refusal with the admitted runner route.
  it.each(['codex-account', 'claude-account', 'claude-api-key-account', 'claude-kimi-account', 'codex-provider', 'claude-provider'] as const)(
    'runs the selected model with the host-materialized %s route', async route => {
      const f = await fixture();
      const provider = route.startsWith('claude') ? 'claude' : 'codex';
      const modelProvider = 'happier_0123456789abcdef0123456789abcdef';
      const binding: AgentExecutionRunOpenRequest['providerBinding'] = route === 'codex-provider' ? {
        connectionId: 'selected-provider', upstream: { protocol: 'openai-responses', normalizedUrl: 'https://example.com/codex/v1', credential: 'apiKey' },
        model: { id: 'selected-model', name: 'Selected model' }, materialization: { v: 1, kind: 'engineConfig', engineConfig: {
          v: 1, modelProvider, config: { [`model_providers.${modelProvider}`]: {
            name: 'Happier provider', base_url: 'https://example.com/codex/v1', wire_api: 'responses',
            env_key: 'HAPPIER_CODEX_PROVIDER_API_KEY', requires_openai_auth: false, supports_websockets: false,
          }, model_context_window: 200000 },
        } },
      } : route === 'claude-provider' ? {
        connectionId: 'selected-provider', upstream: { protocol: 'anthropic', normalizedUrl: 'https://example.com', credential: 'apiKey' },
        model: { id: 'selected-model', name: 'Selected model' }, materialization: { v: 1, kind: 'spawnEnv' },
      } : undefined;
      const values = { CODEX_HOME: '/host/projected-codex', CLAUDE_CONFIG_DIR: '/host/projected-claude',
        CLAUDE_CODE_OAUTH_TOKEN: route === 'claude-account' ? 'fixture-subscription-token' : '',
        ANTHROPIC_API_KEY: route === 'claude-api-key-account' || route === 'claude-kimi-account' ? 'fixture-selected-key' : '',
        ANTHROPIC_AUTH_TOKEN: route === 'claude-provider' ? 'fixture-provider-token' : '',
        HAPPIER_CODEX_PROVIDER_API_KEY: route === 'codex-provider' ? 'fixture-provider-token' : '',
        ANTHROPIC_BASE_URL: route === 'claude-kimi-account' ? 'https://api.kimi.com/coding' : route === 'claude-provider' ? 'https://example.com' : '', OPENAI_API_KEY: 'must-be-unset' };
      const context = { agent: { id: 'clawpatch' }, requesterAccount: { accountId: 'alice' }, signal: f.controller.signal,
        services: { exec: f.exec, fs: f.fs } } as unknown as AgentExecutionRunRuntimeContextV1;
      const declaration = PLUGIN_MANIFEST.contributes.agents[0];
      const selectedRunner = declaration?.runnerAgents?.find(candidate =>
        candidate.providerProtocols.some(protocol => protocol === (provider === 'claude' ? 'anthropic' : 'openai-responses')));
      if (!selectedRunner) throw new Error('Review manifest does not declare the selected runner');
      const activation = await createPluginTestkit({ manifest: PLUGIN_MANIFEST, module: { activate } });
      onTestFinished(() => activation.dispose());
      const factory = activation.registration('agents', 'clawpatch')?.factory;
      if (!factory) throw new Error('Review manifest did not register the Clawpatch Agent');
      const agent = await factory({ plugin: { id: PLUGIN_MANIFEST.id, version: PLUGIN_MANIFEST.version },
        agent: { id: 'clawpatch' }, signal: f.controller.signal });
      const runtime = await agent.executionRuns?.open({ kind: 'create', runId: route, cwd: f.directory,
        profile: { pluginId: 'happier.review.clawpatch', localId: 'review' },
        runnerAgentTarget: selectedRunner.agentTarget,
        // Team-bound launches carry the selected model in the materialized binding,
        // without the legacy Provider-connection selection field.
        ...(!binding ? { modelSelection: { modelId: 'selected-model' } } : {}),
        ...(binding ? { providerBinding: binding } : {}), launchEnvironment: { values, unset: ['OPENAI_API_KEY'] },
        ...(!binding ? { runnerConnectedAccountPurposes: [route === 'codex-account' ? 'primary' : route === 'claude-api-key-account' ? 'model_upstream_api_key' : route === 'claude-kimi-account' ? 'kimi-code-api-key' : 'model_upstream'],
          runnerConnectedAccountMaterialization: provider === 'claude' ? { v: 1 as const, kind: 'spawnEnv' as const }
            : { v: 1 as const, kind: 'configFile' as const, rootPath: '/host/projected-codex', relativePaths: ['auth.json'] } } : {}),
        input: { text: 'Review', structuredInput: { scope: 'repository', engines: { clawpatch: { provider: provider === 'claude' ? 'codex' : 'claude', model: 'stale-model' } },
          scmReviewScope: { scope: 'repository', status: 'supported', worktreeRoot: f.directory } } },
      }, context);
      if (!runtime) throw new Error('Expected the registered Clawpatch Review runtime');
      try {
        const terminal = await new Promise<AgentExecutionRunEvent>(resolve => { runtime.watch(event => {
          if (event.kind === 'run-complete' || event.kind === 'run-failed') resolve(event);
        }); });
        expect(terminal.kind).toBe('run-complete');
        expect(f.commands.map(args => args[0])).toEqual(['init', 'map', 'review']);
        for (const args of f.commands.slice(1)) expect(args).toEqual(expect.arrayContaining(['--provider', provider, '--model', 'selected-model']));
        expect(f.unsets).toEqual(f.commands.map(() => ['OPENAI_API_KEY']));
        for (const environment of f.environments) expect(environment).toMatchObject({ ...values,
          ...(provider === 'claude' ? { CLAWPATCH_CLAUDE_AUTH_CONTEXT: 'host' } : {}) });
        if (route === 'codex-provider') {
          expect(f.configs).toHaveLength(2);
          for (const config of f.configs) {
            expect(config).toMatchObject({ review: { preservedNativeSetting: true }, provider: { name: 'codex', codexConfig: {
              model_provider: modelProvider, [`model_providers.${modelProvider}.base_url`]: 'https://example.com/codex/v1',
              [`model_providers.${modelProvider}.env_key`]: 'HAPPIER_CODEX_PROVIDER_API_KEY', model_context_window: 200000,
            } } });
            expect(JSON.stringify(config)).not.toContain('fixture-provider-token');
          }
        }
        expect(await readdir(join(f.state, 'findings'))).toContain('old.json');
      } finally { await runtime.dispose(); }
    });
  it('uses the admitted Thinking level when mapping and reviewing the repository', async () => {
    const f = await fixture();
    const runtime = await createClawpatchExecutionRunFactory().open({
      kind: 'create', runId: 'native-thinking', cwd: f.directory,
      profile: { pluginId: 'happier.review.clawpatch', localId: 'review' },
      runnerAgentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
      configuration: {
        mode: { value: null, updatedAtMs: 0 }, model: { value: null, updatedAtMs: 0 },
        permissionIntent: { value: null, updatedAtMs: 0 },
        options: { reasoning_effort: { value: 'high', updatedAtMs: 1 } },
      },
      input: { text: 'Review the repository', structuredInput: { scope: 'repository', engines: {},
        scmReviewScope: { scope: 'repository', status: 'supported', worktreeRoot: f.directory } } },
    }, { agent: { id: 'clawpatch' }, signal: f.controller.signal, services: {
      exec: f.exec, fs: f.fs,
    } } as unknown as AgentExecutionRunRuntimeContextV1);
    try {
      const terminal = await new Promise<AgentExecutionRunEvent>(resolve => { runtime.watch(event => {
        if (event.kind === 'run-complete' || event.kind === 'run-failed') resolve(event);
      }); });
      expect(terminal.kind).toBe('run-complete');
      expect(f.commands.filter(args => args[0] === 'map' || args[0] === 'review')).toEqual([
        expect.arrayContaining(['map', '--reasoning-effort', 'high']),
        expect.arrayContaining(['review', '--reasoning-effort', 'high']),
      ]);
    } finally { await runtime.dispose(); }
  });

  it.each([
    { workspaceWrites: 'deny', unset: ['clawpatch_codex_sandbox'], expected: 'read-only' },
    { workspaceWrites: 'allow', unset: [], expected: 'bypass' },
    { workspaceWrites: undefined, unset: [], expected: 'bypass' },
  ] as const)('binds the admitted $workspaceWrites policy to the native Codex sandbox', async ({ workspaceWrites, unset, expected }) => {
    const f = await fixture();
    const activation = await createPluginTestkit({ manifest: PLUGIN_MANIFEST, module: { activate } });
    try {
      const factory = activation.registration('agents', 'clawpatch')?.factory;
      if (!factory) throw new Error('Missing clawpatch reviewer registration');
      const agent = await factory({ plugin: { id: PLUGIN_MANIFEST.id, version: '0.0.0' }, agent: { id: 'clawpatch' }, signal: f.controller.signal });
      // Host OS/process services are the boundary; registered factory and finite flow remain real.
      const context = { agent: { id: 'clawpatch' }, signal: f.controller.signal, services: {
        exec: f.exec, fs: f.fs,
      } } as unknown as AgentExecutionRunRuntimeContextV1;
      const request: AgentExecutionRunOpenRequest = { kind: 'create', runId: 'native-write-policy', cwd: f.directory,
        profile: { pluginId: 'happier.review.clawpatch', localId: 'review' },
        configuration: { mode: { value: null, updatedAtMs: 0 }, model: { value: null, updatedAtMs: 0 },
          permissionIntent: { value: null, updatedAtMs: 0 }, options: {}, ...(workspaceWrites ? { workspaceWrites } : {}) },
        launchEnvironment: { values: { CLAWPATCH_CODEX_SANDBOX: 'bypass', NATIVE_REVIEW_MARKER: 'retained' }, unset: [...unset] },
        input: { text: 'Review the repository', structuredInput: { scope: 'repository',
          engines: { clawpatch: { provider: 'mock' } }, scmReviewScope: {
            scope: 'repository', status: 'supported', worktreeRoot: f.directory,
          } } } };
      const runtime = await agent.executionRuns!.open(request, context);
      try {
        const terminal = await new Promise<AgentExecutionRunEvent>(resolve => { runtime.watch(event => {
          if (event.kind === 'run-complete' || event.kind === 'run-failed') resolve(event);
        }); });
        expect(terminal.kind).toBe('run-complete');
        expect(f.commands.map(args => args[0])).toEqual(['init', 'map', 'review']);
        expect(f.unsets).toEqual(f.commands.map(() => [...unset]));
        for (const environment of f.environments) expect(environment).toMatchObject({
          CLAWPATCH_CODEX_SANDBOX: expected, NATIVE_REVIEW_MARKER: 'retained',
        });
      } finally { await runtime.dispose(); }
    } finally { await activation.dispose(); }
  });
  it('streams both native slice starts and completions before the finite result is available', async () => {
    let releaseReview = () => {};
    const reviewCompletion = new Promise<void>(resolve => { releaseReview = resolve; });
    const f = await fixture('success', reviewCompletion);
    const context = { agent: { id: 'clawpatch' }, signal: f.controller.signal, services: { exec: f.exec, fs: f.fs } } as unknown as AgentExecutionRunRuntimeContextV1;
    const runtime = await createClawpatchExecutionRunFactory().open({ kind: 'create', runId: 'live-progress', cwd: f.directory,
      profile: { pluginId: 'happier.review.clawpatch', localId: 'review' }, input: { text: 'Review the repository', structuredInput: {
        scope: 'repository', engines: { clawpatch: { provider: 'mock' } }, scmReviewScope: {
          scope: 'repository', status: 'supported', worktreeRoot: f.directory,
        },
      } } }, context);
    const events: AgentExecutionRunEvent[] = [];
    const terminal = new Promise<void>(resolve => { runtime.watch(event => {
      events.push(event); if (event.kind === 'run-complete' || event.kind === 'run-failed') resolve();
    }); });
    try {
      await vi.waitFor(() => {
        const progress = events.filter(event => event.kind === 'output-delta' && event.channel === 'reasoning');
        expect(progress).toHaveLength(4);
        expect(progress).toMatchObject([
          { text: expect.stringContaining('slice-a (1/2)') }, { text: expect.stringContaining('slice-a (1/2)') },
          { text: expect.stringContaining('slice-b (2/2)') }, { text: expect.stringContaining('slice-b (2/2)') },
        ]);
      });
      expect(events.some(event => event.kind === 'run-complete' || event.kind === 'run-failed'
        || (event.kind === 'output-delta' && event.channel === 'assistant'))).toBe(false);
    } finally {
      releaseReview();
      await terminal;
      await runtime.dispose();
    }
    expect(events.at(-1)?.kind).toBe('run-complete');
    const output = events.find(event => event.kind === 'output-delta' && event.channel === 'assistant');
    if (!output || output.kind !== 'output-delta') throw new Error('Missing canonical review result');
    expect(ReviewFindingsV2Schema.parse(JSON.parse(output.text)).findings).toHaveLength(2);
  });
  it.each(['success', 'failed'] as const)('publishes substantive native findings for host normalization when the native result is %s', async mode => {
    const engineId = mode === 'success' ? 'happier.review.clawpatch/clawpatch' : 'clawpatch';
    const f = await fixture(mode);
    const activation = await createPluginTestkit({ manifest: PLUGIN_MANIFEST, module: { activate } });
    const factory = activation.registration('agents', 'clawpatch')?.factory;
    if (!factory) throw new Error('Missing clawpatch reviewer registration');
    const agent = await factory({ plugin: { id: PLUGIN_MANIFEST.id, version: '0.0.0' }, agent: { id: 'clawpatch' }, signal: f.controller.signal });
    // Only host I/O services are substituted; the runtime, scope schema and adapter remain real.
    const context = { agent: { id: 'clawpatch' }, signal: f.controller.signal, services: {
      exec: f.exec, fs: f.fs,
      managedServices: { dependencies: { ensure: async () => ({ state: 'ready', id: 'review-executable', version: '0.8.4', sourceId: 'test' }) } },
    } } as unknown as AgentExecutionRunRuntimeContextV1;
    const request: AgentExecutionRunOpenRequest = { kind: 'create', runId: 'host-run', cwd: f.directory,
      profile: { pluginId: 'happier.review.clawpatch', localId: 'review' }, input: { text: 'Find lost writes', structuredInput: {
        reviewers: [{ kind: 'engine', engineId }], instructions: 'Find lost writes', scope: 'repository', engines: { [engineId]: { provider: 'mock' } },
        scmReviewScope: { kind: 'review_scm_scope.v1', scope: 'repository', status: 'supported', scmBackendId: 'git', scmMode: '.git',
          repositoryRoot: f.directory, worktreeRoot: f.directory, baseRef: { source: 'unavailable', ref: null },
          selectedPaths: [], committedPaths: [], uncommittedPaths: [], changedPaths: [], diagnostics: [],
          diff: { committedAvailable: false, uncommittedAvailable: false } },
      } } };
    const runtime = await agent.executionRuns!.open(request, context);
    const events: AgentExecutionRunEvent[] = [];
    await new Promise<void>(resolve => { runtime.watch(event => {
      events.push(event); if (event.kind === 'run-complete' || event.kind === 'run-failed') resolve();
    }); });
    expect(events.at(-1)?.kind).toBe('run-complete');
    const output = events.find(event => event.kind === 'output-delta' && event.channel === 'assistant');
    if (!output || output.kind !== 'output-delta') throw new Error('Missing canonical review output');
    const review = ReviewFindingsV2Schema.parse(JSON.parse(output.text));
    expect(review.reviewOutcome).toBe(mode === 'failed' ? 'partial' : 'complete');
    if (mode === 'failed') expect(review.overviewMarkdown).toContain('1 / 2');
    expect(review.findings[0]?.extensions?.['happier.review.clawpatch']).toMatchObject({
      nativeFindingId: 'one', featureId: 'slice-a', confidence: 'high', reproduction: 'Run two concurrent writes.',
    });
    expect(f.commands.at(-1)).toContain('--prompt-file');
    expect(f.commands.at(-1)).toEqual(expect.arrayContaining(['--provider', 'mock']));
    await runtime.dispose();
    await activation.dispose();
  });
  it('reviews the native pending queue and joins only the selected run IDs to full finding evidence', async () => {
    const f = await fixture(); const result = await f.run();
    expect(f.selected()).toEqual(['slice-a', 'slice-b']);
    expect(result.status).toBe('completed');
    expect(result.findings).toHaveLength(2);
    expect(result.findings[0]).toMatchObject({ id: 'clawpatch-1', filePath: 'slice-a.ts', startLine: 4, severity: 'blocker',
      summary: 'The write is lost before commit.', suggestion: 'Commit before returning.' });
    expect(result.findings[0]?.confidence).toBeUndefined();
    expect(result.findingEvidence[0]).toMatchObject({ runId: 'native-run', featureId: 'slice-a', confidence: 'high',
      reproduction: 'Run two concurrent writes.', suggestedRegressionTest: 'Run concurrent writers.' });
    expect(f.commands.map(args => args[0])).toEqual(['init', 'map', 'review']);
    expect(await readdir(join(f.state, 'findings'))).toContain('old.json');
  });
  it('refuses counts-only success without the full native run record', async () => {
    const f = await fixture('counts-only'); await expect(f.run()).rejects.toThrow();
  });
  it('retains substantive evidence from a failed native run without calling it a clean review', async () => {
    const f = await fixture('failed'); const result = await f.run();
    expect(result.status).toBe('partial'); expect(result.findings).toHaveLength(1);
    expect(result.errors).toEqual([{ message: 'provider unavailable', code: 'provider-failed' }]);
  });
});
