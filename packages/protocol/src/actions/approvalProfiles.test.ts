import { describe, expect, it } from 'vitest';
import { setApprovalProfileActionPolicyV1 } from './actionAudiencePolicy.js';
import { normalizeActionsSettingsV1 } from './actionSettings.js';
import {
  applyApprovalProfileOverlayV1,
  ApprovalProfileV1Schema,
  evaluateApprovalProfileSessionAttentionAutoDecisionV1,
  loosensOutsideStartV1,
  resolveProfiledActionsSettingsV1,
  resolveSessionApprovalProfileReferenceV1,
} from './approvalProfiles.js';
import { HOME_MONITOR_EVENT_REFS_V1 } from '../deployments/healthCheckV1.js';
import { bindApprovalProfileV1 } from './approvalProfileArtifactV1.js';

it('takes a saved choice for a check the Home runs like one for a schedule, and for any other plugin event as an outside start', () => {
  const choice = { approvalProfileId: null };
  const check = { kind: 'pluginEvent', eventRef: HOME_MONITOR_EVENT_REFS_V1.monitor };
  expect(loosensOutsideStartV1({ kind: 'schedule' }, choice)).toBe(false);
  expect(loosensOutsideStartV1(check, choice)).toBe(false);
  expect(loosensOutsideStartV1({ ...check, eventRef: { ...check.eventRef, pluginId: 'com.acme.lookalike' } }, choice)).toBe(true);
  expect(loosensOutsideStartV1({ ...check, eventRef: { ...check.eventRef, localId: 'webhook' } }, choice)).toBe(true);
  expect(loosensOutsideStartV1({ kind: 'pluginEvent' }, choice)).toBe(true);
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
});
