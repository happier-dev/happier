import { describe, expect, it } from 'vitest';

import { resolveActionApprovalRouting } from '../../actions/actionApprovalPolicy.js';
import { normalizeActionsSettingsV1 } from '../../actions/actionSettings.js';
import { getActionSpec } from '../../actions/actionSpecs.js';
import { readSessionApprovalConsentActionIdV1 } from '../../actions/sessionApprovalConsentPolicyV1.js';
import { readSessionApprovalInvolvementV1 } from '../../actions/approvalProfiles.js';
import { bindApprovalProfileV1 } from '../../actions/approvalProfileArtifactV1.js';
import { ASK_ME_APPROVAL_PROFILE_ID, parseApprovalProfileIdV1 } from '../../actions/approvalProfileIdV1.js';
import { CUSTOM_ACP_AGENT_CONTRIBUTION_IDENTITY_V1 } from '../../agents/executionTargetV1.js';
import { buildBackendTargetKeyV2 } from '../../backends/targets/backendTargetRefV2.js';
import { LaunchProfileV2Schema, SESSION_PRESET_BODY_VERSION } from '../../profiles/v2/schema.js';
import type { ManagedSessionDefaultsV1 } from '../../teams/managedSessionDefaultsV1.js';
import { projectSessionStartPresetV1, resolveSessionStartV1, type ResolveSessionStartV1Input } from './resolveSessionStartV1.js';

import { projectSessionSpawnStartV1 } from './projectSessionSpawnStartV1.js';

const target = { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } as const;
const routing = { target, key: buildBackendTargetKeyV2(target) };
const start = (choices: Partial<ResolveSessionStartV1Input>) => {
  const resolved = resolveSessionStartV1({ composer: { target: routing }, account: {}, managed: {}, routingFor: () => routing, ...choices });
  if (!resolved.ok) throw new Error(JSON.stringify(resolved.refusal));
  return resolved;
};

describe('start and Preset approval involvement', () => {
  it('keeps the tighter member Ask ahead of a shared Project Own', () => {
    const result = start({ managed: {
      memberDefaults: { settings: { approvalInvolvement: 'ask' } },
      projectDefaults: { settings: { approvalInvolvement: 'own' }, permissionModeByAgentTargetKey: { [routing.key]: 'yolo' } },
    } });
    expect(result.fields).toMatchObject({ approvalProfileId: ASK_ME_APPROVAL_PROFILE_ID, permissionMode: 'default' });
  });

  describe.each([
    ['another bundled Agent', { kind: 'agent', identity: { pluginId: 'happier.agent.cursor', localId: 'cursor' } }],
    ['an ACP Agent of one’s own', { kind: 'agent', identity: CUSTOM_ACP_AGENT_CONTRIBUTION_IDENTITY_V1, definitionId: 'review-bot' }],
  ] as const)('for %s', (_name, agentTarget) => {
    const route = { target: agentTarget, key: buildBackendTargetKeyV2(agentTarget) };
    const begin = (choices: Partial<ResolveSessionStartV1Input>) => start({ composer: { target: route }, routingFor: () => route, ...choices });
    const own = { approvalInvolvement: 'own' } as const;

    it('gives every level its mode and no profile to Run on its own', () => {
      const modes = (['ask', 'imp', 'own'] as const).map(approvalInvolvement => begin({ composer: { target: route, settings: { approvalInvolvement } } }).fields);
      expect(modes.map(({ permissionMode, approvalProfileId }) => [permissionMode, approvalProfileId]))
        .toEqual([['default', ASK_ME_APPROVAL_PROFILE_ID], ['default', undefined], ['safe-yolo', undefined]]);
    });

    it('lets a chosen mode, a Read only parent and a locked organization policy win', () => {
      expect(begin({ composer: { target: route, permissionMode: 'read-only', settings: own } }).fields.permissionMode).toBe('read-only');
      expect(begin({ parent: { target: route, permissionCeiling: 'read-only' }, managed: { memberDefaults: { settings: own } } }).fields.permissionMode).toBe('read-only');
      expect(begin({ composer: { target: route, settings: own },
        managed: { policyDefaults: { organization: 'Org', locked: true, values: { settings: { approvalInvolvement: 'ask' } } } } }).fields)
        .toMatchObject({ approvalProfileId: ASK_ME_APPROVAL_PROFILE_ID, permissionMode: 'default' });
    });
  });

  it('keeps a plain helper at its parent default mode when the saved level is Own', () => {
    const projected = projectSessionSpawnStartV1({ creationKey: 'helper', agentTarget: target }, {
      routingFor: () => routing,
      documents: { parent: { agentTarget: target, permissionMode: 'default' } },
      managed: { memberDefaults: { settings: { approvalInvolvement: 'own' } } },
    });
    if (!projected.ok) throw new Error(JSON.stringify(projected.refusal));
    expect(projected.input.permissionMode).toBe('default');
  });

  it('asks the person when an Agent starts a helper or creates a Preset using just the level', () => {
    const route = (actionId: 'session.spawn_new' | 'launch_profiles.create', input: unknown) =>
      resolveActionApprovalRouting({ actionId, input, spec: getActionSpec(actionId), context: {
        surface: 'agent', authority: 'account_automation', approvalProfileId: ASK_ME_APPROVAL_PROFILE_ID },
        settings: normalizeActionsSettingsV1({ v: 1, approvalWaivedSurfaces: { [actionId]: ['agent'] } }),
      }).required;
    expect(route('session.spawn_new', { startSettings: { approvalInvolvement: 'own' } })).toBe(true);
    const helperAction = 'subagents.delegate.start';
    const helperInput = { startSettings: { approvalInvolvement: 'own' } };
    const helperReview = resolveActionApprovalRouting({
      actionId: helperAction, spec: getActionSpec(helperAction), input: helperInput,
      context: { surface: 'agent', authority: 'account_automation' },
      settings: normalizeActionsSettingsV1({ v: 1, approvalWaivedSurfaces: { [helperAction]: ['agent'] } }),
    });
    expect(helperReview).toMatchObject({ required: true, deciderRequirement: 'person' });
    expect(readSessionApprovalConsentActionIdV1({ ...helperReview, actionId: helperAction, actionArgs: helperInput })).toBeNull();
    expect(route('launch_profiles.create', { profile: { settings: { approvalInvolvement: 'own' } } })).toBe(true);
  });

  it('asks for an unlisted write beside a Team profile at start', () => {
    const result = start({ composer: { target: routing, settings: { approvalInvolvement: 'ask' } },
      managed: { teamDefaults: { team: { approvalProfileId: 'team-policy' }, groups: {} } } });
    const next = { ...result.fields, approvalProfileTeamOrGroupDerived: result.managed.approvalProfileId.teamOrGroupDerived };
    expect(parseApprovalProfileIdV1(next.approvalProfileId)).toEqual({ profileId: 'team-policy', askMe: 'own' });
    const actionId = 'session.status.set_reason';
    const required = (waived: boolean) => resolveActionApprovalRouting({
      actionId, spec: getActionSpec(actionId), settings: normalizeActionsSettingsV1(waived
        ? { v: 1, approvalWaivedSurfaces: { [actionId]: ['agent'] } } : undefined),
      context: { surface: 'agent', authority: 'account_automation', approvalProfileId: next.approvalProfileId,
        approvalProfileTeamOrGroupDerived: next.approvalProfileTeamOrGroupDerived,
        approvalProfile: bindApprovalProfileV1([{ id: 'team-policy', profile: { id: 'team-policy', name: 'Team' } }], next.approvalProfileId!) },
    }).required;
    expect(required(false)).toBe(true);
    expect(required(true)).toBe(false);
    expect(readSessionApprovalInvolvementV1(next)).toBe('ask');
  });

  it('gives the computer that opens the Session the same rules again', () => {
    const team = { primaryTeamId: 'team', teamDefaults: { team: { approvalProfileId: 'team-policy' }, groups: {} } };
    const open = (input: Parameters<typeof projectSessionSpawnStartV1>[0], managed: Parameters<typeof projectSessionSpawnStartV1>[1]['managed']) => {
      const projected = projectSessionSpawnStartV1(input, { routingFor: () => routing, managed });
      if (!projected.ok) throw new Error(JSON.stringify(projected.refusal));
      return projected;
    };
    const chosen = { creationKey: 'ask', agentTarget: target, startSettings: { approvalInvolvement: 'ask' } };
    for (const sender of [team, {}]) {
      const received = open(open(chosen, sender).input, team);
      expect(parseApprovalProfileIdV1(received.fields.approvalProfileId)).toEqual({ profileId: 'team-policy', askMe: 'own' });
      expect(received.managed.approvalProfileId.teamOrGroupDerived).toBe(true);
    }
  });

  it('lets a locked organization level win over the one the start brings', () => {
    const result = start({ composer: { target: routing, settings: { approvalInvolvement: 'own' } },
      managed: { policyDefaults: { organization: 'Org', locked: true, values: { settings: { approvalInvolvement: 'ask' } } } } });
    expect(result.managed.approvalInvolvement).toMatchObject({ value: 'ask', source: 'policy' });
    expect(result.fields.approvalProfileId).toBe(ASK_ME_APPROVAL_PROFILE_ID);
  });

  describe.each([['ask', 'default'], ['imp', 'default'], ['own', 'safe-yolo']] as const)('under a locked organization level %s', (level, limit) => {
    const policy = (values: ManagedSessionDefaultsV1 = {}) => ({ policyDefaults: { organization: 'Org', locked: true,
      values: { ...values, settings: { approvalInvolvement: level } } } });
    const actionId = 'session.status.set_reason';
    const savedAllowedAnswers = ({ fields, managed }: ReturnType<typeof start>) => !resolveActionApprovalRouting({
      actionId, spec: getActionSpec(actionId), settings: normalizeActionsSettingsV1({ v: 1, approvalWaivedSurfaces: { [actionId]: ['agent'] } }),
      context: { surface: 'agent', authority: 'account_automation', approvalProfileId: fields.approvalProfileId,
        approvalProfileTeamOrGroupDerived: managed.approvalProfileId.teamOrGroupDerived,
        ...(fields.approvalProfileId ? { approvalProfile: bindApprovalProfileV1([{ id: 'mine', profile: { id: 'mine', name: 'Mine' } }], fields.approvalProfileId) } : {}) },
    }).required;

    it.each([
      ['Read only', { permissionMode: 'read-only' }, 'read-only', null],
      ['Plan', { permissionMode: 'plan' }, 'plan', null],
      ['a freer mode', { permissionMode: 'yolo' }, limit, null],
      ['nothing', {}, limit, null],
      ['the Read only profile', { approvalProfileId: 'builtin:read_only' }, limit, 'builtin:read_only'],
      ['a profile of one’s own', { approvalProfileId: 'mine' }, limit, 'mine'],
    ] as const)('keeps what was chosen when it is stricter: %s', (_name, chosen, permissionMode, profileId) => {
      const result = start({ composer: { target: routing, ...chosen }, managed: policy() });
      expect(result.fields.permissionMode).toBe(permissionMode);
      expect(parseApprovalProfileIdV1(result.fields.approvalProfileId)).toMatchObject({ profileId });
      expect(parseApprovalProfileIdV1(result.fields.approvalProfileId).askMe !== undefined).toBe(level === 'ask');
      if (level === 'ask') expect(savedAllowedAnswers(result)).toBe(false);
    });

    it('keeps a nearer saved Read only and a Team profile', () => {
      const result = start({ managed: { ...policy(), memberDefaults: { permissionModeByAgentTargetKey: { [routing.key]: 'read-only' } },
        teamDefaults: { team: { approvalProfileId: 'team-policy' }, groups: {} } } });
      expect(result.fields.permissionMode).toBe('read-only');
      expect(parseApprovalProfileIdV1(result.fields.approvalProfileId)).toEqual({ profileId: 'team-policy', ...(level === 'ask' ? { askMe: 'team' } : {}) });
      expect(result.managed.approvalProfileId.teamOrGroupDerived).toBe(true);
    });

    it('still sets the mode and the profile the organization names itself', () => {
      const result = start({ composer: { target: routing, permissionMode: 'read-only', approvalProfileId: 'mine' },
        managed: policy({ approvalProfileId: 'org-profile', permissionModeByAgentTargetKey: { [routing.key]: 'yolo' } }) });
      expect(result.fields).toMatchObject({ permissionMode: 'yolo', approvalProfileId: 'org-profile' });
      expect(result.managed.approvalProfileId.teamOrGroupDerived).toBe(false);
    });
  });

  it('sends the v0.3 request when nobody chose a level', () => {
    const input = { creationKey: 'empty', agentTarget: target };
    const projected = projectSessionSpawnStartV1(input, { routingFor: () => routing, managed: {} });
    if (!projected.ok) throw new Error(JSON.stringify(projected.refusal));
    expect(JSON.stringify({ input: projected.input, provenance: projected.provenance }))
      .toBe(JSON.stringify({ input, provenance: { target: 'composer', model: 'none', permission: 'none', approval: 'none', placement: 'none' } }));
    const profiled = { approvalProfileId: 'personal', ...input };
    const custom = projectSessionSpawnStartV1(profiled, { routingFor: () => routing, managed: {} });
    if (!custom.ok) throw new Error(JSON.stringify(custom.refusal));
    expect(JSON.stringify(custom.input)).toBe(JSON.stringify(profiled));
    expect(readSessionApprovalInvolvementV1({})).toBe('imp');
    expect(readSessionApprovalInvolvementV1({ approvalProfileId: null, permissionMode: 'default' })).toBe('imp');
  });

  it('keeps an explicit profile or mode and recognizes ordinary defaults', () => {
    const starts = [
      { account: { approvalProfileId: 'saved' } },
      { account: { approvalProfileId: null } },
      { account: { permissionMode: 'default' } },
      { composer: { target: routing, permissionMode: 'read-only' } },
      { managed: { teamDefaults: { team: { approvalProfileId: 'team' }, groups: {} } } },
    ] satisfies Partial<ResolveSessionStartV1Input>[];
    expect(starts.map(choices => readSessionApprovalInvolvementV1(start(choices).fields)))
      .toEqual(['own_rules', 'imp', 'imp', 'own_rules', 'own_rules']);
    expect(start(starts[0]!).fields.approvalProfileId).toBe('saved');
    expect(start(starts[1]!).fields.approvalProfileId).toBeNull();
    expect(start(starts[2]!).fields.permissionMode).toBe('default');
    expect(start(starts[3]!).fields.permissionMode).toBe('read-only');
    expect(start(starts[4]!).fields.approvalProfileId).toBe('team');
  });

  it('keeps the App’s authored mode alongside imp and reads imp with the usual mode', () => {
    for (const permissionMode of ['default', 'read-only'] as const) {
      const projected = projectSessionSpawnStartV1({
        creationKey: 'app-start', agentTarget: target, permissionMode, startSettings: { approvalInvolvement: 'imp' },
      }, { routingFor: () => routing, managed: {} });
      if (!projected.ok) throw new Error(JSON.stringify(projected.refusal));
      expect(projected.input.permissionMode).toBe(permissionMode);
      expect(projected.input.approvalProfileId).toBeUndefined();
      if (permissionMode === 'default') {
        expect(readSessionApprovalInvolvementV1({
          permissionMode: projected.input.permissionMode,
        })).toBe('imp');
      }
    }
  });

  it('keeps an inherited Team Ask with the person’s default Own checks', () => {
    const result = start({ managed: {
      primaryTeamId: 'team',
      memberDefaults: { settings: { approvalInvolvement: 'own' } },
      teamDefaults: { team: { approvalProfileId: ASK_ME_APPROVAL_PROFILE_ID }, groups: {} },
    } });
    expect(result.fields).toMatchObject({ approvalProfileId: ASK_ME_APPROVAL_PROFILE_ID, permissionMode: 'safe-yolo' });
    expect(result.managed.approvalProfileId.teamOrGroupDerived).toBe(true);
  });

  it('preserves a nearer Preset Read only mode and captures an explicitly picked level ahead of the Preset', () => {
    const preset = projectSessionStartPresetV1(LaunchProfileV2Schema.parse({
      v: SESSION_PRESET_BODY_VERSION, id: 'preset', name: 'Preset', createdAt: 1, updatedAt: 1,
      defaultPermissionModeByTargetKey: { [routing.key]: 'read-only' }, settings: { approvalInvolvement: 'ask' },
    }));
    expect(start({ preset, managed: { memberDefaults: { settings: { approvalInvolvement: 'own' } } } }).fields)
      .toMatchObject({ permissionMode: 'read-only', approvalProfileId: ASK_ME_APPROVAL_PROFILE_ID });
    expect(start({ preset, composer: { target: routing, settings: { approvalInvolvement: 'imp' } } }).fields)
      .toMatchObject({ permissionMode: 'default', approvalInvolvement: 'imp' });
  });

  it('inherits the starter’s level for another Agent unless the helper chooses one', () => {
    const claude = { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } as const;
    const parent = { target: routing, approvalProfileId: ASK_ME_APPROVAL_PROFILE_ID } as const;
    const managed = { memberDefaults: { settings: { approvalInvolvement: 'imp' } } };
    expect(start({ parent, managed, composer: { target: routing, settings: { approvalInvolvement: 'own' } } }).fields)
      .toMatchObject({ approvalInvolvement: 'own', permissionMode: 'safe-yolo' });
    const claudeRouting = { target: claude, key: buildBackendTargetKeyV2(claude) };
    expect(start({ parent, managed, composer: { target: claudeRouting },
      routingFor: key => key === routing.key ? routing : key === claudeRouting.key ? claudeRouting : undefined,
    }).fields.approvalInvolvement).toBe('ask');
  });
});
