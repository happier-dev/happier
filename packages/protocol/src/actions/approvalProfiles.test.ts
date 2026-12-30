import { describe, expect, it } from 'vitest';
import { setApprovalProfileActionPolicyV1 } from './actionAudiencePolicy.js';
import { normalizeActionsSettingsV1 } from './actionSettings.js';
import {
  applyApprovalProfileOverlayV1,
  ApprovalProfileV1Schema,
  evaluateApprovalProfileSessionAttentionAutoDecisionV1,
  EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID,
  resolveProfiledActionsSettingsV1,
  READ_ONLY_APPROVAL_PROFILE_ID,
  resolveSessionApprovalProfileReferenceV1,
  resolveWorkflowApprovalProfileSelectionV1,
} from './approvalProfiles.js';
import { bindApprovalProfileV1 } from './approvalProfileArtifactV1.js';

it('lets a trigger run by itself unless something chose otherwise, and reads the nearest choice first', () => {
  const ask = EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID;
  const choose = resolveWorkflowApprovalProfileSelectionV1;
  expect(choose({})).toEqual({ profileId: undefined, from: 'none' });
  expect(choose({ trigger: null })).toEqual({ profileId: null, from: 'trigger' });
  // The trigger's own choice is newer than the profile its set took over from whoever made it.
  expect(choose({ triggerSet: { approvalProfileId: 'own' }, trigger: ask })).toEqual({ profileId: ask, from: 'trigger' });
  expect(choose({ triggerSet: { approvalProfileId: 'own' } })).toEqual({ profileId: 'own', from: 'none' });
  expect(choose({ triggerSet: { approvalProfileId: 'own', approvalProfileChosen: true }, trigger: null }))
    .toEqual({ profileId: 'own', from: 'trigger' });
  expect(choose({ workflow: 'careful', trigger: null })).toEqual({ profileId: 'careful', from: 'workflow' });
  expect(choose({ step: null, workflow: 'careful', trigger: null })).toEqual({ profileId: null, from: 'step' });
});

it('keeps "ask me" at a trigger, whatever its Workflow, step or trigger set chose later', () => {
  const ask = EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID;
  const choose = resolveWorkflowApprovalProfileSelectionV1;
  const asks = { profileId: ask, from: 'trigger' };
  for (const looser of [null, 'careful']) {
    expect(choose({ workflow: looser, trigger: ask })).toEqual(asks);
    expect(choose({ step: looser, trigger: ask })).toEqual(asks);
    expect(choose({ triggerSet: { approvalProfileId: looser, approvalProfileChosen: true }, trigger: ask })).toEqual(asks);
    // A Run carries its trigger's choice as the profile it was admitted with.
    expect(choose({ step: looser, workflow: looser, admitted: { profileId: ask, from: 'trigger' } })).toEqual(asks);
  }
  // Read only changes nothing at all, so it still counts.
  expect(choose({ step: READ_ONLY_APPROVAL_PROFILE_ID, trigger: ask })).toEqual({ profileId: READ_ONLY_APPROVAL_PROFILE_ID, from: 'step' });
  expect(choose({ workflow: READ_ONLY_APPROVAL_PROFILE_ID, trigger: ask })).toEqual({ profileId: READ_ONLY_APPROVAL_PROFILE_ID, from: 'workflow' });
  // Asked only because nobody chose, any choice counts instead.
  const unasked = { profileId: ask, from: 'outside_start' };
  expect(choose({ strangersCanWrite: true })).toEqual(unasked);
  expect(choose({ strangersCanWrite: true, trigger: null })).toEqual({ profileId: null, from: 'trigger' });
  expect(choose({ strangersCanWrite: true, triggerSet: { approvalProfileId: 'own', approvalProfileChosen: true } })).toEqual({ profileId: 'own', from: 'trigger' });
  expect(choose({ workflow: 'careful', admitted: { profileId: ask, from: 'outside_start' } })).toEqual({ profileId: 'careful', from: 'workflow' });
  expect(choose({ admitted: { profileId: ask, from: 'outside_start' } })).toEqual(unasked);
  // Another start of the same Workflow keeps the Workflow's own choice.
  expect(choose({ workflow: 'careful', admitted: { profileId: 'own', from: 'none' } })).toEqual({ profileId: 'careful', from: 'workflow' });
});

it('uses the saved trigger-set Ask for fresh work in authoring and in the admitted Run', () => {
  const ask = EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID;
  const choose = resolveWorkflowApprovalProfileSelectionV1;
  const admission = { triggerSet: { approvalProfileId: ask, approvalProfileChosen: true as const }, trigger: null };
  const admitted = choose(admission);
  expect(admitted).toEqual({ profileId: ask, from: 'trigger' });
  for (const authored of [{ workflow: 'chosen' }, { step: null }]) {
    expect(choose({ ...admission, ...authored })).toEqual(choose({ admitted, ...authored }));
    expect(choose({ ...admission, ...authored, writesIntoExistingSession: true })).toEqual(choose(authored));
  }
  expect(choose({ ...admission, step: READ_ONLY_APPROVAL_PROFILE_ID })).toEqual({ profileId: READ_ONLY_APPROVAL_PROFILE_ID, from: 'step' });
  expect(choose({ triggerSet: { approvalProfileId: ask }, workflow: 'chosen' })).toEqual({ profileId: 'chosen', from: 'workflow' });
});

describe('approval profile overlay', () => {
  const account = normalizeActionsSettingsV1({
    v: 1,
    actions: {
      'deployments.deploy': {
        approvalRequiredSurfaces: ['agent'],
        disabledPlacements: ['session_header'],
      },
      'session.list': { disabledSurfaces: ['mcp'] },
    },
    approvalWaivedSurfaces: { 'session.stop': ['agent'] },
  });
  const careful = ApprovalProfileV1Schema.parse({
        id: 'careful',
        name: 'Careful agent',
        actions: {
          'deployments.deploy': { approvalRequiredSurfaces: [] },
          'session.stop': { approvalRequiredSurfaces: ['agent'] },
          'review.start': { disabledSurfaces: ['agent'] },
        },
        approvalWaivedSurfaces: { 'deployments.deploy': ['agent'] },
  });
  const rows = [{ id: careful.id, profile: careful, access: 'owner' as const,
    revision: { headerVersion: 1, bodyVersion: 1 } }];

  it("replaces only the profile Actions' policy rows and keeps Account placements", () => {
    const merged = applyApprovalProfileOverlayV1(account, careful);
    expect(merged.actions['deployments.deploy']).toMatchObject({
      approvalRequiredSurfaces: [],
      disabledSurfaces: [],
      disabledPlacements: ['session_header'],
    });
    expect(merged.approvalWaivedSurfaces?.['deployments.deploy']).toEqual([
      'agent',
    ]);
    // A profile row without a waiver list drops the Account waiver for that Action.
    expect(merged.actions['session.stop']?.approvalRequiredSurfaces).toEqual([
      'agent',
    ]);
    expect(merged.approvalWaivedSurfaces?.['session.stop']).toBeUndefined();
    expect(merged.actions['review.start']?.disabledSurfaces).toEqual(['agent']);
    // Actions the profile does not name keep the Account row untouched.
    expect(merged.actions['session.list']).toBe(
      account.actions['session.list'],
    );
  });

  it('stores only policy fields on a profile row', () => {
    expect(ApprovalProfileV1Schema.safeParse({
          id: 'p',
          name: 'P',
          actions: {
            'session.list': {
              enabled: false,
              enabledPlacements: ['agent_input_chips'],
              toolExposureModes: { agent: 'direct' },
            },
          },
    }).success).toBe(false);
  });

  it('settles a deleted or legacy built-in reference as missing, never a stricter or looser built-in', () => {
    for (const id of [
      'deleted',
      'builtin:full-trust',
      'builtin:read-propose',
    ]) {
      expect(bindApprovalProfileV1(rows, id)).toEqual({
        profile: null,
        resolution: { status: 'missing', requestedId: id },
      });
    }
    expect(bindApprovalProfileV1(rows, 'careful')).toEqual({
      profile: careful,
      resolution: { status: 'available', requestedId: 'careful' },
    });
  });

  it('settles a stored pre-overlay profile as missing instead of an available empty overlay', () => {
    expect(ApprovalProfileV1Schema.safeParse({ id: 'strict', name: 'Strict', defaultMode: 'require',
      categories: { danger: 'require' } }).success).toBe(false);
    expect(bindApprovalProfileV1(rows, 'strict')).toEqual({
      profile: null,
      resolution: { status: 'missing', requestedId: 'strict' },
    });
    expect(resolveProfiledActionsSettingsV1(account, 'strict')).toEqual({
      settings: account,
      profile: { status: 'missing', requestedId: 'strict' },
    });
  });

  it('uses only the stored Session choice, including an explicit null or a missing choice', () => {
    const stored = { approvalProfileId: 'other', machineId: 'machine-a' };
    const cleared = { approvalProfileId: null, machineId: 'machine-a' };
    const missing = { approvalProfileId: undefined, machineId: 'machine-a' };
    expect(resolveSessionApprovalProfileReferenceV1(stored)).toBe('other');
    expect(resolveSessionApprovalProfileReferenceV1(cleared)).toBeNull();
    expect(resolveSessionApprovalProfileReferenceV1(missing)).toBeNull();
    expect(resolveSessionApprovalProfileReferenceV1({})).toBeNull();
  });

  it('round-trips the per-Account Machine defaults and drops malformed rows', () => {
    expect(
      normalizeActionsSettingsV1({
        v: 1,
        machineApprovalProfiles: { m: 'careful' },
      }).machineApprovalProfiles,
    ).toEqual({ m: 'careful' });
    expect(
      normalizeActionsSettingsV1({ v: 1, machineApprovalProfiles: { m: 4 } })
        .machineApprovalProfiles,
    ).toBeUndefined();
  });

  it('enforces scoped sessionAttention auto-decision bounds with allowDanger defaulting to false', () => {
    const safeQuestionsOnly = ApprovalProfileV1Schema.parse({
      id: 'safe-questions',
      name: 'Auto-answer safe questions',
      actions: {
        'session.user_action.answer': {
          sessionAttention: {
            allowedAttentionKinds: ['decision'],
          },
        },
        'session.permission.respond': {
          sessionAttention: {
            allowedAttentionKinds: ['approval'],
          },
        },
      },
    });

    // Safe question answer is allowed under the profile.
    expect(evaluateApprovalProfileSessionAttentionAutoDecisionV1({
      profile: safeQuestionsOnly,
      actionId: 'session.user_action.answer',
      attentionKind: 'decision',
      safety: 'safe',
    })).toEqual({ allowed: true });

    // Non-matching attention kind is refused.
    expect(evaluateApprovalProfileSessionAttentionAutoDecisionV1({
      profile: safeQuestionsOnly,
      actionId: 'session.user_action.answer',
      attentionKind: 'blocked',
      safety: 'safe',
    })).toEqual({ allowed: false, reason: 'attention_kind_not_allowed' });

    // Danger-class approvals are refused when allowDanger is omitted (defaults to false).
    expect(evaluateApprovalProfileSessionAttentionAutoDecisionV1({
      profile: safeQuestionsOnly,
      actionId: 'session.permission.respond',
      attentionKind: 'approval',
      safety: 'danger',
    })).toEqual({ allowed: false, reason: 'danger_requires_explicit_rule' });

    // Safe deny/abort on permission.respond is allowed when attentionKind matches.
    expect(evaluateApprovalProfileSessionAttentionAutoDecisionV1({
      profile: safeQuestionsOnly,
      actionId: 'session.permission.respond',
      attentionKind: 'approval',
      safety: 'safe',
    })).toEqual({ allowed: true });

    // Explicit allowDanger: true permits danger approval for the matching kind.
    const explicitDanger = ApprovalProfileV1Schema.parse({
      id: 'explicit-danger',
      name: 'Explicit danger approval',
      actions: {
        'session.permission.respond': {
          sessionAttention: {
            allowedAttentionKinds: ['approval'],
            allowDanger: true,
          },
        },
      },
    });
    expect(evaluateApprovalProfileSessionAttentionAutoDecisionV1({
      profile: explicitDanger,
      actionId: 'session.permission.respond',
      attentionKind: 'approval',
      safety: 'danger',
    })).toEqual({ allowed: true });

    // Disabled action row is refused even with sessionAttention bounds.
    const disabledAction = ApprovalProfileV1Schema.parse({
      id: 'disabled-attention',
      name: 'Disabled',
      actions: {
        'session.user_action.answer': {
          enabled: false,
          sessionAttention: { allowedAttentionKinds: ['decision'] },
        },
      },
    });
    expect(evaluateApprovalProfileSessionAttentionAutoDecisionV1({
      profile: disabledAction,
      actionId: 'session.user_action.answer',
      attentionKind: 'decision',
      safety: 'safe',
    })).toEqual({ allowed: false, reason: 'action_disabled' });

    // Missing profile or missing sessionAttention rule fails closed.
    expect(evaluateApprovalProfileSessionAttentionAutoDecisionV1({
      profile: null,
      actionId: 'session.user_action.answer',
      attentionKind: 'decision',
      safety: 'safe',
    })).toEqual({ allowed: false, reason: 'no_profile_rule' });

    // Strict schema rejects unknown attention kinds and unknown fields.
    expect(ApprovalProfileV1Schema.safeParse({
      id: 'bad-kind',
      name: 'Bad',
      actions: {
        'session.user_action.answer': {
          sessionAttention: { allowedAttentionKinds: ['unknown'] },
        },
      },
    }).success).toBe(false);
    expect(ApprovalProfileV1Schema.safeParse({
      id: 'bad-key',
      name: 'Bad',
      actions: {
        'session.user_action.answer': {
          sessionAttention: { allowDanger: false, extraField: true },
        },
      },
    }).success).toBe(false);

    // D3-C2-R002: allowedProjectIds bound enforces project scope and survives audience policy edits.
    const projectProfile = ApprovalProfileV1Schema.parse({
      id: 'proj-scoped',
      name: 'Project scoped',
      actions: {
        'session.user_action.answer': {
          sessionAttention: {
            allowedAttentionKinds: ['decision'],
            allowDanger: false,
            allowedProjectIds: ['proj-1'],
          },
        },
      },
    });
    expect(evaluateApprovalProfileSessionAttentionAutoDecisionV1({
      profile: projectProfile,
      actionId: 'session.user_action.answer',
      attentionKind: 'decision',
      safety: 'safe',
      projectId: 'proj-1',
    })).toEqual({ allowed: true });
    expect(evaluateApprovalProfileSessionAttentionAutoDecisionV1({
      profile: projectProfile,
      actionId: 'session.user_action.answer',
      attentionKind: 'decision',
      safety: 'safe',
      projectId: 'proj-2',
    })).toEqual({ allowed: false, reason: 'project_not_allowed' });
    expect(evaluateApprovalProfileSessionAttentionAutoDecisionV1({
      profile: projectProfile,
      actionId: 'session.user_action.answer',
      attentionKind: 'decision',
      safety: 'safe',
    })).toEqual({ allowed: false, reason: 'project_not_allowed' });

    const edited = setApprovalProfileActionPolicyV1(
      normalizeActionsSettingsV1({ v: 1, actions: {} }),
      projectProfile,
      'session.user_action.answer',
      'agent',
      'ask_first',
    );
    expect(edited.actions?.['session.user_action.answer']?.sessionAttention).toEqual({
      allowedAttentionKinds: ['decision'],
      allowDanger: false,
      allowedProjectIds: ['proj-1'],
    });
  });

  it('requires an allowed Project for a scoped question even when the profile omits Project bounds', () => {
    const profile = ApprovalProfileV1Schema.parse({
      id: 'question-scoped',
      name: 'Question scoped',
      actions: {
        'session.user_action.answer': {
          sessionAttention: { allowedAttentionKinds: ['decision'], allowedQuestionKinds: ['wording'] },
        },
      },
    });
    expect(evaluateApprovalProfileSessionAttentionAutoDecisionV1({
      profile,
      actionId: 'session.user_action.answer',
      attentionKind: 'decision',
      safety: 'safe',
      projectId: 'proj-1',
      question: { kind: 'user_action', questionKind: 'wording', questionV1: { lasting: false } },
    })).toEqual({ allowed: false, reason: 'project_not_allowed' });
  });
});
