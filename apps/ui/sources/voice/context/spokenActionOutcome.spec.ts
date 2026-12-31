import { describe, expect, it } from 'vitest';
import { t } from '@/text';
import { resolveSpokenActionOutcome } from './spokenActionOutcome';
import { resolveVoiceToolResultHumanSummary } from './resolveVoiceToolResultHumanSummary';
import { buildToolResultsFollowUpPrompt } from './buildVoiceToolResultsFollowUp';
import { completeSpawnActionResult } from '@happier-dev/protocol/actions/executor/resultProjection';
import { projectActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { UiActionDispatchResultV1Schema } from '@happier-dev/protocol/actions/clientDispatchV1';
import { isVoiceActionApprovalPending } from '@/sync/ops/actions/voiceActionApprovalAuthority';
import { projectVoiceActionExecutionResult, serializeVoiceActionExecuteResult } from '@/voice/tools/voiceActionResult';
import { redactVoiceActionExecutionResultForProvider } from './redactVoiceToolResult';
import { formatVoiceRequestReport } from './voiceRequestReport';

const unsureSend = `${t('session.askRecord.unsure')}. ${t('session.askRecord.unsureHint')}`;

describe('spoken Action owner outcomes', () => {
  it('directs a pending settings change to the approval card when the owner requires a tap', () => {
    const result = { kind: 'approval_request_created', actionId: 'settings.set', artifactId: 'request-1' };
    const tool = { t: 'action_execute', args: { actionId: 'settings.set', input: {} } };
    expect(resolveSpokenActionOutcome({ ...tool, result: { ok: true, result: { ...result, voiceApprovalGuidance: 'tap_required' } } }))
      .toBe(t('voiceSurface.approvalTapRequired'));
    expect(resolveSpokenActionOutcome({ ...tool, result: { ok: true, result: { ...result, voiceApprovalGuidance: 'spoken_decision' } } }))
      .toBe(t('voiceSurface.approvalAnswerRequired'));
  });
  it.each([
    { guidance: 'spoken_decision', says: /yes or no\?$/i },
    { guidance: 'tap_required', says: /nothing has happened yet.*tap/i },
  ])('tells the model that no Action has run while its request is open: $guidance', ({ guidance, says }) => {
    const receipt = { kind: 'approval_request_created', actionId: 'browser.automation.click', artifactId: 'request-1' };
    const input = { actionId: 'browser.automation.click', input: {} };
    for (const toolResult of [{ ok: true, result: { ...receipt, voiceApprovalGuidance: guidance } },
      { ok: true, result: receipt, voiceApprovalGuidance: guidance }]) {
      const params = { toolName: 'action_execute', toolInput: input, toolResult, shareFilePaths: false, shareSessionSummary: false };
      expect(resolveVoiceToolResultHumanSummary(params)).toMatch(says);
      // Local speech still leaves the read-out of the request to the model.
      expect(resolveVoiceToolResultHumanSummary({ ...params, outcomeOnly: true })).toBeNull();
    }
  });
  it.each([
    { result: { ok: true, result: { status: 'not_sent' } }, says: 'voicePresence.browserWork.notSent' },
    { result: { ok: false, errorCode: 'invalid_input', error: 'invalid_input', details: { status: 'not_sent', pageMessages: ['To: Unknown'] } },
      says: 'voicePresence.browserWork.notSent' },
    { result: { ok: false, errorCode: 'outcome_unknown', error: 'outcome_unknown', details: { status: 'unconfirmed', pageMessages: [] } },
      says: 'errors.scmOutcomeUnknown' },
  ] as const)('says what the page did with an approved form: $says', ({ result, says }) => {
    expect(resolveSpokenActionOutcome({ t: 'action_execute', result,
      args: { actionId: 'approval.request.decide', input: { artifactId: 'browser_review:1', decision: 'approve' } } })).toBe(t(says));
  });
  it.each([
    { pageMessages: ['Something is not right, try later'], says: 'The page answered: Something is not right, try later' },
    { pageMessages: ['Message sent.', 'Thank you.'], says: 'The page answered: Message sent. Thank you.' },
    { pageMessages: [], says: 'The page answered' },
  ])('quotes the page after an approved form was sent: $says', ({ pageMessages, says }) => {
    expect(resolveSpokenActionOutcome({ t: 'action_execute', result: { ok: true, result: { status: 'page_answered', pageMessages } },
      args: { actionId: 'approval.request.decide', input: { artifactId: 'browser_review:1', decision: 'approve' } } })).toBe(says);
  });
  it.each([
    { cause: 'held_by_person', says: 'errors.sessionHeldByPerson' },
    { cause: 'held_by_manager', says: 'errors.sessionHeldByManager' },
    { cause: null, says: 'session.pendingActivation.queued.title' },
  ] as const)('tells the model that a message waits in a stopped Session: $cause', ({ cause, says }) => {
    const result = { status: 'held', localId: 'message-1', code: 'session_input_target_unavailable',
      ...(cause ? { failureCause: projectActionFailureCauseV1({ code: cause }, 'session.message.send', { allowUnknownErrorCode: true }) } : {}) };
    const input = { sessionId: 'session-1', message: 'What is wrong?' };
    const toolResult = redactVoiceActionExecutionResultForProvider('session.message.send', { ok: true, result },
      { shareFilePaths: false, shareSessionSummary: false, sharePermissionRequests: false });
    expect(resolveVoiceToolResultHumanSummary({ toolName: 'action_execute', shareFilePaths: false, shareSessionSummary: false,
      toolInput: { actionId: 'session.message.send', input }, toolResult })).toBe(t(says));
    // Nobody answers a message that waits, so asking for the answer changes nothing. A directly named tool flattens its result.
    for (const reply of ['wait', 'return', undefined]) {
      expect(resolveVoiceToolResultHumanSummary({ toolName: 'sendSessionMessage', shareFilePaths: false, shareSessionSummary: false,
        toolInput: { ...input, ...(reply ? { reply } : {}) }, toolResult: { ok: true, ...result } })).toBe(t(says));
    }
  });
  const discarded = (message: string, success = true) => ({ success, entries: [{ path: 'notes.txt', status: 'kept_edited', hashBefore: null, hashAfter: null }],
    outcome: { v: 1, kind: success ? 'succeeded' : 'failed', ...(success ? {} : { errorCode: 'INVALID_PATH' }), nextActions: [], message } });
  it('says what a Git Action reports beside its result, after a yes and without one', () => {
    const kept = '1 file changed after it was listed and was kept.';
    const refused = 'That file is outside the folder.';
    for (const [result, says] of [[discarded(kept), `${t('common.done')}. ${kept}`], [discarded(refused, false), refused]] as const) {
      expect(resolveSpokenActionOutcome({ t: 'action_execute', args: { actionId: 'approval.request.decide', input: { artifactId: 'request-1', decision: 'approve' } },
        result: { ok: true, status: 'executed', execution: { ok: true, result } } })).toBe(says);
      expect(resolveSpokenActionOutcome({ t: 'discardChanges', args: { scope: { kind: 'all-pending' } }, result: { ok: true, ...result } })).toBe(says);
      expect(resolveSpokenActionOutcome({ t: 'action_execute', args: { actionId: 'scm.change.discard', input: {} }, result: { ok: true, result } })).toBe(says);
    }
  });
  it('never calls a message done that still waits, after the person said stop', () => {
    const report = formatVoiceRequestReport({ actionId: 'session.message.send', input: { sessionId: 'session-1', message: 'Look' },
      result: { ok: true, result: { status: 'held', localId: 'message-1', code: 'session_input_target_unavailable' } }, continues: () => false }, false);
    expect(report).toContain(t('session.pendingActivation.queued.title'));
    expect(report).not.toMatch(/it was done/i);
  });
  it('says why a marked picture was not sent, whether or not Voice waited for the answer', () => {
    const explanation = 'I haven\'t sent anything, because no picture is marked.';
    for (const reply of ['wait', 'none']) {
      expect(resolveSpokenActionOutcome({ t: 'sendSessionMessage', args: { sessionId: 'session-1', message: 'Look', heldItem: { kind: 'picture' }, reply },
        result: { ok: false, errorCode: 'target_unavailable', details: { reason: 'held_item_unavailable', explanation } } })).toBe(explanation);
    }
  });
  it('leaves a waited answer in the Action result without also summarizing it as a tool outcome', () => {
    const answer = 'The tests passed.\n\n1. Run `pnpm test`.\n2. See the attached logs.';
    const params = { toolName: 'sendSessionMessage', toolInput: { sessionId: 'session-1', message: 'Run the tests', reply: 'wait' },
      toolResult: { ok: true, status: 'replied', localId: 'message-1', title: 'Ridge', outcome: { kind: 'answer', text: answer,
        messageRef: { kind: 'session', session: { serverId: 'home-1', sessionId: 'session-1' }, messageId: 'answer-1' } } },
      shareFilePaths: true, shareSessionSummary: true };
    expect(resolveVoiceToolResultHumanSummary(params)).toBeNull();
    expect(resolveVoiceToolResultHumanSummary({ ...params, outcomeOnly: true })).toBeNull();
  });
  it('speaks the disabled Memory write separately from a pending approval', () => {
    const entry = { t: 'action_execute', args: { actionId: 'memory.remember', input: {} } };
    const refusal = { ok: false, errorCode: 'action_disabled', error: 'action_disabled',
      details: { reason: 'session_memory_off' } } as const;
    const canonical = JSON.parse(serializeVoiceActionExecuteResult('memory.remember', refusal, { canonicalResult: true }));
    const projected = UiActionDispatchResultV1Schema.parse({ v: 1, execution: redactVoiceActionExecutionResultForProvider(
      'memoryRemember', canonical, { shareFilePaths: false, shareSessionSummary: false, sharePermissionRequests: false },
    ) }).execution;
    const spoken = resolveSpokenActionOutcome({ ...entry, result: refusal });
    expect(spoken).toMatch(/memory is off for this session.*turn it on/i);
    expect(projected).toEqual({ ...refusal,
      error: expect.stringMatching(/memory is off.*tell the person.*turn it on.*memory settings.*do not retry/i),
    });
    expect(resolveSpokenActionOutcome({ ...entry,
      result: { ok: true, result: { kind: 'approval_request_created', actionId: 'memory.remember',
        artifactId: 'request-1', voiceApprovalGuidance: 'tap_required' } } })).toBeNull();
    expect(resolveSpokenActionOutcome({ ...entry,
      result: { ok: false, errorCode: 'action_disabled', error: 'action_disabled',
        details: { reason: 'disabled_by_settings' } } })).toBeNull();
  });

  it('presents a held approval as an executed Action in speech and tool follow-up', () => {
    const entry = { t: 'action_execute', args: { actionId: 'daemon.filesystem.copy', input: {} },
      result: { ok: false, errorCode: 'approval_result_held', error: 'approval_result_held' } };
    const failedEntry = { ...entry,
      result: { ok: false, errorCode: 'invalid_action_output', error: 'invalid_action_output' } };
    expect([entry, failedEntry].map(result => resolveSpokenActionOutcome(result))).toEqual([
      t('voiceSurface.approvalResultHeld'),
      null,
    ]);
    const prompt = buildToolResultsFollowUpPrompt([entry], {
      shareFilePaths: false, shareSessionSummary: false, sharePermissionRequests: false,
    });
    expect(prompt).toContain('approval_result_held');
    expect(prompt).not.toContain('At least one action failed.');
  });

  it.each([
    { canonicalResult: false, boundAgent: false }, { canonicalResult: false, boundAgent: true },
    { canonicalResult: true, boundAgent: false }, { canonicalResult: true, boundAgent: true },
  ])('retains spawn recovery without changing a refused Action into success (canonical=$canonicalResult, bound=$boundAgent)', ({ canonicalResult, boundAgent }) => {
    const refusal = { type: 'error' as const, code: 'spawn_failed' as const, retryable: false,
      launchError: { kind: 'launch_error' as const, code: 'agent_startup_failed', message: 'Agent startup failed',
        failureCause: { phase: 'client_start' as const, failureReason: 'unclassified_provider_error' as const,
          providerErrorMessage: 'Claude is signed out on the selected machine' } } };
    const settled = completeSpawnActionResult(refusal);
    const presented = JSON.parse(serializeVoiceActionExecuteResult('session.spawn_new', settled, {
      canonicalResult,
      ...(boundAgent ? {
        agentTarget: { kind: 'agent' as const, identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
        alternativeAgent: { targetKey: 'agent:codex', label: 'Codex',
          agentTarget: { kind: 'agent' as const, identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } },
      } : {}),
    }));
    expect(presented).toMatchObject({ ok: false, errorCode: 'spawn_failed', details: refusal });
    if (boundAgent) expect(presented).toMatchObject({
      alternativeAgent: { label: 'Codex' }, errorMessage: expect.stringContaining('Codex') });
    else expect(presented).not.toHaveProperty('alternativeAgent');
    const spoken = resolveSpokenActionOutcome({ t: canonicalResult ? 'action_execute' : 'spawnSession',
      args: canonicalResult ? { actionId: 'session.spawn_new', input: {} } : {}, result: presented });
    expect(spoken).toMatch(/Claude.*signed out/i);
    if (boundAgent) expect(spoken).toContain('Codex');
    if (canonicalResult) {
      expect(UiActionDispatchResultV1Schema.parse({ v: 1,
        execution: projectVoiceActionExecutionResult('session.spawn_new', presented) }).execution).toEqual(settled);
    }
  });

  it.each([
    { t: 'requestVoiceBrief', args: {}, result: { ok: true, status: 'waiting', attemptId: 'attempt' } },
    { t: 'action_execute', args: { actionId: 'ui.voice_global.brief.request', input: {} },
      result: { ok: true, result: { status: 'sent', attemptId: 'attempt' } } },
  ])('leaves an admitted Brief reply with its mounted delivery owner: $t', entry => {
    expect(resolveSpokenActionOutcome(entry)).toEqual({ kind: 'delegated_reply' });
  });

  it('keeps a refused Brief with failure presentation instead of delegating a missing reply', () => {
    expect(resolveSpokenActionOutcome({ t: 'requestVoiceBrief', args: {},
      result: { ok: true, status: 'refused', attemptId: 'attempt' },
    })).toBe(t('voiceMoments.briefNotSpoken'));
    expect(resolveSpokenActionOutcome({ t: 'requestVoiceBrief', args: {},
      result: { ok: false, errorCode: 'voice_brief_unavailable' },
    })).toBeTypeOf('string');
  });

  it('reports Session creation without promising the accepted first turn will run', () => {
    expect(resolveSpokenActionOutcome({ t: 'spawnSession', args: {},
      result: { ok: true, type: 'success', sessionId: 's1', initialInput: { status: 'accepted', localId: 'm1' } },
    })).toBe('Session created.');
  });

  it.each([
    { actionId: 'session.spawn_new', says: 'voiceSurface.sessionStartUnsure' },
    { actionId: 'execution.run.start', says: 'errors.scmOutcomeUnknown' },
  ] as const)('never lets a lost confirmation pass for done or failed: $actionId', ({ actionId, says }) => {
    expect(resolveSpokenActionOutcome({ t: 'action_execute', args: { actionId, input: {} },
      result: { ok: false, errorCode: 'outcome_uncertain', errorMessage: 'outcome_uncertain' } })).toBe(t(says));
  });

  it('leaves named-model choices for the carrier to read aloud', () => {
    expect(resolveSpokenActionOutcome({ t: 'spawnSession', args: {},
      result: { ok: false, errorCode: 'provider_model_not_found', error: 'provider_model_not_found',
        details: { candidates: [{ label: 'Named Model', value: 'model' }] } },
    })).toBeNull();
  });

  it.each([
    { status: 'accepted', says: t('voiceSurface.sessionSendQueued', { title: 'Willow Plan' }) },
    { status: 'alreadyAccepted', says: t('voiceSurface.sessionSendAlreadyQueued', { title: 'Willow Plan' }) },
  ])('reports only admission for an asynchronous send ($status)', ({ status, says }) => {
    const input = { message: 'Write a file', reply: 'none' };
    const result = { status, localId: 'message-1', title: 'Willow Plan' };
    expect(resolveSpokenActionOutcome({ t: 'sendSessionMessage', args: input, result: { ok: true, ...result } })).toBe(says);
    expect(resolveSpokenActionOutcome({ t: 'action_execute', args: { actionId: 'session.message.send', input },
      result: { ok: true, result } })).toBe(says);
  });

  it('reports the admission when returning the answer fails after queuing the message', () => {
    const entry = { t: 'sendSessionMessage', args: { message: 'What happened?', reply: 'return' } };
    const refusal = { ok: false, errorCode: 'session_reply_return_unavailable', error: 'session_reply_return_unavailable' };
    const summary = resolveSpokenActionOutcome({ ...entry,
      result: { ...refusal, details: { admission: { status: 'accepted', localId: 'message-1' } } },
    });
    expect(summary).toContain(t('voiceSurface.sessionSendQueued', {}));
    expect(summary).not.toContain(t('session.askRecord.notSent'));
    expect(resolveSpokenActionOutcome({ ...entry, result: refusal })).toBe(t('session.askRecord.notSent'));
  });

  it('keeps the queued receipt when the Session failed to wake', () => {
    const entry = { t: 'sendSessionMessage', args: { message: 'Check the tests' } };
    for (const result of [
      { status: 'accepted', localId: 'message-1', startFailure: { kind: 'launch_retired', spawnNonce: 'wake-1', wrapperPid: 10 } },
      { status: 'failed', localId: 'message-1', code: 'resume_failed',
        admissionResult: { status: 'accepted', localId: 'message-1' } },
    ]) {
      expect(resolveSpokenActionOutcome({ ...entry, result: { ok: true, title: 'Willow Plan', ...result } }))
        .toBe(`${t('voiceSurface.sessionSendQueued', { title: 'Willow Plan' })}. ${t('session.resumeFailed')}`);
    }
  });

  it('can confirm delivery from the exact input reference, and uses the actual answer when present', () => {
    const inputMessageRef = { kind: 'session', session: { serverId: 'home', sessionId: 'willow' }, messageId: 'delivered-1' };
    const entry = { t: 'sendSessionMessage', args: { message: 'Check the tests' } };
    const result = { ok: true, status: 'replied', localId: 'message-1', title: 'Willow Plan' };
    expect(resolveSpokenActionOutcome({ ...entry, result: { ...result, outcome: { kind: 'pass' } } })).toBe(t('session.askRecord.noAnswer'));
    expect(resolveSpokenActionOutcome({ ...entry, result: { ...result, inputMessageRef, outcome: { kind: 'pass' } } })).toBe('Sent to Willow Plan');
    expect(resolveSpokenActionOutcome({ ...entry, result: { ...result, inputMessageRef,
      outcome: { kind: 'answer', text: 'All 18 passed.' } } })).toBe('All 18 passed.');
  });

  it('leaves an in-call answer with its reply owner and reports the receipt for a later answer', () => {
    const result = { ok: true, status: 'accepted', localId: 'message-1' };
    expect(resolveSpokenActionOutcome({ t: 'sendSessionMessage', args: { message: 'Answer me', reply: 'wait' }, result })).toBeNull();
    expect(resolveSpokenActionOutcome({ t: 'sendSessionMessage', args: { message: 'Answer me', reply: 'return' }, result })).toBe(t('voiceSurface.sessionSendQueued', {}));
  });

  it.each([
    { ok: false, errorCode: 'action_outcome_unknown', error: 'daemon_acknowledgement_lost' },
    { ok: true, status: 'outcomeUnknown', localId: 'message-1', code: 'session_input_pending' },
  ])('sends the person to the Session when the Home was lost before the requested answer: %j', result => {
    for (const reply of ['wait', 'return', undefined]) {
      expect(resolveSpokenActionOutcome({ t: 'sendSessionMessage', args: { message: 'What is this?', ...(reply ? { reply } : {}) }, result })).toBe(unsureSend);
    }
  });

  it('says a declined request was not done, whichever Action asked', () => {
    const result = { ok: false, errorCode: 'approval_rejected', error: 'approval_rejected' };
    for (const entry of [{ t: 'sendSessionMessage', args: { message: 'What is this?', reply: 'wait' } },
      { t: 'action_execute', args: { actionId: 'browser.automation.fill', input: {} } }]) {
      expect(resolveSpokenActionOutcome({ ...entry, result })).toBe(t('voiceSurface.requestDeclined'));
    }
  });

  it('does not turn unknown send custody into delivery or approval', () => {
    expect(resolveSpokenActionOutcome({ t: 'sendSessionMessage', args: { message: 'Write a file' },
      result: { ok: true, status: 'outcomeUnknown', localId: 'message-1', code: 'session_input_pending' },
    })).toBe(unsureSend);
  });

  it('preserves a queued destination beside an uncertain one in a fanout', () => {
    const accepted = { target: { serverId: 'home', sessionId: 'worker' },
      result: { ok: true, result: { status: 'accepted', localId: 'message-1' } } };
    const unknown = { target: { serverId: 'home', sessionId: 'other' },
      result: { ok: true, result: { status: 'outcomeUnknown', localId: 'message-2', code: 'session_input_pending' } } };
    const entry = { t: 'sendSessionMessage', args: { message: 'Write a file' } };
    const first = t('voiceSurface.sessionSendBatchRecipient', { number: 1 });
    const second = t('voiceSurface.sessionSendBatchRecipient', { number: 2 });
    expect(resolveSpokenActionOutcome({ ...entry,
      result: { ok: true, kind: 'fanout', results: [accepted, unknown] },
    })).toBe(`${t('voiceSurface.sessionSendQueued', { title: first })}\n${second}: ${unsureSend}`);
  });

  it.each([
    { t: 'approval_request_decide', args: { artifactId: 'request-1', decision: 'approve' } },
    { t: 'action_execute', args: { actionId: 'approval.request.decide', input: { artifactId: 'request-1', decision: 'approve' } } },
    { t: 'settings_set', args: { anchor: 'voiceConversations.verbosity', value: 'short' } },
    { t: 'action_execute', args: { actionId: 'settings.set', input: { anchor: 'voiceConversations.verbosity', value: 'short' } } },
  ])('describes a canceled operation without asserting a request disposition: $t $args.actionId', action => {
    expect(resolveSpokenActionOutcome({ ...action,
      result: { ok: false, errorCode: 'cancelled', error: 'cancelled' },
    })).toBe(t('voiceSurface.actionCanceled'));
  });

  it.each([false, true])('preserves a confirmed canceled request disposition (envelope=%s)', envelope => {
    const input = { artifactId: 'request-1', decision: 'cancel' };
    const result = { status: 'canceled' };
    expect(resolveSpokenActionOutcome({
      t: envelope ? 'action_execute' : 'approval_request_decide',
      args: envelope ? { actionId: 'approval.request.decide', input } : input,
      result: envelope ? { ok: true, result } : { ok: true, ...result },
    })).toBe(t('approvals.status.canceled'));
  });

  it.each([
    { t: 'approval_request_decide', args: { artifactId: 'request-1', decision: 'approve' } },
    { t: 'action_execute', args: { actionId: 'approval.request.decide', input: { artifactId: 'request-1', decision: 'approve' } } },
  ])('explains a present-user refusal without claiming a lookup or decision failed: $t', action => {
    expect(resolveSpokenActionOutcome({ ...action,
      result: { ok: false, errorCode: 'present_user_required', error: 'present_user_required' },
    })).toBe(t('voiceSurface.approvalTapRequired'));
  });

  it('says that nothing happened when a no could not be saved, and never that of a yes', () => {
    const result = { ok: false, errorCode: 'approval_context_unavailable', error: 'approval_context_unavailable' };
    const says = (decision: string) => [{ t: 'approval_request_decide', args: { artifactId: 'request-1', decision }, result },
      { t: 'action_execute', args: { actionId: 'approval.request.decide', input: { artifactId: 'request-1', decision } }, result }].map(entry => resolveSpokenActionOutcome(entry));
    for (const no of ['reject', 'cancel']) expect(says(no)).toEqual([t('voiceSurface.approvalTapRequired'), t('voiceSurface.approvalTapRequired')]);
    expect(says('approve')).toEqual([t('errors.scmOutcomeUnknown'), t('errors.scmOutcomeUnknown')]);
  });
  it('says that the answer came before the question was finished instead of asking for a tap', () => {
    expect(resolveSpokenActionOutcome({ t: 'approval_request_decide', args: { artifactId: 'request-1', decision: 'approve' },
      result: { ok: false, errorCode: 'spoken_decision_required', error: 'spoken_decision_required' },
    })).toBe(t('voiceSurface.approvalAnsweredEarly'));
  });
  it('waits on a request asked from a directly named tool as on one asked through action_execute', () => {
    const asked = { ok: true, result: { kind: 'approval_request_created', actionId: 'browser.automation.click', artifactId: 'request-1' },
      voiceApprovalGuidance: 'spoken_decision' } as const;
    for (const canonicalResult of [true, false]) {
      expect(isVoiceActionApprovalPending(JSON.parse(serializeVoiceActionExecuteResult('browser.automation.click', asked, { canonicalResult })))).toBe(true);
    }
  });
});
