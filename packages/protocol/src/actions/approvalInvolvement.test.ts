import { describe, expect, it } from 'vitest';

import { resolveActionApprovalRouting } from './actionApprovalPolicy.js';
import { isActionEnabledByActionsSettings, normalizeActionsSettingsV1 } from './actionSettings.js';
import { getActionSpec } from './actionSpecs.js';
import { ASK_ME_APPROVAL_PROFILE_ID, buildAskMeApprovalProfileIdV1 } from './approvalProfileIdV1.js';
import { readSessionApprovalInvolvementV1, resolveProfiledActionsSettingsV1 } from './approvalProfiles.js';
import { bindApprovalProfileV1 } from './approvalProfileArtifactV1.js';

const context = { surface: 'agent', authority: 'account_automation' } as const;

describe('Approval involvement', () => {
  it('asks for an Action that can write under Ask me and respects only the person’s saved waiver', () => {
    const actionId = 'deployments.deploy';
    const route = (settings?: unknown, teamDerived?: true) => resolveActionApprovalRouting({
      actionId, spec: getActionSpec(actionId), settings: normalizeActionsSettingsV1(settings),
      context: { ...context, approvalProfileId: ASK_ME_APPROVAL_PROFILE_ID,
        approvalProfileTeamOrGroupDerived: teamDerived },
    }).required;
    const waiver = { v: 1, approvalWaivedSurfaces: { [actionId]: ['agent'] } };
    expect(route()).toBe(true);
    expect(route(waiver)).toBe(false);
    expect(route(waiver, true)).toBe(true);
    const off = normalizeActionsSettingsV1({ v: 1, actions: { [actionId]: { enabled: false } } });
    const tightened = resolveProfiledActionsSettingsV1(off, ASK_ME_APPROVAL_PROFILE_ID, {
      actionId, askMeActionWrites: true, context,
    });
    expect(isActionEnabledByActionsSettings(actionId, tightened.settings, context)).toBe(false);
  });

  it('honors Allow in this Session only for personal Ask me', () => {
    const actionId = 'deployments.deploy';
    const route = (approvalProfileTeamOrGroupDerived: boolean) => resolveActionApprovalRouting({
      actionId, spec: getActionSpec(actionId), settings: normalizeActionsSettingsV1(undefined),
      context: { ...context, defaultSessionId: 'session', approvalProfileId: ASK_ME_APPROVAL_PROFILE_ID,
        approvalProfileTeamOrGroupDerived,
        sessionApprovalConsents: { sessionId: 'session', rows: [{ actionId, audience: 'agent', mode: 'allowed' }] } },
    }).required;
    expect(route(false)).toBe(false);
    expect(route(true)).toBe(true);
  });

  it('reads the level from the profile and the mode', () => {
    const level = (approvalProfileId: string | null, permissionMode = 'default', approvalProfileTeamOrGroupDerived = false) =>
      readSessionApprovalInvolvementV1({ approvalProfileId, permissionMode, approvalProfileTeamOrGroupDerived });
    expect([level(ASK_ME_APPROVAL_PROFILE_ID), level(buildAskMeApprovalProfileIdV1('team'), 'yolo', true), level(null),
      level('team', 'default', true), level(null, 'safe-yolo'), level('mine'), level(null, 'read-only')])
      .toEqual(['ask', 'ask', 'imp', 'imp', 'own', 'own_rules', 'own_rules']);
    expect(readSessionApprovalInvolvementV1({}, {
      rows: [{ actionId: 'deployments.deploy', audience: 'agent', mode: 'allowed' }],
    })).toBe('own_rules');
  });

  it('keeps the Team rules under Ask me and asks for a write they do not name', () => {
    const named = 'session.status.set_reason';
    const unnamed = 'deployments.deploy';
    const team = { id: 'team', name: 'Team', actions: { [named]: { approvalRequiredSurfaces: ['agent' as const] } } };
    const required = (actionId: typeof named | typeof unnamed, id: string, waived = false) => resolveActionApprovalRouting({
      actionId, spec: getActionSpec(actionId),
      settings: normalizeActionsSettingsV1({ v: 1, approvalWaivedSurfaces: waived ? { [actionId]: ['agent'] } : {} }),
      context: { ...context, approvalProfileId: id, approvalProfileTeamOrGroupDerived: true,
        approvalProfile: bindApprovalProfileV1([{ id: 'team', profile: team }], id) } }).required;
    const ask = buildAskMeApprovalProfileIdV1('team');
    expect([required(named, ask), required(unnamed, ask), required(named, ask, true), required(unnamed, ask, true)])
      .toEqual([true, true, true, false]);
  });

  it('does not waive a Team-given Ask beside a Team profile', () => {
    const actionId = 'session.status.set_reason';
    const result = resolveActionApprovalRouting({
      actionId, spec: getActionSpec(actionId), settings: normalizeActionsSettingsV1({
        v: 1, approvalWaivedSurfaces: { [actionId]: ['agent'] },
      }),
      context: { ...context, approvalProfileId: buildAskMeApprovalProfileIdV1('team', 'team'), approvalProfileTeamOrGroupDerived: true,
        approvalProfile: bindApprovalProfileV1([{ id: 'team', profile: { id: 'team', name: 'Team' } }], buildAskMeApprovalProfileIdV1('team', 'team')) },
    });
    expect(result.required).toBe(true);
  });
});
