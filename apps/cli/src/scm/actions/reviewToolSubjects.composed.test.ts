import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { createActionExecutor } from '@happier-dev/protocol/actions';
import { ExecutionRunStartRequestSchema, ReviewStartInputSchema } from '@happier-dev/protocol';
import { ReviewRoundBindingV1Schema } from '@happier-dev/protocol/reviews/reviewArtifactV1';
import { projectNativeJsonValueForTransport } from '@happier-dev/protocol/json/strictJsonValue';
import { ScmComparisonCaptureOutputSchema } from '@happier-dev/protocol/scm/diffSummary';
import type { PluginServices } from '@happier-dev/plugin-sdk';
import type { AgentExecutionRunEvent, AgentRuntimeContext } from '@happier-dev/plugin-sdk/agents/runtime';
import type { PluginProcessOutput } from '@happier-dev/plugin-sdk/exec';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { reviewStartExecutionRunCompletion } from '../../../../../packages/protocol/src/actions/specs/executionRunCompletion';
import { createInMemoryReviewRecordPortV1 } from '../../../../../packages/protocol/src/reviews/reviewArtifactV1.testkit';
import { GITHUB_TRIAGE_DETAIL_ACTION_IDS_V1 } from '../../../../../packages/plugins/scm-github/src/triage/contribution.js';
import { GITHUB_PLUGIN_ID } from '../../../../../packages/plugins/scm-github/src/observations/githubProviderContracts.js';
import { createGitBackend } from '../../../../../packages/plugins/scm-git/src/backend';
import { runWithRealGitScmRuntime } from '../../../../../packages/plugins/scm-git/src/testkit/scmRuntime.test-support';
import { CODERABBIT_PLUGIN } from '../../../../../packages/plugins/review-coderabbit/src/manifest';
import * as deepsecModule from '../../../../../packages/plugins/review-deepsec/src/index';
import * as roborevModule from '../../../../../packages/plugins/review-panels/src/manifest';
import * as clawpatchModule from '../../../../../packages/plugins/review-slices/src/index';
import selectedReview from '../../../../../packages/plugins/review-panels/src/agent/reviews/fixtures/selected-review.json';
import { ReviewProfile } from '@/agent/executionRuns/profiles/review/ReviewProfile';
import { createReviewRunCommentService } from '@/agent/executionRuns/profiles/review/reviewComments';
import { resolveExecutionRunRuntimeBackendTarget } from '@/agent/runtime/bridges/executionRun/backendTargets';
import { applyExecutionRunAction } from '@/agent/runtime/bridges/executionRun/executionRunApplyAction';
import type { ExecutionRunState } from '@/agent/runtime/bridges/executionRun/executionRunTypes';
import type { VoiceAgentManager } from '@/agent/voice/agent/VoiceAgentManager';
import { createExecutionRunDiagnosticError, projectExecutionRunError } from '@/agent/runtime/bridges/executionRun/errors';
import { resolveReviewScmScope } from '@/agent/reviews/scope/resolve';
import { createPluginFileSystemService } from '@/plugins/runtime/invocation/services/filesystem';
import { createUnavailablePluginServices } from '@/plugins/runtime/invocation/services/unavailable';
import { runWithScmAccountScope } from '@/scm/accountScope';
import { createScmBackendRegistry } from '@/scm/registry';
import { createLocalScmRepositoryFixture, runScmExecutable } from '@/testkit/scm/scmBackendContractFixtures';
import { executeScmActionOperation } from './executeScmActionOperation';
import type { ReadPullRequestComparisonPage } from '../comparisons/readPullRequestComparisonPage';
import { deleteCapturedScmComparison } from '../comparisons/captureScmComparison';

const TOOLS = {
  coderabbit: { manifest: CODERABBIT_PLUGIN.manifest, module: { activate: CODERABBIT_PLUGIN.activate } },
  deepsec: { manifest: deepsecModule.PLUGIN_MANIFEST, module: { activate: deepsecModule.activate } },
  clawpatch: { manifest: clawpatchModule.PLUGIN_MANIFEST, module: { activate: clawpatchModule.activate } },
  roborev: { manifest: roborevModule.PLUGIN_MANIFEST, module: { activate: roborevModule.activate } },
};
type Tool = keyof typeof TOOLS;
/** The profile the inventory selects for a whole-repository DeepSec review. */
const DEEPSEC_AUDIT_PROFILE = `${deepsecModule.PLUGIN_MANIFEST.id}/repository-security-audit`;

type Checkout = Readonly<{ root: string; tracked: string; base: string;
  git: (...args: string[]) => string; write: (path: string, text: string) => Promise<void> }>;

/**
 * One start as a person makes it: the start sheet's `review.start` input, the real capture, Review preparation and
 * registered tool. Only the vendor process and the Machine transport are substituted.
 */
async function startReview(tool: Tool, subject: Readonly<Record<string, unknown>>, arrange: (checkout: Checkout) => Promise<void>,
  readPullRequestComparisonPage?: ReadPullRequestComparisonPage,
  vendor: Readonly<{ codeRabbitEvents?: readonly Readonly<Record<string, unknown>>[]; stderr?: (args: readonly string[]) => string | undefined;
    signedInAgents?: readonly string[]; options?: Readonly<Record<string, unknown>>; clawpatchSlices?: readonly string[];
    clawpatchFailureCode?: string; beforeNewRound?: (checkout: Checkout) => Promise<void> }> = {}) {
  return runWithScmAccountScope(`review-tool-${tool}`, () => runWithRealGitScmRuntime(async () => {
    const fixture = createLocalScmRepositoryFixture({ executable: 'git', repoMode: '.git', prefix: `review-tool-${tool}-` });
    const root = fixture.rootPath;
    const registry = createScmBackendRegistry([createGitBackend()]);
    const captures = new Set<string>();
    const activation = await createPluginTestkit(TOOLS[tool]);
    try {
      const checkout: Checkout = { root, tracked: fixture.trackedPath, base: fixture.headCommit,
        git: (...args) => runScmExecutable(root, 'git', args).trim(), write: (path, text) => writeFile(join(root, path), text) };
      await arrange(checkout);
      let request: ReturnType<typeof ExecutionRunStartRequestSchema.parse> | undefined;
      const records = createInMemoryReviewRecordPortV1();
      const executor = createActionExecutor({ reviewRecords: () => records,
        resolveApiTokenGrantSessionMachineId: async () => 'review-machine',
        scmActionExecute: async ({ actionId, input }) => {
          const result = await executeScmActionOperation({ actionId, input, workingDirectory: root, registry, readPullRequestComparisonPage,
            authorizeSession: async id => id === 'review-session' });
          const captured = ScmComparisonCaptureOutputSchema.safeParse(result);
          if (captured.success && captured.data.success) captures.add(captured.data.comparison.id);
          return result;
        },
        reviewEnginesList: async () => ({ items: [{ value: tool, label: tool, ...(subject.scope === 'repository' && tool === 'deepsec'
          ? { profileId: DEEPSEC_AUDIT_PROFILE, profileSourceCustody: { kind: 'development', registeredRootId: 'review-tools' } } : {}) }] }),
        executionRunStart: async (_sessionId, input) => {
          request = ExecutionRunStartRequestSchema.parse(input);
          return { runId: 'review-run', callId: 'call', sidechainId: 'sidechain' };
        },
      });
      const reviewerOptions = vendor.options ?? (tool === 'deepsec' ? { confirmedCostWarning: true } : undefined);
      const started = await executor.execute('review.start', { sessionId: 'review-session', cwd: root,
        instructions: 'Review this change.', base: { kind: 'none' }, ...subject,
        reviewers: [{ kind: 'engine', engineId: tool,
          ...(reviewerOptions ? { options: reviewerOptions } : {}) }] }, { surface: 'ui' });
      if (!started.ok || !request) throw new Error(JSON.stringify(started));
      const { id } = TOOLS[tool].manifest;
      let runId = 'review-run';
      if (vendor.beforeNewRound) {
        const firstInput = ReviewStartInputSchema.parse(request.intentInput);
        const binding = ReviewRoundBindingV1Schema.parse(firstInput.reviewRound);
        const backendTarget = request.backendTarget ? resolveExecutionRunRuntimeBackendTarget(request.backendTarget) : null;
        if (!backendTarget || !firstInput.reviewReviewerId) throw new Error('Review start did not select a reviewer');
        const retained: ExecutionRunState = { runId, callId: 'call', sidechainId: 'sidechain', sessionId: 'review-session', depth: 0,
          intent: 'review', backendId: tool, backendTarget,
          instructions: request.instructions ?? '', intentInput: firstInput, startedAtMs: 1, status: 'succeeded',
          permissionMode: 'read_only', retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'streaming',
        };
        await records.settle({ ...binding, outcome: 'completed', finishedAt: 2, runs: [],
          reviewerOutcomes: [{ key: firstInput.reviewReviewerId, outcome: 'completed', reviewOutcome: 'complete',
            materialization: { kind: 'complete' } }] });
        await vendor.beforeNewRound(checkout);
        const execute = Object.assign(async () => { throw new Error('Unexpected review comment request'); },
          { createBatch: async () => { throw new Error('Unexpected review comment batch'); } });
        const result = await applyExecutionRunAction({ runId, params: { actionId: 'review.new_round', input: {} },
          runs: new Map([[runId, retained]]), controllers: new Map(), parentProvider: 'claude', voiceAgentManager: {} as VoiceAgentManager,
          reviewComments: createReviewRunCommentService({ cwd: root, scope: { workspace: { machineId: 'review-machine', path: root } },
            execute, reviewRecords: records }),
          startRun: async input => {
            request = ExecutionRunStartRequestSchema.parse({ ...request, intentInput: input.intentInput });
            const nextInput = ReviewStartInputSchema.parse(request.intentInput);
            if (nextInput.comparisonId) captures.add(nextInput.comparisonId);
            runId = 'next-review-run';
            return { runId, callId: 'next-call', sidechainId: 'next-sidechain' };
          },
        });
        expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { runId: 'next-review-run',
          reviewRound: { reviewId: binding.reviewId, roundOrdinal: 2 } } });
      }
      const prepared = await ReviewProfile.prepareStartParams!({ request, cwd: root, sessionId: 'review-session',
        resolveReviewScmScope: input => resolveReviewScmScope({ ...input, registry }) });

      const commands: string[][] = [];
      let deepsecFiles: string[] | undefined;
      let clawpatchReviewedSlices: string[] = [];
      const encoder = new TextEncoder();
      const processResult = (stdout = '') => ({ stdout: encoder.encode(stdout), stderr: new Uint8Array(),
        stdoutTruncated: false, stderrTruncated: false,
        termination: { observed: { kind: 'exit' as const, exitCode: 0 }, requestedBy: { kind: 'none' as const } } });
      let deepsecGuidance: string | undefined;
      const run: PluginServices['exec']['run'] = async ({ args = [] }) => {
        commands.push([...args]);
        const stderr = vendor.stderr?.(args);
        if (stderr !== undefined) return { ...processResult(), stderr: encoder.encode(stderr),
          termination: { observed: { kind: 'exit' as const, exitCode: 1 }, requestedBy: { kind: 'none' as const } } };
        if (tool === 'clawpatch' && args[0] === 'map' && vendor.clawpatchSlices) {
          const features = join(args[args.indexOf('--state-dir') + 1]!, 'features');
          await mkdir(features, { recursive: true });
          for (const featureId of vendor.clawpatchSlices) {
            await writeFile(join(features, `${featureId}.json`), JSON.stringify({ schemaVersion: 1, featureId, status: 'pending' }));
          }
          return processResult(JSON.stringify({ features: vendor.clawpatchSlices.length }));
        }
        if (tool === 'deepsec' && args[0] === 'export') {
          await writeFile(args[args.indexOf('--out') + 1]!, '[]');
          return processResult();
        }
        if (args[1] === 'list') return processResult(JSON.stringify([{ id: 3, job_type: 'synthesis' }]));
        if (args[1] === 'show') return processResult(JSON.stringify(selectedReview));
        return processResult();
      };
      const spawn = (async ({ args = [], env }: Parameters<PluginServices['exec']['spawn']>[0]) => {
        commands.push([...args]);
        let listener: ((chunk: PluginProcessOutput) => void) | undefined;
        const completion = (vendor.codeRabbitEvents ?? [{ type: 'complete', status: 'review_completed', outcome: 'completed', findings: 0 }])
          .map(event => `${JSON.stringify(event)}\n`).join('');
        return { dispose: async () => {},
          onOutput(callback: typeof listener) { listener = callback; return { dispose() {} }; },
          async wait() {
            if (tool === 'deepsec' && args[0] === 'process') {
              // DeepSec puts this file of its project into every prompt.
              deepsecGuidance = await readFile(
                join(env!.DEEPSEC_DATA_ROOT!, args[args.indexOf('--project-id') + 1]!, 'INFO.md'), 'utf8').catch(() => undefined);
              const list = args.indexOf('--files-from');
              if (list >= 0) deepsecFiles = (await readFile(args[list + 1]!, 'utf8')).split('\n').filter(Boolean);
              return processResult();
            }
            if (tool === 'clawpatch' && args[0] === 'review' && vendor.clawpatchSlices) {
              const selection = args.indexOf('--feature-list');
              const limit = args.indexOf('--limit');
              clawpatchReviewedSlices = selection >= 0
                ? (await readFile(args[selection + 1]!, 'utf8')).trim().split('\n')
                : vendor.clawpatchSlices.slice(0, limit >= 0 ? Number(args[limit + 1]) : 1);
              const runs = join(args[args.indexOf('--state-dir') + 1]!, 'runs');
              await mkdir(runs, { recursive: true });
              const nativeCode = vendor.clawpatchFailureCode;
              await writeFile(join(runs, 'native-run.json'), JSON.stringify({
                schemaVersion: 1, runId: 'native-run', command: 'review', status: nativeCode ? 'failed' : 'completed',
                startedAt: '2026-11-17T00:00:00Z', claimedFeatureIds: clawpatchReviewedSlices, findingIds: [],
                errors: nativeCode ? clawpatchReviewedSlices.map(() => ({ code: nativeCode, message: 'provider unavailable' })) : [],
              }));
              if (nativeCode) return { ...processResult(),
                stderr: encoder.encode('clawpatch review start run=native-run features=1 jobs=1\n'),
                termination: { observed: { kind: 'exit' as const, exitCode: 1 }, requestedBy: { kind: 'none' as const } } };
              return processResult(JSON.stringify({ run: 'native-run' }));
            }
            listener?.({ sequence: 0, stream: 'stdout', data: encoder.encode(completion) });
            return processResult(completion);
          } };
      }) as unknown as PluginServices['exec']['spawn'];
      const signal = new AbortController().signal;
      const unavailable = createUnavailablePluginServices();
      const services: PluginServices = { ...unavailable, availability: () => ({ status: 'available' }),
        fs: { ...unavailable.fs, ...createPluginFileSystemService({ signal, isOccurrenceCurrent: () => true,
          roots: { pluginData: join(tmpdir(), `review-tool-data-${process.pid}`), workspace: root, projects: new Map() } }) },
        connectedAccounts: { ...unavailable.connectedAccounts, resolveSelection: async () => ({ credentialSource: 'machineLogin' }) },
        exec: { ...unavailable.exec, run, spawn,
          agentCli: { checkReadiness: async () => ({ launchable: (vendor.signedInAgents ?? ['codex']).map(agentId => ({ agentId })) }) },
          systemTools: { resolve: async () => ({ executable: { kind: 'systemTool', id: 'deepsec-cli' }, executablePath: '/native/deepsec' }) } },
      };
      const agent = await activation.registration('agents', tool)!.factory!({
        plugin: { id, version: '0.0.0' }, agent: { id: tool }, signal });
      const opened = await agent.executionRuns!.open({ kind: 'create', runId, cwd: root,
        profile: { pluginId: id, localId: request.profileId?.split('/').at(-1) ?? 'review' },
        input: { text: request.instructions ?? '', structuredInput: projectNativeJsonValueForTransport(prepared?.intentInput) } }, {
        plugin: { id, version: '0.0.0' }, contribution: { id: tool, qualifiedId: `${id}/agents/${tool}` },
        surface: 'agent', signal, agent: { id: tool }, services } as unknown as AgentRuntimeContext);
      const events: AgentExecutionRunEvent[] = [];
      opened.watch(event => events.push(event));
      await vi.waitFor(() => expect(['run-complete', 'run-failed']).toContain(events.at(-1)?.kind));
      await opened.dispose();
      const terminal = events.at(-1);
      // What the person reads on the failed Run and its Review round.
      const runError = terminal?.kind === 'run-failed' && terminal.diagnostic
        ? projectExecutionRunError(createExecutionRunDiagnosticError(terminal.diagnostic, 1, tool)) : undefined;
      const failure = runError?.message;
      const actionFailure = runError ? reviewStartExecutionRunCompletion.terminal(started.result,
        reviewStartExecutionRunCompletion.launched(started.result).runs.map(launch => ({ ...launch,
          outcome: { kind: 'failed', code: runError.code },
        }))) : undefined;
      // The Run's own reading of the document, as the host does it once the reviewer completed.
      const document = events.flatMap(event => event.kind === 'output-delta' && event.channel === 'assistant' ? [event.text] : []).join('');
      const completion = terminal?.kind === 'run-complete' ? ReviewProfile.onBoundedComplete({ rawText: document, finishedAtMs: 2,
        start: { runId, callId: 'call', sidechainId: 'sidechain', intent: 'review', backendId: tool,
          backendTarget: { kind: 'agent', identity: { pluginId: id, localId: tool } }, startedAtMs: 1,
          intentInput: prepared?.intentInput } } as Parameters<typeof ReviewProfile.onBoundedComplete>[0]) : undefined;
      return { root, terminal, failure, completion, actionFailure, deepsecFiles, deepsecGuidance, clawpatchReviewedSlices, commands,
        // What an ordinary Agent is asked to review for the same start.
        prompt: ReviewProfile.buildPrompt({ instructions: request.instructions ?? '', intentInput: prepared?.intentInput }),
        reviewed: commands.find(args => args[0] === 'review' || args[0] === 'process') };
    } finally {
      await activation.dispose();
      for (const comparisonId of captures) await deleteCapturedScmComparison({ cwd: root, sessionId: 'review-session', comparisonId });
      await rm(join(tmpdir(), `review-tool-data-${process.pid}`), { recursive: true, force: true });
      await rm(root, { recursive: true, force: true });
    }
  }));
}

/** The start sheet's subjects, exactly as its "What to review" field writes them. */
const PENDING = { changeType: 'uncommitted' };
const UNSTAGED = { changeType: 'uncommitted', source: { kind: 'workingTree', area: 'pending' } };
const STAGED = { changeType: 'uncommitted', source: { kind: 'workingTree', area: 'included' } };
const ALL = { changeType: 'all' };
const branch = { changeType: 'committed', base: { kind: 'branch', baseBranch: 'review-base' } };

/** An ordinary half-finished change: one file staged, one edited, one new, one deleted. */
async function editCheckout({ root, tracked, git, write }: Checkout) {
  await write('staged.ts', 'before\n');
  await write('removed.ts', 'before\n');
  git('add', '--', 'staged.ts', 'removed.ts');
  git('commit', '-m', 'second file');
  await write('staged.ts', 'staged change\n');
  git('add', '--', 'staged.ts');
  await write(tracked, 'edited\n');
  await write('new.ts', 'new file\n');
  await rm(join(root, 'removed.ts'));
}

async function commitBranch({ tracked, base, git, write }: Checkout) {
  git('branch', 'review-base', base);
  await write(tracked, 'committed on the branch\n');
  git('add', '--', tracked);
  git('commit', '-m', 'branch change');
  await write('notes.txt', 'unrelated\n');
  git('add', '--', 'notes.txt');
}

describe('review tools with the start sheet\'s subjects', () => {
  it.each([['pending', PENDING], ['all', ALL]] as const)('reviews the %s changes of the open checkout', async (_name, subject) => {
    const coderabbit = await startReview('coderabbit', subject, editCheckout);
    expect(coderabbit.terminal).toMatchObject({ kind: 'run-complete' });
    // CodeRabbit leaves new files out unless it is asked for them.
    expect(coderabbit.reviewed).toEqual(['review', '--agent', '--dir', coderabbit.root, '--uncommitted', '--include-untracked']);

    const deepsec = await startReview('deepsec', subject, editCheckout);
    expect(deepsec.terminal).toMatchObject({ kind: 'run-complete' });
    // Every reviewer gets the same files, staged or not. DeepSec reads files, so a deleted one has nothing to read.
    expect(deepsec.deepsecFiles).toEqual(expect.arrayContaining(['new.ts', 'staged.ts']));
    expect(deepsec.deepsecFiles).not.toContain('removed.ts');
    for (const path of ['staged.ts', 'new.ts', 'removed.ts']) expect(deepsec.prompt).toContain(path);

    const roborev = await startReview('roborev', subject, editCheckout);
    expect(roborev.terminal).toMatchObject({ kind: 'run-complete' });
    expect(roborev.reviewed?.slice(0, 2)).toEqual(['review', '--dirty']);
  }, 60_000);

  it.each(['coderabbit', 'deepsec', 'roborev'] as const)('reviews pending changes with %s when all of them are staged', async tool => {
    const staged = await startReview(tool, PENDING, async ({ tracked, git, write }) => {
      await write(tracked, 'staged\n');
      git('add', '--', tracked);
    });
    expect(staged.failure).toBeUndefined();
    expect(staged.terminal).toMatchObject({ kind: 'run-complete' });
  }, 60_000);

  it.each(['coderabbit', 'deepsec', 'roborev'] as const)('reviews staged changes with %s only when nothing else is pending', async tool => {
    const alone = await startReview(tool, STAGED, async ({ tracked, git, write }) => {
      await write(tracked, 'staged\n');
      git('add', '--', tracked);
    });
    expect(alone.terminal).toMatchObject({ kind: 'run-complete' });
    const mixed = await startReview(tool, STAGED, editCheckout);
    expect(mixed.failure).toMatch(/Choose Pending changes/);
    expect(mixed.reviewed).toBeUndefined();
  }, 60_000);

  it.each([
    ['coderabbit', 'direct start'], ['roborev', 'direct start'], ['deepsec', 'direct start'],
    ['coderabbit', 'New round'], ['roborev', 'New round'], ['deepsec', 'New round'],
  ] as const)('keeps %s within the explicit unstaged-only scope on %s', async (tool, entryPoint) => {
    const stage = async ({ git, write }: Checkout) => {
      await write('staged.ts', 'staged fault\n');
      git('add', '--', 'staged.ts');
    };
    let unstagedPath: string | undefined;
    const result = await startReview(tool, UNSTAGED, async checkout => {
      unstagedPath = checkout.tracked;
      await checkout.write(checkout.tracked, 'unstaged fault\n');
      if (entryPoint === 'direct start') await stage(checkout);
    }, undefined, entryPoint === 'New round' ? { beforeNewRound: stage } : {});
    if (tool === 'deepsec') {
      expect(result.terminal).toMatchObject({ kind: 'run-complete' });
      expect(result.deepsecFiles).toEqual([unstagedPath]);
    } else {
      expect(result.terminal).toMatchObject({ kind: 'run-failed' });
      expect(result.failure).toContain(`${tool === 'coderabbit' ? 'CodeRabbit' : 'RoboRev'} reviews staged and unstaged changes together. Choose Pending changes, or another reviewer.`);
      expect(result.reviewed).toBeUndefined();
    }
  }, 60_000);

  it.each(['coderabbit', 'roborev'] as const)('reviews unstaged-only changes with %s when there are no staged changes', async tool => {
    const result = await startReview(tool, UNSTAGED, async ({ tracked, write }) => {
      await write(tracked, 'unstaged fault\n');
    });
    expect(result.terminal).toMatchObject({ kind: 'run-complete' });
  }, 60_000);

  it('reviews a branch while unrelated changes are uncommitted', async () => {
    const coderabbit = await startReview('coderabbit', branch, commitBranch);
    expect(coderabbit.terminal).toMatchObject({ kind: 'run-complete' });
    expect(coderabbit.reviewed).toEqual(expect.arrayContaining(['--committed', '--base-commit']));
    const deepsec = await startReview('deepsec', branch, commitBranch);
    expect(deepsec.terminal).toMatchObject({ kind: 'run-complete' });
    expect(deepsec.deepsecFiles).toHaveLength(1);
    const roborev = await startReview('roborev', branch, commitBranch);
    expect(roborev.terminal).toMatchObject({ kind: 'run-complete' });
    expect(roborev.reviewed?.[1]).toBe('--sha');
  }, 60_000);

  it.each(['coderabbit', 'deepsec', 'roborev'] as const)('reviews a checked-out pull request with %s, and says so when it is not checked out', async tool => {
    const locator = { providerId: 'github', repository: 'owner/repo', number: 17 };
    // The sheet carries the forge's changed-files Action; its transport answers below.
    const sourceAction = { action: { pluginId: GITHUB_PLUGIN_ID, localId: GITHUB_TRIAGE_DETAIL_ACTION_IDS_V1.listChangedFiles }, input: {} };
    const start = (checkedOut: boolean) => {
      let endpoints = { before: '', head: '', path: '' };
      return startReview(tool, { source: { kind: 'pullRequest', locator: { ...locator, sourceAction } } }, async ({ tracked, base, git, write }) => {
        await write(tracked, 'pull request change\n');
        git('commit', '--all', '-m', 'pull request change');
        endpoints = { before: base, head: git('rev-parse', 'HEAD'), path: tracked };
        if (!checkedOut) git('commit', '--allow-empty', '-m', 'something else is checked out');
      }, async ({ projection }) => projection === 'head' ? { kind: 'pullRequestHead', locator, headOid: endpoints.head } : {
        kind: 'changedFiles', omittedRowCount: 0, projectionTruncated: false,
        rows: [{ path: endpoints.path, status: 'modified', diffAvailable: true,
          evidence: { state: 'available', patch: '@@ -1 +1 @@\n-before\n+pull request change\n' } }],
        comparison: { locator, beforeOid: endpoints.before, baseOid: endpoints.before, headOid: endpoints.head,
          totalFileCount: 1, enumeratedFileCount: 1, freshness: 'current', inventory: 'complete', content: 'complete', reasons: [] },
      });
    };
    expect((await start(true)).terminal).toMatchObject({ kind: 'run-complete' });
    // RoboRev reads the pull request's own commits, so it does not need them checked out.
    const elsewhere = await start(false);
    if (tool === 'roborev') expect(elsewhere.terminal).toMatchObject({ kind: 'run-complete' });
    else expect(elsewhere.failure).toMatch(/checked out/);
  }, 60_000);

  it.each([
    ['roborev', PENDING, { stderr: args => args[1] === 'show' ? JSON.stringify({ error: { code: 'runtime',
      message: 'job 3 has no review: it failed: codex: 401 Unauthorized' } }) : undefined }, /401 Unauthorized/],
    ['roborev', PENDING, { stderr: args => args[0] === 'review' ? 'Error: no agent is installed\n' : undefined }, /no agent is installed/],
    ['clawpatch', { scope: 'repository' }, { stderr: args => args[0] === 'map' ? 'clawpatch map start\nerror: codex is not signed in\n' : undefined }, /codex is not signed in/],
    ['deepsec', PENDING, { signedInAgents: [] }, /Claude or Codex/],
  ] satisfies [Tool, Record<string, unknown>, NonNullable<Parameters<typeof startReview>[4]>, RegExp][])('says why %s could not run (%#)', async (tool, subject, vendor, reason) => {
    expect((await startReview(tool, subject, editCheckout, undefined, vendor)).failure).toMatch(reason);
  }, 60_000);

  it('completes a DeepSec review without a legacy charge response', async () => {
    const result = await startReview('deepsec', PENDING, editCheckout, undefined, { options: {} });
    expect(result.terminal).toMatchObject({ kind: 'run-complete' });
  }, 60_000);

  it('returns the native Clawpatch error code in the Action outcome', async () => {
    const result = await startReview('clawpatch', { scope: 'repository' }, editCheckout, undefined, {
      options: { featureIds: ['slice-a'] }, clawpatchSlices: ['slice-a'], clawpatchFailureCode: 'provider-failed',
    });
    expect(result.failure).toContain('provider unavailable');
    expect(result.actionFailure).toMatchObject({ perEngineOutcome: [{ outcome: 'failed', errorCode: 'provider-failed' }] });
  }, 60_000);

  it('keeps what CodeRabbit found before it was interrupted, as a partial review', async () => {
    const interrupted = await startReview('coderabbit', PENDING, editCheckout, undefined, { codeRabbitEvents: [{ type: 'finding', severity: 'major',
      fileName: 'new.ts', startLine: 1, title: 'Validate redirect', comment: 'The redirect is not checked.' }] });
    expect(interrupted.completion).toMatchObject({ status: 'succeeded', structuredMeta: { kind: 'review_findings.v2', payload: {
      reviewOutcome: 'partial', findings: [{ title: 'Validate redirect', filePath: 'new.ts', startLine: 1 }] } } });
    const nothingFound = await startReview('coderabbit', PENDING, editCheckout, undefined, { codeRabbitEvents: [] });
    expect(nothingFound.terminal).toMatchObject({ kind: 'run-failed' });
  }, 60_000);

  it('hands DeepSec the instructions of the review', async () => {
    expect((await startReview('deepsec', PENDING, editCheckout)).deepsecGuidance).toContain('Review this change.');
  }, 60_000);

  it.each([
    { name: 'untouched', options: undefined, slices: ['slice-a', 'slice-b'], outcome: 'complete' },
    { name: 'cleared', options: { featureIds: [] }, slices: ['slice-a', 'slice-b'], outcome: 'complete' },
    { name: 'selected', options: { featureIds: ['slice-b'] }, slices: ['slice-b'], outcome: 'partial' },
  ])('reviews the intended Hunt slices when the selection is $name', async ({ options, slices, outcome }) => {
    const result = await startReview('clawpatch', { scope: 'repository' }, editCheckout, undefined, {
      options, clawpatchSlices: ['slice-a', 'slice-b'],
    });
    expect(result.completion).toMatchObject({ status: 'succeeded', structuredMeta: { kind: 'review_findings.v2', payload: {
      reviewOutcome: outcome,
    } } });
    expect(result.clawpatchReviewedSlices).toEqual(slices);
  }, 60_000);

  it('starts a whole-repository review with the tools that read a repository', async () => {
    const repository = { scope: 'repository' };
    const clawpatch = await startReview('clawpatch', repository, editCheckout);
    expect(clawpatch.commands[0]).toEqual(expect.arrayContaining(['init', '--root', clawpatch.root]));
    const deepsec = await startReview('deepsec', repository, editCheckout);
    expect(deepsec.commands[0]?.[0]).toBe('scan');
  }, 60_000);
});
