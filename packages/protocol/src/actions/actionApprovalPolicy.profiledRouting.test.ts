import { describe, expect, it } from 'vitest';

import { createActionExecutor } from './actionExecutor.js';
import { resolveActionApprovalRouting } from './actionApprovalPolicy.js';
import { normalizeActionsSettingsV1, setScopedActionApprovalPreference } from './actionSettings.js';
import { getActionSpec } from './actionSpecs.js';
import type { BoundApprovalProfileV1 } from './approvalProfiles.js';

const actionId = 'deployments.deploy';
const spec = getActionSpec(actionId);
const profile: BoundApprovalProfileV1 = {
  profile: { id: 'picked-profile', name: 'Picked profile', approvalWaivedSurfaces: { [actionId]: ['agent'] } },
  resolution: { status: 'available', requestedId: 'picked-profile' },
};
const context = { surface: 'agent' as const, authority: 'account_automation' as const,
  approvalProfileId: 'picked-profile', approvalProfile: profile };

describe('profile and admitted target inputs at the approval router', () => {
  it('accepts a picked profile waiver but keeps the same inherited profile tighten-only', () => {
    const settings = normalizeActionsSettingsV1({ v: 1,
      actions: { [actionId]: { approvalRequiredSurfaces: ['agent'] } } });
    expect(resolveActionApprovalRouting({ actionId, spec, settings, context })).toMatchObject({
      required: false, profile: { status: 'available', requestedId: 'picked-profile' },
    });
    expect(resolveActionApprovalRouting({ actionId, spec, settings,
      context: { ...context, approvalProfileTeamOrGroupDerived: true } })).toMatchObject({ required: true });
    expect(resolveActionApprovalRouting({ actionId, spec, settings,
      context: { ...context, approvalProfile: { profile: null,
        resolution: { status: 'missing', requestedId: 'picked-profile' } } } })).toMatchObject({
      required: true, profile: { status: 'missing', requestedId: 'picked-profile' },
    });
  });

  it('applies an admitted database Ask after a permissive profile', () => {
    const settings = normalizeActionsSettingsV1({ v: 1, approvalWaivedSurfaces: { [actionId]: ['agent'] } });
    expect(resolveActionApprovalRouting({ actionId, spec, settings, context,
      targetApproval: { databaseAgentLevel: 'readWriteAsk' } })).toMatchObject({ required: true });
  });

  it('applies the database Ask floor to every delegated requester the access decider admits as an agent (SEC-1117 M1)', () => {
    // A teammate's API token or Workflow carries account_automation authority on a non-agent surface.
    for (const surface of ['api', 'rpc', 'plugin', 'cli'] as const) {
      const allow = normalizeActionsSettingsV1({ v: 1, approvalWaivedSurfaces: { [actionId]: [surface] } });
      const caller = { surface, authority: 'account_automation' as const };
      expect(resolveActionApprovalRouting({ actionId, spec, settings: allow, context: caller,
        targetApproval: { databaseAgentLevel: 'readWriteAsk' } }), surface).toMatchObject({ required: true });
      // The present person themself is not bound by the agent level.
      expect(resolveActionApprovalRouting({ actionId, spec, settings: allow, context: { surface, authority: 'present_user' },
        targetApproval: { databaseAgentLevel: 'readWriteAsk' } }), `${surface} person`).toMatchObject({ required: false });
    }
  });

  it('reviews accepting the same inherited profile in full even when the child start is waived', () => {
    const spawnId = 'session.spawn_new';
    const settings = normalizeActionsSettingsV1({ v: 1, approvalWaivedSurfaces: { [spawnId]: ['agent'] } });
    const args = { actionId: spawnId, spec: getActionSpec(spawnId), settings,
      input: { approvalProfileId: context.approvalProfileId } } as const;
    expect(resolveActionApprovalRouting({ ...args,
      context: { ...context, approvalProfileTeamOrGroupDerived: true } })).toMatchObject({ required: true });
    expect(resolveActionApprovalRouting({ ...args, context })).toMatchObject({ required: false });
  });

  it('reviews project profile changes against the saved defaults, including an explicit opt-out', async () => {
    const sourceId = 'project-source';
    const sourceAction = 'projects.sources.update';
    const settings = normalizeActionsSettingsV1({ v: 1, approvalWaivedSurfaces: { [sourceAction]: ['agent'] } });
    const source = { id: sourceId, name: 'Repository', revision: 1, createdByAccountId: 'manager',
      audience: [], attachments: [] };
    const savedProfile = { approvalProfileId: 'saved-project-profile' };
    type Defaults = { approvalProfileId?: string | null };
    let savedDefaults: Defaults = savedProfile;
    const current = () => ({ ok: true as const, canManage: true, canManageSessionDefaults: true, source,
      sessionDefaults: { revision: 1, defaults: savedDefaults } });
    const executor = createActionExecutor({
      readActionsSettings: () => settings,
      projectSourcesRead: async () => current(),
      projectSourcesUpdate: async () => current(),
    });
    const update = async (defaults?: Defaults | null, expectedRevision = 1) => {
      const result = await executor.execute(sourceAction, {
        serverId: 'home', sourceId, expectedRevision: 1,
        patch: defaults === undefined ? { name: 'Renamed' } : { sessionDefaults: { expectedRevision, defaults } },
      }, { ...context, serverId: 'home', serverIdentityId: 'home', runtimeAccountId: 'manager',
        expectedAccountId: 'manager', interactivePresentation: 'unavailable' });
      return result.ok ? 'applied' : result.errorCode;
    };
    await expect(update()).resolves.toBe('applied');
    const review = 'action_interactive_review_required';
    expect([await update({}), await update(null), await update({ approvalProfileId: context.approvalProfileId }),
      await update(savedProfile)]).toEqual([review, review, review, 'applied']);

    savedDefaults = {};
    await expect(update({})).resolves.toBe('applied');
    await expect(update(null)).resolves.toBe('applied');
    expect(await update({ approvalProfileId: null })).toBe(review);
    expect(await update({}, 2)).toBe(review);
  });

  it('allows an admitted no-approval target to waive the default but preserves the person\'s scoped Ask', () => {
    const settings = normalizeActionsSettingsV1({ v: 1 });
    const approvalScope = { kind: 'environment' as const, environmentId: 'preview', inheritedEnvironmentId: 'template' };
    const targetApproval = { databaseAgentLevel: 'readWriteNoApproval' as const };
    expect(resolveActionApprovalRouting({ actionId, spec, settings, approvalScope,
      context: { surface: 'agent' }, targetApproval })).toMatchObject({ required: false });
    const ownAsk = setScopedActionApprovalPreference({ settings, actionId, surface: 'agent', mode: 'required',
      scope: { kind: 'environment', environmentId: 'template' } });
    expect(resolveActionApprovalRouting({ actionId, spec, settings: ownAsk, approvalScope,
      context: { surface: 'agent' }, targetApproval })).toMatchObject({ required: true });
  });

  it('enforces ApprovalProfile sessionAttention bounds directly at resolveActionApprovalRouting', () => {
    const answerActionId = 'session.user_action.answer' as const;
    const answerSpec = getActionSpec(answerActionId);
    const respondActionId = 'session.permission.respond' as const;
    const respondSpec = getActionSpec(respondActionId);
    const makeAttentionCause = (attentionKind: 'decision' | 'approval' | 'blocked') => ({
      kind: 'trigger' as const,
      triggerId: 'trig-1',
      triggerRevision: 1,
      triggerKind: 'sessionLifecycle' as const,
      occurrenceKey: 'A'.repeat(43),
      occurredAt: 1000,
      evidence: {
        event: 'userActionRequired' as const,
        sourceSessionId: 'sess-1',
        sourceTurnId: 'turn-1',
        requestId: 'req-1',
        requestKind: attentionKind === 'approval' ? 'permission' as const : 'user_action' as const,
        attentionKind,
        policy: { kind: 'everyMatch' as const },
      },
    });
    const safeOnlyProfile: BoundApprovalProfileV1 = {
      profile: {
        id: 'safe-questions',
        name: 'Safe questions',
        actions: {
          [answerActionId]: {
            sessionAttention: { allowedAttentionKinds: ['decision'], allowDanger: false },
          },
          [respondActionId]: {
            sessionAttention: { allowedAttentionKinds: ['approval'], allowDanger: false },
          },
        },
        // Even if broad waivers exist on the profile, sessionAttention bounds must still constrain them.
        approvalWaivedSurfaces: {
          [answerActionId]: ['agent'],
          [respondActionId]: ['agent'],
        },
      },
      resolution: { status: 'available', requestedId: 'safe-questions' },
    };
    const strictAccountSettings = normalizeActionsSettingsV1({
      v: 1,
      actions: {
        [answerActionId]: { approvalRequiredSurfaces: ['agent'] },
        [respondActionId]: { approvalRequiredSurfaces: ['agent'] },
      },
    });
    const waivedAccountSettings = normalizeActionsSettingsV1({
      v: 1,
      approvalWaivedSurfaces: {
        [answerActionId]: ['agent'],
        [respondActionId]: ['agent'],
      },
    });
    const safeAnswerInput = { sessionId: 'sess-1', requestId: 'req-1', turnId: 'turn-1', answers: [{ question: 'Pick', values: ['A'] }] };
    const dangerAnswerInput = { sessionId: 'sess-1', requestId: 'req-1', turnId: 'turn-1', decision: 'approve', answers: [{ question: 'Pick', values: ['A'] }] };
    const safeDenyInput = { sessionId: 'sess-1', requestId: 'req-1', turnId: 'turn-1', decision: 'deny' };
    const dangerAllowInput = { sessionId: 'sess-1', requestId: 'req-1', turnId: 'turn-1', decision: 'allow' };

    // Allowed safe structured answer on decision attentionKind succeeds without approval even under strict Account Ask.
    expect(resolveActionApprovalRouting({
      actionId: answerActionId,
      spec: answerSpec,
      input: safeAnswerInput,
      settings: strictAccountSettings,
      context: {
        surface: 'agent',
        authority: 'account_automation',
        approvalProfileId: 'safe-questions',
        approvalProfile: safeOnlyProfile,
        workflowAutomationCause: makeAttentionCause('decision'),
      },
    })).toMatchObject({ required: false });

    // Disallowed attentionKind ('blocked') requires approval even when broad surface waivers exist.
    expect(resolveActionApprovalRouting({
      actionId: answerActionId,
      spec: answerSpec,
      input: safeAnswerInput,
      settings: waivedAccountSettings,
      context: {
        surface: 'agent',
        authority: 'account_automation',
        approvalProfileId: 'safe-questions',
        approvalProfile: safeOnlyProfile,
        workflowAutomationCause: makeAttentionCause('blocked'),
      },
    })).toMatchObject({ required: true });

    // Danger input ('decision: approve') requires approval when allowDanger is false, even with waivers.
    expect(resolveActionApprovalRouting({
      actionId: answerActionId,
      spec: answerSpec,
      input: dangerAnswerInput,
      settings: waivedAccountSettings,
      context: {
        surface: 'agent',
        authority: 'account_automation',
        approvalProfileId: 'safe-questions',
        approvalProfile: safeOnlyProfile,
        workflowAutomationCause: makeAttentionCause('decision'),
      },
    })).toMatchObject({ required: true });

    // Permission respond: deny (safe) allowed for approval kind; allow (danger) blocked when allowDanger: false.
    expect(resolveActionApprovalRouting({
      actionId: respondActionId,
      spec: respondSpec,
      input: safeDenyInput,
      settings: strictAccountSettings,
      context: {
        surface: 'agent',
        authority: 'account_automation',
        approvalProfileId: 'safe-questions',
        approvalProfile: safeOnlyProfile,
        workflowAutomationCause: makeAttentionCause('approval'),
      },
    })).toMatchObject({ required: false });
    expect(resolveActionApprovalRouting({
      actionId: respondActionId,
      spec: respondSpec,
      input: dangerAllowInput,
      settings: waivedAccountSettings,
      context: {
        surface: 'agent',
        authority: 'account_automation',
        approvalProfileId: 'safe-questions',
        approvalProfile: safeOnlyProfile,
        workflowAutomationCause: makeAttentionCause('approval'),
      },
    })).toMatchObject({ required: true });

    // Explicit allowDanger: true permits danger allow for matching attentionKind.
    const dangerAllowedProfile: BoundApprovalProfileV1 = {
      profile: {
        id: 'allow-danger',
        name: 'Allow danger',
        actions: {
          [respondActionId]: {
            sessionAttention: { allowedAttentionKinds: ['approval'], allowDanger: true },
          },
        },
      },
      resolution: { status: 'available', requestedId: 'allow-danger' },
    };
    expect(resolveActionApprovalRouting({
      actionId: respondActionId,
      spec: respondSpec,
      input: dangerAllowInput,
      settings: strictAccountSettings,
      context: {
        surface: 'agent',
        authority: 'account_automation',
        approvalProfileId: 'allow-danger',
        approvalProfile: dangerAllowedProfile,
        workflowAutomationCause: makeAttentionCause('approval'),
      },
    })).toMatchObject({ required: false });

    // Team/group-derived profile stays tighten-only and cannot waive Account Ask.
    expect(resolveActionApprovalRouting({
      actionId: answerActionId,
      spec: answerSpec,
      input: safeAnswerInput,
      settings: strictAccountSettings,
      context: {
        surface: 'agent',
        authority: 'account_automation',
        approvalProfileId: 'safe-questions',
        approvalProfile: safeOnlyProfile,
        approvalProfileTeamOrGroupDerived: true,
        workflowAutomationCause: makeAttentionCause('decision'),
      },
    })).toMatchObject({ required: true });

    // D3-C2-R002: generic surface waivers CANNOT bypass missing sessionAttention bounds.
    expect(resolveActionApprovalRouting({
      actionId: answerActionId,
      spec: answerSpec,
      input: safeAnswerInput,
      settings: waivedAccountSettings,
      context: {
        surface: 'agent',
        authority: 'account_automation',
        workflowAutomationCause: makeAttentionCause('decision'),
      },
    })).toMatchObject({ required: true });

    // Older queued occurrences can have exact request identity without an attention kind.
    const predecessorCause = makeAttentionCause('approval');
    expect(resolveActionApprovalRouting({
      actionId: respondActionId,
      spec: respondSpec,
      input: dangerAllowInput,
      settings: waivedAccountSettings,
      context: {
        surface: 'agent',
        authority: 'account_automation',
        workflowAutomationCause: {
          ...predecessorCause,
          evidence: { ...predecessorCause.evidence, attentionKind: undefined },
        },
      },
    })).toMatchObject({ required: true });

    // D3-C2-R002: mismatched sessionId, requestId, or turnId must fail closed even with matching bounds.
    for (const badInput of [
      { ...safeAnswerInput, sessionId: 'sess-other' },
      { ...safeAnswerInput, requestId: 'req-other' },
      { ...safeAnswerInput, turnId: 'turn-other' },
      { sessionId: 'sess-1', requestId: 'req-1', answers: [{ question: 'Pick', values: ['A'] }] },
    ]) {
      expect(resolveActionApprovalRouting({
        actionId: answerActionId,
        spec: answerSpec,
        input: badInput,
        settings: waivedAccountSettings,
        context: {
          surface: 'agent',
          authority: 'account_automation',
          approvalProfileId: 'safe-questions',
          approvalProfile: safeOnlyProfile,
          workflowAutomationCause: makeAttentionCause('decision'),
        },
      })).toMatchObject({ required: true });
    }

    const { sessionId: contextualSessionId, ...contextualAnswerInput } = safeAnswerInput;
    for (const [defaultSessionId, required] of [[contextualSessionId, false], ['sess-other', true], [undefined, true]] as const) {
      expect(resolveActionApprovalRouting({
        actionId: answerActionId,
        spec: answerSpec,
        input: contextualAnswerInput,
        settings: strictAccountSettings,
        context: {
          surface: 'agent',
          authority: 'account_automation',
          defaultSessionId,
          approvalProfileId: 'safe-questions',
          approvalProfile: safeOnlyProfile,
          workflowAutomationCause: makeAttentionCause('decision'),
        },
      })).toMatchObject({ required });
    }

    // D3-C2-R002: allowedProjectIds bound enforces project scope on unattended attention responses.
    const projectBoundedProfile: BoundApprovalProfileV1 = {
      profile: {
        id: 'project-bounded',
        name: 'Project bounded',
        actions: {
          [answerActionId]: {
            sessionAttention: {
              allowedAttentionKinds: ['decision'],
              allowDanger: false,
              allowedProjectIds: ['proj-allowed'],
            },
          },
        },
      },
      resolution: { status: 'available', requestedId: 'project-bounded' },
    };
    expect(resolveActionApprovalRouting({
      actionId: answerActionId,
      spec: answerSpec,
      input: safeAnswerInput,
      settings: strictAccountSettings,
      context: {
        surface: 'agent',
        authority: 'account_automation',
        approvalProfileId: 'project-bounded',
        approvalProfile: projectBoundedProfile,
        sessionAttentionProjectId: 'proj-allowed',
        workflowAutomationCause: makeAttentionCause('decision'),
      },
    })).toMatchObject({ required: false });
    expect(resolveActionApprovalRouting({
      actionId: answerActionId,
      spec: answerSpec,
      input: safeAnswerInput,
      settings: waivedAccountSettings,
      context: {
        surface: 'agent',
        authority: 'account_automation',
        approvalProfileId: 'project-bounded',
        approvalProfile: projectBoundedProfile,
        sessionAttentionProjectId: 'proj-other',
        workflowAutomationCause: makeAttentionCause('decision'),
      },
    })).toMatchObject({ required: true });

    // D3-R12-WAIVERS: ordinary Agent/MCP calls without attention-trigger provenance or sessionAttention bounds
    // must honor saved surface waivers instead of triggering the attention-specific floor.
    expect(resolveActionApprovalRouting({
      actionId: respondActionId,
      spec: respondSpec,
      input: safeDenyInput,
      settings: waivedAccountSettings,
      context: {
        surface: 'agent',
        authority: 'account_automation',
      },
    })).toMatchObject({ required: false });
  });
});
