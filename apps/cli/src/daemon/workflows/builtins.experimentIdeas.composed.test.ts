import { workspace, credentials, builtin, accepted, harness, buildExperimentIdeasRows, buildExperimentIdeasCase } from './builtins.composed.testkit';
import { describe, expect, it, vi } from 'vitest';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { type JsonValue } from '@happier-dev/protocol';
import { type ActionId } from '@happier-dev/protocol/actions/actionIds';
import { WorkflowInvocationGetResultV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import { accountSettingsParse, FeaturesResponseSchema } from '@happier-dev/protocol';
import { createHappierMcpServer } from '@/mcp/createHappierMcpServer';
import { createSessionDaemonAuthorityFixture } from '@/mcp/runtime/sessionDaemonAuthority.testkit';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';


const socket = vi.hoisted(() => ({ io: vi.fn() }));

vi.mock('socket.io-client', () => ({ io: socket.io }));


describe('built-ins through accepted materialization and native leaf adapters', () => {

  it.each(buildExperimentIdeasRows.experimentIdeas)('builds three different Big steps ideas in one round: %s', buildExperimentIdeasCase, 120_000);

  it('fills the ideas board while the read-only step still looks for ideas, and only from that step', async () => {
    const draft = 'workflow.run.invocations.publish_draft';
    const ideas = ['Batch the requests', 'Stream the small result', 'Index published prices']
      .map(name => ({ name, reason: 'Reduce repeated work', group: 'Send less' }));
    const runId = '00000000-0000-4000-8000-000000000ecc';
    let sessions = 0;
    let samples = 0;
    const boards: unknown[] = [];
    // Only the daemon's transport is a fixture: the Session's tools, its permission, the Action executor and the Run owner are real.
    const asReadOnlySession = async <Result,>(sessionId: string, use: (call: (actionId: ActionId, input: unknown) => Promise<unknown>) => Promise<Result>) => {
      const causalPermissionAuthority = { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'read-only' } as const;
      const daemon = await createSessionDaemonAuthorityFixture({ sessionId, agentStartPolicy: accountSettingsParse({}),
        execute: operation => h.executeAction(operation.actionId, operation.input, { surface: 'agent', authority: 'account_automation',
          serverId: 'home', actionCaller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 } }) });
      const runtime = createHappierMcpServer({ sessionId, getServerBinding: () => ({ serverId: 'home', serverUrl: 'https://home.example.test' }),
        rpcHandlerManager: new RpcHandlerManager({ scopePrefix: sessionId, encryptionMode: 'plain' }),
        updateMetadata() {}, getMetadataSnapshot: () => createTestMetadata({ permissionMode: 'read-only' }), getWorkDepth: () => 0,
        getServerFeaturesSnapshot: () => ({ status: 'ready', provenance: 'authenticated', features: FeaturesResponseSchema.parse({
          features: { automations: { enabled: true }, workflows: { enabled: true } }, capabilities: {} }) }),
        getActiveTurnPermissionWitness: () => ({ turnId: 'turn', causalPermissionAuthority }),
        getActiveTurnAdmissionWitness: () => ({ turnId: 'turn', inputId: 'input', userMessageSeq: 1, userMessageSeqs: [1],
          callerPermissionMode: 'read-only', causalPermissionAuthority, agentStartCaller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 } }),
      }, { sessionInputVia: 'action', credentials: null, sessionCredentials: credentials, accountSettings: accountSettingsParse({}) });
      try {
        return await use((actionId, input) => runtime.executeTool({ toolName: 'action_execute', args: { actionId, input } }));
      } finally { await runtime.mcp.close(); await daemon.close(); }
    };
    const readBoard = async () => {
      const row = h.store.list().find(candidate => candidate.blockId === 'rank-ideas')!;
      const read = await h.executeAction('workflow.run.invocations.get', { runId, invocationId: row.recordId }, { surface: 'ui', authority: 'present_user' });
      if (!read.ok) throw new Error(JSON.stringify(read));
      return WorkflowInvocationGetResultV1Schema.parse(read.result).invocation.progress;
    };
    const h = harness({
      originalCommittedRevision: 'a'.repeat(40), bypassCommandApprovals: true,
      freshSessionId: () => `candidate-session-${++sessions}`,
      onFreshSessionStart: () => {},
      workspaceScm: {
        verifyRecordedWorkspace: async () => 'available',
        realizeWorktree: async ({ displayName }) => ({
          directory: '/repo/worktrees/' + displayName, checkoutRootPath: '/repo/worktrees/' + displayName, branchName: displayName,
        }),
      },
      session: async (id, input, step): Promise<JsonValue> => {
        if (id !== 'rank-ideas') return { idea: ideas[0]!.name, change: 'Change the read path', lesson: 'The reading stayed the same' };
        expect(step.execution.permissionMode).toBe('read-only');
        const { sessionId } = h.sessionInputs.at(-1)!;
        // The Agent has only what its prompt says.
        const target = JSON.parse(/publish_draft using (\{.*?\}\}) and value/.exec(input.text)![1]!) as { runId: string; invocation: { recordId: string } };
        const execution = h.store.list().find(row => row.recordId === target.invocation.recordId)?.execution;
        expect(execution).toMatchObject({ kind: 'session', sessionId });
        const publish = (call: (actionId: ActionId, input: unknown) => Promise<unknown>, expectedContentRevision: string, value: unknown, actionId: ActionId = draft) =>
          call(actionId, { ...target, expectedContentRevision, value, ...(actionId === draft ? {} : { mode: 'use_result' }) });
        const contentRevision = h.store.list().find(row => row.recordId === target.invocation.recordId)!.contentRevision!;
        const next = await asReadOnlySession(sessionId, async call => {
          const first = await publish(call, contentRevision, { ideas: ideas.slice(0, 1) });
          expect(first, JSON.stringify(first)).toMatchObject({ ok: true, result: { invocation: { index: { id: target.invocation.recordId } } } });
          boards.push((await readBoard()).provisionalResult);
          const revision = (first as { result: { invocation: { index: { contentRevision: string } } } }).result.invocation.index.contentRevision;
          expect(await publish(call, revision, { ideas })).toMatchObject({ ok: true });
          boards.push((await readBoard()).provisionalResult);
          const current = h.store.list().find(row => row.recordId === target.invocation.recordId)!.contentRevision!;
          expect(await publish(call, current, { ideas: [] }, 'workflow.run.invocations.complete_review'))
            .toMatchObject({ ok: false, errorCode: 'permission_exceeds_ceiling' });
          return current;
        });
        await asReadOnlySession('ordinary-session', async call => {
          expect(await publish(call, next, { ideas: [] })).toMatchObject({ ok: false, errorCode: 'permission_exceeds_ceiling' });
        });
        boards.push((await readBoard()).provisionalResult);
        return { ideas };
      },
      machineCommandRun: async () => ({ exitCode: 0, stdout: '', stderr: '', report: {
        revision: (++samples).toString(16).repeat(40), environment: 'browser', runner: workspace.machineId,
        reading: { kind: 'value', measure: 'p95', subject: 'price', unit: 's', period: { from: 0, to: 1 }, value: 10, coverage: 'complete' },
      } }),
    });
    h.retainSnapshot(runId, await accepted(builtin('improve-through-experiments'), {
      objective: 'Reduce price page latency', measurement: './latency-suite',
      conditions: [{ kind: 'measure', id: 'speed', name: 'Page latency', measure: 'p95', unit: 's',
        subject: 'price', comparator: 'lt', target: '1', precision: 2, mustStay: false, proof: 'self' }],
      mode: 'keep_trying', boldness: 'big_steps', strikes: 1, maxTries: 3, maxElapsedMs: 3_600_000,
    }));
    expect(await h.runRetained(runId)).toMatchObject({ state: 'succeeded' });
    expect(boards).toEqual([{ ideas: ideas.slice(0, 1) }, { ideas }, { ideas }]);
    expect((await readBoard()).result).toEqual({ ideas });
  }, 120_000);

  it('offers the remaining Big steps ideas without ranking again when one version is left at a different beginning', async () => {
    const ideas = ['Batch the requests', 'Stream the small result', 'Index published prices', 'Delay the refresh', 'Reuse the last preview']
      .map(name => ({ name, reason: 'Reduce repeated work', group: 'Send less' }));
    const built = new Set<string>();
    let sample = 0;
    const h = harness({
      originalCommittedRevision: 'a'.repeat(40),
      bypassCommandApprovals: true,
      workspaceScm: {
        verifyRecordedWorkspace: async () => 'available',
        realizeWorktree: async ({ displayName }) => ({
          directory: '/repo/worktrees/' + displayName, checkoutRootPath: '/repo/worktrees/' + displayName, branchName: displayName,
        }),
      },
      session: async (id, input) => {
        if (id === 'rank-ideas') return { ideas };
        const idea = ideas.find(({ name }) => input.text.includes(name) && !built.has(name))?.name ?? 'Another change';
        if (id === 'build') built.add(idea);
        return { idea, change: 'Change the read path', lesson: 'The reading stayed the same' };
      },
      machineCommandRun: async () => ({
        exitCode: 0, stdout: '', stderr: '', report: {
          revision: (++sample).toString(16).repeat(40),
          environment: 'browser', runner: workspace.machineId,
          reading: { kind: 'value', measure: 'p95', subject: 'price', unit: 's',
            period: { from: 0, to: 1 }, value: 10, coverage: 'complete' },
        },
      }),
    });
    const outcome = await h.run(builtin('improve-through-experiments'), {
      objective: 'Reduce price page latency', measurement: './latency-suite',
      conditions: [{ kind: 'measure', id: 'speed', name: 'Page latency', measure: 'p95', unit: 's',
        subject: 'price', comparator: 'lt', target: '1', precision: 2, mustStay: false, proof: 'self' }],
      // Leave time for the different-beginning round after the first three versions.
      mode: 'keep_trying', boldness: 'big_steps', strikes: 1, maxTries: 4, maxElapsedMs: 3_600_000,
    });

    expect(outcome).toMatchObject({ state: 'succeeded' });
    const rules = h.store.list().filter(row => row.blockId === 'what-counts-now' && row.lifecycle === 'completed');
    expect(rules.at(-1)?.result).toMatchObject({ differentBeginning: true, versionCount: 1 });
    expect(h.sessionInputs.filter(input => input.stepId === 'rank-ideas')).toHaveLength(1);
    const builds = h.sessionInputs.filter(input => input.stepId === 'build');
    expect(builds).toHaveLength(4);
    expect(builds.at(-1)?.text).toContain(ideas[3]!.name);
    expect(builds.at(-1)?.text).toContain(ideas[4]!.name);
    const rounds = h.store.list().filter(row => row.blockId === 'evaluate' && row.lifecycle === 'completed');
    expect(rounds.map(row => row.result)).toMatchObject([
      { versionsTried: 3, remainingIdeas: ideas.slice(3) },
      { versionsTried: 4, remainingIdeas: ideas.slice(4) },
    ]);
  }, 120_000);
});
