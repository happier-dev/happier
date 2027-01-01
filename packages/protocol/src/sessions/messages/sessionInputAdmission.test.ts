import { describe, expect, it } from 'vitest';

import { SessionMessageProvenanceV1Schema as publicSessionMessageProvenanceV1Schema } from '../general.js';
import { verifyRequesterAccountKeyProofV1 } from '../../crypto/accountKeyProofV1.js';
import { getActionSpec } from '../../actions/actionSpecs.js';
import { compilePluginJsonSchema } from '../../plugins/actions/jsonSchemaValidation.js';
import { MAX_COMPOSER_ATTACHMENT_INSTANCES_V1 } from '../../runtime/input/composerAttachmentV1.js';
import { RawIngressStructuredInputV1Schema } from '../../runtime/input/structuredInputV1.js';
import { deriveSessionMutationEqualityTagV1, SESSION_INPUT_EQUALITY_HKDF_LABEL_V1 } from '../mutations/sessionMutationEqualityV1.js';
import * as sessionInputAdmission from './sessionInputAdmission.js';
import { SessionMessageMetaSchema } from './sessionMessageMeta.js';
import {
  normalizeParticipantRecipientRoutingIdentityV1,
  ParticipantRecipientRoutingIdentityV1Schema,
  withParticipantRecipientV1,
} from '../../messages/structured/participantMessageV1.js';

const protocol = { ...sessionInputAdmission, SessionMessageMetaSchema };

describe('session input admission metadata', () => {
  it('settles a handed-over Run result with the receiving Session’s own permission', () => {
    const startedWork = { kind: 'execution_run_handover', sessionId: 'successor', sourceSessionId: 'old-lead',
      runId: 'run', terminalEventId: 'end', localId: 'run-end-report' };
    const request = protocol.SessionInputRequestV1Schema.parse({
      v: 1, producer: 'sessionAction', caller: { kind: 'host' }, permission: {},
      returnedAnswer: { startedWork, senderSessionId: 'old-lead',
        meantFor: { kind: 'execution_run', sessionId: 'old-lead', runId: 'run' }, outcome: 'answer', delivery: 'wake' },
    });
    const admittedTarget = { homeId: 'home', accountId: 'owner', sessionId: 'successor', machineId: 'destination', installationId: 'install' };
    const receipt = protocol.SessionInputAdmissionReceiptV1Schema.parse({
      v: 1, issuer: 'authenticatedMachine', admittedTarget, startedWorkReturn: startedWork,
    });
    const authority = protocol.settleSessionInputRequestV1({ request, inputAdmissionReceipt: receipt,
      currentSessionPermissionCeiling: 'safe-yolo' });
    expect(authority).toMatchObject({ returnedAnswer: request.returnedAnswer, permission: { admittedPermissionCeiling: 'safe-yolo' } });
    const alteredReceipt = protocol.SessionInputAdmissionReceiptV1Schema.parse({
      ...receipt, startedWorkReturn: { ...startedWork, terminalEventId: 'other-end' },
    });
    expect(() => protocol.assertSessionInputStartedWorkReturnV1(request.returnedAnswer, alteredReceipt)).toThrow(TypeError);
  });

  it('carries the paired sender proof through the protected user-record round trip', () => {
    const target = { homeId: 'home', accountId: 'person', sessionId: 'session', machineId: 'machine', installationId: 'installation' };
    const facts = { target, localId: 'pending-input', launch: { path: '/workspace', permissionMode: 'default' } };
    const pending = protocol.buildPendingSessionWakeBindingV1({ ...facts, sessionKey: new Uint8Array(32).fill(9) });
    const record = protocol.buildProtectedSessionInputTextRecordV1({
      text: 'continue the work',
      admission: protocol.buildTrustedHostSessionInputAdmissionV1('cli'),
      meta: { sentFrom: 'cli' },
    });
    const paired = { contentKey: Uint8Array.from({ length: 32 }, (_, i) => i + 1) };
    const written = protocol.withPendingSessionWakeProofV1(record, pending, paired);
    const opened: unknown = JSON.parse(JSON.stringify(written));
    const proven = protocol.readPendingSessionWakeProofV1(opened, pending);
    expect(proven).not.toBeNull();
    expect(verifyRequesterAccountKeyProofV1({ ...proven!, accepts: paired })).toBe(true);
    expect(protocol.readPendingSessionWakeProofV1(record, pending)).toBeNull();

    // A Plain Session has no key to name. Its proof still covers the text, and never passes for an encrypted one.
    const plain = protocol.buildPendingSessionWakeBindingV1({ ...facts, sessionKey: null });
    const plainRecord = protocol.withPendingSessionWakeProofV1(record, plain, paired);
    const verifies = (message: unknown, binding: typeof plain) =>
      verifyRequesterAccountKeyProofV1({ ...protocol.readPendingSessionWakeProofV1(message, binding)!, accepts: paired });
    expect(verifies(plainRecord, plain)).toBe(true);
    expect(verifies({ ...plainRecord, content: { type: 'text', text: 'something else' } }, plain)).toBe(false);
    expect(verifies(plainRecord, pending)).toBe(false);
  });

  it('carries a Workflow verifier decision scope only under Machine admission for its turn', () => {
    const reviewVerification = { reviewId: 'review', verify: true as const };
    const request = protocol.SessionInputRequestV2Schema.parse({
      v: 2, producer: 'workflow', caller: { kind: 'host' },
      workflow: { purpose: 'invocation', runId: 'run', invocationRecordId: 'verify-step' },
      permission: { requestedPermissionCeiling: 'read-only' }, reviewVerification,
    });
    const machine = { v: 1, issuer: 'authenticatedMachine' } as const;
    const account = { v: 1, issuer: 'authenticatedAccount', actorAccountId: 'person', sessionRelationship: 'owner' } as const;
    const authority = protocol.settleSessionInputRequestV2({ request, currentSessionPermissionCeiling: 'default', inputAdmissionReceipt: machine });
    const meta = { happierInputAuthorityV1: authority };
    expect(protocol.readSessionInputCausalPermissionAuthorityV1(meta, 'stored', machine)).toMatchObject({
      admittedPermissionCeiling: 'read-only', reviewVerification,
    });
    expect(protocol.readSessionInputCausalPermissionAuthorityV1(meta, 'stored', account)).not.toHaveProperty('reviewVerification');
    expect(() => protocol.settleSessionInputRequestV2({ request, currentSessionPermissionCeiling: 'default', inputAdmissionReceipt: account })).toThrow();
  });
  it('retains the typed runtime cause in a failed completion wait wire result', () => {
    const runtimeIssueV1 = { v: 1, scope: 'primary_session', status: 'failed', code: 'auth_error',
      source: 'auth_error', occurredAt: 5,
      failureCause: { phase: 'authentication', failureReason: 'authentication_required' } };
    const result = { status: 'failed', code: 'session_input_turn_failed', localId: 'failed-wait', runtimeIssueV1 };
    expect(protocol.SessionMessageSendResultV1Schema.parse(result)).toEqual(result);
    const validate = compilePluginJsonSchema(protocol.SessionMessageSendResultV1ProtocolSchema.jsonSchema);
    expect(validate(result)).toBe(true);
    expect(protocol.SessionMessageSendResultV1Schema.safeParse({ ...result,
      runtimeIssueV1: { ...runtimeIssueV1, failureCause: { ...runtimeIssueV1.failureCause, transcript: 'private' } } }).success).toBe(false);
  });

  it('publishes a projectable failed-resume result retaining the typed continuity cause', () => {
    const errorDetail = { kind: 'connected_service_resume_unreachable',
      continuityErrorCode: 'provider_session_state_unavailable_for_resume', failurePhase: 'continuity',
      agentId: 'gemini', reason: 'gemini_resume_unreachable', uxDiagnostic: {
        code: 'provider_session_state_unavailable_for_resume', failurePhase: 'continuity', source: 'spawn_resume',
        agentId: 'gemini', retryable: false, suggestedActions: ['start_fresh_under_selected_account'],
      } };
    const result = { status: 'failed', code: 'resume_failed', localId: 'refused-input',
      admissionResult: { status: 'accepted', localId: 'refused-input' }, errorDetail };
    const validate = compilePluginJsonSchema(protocol.SessionMessageSendResultV1ProtocolSchema.jsonSchema);
    expect(validate(result)).toBe(true);
    expect(protocol.SessionMessageSendResultV1Schema.parse(result)).toEqual(result);
    expect(validate({ ...result, errorDetail: { ...errorDetail, failurePhase: 'unknown' } })).toBe(false);
    expect(protocol.SessionMessageSendResultV1Schema.safeParse({ ...result,
      errorDetail: { ...errorDetail, uxDiagnostic: { ...errorDetail.uxDiagnostic,
        diagnostics: { persistedSessionFile: '/private/native-session' } } } }).success).toBe(false);
  });
  it('settles onboarding as host input with the recipient permission mode and no person attribution', () => {
    const request = protocol.SessionInputRequestV1Schema.parse({ v: 1, producer: 'hostOnboarding',
      caller: { kind: 'host' }, permission: {} });
    const inputAdmissionReceipt = { v: 1, issuer: 'authenticatedAccount', actorAccountId: 'recipient', sessionRelationship: 'owner' };
    expect(protocol.settleSessionInputRequestV1({ request, currentSessionPermissionCeiling: 'read-only', inputAdmissionReceipt }))
      .toMatchObject({ producer: 'hostOnboarding', permission: { admittedPermissionCeiling: 'read-only' } });
    expect(protocol.settleSessionMessageProvenanceV1({ request, inputAdmissionReceipt,
      requestedProvenance: { v: 1, kind: 'happierApp', actor: { kind: 'owner' } } }))
      .toEqual({ v: 1, kind: 'host', producer: 'hostOnboarding' });
    expect(protocol.SessionInputRequestV1Schema.safeParse({ ...request,
      caller: { kind: 'plugin', pluginId: 'happier.test', contributionLocalId: 'test' } }).success).toBe(false);
  });
  it('retains a Workflow-selected Discussion cutoff only with the exact Machine receipt', () => {
    const workflow = { purpose: 'invocation', runId: 'run', invocationRecordId: 'invocation' } as const;
    const discussionAddressing = { discussionId: 'discussion', messageId: 'question', throughSeq: 2, participantSessionId: 'receiver' };
    const request = protocol.SessionInputRequestV2Schema.parse({ v: 2, producer: 'workflow', caller: { kind: 'host' }, workflow,
      permission: {}, replyIntent: { mode: 'wait' }, discussionAddressing });
    const admittedTarget = { homeId: 'home', accountId: 'owner', sessionId: 'receiver', machineId: 'machine', installationId: 'installation' };
    const receipt = { v: 1, issuer: 'authenticatedMachine', admittedTarget, discussionAddressing };
    expect(protocol.settleSessionInputRequestV2({ request, currentSessionPermissionCeiling: 'default', inputAdmissionReceipt: receipt }))
      .toMatchObject({ workflow, discussionAddressing, replyIntent: { mode: 'wait' } });
    expect(() => protocol.settleSessionInputRequestV2({ request, currentSessionPermissionCeiling: 'default',
      inputAdmissionReceipt: { ...receipt, discussionAddressing: { ...discussionAddressing, throughSeq: 3 } } })).toThrow();
    expect(() => protocol.settleSessionInputRequestV2({ request, currentSessionPermissionCeiling: 'default',
      inputAdmissionReceipt: { ...receipt, admittedTarget: { ...admittedTarget, sessionId: 'other' } } })).toThrow();
    expect(protocol.SessionInputRequestV2Schema.safeParse({ ...request, replyIntent: undefined }).success).toBe(false);
    expect(protocol.deriveWorkflowSessionInputLocalIdV2(request.workflow)).toBe(protocol.deriveWorkflowSessionInputLocalIdV2(workflow));
  });
  it('retains Workflow reply intent through protected V2 settlement without changing invocation identity', () => {
    const workflow = { purpose: 'invocation', runId: 'run', invocationRecordId: 'invocation' } as const;
    const request = { v: 2, producer: 'workflow', caller: { kind: 'host' }, workflow, permission: {},
      replyIntent: { mode: 'wait' } } as const;
    const parsed = protocol.SessionInputRequestV2Schema.parse(request);
    const authority = protocol.settleSessionInputRequestV2({ request: parsed,
      currentSessionPermissionCeiling: 'default', inputAdmissionReceipt: { v: 1, issuer: 'authenticatedMachine' } });
    expect(authority).toMatchObject({ v: 2, producer: 'workflow', workflow, replyIntent: { mode: 'wait' } });
    expect(protocol.deriveWorkflowSessionInputLocalIdV2(authority.workflow)).toBe(protocol.deriveWorkflowSessionInputLocalIdV2(workflow));
    expect(protocol.SessionInputRequestV2Schema.safeParse({ ...request, replyIntent: { mode: 'return' } }).success).toBe(false);
    expect(protocol.SessionInputRequestV2Schema.safeParse({ ...request, replyIntent: { mode: 'return', humanOrigin: { sessionId: 'human' } } }).success).toBe(false);
    expect(protocol.SessionInputRequestV2Schema.safeParse({ ...request, replyIntent: { mode: 'return' },
      sourceSession: { sourceSessionId: 'source', sourceTurnId: 'turn', via: 'action' } }).success).toBe(true);
  });
  it('retains a host-stamped answering Account without admitting a caller-authored person answerer', () => {
    const request = protocol.SessionInputRequestV1Schema.parse({ v: 1, producer: 'sessionAction', caller: { kind: 'host' }, permission: {},
      returnedAnswer: { requestSessionId: 'worker', requestLocalId: 'question', outcome: 'answer', delivery: 'wake',
        answeredBy: { v: 1, kind: 'happierApp', actor: { kind: 'person', accountId: 'bob' } } } });
    expect(request.returnedAnswer?.answeredBy).toMatchObject({ actor: { kind: 'person', accountId: 'bob' } });
    expect(() => protocol.assertSessionInputAdmissionReceiptForRequestV1({ request,
      inputAdmissionReceipt: { v: 1, issuer: 'authenticatedAccount', actorAccountId: 'eve', sessionRelationship: 'owner' } })).toThrow();
    expect(protocol.readSessionInputSenderSessionIdV1(request)).toBeUndefined();
  });
  it('retains a human-origin return destination without manufacturing an agent turn', () => {
    const request = { v: 1, producer: 'happierApp', caller: { kind: 'host' }, permission: {},
      replyIntent: { mode: 'return', humanOrigin: { sessionId: 'composer-session' } } };
    expect(protocol.SessionInputRequestV1Schema.parse(request)).toEqual(request);
    expect(protocol.SessionInputRequestV1Schema.safeParse({ ...request,
      sourceSession: { sourceSessionId: 'agent', sourceTurnId: 'turn', via: 'action' } }).success).toBe(false);
    expect(protocol.SessionInputRequestV1Schema.safeParse({ ...request, producer: 'sessionAction' }).success).toBe(false);
    expect(protocol.SessionInputRequestV1Schema.safeParse({ ...request,
      replyIntent: { ...request.replyIntent, mode: 'wait' } }).success).toBe(false);
    expect(protocol.requiresAuthenticatedMachineAdmissionForSessionInputV1(protocol.SessionInputRequestV1Schema.parse(request))).toBe(false);
  });
  it('keeps the Discussion question cutoff in protected input without inventing human causal Session identity', () => {
    const request = { v: 1, producer: 'sessionAction', caller: { kind: 'host' }, permission: {}, replyIntent: { mode: 'return' },
      discussionAddressing: { discussionId: 'discussion', messageId: 'question', throughSeq: 2, participantSessionId: 'receiver' } };
    expect(protocol.SessionInputRequestV1Schema.safeParse(request).success).toBe(true);
    expect(protocol.SessionInputRequestV1Schema.safeParse({ ...request,
      discussionAddressing: { ...request.discussionAddressing, throughSeq: 0 } }).success).toBe(false);
    expect(protocol.SessionInputRequestV1Schema.safeParse({ ...request, returnedAnswer: {
      requestSessionId: 'source', requestLocalId: 'input', outcome: 'answer', delivery: 'wake' } }).success).toBe(false);
    const target = { homeId: 'home', accountId: 'owner', sessionId: 'receiver', machineId: 'machine', installationId: 'installation' };
    const receipt = { v: 1, issuer: 'authenticatedMachine', admittedTarget: target, discussionAddressing: request.discussionAddressing };
    expect(() => protocol.assertSessionInputAdmissionReceiptForRequestV1({ request: protocol.SessionInputRequestV1Schema.parse(request), inputAdmissionReceipt: receipt })).not.toThrow();
    expect(() => protocol.assertSessionInputAdmissionReceiptForRequestV1({ request: protocol.SessionInputRequestV1Schema.parse(request),
      inputAdmissionReceipt: { ...receipt, discussionAddressing: { ...request.discussionAddressing, throughSeq: 3 } } })).toThrow();
    expect(() => protocol.assertSessionInputAdmissionReceiptForRequestV1({ request: protocol.SessionInputRequestV1Schema.parse(request),
      inputAdmissionReceipt: { ...receipt, admittedTarget: { ...target, sessionId: 'other' } } })).toThrow();
  });
  it('distinguishes the protected returned sender from descriptive answer attribution', () => {
    const request = protocol.SessionInputRequestV1Schema.parse({ v: 1, producer: 'sessionAction', permission: {},
      returnedAnswer: { requestSessionId: 'original', requestLocalId: 'question', outcome: 'answer', delivery: 'wake',
        senderSessionId: 'actual-manager',
        answeredBy: { v: 1, kind: 'happierSession', sourceSessionId: 'display-manager', via: 'action' } } });
    expect(protocol.readSessionInputSenderSessionIdV1(request)).toBe('actual-manager');
    expect(protocol.readSessionInputSenderSessionIdV1({ ...request,
      returnedAnswer: { ...request.returnedAnswer!, senderSessionId: undefined } })).toBeUndefined();
    const causal = { sourceSessionId: 'causal-session', sourceTurnId: 'turn', via: 'action' };
    expect(protocol.SessionInputRequestV1Schema.safeParse({ ...request, sourceSession: causal }).success).toBe(false);
    expect(protocol.SessionInputRequestV1Schema.safeParse({ ...request,
      sourceSession: { ...causal, sourceSessionId: 'actual-manager' } }).success).toBe(true);
  });
  it('retains protected reply intent and information-only returned answer correlation', () => {
    const request = { v: 1, producer: 'sessionAction', caller: { kind: 'host' }, permission: {},
      sourceSession: { sourceSessionId: 'source', sourceTurnId: 'source-turn', via: 'action' },
      replyIntent: { mode: 'return' } };
    expect(protocol.SessionInputRequestV1Schema.parse(request)).toEqual(request);
    expect(protocol.SessionInputRequestV1Schema.safeParse({ ...request, sourceSession: undefined }).success).toBe(false);
    const returnedAnswer = { requestSessionId: 'original', requestLocalId: 'question', outcome: 'answer', delivery: 'next_turn',
      answeredBy: { v: 1, kind: 'happierSession', sourceSessionId: 'manager', via: 'action' } };
    const returned = { ...request, replyIntent: undefined, returnedAnswer };
    expect(protocol.SessionInputRequestV1Schema.parse(returned)).toEqual(returned);
    expect(protocol.SessionInputRequestV1Schema.safeParse({ ...request, returnedAnswer }).success).toBe(false);
    expect(protocol.SessionInputRequestV1Schema.safeParse({ ...returned, returnedAnswer: { ...returnedAnswer, resetCheckIn: true } }).success).toBe(false);
    expect(protocol.requiresAuthenticatedMachineAdmissionForSessionInputV1(protocol.SessionInputRequestV1Schema.parse(returned))).toBe(true);
  });
  it('admits a child Run result without an original request only for its authenticated publisher', () => {
    const readRequest = (returnedAnswer: unknown) => protocol.SessionInputRequestV1Schema.parse({
      v: 1, producer: 'sessionAction', caller: { kind: 'host' }, permission: {}, returnedAnswer,
    });
    const answer = { outcome: 'answer', delivery: 'wake',
      startedWork: { kind: 'execution_run', sessionId: 'session', runId: 'child-run', localId: 'child-result' } };
    const request = readRequest(answer);
    const inputAdmissionReceipt = { v: 1, issuer: 'authenticatedMachine', startedWorkReturn: answer.startedWork };
    const authority = protocol.settleSessionInputRequestV1({ request,
      currentSessionPermissionCeiling: 'default', inputAdmissionReceipt });
    expect(authority.returnedAnswer).toEqual(answer);
    expect(() => protocol.assertSessionInputAdmissionReceiptForRequestV1({ request, inputAdmissionReceipt: {
      v: 1, issuer: 'authenticatedAccount', actorAccountId: 'second-person', sessionRelationship: 'sharedEditor',
    } })).toThrow();
    expect(() => protocol.assertSessionInputAdmissionReceiptForRequestV1({ request,
      inputAdmissionReceipt: { ...inputAdmissionReceipt, startedWorkReturn: { ...answer.startedWork, runId: 'another-run' } },
    })).toThrow();
    expect(() => readRequest({ ...answer, requestLocalId: 'unbound-request' })).toThrow();
    expect(() => readRequest({ ...answer, startedWork: undefined })).toThrow();
  });
  it('preserves a strict server-admitted exact Machine target without admitting content or credentials', () => {
    const target = { homeId: 'home', accountId: 'requester', sessionId: 'session', machineId: 'machine', installationId: 'installation' };
    const receipt = { v: 1, issuer: 'authenticatedAccount', actorAccountId: 'requester', sessionRelationship: 'owner', admittedTarget: target };
    expect(protocol.SessionInputAdmissionReceiptV1Schema.parse(receipt)).toEqual(receipt);
    expect(protocol.SessionInputAdmissionReceiptV1Schema.safeParse({ ...receipt, admittedTarget: { ...target, prompt: 'private' } }).success).toBe(false);
    expect(protocol.SessionInputAdmissionReceiptV1Schema.safeParse({ ...receipt, admittedTarget: { ...target, installationId: '' } }).success).toBe(false);
  });
  it('preserves supported context envelopes for a Run whose destination is the canonical Pending target', () => {
    const recipient = { kind: 'execution_run' as const, runId: 'writer' };
    const comments = { happier: { kind: 'review_comments.v1', payload: { sessionId: 'session-1', comments: [] } } };
    const attachment = { happier: { kind: 'attachments.v1', payload: { attachments: [] } } };
    expect(withParticipantRecipientV1(comments, recipient)).toEqual(comments);
    expect(withParticipantRecipientV1(attachment, recipient)).toEqual(attachment);
    const workerUpdate = { happier: { kind: 'worker_update.v1', payload: { v: 1 } } };
    expect(withParticipantRecipientV1(workerUpdate, recipient)).toEqual(workerUpdate);
    expect(() => withParticipantRecipientV1(comments, { kind: 'agent_team_member', teamId: 'team', memberId: 'member' })).toThrow();
    expect(() => withParticipantRecipientV1({ happier: { kind: 'unsupported.v1' } }, recipient)).toThrow();
  });
  it('admits an execution-run recipient only on plugin user-text input', () => {
    const userText = {
      kind: 'userText',
      text: 'Continue the review',
      idempotencyKey: 'plugin-message-1',
      recipient: { kind: 'execution_run', runId: 'run-1' },
    } as const;

    expect(protocol.PluginSessionInputRequestV1Schema.parse(userText)).toEqual(userText);
    expect(protocol.PluginSessionInputRequestV1Schema.safeParse({
      kind: 'sessionSubagentLaunch',
      launch: {
        kind: 'agent_team_create',
        teamId: 'reviewers',
        description: 'Review the current change.',
      },
      idempotencyKey: 'plugin-launch-1',
      recipient: { kind: 'execution_run', runId: 'run-1' },
    }).success).toBe(false);
  });

  it('admits subagent-command author intent without admitting caller authority or arbitrary recipients', () => {
    const commandInput = {
      kind: 'sessionSubagentCommand',
      command: { kind: 'agent_team_member_delete', teamId: 'reviewers', memberId: 'worker-1' },
      idempotencyKey: 'shutdown-worker-1',
    } as const;
    expect(protocol.PluginSessionInputRequestV1Schema.parse(commandInput)).toEqual(commandInput);
    for (const extra of [
      { actionCaller: { kind: 'host' } },
      { localId: 'caller-controlled' },
      { recipient: { kind: 'execution_run', runId: 'run-1' } },
    ]) {
      expect(protocol.PluginSessionInputRequestV1Schema.safeParse({ ...commandInput, ...extra }).success).toBe(false);
    }
    expect(protocol.PluginSessionInputRequestV1Schema.safeParse({
      kind: commandInput.kind, command: commandInput.command,
    }).success).toBe(false);
    const spec = getActionSpec('session.message.send');
    expect(spec.surfaceBindings?.api?.inputSchema?.parse({
      sessionId: 's1', kind: commandInput.kind, command: commandInput.command,
    })).toEqual({ sessionId: 's1', kind: commandInput.kind, command: commandInput.command });
  });

  it('derives label-free routing into authored content while preserving omitted main metadata', () => {
    const meta = { sentFrom: 'cli' };
    expect(withParticipantRecipientV1(meta, undefined)).toBe(meta);
    const run = { kind: 'execution_run', runId: ' run-a ', label: 'Friendly title' } as const;
    expect(normalizeParticipantRecipientRoutingIdentityV1(run)).toEqual({ kind: 'execution_run', runId: 'run-a' });
    expect(ParticipantRecipientRoutingIdentityV1Schema.safeParse(run).success).toBe(false);
    const authored = withParticipantRecipientV1(meta, run);
    expect(authored).toEqual({ ...meta, happier: { kind: 'participant_message.v1', payload: { recipient: { kind: 'execution_run', runId: 'run-a' } } } });
    expect(() => withParticipantRecipientV1(authored, { kind: 'execution_run', runId: 'run-b' })).toThrow();
    expect(() => normalizeParticipantRecipientRoutingIdentityV1({ ...run, authority: 'owner' })).toThrow();
    expect(() => normalizeParticipantRecipientRoutingIdentityV1({ kind: 'execution_run', runId: ' ' })).toThrow();
  });

  it('retains Agent-team routing as strict parent-runtime metadata', () => {
    expect(normalizeParticipantRecipientRoutingIdentityV1({ kind: 'agent_team_member', teamId: ' team ', memberId: ' member ', memberLabel: 'Name' })).toEqual({ kind: 'agent_team_member', teamId: 'team', memberId: 'member' });
    expect(normalizeParticipantRecipientRoutingIdentityV1({ kind: 'agent_team_broadcast', teamId: ' team ' })).toEqual({ kind: 'agent_team_broadcast', teamId: 'team' });
  });
  const pluginSource = {
    mediatorPluginId: 'example.channels',
    sourceRef: 'binding-1',
    sourceRevisionOrEpoch: 'rev-1',
    remoteApprovalMaxScope: 'session',
  } as const;

  it('keeps a refusal with added answer fields without widening admission', () => {
    const receipt = { status: 'rejected', code: 'session_input_cancelled' };
    const reply = { ...receipt, displayHint: 'cancelled' };
    expect(protocol.readSessionComposerMessageAdmission(reply)).toEqual({
      kind: 'unaccepted', code: receipt.code, receipt,
    });
    expect(protocol.SessionInputAdmissionResultV1Schema.safeParse(reply).success).toBe(false);
  });

  it('classifies exact pre-effect cancellation as a strict admission rejection', () => {
    expect(protocol.SessionInputAdmissionResultV1Schema.parse({
      status: 'rejected',
      code: 'session_input_cancelled',
    })).toEqual({
      status: 'rejected',
      code: 'session_input_cancelled',
    });
  });

  it('keeps admitted permission ceilings terminal-only and rejects unknown authority fields', () => {
    expect(protocol.SessionInputRequestV1Schema.safeParse({
      v: 1,
      producer: 'pluginSession',
      caller: {
        kind: 'plugin',
        pluginId: 'example.channels',
        contributionLocalId: 'inbound',
      },
      permission: {
        requestedPermissionCeiling: 'safe-yolo',
        admittedPermissionCeiling: 'yolo',
      },
      sourceAuthority: pluginSource,
    }).success).toBe(false);

    expect(protocol.SessionInputAuthorityV1Schema.safeParse({
      v: 1,
      producer: 'pluginSession',
      caller: {
        kind: 'plugin',
        pluginId: 'example.channels',
        contributionLocalId: 'inbound',
      },
      permission: {
        requestedPermissionCeiling: 'safe-yolo',
        admittedPermissionCeiling: 'safe-yolo',
      },
      sourceAuthority: pluginSource,
      unexpected: true,
    }).success).toBe(false);
  });

  it('accepts only one protected lifecycle arm in session message metadata', () => {
    const request = {
      v: 1,
      producer: 'cli',
      caller: { kind: 'host' },
      permission: {},
    } as const;
    const authority: {
      kind: 'admittedSessionInputV1';
      admittedPermissionCeiling: 'read-only' | 'yolo';
      sourceAuthority: {
        kind: 'mediatedExternal';
        mediatorPluginId: string;
        sourceRef: string;
        sourceRevisionOrEpoch: string;
        remoteApprovalMaxScope: 'session';
        admittedPermissionCeiling: 'read-only' | 'yolo';
      };
    } = {
      v: 1,
      producer: 'cli',
      caller: { kind: 'host' },
      permission: { admittedPermissionCeiling: 'default' },
    } as const;

    expect(protocol.SessionMessageMetaSchema.safeParse({
      happierInputRequestV1: request,
    }).success).toBe(true);
    expect(protocol.SessionMessageMetaSchema.safeParse({
      happierInputAuthorityV1: authority,
    }).success).toBe(true);
    expect(protocol.SessionMessageMetaSchema.safeParse({
      happierInputRequestV1: request,
      happierInputAuthorityV1: authority,
    }).success).toBe(false);
  });

  it('projects predecessor modality source only when new provenance is absent', () => {
    const predecessorMeta = {
      happier: {
        kind: 'conversation_turn.v1',
        payload: { v: 1 },
        conversationTurnOriginV1: {
          v: 1,
          channel: 'realtime_conversation',
          modality: 'voice',
          source: {
            pluginId: 'example.channels',
            contributionId: 'inbound',
          },
        },
      },
    };

    expect(protocol.readSessionMessageProvenanceV1(predecessorMeta)).toEqual({
      v: 1,
      kind: 'pluginSession',
      pluginId: 'example.channels',
      contributionLocalId: 'inbound',
      surface: 'unspecified',
    });

    const explicit = {
      v: 1,
      kind: 'voice',
    } as const;
    expect(protocol.readSessionMessageProvenanceV1({
      ...predecessorMeta,
      happierProvenanceV1: explicit,
    })).toEqual(explicit);
  });

  it('exposes mediated source authority only from valid final authority', () => {
    const authority = {
      v: 1,
      producer: 'pluginSession',
      caller: {
        kind: 'plugin',
        pluginId: 'example.channels',
        contributionLocalId: 'inbound',
      },
      permission: {
        requestedPermissionCeiling: 'safe-yolo',
        admittedPermissionCeiling: 'read-only',
      },
      sourceAuthority: pluginSource,
    } as const;

    expect(protocol.readSessionPermissionSourceAuthorityV1({
      happierInputAuthorityV1: authority,
    })).toEqual({
      kind: 'mediatedExternal',
      ...pluginSource,
      admittedPermissionCeiling: 'read-only',
    });
    expect(protocol.readSessionPermissionSourceAuthorityV1({
      happierInputRequestV1: {
        ...authority,
        permission: { requestedPermissionCeiling: 'safe-yolo' },
      },
    })).toBeNull();
  });

  it('derives one explicit causal permission authority only from terminal metadata', () => {
    const authority = {
      v: 1,
      producer: 'pluginSession',
      caller: {
        kind: 'plugin',
        pluginId: 'example.channels',
        contributionLocalId: 'inbound',
      },
      permission: {
        admittedPermissionCeiling: 'read-only',
      },
      sourceAuthority: pluginSource,
    } as const;

    const mediatedSourceAuthority = {
      kind: 'mediatedExternal',
      ...pluginSource,
      admittedPermissionCeiling: 'read-only',
    } as const;
    expect(protocol.SessionPermissionSourceAuthorityV1Schema.safeParse(mediatedSourceAuthority).success).toBe(true);
    expect(protocol.SessionPermissionSourceAuthorityV1Schema.safeParse({
      ...mediatedSourceAuthority,
      unexpected: true,
    }).success).toBe(false);

    expect(protocol.SessionInputCausalPermissionAuthorityV1Schema.safeParse({
      kind: 'admittedSessionInputV1',
      admittedPermissionCeiling: 'read-only',
      sourceAuthority: {
        kind: 'mediatedExternal',
        ...pluginSource,
        admittedPermissionCeiling: 'safe-yolo',
      },
    }).success).toBe(false);

    expect(protocol.readSessionInputCausalPermissionAuthorityV1({
      happierInputAuthorityV1: authority,
    })).toEqual({
      kind: 'admittedSessionInputV1',
      admittedPermissionCeiling: 'read-only',
      sourceAuthority: {
        kind: 'mediatedExternal',
        ...pluginSource,
        admittedPermissionCeiling: 'read-only',
      },
    });
    expect(protocol.readSessionInputCausalPermissionAuthorityV1({
      happierInputRequestV1: {
        ...authority,
        permission: {},
      },
    })).toBeNull();
  });

  it('materializes an independently frozen causal permission snapshot', () => {
    const authority = {
      kind: 'admittedSessionInputV1' as const,
      admittedPermissionCeiling: 'read-only' as const,
      sourceAuthority: {
        kind: 'mediatedExternal' as const,
        ...pluginSource,
        admittedPermissionCeiling: 'read-only' as const,
      },
    };

    const snapshot = protocol.materializeSessionInputCausalPermissionAuthorityV1(authority);
    expect(snapshot).toEqual(authority);
    expect(snapshot).not.toBe(authority);
    expect(snapshot?.sourceAuthority).not.toBe(authority.sourceAuthority);
    expect(Object.isFrozen(snapshot)).toBe(true);
    expect(Object.isFrozen(snapshot?.sourceAuthority)).toBe(true);

    authority.admittedPermissionCeiling = 'yolo';
    authority.sourceAuthority.admittedPermissionCeiling = 'yolo';
    expect(snapshot).toMatchObject({
      admittedPermissionCeiling: 'read-only',
      sourceAuthority: { admittedPermissionCeiling: 'read-only' },
    });
    expect(protocol.materializeSessionInputCausalPermissionAuthorityV1({
      ...authority,
      admittedPermissionCeiling: 'not-a-mode',
    })).toBeNull();
  });

  it('serializes equality input canonically without turning ciphertext into an equality contract', () => {
    const left = protocol.serializeSessionInputRequestEqualityIntentV1({
      requestEnvelope: {
        v: 1,
        content: { t: 'plain', v: { beta: 2, alpha: 1 } },
      },
      requestedAction: { v: 1, kind: 'enqueue' },
    });
    const right = protocol.serializeSessionInputRequestEqualityIntentV1({
      requestEnvelope: {
        content: { v: { alpha: 1, beta: 2 }, t: 'plain' },
        v: 1,
      },
      requestedAction: { kind: 'enqueue', v: 1 },
    });
    const changedAction = protocol.serializeSessionInputRequestEqualityIntentV1({
      requestEnvelope: {
        v: 1,
        content: { t: 'plain', v: { alpha: 1, beta: 2 } },
      },
      requestedAction: { v: 1, kind: 'send_now' },
    });

    expect(left).toBe(right);
    expect(left).toBe('{"requestEnvelope":{"content":{"t":"plain","v":{"alpha":1,"beta":2}},"v":1},"requestedAction":{"kind":"enqueue","v":1},"v":1}');
    expect(changedAction).not.toBe(left);
    expect(() => protocol.serializeSessionInputRequestEqualityIntentV1({
      requestEnvelope: { invalid: undefined },
      requestedAction: { v: 1, kind: 'enqueue' },
    })).toThrow('canonical JSON');
  });

  it.each(['plain', 'encrypted'] as const)('rejoins fresh staged media transport handles without changing %s input intent', mode => {
    const structuredInput = RawIngressStructuredInputV1Schema.parse({ v: 1, composerAttachments: [{
      v: 1, instanceId: 'attachment-instance', attachment: { pluginId: 'acme.media', localId: 'image' },
      key: 'diagram', value: { caption: 'Architecture' }, presentation: { label: 'Diagram', typeLabel: 'Image' },
      content: { kind: 'stagedMedia', handle: { v: 1, id: 'first_stage',
        executionTarget: { serverId: 'home', machineId: 'machine' }, owner: { pluginId: 'acme.media', localId: 'image' },
        mediaKind: 'image', mimeType: 'image/png', name: 'diagram.png', sizeBytes: 42, sha256: 'a'.repeat(64),
      } },
    }] });
    const record = { role: 'user', content: { type: 'text', text: 'Review the diagram' }, meta: {
      happierStructuredInputV1: structuredInput,
      happierInputRequestV1: { v: 1, producer: 'happierApp', permission: {},
        replyIntent: { mode: 'return', humanOrigin: { sessionId: 'source' } } },
    } };
    const serialize = (candidate: unknown, requestedAction: Parameters<typeof protocol.serializeSessionInputRequestEqualityIntentV1>[0]['requestedAction'] = { v: 1, kind: 'enqueue' }) => {
      const canonicalIntent = protocol.serializeSessionInputRequestEqualityIntentV1({ requestEnvelope: mode === 'plain'
        ? { t: 'plain', v: candidate }
        : { v: 1, kind: 'sessionInputRequest', localId: 'original-input', content: { t: 'plain', v: candidate } },
        requestedAction });
      return mode === 'plain' ? canonicalIntent : deriveSessionMutationEqualityTagV1({
        keyMaterial: new Uint8Array(32).fill(7), sessionId: 'receiver', purpose: SESSION_INPUT_EQUALITY_HKDF_LABEL_V1, canonicalIntent,
      });
    };
    const retry = structuredClone(record);
    retry.meta.happierStructuredInputV1.composerAttachments![0]!.content!.handle.id = 'fresh_stage';
    expect(serialize(retry)).toBe(serialize(record));

    const changedDigest = structuredClone(retry);
    changedDigest.meta.happierStructuredInputV1.composerAttachments![0]!.content!.handle.sha256 = 'b'.repeat(64);
    expect(serialize(changedDigest)).not.toBe(serialize(record));
    const changedValue = structuredClone(retry);
    changedValue.meta.happierStructuredInputV1.composerAttachments![0]!.value = { caption: 'Different instructions' };
    expect(serialize(changedValue)).not.toBe(serialize(record));
    const changedReturn = structuredClone(retry);
    changedReturn.meta.happierInputRequestV1.replyIntent.humanOrigin.sessionId = 'another-source';
    expect(serialize(changedReturn)).not.toBe(serialize(record));
    expect(serialize(retry, { v: 1, kind: 'send_now' })).not.toBe(serialize(record));

    const selected = retry.meta.happierStructuredInputV1.composerAttachments![0]!;
    const handle = selected.content!.handle;
    for (const changedAttachment of [
      { ...selected, instanceId: 'different-instance' },
      { ...selected, presentation: { ...selected.presentation, label: 'Different diagram' } },
      { ...selected, content: { ...selected.content!, handle: { ...handle, executionTarget: { ...handle.executionTarget, machineId: 'another-machine' } } } },
      { ...selected, content: { ...selected.content!, handle: { ...handle, owner: { ...handle.owner, localId: 'another-definition' } } } },
      { ...selected, content: { ...selected.content!, handle: { ...handle, name: 'another.png' } } },
      { ...selected, content: { ...selected.content!, handle: { ...handle, sizeBytes: 43 } } },
    ]) {
      expect(serialize({ ...retry, meta: { ...retry.meta, happierStructuredInputV1: {
        ...retry.meta.happierStructuredInputV1, composerAttachments: [changedAttachment],
      } } })).not.toBe(serialize(record));
    }
    const { id: _transportId, ...missingIdHandle } = handle;
    expect(serialize({ ...retry, meta: { ...retry.meta, happierStructuredInputV1: {
      ...retry.meta.happierStructuredInputV1, composerAttachments: [{ ...selected,
        content: { kind: 'stagedMedia', handle: missingIdHandle },
      }],
    } } })).not.toBe(serialize(record));
    expect(serialize({ ...retry, meta: withParticipantRecipientV1(retry.meta, { kind: 'execution_run', runId: 'another-run' }) }))
      .not.toBe(serialize(record));
    expect(serialize({ ...retry, meta: { ...retry.meta, happierInputRequestV1: {
      ...retry.meta.happierInputRequestV1, permission: { requestedPermissionCeiling: 'read-only' },
    } } })).not.toBe(serialize(record));

    // A metadata lookalike is ordinary authored JSON, never a second carrier.
    expect(serialize({ custom: record })).not.toBe(serialize({ custom: retry }));
  });

  it('accepts one bounded plugin Session input request and rejects caller-owned authority', () => {
    const request = {
      kind: 'userText',
      text: 'Deploy the preview',
      idempotencyKey: 'discord-message-42',
      source: {
        sourceRef: 'channel-7',
        sourceRevisionOrEpoch: 'message-42',
        remoteApprovalMaxScope: 'request',
        requestedPermissionCeiling: 'read-only',
        externalActor: {
          kind: 'human',
          displayNameSnapshot: 'Ada',
        },
        contentProvenance: 'forwarded',
      },
    } as const;

    expect(protocol.PluginSessionInputRequestV1Schema.parse(request)).toEqual(request);
    expect(protocol.PluginSessionInputRequestV1Schema.safeParse({
      ...request,
      pluginId: 'forged.plugin',
    }).success).toBe(false);
    expect(protocol.PluginSessionInputRequestV1Schema.safeParse({
      ...request,
      localId: 'caller-selected',
    }).success).toBe(false);
    expect(protocol.PluginSessionInputRequestV1Schema.safeParse({
      ...request,
      source: {
        ...request.source,
        admittedPermissionCeiling: 'yolo',
      },
    }).success).toBe(false);
  });

  it('admits declared composer attachment drafts alongside plugin Session input text', () => {
    const request = {
      kind: 'userText',
      text: 'Fix the failing check',
      idempotencyKey: 'triage-entry-42',
      attachments: [{
        attachmentLocalId: 'entry',
        value: {
          key: 'github:pull:42',
          value: { sourceId: 'github', entryId: '42' },
          presentation: { label: 'PR #42' },
        },
      }],
    } as const;

    expect(protocol.PluginSessionInputRequestV1Schema.parse(request)).toEqual(request);
    // The host qualifies the caller's plugin id and stamps instance identity and
    // type label. An author-supplied identity is not admissible on this seam.
    expect(protocol.PluginSessionInputRequestV1Schema.safeParse({
      ...request,
      attachments: [{
        ...request.attachments[0],
        attachment: { pluginId: 'forged.plugin', localId: 'entry' },
      }],
    }).success).toBe(false);
    expect(protocol.PluginSessionInputRequestV1Schema.safeParse({
      ...request,
      attachments: [{
        ...request.attachments[0],
        value: {
          ...request.attachments[0].value,
          presentation: { label: 'PR #42', typeLabel: 'Triage' },
        },
      }],
    }).success).toBe(false);
    // The seam cannot admit more attachment instances than one Message may carry.
    expect(protocol.PluginSessionInputRequestV1Schema.safeParse({
      ...request,
      attachments: Array.from(
        { length: MAX_COMPOSER_ATTACHMENT_INSTANCES_V1 + 1 },
        (_unused, index) => ({
          attachmentLocalId: 'entry',
          value: {
            key: `github:pull:${index}`,
            value: { sourceId: 'github', entryId: String(index) },
            presentation: { label: `PR #${index}` },
          },
        }),
      ),
    }).success).toBe(false);
    expect(protocol.PluginSessionInputRequestV1Schema.safeParse({
      ...request,
      attachments: [],
    }).success).toBe(false);
  });

  it('admits the exact semantic subagent-launch intent without exposing message metadata', () => {
    const request = {
      kind: 'sessionSubagentLaunch',
      launch: {
        kind: 'agent_team_member_create',
        teamId: 'reviewers',
        memberLabel: 'security',
        instructions: 'Review the authentication changes.',
        runInBackground: true,
      },
      idempotencyKey: 'launch-security-reviewer',
    } as const;

    expect(protocol.PluginSessionInputRequestV1Schema.parse(request)).toEqual(request);
    expect(protocol.PluginSessionInputRequestV1Schema.safeParse({
      ...request,
      metaOverrides: { happier: { kind: 'forged' } },
    }).success).toBe(false);
    expect(protocol.PluginSessionInputRequestV1Schema.safeParse({
      ...request,
      callerSurface: 'subagent_command',
    }).success).toBe(false);
    expect(protocol.PluginSessionInputRequestV1Schema.safeParse({
      ...request,
      forceImmediate: true,
    }).success).toBe(false);
  });

  it('admits an attachment-only plugin Session input and refuses one carrying neither', () => {
    // The canonical composer submission rule is `text.trim().length === 0 &&
    // attachments.length === 0` (`apps/ui/sources/components/sessions/composer/
    // composerSubmissionCoordinator.ts`): blank text WITH an attachment is a
    // real message. The plugin seam refusing it made a promptless configured
    // action deliver nothing at all, which is the contract half `PLAN.md`
    // §0a A4a exists to close.
    const attachments = [{
      attachmentLocalId: 'entry',
      value: {
        key: 'github:pull:42',
        value: { sourceId: 'github', entryId: '42' },
        presentation: { label: 'PR #42' },
      },
    }] as const;

    const attachmentOnly = {
      kind: 'userText',
      text: '',
      idempotencyKey: 'triage-entry-42',
      attachments,
    } as const;
    expect(protocol.PluginSessionInputRequestV1Schema.parse(attachmentOnly)).toEqual(attachmentOnly);

    // Neither text nor an attachment is still nothing to say, and stays refused.
    expect(protocol.PluginSessionInputRequestV1Schema.safeParse({
      kind: 'userText',
      text: '',
      idempotencyKey: 'triage-entry-42',
    }).success).toBe(false);
    // Whitespace is not content either: the canonical rule trims first.
    expect(protocol.PluginSessionInputRequestV1Schema.safeParse({
      kind: 'userText',
      text: '   \n  ',
      idempotencyKey: 'triage-entry-42',
    }).success).toBe(false);
    // The same rule at the Action surface binding, which is the schema the
    // plugin executor actually admits a caller through.
    const spec = getActionSpec('session.message.send');
    const pluginInput = spec.surfaceBindings?.plugin?.inputSchema;
    expect(pluginInput?.safeParse({
      sessionId: 'session-a',
      message: '',
      idempotencyKey: 'triage-entry-42',
      attachments,
    }).success).toBe(true);
    expect(pluginInput?.safeParse({
      sessionId: 'session-a',
      message: '',
      idempotencyKey: 'triage-entry-42',
    }).success).toBe(false);
  });

  it('keeps trusted-plugin user-text carriers aligned on authored fields while excluding host authority', () => {
    const actionInput = getActionSpec('session.message.send').surfaceBindings?.plugin?.inputSchema;
    const shared = {
      idempotencyKey: 'channel-message-42',
      recipient: { kind: 'execution_run', runId: 'run-42' },
      source: {
        sourceRef: 'channel-7',
        sourceRevisionOrEpoch: 'message-42',
        remoteApprovalMaxScope: 'request',
        requestedPermissionCeiling: 'read-only',
      },
      forgeEvidence: { v: 1, items: [{
        source: { kind: 'pullRequest', label: 'PR #42', url: 'https://github.com/example/repo/pull/42' },
        author: { kind: 'bot', label: 'Review bot' },
        text: 'The integration check failed.',
      }] },
      attachments: [{
        attachmentLocalId: 'entry',
        value: {
          key: 'github:pull:42',
          value: { sourceId: 'github', entryId: '42' },
          presentation: { label: 'PR #42' },
        },
      }],
    } as const;

    expect(protocol.PluginSessionInputRequestV1Schema.safeParse({
      kind: 'userText',
      text: 'Review this',
      ...shared,
    }).success).toBe(true);
    expect(actionInput?.safeParse({
      sessionId: 'session-a',
      message: 'Review this',
      ...shared,
    }).success).toBe(true);

    for (const malformed of [
      { ...shared, idempotencyKey: '' },
      { ...shared, recipient: { ...shared.recipient, label: 'display-only' } },
      { ...shared, source: { ...shared.source, sourceRevisionOrEpoch: undefined } },
      { ...shared, attachments: [] },
      { ...shared, forgeEvidence: { ...shared.forgeEvidence, authority: 'present_user' } },
    ]) {
      expect(protocol.PluginSessionInputRequestV1Schema.safeParse({
        kind: 'userText',
        text: 'Review this',
        ...malformed,
      }).success).toBe(false);
      expect(actionInput?.safeParse({
        sessionId: 'session-a',
        message: 'Review this',
        ...malformed,
      }).success).toBe(false);
    }

    // The actual executor also re-admits the same input with the canonical
    // Action schema, not just its plugin-facing surface projection.
    expect(getActionSpec('session.message.send').inputSchema.parse({
      sessionId: 'session-a', message: 'Review this', ...shared,
    })).toMatchObject({ forgeEvidence: shared.forgeEvidence });

    expect(protocol.PluginSessionInputRequestV1Schema.safeParse({
      kind: 'userText',
      text: 'Review this',
      ...shared,
      authority: 'present_user',
    }).success).toBe(false);
    expect(actionInput?.safeParse({
      sessionId: 'session-a',
      message: 'Review this',
      ...shared,
      permissionModeOverride: 'yolo',
    }).success).toBe(false);
  });

  it('keeps immediate external actor and content provenance as bounded co-present facts', () => {
    const provenance = {
      v: 1,
      kind: 'pluginSession',
      pluginId: 'example.channels',
      contributionLocalId: 'inbound',
      surface: 'background',
      displayNameSnapshot: 'Telegram · Release planning',
      externalActor: { kind: 'human', displayNameSnapshot: 'Ada' },
      contentProvenance: 'forwarded',
    } as const;

    expect(publicSessionMessageProvenanceV1Schema)
      .toBe(protocol.SessionMessageProvenanceV1Schema);
    expect(protocol.SessionMessageProvenanceV1Schema.parse(provenance)).toEqual(provenance);
    expect(protocol.PluginSessionInputSourceV1Schema.parse({
      sourceRef: 'channel-7',
      sourceRevisionOrEpoch: 'message-42',
      remoteApprovalMaxScope: 'request',
      requestedPermissionCeiling: 'read-only',
      externalActor: { kind: 'bot' },
      contentProvenance: 'viaBot',
    })).toMatchObject({
      externalActor: { kind: 'bot' },
      contentProvenance: 'viaBot',
    });
    expect(protocol.PluginSessionInputSourceV1Schema.safeParse({
      sourceRef: 'channel-7',
      sourceRevisionOrEpoch: 'message-42',
      remoteApprovalMaxScope: 'request',
      requestedPermissionCeiling: 'read-only',
      externalActor: { kind: 'human' },
    }).success).toBe(false);
    expect(protocol.PluginSessionInputSourceV1Schema.safeParse({
      sourceRef: 'channel-7',
      sourceRevisionOrEpoch: 'message-42',
      remoteApprovalMaxScope: 'request',
      requestedPermissionCeiling: 'read-only',
      contentProvenance: 'original',
    }).success).toBe(false);

    const { contentProvenance: _contentProvenance, ...withoutContentProvenance } = provenance;
    const { externalActor: _externalActor, ...withoutExternalActor } = provenance;
    expect(protocol.SessionMessageProvenanceV1Schema.safeParse(withoutContentProvenance).success).toBe(false);
    expect(protocol.SessionMessageProvenanceV1Schema.safeParse(withoutExternalActor).success).toBe(false);
    expect(protocol.SessionMessageProvenanceV1Schema.safeParse({
      ...provenance,
      externalActor: { kind: 'forwarded' },
    }).success).toBe(false);
    expect(protocol.SessionMessageProvenanceV1Schema.safeParse({
      ...provenance,
      externalActor: { kind: 'human', principalId: 'provider-user-42' },
    }).success).toBe(false);
    expect(protocol.SessionMessageProvenanceV1Schema.safeParse({
      ...provenance,
      externalActor: { kind: 'human', displayNameSnapshot: 'x'.repeat(129) },
    }).success).toBe(false);
    expect(protocol.SessionMessageProvenanceV1Schema.safeParse({
      ...provenance,
      externalActor: { kind: 'human', displayNameSnapshot: 'e\u0301' },
    }).success).toBe(false);
    expect(protocol.SessionMessageProvenanceV1Schema.parse({
      v: 1,
      kind: 'pluginSession',
      pluginId: 'example.plugin',
      contributionLocalId: 'ordinary-input',
      surface: 'ui',
    })).toEqual({
      v: 1,
      kind: 'pluginSession',
      pluginId: 'example.plugin',
      contributionLocalId: 'ordinary-input',
      surface: 'ui',
    });
    expect(protocol.SessionMessageProvenanceV1Schema.safeParse({
      v: 1,
      kind: 'agentTerminal',
      agentId: 'codex',
    }).success).toBe(false);
    expect(protocol.SessionRoleUserProducerKindV1Schema.safeParse('daemonInitialPrompt').success).toBe(false);
    expect(protocol.SessionRoleUserProducerKindV1Schema.safeParse('connectedService').success).toBe(false);
    expect(protocol.SessionRoleUserProducerKindV1Schema.safeParse('agentTerminal').success).toBe(false);
  });

  it('settles a protected request only by narrowing against the current Session ceiling', () => {
    const request = protocol.SessionInputRequestV1Schema.parse({
      v: 1,
      producer: 'pluginSession',
      caller: {
        kind: 'plugin',
        pluginId: 'example.channels',
        contributionLocalId: 'inbound',
      },
      permission: { requestedPermissionCeiling: 'yolo' },
      sourceAuthority: pluginSource,
    });

    expect(protocol.settleSessionInputRequestV1({
      request,
      currentSessionPermissionCeiling: 'safe-yolo',
      inputAdmissionReceipt: { v: 1, issuer: 'authenticatedMachine' },
    })).toEqual({
      ...request,
      permission: {
        requestedPermissionCeiling: 'yolo',
        admittedPermissionCeiling: 'safe-yolo',
      },
    });
    expect(protocol.settleSessionInputRequestV1({
      request: { ...request, permission: { requestedPermissionCeiling: 'read-only' } },
      currentSessionPermissionCeiling: 'yolo',
      inputAdmissionReceipt: { v: 1, issuer: 'authenticatedMachine' },
    }).permission.admittedPermissionCeiling).toBe('read-only');
  });

  it('builds trusted host admission for ordinary UI and Voice without asserting Account relationship', () => {
    expect(protocol.buildTrustedHostSessionInputAdmissionV1('ui')).toEqual({
      provenance: { v: 1, kind: 'host', producer: 'happierApp' },
      request: {
        v: 1,
        producer: 'happierApp',
        caller: { kind: 'host' },
        permission: {},
      },
    });
    expect(protocol.buildTrustedHostSessionInputAdmissionV1('voice')).toEqual({
      provenance: { v: 1, kind: 'voice' },
      request: {
        v: 1,
        producer: 'voiceInput',
        caller: { kind: 'host' },
        permission: {},
      },
    });
  });

  it.each([
    { surface: 'ui' as const, sentFrom: 'web', expectedSentFrom: 'web' },
    { surface: 'voice' as const, sentFrom: undefined, expectedSentFrom: 'cli' },
  ])('preserves display source and admitted provenance for $surface protected input', ({ surface, sentFrom, expectedSentFrom }) => {
    const admission = protocol.buildTrustedHostSessionInputAdmissionV1(surface);
    const record = protocol.buildProtectedSessionInputTextRecordV1({ text: 'Authored prompt', admission,
      meta: { ...(sentFrom ? { sentFrom } : {}), source: 'cli',
        happierProvenanceV1: { v: 1, kind: 'voice' },
        happierInputRequestV1: { v: 1, producer: 'voiceInput', caller: { kind: 'host' }, permission: {} } } });
    expect(record).toMatchObject({ role: 'user', content: { type: 'text', text: 'Authored prompt' }, meta: {
      sentFrom: expectedSentFrom, source: 'ui', happierProvenanceV1: admission.provenance,
      happierInputRequestV1: admission.request,
    } });
  });

  it.each([
    ['owner', 'owner'],
    ['sharedEditor', 'sharedCollaborator'],
    ['sharedAdmin', 'sharedCollaborator'],
  ] as const)('derives the descriptive Happier App actor from an authenticated %s receipt', (
    sessionRelationship,
    actorKind,
  ) => {
    const admission = protocol.buildTrustedHostSessionInputAdmissionV1('ui');
    expect(protocol.settleSessionMessageProvenanceV1({
      request: admission.request,
      requestedProvenance: { v: 1, kind: 'happierApp', actor: { kind: 'owner' } },
      inputAdmissionReceipt: {
        v: 1,
        issuer: 'authenticatedAccount',
        actorAccountId: 'account-1',
        sessionRelationship,
      },
    })).toEqual({ v: 1, kind: 'happierApp', actor: { kind: actorKind } });
  });

  it('retains the protected UI requester as a person through Machine settlement without claiming ownership', () => {
    const admission = protocol.buildTrustedHostSessionInputAdmissionV1('ui');
    const cause = { requestRef: 'refine-input', requester: { serverId: 'home', accountId: 'person' },
      persona: { serverId: 'home', sessionId: 'saved-session' }, origin: null };
    const settle = (requester: typeof cause.requester | null) => protocol.settleSessionMessageProvenanceV1({
      request: { ...admission.request, actionRequestAttributionV1: { ...cause, requester } },
      requestedProvenance: admission.provenance, inputAdmissionReceipt: { v: 1, issuer: 'authenticatedMachine' },
    });
    expect(settle(cause.requester)).toEqual({ v: 1, kind: 'happierApp', actor: { kind: 'person', accountId: 'person' } });
    // Unattributed host prompts and old Machine inputs cannot invent a person.
    expect(settle(null)).toEqual(admission.provenance);
    expect(protocol.settleSessionMessageProvenanceV1({
      request: { ...admission.request, actionRequestAttributionV1: cause,
        returnedAnswer: { requestSessionId: 'worker', requestLocalId: 'question', outcome: 'answer', delivery: 'wake' } },
      requestedProvenance: admission.provenance, inputAdmissionReceipt: { v: 1, issuer: 'authenticatedMachine' },
    })).toEqual(admission.provenance);
    expect(protocol.settleSessionMessageProvenanceV1({ request: admission.request,
      requestedProvenance: { v: 1, kind: 'happierApp', actor: { kind: 'person', accountId: 'forged' } },
      inputAdmissionReceipt: { v: 1, issuer: 'authenticatedMachine' } })).toEqual(admission.provenance);
    // Descriptive requester retention never relaxes the protected Machine route.
    expect(() => protocol.settleSessionMessageProvenanceV1({
      request: { ...admission.request, actionRequestAttributionV1: cause }, requestedProvenance: admission.provenance,
      inputAdmissionReceipt: { v: 1, issuer: 'authenticatedAccount', actorAccountId: 'person', sessionRelationship: 'sharedEditor' },
    })).toThrow();
  });

  it('builds transcript-only provenance only for live transcript producers', () => {
    expect(protocol.buildSessionTranscriptMessageProvenanceV1('externalSessionHistory')).toEqual({
      v: 1,
      kind: 'host',
      producer: 'externalSessionHistory',
    });
    expect(protocol.buildSessionTranscriptMessageProvenanceV1('runtimeTranscript')).toEqual({
      v: 1,
      kind: 'host',
      producer: 'runtimeTranscript',
    });
    expect(protocol.buildSessionTranscriptMessageProvenanceV1('executionRunVoice')).toEqual({
      v: 1,
      kind: 'host',
      producer: 'executionRunVoice',
    });
  });

  it.each([
    {
      label: 'plugin caller',
      request: {
        v: 1,
        producer: 'pluginSession',
        caller: { kind: 'plugin', pluginId: 'example.channels', contributionLocalId: 'inbound' },
        permission: {},
      },
    },
    {
      label: 'source Session assertion',
      request: {
        v: 1,
        producer: 'sessionAction',
        caller: { kind: 'host' },
        sourceSession: { sourceSessionId: 'session-source', sourceTurnId: 'turn-source', via: 'action' },
        permission: {},
      },
    },
    {
      label: 'Automation assertion',
      request: {
        v: 1,
        producer: 'automation',
        caller: { kind: 'host' },
        automation: { automationId: 'automation-1', runId: 'run-1' },
        permission: {},
      },
    },
  ])('rejects an Account receipt for a protected $label', ({ request }) => {
    expect(() => protocol.settleSessionInputRequestV1({
      request,
      currentSessionPermissionCeiling: 'default',
      inputAdmissionReceipt: {
        v: 1,
        issuer: 'authenticatedAccount',
        actorAccountId: 'account-1',
        sessionRelationship: 'owner',
      },
    })).toThrow('Account admission');
  });

  it('settles the start limit choice only with the authenticated first-input receipt', () => {
    const request = protocol.SessionInputRequestV1Schema.parse({
      v: 1,
      producer: 'sessionAction',
      caller: { kind: 'host' },
      usageLimitRecoveryPreference: 'wait',
      permission: {},
    });
    const admission = { request, currentSessionPermissionCeiling: 'default' };
    const admittedTarget = {
      accountId: 'account-1', sessionId: 'session-1', machineId: 'machine-1', installationId: 'installation-1', homeId: 'home-1',
    };
    const ordinaryMachineReceipt = { v: 1, issuer: 'authenticatedMachine', admittedTarget };
    const receipt = { ...ordinaryMachineReceipt, sessionSpawnFirstInput: true };
    const authority = protocol.settleSessionInputRequestV1({ ...admission, inputAdmissionReceipt: receipt });
    expect(protocol.readAdmittedSessionSpawnUsageLimitRecoveryPreferenceV1(authority)).toBe('wait');
    expect(protocol.assertSessionInputAdmissionReceiptForAuthorityV1({ authority, inputAdmissionReceipt: receipt }))
      .toEqual(receipt);
    expect(() => protocol.assertSessionInputAdmissionReceiptForAuthorityV1({ authority, inputAdmissionReceipt: ordinaryMachineReceipt }))
      .toThrow('first input');
    expect(() => protocol.settleSessionInputRequestV1({ ...admission, inputAdmissionReceipt: ordinaryMachineReceipt }))
      .toThrow('first input');
    expect(() => protocol.settleSessionInputRequestV1({
      ...admission,
      inputAdmissionReceipt: { v: 1, issuer: 'authenticatedAccount', actorAccountId: 'account-1', sessionRelationship: 'owner' },
    })).toThrow('Account admission');
  });

  it('classifies machine-only admission once at the Protocol owner', () => {
    expect(protocol.requiresAuthenticatedMachineAdmissionForSessionInputV1({
      v: 1,
      producer: 'happierApp',
      caller: { kind: 'host' },
      permission: {},
    })).toBe(false);
    expect(protocol.requiresAuthenticatedMachineAdmissionForSessionInputV1({
      v: 1,
      producer: 'sessionAction',
      caller: { kind: 'host' },
      sourceSession: {
        sourceSessionId: 'session-source',
        sourceTurnId: 'turn-source',
        via: 'mcp',
      },
      permission: {},
    })).toBe(true);
  });

  it('revalidates the minimal receipt against immutable settled authority for transcript projection', () => {
    const authority = protocol.SessionInputAuthorityV1Schema.parse({
      v: 1,
      producer: 'pluginSession',
      caller: { kind: 'plugin', pluginId: 'example.channels', contributionLocalId: 'inbound' },
      sourceAuthority: pluginSource,
      permission: { admittedPermissionCeiling: 'read-only' },
    });
    expect(protocol.assertSessionInputAdmissionReceiptForAuthorityV1({
      authority,
      inputAdmissionReceipt: { v: 1, issuer: 'authenticatedMachine' },
    })).toEqual({ v: 1, issuer: 'authenticatedMachine' });
    expect(() => protocol.assertSessionInputAdmissionReceiptForAuthorityV1({
      authority,
      inputAdmissionReceipt: {
        v: 1,
        issuer: 'authenticatedAccount',
        actorAccountId: 'account-1',
        sessionRelationship: 'owner',
      },
    })).toThrow('Account admission');
  });

  it('fails closed for invalid current policy and transcript-only producers', () => {
    const request = protocol.SessionInputRequestV1Schema.parse({
      v: 1,
      producer: 'cli',
      caller: { kind: 'host' },
      permission: {},
    });
    expect(() => protocol.settleSessionInputRequestV1({
      request,
      currentSessionPermissionCeiling: 'not-a-mode',
      inputAdmissionReceipt: { v: 1, issuer: 'authenticatedMachine' },
    })).toThrow();
    expect(protocol.SessionInputRequestV1Schema.safeParse({
      ...request,
      producer: 'runtimeTranscript',
    }).success).toBe(false);
  });

  it('requires NFC nonblank bounded public idempotency keys', () => {
    const parse = (idempotencyKey: string) => protocol.PluginSessionInputRequestV1Schema.safeParse({
      kind: 'userText',
      text: 'hello',
      idempotencyKey,
    }).success;

    expect(parse('retry-1')).toBe(true);
    expect(parse('   ')).toBe(false);
    expect(parse('e\u0301')).toBe(false);
    expect(parse('x'.repeat(256))).toBe(true);
    expect(parse('x'.repeat(257))).toBe(false);
  });
});
