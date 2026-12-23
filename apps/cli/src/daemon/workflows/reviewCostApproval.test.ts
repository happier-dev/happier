import { expect, it } from 'vitest';
import { createActionExecutor, type ActionExecutorContext } from '@happier-dev/protocol/actions/actionExecutor';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import { normalizeExecutionBackendOptionValue } from '@happier-dev/protocol/actions/executor/executionRuns';
import { DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1 } from '@happier-dev/protocol/account/settings/sessionAgentSpawnPolicyV1';
import { ReviewStartInputSchema } from '@happier-dev/protocol/reviews/reviewStart';
import { buildReviewStepsWorkflowV1 } from '@happier-dev/protocol/workflows/builtins/reviewAndConverge';
import { readWorkflowActionFieldTextEncodingV1 } from '@happier-dev/protocol/workflows/workflowActionTextV1';
import { resolveWorkflowActionFieldBinding } from './input';
import { buildWorkflowActionContext } from './workflowActionContext';

it('asks at the saved Hunt native leaf using its selected paid profile and Machine', async () => {
  const reviewRound = { reviewId: 'saved-hunt-review', roundOrdinal: 1 };
  const built = buildReviewStepsWorkflowV1(ReviewStartInputSchema.parse({ sessionId: 'source-session', scope: 'repository',
    instructions: 'Review repository slices.', profileId: 'paid-profile',
    profileSourceCustody: { kind: 'development', registeredRootId: 'paid-root' },
    reviewers: [{ kind: 'engine', engineId: 'codex', options: { acceptCharge: true } }] }), reviewRound);
  const stage = built.definition.blocks.find(block => block.kind === 'parallel');
  const leaf = stage?.kind === 'parallel' ? stage.branches[0]?.blocks[0] : undefined;
  if (leaf?.kind !== 'action') throw new Error('Expected the saved Hunt native reviewer');
  const input = Object.fromEntries(await Promise.all(Object.entries(leaf.input ?? {}).map(async ([key, binding]) =>
    [key, await resolveWorkflowActionFieldBinding(binding, { inputs: built.inputs,
      resolveResult: async () => ({ reviewRound, newRoundCostConsent: true, retryFromRuns: { 'step-1-reviewer-1': null } }),
      resolveWorkspace: async () => { throw new Error('Repository review has no workspace binding'); },
    }, undefined, readWorkflowActionFieldTextEncodingV1(null, key))])));
  let inventoryReads = 0;
  let starts = 0;
  const executor = createActionExecutor({
    executionRunCheckProtocolV2: async () => ({ ok: true, exactMachineId: 'hunt-machine' }),
    reviewEnginesList: async request => {
      inventoryReads++;
      expect(request).toMatchObject({ sessionId: null, machineId: 'hunt-machine', scope: 'repository',
        profileSelections: [{ engineId: normalizeExecutionBackendOptionValue('codex'), profileId: 'paid-profile',
          profileSourceCustody: { kind: 'development', registeredRootId: 'paid-root' } }] });
      return { items: [], selectionItems: [{ engineId: 'codex', value: 'codex', label: 'Paid', enabled: true,
        profileId: 'paid-profile', costConsent: { optionKey: 'acceptCharge', title: 'Accept charges' } }] };
    },
    executionRunStart: async () => { starts++; return { runId: 'hunt-reviewer', callId: 'call', sidechainId: 'call' }; },
  });
  const context: ActionExecutorContext = { ...buildWorkflowActionContext({ runId: 'saved-hunt',
    authorization: { admittedPermissionCeiling: 'read-only', principal: { kind: 'host' } },
    workspace: { machineId: 'hunt-machine' } }),
    externalActionTarget: { kind: 'machine', machineId: 'hunt-machine', project: { machineId: 'hunt-machine', directory: '/repo' } },
    sessionAgentSpawnPolicyV1: DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1,
    agentStartContext: { caller: { kind: 'originless', runId: 'saved-hunt', runDepth: 0 },
      baseline: { machineId: 'hunt-machine', directory: '/repo' }, roles: {}, ledSubtreeSessionIds: [],
      callerPermissionCeiling: 'read-only', workDepthLimit: 4 },
    actionsSettings: ActionsSettingsV1Schema.parse({ v: 1 }) };
  expect(await executor.execute('review.start', input, context)).toMatchObject({ ok: false, errorCode: 'approvals_not_supported' });
  expect(starts).toBe(0);
  expect(inventoryReads).toBe(1);
});
