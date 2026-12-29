import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import type {
  AgentExecutionRunEvent,
  AgentExecutionRunOpenRequest,
  AgentExecutionRunRuntime,
  AgentRuntimeContext,
} from '@happier-dev/plugin-sdk/agents/runtime';
import { createSecureTempDirectorySync } from '@happier-dev/plugin-sdk/fs';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import type {
  ExecService,
  PluginExecSpawnRequest,
  PluginProcessResult,
  ResolvedSystemTool as PluginResolvedSystemTool } from '@happier-dev/plugin-sdk/exec';
import { PluginError, type PluginServices } from '@happier-dev/plugin-sdk';
import { ReviewFindingsV2Schema, ReviewScmScopeV1Schema } from '@happier-dev/plugin-sdk/reviews';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { activate } from './activate.js';
import { PLUGIN_MANIFEST } from './manifest.js';
import { DEEPSEC_PROVIDER_ENV_KEYS } from './agent/providerBinding.js';
import { buildGitSnapshot } from '../../scm-git/src/statusSnapshot.js';
import type { DeepSecReviewMode } from './agent/reviews/command.js';
import { installWithBundledClaude, spawnFromDeepSecRun } from './agent/reviews/testkit.js';

let install: Awaited<ReturnType<typeof installWithBundledClaude>>;
beforeAll(async () => { install = await installWithBundledClaude(); });
afterAll(async () => { if (install) await rm(install.root, { recursive: true, force: true }); });

afterEach(() => {
  vi.unstubAllEnvs();
});

function processResult(exitCode = 0): PluginProcessResult {
  return {
    termination: {
      observed: { kind: 'exit', exitCode },
      requestedBy: { kind: 'none' },
    },
    stdout: new Uint8Array(),
    stderr: new Uint8Array(),
    stdoutTruncated: false,
    stderrTruncated: false,
  };
}

async function runEmptyReview(request: PluginExecSpawnRequest): Promise<PluginProcessResult> {
  if (request.args?.[0] === 'export') {
    const outIndex = request.args.indexOf('--out');
    const outPath = outIndex < 0 ? undefined : request.args[outIndex + 1];
    if (!outPath) throw new Error('Expected native export output path');
    await writeFile(outPath, '[]', 'utf8');
  }
  return processResult();
}

function createRuntimeContext(params?: Readonly<{
  resolvedTool?: PluginResolvedSystemTool;
  spawn?: ExecService['spawn'];
  run?: (request: PluginExecSpawnRequest & { timeoutMs?: number }, options?: { signal?: AbortSignal }) => Promise<PluginProcessResult>;
  stat?: (path: Readonly<{ root: 'workspace'; relativePath: string }>, options?: { signal?: AbortSignal }) => Promise<Readonly<{
    kind: 'file' | 'directory';
    size: number;
    modifiedAtMs: number;
  }>>;
  readWorkspaceFile?: PluginServices['fs']['readFile'];
  getPluginDataDirectory?: PluginServices['fs']['getPluginDataDirectory'];
  connectedAccounts?: Pick<PluginServices['connectedAccounts'], 'getBinding' | 'materialize' | 'resolveSelection'>;
  checkReadiness?: (request: Readonly<{
    candidates: readonly string[];
    requirement: 'any' | 'all';
    cwd?: string;
    projectId?: string;
    workspaceId?: string;
    signal?: AbortSignal;
  }>) => Promise<Readonly<{ launchable: readonly Readonly<{ agentId: string }>[] }>>;
}>): Readonly<{
  context: AgentRuntimeContext;
  resolve: ReturnType<typeof vi.fn>;
  run: ReturnType<typeof vi.fn>;
  stat: ReturnType<typeof vi.fn>;
  checkReadiness: ReturnType<typeof vi.fn>;
}> {
  const resolvedTool = params?.resolvedTool ?? {
    executable: { kind: 'systemTool', id: 'deepsec-cli' },
    executablePath: install.executablePath,
  };
  const resolve = vi.fn(async () => resolvedTool);
  const run = vi.fn(params?.run ?? runEmptyReview);
  const stat = vi.fn(params?.stat ?? (async () => ({
    kind: 'file' as const,
    size: 0,
    modifiedAtMs: 0,
  })));
  const checkReadiness = vi.fn(params?.checkReadiness ?? (async () => ({
    launchable: [{ agentId: 'claude' }],
  })));
  const services = {
    availability: (id: string) => id === 'exec' || id === 'fs'
      ? { status: 'available' as const }
      : { status: 'unavailable' as const },
    connectedAccounts: params?.connectedAccounts ?? { getBinding: async () => null,
      resolveSelection: async () => ({ credentialSource: 'machineLogin' as const }) },
    exec: {
      agentCli: { checkReadiness },
      systemTools: { resolve },
      run,
      spawn: params?.spawn ?? spawnFromDeepSecRun((request, options) => run(request, options)),
    },
    fs: { stat, readFile: params?.readWorkspaceFile, getPluginDataDirectory: params?.getPluginDataDirectory },
  } as unknown as PluginServices;
  const unavailable = async (): Promise<never> => {
    throw new Error('unavailable');
  };
  return {
    context: {
      plugin: { id: 'happier.review.deepsec', version: '0.0.0' },
      contribution: {
        id: 'deepsec',
        qualifiedId: 'happier.review.deepsec/agents/deepsec',
      },
      surface: 'agent',
      signal: new AbortController().signal,
      services,
      ui: {
        askQuestions: unavailable,
        confirm: unavailable,
        notify: unavailable,
        status: { set: unavailable },
        widget: { set: unavailable },
        title: { set: unavailable },
        composer: { replace: unavailable },
      },
      agent: { id: 'deepsec' },
      protocols: { acp: { open: unavailable } },
    },
    resolve,
    run,
    stat,
    checkReadiness,
  };
}

const liveHead = 'b'.repeat(40);
const capturedBase = 'a'.repeat(40);
async function createNativeDeepSecRuntime() {
  const activation = await createPluginTestkit({
    manifest: PLUGIN_MANIFEST,
    module: { activate },
  });
  const factory = activation.registration('agents', 'deepsec')?.factory;
  if (!factory) throw new Error('Expected DeepSec Agent registration');
  const runtime = await factory({
    plugin: { id: 'happier.review.deepsec', version: '0.0.0' },
    agent: { id: 'deepsec' },
    signal: new AbortController().signal,
  });
  const registrations = activation.registrations();
  await activation.dispose();
  return { registrations, runtime };
}

function createSupportedScmReviewScope(
  paths: readonly string[] = ['src/auth.ts'],
  worktreeRoot = '/repo',
): Record<string, unknown> {
  const changedPaths = paths.map((path) => ({
    path,
    previousPath: null,
    kind: 'modified',
    hasCommittedDelta: false,
    hasUncommittedDelta: true,
    diff: { committedAvailable: false, uncommittedAvailable: true, isBinary: false },
  }));
  return {
    kind: 'review_scm_scope.v1',
    status: 'supported',
    scmBackendId: 'git',
    scmMode: '.git',
    repositoryRoot: worktreeRoot,
    worktreeRoot,
    baseRef: { source: 'branch_upstream', ref: 'origin/main' },
    selectedPaths: paths,
    committedPaths: [],
    uncommittedPaths: changedPaths,
    changedPaths,
    diff: { committedAvailable: false, uncommittedAvailable: true },
    diagnostics: [],
  };
}

function createOpenRequest(params?: Readonly<{
  runId?: string;
  mode?: DeepSecReviewMode;
  includeExplicitMode?: boolean;
  confirmedCostWarning?: boolean;
  profileLocalId?: string;
  paths?: readonly string[];
  scmReviewScope?: unknown;
  cwd?: string;
  engineSelectedFiles?: readonly string[];
  engineId?: string;
}>): Extract<AgentExecutionRunOpenRequest, { kind: 'create' }> {
  const paths = params?.paths ?? ['src/auth.ts'];
  const engineId = params?.engineId ?? 'deepsec';
  return {
    kind: 'create',
    runId: params?.runId ?? 'run-1',
    cwd: params?.cwd ?? '/repo',
    profile: {
      pluginId: 'happier.review.deepsec',
      localId: params?.profileLocalId ?? 'review',
    },
    launchEnvironment: {
      values: { AI_GATEWAY_API_KEY: 'gateway-key' },
      unset: [],
    },
    input: {
      text: 'Review the current diff.',
      structuredInput: {
        projectId: 'project-1',
        workspaceId: 'workspace-1',
        reviewers: [{ kind: 'engine', engineId }],
        instructions: 'Review the current diff.',
        changeType: 'uncommitted',
        base: { kind: 'none' },
        scmReviewScope: params?.scmReviewScope ?? createSupportedScmReviewScope(paths),
        engines: {
          [engineId]: {
            ...(params?.includeExplicitMode === false
              ? {}
              : { mode: params?.mode ?? 'current_diff' }),
            ...(params?.confirmedCostWarning !== false ? { confirmedCostWarning: true } : {}),
            ...(params?.engineSelectedFiles ? { selectedFiles: params.engineSelectedFiles } : {}),
          },
        },
      },
    },
  };
}

async function watchToTerminal(runtime: AgentExecutionRunRuntime): Promise<readonly AgentExecutionRunEvent[]> {
  const events: AgentExecutionRunEvent[] = [];
  runtime.watch((event) => events.push(event));
  await vi.waitFor(() => expect(['run-complete', 'run-failed', 'run-cancelled']).toContain(events.at(-1)?.kind));
  return events;
}

function assistantText(events: readonly AgentExecutionRunEvent[]): string {
  return events.flatMap(event => event.kind === 'output-delta' && event.channel === 'assistant' ? [event.text] : []).join('');
}

function readStructuredOutput(events: readonly AgentExecutionRunEvent[]) {
  const output = assistantText(events);
  if (!output) throw new Error(`Expected DeepSec output event; terminal: ${JSON.stringify(events.at(-1))}`);
  return ReviewFindingsV2Schema.parse(JSON.parse(output));
}

describe('activate', () => {
  // Allowlisted fields from the completed DeepSec 2.3.16 process record.
  const capturedClaudeProcess = {
    projectId: 'rev-f-engines-journeys-1219.DgLbqbXa',
    runId: '20261220082636-20f60316c97c15fc',
    type: 'process',
    phase: 'done',
    processorConfig: { agentType: 'claude-agent-sdk', invocationMode: 'direct' },
    stats: { totalInputTokens: 14924, totalOutputTokens: 1457, totalCostUsd: 0.1213624 },
  } as const;

  it.each([
    { agentType: capturedClaudeProcess.processorConfig.agentType, reported: true, exitCode: 0, terminal: 'run-complete' },
    { agentType: capturedClaudeProcess.processorConfig.agentType, reported: true, exitCode: 1, terminal: 'run-failed' },
    { agentType: 'codex', reported: true, exitCode: 0, terminal: 'run-complete' },
    { agentType: 'codex', reported: false, exitCode: 1, terminal: 'run-failed' },
  ])('reports $agentType Usage before $terminal when measured ($reported)', async ({ agentType, reported, exitCode, terminal }) => {
    const { projectId, runId } = capturedClaudeProcess;
    const isClaude = agentType === capturedClaudeProcess.processorConfig.agentType;
    const fixture = createRuntimeContext({
      async run(request) {
        if (request.args?.[0] === 'export') return runEmptyReview(request);
        const dataRoot = request.env?.DEEPSEC_DATA_ROOT;
        if (!dataRoot) throw new Error('Expected the native review data root');
        const runs = join(dataRoot, projectId, 'runs');
        await mkdir(runs, { recursive: true });
        await writeFile(join(runs, `${runId}.json`), JSON.stringify({
          ...capturedClaudeProcess, processorConfig: { ...capturedClaudeProcess.processorConfig, agentType }, stats: reported
            ? capturedClaudeProcess.stats
            : { filesProcessed: 0, totalInputTokens: 0, totalOutputTokens: 0, totalCostUsd: 0 },
        }));
        return { ...processResult(exitCode), stdout: new TextEncoder().encode(
          `\u001b[1mDirect process\u001b[0m project ${projectId}\nProcessing complete. Run: ${runId}\n`,
        ) };
      },
    });
    const { runtime } = await createNativeDeepSecRuntime();
    const opened = await runtime.executionRuns?.open(createOpenRequest({ mode: 'current_diff' }), fixture.context);
    if (!opened) throw new Error('Expected native DeepSec execution run');
    try {
      const events = await watchToTerminal(opened);
      expect(events.at(-1)?.kind).toBe(terminal);
      const { overviewMarkdown } = readStructuredOutput(events);
      const observed = events.filter(event => event.kind === 'usage-observed');
      if (reported) {
        expect(observed).toEqual([expect.objectContaining({
          observationId: `deepsec:${runId}`,
          scope: 'turn_delta',
          tokens: { input: 14924, output: 1457, reasoning: null, cacheRead: null, cacheWrite: null, total: null },
          cost: isClaude
            ? { reportedUsd: 0.1213624, estimatedUsd: null, currency: 'USD', costSource: 'provider_reported_api_equivalent' }
            : { reportedUsd: null, estimatedUsd: 0.1213624, currency: 'USD', costSource: 'pricing_estimate' },
        })]);
        expect(overviewMarkdown).not.toContain('0.1213624');
      } else {
        expect(observed).toEqual([]);
        expect(overviewMarkdown).toContain('DeepSec did not report usage for this review.');
        expect(overviewMarkdown).not.toContain('0 input tokens');
      }
    } finally { await opened.dispose(); }
  });

  it('streams audit progress and measures usage after captured output fills', async () => {
    const { runId } = capturedClaudeProcess;
    const projectId = 'happier-review';
    const encoder = new TextEncoder();
    const captured = { ...processResult(), stdoutTruncated: true, stdout: encoder.encode(`Processing project ${projectId}\n`) };
    let release!: () => void;
    const proceed = new Promise<void>(resolve => { release = resolve; });
    const fixture = createRuntimeContext({
      async run(request) {
        return request.args?.[0] === 'process' ? captured : runEmptyReview(request);
      },
      spawn: spawnFromDeepSecRun(async (request, _options, output) => {
        output('stdout', encoder.encode(`Processing project ${projectId}\n\x1b[`));
        output('stdout', encoder.encode('1mBatch 40/900\x1b[0m: native batch paths\n'));
        await proceed;
        const runs = join(request.env!.DEEPSEC_DATA_ROOT!, projectId, 'runs');
        await mkdir(runs, { recursive: true });
        await writeFile(join(runs, `${runId}.json`), JSON.stringify({ ...capturedClaudeProcess, projectId }));
        output('stdout', encoder.encode('Processing complete. Run: '));
        output('stdout', encoder.encode(runId));
        return captured;
      }),
    });
    const { runtime } = await createNativeDeepSecRuntime();
    const opened = await runtime.executionRuns?.open(createOpenRequest({
      profileLocalId: 'repository-security-audit', includeExplicitMode: false, confirmedCostWarning: true,
    }), fixture.context);
    if (!opened) throw new Error('Expected native DeepSec execution run');
    const events: AgentExecutionRunEvent[] = [];
    opened.watch(event => events.push(event));
    try {
      await vi.waitFor(() => expect(events).toContainEqual(expect.objectContaining({
        kind: 'run-progress', reviewProgress: { kind: 'scan', index: 40, total: 900 },
      })));
      expect(events.some(event => event.kind === 'run-complete')).toBe(false);
      release();
      await vi.waitFor(() => expect(events.at(-1)?.kind).toBe('run-complete'));
      expect(events).toContainEqual(expect.objectContaining({
        kind: 'usage-observed', observationId: `deepsec:${runId}`, tokens: expect.objectContaining({ input: 14924 }),
      }));
    } finally { release(); await opened.dispose(); }
  });

  it('reads the admitted working-tree selection in parallel and preserves its order', async () => {
    const paths = Array.from({ length: 33 }, (_, index) => `src/file-${index}.ts`);
    let release!: () => void;
    const pending = new Promise<void>(resolve => { release = resolve; });
    let active = 0;
    let maximumActive = 0;
    let nativeFiles = '';
    const fixture = createRuntimeContext({
      stat: async () => {
        active++;
        maximumActive = Math.max(maximumActive, active);
        await pending;
        active--;
        return { kind: 'file', size: 0, modifiedAtMs: 0 };
      },
      run: async request => {
        if (request.args?.[0] === 'export') return runEmptyReview(request);
        const index = request.args?.indexOf('--files-from') ?? -1;
        nativeFiles = await readFile(request.args![index + 1]!, 'utf8');
        return processResult();
      },
    });
    const { runtime } = await createNativeDeepSecRuntime();
    const opened = await runtime.executionRuns?.open(createOpenRequest({ paths,
      scmReviewScope: ReviewScmScopeV1Schema.parse({ ...createSupportedScmReviewScope(paths),
        checkout: { status: 'working_tree' },
        comparison: { id: 'captured-live', source: { kind: 'workingTree', area: 'both' },
          endpoints: { before: liveHead, after: 'captured-worktree-tree' } },
      }),
    }), fixture.context);
    if (!opened) throw new Error('Expected DeepSec execution');
    try {
      try {
        await vi.waitFor(() => expect(fixture.stat).toHaveBeenCalledTimes(paths.length));
        expect(fixture.checkReadiness).not.toHaveBeenCalled();
      } finally { release(); }
      expect((await watchToTerminal(opened)).at(-1)?.kind).toBe('run-complete');
      expect(maximumActive).toBe(paths.length);
      expect(fixture.stat).toHaveBeenCalledTimes(paths.length);
      expect(nativeFiles).toBe(paths.join('\n') + '\n');
    } finally { await opened.dispose(); }
  });

  it('honors the qualified reviewer cost consent delivered by public review.start', async () => {
    // Shape captured from replay73-deepsec-codex-consented, after dispatch binds one reviewer.
    const engineId = 'agent:happier.review.deepsec/deepsec';
    const fixture = createRuntimeContext();
    const { runtime } = await createNativeDeepSecRuntime();
    const request = createOpenRequest({ engineId, profileLocalId: 'repository-security-audit' });
    const opened = await runtime.executionRuns?.open({ ...request, input: { ...request.input, structuredInput: {
      instructions: 'Review this repository for correctness and report findings only. Do not change files.',
      permissionMode: 'read_only', changeType: 'all', base: { kind: 'none' }, scope: 'repository', engineId,
      reviewers: [{ kind: 'engine', engineId, options: { confirmedCostWarning: true } }],
      engines: { [engineId]: { confirmedCostWarning: true } },
    } } }, fixture.context);
    if (!opened) throw new Error('Expected DeepSec execution');
    try {
      const events = await watchToTerminal(opened);
      expect(events.at(-1)?.kind).toBe('run-complete');
      expect(fixture.run.mock.calls.map(([request]) => request.args?.[0])).toEqual(['scan', 'process', 'export']);
    } finally { await opened.dispose(); }
  });

  it('retains the host filesystem refusal through native review preflight', async () => {
    const failure = new PluginError({
      code: 'plugin_fs_permission_denied',
      message: 'Filesystem operation failed',
      retryable: false,
    });
    const fixture = createRuntimeContext({ stat: async () => { throw failure; } });
    const { runtime } = await createNativeDeepSecRuntime();
    const opened = await runtime.executionRuns?.open(createOpenRequest({ scmReviewScope: createSupportedScmReviewScope() }), fixture.context);
    if (!opened) throw new Error('Expected DeepSec execution');
    try {
      const events = await watchToTerminal(opened);
      expect(events.at(-1)).toMatchObject({ kind: 'run-failed', diagnostic: { code: failure.code, message: failure.message } });
      expect(fixture.run).not.toHaveBeenCalled();
    } finally { await opened.dispose(); }
  });

  it('preserves the host process diagnostic when the native review cannot run', async () => {
    const diagnostic = { code: 'permission_denied', severity: 'error' as const,
      message: 'The selected Role does not permit this process.', details: { requestId: 'deepsec-process-request' } };
    const fixture = createRuntimeContext({ run: async () => ({ ...processResult(),
      termination: { observed: { kind: 'failed', diagnostic }, requestedBy: { kind: 'none' } },
    }) });
    const { runtime } = await createNativeDeepSecRuntime();
    const opened = await runtime.executionRuns?.open(createOpenRequest(), fixture.context);
    if (!opened) throw new Error('Expected DeepSec execution');
    try {
      const events = await watchToTerminal(opened);
      expect(events.at(-1)).toMatchObject({ kind: 'run-failed', diagnostic });
      expect(readStructuredOutput(events)).toMatchObject({ error: { code: diagnostic.code }, diagnostics: [diagnostic] });
    } finally { await opened.dispose(); }
  });
  it('retains the selected account endpoint refusal through the finite review runtime', async () => {
    const fixture = createRuntimeContext();
    const { runtime } = await createNativeDeepSecRuntime();
    const opened = await runtime.executionRuns?.open({ ...createOpenRequest(),
      runnerAgentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
      runnerConnectedAccountPurposes: ['openai-api-key'],
      runnerConnectedAccountMaterialization: { v: 1, kind: 'engineConfig', engineConfig: {
        modelProvider: 'selected', config: {
          'model_providers.selected': { base_url: 'https://provider.example.test/v2', env_key: 'SELECTED_KEY', wire_api: 'responses' },
        },
      } },
      modelSelection: { modelId: 'selected-model' },
      launchEnvironment: { values: { SELECTED_KEY: 'selected-key' }, unset: [] },
    }, fixture.context);
    if (!opened) throw new Error('Expected DeepSec execution');
    try {
      const events = await watchToTerminal(opened);
      expect(events.at(-1)).toMatchObject({ kind: 'run-failed', diagnostic: {
        code: 'deepsec_provider_endpoint_unsupported',
        message: 'DeepSec Responses endpoint must end in /v1 without a query or fragment',
      } });
      expect(fixture.run).not.toHaveBeenCalled();
    } finally { await opened.dispose(); }
  });
  it.each([
    { runner: 'claude', purpose: 'model_upstream_api_key', values: { ANTHROPIC_API_KEY: 'selected-key' }, baseUrl: 'https://api.anthropic.com' },
    { runner: 'claude', purpose: 'kimi-code-api-key', values: { ANTHROPIC_API_KEY: 'selected-key', ANTHROPIC_BASE_URL: 'https://api.kimi.com/coding' }, baseUrl: 'https://api.kimi.com/coding' },
    { runner: 'codex', purpose: 'openai-api-key', values: { HAPPIER_CODEX_PROVIDER_API_KEY: 'selected-key' }, baseUrl: 'https://api.openai.com/v1' },
    { runner: 'codex', purpose: 'kimi-code-api-key', values: { HAPPIER_CODEX_PROVIDER_API_KEY: 'selected-key' }, baseUrl: 'https://api.kimi.com/coding/v1' },
  ])('preserves selected $runner $purpose instead of an ambient Machine login', async ({ runner, purpose, values, baseUrl }) => {
    const fixture = createRuntimeContext({ checkReadiness: async request => ({ launchable: request.candidates.map(agentId => ({ agentId })) }) });
    const { runtime } = await createNativeDeepSecRuntime();
    const declaration = PLUGIN_MANIFEST.contributes.agents[0];
    const selectedRunner = declaration?.runnerAgents?.find(candidate =>
      candidate.providerProtocols.some(protocol => protocol === (runner === 'claude' ? 'anthropic' : 'openai-responses')));
    if (!selectedRunner) throw new Error('Review manifest does not declare the selected runner');
    const opened = await runtime.executionRuns?.open({ ...createOpenRequest(),
      runnerAgentTarget: selectedRunner.agentTarget,
      runnerConnectedAccountPurposes: [purpose],
      runnerConnectedAccountMaterialization: runner === 'claude' ? { v: 1, kind: 'spawnEnv' } : {
        v: 1, kind: 'engineConfig', engineConfig: { modelProvider: 'selected', config: {
          'model_providers.selected': { base_url: baseUrl, env_key: 'HAPPIER_CODEX_PROVIDER_API_KEY', wire_api: 'responses' },
        } },
      },
      modelSelection: { modelId: 'selected-model' },
      launchEnvironment: { values: { ...values, CLAUDE_CONFIG_DIR: '/machine/claude', CODEX_HOME: '/machine/codex' }, unset: ['CLAUDE_CODE_OAUTH_TOKEN'] },
    }, fixture.context);
    if (!opened) throw new Error('Expected DeepSec execution');
    const events = await watchToTerminal(opened);
    await opened.dispose();
    expect(events.at(-1)?.kind).toBe('run-complete');
    const process = fixture.run.mock.calls.find(([request]) => request.args?.[0] === 'process')?.[0];
    expect(process?.args).toEqual(expect.arrayContaining(['--agent', runner, '--ai-base-url', baseUrl, '--model', 'selected-model']));
    expect(process?.env).toMatchObject(runner === 'claude' ? { ANTHROPIC_API_KEY: 'selected-key', OPENAI_API_KEY: '', AI_GATEWAY_API_KEY: '' }
      : { OPENAI_API_KEY: 'selected-key', OPENAI_BASE_URL: baseUrl, AI_GATEWAY_API_KEY: '' });
    expect(process?.args).not.toContain('--ai-api-key-env');
    expect(JSON.stringify(events)).not.toContain('selected-key');
  });
  it('refuses a bound account without a supported transport before considering Machine login or Gateway', async () => {
    const fixture = createRuntimeContext();
    const { runtime } = await createNativeDeepSecRuntime();
    const opened = await runtime.executionRuns?.open({ ...createOpenRequest(),
      runnerAgentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
      runnerConnectedAccountPurposes: ['unsupported-purpose'],
      launchEnvironment: { values: { CODEX_HOME: '/machine/codex', AI_GATEWAY_API_KEY: 'machine-gateway' }, unset: [] },
    }, fixture.context);
    if (!opened) throw new Error('Expected DeepSec execution');
    const events = await watchToTerminal(opened);
    await opened.dispose();
    expect(events.at(-1)).toMatchObject({ kind: 'run-failed', diagnostic: { code: 'deepsec_runner_account_unsupported' } });
    expect(fixture.run).not.toHaveBeenCalled();
  });
  it.each(['ChatGPT login', 'Gateway'])('uses the chosen OpenAI security access only with a ChatGPT login (%s)', async route => {
    const fixture = createRuntimeContext({ run: runEmptyReview,
      checkReadiness: async request => ({ launchable: request.candidates.map(agentId => ({ agentId })) }) });
    const { runtime } = await createNativeDeepSecRuntime();
    const request = createOpenRequest();
    const opened = await runtime.executionRuns?.open({ ...request,
      runnerAgentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
      launchEnvironment: { values: route === 'Gateway' ? { AI_GATEWAY_API_KEY: 'fixture-gateway' } : {}, unset: [] },
      input: { ...request.input, structuredInput: { ...request.input.structuredInput,
        engines: { deepsec: { confirmedCostWarning: true, openAiAccess: 'daybreak_blue' } } } },
    }, fixture.context);
    if (!opened) throw new Error('Expected DeepSec execution');
    const events = await watchToTerminal(opened);
    await opened.dispose();
    const process = fixture.run.mock.calls.find(([call]) => call.args?.[0] === 'process')?.[0];
    if (route === 'Gateway') {
      expect(events.at(-1)).toMatchObject({ kind: 'run-failed', diagnostic: { code: 'deepsec_openai_access_unsupported',
        message: expect.stringContaining('ChatGPT') } });
      expect(process).toBeUndefined();
    } else {
      expect(events.at(-1)?.kind).toBe('run-complete');
      expect(process?.args).toEqual(expect.arrayContaining(['--cyber-access-program', 'daybreak_blue']));
    }
  });
  it('pins an admitted Codex subscription home and suppresses an ambient Gateway', async () => {
    const fixture = createRuntimeContext({ checkReadiness: async request => ({ launchable: request.candidates.map(agentId => ({ agentId })) }) });
    const { runtime } = await createNativeDeepSecRuntime();
    const opened = await runtime.executionRuns?.open({ ...createOpenRequest(),
      runnerAgentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
      runnerConnectedAccountPurposes: ['primary'],
      runnerConnectedAccountMaterialization: { v: 1, kind: 'configFile', rootPath: '/selected/codex', relativePaths: ['auth.json'] },
      launchEnvironment: { values: { CODEX_HOME: '/selected/codex', AI_GATEWAY_API_KEY: 'ambient-gateway' }, unset: [] },
    }, fixture.context);
    if (!opened) throw new Error('Expected DeepSec execution');
    const events = await watchToTerminal(opened);
    await opened.dispose();
    expect(events.at(-1)?.kind).toBe('run-complete');
    const process = fixture.run.mock.calls.find(([request]) => request.args?.[0] === 'process')?.[0];
    expect(process?.env).toMatchObject({ CODEX_HOME: '/selected/codex', OPENAI_API_KEY: '', AI_GATEWAY_API_KEY: '' });
    expect(process?.args).toEqual(expect.arrayContaining(['--agent', 'codex', '--ai-api-key-env', 'OPENAI_API_KEY']));
  });
  it.each([
    { endpoint: 'https://selected.example/codex/v1' },
    { endpoint: 'https://ai-gateway.vercel.sh/codex/v1',
      httpHeaders: { 'http-referer': 'https://happier.dev', 'x-title': 'Happier' } },
  ])('runs an admitted Codex Provider at $endpoint with its projected native home', async ({ endpoint, httpHeaders }) => {
    const fixture = createRuntimeContext({ checkReadiness: async request => ({ launchable: request.candidates.map(agentId => ({ agentId })) }) });
    const { runtime } = await createNativeDeepSecRuntime();
    const opened = await runtime.executionRuns?.open({ ...createOpenRequest(),
      runnerAgentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
      providerBinding: { connectionId: 'host-provider', model: { id: 'selected-model', name: 'Selected' },
        upstream: { protocol: 'openai-responses', normalizedUrl: endpoint, credential: 'apiKey' },
        materialization: { v: 1, kind: 'engineConfig', engineConfig: { modelProvider: 'selected', config: {
          'model_providers.selected': { base_url: endpoint, env_key: 'HOST_PROVIDER_KEY', wire_api: 'responses',
            ...(httpHeaders ? { http_headers: httpHeaders } : {}) },
        } } } },
      launchEnvironment: { values: { HOST_PROVIDER_KEY: 'host-provider-secret', CODEX_HOME: '/host/codex' }, unset: [] },
    }, fixture.context);
    if (!opened) throw new Error('Expected DeepSec execution');
    const events = await watchToTerminal(opened);
    await opened.dispose();
    expect(events.at(-1)?.kind).toBe('run-complete');
    const process = fixture.run.mock.calls.find(([request]) => request.args?.[0] === 'process')?.[0];
    expect(process?.args).toEqual(expect.arrayContaining(['--agent', 'codex', '--ai-base-url', endpoint, '--model', 'selected-model']));
    expect(process?.env).toMatchObject({ OPENAI_API_KEY: 'host-provider-secret', CODEX_HOME: '/host/codex', AI_GATEWAY_API_KEY: '' });
    expect(JSON.stringify(events)).not.toContain('host-provider-secret');
    expect(JSON.stringify(process?.args)).not.toContain('host-provider-secret');
  });
  it('consumes the host Claude runner and access token without selecting or acquiring an account again', async () => {
    const fixture = createRuntimeContext({ connectedAccounts: {
      getBinding: async () => { throw new Error('Host already admitted this account'); },
      resolveSelection: async () => { throw new Error('Host already admitted this account'); },
      materialize: async () => { throw new Error('Host already materialized this account'); },
    } });
    const { runtime } = await createNativeDeepSecRuntime();
    const opened = await runtime.executionRuns?.open({ ...createOpenRequest(),
      runnerAgentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
      launchEnvironment: { values: { CLAUDE_CODE_OAUTH_TOKEN: 'host-access-only', CLAUDE_CONFIG_DIR: '/host/claude' }, unset: [] },
      runnerConnectedAccountPurposes: ['model_upstream'], runnerConnectedAccountMaterialization: { v: 1, kind: 'spawnEnv' },
    }, fixture.context);
    if (!opened) throw new Error('Expected DeepSec execution');
    const events = await watchToTerminal(opened);
    await opened.dispose();
    expect(events.at(-1)?.kind).toBe('run-complete');
    const process = fixture.run.mock.calls.find(([request]) => request.args?.[0] === 'process')?.[0];
    expect(process?.args).toEqual(expect.arrayContaining(['--agent', 'claude', '--ai-provider', 'anthropic']));
    expect(process?.env).toMatchObject({ CLAUDE_CODE_OAUTH_TOKEN: 'host-access-only', CLAUDE_CONFIG_DIR: '/host/claude',
      OPENAI_API_KEY: '', AI_GATEWAY_API_KEY: '' });
    expect(JSON.stringify(events)).not.toContain('host-access-only');
  });
  it('refuses a selected Claude native home without its token rather than using the Machine login', async () => {
    const fixture = createRuntimeContext();
    const { runtime } = await createNativeDeepSecRuntime();
    const opened = await runtime.executionRuns?.open({ ...createOpenRequest(),
      runnerAgentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
      launchEnvironment: { values: { CLAUDE_CONFIG_DIR: '/selected/claude', AI_GATEWAY_API_KEY: 'unrelated-gateway' }, unset: [] },
    }, fixture.context);
    if (!opened) throw new Error('Expected DeepSec execution');
    const events = await watchToTerminal(opened);
    await opened.dispose();
    expect(events.at(-1)).toMatchObject({ kind: 'run-failed', diagnostic: { code: 'deepsec_provider_transport_unsupported' } });
    expect(fixture.run).not.toHaveBeenCalled();
    expect(fixture.checkReadiness).not.toHaveBeenCalled();
  });
  it.each([
    { route: 'Machine login', audit: false },
    { route: 'Machine login', audit: true },
    { route: 'Gateway', audit: false },
    { route: 'Gateway', audit: true },
    { route: 'Claude subscription', audit: false },
    { route: 'Claude subscription', audit: true },
  ])('keeps the admitted model on the $route route (audit=$audit)', async ({ route, audit }) => {
    const fixture = createRuntimeContext();
    const { runtime } = await createNativeDeepSecRuntime();
    const opened = await runtime.executionRuns?.open({ ...createOpenRequest(audit ? {
      profileLocalId: 'repository-security-audit', includeExplicitMode: false, confirmedCostWarning: true,
    } : {}),
      modelSelection: { agentTargetKey: 'agent:happier.review.deepsec/deepsec', providerConnectionId: null, modelId: 'selected/nondefault-model' },
      launchEnvironment: { values: route === 'Gateway' ? { AI_GATEWAY_API_KEY: 'fixture-gateway' }
        : route === 'Claude subscription' ? { CLAUDE_CODE_OAUTH_TOKEN: 'host-access-only' } : {}, unset: [] },
    }, fixture.context);
    if (!opened) throw new Error('Expected DeepSec execution');
    const events = await watchToTerminal(opened);
    await opened.dispose();
    expect(readStructuredOutput(events)).toMatchObject({ reviewOutcome: 'complete' });
    const investigations = fixture.run.mock.calls.filter(([request]) => request.args?.[0] === 'process');
    expect(investigations).toHaveLength(1);
    expect(investigations[0]?.[0].args).toEqual(expect.arrayContaining(['--model', 'selected/nondefault-model']));
    expect(fixture.run.mock.calls.filter(([request]) => request.args?.[0] !== 'process')
      .every(([request]) => !request.args?.includes('--model'))).toBe(true);
  });

  it('refuses an explicitly conflicting harness before process launch with a typed reason', async () => {
    const fixture = createRuntimeContext();
    const { runtime } = await createNativeDeepSecRuntime();
    const original = createOpenRequest();
    const opened = await runtime.executionRuns?.open({ ...original,
      launchEnvironment: { values: { OPENAI_API_KEY: 'fixture-provider-secret' }, unset: [] },
      providerBinding: { connectionId: 'pc_fixture', model: { id: 'custom', name: 'Custom' },
        upstream: { protocol: 'openai-responses', normalizedUrl: 'https://provider.example.test/v1', credential: 'apiKey' },
        materialization: { v: 1, kind: 'spawnEnv' } },
      input: { ...original.input, structuredInput: { ...original.input.structuredInput as Record<string, unknown>,
        engines: { deepsec: { mode: 'current_diff', confirmedCostWarning: true, agentCli: 'claude' } } } },
    }, fixture.context);
    if (!opened) throw new Error('Expected DeepSec execution');
    const events = await watchToTerminal(opened);
    await opened.dispose();
    expect(events.at(-1)).toMatchObject({ kind: 'run-failed', diagnostic: { code: 'deepsec_provider_harness_mismatch' } });
    expect(fixture.checkReadiness).not.toHaveBeenCalled();
    expect(fixture.run).not.toHaveBeenCalled();
  });

  it.each(['missing', 'unset'] as const)('does not fall back to gateway or native login when the bound key is %s', async (mode) => {
    const fixture = createRuntimeContext();
    const { runtime } = await createNativeDeepSecRuntime();
    const opened = await runtime.executionRuns?.open({ ...createOpenRequest(),
      providerBinding: { connectionId: 'pc_fixture', model: { id: 'custom', name: 'Custom' },
        upstream: { protocol: 'openai-responses', normalizedUrl: 'https://provider.example.test/v1', credential: 'apiKey' },
        materialization: { v: 1, kind: 'spawnEnv' } },
      launchEnvironment: { values: { AI_GATEWAY_API_KEY: 'unrelated-gateway-key',
        ...(mode === 'unset' ? { OPENAI_API_KEY: 'revoked-provider-key' } : {}) },
        unset: mode === 'unset' ? ['openai_api_key'] : [] },
    }, fixture.context);
    if (!opened) throw new Error('Expected DeepSec execution');
    const events = await watchToTerminal(opened);
    await opened.dispose();
    expect(events.at(-1)).toMatchObject({ kind: 'run-failed', diagnostic: { code: 'deepsec_provider_transport_unsupported' } });
    expect(fixture.checkReadiness).not.toHaveBeenCalled();
    expect(fixture.run).not.toHaveBeenCalled();
    expect(JSON.stringify(events)).not.toContain('revoked-provider-key');
    expect(JSON.stringify(events)).not.toContain('unrelated-gateway-key');
  });

  it('registers a native execution-run runtime without a V1 compatibility session', async () => {
    const { registrations, runtime } = await createNativeDeepSecRuntime();

    expect(registrations).toContainEqual({ family: 'agents', localId: 'deepsec' });
    expect(runtime.sessions).toBeUndefined();
    expect(runtime.executionRuns).toEqual(expect.objectContaining({ open: expect.any(Function) }));
  });

  it.each([true, false])('reviews exactly the canonical uncommitted paths including new files (explicit mode: %s)', async (includeExplicitMode) => {
    // Use the real Git status producer: pending paths include untracked files,
    // while an index-only change belongs to the other review area.
    const snapshot = buildGitSnapshot({ projectKey: 'machine:/repo', fetchedAt: 123, rootPath: '/repo',
      statusOutput: '# branch.head feature\0# branch.upstream origin/main\0'
        + '1 .M N... 100644 100644 100644 aaaaaaa bbbbbbb src/auth.ts\0'
        + '1 .M N... 100644 100644 100644 aaaaaaa bbbbbbb src/auth café.ts\0'
        + '1 M. N... 100644 100644 100644 aaaaaaa bbbbbbb src/other-area.ts\0'
        + '? src/brand-new.ts\0? src/brand-new.test.ts\0',
      includedNumStatOutput: '', pendingNumStatOutput: '',
    });
    const pendingEntries = snapshot.entries.filter(entry => entry.hasPendingDelta);
    expect(pendingEntries.filter(entry => entry.kind === 'untracked').map(entry => entry.path)).toEqual([
      'src/brand-new.test.ts', 'src/brand-new.ts',
    ]);
    const selectedPaths = pendingEntries.map(entry => entry.path);
    expect(selectedPaths).toContain('src/auth café.ts');
    let filesFromContents = '';
    const findings = JSON.stringify([{
      title: '[CRITICAL] Validate redirects', severity: 'CRITICAL',
      description: 'Validate redirect destinations before use.\n\n## Recommendation\n\nCheck roles.',
      metadata: { filePath: 'src/auth.ts', lineNumbers: [14048, 2, 4, 4], vulnSlug: 'CWE-601' },
    }]);
    const fixture = createRuntimeContext({
      async run(request) {
        const filesFromIndex = request.args?.indexOf('--files-from') ?? -1;
        const filesFromPath = filesFromIndex >= 0 ? request.args?.[filesFromIndex + 1] : undefined;
        if (filesFromPath) filesFromContents = await readFile(filesFromPath, 'utf8');
        if (request.args?.[0] === 'export') {
          await writeFile(request.args[request.args.indexOf('--out') + 1]!, findings, 'utf8');
        }
        return processResult();
      },
    });
    const { runtime } = await createNativeDeepSecRuntime();
    const opened = await runtime.executionRuns?.open(createOpenRequest({ includeExplicitMode, paths: selectedPaths,
      engineSelectedFiles: ['outside/engine-controlled.ts'],
    }), fixture.context);
    if (!opened) throw new Error('Expected native DeepSec execution run');

    const events = await watchToTerminal(opened);
    await opened.dispose();

    expect(events.map((event) => event.kind)).toEqual(['run-start', 'output-delta', 'run-complete']);
    expect(fixture.resolve).toHaveBeenCalledWith(expect.objectContaining({
      toolId: 'deepsec-cli',
      purpose: 'review security findings',
      cwd: '/repo',
    }));
    expect(fixture.run).toHaveBeenCalledWith(expect.objectContaining({
      executable: { kind: 'systemTool', id: 'deepsec-cli' },
      cwd: expect.any(String),
      env: expect.objectContaining({ AI_GATEWAY_API_KEY: 'gateway-key' }),
      args: ['process', '--project-id', 'happier-review', '--root', expect.any(String), '--files-from', expect.any(String), '--no-ignore', '--concurrency', '5',
        '--agent', 'claude', '--ai-provider', 'anthropic', '--ai-base-url', 'https://ai-gateway.vercel.sh'],
    }), expect.objectContaining({ signal: expect.any(AbortSignal) }));
    expect(filesFromContents.split('\n').filter(Boolean)).toEqual(selectedPaths);
    expect(filesFromContents).not.toContain('other-area.ts');
    expect(fixture.stat.mock.calls.map(([path]) => path.relativePath)).toEqual(selectedPaths);
    const output = readStructuredOutput(events);
    expect(output.findings[0]?.endLine).toBe(2);
    expect(output.proposedComments?.[0]?.body).toContain('`src/auth.ts:4`, `src/auth.ts:14048`');
    expect(output).toMatchObject({
      runRef: { runId: 'run-1', callId: 'deepsec:run-1' },
      reviewOutcome: 'complete',
      findings: [expect.objectContaining({
        severity: 'blocker',
        category: 'security',
        filePath: 'src/auth.ts',
        startLine: 2,
        ruleId: 'CWE-601',
        taxonomy: { family: 'cwe', id: 'CWE-601' },
        summary: expect.stringContaining('## Recommendation\n\nCheck roles.'),
      })],
      proposedComments: [expect.objectContaining({
        body: expect.stringContaining('## Recommendation\n\nCheck roles.'),
        anchor: { kind: 'line', filePath: 'src/auth.ts', line: 2 },
        severity: 'critical',
        tags: ['deepsec'],
      })],
    });
  });

  it.each(['scan', 'process', 'export'] as const)('retains the safe native %s failure through its terminal outcome', async phase => {
    const secret = 'deepsec-native-private-credential';
    const reason = `Native ${phase} failed: api_key=${secret}; /private/deepsec/workspace/token.log`;
    const fixture = createRuntimeContext({
      async run(request) {
        if (request.args?.[0] === phase) return {
          ...processResult(7),
          ...(phase === 'process' ? { termination: {
            observed: { kind: 'signal' as const, signal: 'SIGTERM' }, requestedBy: { kind: 'none' as const },
          } } : {}),
          stderr: new TextEncoder().encode(reason),
          stderrTruncated: true,
        };
        if (request.args?.[0] === 'export') {
          const outPath = request.args[request.args.indexOf('--out') + 1];
          await writeFile(outPath, '[]', 'utf8');
        }
        return processResult();
      },
    });
    const { runtime } = await createNativeDeepSecRuntime();
    const opened = await runtime.executionRuns?.open(createOpenRequest({
      runId: 'run-process-failed', mode: 'repository_security_audit',
      profileLocalId: 'repository-security-audit', confirmedCostWarning: true,
      engineId: 'agent:happier.review.deepsec/deepsec',
    }), fixture.context);
    if (!opened) throw new Error('Expected native DeepSec execution run');

    const events = await watchToTerminal(opened);
    await opened.dispose();

    const diagnostic = {
      code: 'deepsec_process_failed', severity: phase === 'process' ? 'warning' : 'error',
      message: expect.stringContaining(`Native ${phase} failed:`),
      details: { phase, exitCode: phase === 'process' ? null : 7, signal: phase === 'process' ? 'SIGTERM' : null,
        stdoutTruncated: false, stderrTruncated: true },
    };
    expect(events.at(-1)).toMatchObject(phase === 'process'
      ? { kind: 'run-complete' } : { kind: 'run-failed', diagnostic });
    expect(readStructuredOutput(events)).toMatchObject({
      reviewOutcome: phase === 'process' ? 'partial' : 'failed', diagnostics: [diagnostic],
    });
    const serialized = JSON.stringify(events);
    expect(serialized).not.toContain(secret);
    expect(serialized).not.toContain('/private/deepsec/workspace/token.log');
  });

  it('keeps native finding identity across wording and line changes when the anchored text is unique', async () => {
    let source = '';
    let scannedSource = '';
    let rows: ReadonlyArray<Readonly<{ line: number; title: string; rule?: string }>> = [];
    const fixture = createRuntimeContext({
      async readWorkspaceFile() { return new TextEncoder().encode(source); },
      async run(request) {
        if (request.args?.[0] === 'process') {
          const files = join(request.env?.DEEPSEC_DATA_ROOT ?? '', 'happier-review', 'files');
          await mkdir(files, { recursive: true });
          await writeFile(join(files, 'auth.json'), JSON.stringify({ filePath: 'src/auth.ts', status: 'analyzed',
            fileHash: createHash('sha256').update(scannedSource.replaceAll('\r\n', '\n')).digest('hex') }));
        }
        if (request.args?.[0] !== 'export') return processResult();
        const path = request.args[request.args.indexOf('--out') + 1];
        await writeFile(path, JSON.stringify(rows.map(({ line, title, rule }) => ({
          title, description: `${title} details`, severity: 'medium',
          metadata: { filePath: 'src/auth.ts', lineNumbers: [line], vulnSlug: rule ?? 'input-check' },
        }))));
        return processResult();
      },
    });
    const { runtime } = await createNativeDeepSecRuntime();
    async function keys(next: string, findings: typeof rows, lastScanned = next) {
      source = next;
      scannedSource = lastScanned;
      rows = findings;
      const request = createOpenRequest({ mode: 'repository_security_audit', profileLocalId: 'repository-security-audit' });
      const opened = await runtime.executionRuns?.open(request, fixture.context);
      if (!opened) throw new Error('Expected native DeepSec execution run');
      try { return readStructuredOutput(await watchToTerminal(opened)).findings.map(finding => finding.toolFindingKey); }
      finally { await opened.dispose(); }
    }
    const first = await keys('  checkInput(item);\r\ncheckOutput(item);', [
      { line: 1, title: 'First description' }, { line: 2, title: 'Other occurrence' },
    ]);
    expect(first).toEqual([expect.any(String), expect.any(String)]);
    expect(first[0]).not.toEqual(first[1]);
    expect(await keys('checkInput(item);', [{ line: 1, title: 'Unclassified finding', rule: 'other' }])).toEqual([undefined]);
    expect(await keys('\ncheckInput(item);', [{ line: 2, title: 'Rewritten description' }])).toEqual([first[0]]);
    expect(await keys('checkInput(item);\ncheckInput(item);', [{ line: 1, title: 'Repeated source line' }])).toEqual([undefined]);
    expect(await keys('checkInput(item);', [
      { line: 1, title: 'First finding on this line' }, { line: 1, title: 'Second finding on this line' },
    ])).toEqual([undefined, undefined]);
    expect(await keys('checkOutput(item);', [{ line: 1, title: 'File changed during the scan' }], 'checkInput(item);')).toEqual([undefined]);
  });

  it.each([undefined, 2])('passes the audit file limit and reports reduced coverage (%s)', async limit => {
    const fixture = createRuntimeContext({
      async run(request) {
        if (request.args?.[0] !== 'process') return runEmptyReview(request);
        const data = request.env?.DEEPSEC_DATA_ROOT;
        if (!data) throw new Error('Expected the native review data root');
        const files = join(data, 'happier-review', 'files');
        await mkdir(files, { recursive: true });
        const limitIndex = request.args.indexOf('--limit');
        const analyzed = limitIndex < 0 ? 3 : Number(request.args[limitIndex + 1]);
        for (const index of [1, 2, 3]) {
          await writeFile(join(files, `${index}.json`), JSON.stringify({
            filePath: `src/file-${index}.ts`,
            status: index <= analyzed ? 'analyzed' : 'pending',
            analysisHistory: index <= analyzed ? [{ phase: 'process' }] : [],
          }));
        }
        return processResult();
      },
    });
    const { runtime } = await createNativeDeepSecRuntime();
    const request = createOpenRequest({ mode: 'repository_security_audit', profileLocalId: 'repository-security-audit' });
    const opened = await runtime.executionRuns?.open({
      ...request,
      input: { ...request.input, structuredInput: { ...request.input.structuredInput,
        engines: { deepsec: { confirmedCostWarning: true, ...(limit === undefined ? {} : { limit }) } } } },
    }, fixture.context);
    if (!opened) throw new Error('Expected native DeepSec execution run');
    try {
      const events = await watchToTerminal(opened);
      const review = readStructuredOutput(events);
      expect(events.at(-1)?.kind).toBe('run-complete');
      if (limit === undefined) {
        expect(fixture.run.mock.calls.find(([call]) => call.args?.[0] === 'process')?.[0].args).not.toContain('--limit');
        expect(review.reviewOutcome).toBe('complete');
      } else {
        expect(review.reviewOutcome).toBe('partial');
        expect(review.overviewMarkdown).toMatch(/2 of 3/);
      }
    } finally { await opened.dispose(); }
  });

  it.each([false, true])('counts audit candidates through a private, cancelable native scan (cancelled: %s)', async cancelled => {
    const controller = new AbortController();
    const cwd = '/repo with spaces';
    let scanCwd: string | undefined;
    const fixture = createRuntimeContext({
      async run(request, options) {
        expect(request.args).toEqual(['scan', '--project-id', 'happier-review', '--root', cwd]);
        expect(request.cwd).not.toBe(cwd);
        expect(options?.signal).toBeDefined();
        if (!request.cwd) throw new Error('Expected a private command folder');
        scanCwd = request.cwd;
        expect(await readFile(join(scanCwd, 'deepsec.config.mjs'), 'utf8')).toContain('projects: []');
        if (cancelled) {
          controller.abort();
          options?.signal?.throwIfAborted();
        }
        const dataRoot = request.env?.DEEPSEC_DATA_ROOT;
        if (!dataRoot) throw new Error('Expected a private data folder');
        const records = join(dataRoot, 'happier-review', 'files');
        await mkdir(records, { recursive: true });
        for (const [index, filePath] of ['src/path one.ts', 'src/nested/path two.ts', 'src-other/path.ts'].entries()) {
          await writeFile(join(records, `${index}.json`), JSON.stringify({ filePath, status: 'pending' }), 'utf8');
        }
        return processResult();
      },
    });
    const kit = await createPluginTestkit({ manifest: PLUGIN_MANIFEST, module: { activate } });
    try {
      const profile = PLUGIN_MANIFEST.contributes.executionRunProfiles.find(profile => profile.id === 'repository-security-audit');
      const actionId = profile?.estimateAction;
      expect(actionId).toBe('count');
      if (!actionId) throw new Error('Expected a native audit count Action');
      const request = kit.invokeAction(actionId, { cwd, options: { folder: 'src', limit: 1 },
        reviewer: { agentId: 'codex', modelId: 'gpt-5.5' } }, {
        surface: 'plugin', signal: controller.signal, services: { exec: fixture.context.services.exec },
      });
      if (cancelled) await expect(request).rejects.toMatchObject({ code: 'plugin_action_aborted' });
      else await expect(request).resolves.toEqual({ count: 2, unit: 'files' });
      expect(fixture.run).toHaveBeenCalledTimes(1);
      expect(fixture.checkReadiness).not.toHaveBeenCalled();
      expect(scanCwd).toBeDefined();
      if (scanCwd) await expect(readFile(join(scanCwd, 'deepsec.config.mjs'))).rejects.toMatchObject({ code: 'ENOENT' });
    } finally { await kit.dispose(); }
  });

  it('takes over only successfully analyzed native records with the same scan hash', async () => {
    const temporary = createSecureTempDirectorySync({ prefix: 'deepsec-audits' });
    const dataDirectory: PluginServices['fs']['getPluginDataDirectory'] = async ({ relativePath }) => {
      const path = join(temporary.path, relativePath ?? '');
      await mkdir(path, { recursive: true });
      return path;
    };
    let files = new Map([
      ['unchanged.ts', 'stable'], ['changed.ts', 'old'], ['removed.ts', 'old'],
      ['failed.ts', 'retry'], ['skipped.ts', 'retry'],
    ]);
    const attempted: string[][] = [];
    let activeRequester: string | undefined;
    let leaveUnattributed = false;
    let work: Extract<AgentExecutionRunOpenRequest, { kind: 'create' }>['openReviewWork'];
    const fixture = createRuntimeContext({
      getPluginDataDirectory: dataDirectory,
      async readWorkspaceFile({ relativePath }) {
        const source = files.get(relativePath);
        if (source === undefined) throw new Error('File removed');
        return new TextEncoder().encode(source);
      },
      async run(request) {
        const records = join(request.env!.DEEPSEC_DATA_ROOT!, 'happier-review', 'files');
        switch (request.args?.[0]) {
          case 'scan': {
            await mkdir(records, { recursive: true });
            for (const [filePath, source] of files) {
              await writeFile(join(records, filePath + '.json'), JSON.stringify({
                filePath, status: 'pending', fileHash: createHash('sha256').update(source).digest('hex'),
                analysisHistory: [], findings: [],
              }));
            }
            return processResult();
          }
          case 'process': {
            const current: string[] = [];
            attempted.push(current);
            const limit = request.args.indexOf('--limit');
            for (const name of (await readdir(records)).sort()) {
              if (limit >= 0 && current.length >= Number(request.args[limit + 1])) break;
              const path = join(records, name);
              const row = JSON.parse(await readFile(path, 'utf8'));
              if (row.status === 'analyzed') continue;
              current.push(row.filePath);
              const first = attempted.length === 1;
              const failed = first && row.filePath === 'failed.ts';
              const skipped = first && row.filePath === 'skipped.ts';
              row.status = failed ? 'error' : 'analyzed';
              row.analysisHistory.push({ phase: 'process', ...(skipped || first && row.filePath === 'unchanged.ts' ? {
                refusal: { refused: true, skipped: [{ filePath: 'skipped.ts' }] },
              } : {}) });
              row.findings = failed || skipped ? [] : [{
                title: `Finding in ${row.filePath}`, description: `Content: ${files.get(row.filePath)}${activeRequester ? ` (${activeRequester})` : ''}`, severity: 'MEDIUM',
                metadata: { filePath: row.filePath, lineNumbers: [] },
              }];
              await writeFile(path, JSON.stringify(row));
            }
            return processResult(attempted.length === 1 ? 1 : 0);
          }
          case 'export': {
            const findings = (await Promise.all((await readdir(records)).sort()
              .map(async name => JSON.parse(await readFile(join(records, name), 'utf8')).findings))).flat();
            await writeFile(request.args[request.args.indexOf('--out') + 1], JSON.stringify(findings));
            return processResult();
          }
          default: throw new Error('Unexpected native command');
        }
      },
    });
    const { runtime } = await createNativeDeepSecRuntime();
    const kit = await createPluginTestkit({ manifest: PLUGIN_MANIFEST, module: { activate } });
    async function audit(changedOnly?: boolean, modelId = 'claude-opus-4-8', limit?: number) {
      const request = createOpenRequest({ mode: 'repository_security_audit', profileLocalId: 'repository-security-audit' });
      const opened = await runtime.executionRuns?.open({
        ...request, ...(work ? { openReviewWork: work } : {}), modelSelection: { modelId },
        input: { ...request.input, structuredInput: { ...request.input.structuredInput,
          engines: { deepsec: { confirmedCostWarning: true, ...(changedOnly === undefined ? {} : { changedOnly }), ...(limit === undefined ? {} : { limit }) } } } },
      }, { ...fixture.context, ...(!leaveUnattributed ? { requesterAccount: { accountId: activeRequester ?? 'ada' } } : {}) });
      if (!opened) throw new Error('Expected native DeepSec execution run');
      try { return readStructuredOutput(await watchToTerminal(opened)); }
      finally { await opened.dispose(); }
    }
    const count = (accountId?: string) => kit.invokeAction('count', { cwd: '/repo', options: { changedOnly: true, limit: 1 },
      reviewer: { agentId: 'claude', modelId: 'claude-opus-4-8' } }, {
      surface: 'plugin', services: { exec: fixture.context.services.exec, fs: fixture.context.services.fs },
      ...(accountId ? { requesterAccount: { accountId } } : {}),
    });
    try {
      expect(await audit(true)).toMatchObject({
        reviewOutcome: 'partial',
        overviewMarkdown: expect.stringMatching(/No earlier audit/i),
      });
      files.delete('removed.ts');
      files.set('changed.ts', 'new');
      files.set('added.ts', 'new');
      await expect(count('ada')).resolves.toEqual({ count: 4, unit: 'files' });
      const limited = await audit(true, undefined, 1);
      expect(attempted[1]).toEqual(['added.ts']);
      expect(limited).toMatchObject({ reviewOutcome: 'partial', overviewMarkdown: expect.stringMatching(/2 of 5/) });
      const reused = await audit(true);
      expect(attempted[2]).toEqual(['changed.ts', 'failed.ts', 'skipped.ts']);
      expect(reused).toMatchObject({ reviewOutcome: 'complete', overviewMarkdown: expect.stringMatching(/2 files from the last audit/i) });
      expect(reused.findings.map(finding => finding.filePath)).toEqual(['added.ts', 'unchanged.ts', 'changed.ts', 'failed.ts', 'skipped.ts']);
      expect(reused.findings.find(finding => finding.filePath === 'changed.ts')?.summary).toContain('Content: new');

      expect(await audit(true, 'another-model')).toMatchObject({ overviewMarkdown: expect.stringMatching(/No earlier audit/i) });
      expect(attempted[3]).toHaveLength(files.size);
      const unset = await audit();
      const off = await audit(false);
      expect(attempted.slice(4).map(paths => paths.length)).toEqual([files.size, files.size]);
      const { generatedAtMs: _unsetAt, ...unsetResult } = unset;
      const { generatedAtMs: _offAt, ...offResult } = off;
      expect(offResult).toEqual(unsetResult);
      const processArgs = fixture.run.mock.calls.filter(([request]) => request.args?.[0] === 'process').map(([request]) => request.args);
      expect(processArgs.at(-1)).toEqual(processArgs.at(-2));
      const isolatedCases = ['grace', undefined] as const;
      for (const person of isolatedCases) {
        activeRequester = person ?? 'unknown';
        leaveUnattributed = !person;
        await expect(count(person)).resolves.toEqual({ count: files.size, unit: 'files' });
        const fresh = await audit(true);
        expect(attempted.at(-1)).toHaveLength(files.size);
        expect(fresh.findings.every(finding => finding.summary.includes(`(${activeRequester})`))).toBe(true);
      }
      await expect(count()).resolves.toEqual({ count: files.size, unit: 'files' });
      await expect(count('ada')).resolves.toEqual({ count: 0, unit: 'files' });
      await expect(count('grace')).resolves.toEqual({ count: 0, unit: 'files' });

      activeRequester = undefined;
      leaveUnattributed = false;
      files.delete('skipped.ts');
      files.set('failed.ts', 'changed outside the limit');
      await audit(false, undefined, 1);
      expect(attempted.at(-1)).toEqual(['added.ts']);
      await expect(count('ada')).resolves.toEqual({ count: 1, unit: 'files' });
      const merged = await audit(true);
      expect(attempted.at(-1)).toEqual(['failed.ts']);
      expect(merged.findings.map(finding => finding.filePath)).toEqual(['added.ts', 'changed.ts', 'unchanged.ts', 'failed.ts']);

      const retryRoot = join(temporary.path, 'retry-scan');
      const retryRecords = join(retryRoot, 'happier-review', 'files');
      await mkdir(retryRecords, { recursive: true });
      const oldSource = 'scanned before Retry';
      await writeFile(join(retryRecords, 'retry.ts.json'), JSON.stringify({
        filePath: 'retry.ts', status: 'pending', fileHash: createHash('sha256').update(oldSource).digest('hex'),
        analysisHistory: [], findings: [],
      }));
      files = new Map([['retry.ts', 'workspace changed after the saved scan']]);
      work = async () => ({ directory: retryRoot, phase: 'continue', async markPrepared() {} });
      const retried = await audit();
      expect(retried.findings[0]?.summary).toContain('workspace changed after the saved scan');
      files.set('retry.ts', oldSource);
      await expect(count('ada')).resolves.toEqual({ count: 1, unit: 'files' });
    } finally { await kit.dispose(); temporary.cleanup(); }
  });

  it('selects repository audit mode from the canonical execution-run profile', async () => {
    expect(PLUGIN_MANIFEST.contributes?.executionRunProfiles?.find(profile => profile.id === 'repository-security-audit')?.defaults.retention)
      .toBe('ephemeral');
    const fixture = createRuntimeContext();
    const { runtime } = await createNativeDeepSecRuntime();
    const opened = await runtime.executionRuns?.open(createOpenRequest({
      runId: 'run-repository-audit-profile',
      profileLocalId: 'repository-security-audit',
      includeExplicitMode: false,
      confirmedCostWarning: true,
    }), fixture.context);
    if (!opened) throw new Error('Expected native DeepSec execution run');

    const events = await watchToTerminal(opened);
    await opened.dispose();

    expect(events.at(-1)?.kind).toBe('run-complete');
    expect(fixture.run.mock.calls.map(([request]) => request.args)).toEqual([
      ['scan', '--project-id', 'happier-review', '--root', '/repo'],
      expect.arrayContaining(['process', '--project-id', 'happier-review', '--root', '/repo', '--agent', 'claude',
        '--ai-provider', 'anthropic', '--ai-base-url', 'https://ai-gateway.vercel.sh', '--concurrency', '5']),
      ['export', '--project-id', 'happier-review', '--format', 'json', '--out', expect.any(String)],
    ]);
    expect(readStructuredOutput(events)).toMatchObject({ reviewOutcome: 'complete', findings: [] });
  });

  it.each([
    { profileLocalId: 'review', engineId: 'agent:happier.review.deepsec/deepsec', commands: ['process', 'export'] },
    { profileLocalId: 'repository-security-audit', engineId: 'deepsec', commands: ['scan', 'process', 'export'] },
  ])('requires fresh paid-start consent and allows an explicit retry ($profileLocalId)', async ({ profileLocalId, engineId, commands }) => {
    const profile = PLUGIN_MANIFEST.contributes?.executionRunProfiles?.find(profile => profile.id === profileLocalId);
    const consentOption = profile?.metadata?.reviewCostConsentOption;
    expect(consentOption).toBe('confirmedCostWarning');
    if (typeof consentOption !== 'string') throw new Error('Expected per-start cost consent option');
    const fixture = createRuntimeContext();
    const context = fixture.context;
    const { runtime } = await createNativeDeepSecRuntime();
    const opened = await runtime.executionRuns?.open(createOpenRequest({
      runId: 'run-confirmation-required',
      profileLocalId, engineId,
      includeExplicitMode: false,
      confirmedCostWarning: false,
    }), context);
    if (!opened) throw new Error('Expected native DeepSec execution run');

    const events = await watchToTerminal(opened);
    await opened.dispose();

    expect(events.at(-1)).toMatchObject({ kind: 'run-failed', diagnostic: { code: 'deepsec_confirmation_required' } });
    expect(readStructuredOutput(events)).toMatchObject({
      status: 'failed',
      error: { code: 'deepsec_confirmation_required' },
      warning: { status: 'requires_confirmation' },
    });
    expect(fixture.checkReadiness).not.toHaveBeenCalled();
    expect(fixture.stat).not.toHaveBeenCalled();
    expect(fixture.resolve).not.toHaveBeenCalled();
    expect(fixture.run).not.toHaveBeenCalled();

    const acceptedRequest = createOpenRequest({
      runId: 'run-confirmed-retry',
      profileLocalId, engineId,
      includeExplicitMode: false,
      confirmedCostWarning: false,
    });
    const retried = await runtime.executionRuns?.open({ ...acceptedRequest, input: { ...acceptedRequest.input,
      structuredInput: { ...acceptedRequest.input.structuredInput as Record<string, unknown>,
        engines: { [engineId]: { [consentOption]: true } } },
    } }, context);
    if (!retried) throw new Error('Expected explicit DeepSec retry');
    const retryEvents = await watchToTerminal(retried);
    await retried.dispose();
    expect(retryEvents.at(-1)?.kind).toBe('run-complete');
    expect(fixture.run.mock.calls.map(([request]) => request.args?.[0])).toEqual(commands);

    const next = await runtime.executionRuns?.open(createOpenRequest({ runId: 'run-next-unconfirmed',
      profileLocalId, engineId, includeExplicitMode: false, confirmedCostWarning: false,
    }), context);
    if (!next) throw new Error('Expected next DeepSec review');
    const nextEvents = await watchToTerminal(next);
    await next.dispose();
    expect(nextEvents.at(-1)).toMatchObject({ kind: 'run-failed', diagnostic: { code: 'deepsec_confirmation_required' } });
    expect(fixture.run.mock.calls.map(([request]) => request.args?.[0])).toEqual(commands);
  });

  it.each([false, true])('delivers repository audit partial findings to host normalization (findings present: %s)', async hasFindings => {
    const fixture = createRuntimeContext({
      async run(request) {
        if (request.args?.[0] === 'process') return processResult(2);
        if (request.args?.[0] === 'export') {
          const outIndex = request.args.indexOf('--out');
          const outPath = request.args[outIndex + 1];
          if (!outPath) throw new Error('Expected native export output path');
          await writeFile(outPath, JSON.stringify(hasFindings ? [{
            title: 'Validate redirects', description: 'Validate redirect destinations before use.', severity: 'CRITICAL',
            metadata: { filePath: 'src/auth.ts', lineNumbers: [2] },
          }] : []), 'utf8');
        }
        return processResult();
      },
    });
    const { runtime } = await createNativeDeepSecRuntime();
    const opened = await runtime.executionRuns?.open(createOpenRequest({
      runId: 'run-partial-repository-audit',
      profileLocalId: 'repository-security-audit',
      includeExplicitMode: false,
      confirmedCostWarning: true,
    }), fixture.context);
    if (!opened) throw new Error('Expected native DeepSec execution run');

    const events = await watchToTerminal(opened);
    await opened.dispose();

    expect(events.at(-1)?.kind).toBe('run-complete');
    expect(readStructuredOutput(events)).toMatchObject({
      reviewOutcome: 'partial',
      findings: hasFindings ? [expect.objectContaining({ filePath: 'src/auth.ts', startLine: 2 })] : [],
      diagnostics: [{
        code: 'deepsec_process_failed',
        severity: 'warning',
        details: { exitCode: 2, signal: null, phase: 'process' },
      }],
      limits: { findingsTruncated: true, patchesTruncated: false },
    });
  });

  it('preserves coverage and native keys on the failed OpenAI audit', async () => {
    const source = '\ncheckDestination(value);';
    const fixture = createRuntimeContext({
      async readWorkspaceFile() { return new TextEncoder().encode(source); },
      async run(request) {
        if (request.args?.[0] === 'process') {
          const files = join(request.env!.DEEPSEC_DATA_ROOT!, 'happier-review', 'files');
          await mkdir(files, { recursive: true });
          await writeFile(join(files, 'redirect.json'), JSON.stringify({
            filePath: 'src/redirect.ts', status: 'analyzed',
            fileHash: createHash('sha256').update(source).digest('hex'),
            analysisHistory: [{ phase: 'process' }],
          }));
          await writeFile(join(files, 'skipped.json'), JSON.stringify({
            filePath: 'src/skipped.ts', status: 'error',
            analysisHistory: [{ phase: 'process', refusal: { refused: true, skipped: [{ filePath: 'src/skipped.ts' }] } }],
          }));
          return {
            ...processResult(1),
            stdout: new TextEncoder().encode('Batch 1/2 failed: Network error (1 in flight, 1/2 done)\n'
              + 'Batch 2/2 failed: This content was flagged for possible cybersecurity risk. If this seems wrong, try rephrasing your request. (0 in flight, 2/2 done)\n'),
          };
        }
        if (request.args?.[0] === 'export') {
          const outPath = request.args[request.args.indexOf('--out') + 1];
          await writeFile(outPath, JSON.stringify([{
            title: 'Validate redirect destinations', description: 'Validate redirect destinations before use.',
            severity: 'MEDIUM', metadata: { filePath: 'src/redirect.ts', lineNumbers: [2], vulnSlug: 'input-check' },
          }]), 'utf8');
        }
        return processResult();
      },
    });
    const { runtime } = await createNativeDeepSecRuntime();
    const opened = await runtime.executionRuns?.open(createOpenRequest({
      runId: 'run-blocked-audit',
      profileLocalId: 'repository-security-audit',
      includeExplicitMode: false,
      confirmedCostWarning: true,
    }), fixture.context);
    if (!opened) throw new Error('Expected native DeepSec execution run');

    const events = await watchToTerminal(opened);
    await opened.dispose();
    expect(events.at(-1)).toMatchObject({
      kind: 'run-failed',
      diagnostic: { code: 'deepsec_openai_security_refusal', remediation: { kind: 'openUrl' } },
    });
    expect(readStructuredOutput(events)).toMatchObject({
      reviewOutcome: 'failed',
      error: { code: 'deepsec_openai_security_refusal' },
      overviewMarkdown: expect.stringMatching(/Retrying won't lift this[\s\S]*src\/skipped.ts/),
      findings: [expect.objectContaining({ filePath: 'src/redirect.ts', toolFindingKey: expect.any(String) })],
    });
  });

  it('publishes the files DeepSec could not fully review even when the export is empty', async () => {
    const fixture = createRuntimeContext({
      async run(request) {
        if (request.args?.[0] === 'process') {
          const directory = join(request.env!.DEEPSEC_DATA_ROOT!, 'happier-review', 'files', 'src');
          await mkdir(directory, { recursive: true });
          const refusal = { refused: true, skipped: [{ filePath: 'src/partly-read.ts', reason: 'Read only one function.' }] };
          await writeFile(join(directory, 'partly-read.ts.json'), JSON.stringify({
            filePath: 'src/partly-read.ts',
            analysisHistory: [{ phase: 'process', refusal }, { phase: 'revalidate' }],
          }));
          await writeFile(join(directory, 'read.ts.json'), JSON.stringify({
            filePath: 'src/read.ts',
            analysisHistory: [{ phase: 'process', refusal }, { phase: 'process', refusal: { refused: false } }],
          }));
        }
        return runEmptyReview(request);
      },
    });
    const { runtime } = await createNativeDeepSecRuntime();
    const opened = await runtime.executionRuns?.open(createOpenRequest({
      runId: 'run-incomplete-coverage',
      profileLocalId: 'repository-security-audit',
      includeExplicitMode: false,
      confirmedCostWarning: true,
    }), fixture.context);
    if (!opened) throw new Error('Expected native DeepSec execution run');
    const events = await watchToTerminal(opened);
    await opened.dispose();

    const output = readStructuredOutput(events);
    expect(output).toMatchObject({ reviewOutcome: 'partial', findings: [] });
    expect(output.overviewMarkdown).toContain('did not fully read 1 file: `src/partly-read.ts`');
    expect(output.overviewMarkdown).not.toContain('src/read.ts');
  });

  it('uses only host-resolved selected review-scope paths for selected-file reviews', async () => {
    let filesFromContents = '';
    const fixture = createRuntimeContext({
      async run(request) {
        if (request.args?.[0] === 'export') return runEmptyReview(request);
        const filesFromIndex = request.args?.indexOf('--files-from') ?? -1;
        const filesFromPath = filesFromIndex >= 0 ? request.args?.[filesFromIndex + 1] : undefined;
        if (filesFromPath) filesFromContents = await readFile(filesFromPath, 'utf8');
        return processResult();
      },
    });
    const { runtime } = await createNativeDeepSecRuntime();
    const opened = await runtime.executionRuns?.open(createOpenRequest({
      runId: 'run-selected-scope',
      mode: 'selected_files',
      paths: ['src/auth.ts', 'src/api.ts'],
      engineSelectedFiles: ['outside/engine-controlled.ts'],
    }), fixture.context);
    if (!opened) throw new Error('Expected native DeepSec execution run');

    const events = await watchToTerminal(opened);
    await opened.dispose();

    expect(events.at(-1)?.kind).toBe('run-complete');
    expect(filesFromContents).toBe('src/auth.ts\nsrc/api.ts\n');
    expect(fixture.stat).toHaveBeenNthCalledWith(1, {
      root: 'workspace',
      relativePath: 'src/auth.ts',
    }, { signal: expect.any(AbortSignal) });
    expect(fixture.stat).toHaveBeenNthCalledWith(2, {
      root: 'workspace',
      relativePath: 'src/api.ts',
    }, { signal: expect.any(AbortSignal) });
  });

  it('maps host SCM paths from the worktree root into the admitted workspace before writing the file list', async () => {
    let filesFromContents = '';
    const fixture = createRuntimeContext({
      async run(request) {
        if (request.args?.[0] === 'export') return runEmptyReview(request);
        const filesFromIndex = request.args?.indexOf('--files-from') ?? -1;
        const filesFromPath = filesFromIndex >= 0 ? request.args?.[filesFromIndex + 1] : undefined;
        if (filesFromPath) filesFromContents = await readFile(filesFromPath, 'utf8');
        return processResult();
      },
    });
    const { runtime } = await createNativeDeepSecRuntime();
    const opened = await runtime.executionRuns?.open(createOpenRequest({
      runId: 'run-selected-subdirectory',
      cwd: '/repo/packages/mobile',
      mode: 'selected_files',
      scmReviewScope: createSupportedScmReviewScope(['packages/mobile/src/auth.ts']),
    }), fixture.context);
    if (!opened) throw new Error('Expected native DeepSec execution run');

    const events = await watchToTerminal(opened);
    await opened.dispose();

    expect(events.at(-1)?.kind).toBe('run-complete');
    expect(filesFromContents).toBe('src/auth.ts\n');
    expect(fixture.stat).toHaveBeenCalledWith({
      root: 'workspace',
      relativePath: 'src/auth.ts',
    }, { signal: expect.any(AbortSignal) });
  });

  it('fails selected-file scope before readiness or process launch when host filesystem containment rejects a path', async () => {
    const fixture = createRuntimeContext({
      async stat() {
        throw Object.assign(new Error('path resolves outside workspace'), {
          code: 'plugin_fs_path_denied',
        });
      },
    });
    const { runtime } = await createNativeDeepSecRuntime();
    const opened = await runtime.executionRuns?.open(createOpenRequest({
      runId: 'run-selected-symlink-escape',
      mode: 'selected_files',
      paths: ['src/link-outside.ts'],
    }), fixture.context);
    if (!opened) throw new Error('Expected native DeepSec execution run');

    const events = await watchToTerminal(opened);
    await opened.dispose();

    expect(events.at(-1)).toMatchObject({ kind: 'run-failed', diagnostic: { code: 'deepsec_scope_failed' } });
    expect(readStructuredOutput(events)).toMatchObject({
      status: 'failed',
      error: { code: 'deepsec_scope_failed' },
      summary: 'DeepSec selected-file scope validation failed.',
      diagnostics: [{
        code: 'scope_path_unavailable',
        severity: 'error',
        messageKey: 'plugins.fs.scopedPathList.scopeUnavailable',
        path: 'src/link-outside.ts',
      }],
    });
    expect(fixture.stat).toHaveBeenCalledWith({
      root: 'workspace',
      relativePath: 'src/link-outside.ts',
    }, { signal: expect.any(AbortSignal) });
    expect(fixture.checkReadiness).not.toHaveBeenCalled();
    expect(fixture.resolve).not.toHaveBeenCalled();
    expect(fixture.run).not.toHaveBeenCalled();
  });

  it('leaves lexical traversal to the host filesystem boundary, its one containment decider', async () => {
    const fixture = createRuntimeContext({
      async stat() {
        throw Object.assign(new Error('Filesystem path traversal is not allowed'), {
          code: 'plugin_fs_path_denied',
        });
      },
    });
    const { runtime } = await createNativeDeepSecRuntime();
    const opened = await runtime.executionRuns?.open(createOpenRequest({
      runId: 'run-selected-traversal',
      mode: 'selected_files',
      paths: ['../outside.ts'],
    }), fixture.context);
    if (!opened) throw new Error('Expected native DeepSec execution run');

    const events = await watchToTerminal(opened);
    await opened.dispose();

    expect(readStructuredOutput(events)).toMatchObject({
      status: 'failed',
      error: { code: 'deepsec_scope_failed' },
      diagnostics: [{ code: 'scope_path_unavailable', path: '../outside.ts' }],
    });
    expect(fixture.stat).toHaveBeenCalledWith({ root: 'workspace', relativePath: '../outside.ts' },
      { signal: expect.any(AbortSignal) });
    expect(fixture.run).not.toHaveBeenCalled();
  });

  it.each(['src/auth.ts ', ' src/auth.ts'])('refuses native-unrepresentable selected path %j after host admission', async selectedPath => {
    const fixture = createRuntimeContext();
    const { runtime } = await createNativeDeepSecRuntime();
    const opened = await runtime.executionRuns?.open(createOpenRequest({ mode: 'selected_files', paths: [selectedPath] }), fixture.context);
    if (!opened) throw new Error('Expected native DeepSec execution run');
    const events = await watchToTerminal(opened);
    await opened.dispose();
    expect(events.at(-1)).toMatchObject({ kind: 'run-failed', diagnostic: { code: 'deepsec_scope_failed' } });
    expect(fixture.stat).toHaveBeenCalledWith({ root: 'workspace', relativePath: selectedPath },
      { signal: expect.any(AbortSignal) });
    expect(fixture.run).not.toHaveBeenCalled();
  });

  it('rejects a selected directory before readiness or process launch', async () => {
    const fixture = createRuntimeContext({
      async stat() {
        return { kind: 'directory', size: 0, modifiedAtMs: 0 };
      },
    });
    const { runtime } = await createNativeDeepSecRuntime();
    const opened = await runtime.executionRuns?.open(createOpenRequest({
      runId: 'run-selected-directory',
      mode: 'selected_files',
      paths: ['src'],
    }), fixture.context);
    if (!opened) throw new Error('Expected native DeepSec execution run');

    const events = await watchToTerminal(opened);
    await opened.dispose();

    expect(readStructuredOutput(events)).toMatchObject({
      status: 'failed',
      error: { code: 'deepsec_scope_failed' },
      diagnostics: [expect.objectContaining({
        code: 'scope_path_unavailable',
        path: 'src',
      })],
    });
    expect(fixture.checkReadiness).not.toHaveBeenCalled();
    expect(fixture.resolve).not.toHaveBeenCalled();
    expect(fixture.run).not.toHaveBeenCalled();
  });

  it('rejects unsupported host SCM scope before readiness or executable resolution', async () => {
    const fixture = createRuntimeContext();
    const { runtime } = await createNativeDeepSecRuntime();
    const opened = await runtime.executionRuns?.open(createOpenRequest({
      runId: 'run-unsupported-scope',
      scmReviewScope: {
        kind: 'review_scm_scope.v1',
        status: 'unsupported',
        scmBackendId: null,
        scmMode: null,
        repositoryRoot: null,
        worktreeRoot: null,
        baseRef: { source: 'unavailable', ref: null },
        selectedPaths: [],
        committedPaths: [],
        uncommittedPaths: [],
        changedPaths: [],
        diff: { committedAvailable: false, uncommittedAvailable: false },
        diagnostics: [{
          code: 'not_repository',
          severity: 'error',
          message: 'The selected path is not a source-control repository.',
        }],
      },
    }), fixture.context);
    if (!opened) throw new Error('Expected native DeepSec execution run');

    const events = await watchToTerminal(opened);
    await opened.dispose();

    expect(events.at(-1)).toMatchObject({
      kind: 'run-failed',
      diagnostic: { message: expect.stringMatching(/source-control repository/i) },
    });
    expect(fixture.checkReadiness).not.toHaveBeenCalled();
    expect(fixture.resolve).not.toHaveBeenCalled();
    expect(fixture.run).not.toHaveBeenCalled();
  });

  const bundledClaudeRoutes: readonly Readonly<{
    route: string;
    launchEnvironment: NonNullable<AgentExecutionRunOpenRequest['launchEnvironment']>;
    providerBinding?: AgentExecutionRunOpenRequest['providerBinding'];
    runnerAgentTarget?: AgentExecutionRunOpenRequest['runnerAgentTarget'];
  }>[] = [
    { route: 'Provider', launchEnvironment: { values: { ANTHROPIC_API_KEY: 'provider-key' }, unset: [] },
      providerBinding: { connectionId: 'claude-provider', model: { id: 'selected-model', name: 'Selected' },
        upstream: { protocol: 'anthropic', normalizedUrl: 'https://api.anthropic.com', credential: 'apiKey' },
        materialization: { v: 1, kind: 'spawnEnv' } } },
    { route: 'subscription', launchEnvironment: { values: { CLAUDE_CODE_OAUTH_TOKEN: 'subscription-token' }, unset: [] } },
    { route: 'explicit Gateway', launchEnvironment: { values: { AI_GATEWAY_API_KEY: 'gateway-key' }, unset: [] },
      runnerAgentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } },
  ];
  it.each(bundledClaudeRoutes)('runs the $route route with bundled Claude and no host Agent CLI', async ({ route, ...launch }) => {
    const fixture = createRuntimeContext({ checkReadiness: async () => ({ launchable: [] }) });
    const { runtime } = await createNativeDeepSecRuntime();
    const opened = await runtime.executionRuns?.open({ ...createOpenRequest(), ...launch }, fixture.context);
    if (!opened) throw new Error(`Expected DeepSec execution for ${route}`);
    const events = await watchToTerminal(opened);
    await opened.dispose();

    expect(events.at(-1)).toMatchObject({ kind: 'run-complete' });
    expect(fixture.run.mock.calls.find(([request]) => request.args?.[0] === 'process')?.[0]).toMatchObject({
      args: expect.arrayContaining(['--agent', 'claude']),
      env: { CLAUDE_CODE_EXECUTABLE: expect.stringMatching(/\.claude-launcher\.mjs$/u) },
    });
    expect(fixture.checkReadiness).not.toHaveBeenCalled();
  });

  it.each([
    { route: 'native Claude login', gateway: false, agent: 'claude', candidates: ['claude'] },
    { route: 'automatic Gateway', gateway: true, agent: null, candidates: ['claude', 'codex'] },
    { route: 'explicit Codex Gateway', gateway: true, agent: 'codex', candidates: ['codex'],
      recovery: /install.*Codex CLI.*Machine/i },
  ])('still requires host Agent CLI readiness for $route', async ({ gateway, agent, candidates, recovery }) => {
    const fixture = createRuntimeContext({ checkReadiness: async () => ({ launchable: [] }) });
    const { runtime } = await createNativeDeepSecRuntime();
    const opened = await runtime.executionRuns?.open({
      ...createOpenRequest(),
      launchEnvironment: { values: gateway ? { AI_GATEWAY_API_KEY: 'gateway-key' } : {}, unset: [] },
      ...(agent ? { runnerAgentTarget: { kind: 'agent', identity: { pluginId: `happier.agent.${agent}`, localId: agent } } } : {}),
    }, fixture.context);
    if (!opened) throw new Error('Expected DeepSec execution');
    const events = await watchToTerminal(opened);
    await opened.dispose();

    expect(events.at(-1)).toMatchObject({ kind: 'run-failed', diagnostic: { code: 'deepsec_readiness_failed' } });
    if (recovery) {
      expect(events.at(-1)).toMatchObject({ diagnostic: { message: expect.stringMatching(recovery) } });
      expect(readStructuredOutput(events)).toMatchObject({ overviewMarkdown: expect.stringMatching(recovery) });
    }
    expect(fixture.checkReadiness).toHaveBeenCalledWith(expect.objectContaining({ candidates }));
    expect(fixture.run).not.toHaveBeenCalled();
  });

  it('uses host Agent CLI readiness without undeclared system-tool probes', async () => {
    const fixture = createRuntimeContext();
    const { runtime } = await createNativeDeepSecRuntime();
    const opened = await runtime.executionRuns?.open(createOpenRequest(), fixture.context);
    if (!opened) throw new Error('Expected native DeepSec execution run');

    const events = await watchToTerminal(opened);
    await opened.dispose();

    expect(fixture.checkReadiness).toHaveBeenCalledWith(expect.objectContaining({
      candidates: ['claude', 'codex'],
      requirement: 'any',
      cwd: '/repo',
      projectId: 'project-1',
      workspaceId: 'workspace-1',
      signal: expect.any(AbortSignal),
    }));
    expect(fixture.resolve.mock.calls.map(([request]) => request.toolId)).toEqual(['deepsec-cli']);
    expect(events.at(-1)?.kind).toBe('run-complete');
    expect(JSON.stringify(readStructuredOutput(events))).not.toContain('claude-or-codex');
  });

  it.each([
    { ready: ['claude'], agent: 'claude', provider: 'anthropic', key: 'ANTHROPIC_API_KEY' },
    { ready: ['codex'], agent: 'codex', provider: 'openai', key: 'OPENAI_API_KEY' },
    { ready: ['claude', 'codex'], agent: 'codex', provider: 'openai', key: 'OPENAI_API_KEY' },
  ])('uses the host-selected Machine login with blank competing credentials on the ready $agent harness after a Gateway unset', async ({ ready, agent, provider, key }) => {
    vi.stubEnv('AI_GATEWAY_API_KEY', 'ambient-key-must-not-be-used');
    const fixture = createRuntimeContext({ checkReadiness: async () => ({ launchable: ready.map(agentId => ({ agentId })) }) });
    const { runtime } = await createNativeDeepSecRuntime();
    const opened = await runtime.executionRuns?.open({
      ...createOpenRequest({ runId: 'run-unset' }),
      launchEnvironment: {
        values: { AI_GATEWAY_API_KEY: 'projected-key' },
        unset: ['ai_gateway_api_key'],
      },
    }, fixture.context);
    if (!opened) throw new Error('Expected native DeepSec execution run');

    const events = await watchToTerminal(opened);
    await opened.dispose();

    expect(events.at(-1)).toMatchObject({ kind: 'run-complete' });
    expect(fixture.run).toHaveBeenCalled();
    for (const [request] of fixture.run.mock.calls) {
      expect(request.env).toMatchObject(Object.fromEntries(DEEPSEC_PROVIDER_ENV_KEYS.map(name => [name, ''])));
      if (request.args?.[0] === 'process') expect(request.args).toEqual(expect.arrayContaining([
        '--agent', agent, '--ai-provider', provider, '--ai-api-key-env', key,
      ]));
    }
  });

  it('blanks all unused credential keys for the admitted Gateway route', async () => {
    const fixture = createRuntimeContext();
    const { runtime } = await createNativeDeepSecRuntime();
    const opened = await runtime.executionRuns?.open(createOpenRequest(), fixture.context);
    if (!opened) throw new Error('Expected DeepSec execution');
    const events = await watchToTerminal(opened);
    await opened.dispose();
    expect(events.at(-1)?.kind).toBe('run-complete');
    const environment = fixture.run.mock.calls[0]?.[0].env;
    expect(environment).toMatchObject(Object.fromEntries(DEEPSEC_PROVIDER_ENV_KEYS.map(name =>
      [name, name === 'AI_GATEWAY_API_KEY' ? 'gateway-key' : ''])));
  });

  it.each([
    { ready: ['claude'], agent: 'claude', provider: 'anthropic', baseUrl: 'https://ai-gateway.vercel.sh' },
    { ready: ['codex'], agent: 'codex', provider: 'openai', baseUrl: 'https://ai-gateway.vercel.sh/v1' },
    { ready: ['claude', 'codex'], agent: 'codex', provider: 'openai', baseUrl: 'https://ai-gateway.vercel.sh/v1' },
  ])('pins the selected Gateway route against repository model config using the ready $agent harness', async ({ ready, agent, provider, baseUrl }) => {
    const fixture = createRuntimeContext({ checkReadiness: async () => ({ launchable: ready.map(agentId => ({ agentId })) }) });
    const { runtime } = await createNativeDeepSecRuntime();
    const opened = await runtime.executionRuns?.open(createOpenRequest(), fixture.context);
    if (!opened) throw new Error('Expected DeepSec execution');
    const events = await watchToTerminal(opened);
    await opened.dispose();
    expect(events.at(-1)?.kind).toBe('run-complete');
    // Native 2.3.12 applies repository model routes unless an explicit base
    // flag is present, including switching Gateway to a stored local login.
    expect(fixture.run.mock.calls[0]?.[0].args).toEqual(expect.arrayContaining([
      '--agent', agent, '--ai-provider', provider, '--ai-base-url', baseUrl,
    ]));
  });

  it('delivers the selected thinking level through the execution entry point', async () => {
    const fixture = createRuntimeContext();
    const { runtime } = await createNativeDeepSecRuntime();
    const request = createOpenRequest();
    const opened = await runtime.executionRuns?.open({ ...request, input: { ...request.input,
      structuredInput: { ...request.input.structuredInput as Record<string, unknown>,
        engines: { deepsec: { mode: 'current_diff', confirmedCostWarning: true, thinkingLevel: 'xhigh' } } } } }, fixture.context);
    if (!opened) throw new Error('Expected DeepSec execution');
    const events = await watchToTerminal(opened);
    await opened.dispose();
    expect(events.at(-1)?.kind).toBe('run-complete');
    expect(fixture.run.mock.calls[0]?.[0].args).toEqual(expect.arrayContaining(['--thinking-level', 'xhigh']));
  });

  it.each(['ordinary', 'working-tree', 'committed', 'revision-range'] as const)(
    'reviews captured live checkout files without broadening the native selection (%s)', async subject => {
      const nativeFiles: string[] = [];
      const fixture = createRuntimeContext({
        async run(request) {
          if (request.args?.[0] === 'export') return runEmptyReview(request);
          const listIndex = request.args?.indexOf('--files-from') ?? -1;
          if (listIndex < 0 || !request.args?.[listIndex + 1]) throw new Error('Expected host-selected native file list');
          nativeFiles.push(await readFile(request.args[listIndex + 1]!, 'utf8'));
          return processResult();
        },
      });
      const captured = subject === 'ordinary' ? {} : subject === 'working-tree'
        ? { comparison: { id: 'captured-live', source: { kind: 'workingTree', area: 'both' },
          endpoints: { before: liveHead, after: 'captured-worktree-tree' } } }
        : subject === 'committed' ? { comparison: { id: 'captured-live', source: { kind: 'branch', base: 'main', head: 'feature' },
          endpoints: { before: capturedBase, after: liveHead } } }
        : { revisionRange: { kind: 'revisionRange', baseOid: capturedBase, headOid: liveHead } };
      const checkout = subject === 'ordinary' ? undefined : subject === 'working-tree' ? { status: 'working_tree' }
        : { status: 'committed', baseOid: capturedBase, hasTrackedChanges: false };
      const { runtime } = await createNativeDeepSecRuntime();
      const opened = await runtime.executionRuns?.open(createOpenRequest({
        ...(subject === 'committed' ? { mode: 'staged' } : {}),
        scmReviewScope: ReviewScmScopeV1Schema.parse({ ...createSupportedScmReviewScope(), ...captured, checkout }),
      }), fixture.context);
      if (!opened) throw new Error('Expected DeepSec execution');
      const events = await watchToTerminal(opened);
      await opened.dispose();
      expect(events.at(-1)).toMatchObject({ kind: 'run-complete' });
      expect(nativeFiles).toEqual(['src/auth.ts\n']);
      expect(fixture.run.mock.calls[0]?.[0].args).toContain('--no-ignore');
    },
  );

  it.each(['mismatch', 'unavailable', 'dirty'] as const)('refuses captured checkout facts that are %s', async state => {
    const fixture = createRuntimeContext();
    const { runtime } = await createNativeDeepSecRuntime();
    const checkout = state === 'unavailable' ? undefined : state === 'mismatch' ? { status: 'mismatch' }
      : { status: 'committed', baseOid: capturedBase, hasTrackedChanges: true };
    const opened = await runtime.executionRuns?.open(createOpenRequest({ scmReviewScope: ReviewScmScopeV1Schema.parse({
      ...createSupportedScmReviewScope(), checkout, comparison: { id: 'captured-live',
        source: { kind: 'branch', base: 'main', head: 'feature' }, endpoints: { before: capturedBase, after: liveHead } },
    }) }), fixture.context);
    if (!opened) throw new Error('Expected DeepSec execution');
    const events = await watchToTerminal(opened);
    await opened.dispose();
    expect(events.at(-1)).toMatchObject({ kind: 'run-failed', diagnostic: { code: 'deepsec_scope_failed',
      message: state === 'dirty' ? expect.stringMatching(/uncommitted/) : expect.stringMatching(/checked out|checkout/),
    } });
    expect(fixture.run).not.toHaveBeenCalled();
  });

  it.each([
    { comparison: { id: 'captured-review', source: { kind: 'branch', base: 'base', head: 'head' },
      endpoints: { before: 'captured-before', after: 'captured-after' } } },
    { revisionRange: { kind: 'revisionRange', baseOid: 'a'.repeat(40), headOid: 'c'.repeat(40) } },
  ])('refuses captured subjects it cannot honor before invoking an ambient review (%#)', async captured => {
    const fixture = createRuntimeContext();
    const { runtime } = await createNativeDeepSecRuntime();
    const opened = await runtime.executionRuns?.open(createOpenRequest({
      ...('comparison' in captured ? { profileLocalId: 'repository-security-audit', includeExplicitMode: false } : {}),
      confirmedCostWarning: false,
      scmReviewScope: ReviewScmScopeV1Schema.parse({ ...createSupportedScmReviewScope(), ...captured }),
    }), fixture.context);
    if (!opened) throw new Error('Expected DeepSec execution');
    const events = await watchToTerminal(opened);
    await opened.dispose();
    expect(events.at(-1)).toMatchObject({ kind: 'run-failed', diagnostic: { code: 'deepsec_scope_failed' } });
    expect(fixture.run).not.toHaveBeenCalled();
  });

  it('streams complete native records once and keeps the first finished batch on Stop', async () => {
    const source = 'export const value = 1;\nreturn value;\n';
    const fileHash = createHash('sha256').update(source).digest('hex');
    const encoder = new TextEncoder();
    const first = { title: 'First finding', severity: 'MEDIUM', vulnSlug: 'CWE-20', description: 'First description.',
      recommendation: 'First recommendation.', confidence: 'high', lineNumbers: [2, 1, 2] };
    const second = { title: 'Later finding', severity: 'HIGH', vulnSlug: 'other', description: 'Later description.',
      recommendation: 'Later recommendation.', confidence: 'medium', lineNumbers: [0] };
    const earlier = { ...first, title: 'Previous audit finding', description: 'Previous description.' };
    const projectId = 'happier-review';
    const repoUrl = 'https://github.com/example/repo/blob/stable';
    const temporary = createSecureTempDirectorySync({ prefix: 'deepsec-stream-audit' });
    const dataDirectory: PluginServices['fs']['getPluginDataDirectory'] = async () => temporary.path;
    const cases = { 'z-previous.ts': earlier, 'a-first.ts': first, 'b-later.ts': second };
    let runFiles = Object.entries(cases).slice(1);
    let stream = false;
    let corruptIntermediateRecord = false;
    let processStarted = Promise.withResolvers<void>();
    let releaseBatch = Promise.withResolvers<void>();
    let releaseFinish = Promise.withResolvers<void>();
    const fixture = createRuntimeContext({
      getPluginDataDirectory: dataDirectory,
      readWorkspaceFile: async () => encoder.encode(source),
      spawn: spawnFromDeepSecRun(async (request, options, emit) => {
        const records = join(request.env!.DEEPSEC_DATA_ROOT!, projectId, 'files');
        const after = async (gate: Promise<void>) => {
          const signal = options?.signal;
          if (!signal || signal.aborted) return;
          const abort = Promise.withResolvers<void>();
          signal.addEventListener('abort', abort.resolve, { once: true });
          try { await Promise.race([gate, abort.promise]); }
          finally { signal.removeEventListener('abort', abort.resolve); }
        };
        const finishFile = async (filePath: string, entry: typeof first) => {
          const path = join(records, filePath + '.json');
          const file = JSON.parse(await readFile(path, 'utf8'));
          if (file.status === 'analyzed') return;
          await writeFile(path, JSON.stringify({
            ...file, status: 'analyzed',
            analysisHistory: [{ runId: 'native', phase: 'process', investigatedAt: '2026-12-28T15:00:00Z' }],
            findings: [entry],
          }));
        };
        const cancelled = (): PluginProcessResult => ({
          ...processResult(),
          termination: { observed: { kind: 'signal', signal: 'SIGTERM' }, requestedBy: { kind: 'abort' } },
        });
        for (const [filePath] of runFiles) {
          const path = join(records, filePath + '.json');
          const file = JSON.parse(await readFile(path, 'utf8'));
          if (file.status !== 'analyzed') await writeFile(path, JSON.stringify({ ...file, status: 'processing' }));
        }
        processStarted.resolve();
        if (stream) await after(releaseBatch.promise);
        if (options?.signal?.aborted) return cancelled();
        await finishFile(runFiles[0][0], runFiles[0][1]);
        if (stream) {
          if (corruptIntermediateRecord && runFiles.length > 1) {
            // An incomplete write visible at the first finished-batch notification.
            const path = join(records, runFiles[1][0] + '.json');
            if (JSON.parse(await readFile(path, 'utf8')).status !== 'analyzed') await writeFile(path, '{');
          }
          emit('stdout', encoder.encode('  Batch 2/2 comp'));
          emit('stdout', encoder.encode('lete: 1 analyses, 1 findings (1 in flight, 1/2 done)\n'));
          await after(releaseFinish.promise);
        }
        if (options?.signal?.aborted) return cancelled();
        for (const [filePath, entry] of runFiles.slice(1)) {
          const path = join(records, filePath + '.json');
          try { JSON.parse(await readFile(path, 'utf8')); }
          catch { await writeFile(path, JSON.stringify({ filePath, projectId, fileHash, status: 'processing', analysisHistory: [], findings: [] })); }
          await finishFile(filePath, entry);
        }
        // The exporter still supplies any finding the live pass could not read.
        return processResult();
      }),
      async run(request) {
        const project = join(request.env!.DEEPSEC_DATA_ROOT!, projectId);
        const records = join(project, 'files');
        if (request.args?.[0] === 'scan') {
          await mkdir(records, { recursive: true });
          await writeFile(join(project, 'project.json'), JSON.stringify({ githubUrl: repoUrl }));
          for (const [filePath] of runFiles) {
            await writeFile(join(records, filePath + '.json'), JSON.stringify({
              filePath, projectId, fileHash, status: 'pending', analysisHistory: [], findings: [],
            }));
          }
          return processResult();
        }
        expect(request.args?.[0]).toBe('export');
        const exported = [];
        for (const filename of await readdir(records)) {
          const { filePath, findings } = JSON.parse(await readFile(join(records, filename), 'utf8'));
          for (const entry of findings as typeof first[]) {
            const lines = entry.lineNumbers;
            const anchor = lines[0] === lines.at(-1) ? `#L${lines[0]}` : `#L${lines[0]}-L${lines.at(-1)}`;
            exported.push({
              title: `[${entry.severity}] ${entry.title}`,
              severity: entry.severity,
              metadata: { filePath, lineNumbers: lines, vulnSlug: entry.vulnSlug },
              description: `**File:** [\`${filePath}\`](${repoUrl}/${filePath}${anchor}) (lines ${lines.join(', ')})\n**Project:** ${projectId}\n**Severity:** ${entry.severity}  •  **Confidence:** ${entry.confidence}  •  **Slug:** \`${entry.vulnSlug}\`\n\n## Finding\n\n${entry.description}\n\n## Recommendation\n\n${entry.recommendation}`,
            });
          }
        }
        exported.sort((a, b) => Number(b.severity === 'HIGH') - Number(a.severity === 'HIGH'));
        await writeFile(request.args![request.args!.indexOf('--out') + 1], JSON.stringify(exported));
        return processResult();
      },
    });
    const { runtime } = await createNativeDeepSecRuntime();
    const kit = await createPluginTestkit({ manifest: PLUGIN_MANIFEST, module: { activate } });
    const countRemaining = () => kit.invokeAction('count', { cwd: '/repo', options: { changedOnly: true },
      reviewer: { agentId: 'claude', modelId: 'claude-opus-4-8' } }, {
      surface: 'plugin', services: { exec: fixture.context.services.exec, fs: fixture.context.services.fs },
      requesterAccount: { accountId: 'ada' },
    });
    const open = async (changedOnly = false) => {
      processStarted = Promise.withResolvers<void>();
      releaseBatch = Promise.withResolvers<void>();
      releaseFinish = Promise.withResolvers<void>();
      const request = createOpenRequest({ mode: 'repository_security_audit', profileLocalId: 'repository-security-audit' });
      const opened = await runtime.executionRuns?.open({
        ...request, input: { ...request.input, structuredInput: { ...request.input.structuredInput,
          engines: { deepsec: { confirmedCostWarning: true, changedOnly } } } },
      }, { ...fixture.context, requesterAccount: { accountId: 'ada' } });
      if (!opened) throw new Error('Expected native DeepSec review');
      const events: AgentExecutionRunEvent[] = [];
      opened.watch(event => events.push(event));
      await processStarted.promise;
      return { opened, events };
    };
    const nativeFinish = (events: readonly AgentExecutionRunEvent[], kind = 'run-complete') =>
      vi.waitFor(() => expect(events.at(-1)?.kind).toBe(kind));
    const readPartial = (text: string) => {
      expect(text).toMatch(/^\{"findings":\[/u);
      return JSON.parse(text + '],"reviewOutcome":"partial","summary":"Cancelled"}') as Pick<
        ReturnType<typeof readStructuredOutput>, 'findings' | 'reviewOutcome'
      >;
    };

    let active: AgentExecutionRunRuntime | undefined;
    try {
      const baseline = await open();
      active = baseline.opened;
      await nativeFinish(baseline.events);
      const old = readStructuredOutput(baseline.events);
      expect(old.findings.map(finding => finding.title)).toEqual([second.title, first.title]);
      await baseline.opened.waitForSettlement?.();
      await expect(countRemaining()).resolves.toEqual({ count: 0, unit: 'files' });

      stream = true;
      const stopped = await open();
      active = stopped.opened;
      releaseBatch.resolve();
      await vi.waitFor(() => expect(assistantText(stopped.events)).toContain(first.title));
      await stopped.opened.stop();
      await nativeFinish(stopped.events, 'run-cancelled');
      const stoppedResult = readPartial(assistantText(stopped.events));
      expect(stoppedResult).toMatchObject({ reviewOutcome: 'partial',
        findings: [{ id: 'deepsec-1', title: first.title, toolFindingKey: expect.any(String) }] });

      await stopped.opened.waitForSettlement?.();
      await expect(countRemaining()).resolves.toEqual({ count: 0, unit: 'files' });

      const before = await open();
      active = before.opened;
      await before.opened.stop();
      await nativeFinish(before.events, 'run-cancelled');
      expect(assistantText(before.events)).toBe('');

      corruptIntermediateRecord = true;
      const completed = await open();
      active = completed.opened;
      releaseBatch.resolve();
      await vi.waitFor(() => expect(assistantText(completed.events)).toContain(first.title));
      const firstDelivery = readPartial(assistantText(completed.events)).findings;
      releaseFinish.resolve();
      await nativeFinish(completed.events);
      const final = readStructuredOutput(completed.events);
      expect(final.findings.map(finding => finding.title)).toEqual([first.title, second.title]);
      expect(final.findings[0]).toEqual(firstDelivery[0]);
      const byContent = (review: typeof final) => {
        const { generatedAtMs: _time, findings, proposedComments, ...fields } = review;
        const comments = new Map(proposedComments?.map(({ findingId, ...comment }) => [findingId, comment]));
        return { ...fields, findings: Object.fromEntries(findings.map(({ id, ...finding }) => [
          finding.title, { finding, comment: comments.get(id) },
        ])) };
      };
      expect(byContent(final)).toEqual(byContent(old));

      // Seed a partial predecessor through Stop, then add a file.
      corruptIntermediateRecord = false;
      runFiles = [['z-previous.ts', earlier]];
      const seed = await open();
      active = seed.opened;
      releaseBatch.resolve();
      await vi.waitFor(() => expect(assistantText(seed.events)).toContain(earlier.title));
      await seed.opened.stop();
      await nativeFinish(seed.events, 'run-cancelled');
      await seed.opened.waitForSettlement?.();
      runFiles = [['a-first.ts', first], ...runFiles];
      const reused = await open(true);
      active = reused.opened;
      releaseBatch.resolve();
      await vi.waitFor(() => expect(assistantText(reused.events)).toContain(first.title));
      expect(readPartial(assistantText(reused.events)).findings.map(finding => finding.title)).toEqual([earlier.title, first.title]);
      await reused.opened.stop();
      await nativeFinish(reused.events, 'run-cancelled');
    } finally {
      await active?.stop();
      await active?.waitForSettlement?.();
      await active?.dispose();
      temporary.cleanup();
    }
  });

  it('cancels the managed process and publishes one native terminal event', async () => {
    const fixture = createRuntimeContext({
      async run(_request, options) {
        await new Promise<void>((resolve) => {
          if (options?.signal?.aborted) return resolve();
          options?.signal?.addEventListener('abort', () => resolve(), { once: true });
        });
        return {
          ...processResult(),
          termination: {
            observed: { kind: 'signal', signal: 'SIGTERM' },
            requestedBy: { kind: 'abort' },
          },
        };
      },
    });
    const { runtime } = await createNativeDeepSecRuntime();
    const opened = await runtime.executionRuns?.open(createOpenRequest({ runId: 'run-cancel' }), fixture.context);
    if (!opened) throw new Error('Expected native DeepSec execution run');
    const events: AgentExecutionRunEvent[] = [];
    opened.watch((event) => events.push(event));

    await vi.waitFor(() => expect(fixture.run).toHaveBeenCalledOnce());
    await expect(opened.stop()).resolves.toEqual({ status: 'requested' });
    await vi.waitFor(() => expect(events.at(-1)?.kind).toBe('run-cancelled'));
    await opened.dispose();

    expect(events.filter((event) => ['run-complete', 'run-failed', 'run-cancelled'].includes(event.kind)))
      .toEqual([expect.objectContaining({ kind: 'run-cancelled' })]);
  });
});
