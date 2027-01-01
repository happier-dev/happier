import { agentTarget, otherAgentTarget, otherEngine, workspace, builtin, accepted, harness, participants } from './builtins.composed.testkit';
import { GITHUB_COMMENT_CREATE_ACTION_REF_V1 } from '@happier-dev/plugins-scm-github/connected-account-service';
import { readSpawnOutgoingAllowed } from '@/api/machine/rpcHandlers.mcpServers';
import { readResolvedActionContribution } from '@/plugins/projection/registry/actions';
import { normalizeActionsSettingsV1, setActionApprovalOverride } from '@happier-dev/protocol/actions/actionSettings';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { createActionToolExecutorBridge } from '@/agent/tools/happierTools/createActionToolExecutorBridge';
import { dispatchBuiltInHappierTool } from '@/agent/tools/happierTools/dispatchBuiltInHappierTool';
import { createExternalActionRuntime } from '@/daemon/externalActions/externalActionRuntime.testkit';
import { executeContributedAction } from '@/plugins/runtime/invocation/actions/executeContributedAction';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { type ActionExecutorContext } from '@happier-dev/protocol';
import { PluginManifestV2Schema } from '@happier-dev/protocol/plugins/manifest/v2';
import { PLUGIN_MANIFEST as GITHUB_MANIFEST } from '@happier-dev/plugins-scm-github/manifest';
import { WorkflowDefinitionV1Schema, captureWorkflowDiscussionV1 } from '@happier-dev/protocol/workflows';
import { DiscussionOpenedMessageV1Schema, DiscussionReadResultV1Schema } from '@happier-dev/protocol/discussions/actions';
import { DiscussionMessagesQueryV1Schema } from '@happier-dev/protocol/discussions/api';


const socket = vi.hoisted(() => ({ io: vi.fn() }));

vi.mock('socket.io-client', () => ({ io: socket.io }));


describe('built-ins through accepted materialization and native leaf adapters', () => {
  it.each([
    { edit: 'reordering', otherSessionIds: ['three', 'one'] },
    { edit: 'removing', otherSessionIds: ['one'] },
  ])('reviews the exact second answer after $edit other captured participants', async ({ otherSessionIds }) => {
    const discussion = { serverId: 'home', discussionId: 'discussion' };
    const message = (id: string, seq: number, sessionId?: string, parent?: string) => DiscussionOpenedMessageV1Schema.parse({
      id, seq, discussionId: discussion.discussionId, localId: null, authorAccountId: null, accountActor: null,
      producerV1: sessionId ? { v: 1, kind: 'agent', sessionId } : null,
      content: { v: 1, parts: [{ t: 'text', text: 'Compare' }] }, mentionedAccountIds: [], createdAt: seq,
      messageRef: { kind: 'discussion', discussion, messageId: id },
      ...(parent ? { replyTarget: { kind: 'message', messageId: parent } } : {}),
    });
    const messages = [message('question', 1), message('one', 2, 'one', 'question'), message('two', 3, 'two', 'question'),
      message('three', 4, 'three', 'question'), message('four', 5, 'four', 'question'), message('five', 6, 'five', 'question'),
      message('review', 7, 'reviewer', 'two'), message('peer-review', 8, 'peer-reviewer', 'two'),
      message('contrast', 9, 'contraster', 'two')];
    const draft = captureWorkflowDiscussionV1({ discussion, messageIds: messages.map(message => message.id), choices: [
      { messageId: 'four', role: 'step', instruction: 'Consider the risks independently.' },
      { messageId: 'five', role: 'step', instruction: 'Consider the risks independently.' },
      { messageId: 'contrast', role: 'step', instruction: 'Compare the exact supplied answer with the question.' },
    ] }, messages);
    expect(draft.status).toBe('ready');
    if (!draft.definition) throw new Error('missing_capture_definition');
    const h = harness({ session: id => id === 'step_2' ? 'EXACT-SECOND-ANSWER' : 'OTHER-ANSWER' });
    expect(await h.run(draft.definition, { ...draft.inputs,
      participants: otherSessionIds.map(sessionId => ({ kind: 'session', session: { serverId: 'home', sessionId } })),
    })).toMatchObject({ state: 'succeeded' });
    const reviews = h.sessionInputs.filter(input => ['reviewer', 'peer-reviewer', 'contraster'].includes(input.sessionId));
    expect(reviews.map(input => input.sessionId).sort()).toEqual(['contraster', 'peer-reviewer', 'reviewer']);
    for (const reviewed of reviews) {
      expect(reviewed.text).toContain('EXACT-SECOND-ANSWER');
      expect(reviewed.text).not.toContain('OTHER-ANSWER');
    }
    expect(h.sessionInputs.filter(input => input.stepId === 'step_1').map(input => input.sessionId).sort())
      .toEqual([...otherSessionIds].sort());
    expect(h.sessionInputs.filter(input => input.stepId === 'step_2').map(input => input.sessionId)).toEqual(['two']);
    expect(h.sessionInputs.filter(input => input.stepId === 'step_4')).toHaveLength(2);
  });
  it.each(['Code', 'Fixed Claude'] as const)('starts %s with the resolved model and source', async presetName => {
    const { DEFAULT_SESSION_PRESET_ID, readBuiltInSessionPreset } = await import('@happier-dev/protocol/profiles/visibilityV1');
    const code = readBuiltInSessionPreset(DEFAULT_SESSION_PRESET_ID)!;
    const modelSelection = { v: 2 as const, updatedAt: 1,
      ref: { source: 'account_provider_connection' as const, agentTargetKey: otherEngine, providerConnectionId: 'private-zai', modelId: 'GLM-4.7' } };
    const fixedModel = { ...modelSelection, ref: { ...modelSelection.ref, providerConnectionId: 'fixed-source', modelId: 'fixed-model' } };
    const preset = presetName === 'Code' ? code : { ...code, id: 'fixed-claude', name: presetName, isBuiltIn: false,
      preferredAgentTargetKey: otherEngine, preferredModelSelection: fixedModel };
    const configuration = { mode: { value: 'plan', updatedAtMs: 1 }, options: { verbosity: { value: 'low', updatedAtMs: 1 } } };
    const participant = { kind: 'agent', choice: { kind: 'preset', presetId: preset.id, presetName },
      placement: { executionTarget: { serverId: 'home', machineId: workspace.machineId },
        directory: { kind: 'path', path: workspace.directory } },
      presetEngineFallback: { agentTargetKey: otherEngine, modelSelection, configuration } };
    const snapshot = await accepted(builtin('fresh-opinions'),
      { question: 'Compare', participants: [participant, participants[0]!], synthesis: false }, true, false,
      { effects: { readLaunchProfile: async id => id === preset.id ? preset : null } });
    const onFreshSessionStart = vi.fn();
    const h = harness({ freshSessionId: 'code-reviewer', onFreshSessionStart });
    const outcome = await h.runAccepted(snapshot);
    expect(onFreshSessionStart, JSON.stringify({ outcome, failures: h.store.list()
      .filter(row => row.lifecycle === 'failed').map(row => ({ blockId: row.blockId, reason: row.reason, message: row.reasonMessage })) }))
      .toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        agentTarget: otherAgentTarget, profileId: preset.id, modelSelection: presetName === 'Code' ? modelSelection : fixedModel,
        configuration: expect.objectContaining({ mode: configuration.mode, options: configuration.options }),
      }));
  });
  it.each([false, true])('previews the real Agent comment approval route with saved Allow = %s', async savedAllow => {
    const ref = GITHUB_COMMENT_CREATE_ACTION_REF_V1;
    const actionId = formatQualifiedPluginActionId(ref);
    const serverId = 'home';
    const accountId = 'comment-owner';
    const defaultSettings = normalizeActionsSettingsV1(undefined);
    const settings = savedAllow
        ? setActionApprovalOverride({ settings: defaultSettings, actionId, surface: 'agent', approvalRequired: false })
        : defaultSettings;
    const declaration = PluginManifestV2Schema.parse(GITHUB_MANIFEST).contributes.actions.find(action => action.id === ref.localId);
    if (!declaration) throw new Error('The bundled GitHub comment Action is missing');

    let sent = 0;
    let asked = 0;
    const runtime = createExternalActionRuntime('global', ref.pluginId, undefined, undefined, undefined, undefined,
        undefined, 'writesRemote', undefined, { executionTarget: 'account', localId: ref.localId, surfaces: ['agent'],
            confirmationWhen: declaration.confirmationWhen, confirmation: declaration.confirmation, inputSchema: declaration.inputSchema,
            readAccountScope: async () => ({ serverId, accountId }),
            // Substitute only the remote write side of the Account Action.
            runAccount: async () => { sent++; return { sent: true }; } });
    onTestFinished(() => runtime.dispose());
    const contribution = readResolvedActionContribution(runtime.contributes, ref);
    if (!contribution) throw new Error('Expected the projected GitHub comment contribution');
    const outgoingAllowed = readSpawnOutgoingAllowed(contribution, settings);
    expect(outgoingAllowed).toBe(savedAllow);

    const source = { pluginId: ref.pluginId, localId: 'github-forge' };
    const instance = {
      v: 1, instance: { source, sourceInstanceId: '00000000-0000-4000-8000-000000000033' },
      localInstanceKey: 'octo/repo', configuration: { v: 1, token: 'repo-42' },
      binding: { purpose: 'github-source', source: 'native', service: { pluginId: ref.pluginId, localId: 'github' } },
    };
    const postComment = vi.fn(async (sessionId: string) => {
      const bridge = createActionToolExecutorBridge({
          surface: 'agent', prepareContributedToolInputAtExecution: true, getActionsSettings: () => settings,
          executor: { execute: async (_id, input, context) => {
              const approvalContext: ActionExecutorContext = {
                  ...context, runtimeAccountId: accountId, serverId, serverIdentityId: serverId,
                  defaultSessionId: sessionId,
                  actionCaller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 },
              };
              const attempt = await executeContributedAction({
                  runtimeRegistry: runtime, actionId: buildQualifiedPluginContributionKey(ref), input, actionsSettings: settings, approvalContext,
                  context: { surface: 'agent', invocationSurface: 'agent', defaultSessionId: sessionId, approvalInputCustody: 'live_only' },
                  requestCurrentIntent: async () => { asked++; return { status: 'unavailable', code: 'fixture_no_yes' }; },
              });
              if (!attempt.matched) throw new Error('Expected the Session to reach the comment Action');
              return attempt.result;
          } },
      });
      return await dispatchBuiltInHappierTool({
          toolName: 'action_execute', sessionId, surface: 'agent', pluginToolCatalog: [], getActionsSettings: () => settings,
          args: { actionId, input: { v: 1, instance, localRef: { kindId: 'issue', collisionScope: 'github:42', entryId: '42' },
              routingToken: 'octo/repo', body: 'Review complete.' } },
          deps: { changeTitle: async () => { throw new Error('Unexpected Session title change'); },
              executeActionByToolName: bridge.executeActionByToolName },
      });
    });
    const onFreshSessionStart = vi.fn();
    const h = harness({
      accountId, serverId, freshSessionId: 'workflow-started-session', onFreshSessionStart,
      sessionInputResult: async sessionId => {
        await postComment(sessionId);
        return { kind: 'final_text', text: 'Finished reviewing the issue' };
      },
    });
    const definition = WorkflowDefinitionV1Schema.parse({
      version: 1, defaults: {}, inputs: [{ name: 'responder', valueType: 'json', inputType: { hostType: 'agentParticipant' }, required: true }],
      blocks: [{ kind: 'step', id: 'review', result: { kind: 'text' },
        document: { text: 'Review the issue and post your comment', references: [], attachments: [] },
        execution: { participant: { kind: 'input', name: 'responder' } } }],
    });
    const snapshot = await accepted(definition, { responder: { kind: 'model', launch: {
      executionTarget: { serverId, machineId: workspace.machineId },
      directory: { kind: 'path', path: workspace.directory },
      agentTarget, permissionMode: 'default',
    } } }, false);
    const outcome = await h.runAccepted(snapshot, false);
    expect(onFreshSessionStart).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ agentTarget, permissionMode: 'default' }));
    expect(postComment, JSON.stringify({ outcome, invocations: h.store.list() })).toHaveBeenCalledExactlyOnceWith('workflow-started-session');
    const result = await postComment.mock.results[0]!.value;
    expect(result.ok, JSON.stringify(result)).toBe(outgoingAllowed);
    expect(asked, JSON.stringify(result)).toBe(savedAllow ? 0 : 1);
    expect(sent).toBe(savedAllow ? 1 : 0);
  });

  it('runs Fresh opinions independently and skips synthesis when every participant passes', async () => {
    const h = harness({ reply: () => ({ kind: 'pass' }) });
    expect(await h.run(builtin('fresh-opinions'), { question: 'Compare', participants, synthesis: true })).toMatchObject({ state: 'succeeded' });
    expect(h.sessionInputs.map(input => input.stepId)).toEqual(['answer', 'answer']);
    expect(h.sessionInputs.every(input => !input.text.includes('session finished'))).toBe(true);
  });
  it.each([2, 23])('executes exactly the selected %s Fresh-opinion reviewers without a cutoff or hidden participant effects', async count => {
    const selected = Array.from({ length: count }, (_, index) => ({ kind: 'session' as const,
      session: { serverId: 'home', sessionId: `selected-reviewer-${index}` } }));
    const question = `Review the source at /work/${'nested-review-source/'.repeat(96)}answer.ts`;
    const h = harness({ session: () => 'Independent selected answer',
      reply: sessionId => ({ kind: 'answer', result: { sessionId, messageId: 'selected-answer' } }) });
    expect(await h.run(builtin('fresh-opinions'), { question, participants: selected, synthesis: false }))
      .toMatchObject({ state: 'succeeded' });
    expect(h.sessionInputs).toHaveLength(count);
    expect(h.sessionInputs.map(input => input.sessionId).sort()).toEqual(selected.map(row => row.session.sessionId).sort());
    expect(h.sessionInputs.every(input => input.stepId === 'answer' && input.text.includes(question))).toBe(true);
    expect(h.launches).toHaveLength(0);
  });
  it('synthesizes successful and failed Fresh opinions without retrying the failed participant', async () => {
    const h = harness({ session: id => id === 'answer' ? 'FAST-ANSWER' : 'SYNTHESIS',
      reply: (sessionId, stepId) => sessionId === 'two' && stepId === 'answer' ? { kind: 'failed' }
        : { kind: 'answer', result: { sessionId, messageId: 'answer' } } });
    expect(await h.run(builtin('fresh-opinions'), { question: 'Compare', participants, synthesis: true }))
      .toMatchObject({ state: 'succeeded', completedWithFailures: true, finalOutput: { allPassed: false,
        outcomeReferences: expect.arrayContaining([expect.objectContaining({ kind: 'failed' }), expect.objectContaining({ kind: 'answer', result: 'FAST-ANSWER' })]) } });
    expect(h.sessionInputs.filter(input => input.stepId === 'answer')).toHaveLength(2);
    expect(h.sessionInputs.filter(input => input.stepId === 'answer').every(input => !input.text.includes('FAST-ANSWER'))).toBe(true);
    const synthesis = h.sessionInputs.find(input => input.stepId === 'synthesis')?.text;
    expect(synthesis?.split('\n').find(line => line.includes('FAST-ANSWER')))
      .toContain('"author":{"kind":"agent_session","sessionId":"one"}');
    expect(synthesis).toContain('failed');
  });
  it('reviews the exact first answer through a typed reviewer and does not review a pass', async () => {
    const h = harness({ session: id => id === 'answer' ? 'EXACT-FIRST-ANSWER' : 'reviewed' });
    expect(await h.run(builtin('answer-and-review'), { question: 'Compare', answerer: participants[0]!, reviewer: participants[1]! }))
      .toMatchObject({ state: 'succeeded' });
    expect(h.sessionInputs.find(input => input.stepId === 'review')?.text).toContain('EXACT-FIRST-ANSWER');
    expect(h.sessionInputs.find(input => input.stepId === 'review')?.text).toContain('<happier_discussion_context>');
    const pass = harness({ reply: () => ({ kind: 'pass' }) });
    await pass.run(builtin('answer-and-review'), { question: 'Compare', answerer: participants[0]!, reviewer: participants[1]! });
    expect(pass.sessionInputs.map(input => input.stepId)).toEqual(['answer']);
  });
  it('ends Debate on typed all-pass before another round or digest call', async () => {
    const h = harness({ reply: () => ({ kind: 'pass' }) });
    expect(await h.run(builtin('debate'), { question: 'Compare', participants, rounds: 4 })).toMatchObject({ state: 'succeeded' });
    expect(h.sessionInputs).toHaveLength(2);
    expect(h.sessionInputs.every(input => input.stepId === 'reply')).toBe(true);
  });
  it('ends a Debate with no eligible speakers without treating a failure as pass or retrying it', async () => {
    const h = harness({ reply: sessionId => sessionId === 'two' ? { kind: 'failed' } : { kind: 'pass' } });
    expect(await h.run(builtin('debate'), { question: 'Compare', participants, rounds: 3 }))
      .toMatchObject({ state: 'succeeded', completedWithFailures: true });
    expect(h.sessionInputs).toHaveLength(2);
    expect(h.store.list().find(row => row.blockId === 'outcomes')?.result).toMatchObject({ allPassed: false, hasNext: false });
  });
  it('uses the explicitly selected Debate digest author through the ordinary participant owner', async () => {
    const h = harness({ reply: sessionId => ({ kind: 'answer', result: { sessionId, messageId: 'answer' } }) });
    const digestAuthor = { kind: 'session', session: { serverId: 'home', sessionId: 'scribe' } };
    expect(await h.run(builtin('debate'), { question: 'Compare', participants, rounds: 1, digestAuthor })).toMatchObject({ state: 'succeeded' });
    expect(h.sessionInputs.find(input => input.stepId.includes('digest'))?.sessionId).toBe('scribe');
  });
  it('gives Debate round two the previous digest and removes an unaddressed passer', async () => {
    const h = harness({ reply: sessionId => sessionId === 'two' ? { kind: 'pass' }
      : { kind: 'answer', result: { sessionId, messageId: 'answer' } },
      session: id => id.endsWith('digest') ? 'PREVIOUS-ROUND-DIGEST' : 'answer' });
    expect(await h.run(builtin('debate'), { question: 'Compare', participants, rounds: 2 })).toMatchObject({ state: 'succeeded' });
    const later = h.sessionInputs.filter(input => input.stepId === 'reply').slice(2);
    expect(later).toHaveLength(1);
    expect(later[0]).toMatchObject({ sessionId: 'one' });
    expect(later[0]?.text).toContain('PREVIOUS-ROUND-DIGEST');
  });
  it('runs Panel planners as typed participants and refuses contradictory engine choices', async () => {
    const h = harness();
    expect(await h.run(builtin('plan-with-a-panel'), { request: 'Plan it', participants })).toMatchObject({ state: 'waiting_for_review' });
    expect(h.sessionInputs.filter(input => input.stepId === 'participant-plan')).toHaveLength(2);
    expect(h.launches.find(launch => String(launch.request.instructions).includes('Produce the requested plan'))?.request.instructions)
      .toContain('"sessionId":"one"');
    expect(h.events).not.toContain('plan');
    await expect(h.run(builtin('plan-with-a-panel'), { request: 'Plan it', participants, engines: [otherEngine] })).rejects.toThrow('invalid_input');
  });
  it.each([false, true])('captures human context once per Debate round; only explicit addressing restores a passer (watcher: %s)', async watcher => {
    let reads = 0;
    const h = harness({ reply: sessionId => sessionId === 'two' ? { kind: 'pass' }
      : { kind: 'answer', result: { sessionId, messageId: 'answer' } }, session: id => id.endsWith('digest') ? 'DIGEST' : 'PEER-ANSWER',
      discussionRead: async args => {
        if (args.actionId !== 'discussion.read') throw new Error('unexpected_discussion_action');
        const { discussionId: _discussionId, ...query } = args.input;
        const selection = DiscussionMessagesQueryV1Schema.safeParse(query);
        if (!selection.success) return { ok: false, errorCode: 'discussion_invalid_content', error: 'discussion_invalid_content' };
        const initial = reads++ === 0;
        const seq = (selection.data.afterSeq ?? 2) + 1;
        return DiscussionReadResultV1Schema.parse({ v: 1, serverId: 'home', discussionId: 'discussion', messageSeq: initial ? 2 : 4,
          hasMoreOlder: !initial, incomplete: false, messages: initial ? [] : [{
            id: `human-${seq}`, discussionId: 'discussion', localId: null, seq, authorAccountId: null, accountActor: null, producerV1: null,
            createdAt: seq, mentionedAccountIds: [], content: { v: 1, parts: [{ t: 'text', text: seq === 4 ? 'NEW-HUMAN-CONTEXT' : 'READDRESS-TWO' }] },
            addressingV1: { throughSeq: seq, participantSessionIds: seq === 3 ? ['two'] : [], ...(watcher && seq === 3 ? { watcherSessionIds: ['two'] } : {}) },
            messageRef: { kind: 'discussion', discussion: { serverId: 'home', discussionId: 'discussion' }, messageId: `human-${seq}` },
          }] });
      } });
    expect(await h.run(builtin('debate'), { question: 'Compare', participants, rounds: 2 })).toMatchObject({ state: 'succeeded' });
    const turns = h.sessionInputs.filter(input => input.stepId === 'reply');
    expect(turns).toHaveLength(watcher ? 3 : 4);
    expect(turns.slice(0, 2).every(input => !input.text.includes('NEW-HUMAN-CONTEXT') && !input.text.includes('PEER-ANSWER'))).toBe(true);
    expect(turns.slice(2).every(input => input.text.includes('NEW-HUMAN-CONTEXT') && input.text.includes('READDRESS-TWO'))).toBe(true);
    expect(reads).toBe(3);
  });
  it('retains a Discussion scope refusal in the failed Debate round row', async () => {
    const h = harness({ serverId: 'foreign-home', discussionRead: async () => { throw new Error('unexpected_discussion_read'); } });
    const snapshot = await accepted(builtin('debate'), { question: 'Compare', participants, rounds: 2 }, false, true);
    expect(await h.runAccepted(snapshot, false)).toMatchObject({ state: 'failed' });
    expect(h.store.list().find(row => row.blockId === 'context')).toMatchObject({ lifecycle: 'failed',
      reason: 'invalid_reference_scope', reasonMessage: 'invalid_reference_scope' });
    expect(h.sessionInputs).toHaveLength(0);
  });
  it('retains the typed refusal for a foreign-Home Debate context page before any participant turn', async () => {
    const h = harness({ discussionRead: async () => DiscussionReadResultV1Schema.parse({
      v: 1, serverId: 'foreign-home', discussionId: 'discussion', messageSeq: 2, hasMoreOlder: false, incomplete: false, messages: [],
    }) });
    await expect(h.run(builtin('debate'), { question: 'Compare', participants, rounds: 2 }))
      .resolves.toEqual({ state: 'interrupted', reason: 'workflow_discussion_context_unavailable' });
    expect(h.store.list().find(row => row.blockId === 'context')).toMatchObject({ lifecycle: 'failed',
      reason: 'workflow_discussion_context_unavailable' });
    expect(h.sessionInputs).toHaveLength(0);
  });
});
