import { describe, expect, it } from 'vitest';
import * as Protocol from '../../index.js';

import {
  ExecutionRunIntentSchema,
  ExecutionRunActionRequestSchema,
  ExecutionRunPublicStateSchema,
  ExecutionRunInputTurnV1Schema,
  ExecutionRunGetRequestSchema,
  ExecutionRunListRequestSchema,
  ExecutionRunResumeHandleSchema,
  ExecutionRunSendRequestSchema,
  ExecutionRunAgentIntentInputV1Schema,
  ExecutionRunResultContractV1Schema,
  ExecutionRunCancelTurnRequestSchema,
  ExecutionRunCancelTurnResponseSchema,
  ExecutionRunStartRequestSchema,
  ExecutionRunEnsureOrStartRequestSchema,
  ExecutionRunStartResponseSchema,
  ExecutionRunDetachedStartRequestV1Schema,
  ExecutionRunStartFailureDetailsV1Schema,
  EXECUTION_RUN_DETACHED_START_PROMPT_FIELDS_V1,
  ExecutionRunTransportErrorCodeSchema,
  ExecutionRunUserTranscriptCommitRequestSchema,
  normalizeLegacyExecutionRunBackendTargetInput,
  readExecutionRunStartRunCreation,
  withExecutionRunStartFailureDetails,
  projectExecutionRunResolvedSelection,
} from './index.js';
import { ExecutionRunEnsureOrStartInputSchema, ExecutionRunStartInputSchema } from '../../actions/specs/executionRuns.js';
import { ExecutionRunStartAdmissionRequestSchema, executionRunKindForIntent } from './startRequest.js';
import { ReviewFindingSchema } from '../../reviews/ReviewFinding.js';
import { ReviewFollowUpInputSchema } from '../../reviews/reviewFollowUp.js';
import { ReviewFindingsV1Schema } from '../../messages/structured/reviewFindingsV1.js';
import { ReviewFindingsV2Schema } from '../../messages/structured/reviewFindingsV2.js';
import { ReviewFollowUpV1Schema } from '../../messages/structured/reviewFollowUpV1.js';
import { ExecutionRunStructuredRunRefSchema } from '../../messages/structured/executionRunStructuredRunRef.js';
import { PlanOutputV1Schema } from '../../messages/structured/planOutputV1.js';
import { DelegateOutputV1Schema } from '../../messages/structured/delegateOutputV1.js';
import { ParticipantMessageV1Schema } from '../../messages/structured/participantMessageV1.js';
import { KNOWN_CANONICAL_TOOL_NAMES_V2 } from '../../tools/v2/names.js';
import type { ExecutionRunAgentIntentInputV1 } from '../../index.js';
import { buildScmComparisonIdentity } from '../../scm/comparison.js';

describe('executionRuns protocol', () => {
  it('accepts named Voice task input without a caller prompt or Agent choice', () => {
    const request = {
      sessionId: 'session', intent: 'task', permissionMode: 'no_tools',
      retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response',
    };
    expect(ExecutionRunStartInputSchema.safeParse({ ...request,
      intentInput: { taskId: 'voice_cleanup', input: { transcript: 'check build' } },
    }).success).toBe(true);
    expect(ExecutionRunStartInputSchema.safeParse({ ...request,
      intentInput: { taskId: 'voice_cleanup', input: { transcript: 'check build', unfinalizedAudio: 'irrelevant' } },
    }).success).toBe(false);
    expect(ExecutionRunStartInputSchema.safeParse({ ...request, intentInput: { input: { transcript: 'check build' } } }).success).toBe(false);
  });

  it('routes a generic SCM task to the released scoped commit-message input', () => {
    const request = {
      sessionId: null, cwd: '/repo', backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
      permissionMode: 'no_tools', retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response',
    };
    const input = { instructions: 'Keep the title concise', scope: { kind: 'paths', include: ['changed.txt'] } };
    const generic = ExecutionRunStartInputSchema.parse({ ...request, intent: 'task', kind: executionRunKindForIntent('task'),
      intentInput: { taskId: 'scm_commit_message', input } });
    const released = ExecutionRunStartInputSchema.parse({ ...request, intent: 'scm_commit_message',
      kind: executionRunKindForIntent('scm_commit_message'), intentInput: input });
    expect(generic).toEqual(released);
    expect(generic.intentInput).toEqual(input);
  });

  it('accepts the Session Git task through both ensure-or-start readers without making a stored backend optional', () => {
    const sessionId = 'session';
    const start = {
      intent: 'task',
      permissionMode: 'read_only',
      retentionPolicy: 'ephemeral',
      runClass: 'bounded',
      ioMode: 'request_response',
      intentInput: { taskId: 'scm_commit_message', input: { scope: { kind: 'paths', include: ['changed.txt'] } } },
    };

    const { sessionId: _sessionId, ...actionStart } = ExecutionRunStartInputSchema.parse({ sessionId, ...start });
    const admitted = ExecutionRunStartAdmissionRequestSchema.parse(actionStart);
    expect(ExecutionRunStartRequestSchema.safeParse(admitted).success).toBe(false);
    const action = ExecutionRunEnsureOrStartInputSchema.parse({ sessionId, start: admitted });
    expect(ExecutionRunEnsureOrStartRequestSchema.parse({ start: action.start }).start).toEqual(admitted);
  });

  it.each([ExecutionRunStartInputSchema, ExecutionRunStartRequestSchema])(
    'rejects a discarded start prompt and requires meaningful delegate and plan instructions',
    schema => {
      const start = {
        intent: 'delegate', backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
        permissionMode: 'read_only', retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response',
      };
      const wireResult = schema.safeParse({ ...start, prompt: 'Check the changes.' });
      expect(wireResult.success ? 'prompt accepted' : wireResult.error.issues.map(issue => issue.path))
        .toContainEqual(['prompt']);
      for (const intent of ['delegate', 'plan']) {
        for (const instructions of [undefined, '  ']) {
          const result = schema.safeParse({ ...start, intent, instructions });
          expect(result.success ? 'empty instructions accepted' : result.error.issues.map(issue => issue.path))
            .toContainEqual(['instructions']);
        }
        expect(schema.safeParse({ ...start, intent, instructions: 'Check the changes.' })).toMatchObject({
          success: true, data: { instructions: 'Check the changes.' },
        });
      }
    },
  );

  it.each([ExecutionRunStartInputSchema, ExecutionRunStartRequestSchema])(
    'carries the exact model for a Session Run draft that sends its first turn through Pending',
    schema => {
      const modelSelection = { agentTargetKey: 'agent:happier.agent.codex/codex', providerConnectionId: null, modelId: 'gpt-6.1-luna' };
      const start = {
        sessionId: 'session-1', intent: 'delegate', backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
        permissionMode: 'read_only', retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'streaming',
        modelSelection,
      };
      const launchOrigin = { kind: 'session', sessionId: 'session-1', draftCorrelationId: 'draft-1' };
      expect(schema.safeParse({ ...start, launchOrigin })).toMatchObject({ success: true, data: { modelSelection } });
      for (const invalid of [
        start,
        { ...start, launchOrigin, sessionId: null },
        { ...start, launchOrigin, sessionId: 'other-session' },
        { ...start, launchOrigin, intent: 'plan' },
        { ...start, launchOrigin, instructions: ' ' },
        { ...start, launchOrigin, runClass: 'bounded' },
      ]) {
        const result = schema.safeParse(invalid);
        expect(result.success ? 'empty instructions accepted' : result.error.issues.map(issue => issue.path))
          .toContainEqual(['instructions']);
      }
    },
  );

  it('preserves an explicit native model reset instead of treating it as omitted child input', () => {
    expect(ExecutionRunStartRequestSchema.safeParse({
      intent: 'delegate', backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
      instructions: 'Use native CLI settings.', modelSelection: null,
      permissionMode: 'read_only', retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response',
    })).toMatchObject({ success: true, data: { modelSelection: null } });
  });

  it('bounds the host-resolved child selection and rejects credential-bearing summary fields', () => {
    const base = { runId: 'run-1', callId: 'call-1', sidechainId: 'side-1' };
    const resolvedSelection = {
      source: 'inherited',
      modelSelection: { agentTargetKey: 'agent:codex', providerConnectionId: 'connection-1', modelId: 'model-1' },
      connectedServices: { v: 2, bindingsByServiceId: {
        'happier.agent.codex/openai-codex': { source: 'connected', selection: 'group', groupId: 'pool-1' },
      } },
    };
    expect(ExecutionRunStartResponseSchema.parse({ ...base, resolvedSelection }).resolvedSelection).toEqual(resolvedSelection);
    const canonical = ExecutionRunStartResponseSchema.parse({ ...base, resolvedSelection }).resolvedSelection!;
    expect(projectExecutionRunResolvedSelection(Object.assign({}, canonical, { accessToken: 'secret' }))).toEqual(canonical);
    expect(projectExecutionRunResolvedSelection({})).toBeUndefined();
    expect(ExecutionRunStartResponseSchema.safeParse({ ...base, resolvedSelection: {
      ...resolvedSelection, accessToken: 'must-not-be-disclosed',
    } }).success).toBe(false);
    expect(ExecutionRunStartResponseSchema.safeParse({ ...base, resolvedSelection: {
      ...resolvedSelection, connectedServices: { v: 2, bindingsByServiceId: {
        'happier.agent.codex/openai-codex': { source: 'connected', selection: 'group', groupId: 'pool-1', accessToken: 'secret' },
      } },
    } }).success).toBe(false);
  });

  it('refuses a native reset competing with an explicit Team model source', () => {
    expect(ExecutionRunStartRequestSchema.safeParse({
      intent: 'delegate', backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
      instructions: 'Use native CLI settings.', modelSelection: null,
      teamCredentialModel: { kind: 'team_credential_provider_model', resourceId: 'team-resource', teamId: 'team-1',
        expectedResourceRevision: 1, deliveryMode: 'brokered', agentTargetKey: 'agent:happier.agent.codex/codex', modelId: 'team-model' },
      permissionMode: 'read_only', retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response',
    }).success).toBe(false);
  });

  it('round-trips admitted Voice greeting bytes in start and retained state while keeping the welcome input closed', () => {
    const base = { intent: 'voice_agent', backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
      permissionMode: 'read-only', retentionPolicy: 'ephemeral', runClass: 'long_lived', ioMode: 'streaming' };
    const retained = { ...base, runId: 'voice', callId: 'call', sidechainId: 'sidechain', status: 'running', startedAtMs: 1 };
    for (const [mode, text] of [['on_first_turn', ' \n '], ['immediate', '']] as const) {
      const voicePolicy = { assistantLanguage: 'en', welcome: { enabled: true, mode, text } };
      expect(ExecutionRunStartRequestSchema.parse({ ...base, intentInput: { voicePolicy } }).intentInput)
        .toEqual({ voicePolicy });
      expect(ExecutionRunPublicStateSchema.parse({ ...retained, voicePolicy }).voicePolicy).toEqual(voicePolicy);
      expect(ExecutionRunPublicStateSchema.safeParse({ ...retained, voicePolicy: {
        ...voicePolicy, welcome: { ...voicePolicy.welcome, unexpected: true },
      } }).success).toBe(false);
    }
    expect(ExecutionRunPublicStateSchema.parse(retained).voicePolicy).toBeUndefined();
    const oldPolicy = { assistantLanguage: null, welcome: { enabled: false, mode: 'immediate' } };
    expect(ExecutionRunPublicStateSchema.parse({ ...retained, voicePolicy: oldPolicy }).voicePolicy).toEqual(oldPolicy);
    expect(ExecutionRunPublicStateSchema.safeParse({ ...retained, voicePolicy: {
      ...oldPolicy, welcome: { ...oldPolicy.welcome, text: 1 },
    } }).success).toBe(false);
  });

  it('separates idle retained handles from bounded work and unobserved running turns', () => {
    expect(Protocol.isExecutionRunActive({ status: 'running', runClass: 'long_lived', turnInFlight: false })).toBe(false);
    expect(Protocol.isExecutionRunActive({ status: 'running', runClass: 'long_lived', turnInFlight: true })).toBe(true);
    expect(Protocol.isExecutionRunActive({ status: 'running', runClass: 'bounded', turnInFlight: false })).toBe(true);
    expect(Protocol.isExecutionRunActive({ status: 'running', runClass: 'long_lived' })).toBe(true);
    expect(Protocol.isExecutionRunActive({ status: 'running', turnInFlight: false })).toBe(true);
    expect(Protocol.isExecutionRunActive({ status: 'cancelled', runClass: 'long_lived', turnInFlight: true })).toBe(false);
  });

  it('publishes the Agent intent and deferred-input schemas through the package root', () => {
    const input = {
      input: { path: 'src/index.ts' },
      resultContract: { kind: 'text' },
    } satisfies ExecutionRunAgentIntentInputV1;

    expect(Protocol.ExecutionRunAgentIntentInputV1Schema).toBe(ExecutionRunAgentIntentInputV1Schema);
    expect(Protocol.ExecutionRunAgentIntentInputV1Schema.parse(input)).toEqual(input);
    expect(Protocol.ExecutionRunInitialInputV1Schema.parse({ kind: 'deferred_session_pending' }))
      .toEqual({ kind: 'deferred_session_pending' });
  });

  it('owns the exact per-turn text, JSON, and decision result contract', () => {
    expect(ExecutionRunResultContractV1Schema.parse({ kind: 'text' })).toEqual({ kind: 'text' });
    expect(ExecutionRunResultContractV1Schema.parse({
      kind: 'json',
      schema: { type: 'object', properties: { ok: { type: 'boolean' } } },
    })).toMatchObject({ kind: 'json' });
    expect(ExecutionRunResultContractV1Schema.parse({
      kind: 'decision',
      decisions: ['continue', 'stop'],
    })).toEqual({ kind: 'decision', decisions: ['continue', 'stop'] });
    expect(ExecutionRunResultContractV1Schema.safeParse({
      kind: 'decision',
      decisions: ['continue', 'continue'],
    }).success).toBe(false);
  });

  it('interprets raw and typed results through the public Protocol codec', () => {
    const contract = { kind: 'json' as const, schema: { type: 'string' as const } };
    expect(Protocol.decodeExecutionRunResultObservation({ encoding: 'raw_text', value: '"value"' }, contract))
      .toEqual({ ok: true, value: 'value' });
    expect(Protocol.decodeExecutionRunResultObservation({ encoding: 'typed', value: 'value' }, contract))
      .toEqual({ ok: true, value: 'value' });
    expect(Protocol.decodeExecutionRunResultObservation({ encoding: 'typed', value: 7 }, contract))
      .toMatchObject({ ok: false, reason: 'schema_mismatch', issues: [{ pointer: '' }] });
  });

  it('carries exact input identity and result contract on the native send seam', () => {
    expect(ExecutionRunSendRequestSchema.parse({
      runId: 'run_1',
      message: 'Continue.',
      localInputId: 'input_2',
      resultContract: { kind: 'text' },
      structuredInput: {
        v: 1,
        mentions: [{ kind: 'happier.file', ref: 'file:src/index.ts', token: '@src/index.ts', label: 'index.ts' }],
      },
    })).toMatchObject({
      localInputId: 'input_2',
      resultContract: { kind: 'text' },
      structuredInput: { v: 1, mentions: [{ kind: 'happier.file', ref: 'file:src/index.ts', token: '@src/index.ts', label: 'index.ts' }] },
    });
    expect(ExecutionRunSendRequestSchema.safeParse({
      runId: 'run_1',
      message: 'Continue.',
      localInputId: ' ',
    }).success).toBe(false);
  });

  it('projects the selected result on the exact settled input turn', () => {
    expect(ExecutionRunInputTurnV1Schema.parse({
      turnId: 'turn_1',
      inputIds: ['input_1'],
      state: 'completed',
      result: { kind: 'json', value: { ok: true } },
    })).toMatchObject({
      inputIds: ['input_1'],
      result: { kind: 'json', value: { ok: true } },
    });
  });

  it('accepts an exact input identity for event-driven get observation', () => {
    expect(ExecutionRunGetRequestSchema.parse({
      runId: 'run_1',
      includeStructured: false,
      waitForInputId: 'input_1',
    })).toEqual({
      runId: 'run_1',
      includeStructured: false,
      waitForInputId: 'input_1',
    });
    expect(ExecutionRunGetRequestSchema.safeParse({
      runId: 'run_1',
      waitForInputId: ' ',
    }).success).toBe(false);
  });

  it('accepts the general Agent intent with the shared optional strict result contract', () => {
    expect(ExecutionRunStartRequestSchema.parse({
      intent: 'agent',
      backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
      instructions: 'Implement the change.',
      cwd: '/workspace/repo',
      capabilitySelection: { mcp: {
        v: 1,
        managedServersEnabled: false,
        forceIncludeServerIds: ['repo-tools'],
        forceExcludeServerIds: [],
      } },
      localInputId: 'workflow-input-1',
      resultContract: { kind: 'text' },
      intentInput: {
        input: { path: 'src/index.ts' },
      },
      structuredInput: {
        v: 1,
        mentions: [{ kind: 'happier.file', ref: 'file:src/index.ts', token: '@src/index.ts', label: 'index.ts' }],
      },
      permissionMode: 'workspace_write',
      retentionPolicy: 'resumable',
      runClass: 'long_lived',
      ioMode: 'streaming',
    })).toMatchObject({
      intent: 'agent',
      capabilitySelection: { mcp: { v: 1, forceIncludeServerIds: ['repo-tools'] } },
    });

    expect(ExecutionRunStartRequestSchema.safeParse({
      intent: 'agent',
      backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
      instructions: 'Implement the change.',
      intentInput: { resultSchema: { type: 'unsupported-schema-kind' } },
      permissionMode: 'workspace_write',
      retentionPolicy: 'resumable',
      runClass: 'long_lived',
      ioMode: 'streaming',
    }).success).toBe(false);

    expect(ExecutionRunStartRequestSchema.parse({
      intent: 'agent',
      backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
      instructions: 'Run without Connected Accounts.',
      connectedServices: null,
      permissionMode: 'workspace_write',
      retentionPolicy: 'resumable',
      runClass: 'long_lived',
      ioMode: 'request_response',
    })).toMatchObject({ connectedServices: null });
  });

  it('admits only the explicit attached Session-Pending arm without Agent instructions', () => {
    const deferred = {
      intent: 'agent',
      backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
      initialInput: { kind: 'deferred_session_pending' },
      permissionMode: 'workspace_write',
      retentionPolicy: 'resumable',
      runClass: 'long_lived',
      ioMode: 'request_response',
    } as const;

    expect(ExecutionRunStartRequestSchema.parse(deferred)).toMatchObject({
      intent: 'agent',
      initialInput: { kind: 'deferred_session_pending' },
      retentionPolicy: 'resumable',
      runClass: 'long_lived',
    });
    expect(ExecutionRunStartRequestSchema.safeParse({
      ...deferred,
      instructions: 'must enter through Session Pending',
    }).success).toBe(false);
    expect(ExecutionRunStartRequestSchema.safeParse({
      ...deferred,
      localInputId: 'workflow-input-1',
    }).success).toBe(false);
    expect(ExecutionRunStartRequestSchema.safeParse({
      ...deferred,
      structuredInput: { v: 1, values: { topic: 'embedded' } },
    }).success).toBe(false);
    expect(ExecutionRunStartRequestSchema.safeParse({
      ...deferred,
      intentInput: { input: { topic: 'embedded' } },
    }).success).toBe(false);
    expect(ExecutionRunStartRequestSchema.safeParse({
      ...deferred,
      intent: 'task',
    }).success).toBe(false);
    expect(ExecutionRunStartRequestSchema.safeParse({
      ...deferred,
      runClass: 'bounded',
    }).success).toBe(false);

    const missingArm = { ...deferred } as Record<string, unknown>;
    delete missingArm.initialInput;
    expect(ExecutionRunStartRequestSchema.safeParse(missingArm).success).toBe(false);
  });

  it('admits a deferred retained SCM narrator with saved comparison configuration and no initial turn', () => {
    const comparisonId = buildScmComparisonIdentity({ source: { kind: 'workingTree' }, repositoryRootPath: '/repo' });
    const narrator = {
      intent: 'scm_diff_summary', kind: 'scm_diff_summary.v1',
      backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
      initialInput: { kind: 'deferred_session_pending' },
      intentInput: { cwd: '/repo', source: { kind: 'workingTree' }, comparisonId, outputs: ['walkthrough'] },
      permissionMode: 'read_only', retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'streaming',
    } as const;
    expect(ExecutionRunStartRequestSchema.safeParse(narrator).success).toBe(true);
    for (const patch of [{ instructions: 'too early' }, { localInputId: 'embedded' }, { runClass: 'bounded' }, { retentionPolicy: 'ephemeral' }]) {
      expect(ExecutionRunStartRequestSchema.safeParse({ ...narrator, ...patch }).success).toBe(false);
    }
  });

  it('carries only strict Saved Secret references on one execution-run launch', () => {
    expect(ExecutionRunStartRequestSchema.parse({
      intent: 'agent',
      backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
      instructions: 'Use the selected credential.',
      permissionMode: 'workspace_write',
      retentionPolicy: 'resumable',
      runClass: 'bounded',
      ioMode: 'request_response',
      secretReferenceOverlay: {
        v: 1,
        bindings: {
          API_KEY: {
            ref: 'happier:shared-secret:v1:resource_1',
            revision: 3,
          },
        },
      },
    }).secretReferenceOverlay).toEqual({
      v: 1,
      bindings: {
        API_KEY: {
          ref: 'happier:shared-secret:v1:resource_1',
          revision: 3,
        },
      },
    });
    expect(ExecutionRunStartRequestSchema.safeParse({
      intent: 'agent',
      backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
      instructions: 'Do not admit plaintext.',
      permissionMode: 'workspace_write',
      retentionPolicy: 'resumable',
      runClass: 'bounded',
      ioMode: 'request_response',
      secretReferenceOverlay: {
        v: 1,
        bindings: { API_KEY: { value: 'plaintext-is-not-a-reference' } },
      },
    }).success).toBe(false);
    expect(ExecutionRunStartRequestSchema.safeParse({
      intent: 'agent',
      backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
      instructions: 'Do not admit a currentness-free shared reference.',
      permissionMode: 'workspace_write',
      retentionPolicy: 'resumable',
      runClass: 'bounded',
      ioMode: 'request_response',
      secretReferenceOverlay: {
        v: 1,
        bindings: { API_KEY: { ref: 'happier:shared-secret:v1:resource_1' } },
      },
    }).success).toBe(false);
  });
  it('requires the exact retained Run occurrence and current turn for turn cancellation', () => {
    expect(ExecutionRunCancelTurnRequestSchema.parse({
      runId: 'run_1',
      occurrenceId: 'occurrence_1',
      turnId: 'turn_1',
    })).toEqual({ runId: 'run_1', occurrenceId: 'occurrence_1', turnId: 'turn_1' });
    expect(ExecutionRunCancelTurnRequestSchema.safeParse({ runId: 'run_1', turnId: 'turn_1' }).success).toBe(false);
    expect(ExecutionRunCancelTurnResponseSchema.parse({
      ok: true,
      status: 'requested',
      runId: 'run_1',
      occurrenceId: 'occurrence_1',
      turnId: 'turn_1',
    })).toMatchObject({ ok: true, status: 'requested' });
  });

  it('accepts only the strict execution-run start certainty detail', () => {
    expect(ExecutionRunStartFailureDetailsV1Schema.parse({
      executionRunStart: { v: 1, runCreation: 'noRunCreated' },
    })).toEqual({ executionRunStart: { v: 1, runCreation: 'noRunCreated' } });
    expect(ExecutionRunStartFailureDetailsV1Schema.parse({
      executionRunStart: { v: 1, runCreation: 'outcomeUnknown' },
    })).toEqual({ executionRunStart: { v: 1, runCreation: 'outcomeUnknown' } });

    expect(ExecutionRunStartFailureDetailsV1Schema.safeParse({
      executionRunStart: { v: 1, runCreation: 'noRunCreated' },
      featureId: 'execution.runs',
    }).success).toBe(false);
    expect(ExecutionRunStartFailureDetailsV1Schema.safeParse({
      executionRunStart: { v: 1, runCreation: 'noRunCreated', retryable: true },
    }).success).toBe(false);
    expect(ExecutionRunStartFailureDetailsV1Schema.safeParse({
      executionRunStart: { v: 2, runCreation: 'noRunCreated' },
    }).success).toBe(false);

    expect(withExecutionRunStartFailureDetails({
      featureId: 'execution.runs',
      retryable: true,
      executionRunStart: { v: 1, runCreation: 'noRunCreated' },
    }, 'outcomeUnknown')).toEqual({
      executionRunStart: { v: 1, runCreation: 'outcomeUnknown' },
    });
    expect(withExecutionRunStartFailureDetails({
      updateRequired: {
        kind: 'update_required',
        operation: 'execution.run.start',
        component: 'daemon',
        reason: 'execution_run_secret_reference_overlay_update_required',
      },
    }, 'noRunCreated')).toEqual({
      executionRunStart: { v: 1, runCreation: 'noRunCreated' },
      updateRequired: {
        kind: 'update_required',
        operation: 'execution.run.start',
        component: 'daemon',
        reason: 'execution_run_secret_reference_overlay_update_required',
      },
    });
    // The Home named why this Machine can't take work, so nothing was dispatched there.
    const machineAvailability = { reason: 'machine_offline', requiredFact: 'machine_online', remedy: 'reconnect_machine' };
    expect(readExecutionRunStartRunCreation(machineAvailability)).toBe('noRunCreated');
    const unavailable = withExecutionRunStartFailureDetails(machineAvailability, 'noRunCreated');
    expect(ExecutionRunStartFailureDetailsV1Schema.parse(unavailable)).toEqual({
      executionRunStart: { v: 1, runCreation: 'noRunCreated' }, machineAvailability });
    expect(withExecutionRunStartFailureDetails(unavailable, 'noRunCreated')).toEqual(unavailable);
    expect(readExecutionRunStartRunCreation({
      executionRunStart: { v: 1, runCreation: 'noRunCreated' },
      featureId: 'execution.runs',
    })).toBe('noRunCreated');
    expect(readExecutionRunStartRunCreation({
      executionRunStart: { v: 1, runCreation: 'noRunCreated', retryable: true },
      featureId: 'execution.runs',
    })).toBe('outcomeUnknown');
  });

  it('preserves content-free input repair issues alongside Run start certainty', () => {
    const rawDetails = { issues: [{ code: 'invalid_value', path: ['retentionPolicy'],
      acceptedValues: ['ephemeral', 'resumable'], message: 'private rejected value', input: 'private rejected value' }],
      privateDiagnostic: 'private rejected value' };
    const details = withExecutionRunStartFailureDetails(rawDetails, 'noRunCreated');
    const expected = {
      executionRunStart: { v: 1, runCreation: 'noRunCreated' },
      issues: [{ code: 'invalid_value', path: ['retentionPolicy'], acceptedValues: ['ephemeral', 'resumable'] }],
    };
    expect(details).toEqual(expected);
    expect(ExecutionRunStartFailureDetailsV1Schema.parse({ executionRunStart: expected.executionRunStart,
      issues: rawDetails.issues })).toEqual(expected);
    expect(withExecutionRunStartFailureDetails(details, 'outcomeUnknown')).toEqual({ ...details,
      executionRunStart: { v: 1, runCreation: 'outcomeUnknown' } });
    expect(withExecutionRunStartFailureDetails({ issues: [{ message: 'private rejected value' }] }, 'noRunCreated'))
      .toEqual({ executionRunStart: { v: 1, runCreation: 'noRunCreated' } });
  });

  it('preserves validated Provider refusal details without retaining private diagnostics', () => {
    const providerError = { v: 1, code: 'provider_model_config_option_unsupported', retryable: false,
      action: 'choose_model' };
    const details = withExecutionRunStartFailureDetails({ providerError, privateDiagnostic: 'private' }, 'noRunCreated');
    expect(details).toEqual({ executionRunStart: { v: 1, runCreation: 'noRunCreated' }, providerError });
    expect(ExecutionRunStartFailureDetailsV1Schema.parse(details)).toEqual(details);
    expect(withExecutionRunStartFailureDetails({ providerError: { ...providerError, retryable: true } }, 'noRunCreated'))
      .toEqual({ executionRunStart: { v: 1, runCreation: 'noRunCreated' } });
  });

  it('preserves a closed Start exception class through failure projection without accepting private names', () => {
    const details = { executionRunStart: { v: 1, runCreation: 'noRunCreated', errorClass: 'TypeError' } };
    expect(ExecutionRunStartFailureDetailsV1Schema.parse(details)).toEqual(details);
    expect(withExecutionRunStartFailureDetails(details, 'outcomeUnknown')).toEqual({
      executionRunStart: { v: 1, runCreation: 'outcomeUnknown', errorClass: 'TypeError' },
    });
    expect(readExecutionRunStartRunCreation(details)).toBe('noRunCreated');
    const privateDetails = { executionRunStart: { v: 1, runCreation: 'noRunCreated', errorClass: 'Private rejected content' } };
    expect(ExecutionRunStartFailureDetailsV1Schema.safeParse(privateDetails).success).toBe(false);
    expect(withExecutionRunStartFailureDetails(privateDetails, 'noRunCreated')).toEqual({
      executionRunStart: { v: 1, runCreation: 'noRunCreated' },
    });
  });

  it('preserves content-free preflight cause and phase through Start classification', () => {
    const executionRunPreflight = { phase: 'capabilities.describe', cause: { code: 'not_authenticated' } };
    const details = withExecutionRunStartFailureDetails({ executionRunPreflight }, 'noRunCreated');
    expect(details).toEqual({ executionRunStart: { v: 1, runCreation: 'noRunCreated' }, executionRunPreflight });
    expect(ExecutionRunStartFailureDetailsV1Schema.parse(details)).toEqual(details);
    expect(withExecutionRunStartFailureDetails(details, 'outcomeUnknown')).toEqual({ ...details,
      executionRunStart: { v: 1, runCreation: 'outcomeUnknown' } });
    for (const unsafe of [
      { phase: 'private phase', cause: { code: 'not_authenticated' } },
      { phase: 'capabilities.describe', cause: { code: 'private receiver content' } },
      { phase: 'capabilities.describe', cause: { code: 'not_authenticated', message: 'private receiver content' } },
      { ...executionRunPreflight, request: 'private instructions' },
    ]) {
      expect(ExecutionRunStartFailureDetailsV1Schema.safeParse({ ...details, executionRunPreflight: unsafe }).success).toBe(false);
      expect(withExecutionRunStartFailureDetails({ executionRunPreflight: unsafe }, 'noRunCreated'))
        .toEqual({ executionRunStart: { v: 1, runCreation: 'noRunCreated' } });
    }
  });

  it('carries the target refusal reason across repeated Start failure projection', () => {
    const details = {
      executionRunStart: { v: 1, runCreation: 'noRunCreated' },
      reason: 'local_session_rpc_unavailable',
    };
    expect(withExecutionRunStartFailureDetails(details, 'noRunCreated')).toEqual(details);
    expect(ExecutionRunStartFailureDetailsV1Schema.parse(details)).toEqual(details);
    expect(readExecutionRunStartRunCreation(details)).toBe('noRunCreated');
  });

  it('preserves a closed, content-free role admission refusal through start projection', () => {
    const details = { executionRunStart: { v: 1, runCreation: 'noRunCreated',
      refusal: { code: 'role_overrides_unavailable', phase: 'agent_start_context' } } };
    expect(withExecutionRunStartFailureDetails(details, 'noRunCreated')).toEqual(details);
    expect(ExecutionRunStartFailureDetailsV1Schema.parse(details)).toEqual(details);
    expect(readExecutionRunStartRunCreation(details)).toBe('noRunCreated');
    for (const refusal of [
      { code: 'private role content', phase: 'agent_start_context' },
      { code: 'role_overrides_unavailable', phase: 'private phase content' },
      { code: 'role_overrides_unavailable', phase: 'agent_start_context', instructions: 'private role content' },
    ]) {
      const unsafe = { executionRunStart: { ...details.executionRunStart, refusal } };
      expect(ExecutionRunStartFailureDetailsV1Schema.safeParse(unsafe).success).toBe(false);
      expect(withExecutionRunStartFailureDetails(unsafe, 'noRunCreated')).toEqual({
        executionRunStart: { v: 1, runCreation: 'noRunCreated' },
      });
    }
  });

  it('exposes one strict detached start request projection for durable callers', () => {
    const request = {
      intent: 'task',
      backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
      permissionMode: 'read_only',
      retentionPolicy: 'ephemeral',
      runClass: 'bounded',
      ioMode: 'request_response',
    } as const;

    expect(ExecutionRunDetachedStartRequestV1Schema.safeParse(request).success).toBe(true);
    expect(ExecutionRunDetachedStartRequestV1Schema.safeParse({
      ...request,
      instructions: 'Prompt text belongs to the materializer.',
    }).success).toBe(false);
    expect(ExecutionRunDetachedStartRequestV1Schema.safeParse({
      ...request,
      retryable: true,
    }).success).toBe(false);
    expect(EXECUTION_RUN_DETACHED_START_PROMPT_FIELDS_V1).toEqual([
      'instructions',
      'intentInput',
      'initialContext',
      'initialContextMode',
      'bootstrapMode',
      'replay',
    ]);
  });

  it('carries one exact Team credential model selection for attached and detached starts', () => {
    const base = {
      intent: 'task',
      backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
      permissionMode: 'read_only',
      retentionPolicy: 'ephemeral',
      runClass: 'bounded',
      ioMode: 'request_response',
    } as const;
    const teamCredentialModel = {
      kind: 'team_credential_provider_model',
      resourceId: 'resource-1',
      teamId: 'team-1',
      expectedResourceRevision: 7,
      deliveryMode: 'brokered',
      agentTargetKey: 'agent:happier.agent.codex/codex',
      modelId: 'gpt-5.6',
    } as const;

    expect(ExecutionRunStartRequestSchema.parse({
      ...base,
      instructions: 'Use the reviewed Team model.',
      modelId: teamCredentialModel.modelId,
      teamCredentialModel,
    }).teamCredentialModel).toEqual(teamCredentialModel);
    expect(ExecutionRunDetachedStartRequestV1Schema.parse({
      ...base,
      modelId: teamCredentialModel.modelId,
      teamCredentialModel,
    }).teamCredentialModel).toEqual(teamCredentialModel);
    expect(ExecutionRunStartRequestSchema.safeParse({
      ...base,
      instructions: 'Reject a different Agent target.',
      teamCredentialModel: { ...teamCredentialModel, agentTargetKey: 'agent:happier.agent.claude/claude' },
    }).success).toBe(false);
    expect(ExecutionRunStartRequestSchema.safeParse({
      ...base,
      instructions: 'Reject ambiguous Provider owners.',
      teamCredentialModel,
      modelSelection: {
        agentTargetKey: 'agent:happier.agent.codex/codex',
        providerConnectionId: 'connection-1',
        modelId: teamCredentialModel.modelId,
      },
    }).success).toBe(false);
    expect(ExecutionRunStartRequestSchema.safeParse({
      ...base,
      intent: 'voice_agent',
      instructions: 'Voice uses the shared Team launch owner for both roles.',
      chatModelId: teamCredentialModel.modelId,
      commitModelId: teamCredentialModel.modelId,
      teamCredentialModel,
      intentInput: { commitTeamCredentialModel: teamCredentialModel },
    }).success).toBe(true);
    expect(ExecutionRunStartRequestSchema.safeParse({
      ...base, intent: 'voice_agent', chatModelId: teamCredentialModel.modelId,
      commitModelId: 'different-model', teamCredentialModel,
      intentInput: { commitTeamCredentialModel: teamCredentialModel },
    }).success).toBe(false);
  });

  it('accepts the remote-dev predecessor user-transcript commit wire vector', () => {
    // Prospective predecessor provenance:
    // ../remote-dev@0649e4de85aacf08476063fef1990f418ce8e80b
    // packages/protocol/src/executionRuns.ts
    expect(ExecutionRunUserTranscriptCommitRequestSchema.parse({
      runId: 'run_predecessor',
      message: 'Provider-facing text',
      displayMessage: 'User-visible text',
      localId: 'predecessor-local-id',
    })).toMatchObject({
      runId: 'run_predecessor',
      message: 'Provider-facing text',
      displayMessage: 'User-visible text',
      localId: 'predecessor-local-id',
    });
  });

  it('rejects the undeployed text/displayText draft and mixed transcript vocabularies', () => {
    expect(ExecutionRunUserTranscriptCommitRequestSchema.safeParse({
      runId: 'run_current_dev',
      text: 'Provider-facing text',
      displayText: 'User-visible text',
      localId: 'current-dev-local-id',
    }).success).toBe(false);

    expect(ExecutionRunUserTranscriptCommitRequestSchema.safeParse({
      runId: 'run_mixed',
      message: 'Predecessor text',
      displayMessage: 'Predecessor display',
      text: 'Current-dev text',
      displayText: 'Current-dev display',
      localId: 'mixed-local-id',
    }).success).toBe(false);
  });

  it('parses supported intents', () => {
    expect(ExecutionRunIntentSchema.parse('review')).toBe('review');
    expect(ExecutionRunIntentSchema.parse('task')).toBe('task');
    expect(ExecutionRunIntentSchema.parse('voice_agent')).toBe('voice_agent');
    expect(ExecutionRunIntentSchema.parse('memory_hints')).toBe('memory_hints');
    expect(ExecutionRunIntentSchema.parse('scm_commit_message')).toBe('scm_commit_message');
  });

  it('accepts privacy-bounded launch provenance', () => {
    const request = {
      intent: 'review',
      backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
      permissionMode: 'read_only',
      retentionPolicy: 'ephemeral',
      runClass: 'bounded',
      ioMode: 'request_response',
      launchOrigin: { kind: 'session', sessionId: 'session_initiator' },
    } as const;

    expect(ExecutionRunStartRequestSchema.parse(request)).toMatchObject({
      launchOrigin: { kind: 'session', sessionId: 'session_initiator' },
    });
    expect(ExecutionRunStartRequestSchema.safeParse({
      ...request,
      launchOrigin: { kind: 'session', sessionId: 'session_initiator', secret: 'no' },
    }).success).toBe(false);

    const discussionOrigin = {
      kind: 'discussion',
      serverId: 'home_1',
      discussionId: 'discussion_1',
      messageIds: ['message_1', 'message_2'],
      draftCorrelationId: 'draft_1',
    } as const;
    expect(ExecutionRunStartRequestSchema.parse({
      ...request,
      launchOrigin: discussionOrigin,
    }).launchOrigin).toEqual(discussionOrigin);
    expect(ExecutionRunStartRequestSchema.safeParse({
      ...request,
      launchOrigin: { ...discussionOrigin, authority: 'present_user' },
    }).success).toBe(false);
  });

  it('admits the bounded generic task contract with strict JSON input and result schema', () => {
    const valid = {
      intent: 'task',
      backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
      instructions: 'Summarize the changed files.',
      intentInput: {
        input: { changedPaths: ['src/a.ts'] },
        resultSchema: {
          type: 'object',
          properties: { summary: { type: 'string' } },
          required: ['summary'],
        },
      },
      permissionMode: 'read_only',
      retentionPolicy: 'ephemeral',
      runClass: 'bounded',
      ioMode: 'request_response',
    } as const;

    expect(ExecutionRunStartRequestSchema.safeParse(valid).success).toBe(true);
    expect(ExecutionRunStartRequestSchema.safeParse({ ...valid, permissionMode: 'workspace_write' }).success).toBe(true);
    expect(ExecutionRunStartRequestSchema.safeParse({
      ...valid,
      instructions: 'x'.repeat(200_001),
    }).success).toBe(false);
  });

  it('validates public state shape', () => {
    const now = Date.now();
    const parsed = ExecutionRunPublicStateSchema.parse({
      runId: 'run_1',
      callId: 'subagent_run_1',
      sidechainId: 'subagent_run_1',
      intent: 'review',
      backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
      launchOrigin: { kind: 'external', source: 'action' },
      permissionMode: 'read_only',
      retentionPolicy: 'ephemeral',
      runClass: 'bounded',
      ioMode: 'request_response',
      status: 'succeeded',
      turnInFlight: true,
      startedAtMs: now,
      finishedAtMs: now + 1,
      transcript: { persistenceMode: 'persistent', epoch: 2 },
      futurePublicStateFlag: 'state-extra',
    });
    expect(parsed.launchOrigin).toEqual({ kind: 'external', source: 'action' });
    expect(parsed.intent).toBe('review');
    expect((parsed as any).turnInFlight).toBe(true);
    expect((parsed as any).transcript).toMatchObject({ persistenceMode: 'persistent', epoch: 2 });
    expect((parsed as any).futurePublicStateFlag).toBe('state-extra');

    expect(ExecutionRunPublicStateSchema.parse({
      ...parsed,
      launchOrigin: {
        kind: 'discussion',
        serverId: 'home_1',
        discussionId: 'discussion_1',
        messageIds: ['message_1'],
        draftCorrelationId: 'draft_1',
      },
    }).launchOrigin).toEqual({
      kind: 'discussion',
      serverId: 'home_1',
      discussionId: 'discussion_1',
      messageIds: ['message_1'],
      draftCorrelationId: 'draft_1',
    });

    expect(() => ExecutionRunPublicStateSchema.parse({
      runId: 'run_1',
      callId: 'subagent_run_1',
      sidechainId: 'subagent_run_1',
      intent: 'review',
      backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
      status: 'succeeded',
      startedAtMs: now,
    })).toThrow();
  });

  it('projects only privacy-bounded requested launch configuration', () => {
    const requestedConfiguration = {
      modelId: 'meta/muse-spark-1.3-contributor',
      reasoningEffort: 'xhigh',
      apiToken: 'must-not-survive',
    };
    const base = {
      runId: 'run_1',
      callId: 'subagent_run_1',
      sidechainId: 'subagent_run_1',
    };

    expect(ExecutionRunStartResponseSchema.parse({
      ...base,
      requestedConfiguration,
    }).requestedConfiguration).toEqual({
      modelId: 'meta/muse-spark-1.3-contributor',
      reasoningEffort: 'xhigh',
    });
    expect(ExecutionRunPublicStateSchema.parse({
      ...base,
      intent: 'delegate',
      backendTarget: { kind: 'builtInAgent', agentId: 'pi' },
      permissionMode: 'safe-yolo',
      retentionPolicy: 'ephemeral',
      runClass: 'bounded',
      ioMode: 'request_response',
      status: 'running',
      startedAtMs: 1,
      requestedConfiguration,
    }).requestedConfiguration).toEqual({
      modelId: 'meta/muse-spark-1.3-contributor',
      reasoningEffort: 'xhigh',
    });
  });

  it('preserves additive fields on execution run list requests', () => {
    const parsed = ExecutionRunListRequestSchema.parse({
      backendId: 'claude',
      status: 'running',
      limit: 5,
      futureListFlag: 'keep-me',
    });

    expect(parsed).toMatchObject({
      backendId: 'claude',
      status: 'running',
      limit: 5,
    });
    expect((parsed as any).futureListFlag).toBe('keep-me');
  });

  it('accepts canonical V2 backendTarget inputs on execution run list requests', () => {
    const parsed = ExecutionRunListRequestSchema.parse({
      backendTarget: {
        kind: 'backend',
        backendId: 'review-bot',
        configuredBackendId: 'review-bot',
        sourceKind: 'configured',
      },
      status: 'running',
      limit: 5,
    });

    expect(parsed).toMatchObject({
      backendTarget: {
        kind: 'backend',
        backendId: 'review-bot',
        configuredBackendId: 'review-bot',
        sourceKind: 'configured',
      },
      status: 'running',
      limit: 5,
    });
  });

  it('preserves additive fields on execution run action requests', () => {
    const parsed = ExecutionRunActionRequestSchema.parse({
      runId: 'run_1',
      actionId: 'session.message.send',
      input: { message: 'Continue.' },
      futureActionFlag: 'keep-me',
    });

    expect(parsed).toMatchObject({
      runId: 'run_1',
      actionId: 'session.message.send',
      input: { message: 'Continue.' },
    });
    expect((parsed as any).futureActionFlag).toBe('keep-me');
  });

  it('validates start request', () => {
    const parsed = ExecutionRunStartRequestSchema.parse({
      intent: 'review',
      backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
      instructions: 'Review.',
      permissionMode: 'read_only',
      retentionPolicy: 'ephemeral',
      runClass: 'bounded',
      ioMode: 'request_response',
      futureRunFlag: 'run-extra',
    });
    expect(parsed.intent).toBe('review');
    expect((parsed as any).futureRunFlag).toBe('run-extra');
  });

  it('preserves the canonical contributed-Agent target on start requests', () => {
    const backendTarget = {
      kind: 'agent',
      identity: {
        pluginId: 'acme.review-plugin',
        localId: 'review-agent',
      },
    } as const;
    const parsed = ExecutionRunStartRequestSchema.parse({
      intent: 'review',
      backendTarget,
      instructions: 'Review.',
      permissionMode: 'read_only',
      retentionPolicy: 'ephemeral',
      runClass: 'bounded',
      ioMode: 'request_response',
    });

    expect(parsed.backendTarget).toEqual(backendTarget);
  });

  it('carries an exact Provider-bound model selection and rejects target or model split-brains', () => {
    const request = {
      intent: 'delegate',
      backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
      instructions: 'Run with the selected Provider model.',
      permissionMode: 'default',
      retentionPolicy: 'resumable',
      runClass: 'long_lived',
      ioMode: 'streaming',
      modelId: 'gpt-5.1-codex',
      modelSelection: {
        agentTargetKey: 'agent:happier.agent.codex/codex',
        providerConnectionId: 'pc_openai',
        modelId: 'gpt-5.1-codex',
      },
    } as const;

    expect(ExecutionRunStartRequestSchema.parse(request).modelSelection).toEqual(
      request.modelSelection,
    );
    expect(ExecutionRunStartRequestSchema.safeParse({
      ...request,
      modelSelection: {
        ...request.modelSelection,
        agentTargetKey: 'agent:happier.agent.claude/claude',
      },
    }).success).toBe(false);
    expect(ExecutionRunStartRequestSchema.safeParse({
      ...request,
      modelId: 'different-model',
    }).success).toBe(false);
  });

  it('carries only an exact attached-Session Team binding consent witness', () => {
    const request = {
      intent: 'delegate',
      backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
      instructions: 'Run with the selected Team model.',
      permissionMode: 'default',
      retentionPolicy: 'resumable',
      runClass: 'long_lived',
      ioMode: 'streaming',
      modelId: 'team-model',
      teamCredentialModel: {
        kind: 'team_credential_provider_model',
        resourceId: 'resource-1',
        teamId: 'team-1',
        expectedResourceRevision: 7,
        deliveryMode: 'brokered',
        agentTargetKey: 'agent:happier.agent.codex/codex',
        modelId: 'team-model',
      },
      teamCredentialSessionBindingConsent: {
        v: 1,
        sessionId: 'session-1',
        teamId: 'team-1',
        resourceId: 'resource-1',
        expectedResourceRevision: 7,
      },
    } as const;

    expect(ExecutionRunStartRequestSchema.parse(request).teamCredentialSessionBindingConsent)
      .toEqual(request.teamCredentialSessionBindingConsent);
    expect(ExecutionRunStartRequestSchema.safeParse({
      ...request,
      teamCredentialSessionBindingConsent: {
        ...request.teamCredentialSessionBindingConsent,
        expectedResourceRevision: 6,
      },
    }).success).toBe(false);
    expect(ExecutionRunStartRequestSchema.safeParse({
      ...request,
      teamCredentialSessionBindingConsent: {
        ...request.teamCredentialSessionBindingConsent,
        extra: true,
      },
    }).success).toBe(false);
    const { instructions: _instructions, ...detachedRequest } = request;
    expect(ExecutionRunDetachedStartRequestV1Schema.safeParse({
      ...detachedRequest,
      intent: 'task',
      permissionMode: 'read_only',
      retentionPolicy: 'ephemeral',
      runClass: 'bounded',
      ioMode: 'request_response',
    }).success).toBe(false);
  });

  it('rejects Agent-session startup instructions on execution runs', () => {
    expect(ExecutionRunStartRequestSchema.safeParse({
      intent: 'review',
      backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
      instructions: 'Review.',
      permissionMode: 'read_only',
      retentionPolicy: 'ephemeral',
      runClass: 'bounded',
      ioMode: 'request_response',
      agentSessionStartupInstructionsV1: {
        v: 1,
        id: 'happier.global_voice_agent',
        revision: 1,
        instructions: 'Hidden system-session startup text.',
      },
    }).success).toBe(false);
  });

  it('accepts a typed optional connectedServices selection on start requests and rejects malformed selections', () => {
    const parsed = ExecutionRunStartRequestSchema.parse({
      intent: 'delegate',
      backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
      instructions: 'Run with connected services.',
      permissionMode: 'default',
      retentionPolicy: 'resumable',
      runClass: 'long_lived',
      ioMode: 'streaming',
      connectedServices: {
        v: 1,
        bindingsByServiceId: {
          'happier.agent.codex/openai-codex': { source: 'connected', selection: 'profile', profileId: 'profile_1' },
          'happier.agent.claude/claude-subscription': { source: 'connected', selection: 'group', groupId: 'group_1' },
        },
      },
    });
    expect(parsed.connectedServices?.bindingsByServiceId['happier.agent.codex/openai-codex']).toEqual({
      source: 'connected',
      selection: 'profile',
      profileId: 'profile_1',
    });
    expect(parsed.connectedServices?.bindingsByServiceId['happier.agent.claude/claude-subscription']).toEqual({
      source: 'connected',
      selection: 'group',
      groupId: 'group_1',
    });

    const omitted = ExecutionRunStartRequestSchema.parse({
      intent: 'review',
      backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
      permissionMode: 'read_only',
      retentionPolicy: 'ephemeral',
      runClass: 'bounded',
      ioMode: 'request_response',
    });
    expect(omitted.connectedServices).toBeUndefined();

    const malformed = ExecutionRunStartRequestSchema.safeParse({
      intent: 'delegate',
      backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
      permissionMode: 'default',
      retentionPolicy: 'resumable',
      runClass: 'long_lived',
      ioMode: 'streaming',
      connectedServices: {
        v: 1,
        bindingsByServiceId: {
          'openai-codex': { source: 'connected', selection: 'profile' },
        },
      },
    });
    expect(malformed.success).toBe(false);
  });

  it('validates scm_commit_message.v1 start requests as bounded read-only execution runs', () => {
    const parsed = ExecutionRunStartRequestSchema.parse({
      kind: 'scm_commit_message.v1',
      intent: 'scm_commit_message',
      backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
      permissionMode: 'no_tools',
      retentionPolicy: 'ephemeral',
      runClass: 'bounded',
      ioMode: 'request_response',
      intentInput: {
        instructions: 'Use conventional commits.',
        scope: { kind: 'paths', include: ['a.txt'] },
      },
    });

    expect(parsed.kind).toBe('scm_commit_message.v1');
    expect(parsed.intent).toBe('scm_commit_message');
  });

  it('validates Voice commit Provider selection against the Voice Agent target and commit model', () => {
    const request = {
      intent: 'voice_agent',
      backendTarget: { kind: 'builtInAgent', agentId: 'opencode' },
      permissionMode: 'read_only',
      retentionPolicy: 'resumable',
      runClass: 'long_lived',
      ioMode: 'streaming',
      modelId: 'chat-model',
      modelSelection: {
        agentTargetKey: 'agent:happier.agent.opencode/opencode',
        providerConnectionId: 'provider-chat',
        modelId: 'chat-model',
      },
      intentInput: {
        commitModelSelection: {
          agentTargetKey: 'agent:happier.agent.opencode/opencode',
          providerConnectionId: 'provider-commit',
          modelId: 'commit-model',
        },
      },
      chatModelId: 'chat-model',
      commitModelId: 'commit-model',
    } as const;

    expect(ExecutionRunStartRequestSchema.parse(request).intentInput).toEqual(request.intentInput);
    expect(ExecutionRunStartRequestSchema.safeParse({
      ...request,
      intentInput: {
        commitModelSelection: {
          ...request.intentInput.commitModelSelection,
          agentTargetKey: 'agent:happier.agent.claude/claude',
        },
      },
    }).success).toBe(false);
    expect(ExecutionRunStartRequestSchema.safeParse({
      ...request,
      intentInput: {
        commitModelSelection: {
          ...request.intentInput.commitModelSelection,
          modelId: 'different-commit-model',
        },
      },
    }).success).toBe(false);
  });

  it('validates scm_diff_summary.v1 start requests as retained read-only execution runs', () => {
    const parsed = ExecutionRunStartRequestSchema.parse({
      kind: 'scm_diff_summary.v1',
      intent: 'scm_diff_summary',
      backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
      permissionMode: 'read_only',
      retentionPolicy: 'resumable',
      runClass: 'long_lived',
      ioMode: 'request_response',
      intentInput: {
        cwd: '/repo',
        source: { kind: 'turnCheckpoint' },
        turnId: 'turn-1',
        checkpointReceiptId: 'checkpoint.diff_computed',
        turnChangeSet: {
          sessionId: 'sess-1',
          turnId: 'turn-1',
          seqRange: { startSeqInclusive: 10, endSeqInclusive: 12 },
          status: 'completed',
          provider: 'codex',
          derivedAt: 1,
          files: [{
            filePath: 'src/a.ts',
            changeKind: 'modified',
            source: 'scm_checkpoint',
            confidence: 'exact',
            provider: 'codex',
            unifiedDiff: '@@ -1 +1 @@\n-old\n+new\n',
          }],
          repositoryCheckpoint: {
            version: 1,
            scopeId: 'scope-1',
            baseRefSource: 'turn_start',
            contentConfidence: 'exact',
            attributionScope: 'shared_worktree',
            receipts: [{ id: 'checkpoint.diff_computed', ref: 'refs/happier/checkpoints/1' }],
          },
        },
      },
    });

    expect(parsed.kind).toBe('scm_diff_summary.v1');
    expect(parsed.intent).toBe('scm_diff_summary');
  });

  it('admits an empty output scope only for discussion of a saved SCM result', () => {
    const request = { kind: 'scm_diff_summary.v1', intent: 'scm_diff_summary',
      backendTarget: { kind: 'builtInAgent', agentId: 'claude' }, permissionMode: 'read_only',
      retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'streaming',
      intentInput: { cwd: '/repo', source: { kind: 'workingTree' }, outputs: [], resultId: 'saved', expectedRevision: 7 } };
    expect(ExecutionRunStartRequestSchema.safeParse(request)).toMatchObject({ success: true,
      data: { intentInput: { outputs: [], resultId: 'saved', expectedRevision: 7 } } });
    expect(ExecutionRunStartRequestSchema.safeParse({ ...request, intentInput: { ...request.intentInput, resultId: undefined } }).success).toBe(false);
  });

  it('accepts checkpoint selectors and a captured comparison id without client-authored evidence', () => {
    const comparisonId = buildScmComparisonIdentity({
      source: { kind: 'turnCheckpoint' }, repositoryRootPath: '/repo',
      turnId: 'turn-1', checkpointReceiptId: 'checkpoint.diff_computed',
    });
    expect(ExecutionRunStartRequestSchema.safeParse({
        kind: 'scm_diff_summary.v1',
        intent: 'scm_diff_summary',
        backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
        permissionMode: 'read_only',
        retentionPolicy: 'resumable',
        runClass: 'long_lived',
        ioMode: 'request_response',
        intentInput: {
          cwd: '/repo',
          source: { kind: 'turnCheckpoint' },
          turnId: 'turn-1',
          checkpointReceiptId: 'checkpoint.diff_computed',
          comparisonId,
        },
      }).success).toBe(true);
  });

  it('rejects write-capable scm_commit_message.v1 start requests', () => {
    expect(() =>
      ExecutionRunStartRequestSchema.parse({
        kind: 'scm_commit_message.v1',
        intent: 'scm_commit_message',
        backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
        permissionMode: 'workspace_write',
        retentionPolicy: 'ephemeral',
        runClass: 'bounded',
        ioMode: 'request_response',
      }),
    ).toThrow();
  });

  it('rejects legacy ephemeral task run wrappers as execution-run starts', () => {
    expect(ExecutionRunStartRequestSchema.safeParse({
      kind: 'scm.commit_message',
      sessionId: 'sess_1',
      input: { backendId: 'claude' },
      permissionMode: 'no_tools',
    }).success).toBe(false);
  });

  it('accepts V2 backendTarget input on start requests and preserves the canonical backend transport shape', () => {
    const parsed = ExecutionRunStartRequestSchema.parse({
      intent: 'review',
      backendTarget: {
        kind: 'backend',
        backendId: 'claude',
        sourceKind: 'built_in',
      },
      instructions: 'Review.',
      permissionMode: 'read_only',
      retentionPolicy: 'ephemeral',
      runClass: 'bounded',
      ioMode: 'request_response',
    });

    expect(parsed.backendTarget).toEqual({
      kind: 'backend',
      backendId: 'claude',
      sourceKind: 'built_in',
    });
  });

  it('rejects start requests that use builtIn customAcp as a concrete backend target', () => {
    expect(() =>
      ExecutionRunStartRequestSchema.parse({
        intent: 'review',
        backendTarget: { kind: 'builtInAgent', agentId: 'customAcp' },
        instructions: 'Review.',
        permissionMode: 'read_only',
        retentionPolicy: 'ephemeral',
        runClass: 'bounded',
        ioMode: 'request_response',
      }),
    ).toThrow();
  });

  it('rejects start requests that use legacy configured ACP flavor carriers as concrete backend ids', () => {
    expect(() =>
      ExecutionRunStartRequestSchema.parse({
        intent: 'review',
        backendId: 'acp:review-bot',
        instructions: 'Review.',
        permissionMode: 'read_only',
        retentionPolicy: 'ephemeral',
        runClass: 'bounded',
        ioMode: 'request_response',
      } as any),
    ).toThrow();
  });

  it('accepts V2 configured backend targets in resume handles and preserves canonical backend transport shape', () => {
    const parsed = ExecutionRunStartRequestSchema.parse({
      intent: 'review',
      backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
      instructions: 'Review.',
      permissionMode: 'read_only',
      retentionPolicy: 'resumable',
      runClass: 'bounded',
      ioMode: 'request_response',
      resumeHandle: {
        kind: 'provider_session.v1',
        backendTarget: {
          kind: 'backend',
          backendId: 'review-bot',
          configuredBackendId: 'review-bot',
          sourceKind: 'configured',
        },
        providerSessionId: 'vendor_1',
      },
    }) as any;

    expect(parsed.resumeHandle).toMatchObject({
      kind: 'provider_session.v1',
      backendTarget: {
        kind: 'backend',
        backendId: 'review-bot',
        configuredBackendId: 'review-bot',
        sourceKind: 'configured',
      },
      providerSessionId: 'vendor_1',
    });
  });

  it('validates optional voice replay seed requests on start requests', () => {
    const parsed = ExecutionRunStartRequestSchema.parse({
      intent: 'voice_agent',
      backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
      permissionMode: 'read_only',
      retentionPolicy: 'resumable',
      runClass: 'long_lived',
      ioMode: 'streaming',
      initialContextMode: 'first_turn',
      replay: {
        kind: 'voice_session.v1',
        previousSessionId: 'sess_voice',
        transcriptEpoch: 3,
        strategy: 'summary_plus_recent',
        recentMessagesCount: 16,
        futureReplayFlag: 'keep-me',
      },
    }) as any;
    expect(parsed.replay).toMatchObject({
      kind: 'voice_session.v1',
      previousSessionId: 'sess_voice',
      transcriptEpoch: 3,
    });
    expect((parsed as any).initialContextMode).toBe('first_turn');
    expect((parsed.replay as any).futureReplayFlag).toBe('keep-me');

    expect(() => ExecutionRunStartRequestSchema.parse({
      intent: 'voice_agent',
      backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
      permissionMode: 'read_only',
      retentionPolicy: 'resumable',
      runClass: 'long_lived',
      ioMode: 'streaming',
      replay: {
        kind: 'voice_session.v1',
        previousSessionId: 'sess_voice',
      },
    })).toThrow();
  });

  it('accepts voice-agent initial context and bootstrap mode fields on start requests', () => {
    const parsed = ExecutionRunStartRequestSchema.parse({
      intent: 'voice_agent',
      backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
      permissionMode: 'read_only',
      retentionPolicy: 'resumable',
      runClass: 'long_lived',
      ioMode: 'streaming',
      initialContext: 'Resume with the latest summary.',
      bootstrapMode: 'ready_handshake',
      replay: {
        kind: 'voice_session.v1',
        previousSessionId: 'sess_voice',
        transcriptEpoch: 3,
      },
    }) as any;

    expect(parsed.initialContext).toBe('Resume with the latest summary.');
    expect(parsed.bootstrapMode).toBe('ready_handshake');
  });

  it('validates optional resumeHandle on start requests', () => {
    expect(() => ExecutionRunStartRequestSchema.parse({
      intent: 'review',
      backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
      instructions: 'Review.',
      permissionMode: 'read_only',
      retentionPolicy: 'resumable',
      runClass: 'bounded',
      ioMode: 'request_response',
      resumeHandle: { kind: 'provider_session.v1', backendTarget: { kind: 'builtInAgent', agentId: 'claude' } },
    })).toThrow();

    const parsed = ExecutionRunStartRequestSchema.parse({
      intent: 'review',
      backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
      instructions: 'Review.',
      permissionMode: 'read_only',
      retentionPolicy: 'resumable',
      runClass: 'bounded',
      ioMode: 'request_response',
      resumeHandle: {
        kind: 'provider_session.v1',
        backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
        providerSessionId: 'vendor_1',
      },
    }) as any;
    expect(parsed.resumeHandle?.kind).toBe('provider_session.v1');
  });

  it('preserves nonblank provider resume identity bytes and rejects blank-only identity', () => {
    const opaqueProviderSessionId = '  provider\nses/AB+cd==  ';
    const request = {
      intent: 'review',
      backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
      instructions: 'Review.',
      permissionMode: 'read_only',
      retentionPolicy: 'resumable',
      runClass: 'bounded',
      ioMode: 'request_response',
      resumeHandle: {
        kind: 'provider_session.v1',
        backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
        providerSessionId: opaqueProviderSessionId,
      },
    } as const;

    const parsed = ExecutionRunStartRequestSchema.parse(request);
    expect(parsed.resumeHandle).toMatchObject({ providerSessionId: opaqueProviderSessionId });

    const strippedSibling = ExecutionRunStartRequestSchema.parse({
      ...request,
      resumeHandle: { ...request.resumeHandle, providerSessionId: opaqueProviderSessionId.trim() },
    });
    expect(strippedSibling.resumeHandle).toMatchObject({ providerSessionId: opaqueProviderSessionId.trim() });
    expect(strippedSibling.resumeHandle).not.toEqual(parsed.resumeHandle);

    expect(ExecutionRunStartRequestSchema.safeParse({
      ...request,
      resumeHandle: { ...request.resumeHandle, providerSessionId: ' \n\t ' },
    }).success).toBe(false);
  });

  it('accepts legacy vendorSessionId input on resume handles as provider session identity compatibility', () => {
    const parsed = ExecutionRunStartRequestSchema.parse({
      intent: 'review',
      backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
      instructions: 'Review.',
      permissionMode: 'read_only',
      retentionPolicy: 'resumable',
      runClass: 'bounded',
      ioMode: 'request_response',
      resumeHandle: {
        kind: 'provider_session.v1',
        backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
        vendorSessionId: 'legacy-provider-session', // legacy vendorSessionId read-compat
      },
    });

    expect(parsed.resumeHandle).toMatchObject({
      kind: 'provider_session.v1',
      providerSessionId: 'legacy-provider-session',
    });
    expect(Object.prototype.hasOwnProperty.call(parsed.resumeHandle, 'vendorSessionId')).toBe(false); // legacy vendorSessionId read-compat
  });

  it('accepts legacy vendor_session.v1 resume handle kind as provider_session.v1 read compatibility', () => {
    const parsed = ExecutionRunStartRequestSchema.parse({
      intent: 'review',
      backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
      instructions: 'Review.',
      permissionMode: 'read_only',
      retentionPolicy: 'resumable',
      runClass: 'bounded',
      ioMode: 'request_response',
      resumeHandle: {
        kind: 'vendor_session.v1',
        backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
        providerSessionId: 'legacy-kind-session',
      },
    });

    expect(parsed.resumeHandle).toMatchObject({
      kind: 'provider_session.v1',
      providerSessionId: 'legacy-kind-session',
    });
  });

  it('normalizes the remote-dev dual Voice resume handle into canonical Provider session fields', () => {
    // Prospective predecessor provenance:
    // ../remote-dev@f8c0ecb7919eac4ba8cb060917b97bb6fca89fae
    // packages/protocol/src/executionRunStartRequest.ts and
    // apps/ui/sources/voice/agent/VoiceAgentSessionController.persistence.spec.ts
    const predecessorHandle = {
      kind: 'voice_agent_sessions.v1',
      backendId: 'claude',
      chatVendorSessionId: 'chat-predecessor',
      commitVendorSessionId: 'commit-predecessor',
    } as const;

    expect(normalizeLegacyExecutionRunBackendTargetInput(null)).toBeNull();
    expect(normalizeLegacyExecutionRunBackendTargetInput(undefined)).toBeUndefined();

    const normalized = normalizeLegacyExecutionRunBackendTargetInput(predecessorHandle);
    expect(normalized).toEqual({
      kind: 'voice_agent_sessions.v1',
      backendId: 'claude',
      backendTarget: {
        kind: 'backend',
        backendId: 'claude',
        sourceKind: 'built_in',
      },
      chatProviderSessionId: 'chat-predecessor',
      commitProviderSessionId: 'commit-predecessor',
    });
    expect(ExecutionRunResumeHandleSchema.safeParse(normalized).success).toBe(true);
  });

  it('accepts legacy backendId fields in resume handles', () => {
    const parsed = ExecutionRunStartRequestSchema.parse({
      intent: 'review',
      backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
      instructions: 'Review.',
      permissionMode: 'read_only',
      retentionPolicy: 'resumable',
      runClass: 'bounded',
      ioMode: 'request_response',
      resumeHandle: {
        kind: 'provider_session.v1',
        backendId: 'codex',
        providerSessionId: 'vendor_1',
      },
    }) as any;

    expect(parsed.resumeHandle).toMatchObject({
      kind: 'provider_session.v1',
      backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' },
      providerSessionId: 'vendor_1',
    });
  });

  it('accepts legacy configured backend provenance in resume handles', () => {
    const parsed = ExecutionRunStartRequestSchema.parse({
      intent: 'review',
      backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
      instructions: 'Review.',
      permissionMode: 'read_only',
      retentionPolicy: 'resumable',
      runClass: 'bounded',
      ioMode: 'request_response',
      resumeHandle: {
        kind: 'provider_session.v1',
        backendId: 'review-bot',
        sourceKind: 'configured',
        configuredBackendId: 'review-bot',
        providerSessionId: 'vendor_1',
      },
    }) as any;

    expect(parsed.resumeHandle).toMatchObject({
      kind: 'provider_session.v1',
      backendTarget: {
        kind: 'backend',
        backendId: 'review-bot',
        configuredBackendId: 'review-bot',
        sourceKind: 'configured',
      },
      providerSessionId: 'vendor_1',
    });
  });

  it('rejects ambiguous customAcp legacy backendId fields in resume handles', () => {
    expect(() =>
      ExecutionRunStartRequestSchema.parse({
        intent: 'review',
        backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
        instructions: 'Review.',
        permissionMode: 'read_only',
        retentionPolicy: 'resumable',
        runClass: 'bounded',
        ioMode: 'request_response',
        resumeHandle: {
          kind: 'provider_session.v1',
          backendId: 'customAcp',
          providerSessionId: 'vendor_1',
        },
      }),
    ).toThrow();
  });

  it('rejects resume handles that use builtIn customAcp as a concrete backend target', () => {
    expect(() =>
      ExecutionRunStartRequestSchema.parse({
        intent: 'review',
        backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
        instructions: 'Review.',
        permissionMode: 'read_only',
        retentionPolicy: 'resumable',
        runClass: 'bounded',
        ioMode: 'request_response',
        resumeHandle: {
          kind: 'provider_session.v1',
          backendTarget: { kind: 'builtInAgent', agentId: 'customAcp' },
          providerSessionId: 'vendor_1',
        },
      }),
    ).toThrow();
  });

  it('validates optional display fields for group-chat future-proofing', () => {
    expect(() => ExecutionRunStartRequestSchema.parse({
      intent: 'review',
      backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
      instructions: 'Review.',
      permissionMode: 'read_only',
      retentionPolicy: 'ephemeral',
      runClass: 'bounded',
      ioMode: 'request_response',
      display: 123,
    })).toThrow();

    const parsed = ExecutionRunStartRequestSchema.parse({
      intent: 'review',
      backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
      instructions: 'Review.',
      permissionMode: 'read_only',
      retentionPolicy: 'ephemeral',
      runClass: 'bounded',
      ioMode: 'request_response',
      display: { title: 'Reviewer A', participantLabel: 'A', groupId: 'group_1' },
    });
    expect((parsed as any).display?.groupId).toBe('group_1');
  });

  it('exports ReviewFinding schema', () => {
    const parsed = ReviewFindingSchema.parse({
      id: 'f1',
      title: 'Example',
      severity: 'low',
      category: 'style',
      summary: 'One paragraph.',
      whyItMatters: 'This could hide a real failure.',
      evidence: 'Observed in unit test output.',
      confidence: 0.8,
    });
    expect(parsed.id).toBe('f1');
    expect(parsed.confidence).toBe(0.8);
  });

  it('validates review_findings.v1 structured payload', () => {
    const now = Date.now();
    const parsed = ReviewFindingsV1Schema.parse({
      runRef: {
        runId: 'run_1',
        callId: 'subagent_run_1',
        backendId: 'claude',
        backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
        retentionPolicy: 'resumable',
        futureRunRefField: 'keep-me',
      },
      summary: 'Summary.',
      findings: [
        {
          id: 'f1',
          title: 'Example',
          severity: 'low',
          category: 'style',
          summary: 'One paragraph.',
          futureFindingField: true,
        },
      ],
      futureReviewFindingsField: 'keep-me',
      generatedAtMs: now,
    });
    expect(parsed.findings).toHaveLength(1);
    expect((parsed as any).futureReviewFindingsField).toBe('keep-me');
    expect((parsed.runRef as any).futureRunRefField).toBe('keep-me');
    expect((parsed.findings[0] as any).futureFindingField).toBe(true);
  });

  it('validates review_findings.v2 structured payload', () => {
    const now = Date.now();
    const parsed = ReviewFindingsV2Schema.parse({
      runRef: {
        runId: 'run_1',
        callId: 'subagent_run_1',
        backendId: 'claude',
        backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
        retentionPolicy: 'resumable',
        futureRunRefField: 'keep-me',
      },
      summary: 'Summary.',
      overviewMarkdown: '## Overview\n\nThis needs attention.',
      findings: [
        {
          id: 'f1',
          title: 'Example',
          severity: 'low',
          category: 'style',
          summary: 'One paragraph.',
          whyItMatters: 'Consistency matters here.',
          evidence: 'The old branch handles this differently.',
          confidence: 0.6,
          futureFindingField: 'keep-me',
        },
      ],
      questions: [{ id: 'q1', text: 'Should this support empty input?', status: 'open', findingIds: ['f1'], futureQuestionField: 'keep-me' }],
      assumptions: [{ id: 'a1', text: 'Assumed strict mode is enabled.', findingIds: ['f1'], futureAssumptionField: 'keep-me' }],
      publication: { findings: [{ id: 'f1', published: false, futurePublicationField: 'keep-me' }], futurePublicationEnvelope: 'keep-me' },
      futureReviewFindingsField: 'keep-me',
      generatedAtMs: now,
    });
    expect(parsed.overviewMarkdown).toContain('Overview');
    expect(parsed.questions[0]?.status).toBe('open');
    expect(parsed.findings[0]?.confidence).toBe(0.6);
    expect((parsed as any).futureReviewFindingsField).toBe('keep-me');
    expect((parsed.runRef as any).futureRunRefField).toBe('keep-me');
    expect((parsed.findings[0] as any).futureFindingField).toBe('keep-me');
    expect((parsed.questions[0] as any).futureQuestionField).toBe('keep-me');
    expect((parsed.assumptions[0] as any).futureAssumptionField).toBe('keep-me');
    expect((parsed.publication as any).futurePublicationEnvelope).toBe('keep-me');
    expect((parsed.publication?.findings[0] as any).futurePublicationField).toBe('keep-me');
  });

  it('validates review_follow_up.v1 structured payload', () => {
    const now = Date.now();
    const parsed = ReviewFollowUpV1Schema.parse({
      parentRunRef: {
        runId: 'run_1',
        callId: 'subagent_run_1',
        backendId: 'claude',
        backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
      },
      threadId: 'thread_1',
      findingIds: ['f1'],
      requestMarkdown: 'Can you clarify why this is risky?',
      answerMarkdown: 'Yes. It breaks when the input is null.',
      updatedFindings: [
        {
          id: 'f1',
          title: 'Example',
          severity: 'medium',
          category: 'correctness',
          summary: 'Updated summary.',
          whyItMatters: 'Null input now crashes.',
          evidence: 'Reproduced with `null` in local test.',
          confidence: 0.9,
        },
      ],
      questions: [{ id: 'q2', text: 'Is null input allowed by product requirements?', status: 'open' }],
      assumptions: [{ id: 'a1', text: 'Assumed null can reach this path.' }],
      generatedAtMs: now,
    });
    expect(parsed.threadId).toBe('thread_1');
    expect(parsed.updatedFindings?.[0]?.confidence).toBe(0.9);
  });

  it('exports the shared structured run ref schema from the protocol root entrypoint', () => {
    expect(Protocol.ExecutionRunStructuredRunRefSchema).toBe(ExecutionRunStructuredRunRefSchema);
  });

  it('validates review follow-up action input', () => {
    const parsed = ReviewFollowUpInputSchema.parse({
      findingIds: ['f1'],
      threadId: 'thread_1',
      replyToQuestionId: 'q1',
      messageMarkdown: 'Here is the missing context.',
    });
    expect(parsed.replyToQuestionId).toBe('q1');
    expect(parsed.findingIds).toEqual(['f1']);
  });

  it('validates plan_output.v1 structured payload', () => {
    const now = Date.now();
    const parsed = PlanOutputV1Schema.parse({
      runRef: {
        runId: 'run_1',
        callId: 'subagent_run_1',
        backendId: 'claude',
        backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
        futureRunRefField: 'keep-me',
      },
      summary: 'Plan summary.',
      sections: [
        { title: 'Approach', items: ['Step 1', 'Step 2'], futureSectionField: 'keep-me' },
      ],
      risks: ['Risk 1'],
      milestones: [{ title: 'Milestone 1', details: 'Soon', futureMilestoneField: 'keep-me' }],
      recommendedBackendId: 'claude',
      futurePlanField: 'keep-me',
      generatedAtMs: now,
    });
    expect(parsed.sections).toHaveLength(1);
    expect((parsed as any).futurePlanField).toBe('keep-me');
    expect((parsed.runRef as any).futureRunRefField).toBe('keep-me');
    expect((parsed.sections[0] as any).futureSectionField).toBe('keep-me');
    expect((parsed.milestones?.[0] as any).futureMilestoneField).toBe('keep-me');
  });

  it('validates delegate_output.v1 structured payload', () => {
    const now = Date.now();
    const parsed = DelegateOutputV1Schema.parse({
      runRef: {
        runId: 'run_1',
        callId: 'subagent_run_1',
        backendId: 'claude',
        backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
        futureRunRefField: 'keep-me',
      },
      summary: 'Delegation summary.',
      deliverables: [
        { id: 'd1', title: 'Deliverable 1', details: 'Do it', futureDeliverableField: 'keep-me' },
      ],
      futureDelegateField: 'keep-me',
      generatedAtMs: now,
    });
    expect(parsed.deliverables).toHaveLength(1);
    expect((parsed as any).futureDelegateField).toBe('keep-me');
    expect((parsed.runRef as any).futureRunRefField).toBe('keep-me');
    expect((parsed.deliverables[0] as any).futureDeliverableField).toBe('keep-me');
  });

  it('keeps legacy structured runRef payloads parseable without backendTarget', () => {
    const now = Date.now();
    const parsed = ReviewFindingsV2Schema.parse({
      runRef: { runId: 'run_1', callId: 'subagent_run_1', backendId: 'claude' },
      summary: 'Summary.',
      overviewMarkdown: '## Overview',
      findings: [],
      generatedAtMs: now,
    });

    expect(parsed.runRef.backendId).toBe('claude');
    expect((parsed.runRef as any).backendTarget).toBeUndefined();
  });

  it('adds SubAgent to known canonical tool names', () => {
    expect(KNOWN_CANONICAL_TOOL_NAMES_V2.includes('SubAgent' as any)).toBe(true);
  });

  it('adds SubAgentRun to known canonical tool names', () => {
    expect(KNOWN_CANONICAL_TOOL_NAMES_V2.includes('SubAgentRun' as any)).toBe(true);
  });

  it('adds Agent Team tools to known canonical tool names', () => {
    expect(KNOWN_CANONICAL_TOOL_NAMES_V2.includes('AgentTeamCreate' as any)).toBe(true);
    expect(KNOWN_CANONICAL_TOOL_NAMES_V2.includes('AgentTeamDelete' as any)).toBe(true);
    expect(KNOWN_CANONICAL_TOOL_NAMES_V2.includes('AgentTeamSendMessage' as any)).toBe(true);
  });

  it('pins canonical execution-run transport error codes', () => {
    expect(ExecutionRunTransportErrorCodeSchema.parse('execution_run_not_allowed')).toBe('execution_run_not_allowed');
    expect(ExecutionRunTransportErrorCodeSchema.parse('execution_run_input_required')).toBe('execution_run_input_required');
    expect(ExecutionRunTransportErrorCodeSchema.parse('execution_run_not_found')).toBe('execution_run_not_found');
    expect(ExecutionRunTransportErrorCodeSchema.parse('execution_run_action_not_supported')).toBe('execution_run_action_not_supported');
    expect(ExecutionRunTransportErrorCodeSchema.parse('execution_run_invalid_action_input')).toBe('execution_run_invalid_action_input');
    expect(ExecutionRunTransportErrorCodeSchema.parse('execution_run_stream_not_found')).toBe('execution_run_stream_not_found');
    expect(ExecutionRunTransportErrorCodeSchema.parse('execution_run_busy')).toBe('execution_run_busy');
    expect(ExecutionRunTransportErrorCodeSchema.parse('execution_run_send_outcome_unknown')).toBe('execution_run_send_outcome_unknown');
    expect(ExecutionRunTransportErrorCodeSchema.parse('execution_run_failed')).toBe('execution_run_failed');
    expect(ExecutionRunTransportErrorCodeSchema.parse('execution_run_budget_exceeded')).toBe('execution_run_budget_exceeded');
    expect(ExecutionRunTransportErrorCodeSchema.parse('execution_run_output_limit_exceeded')).toBe('execution_run_output_limit_exceeded');
    expect(ExecutionRunTransportErrorCodeSchema.parse('execution_run_protocol_unsupported')).toBe('execution_run_protocol_unsupported');
    expect(ExecutionRunTransportErrorCodeSchema.parse('execution_run_target_not_selected')).toBe('execution_run_target_not_selected');
    expect(ExecutionRunTransportErrorCodeSchema.parse('execution_run_target_unavailable')).toBe('execution_run_target_unavailable');
    expect(ExecutionRunTransportErrorCodeSchema.parse('execution_run_scope_mismatch')).toBe('execution_run_scope_mismatch');
    expect(ExecutionRunTransportErrorCodeSchema.safeParse('run_depth_exceeded').success).toBe(false);
    expect(Protocol.SessionControlErrorCodeSchema.safeParse('run_depth_exceeded').success).toBe(false);
    expect(ExecutionRunTransportErrorCodeSchema.parse('permission_denied')).toBe('permission_denied');

    expect(() => ExecutionRunTransportErrorCodeSchema.parse('execution_run_send_failed')).toThrow();
  });

  it('validates optional delivery on send requests', () => {
    const parsed = ExecutionRunSendRequestSchema.parse({
      runId: 'run_1',
      message: 'steer me',
      delivery: 'steer_if_supported',
    });
    expect((parsed as any).delivery).toBe('steer_if_supported');

    // Back-compat: missing delivery remains valid.
    expect(() => ExecutionRunSendRequestSchema.parse({ runId: 'run_1', message: 'hi' })).not.toThrow();
  });

  it('validates participant_message.v1 meta payload', () => {
    expect(() => ParticipantMessageV1Schema.parse({
      recipient: { kind: 'execution_run', runId: 'run_1' },
    })).not.toThrow();
    expect(() => ParticipantMessageV1Schema.parse({
      recipient: { kind: 'agent_team_member', teamId: 'probe', memberId: 'alpha@probe' },
    })).not.toThrow();
    expect(() => ParticipantMessageV1Schema.parse({
      recipient: { kind: 'agent_team_broadcast', teamId: 'probe' },
    })).not.toThrow();
  });

  it('exports and validates subagent_launch.v1 meta payload', () => {
    expect('SubagentLaunchV1Schema' in Protocol).toBe(true);
    const schema = (Protocol as { SubagentLaunchV1Schema: { parse: (value: unknown) => unknown } }).SubagentLaunchV1Schema;

    expect(() => schema.parse({
      kind: 'agent_team_create',
      teamId: 'team_1',
      description: 'Coordinate work',
    })).not.toThrow();

    expect(() => schema.parse({
      kind: 'agent_team_member_create',
      teamId: 'team_1',
      memberLabel: 'Alice',
      instructions: 'Review the routing changes',
      runInBackground: true,
    })).not.toThrow();
  });

  it('preserves the selected execution-run profile generation', () => {
    const parsed = ExecutionRunStartRequestSchema.parse({
      intent: 'review',
      backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
      instructions: 'Review.',
      permissionMode: 'read_only',
      retentionPolicy: 'resumable',
      runClass: 'bounded',
      ioMode: 'streaming',
      profileId: 'acme.review/profile',
      profileSourceCustody: { kind: 'development', registeredRootId: '/plugins/review' },
    });

    expect(parsed.profileId).toBe('acme.review/profile');
    expect(parsed.profileSourceCustody).toEqual({ kind: 'development', registeredRootId: '/plugins/review' });
  });

  it('rejects a selected execution-run profile without its committed generation', () => {
    expect(ExecutionRunStartRequestSchema.safeParse({
      intent: 'review',
      backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
      permissionMode: 'read_only',
      retentionPolicy: 'resumable',
      runClass: 'bounded',
      ioMode: 'streaming',
      profileId: 'acme.review/profile',
    }).success).toBe(false);
  });

  it('exports and validates subagent_command.v1 meta payload', () => {
    expect('SubagentCommandV1Schema' in Protocol).toBe(true);
    const schema = (Protocol as { SubagentCommandV1Schema: { parse: (value: unknown) => unknown } }).SubagentCommandV1Schema;

    expect(() => schema.parse({
      kind: 'agent_team_delete',
      teamId: 'team_1',
    })).not.toThrow();

    expect(() => schema.parse({
      kind: 'agent_team_member_delete',
      teamId: 'team_1',
      memberId: 'alice@team_1',
      memberLabel: 'Alice',
    })).not.toThrow();
  });
});
