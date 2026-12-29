import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { readSessionRuntimeFailureCause } from '@happier-dev/plugin-sdk/sessions';
import type { AgentExecutionRunEvent, AgentExecutionRunOpenRequest, AgentRuntimeContext } from '@happier-dev/plugin-sdk/agents/runtime';
import type { PluginServices } from '@happier-dev/plugin-sdk';
import type { PluginProcessOutput, PluginProcessObservedTermination } from '@happier-dev/plugin-sdk/exec';
import { describe, expect, it, vi } from 'vitest';

import { activate } from './activate.js';
import { PLUGIN_MANIFEST } from './manifest.js';

const finding = { type: 'finding', severity: 'major', fileName: 'src/auth.ts', startLine: 10, endLine: 12,
  title: 'Validate redirect', comment: 'An unchecked redirect allows an attacker-controlled destination.', codegenInstructions: 'Check the redirect against the allowlist.' };
const complete = { type: 'complete', status: 'review_completed', outcome: 'completed', findings: 0 };

function request(options: Record<string, unknown> = {}, scope: Record<string, unknown> = {}, engineId = 'coderabbit'): Extract<AgentExecutionRunOpenRequest, { kind: 'create' }> {
  return { kind: 'create', runId: 'run-1', cwd: '/workspace',
    profile: { pluginId: 'happier.review.coderabbit', localId: 'review' },
    input: { text: 'Review this change.', structuredInput: {
      reviewers: [{ kind: 'engine', engineId }], instructions: 'Review this change.', changeType: 'uncommitted', base: { kind: 'none' },
      engines: { [engineId]: options },
      scmReviewScope: { kind: 'review_scm_scope.v1', status: 'supported', scmBackendId: 'git', scmMode: '.git',
        repositoryRoot: '/workspace', worktreeRoot: '/workspace', baseRef: { source: 'unavailable', ref: null },
        selectedPaths: ['src/auth.ts'], committedPaths: [], uncommittedPaths: [], changedPaths: [],
        diff: { committedAvailable: false, uncommittedAvailable: true }, diagnostics: [], ...scope },
    } },
  };
}

async function runFixture(params: { assertSingleShot?: boolean; processFailure?: Extract<PluginProcessObservedTermination, { kind: 'failed' }>['diagnostic']; cleanupFailure?: boolean; launchEnvironment?: AgentExecutionRunOpenRequest['launchEnvironment']; records: readonly unknown[]; engineId?: string; exitCode?: number; options?: Record<string, unknown>; scope?: Record<string, unknown>; cancel?: boolean; raw?: string; changeType?: 'committed' | 'uncommitted' }) {
  const activation = await createPluginTestkit({ manifest: PLUGIN_MANIFEST, module: { activate } });
  const factory = activation.registration('agents', 'coderabbit')?.factory;
  if (!factory) throw new Error('Expected CodeRabbit factory');
  const agent = await factory({ plugin: { id: PLUGIN_MANIFEST.id, version: '0.0.0' }, agent: { id: 'coderabbit' }, signal: new AbortController().signal });
  const text = params.raw ?? params.records.map(value => JSON.stringify(value)).join('\r\n');
  const bytes = new TextEncoder().encode(text);
  let listener: ((chunk: PluginProcessOutput) => void) | undefined;
  let processSignal: AbortSignal | undefined;
  let finishReview = () => {};
  const activeReview = new Promise<void>(resolve => { finishReview = resolve; });
  const stdoutDelivered = Promise.withResolvers<void>();
  const spawn: PluginServices['exec']['spawn'] = vi.fn(async (_request, options) => {
    processSignal = options?.signal;
    return { write: async () => {}, closeStdin: async () => {}, dispose: async () => { if (params.cleanupFailure) throw new Error('OS cleanup failed'); },
      waitForExit: async () => ({ observed: { kind: 'exit', exitCode: params.exitCode ?? 0 }, requestedBy: { kind: 'none' } }),
      onOutput(callback) { listener = callback; return { dispose() { listener = undefined; } }; },
      async wait() {
        if (params.assertSingleShot) await activeReview;
        // Exercise UTF-8, JSON and CRLF boundaries, including an unterminated final line.
        for (let offset = 0; offset < bytes.length; offset++) listener?.({ sequence: offset, stream: 'stdout', data: bytes.slice(offset, offset + 1) });
        stdoutDelivered.resolve();
        if (params.cancel) {
          await new Promise<void>(resolve => {
            if (processSignal?.aborted) resolve();
            else processSignal?.addEventListener('abort', () => resolve(), { once: true });
          });
        }
        return { termination: params.cancel
          ? { observed: { kind: 'signal' as const, signal: 'SIGTERM' }, requestedBy: { kind: 'abort' as const } }
          : { observed: params.processFailure ? { kind: 'failed' as const, diagnostic: params.processFailure }
            : { kind: 'exit' as const, exitCode: params.exitCode ?? 0 }, requestedBy: { kind: 'none' as const } },
          stdout: bytes, stderr: new Uint8Array(), stdoutTruncated: false, stderrTruncated: false };
      },
    };
  });
  // The host process service is the genuine system boundary; plugin/runtime logic stays real.
  const context = { plugin: { id: PLUGIN_MANIFEST.id, version: '0.0.0' }, contribution: { id: 'coderabbit', qualifiedId: `${PLUGIN_MANIFEST.id}/agents/coderabbit` },
    surface: 'agent', signal: new AbortController().signal, agent: { id: 'coderabbit' },
    services: { availability: () => ({ status: 'available' }), exec: { spawn,
      run: async () => ({ termination: { observed: { kind: 'exit', exitCode: params.exitCode ?? 0 }, requestedBy: { kind: 'none' } },
        stdout: bytes, stderr: new Uint8Array(), stdoutTruncated: false, stderrTruncated: false }),
    } },
  } as unknown as AgentRuntimeContext;
  const openRequest = { ...request(params.options, params.scope, params.engineId), ...(params.launchEnvironment ? { launchEnvironment: params.launchEnvironment } : {}) };
  const opened = await agent.executionRuns?.open({ ...openRequest, input: { ...openRequest.input,
    ...(params.changeType ? { structuredInput: { ...openRequest.input.structuredInput, changeType: params.changeType } } : {}),
  } }, context);
  if (!opened) throw new Error('Expected execution runtime');
  const events: AgentExecutionRunEvent[] = [];
  opened.watch(event => events.push(event));
  if (params.assertSingleShot) {
    try {
      await expect(opened.send({ text: 'Follow up' })).resolves.toMatchObject({
        status: 'unsupported', diagnostic: { code: 'coderabbit_follow_up_unsupported' },
      });
    } finally { finishReview(); }
  }
  if (params.cancel) {
    await stdoutDelivered.promise;
    await opened.stop();
  }
  await vi.waitFor(() => expect(['run-complete', 'run-failed', 'run-cancelled']).toContain(events.at(-1)?.kind));
  const output = events.filter(event => event.kind === 'output-delta' && event.channel === 'assistant').map(event => event.text).join('');
  await opened.dispose();
  await activation.dispose();
  return { events, assistantText: output, output: output && !params.cancel ? JSON.parse(output) : null, spawn, processSignal };
}

describe('CodeRabbit native review contract (CLI 0.9.5 documented agent events)', () => {
  it('completes one review and refuses follow-up input', async () => {
    const result = await runFixture({ records: [complete], assertSingleShot: true });
    expect(result.events.at(-1)).toMatchObject({ kind: 'run-complete' });
  });
  const hostProcessDiagnostic = {
    code: 'agent_isolation_unavailable',
    severity: 'error' as const,
    message: 'Native execution was unavailable; retry the command',
  };

  it('preserves the host process diagnostic through the finite review runtime', async () => {
    const result = await runFixture({ records: [], processFailure: hostProcessDiagnostic });
    expect(result.events.at(-1)).toMatchObject({ kind: 'run-failed', diagnostic: hostProcessDiagnostic });
    expect(result.output).toMatchObject({ error: { code: hostProcessDiagnostic.code }, diagnostics: [hostProcessDiagnostic] });
  });

  it('preserves the host process diagnostic beside native findings', async () => {
    const result = await runFixture({ records: [finding], processFailure: hostProcessDiagnostic });
    expect(result.events.at(-1)).toMatchObject({ kind: 'run-complete', diagnostic: hostProcessDiagnostic });
    expect(result.output).toMatchObject({
      reviewOutcome: 'partial',
      findings: [expect.objectContaining({ title: 'Validate redirect' })],
      diagnostics: [hostProcessDiagnostic],
    });
  });
  it('preserves native findings when process cleanup fails', async () => {
    const result = await runFixture({ cleanupFailure: true, records: [finding, { ...complete, findings: 1 }] });
    expect(result.events.at(-1)?.kind).toBe('run-complete');
    expect(result.output).toMatchObject({ findings: [expect.objectContaining({ title: 'Validate redirect' })] });
    expect(result.events).toContainEqual(expect.objectContaining({ kind: 'output-delta', channel: 'reasoning', text: expect.stringContaining('cleanup') }));
  });
  it('launches review in the selected host-materialized account home without credentials on argv', async () => {
    const selectedHome = '/fixture/selected-account-home';
    const result = await runFixture({ records: [complete], launchEnvironment: {
      values: { HOME: selectedHome, CODERABBIT_API_KEY: '' }, unset: [],
    } });
    expect(result.events.at(-1)).toMatchObject({ kind: 'run-complete' });
    expect(result.spawn).toHaveBeenCalledWith(expect.objectContaining({
      env: expect.objectContaining({ HOME: selectedHome, CODERABBIT_API_KEY: '' }),
    }), expect.anything());
    expect(vi.mocked(result.spawn).mock.calls[0]?.[0].args).not.toContain('--api-key');
  });

  it('reviews a captured whole working tree at the current HEAD through the ordinary native adapter', async () => {
    const result = await runFixture({ records: [complete], scope: {
      checkout: { status: 'working_tree' },
      comparison: { id: 'captured-current', source: { kind: 'workingTree', area: 'both' },
        endpoints: { before: 'live-head', after: 'captured-worktree-tree' } },
    } });
    expect(result.events.at(-1)).toMatchObject({ kind: 'run-complete' });
    expect(result.spawn).toHaveBeenCalledWith(expect.objectContaining({
      args: ['review', '--agent', '--dir', '/workspace', '--uncommitted', '--include-untracked'],
    }), expect.anything());
  });

  it('pins the captured committed base when its head is the live checkout HEAD', async () => {
    const result = await runFixture({ records: [complete], changeType: 'committed', scope: {
      checkout: { status: 'committed', baseOid: 'captured-base', hasTrackedChanges: true },
      baseRef: { source: 'explicit', ref: 'captured-base' },
      comparison: { id: 'captured-current', source: { kind: 'branch', base: 'main', head: 'feature' },
        endpoints: { before: 'captured-base', after: 'live-head' } },
    } });
    expect(result.events.at(-1)).toMatchObject({ kind: 'run-complete' });
    expect(result.spawn).toHaveBeenCalledWith(expect.objectContaining({
      args: ['review', '--agent', '--dir', '/workspace', '--committed', '--base-commit', 'captured-base'],
    }), expect.anything());
  });

  it('refuses a checkout mismatch before the vendor starts', async () => {
    const result = await runFixture({ records: [complete], scope: { checkout: { status: 'mismatch' },
      revisionRange: { kind: 'revisionRange', baseOid: 'a'.repeat(40), headOid: 'b'.repeat(40) } } });
    expect(result.events.at(-1)).toMatchObject({ kind: 'run-failed', diagnostic: { code: 'coderabbit_scope_unsupported' } });
    expect(result.spawn).not.toHaveBeenCalled();
  });

  it('returns a visible unsupported-scope refusal when live checkout facts are unavailable', async () => {
    const result = await runFixture({ records: [complete], scope: {
      comparison: { id: 'captured-current', source: { kind: 'workingTree' },
        endpoints: { before: 'live-head', after: 'tree' } },
    } });
    expect(result.events.at(-1)).toMatchObject({ kind: 'run-failed', diagnostic: {
      code: 'coderabbit_scope_unsupported', message: expect.stringMatching(/checkout|SCM/),
    } });
    expect(result.spawn).not.toHaveBeenCalled();
  });

  it('folds split NDJSON and heartbeats into one complete clean result', async () => {
    const result = await runFixture({ records: [{ type: 'review_context' }, { type: 'heartbeat' }, { type: 'status', status: 'reviewing' }, complete] });
    expect(result.events.map(event => event.kind)).toEqual(['run-start', 'output-delta', 'run-complete']);
    expect(result.output).toMatchObject({ reviewOutcome: 'complete', findings: [] });
    expect(result.spawn).toHaveBeenCalledTimes(1);
    expect(result.spawn).toHaveBeenCalledWith(expect.objectContaining({ args: ['review', '--agent', '--dir', '/workspace', '--uncommitted', '--include-untracked'] }), expect.objectContaining({ signal: expect.any(AbortSignal) }));
  });

  it('preserves fix instructions, severity, Unicode and locations when gate exit 2 blocks', async () => {
    const result = await runFixture({ engineId: 'happier.review.coderabbit/coderabbit', records: [{ ...finding, title: 'Vérifier redirect' }, { ...complete, findings: 1, gate: { threshold: 'major', status: 'blocked', blockingFindings: 1 } }], exitCode: 2, options: { gate: 'major', configFiles: ['review.md', 'team.md'] } });
    expect(result.events.at(-1)?.kind).toBe('run-complete');
    expect(result.output).toMatchObject({ reviewOutcome: 'complete', findings: [{ title: 'Vérifier redirect', severity: 'high', filePath: 'src/auth.ts', startLine: 10, endLine: 12, suggestion: finding.codegenInstructions }] });
    expect(result.output.overviewMarkdown).toContain('blocked');
    expect(result.spawn).toHaveBeenCalledWith(expect.objectContaining({ args: ['review', '--agent', '--dir', '/workspace', '--uncommitted', '--include-untracked', '--gate', 'major', '--config', 'review.md', 'team.md'] }), expect.anything());
  });

  it('publishes the proposed edit with credentials redacted', async () => {
    const codegenInstructions = [
      'Replace tokenCount=8 with tokenCount=16 and keep author=alice.',
      'AUTH_TOKEN=fixture-auth GITHUB_TOKEN=fixture-github CUSTOM_SECRET=fixture-custom&fixture-suffix',
      'dbPassword=fixture-password apiKey=fixture-key USER_CREDENTIAL=fixture-user --api-key fixture-flag',
      'dbpassword=fixture-compact ' + 'PROVIDER_'.repeat(16) + 'TOKEN=fixture-long-key',
      'CUSTOM_SECRET="part"fixture-quoted-tail',
    ].join('\n');
    const result = await runFixture({
      records: [{ ...finding, codegenInstructions }, { ...complete, findings: 1 }],
    });
    const suggestion = result.output.findings?.[0]?.suggestion;
    expect(suggestion).toContain('Replace tokenCount=8 with tokenCount=16 and keep author=alice.');
    expect(suggestion).not.toContain('fixture-');
    expect(suggestion).toContain('--api-key [REDACTED]');
  });

  it('retains findings with partial coverage on exit 1', async () => {
    const result = await runFixture({ records: [finding, { ...complete, findings: 1, outcome: 'failed', unreviewedFileCount: 2, message: 'Two files could not be reviewed.' }], exitCode: 1 });
    expect(result.events.at(-1)?.kind).toBe('run-complete');
    expect(result.output).toMatchObject({ reviewOutcome: 'partial', findings: [{ suggestion: finding.codegenInstructions }] });
    expect(result.output.overviewMarkdown).toContain('2 files were not reviewed');
  });

  it('preserves a valid failed review document and its typed cause with no findings', async () => {
    const result = await runFixture({ records: [{ ...complete, outcome: 'failed' }], exitCode: 1 });
    expect(result.events.at(-1)?.kind).toBe('run-complete');
    expect(result.output).toMatchObject({ reviewOutcome: 'failed', findings: [],
      error: { code: 'coderabbit_review_failed' } });
  });

  it('preserves the installed CLI terminal error from a logged-out saved-prompt read', async () => {
    // Real CodeRabbit 0.9.5 on linux-x64, 2026-11-26: `review --agent
    // --uncommitted --dir <external fixture repository> --show-prompts`, empty
    // selected account home. This read does not generate a review. Vendor
    // diagnostic detail was omitted; no event or completion was added.
    const captured = '{"type":"error","errorType":"review"}\n';
    const result = await runFixture({ records: [], raw: captured, exitCode: 1 });
    expect(result.events.at(-1)).toMatchObject({ kind: 'run-failed', diagnostic: { code: 'coderabbit_review' } });
    expect(result.output).toMatchObject({ reviewOutcome: 'failed', findings: [], error: { code: 'coderabbit_review' } });
    expect(result.events.some(event => event.kind === 'run-complete')).toBe(false);
  });

  it.each([false, true])('settles a rate limit once with recovery guidance and no retry (terminal present: %s)', async terminalPresent => {
    const result = await runFixture({ records: [{ type: 'error', errorType: 'rate_limit', message: 'Wait 4 minutes before retrying.' },
      ...(terminalPresent ? [complete] : [])], exitCode: 1 });
    expect(result.events.at(-1)).toMatchObject({ kind: 'run-failed', diagnostic: { code: 'coderabbit_rate_limit' } });
    expect(result.output).toMatchObject({ reviewOutcome: 'failed', findings: [] });
    expect(result.output.overviewMarkdown).toContain('quota');
    expect(result.spawn).toHaveBeenCalledTimes(1);
  });

  // CodeRabbit 0.9.5 agent-mode events (research-closed-source-agent-limits.md Agent 11 §2-3).
  it('reports the on-demand credits prompt the CLI emits instead of an error', async () => {
    const result = await runFixture({ records: [{ type: 'action_required', status: 'awaiting_confirmation',
      action: 'rerun_with_use_credits', command: 'coderabbit review --agent --use-credits' }], exitCode: 1 });
    expect(result.events.at(-1)).toMatchObject({ kind: 'run-failed', diagnostic: { code: 'coderabbit_action_required' } });
    expect(result.output.overviewMarkdown).toContain('--use-credits');
    expect(result.output.overviewMarkdown).not.toContain('did not provide valid terminal review evidence');
  });

  it('states the rate-limit reset from the CLI wait time without publishing native text', async () => {
    const result = await runFixture({ records: [{ type: 'error', errorType: 'rate_limit', message: 'Review limit reached',
      recoverable: true, metadata: { waitTime: '4 minutes and 30 seconds', policyGuidance: 'Org private guidance' } }], exitCode: 1 });
    expect(result.output.overviewMarkdown).toContain('about 5 minutes');
    expect(JSON.stringify(result.output)).not.toContain('Org private guidance');
    // The run failure carries the limit and its wait as typed facts for the account pool; the vendor may meter the
    // organization, so no account scope is claimed.
    expect(result.events.at(-1)).toMatchObject({ kind: 'run-failed', diagnostic: { code: 'coderabbit_rate_limit', details: {
      source: 'usage_limit', usageLimit: { limitCategory: 'usage_limit', quotaScope: 'unknown', retryAfterMs: 270_000 },
    } } });
  });

  it('types the on-demand credits prompt as a reached limit and a re-sign-in as an authentication failure', async () => {
    const credits = await runFixture({ records: [{ type: 'action_required', status: 'awaiting_confirmation',
      action: 'rerun_with_use_credits', command: 'coderabbit review --agent --use-credits' }], exitCode: 1 });
    expect(credits.events.at(-1)).toMatchObject({ kind: 'run-failed', diagnostic: { details: {
      source: 'usage_limit', usageLimit: { limitCategory: 'usage_limit', quotaScope: 'unknown' } } } });
    const auth = await runFixture({ records: [{ type: 'error', errorType: 'auth', code: 'reauthentication_required', retryable: false }], exitCode: 1 });
    const terminal = auth.events.at(-1);
    expect(terminal).toMatchObject({ kind: 'run-failed', diagnostic: { code: 'coderabbit_auth', details: { source: 'auth_error' } } });
    expect(auth.output.overviewMarkdown).toMatch(/connected account[^.]*reconnect[^.]*in Happier/i);
    expect(auth.output.overviewMarkdown).toMatch(/machine[^.]*coderabbit auth login/i);
    expect(readSessionRuntimeFailureCause(terminal?.kind === 'run-failed' ? terminal.diagnostic : undefined))
      .toMatchObject({ phase: 'turn', failureReason: 'authentication_required' });
  });

  it.each([
    [{ type: 'error', errorType: 'auth', code: 'reauthentication_required', retryable: false }, 'coderabbit_auth', 'coderabbit auth login'],
    [{ type: 'error', errorType: 'connection', retryable: true }, 'coderabbit_connection', 'temporary'],
  ])('distinguishes authentication from transient failures %#', async (record, code, guidance) => {
    const result = await runFixture({ records: [record], exitCode: 1 });
    expect(result.events.at(-1)).toMatchObject({ kind: 'run-failed', diagnostic: { code } });
    expect(result.output.overviewMarkdown).toContain(guidance);
  });

  it('keeps native account and organization text out of review status and diagnostics', async () => {
    for (const records of [
      [{ type: 'error', errorType: 'rate_limit', message: 'Wait 4 minutes for private@example.test in Secret Org.' }],
      [{ ...complete, message: 'Review completed for private@example.test in Secret Org.', persistence: { status: 'failed', errorCode: 'private@example.test' } }],
      [{ ...complete, gate: { status: 'private@example.test in Secret Org' } }],
    ]) {
      const result = await runFixture({ records });
      const published = JSON.stringify({ output: result.output, events: result.events });
      expect(published).not.toContain('private@example.test');
      expect(published).not.toContain('Secret Org');
    }
  });

  it.each([
    ['the CLI was killed', { records: [finding], processFailure: hostProcessDiagnostic }, 'did not provide valid terminal review evidence'],
    ['its last line was cut off', { records: [], raw: `${JSON.stringify(finding)}\n{"type":"complete"` }, 'did not provide valid terminal review evidence'],
    ['the connection was lost', { records: [finding, { type: 'error', errorType: 'connection', retryable: true }], exitCode: 1 }, 'temporary'],
  ] satisfies [string, Parameters<typeof runFixture>[0], string][])('keeps the findings reported before %s, as a partial review', async (_name, fixture, cause) => {
    const result = await runFixture(fixture);
    expect(result.events.at(-1)?.kind).toBe('run-complete');
    expect(result.output).toMatchObject({ reviewOutcome: 'partial', findings: [{ title: 'Validate redirect' }] });
    expect(result.output.overviewMarkdown).toContain(cause);
  });

  it('keeps the typed review limit and exact wait beside partial findings', async () => {
    const result = await runFixture({ records: [finding, {
      type: 'error', errorType: 'rate_limit', metadata: { waitTime: '4 minutes and 30 seconds' },
    }], exitCode: 1 });
    expect(result.output).toMatchObject({ reviewOutcome: 'partial', findings: [{ title: 'Validate redirect' }] });
    expect(result.output.overviewMarkdown).toContain('The limit resets in about 5 minutes');
    expect(result.events.at(-1)).toMatchObject({ kind: 'run-complete', diagnostic: {
      code: 'coderabbit_rate_limit', details: { source: 'usage_limit', usageLimit: { retryAfterMs: 270_000 } },
    } });
  });

  it.each([
    ['missing completion', [], undefined],
    ['contradictory finding count', [{ ...complete, findings: 1 }], undefined],
  ])('never reports clean success for %s', async (_name, records, raw) => {
    const result = await runFixture({ records, raw });
    expect(result.events.at(-1)).toMatchObject({ kind: 'run-failed', diagnostic: { code: 'coderabbit_invalid_output' } });
    expect(result.output.reviewOutcome).not.toBe('complete');
  });

  it('preserves reused results and completed warnings without inventing incomplete coverage', async () => {
    const result = await runFixture({ records: [{ ...complete, reused: true, outcome: 'completed_with_warnings', unreviewedFileCount: 0 }] });
    expect(result.output.reviewOutcome).toBe('complete');
    expect(result.output.overviewMarkdown).toContain('reused');
  });

  it.each([
    { name: 'normal', records: [finding, { ...complete, findings: 1 }], outcome: 'complete', overview: 'CodeRabbit reported 1 finding.' },
    { name: 'gate-blocked', records: [finding, { ...complete, findings: 1, gate: { status: 'blocked' } }], exitCode: 2,
      outcome: 'complete', overview: 'CodeRabbit reported 1 finding.\n\nSeverity gate: blocked.' },
    { name: 'interrupted', records: [finding], outcome: 'partial',
      overview: 'CodeRabbit reported 1 finding before it stopped.\n\nCodeRabbit did not provide valid terminal review evidence.' },
    { name: 'empty', records: [complete], outcome: 'complete', overview: 'CodeRabbit reported no findings.' },
  ] as const)('keeps the existing $name review document', async (fixture) => {
    const result = await runFixture(fixture);
    const hasFinding = fixture.name !== 'empty';
    expect(result.events.at(-1)?.kind).toBe('run-complete');
    expect(result.output).toEqual({
      reviewOutcome: fixture.outcome,
      summary: fixture.overview.split('\n\n')[0],
      overviewMarkdown: fixture.overview,
      findings: hasFinding ? [{
        id: 'coderabbit-1', title: finding.title, severity: 'high', category: 'correctness',
        summary: finding.comment, filePath: finding.fileName, startLine: finding.startLine, endLine: finding.endLine,
        suggestion: finding.codegenInstructions,
      }] : [],
      questions: [], assumptions: [],
      proposedComments: hasFinding ? [{
        findingId: 'coderabbit-1', body: finding.comment,
        anchor: { kind: 'range', filePath: finding.fileName, startLine: finding.startLine, endLine: finding.endLine },
        severity: 'error', taxonomyIds: ['coderabbit.correctness'], tags: ['coderabbit'],
      }] : [],
    });
  });

  it('hands over each accepted finding before Stop', async () => {
    const second = { ...finding, title: 'Use the parsed URL' };
    const result = await runFixture({ records: [], cancel: true, raw: [finding, { type: 'heartbeat' }, second]
      .map(event => JSON.stringify(event) + '\n').join('') });
    expect(result.events.at(-1)?.kind).toBe('run-cancelled');
    expect(JSON.parse(result.assistantText + ']}')).toMatchObject({ findings: [
      { title: finding.title }, { title: second.title },
    ] });
  });

  it('passes cancellation through and emits one canceled terminal event', async () => {
    const result = await runFixture({ records: [], cancel: true });
    expect(result.processSignal?.aborted).toBe(true);
    expect(result.events.filter(event => ['run-complete', 'run-failed', 'run-cancelled'].includes(event.kind))).toEqual([expect.objectContaining({ kind: 'run-cancelled' })]);
  });
});
