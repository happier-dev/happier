import { describe, expect, it } from 'vitest';
import { getActionSpec, listActionSpecs, listVoiceToolActionSpecs } from './actionSpecs.js';
import { NOTIFICATION_CONFIGURATION_ACTION_IDS } from './notificationConfigurationActionIds.js';

// These families are the Coordination program's public Action corridor. Other
// product families retain their own surface policy and are outside this lane.
const programAction = /^(follow\.|discussion\.|workflow\.|doc\.|artifact\.|memory\.|boards\.|inbox\.|approval\.request\.|session\.(message\.|messages\.recent\.get$|transcript\.get$|target\.|targets\.|status\.|work\.|update\.|delivery\.|exchange\.|coordinator\.|manager\.|attention\.|read_state\.|trigger\.|board\.|needs_you\.|open$|handoff$|spawn_new$|turn\.cancel$|stop$|wait\.idle$|bot\.set$|memory\.set$|context\.update$|permission\.respond$|user_action\.answer$))/;
const personOnly = new Set([
  'doc.edit.accept', 'doc.edit.decline',
]);
// These entry contracts retain no Voice executor. Voice permission/approval
// decisions instead use the trusted host delegation governed by voice.canApproveRequests.
// Reactions are the person's own press in the app.
const nonVoice = new Set(['artifact.export', 'inbox.notice.dismiss',
  'session.message.reaction.mutate', 'discussion.reaction.mutate']);

describe('Coordination Voice parity', () => {
  it('demonstrates an inline ask and a typed pass through the actual Voice Action schemas', () => {
    const send = getActionSpec('session.message.send');
    const reply = getActionSpec('session.message.reply');
    const askInput = JSON.parse(send.examples?.voice?.argsExample ?? '{}');
    const passInput = JSON.parse(reply.examples?.voice?.argsExample ?? '{}');
    expect(askInput).toMatchObject({ reply: 'wait' });
    expect(passInput).toMatchObject({ requestLocalId: expect.any(String), reply: { kind: 'pass' } });
    expect(send.inputSchema.safeParse(askInput).success).toBe(true);
    expect(reply.inputSchema.safeParse(passInput).success).toBe(true);
  });

  it('binds the remaining operational and mounted-client Actions through the Voice catalog', () => {
    const tools = new Set(listVoiceToolActionSpecs().map(spec => spec.id));
    const specs = listActionSpecs().filter(spec => /^(session\.tags\.|session\.list\.view\.|discussion\.list\.view\.|machines\.agents\.signIn\.|connectedServices\.authentication\.)/.test(spec.id)
      || [...NOTIFICATION_CONFIGURATION_ACTION_IDS, 'session.pending.action.set', 'session.role.set', 'workflow.discussion.round.project', 'projects.list'].includes(spec.id));
    expect(specs.length).toBeGreaterThan(20);
    for (const spec of specs) {
      expect(spec.surfaces.voice, spec.id).toBe(true);
      expect(spec.bindings?.voiceClientToolName, spec.id).toBeTruthy();
      expect(tools.has(spec.id), spec.id).toBe(true);
    }
    for (const id of ['notifications.desktop.permission.request', 'notifications.push.permission.request'] as const) {
      expect(getActionSpec(id).approvalPolicy?.agentDefault, id).toBe('authority');
    }
    expect(getActionSpec('connectedServices.authentication.submitManual').approvalInputCustody).toBe('live_only');
  });

  it('keeps the Coordination Voice cohort discoverable and preserves declared exclusions', () => {
    const tools = new Set(listVoiceToolActionSpecs().map(spec => spec.id));
    const gaps = listActionSpecs().filter(spec => programAction.test(spec.id) && spec.surfaces.ui && !personOnly.has(spec.id) && !nonVoice.has(spec.id))
      .filter(spec => !spec.surfaces.voice || !spec.bindings?.voiceClientToolName || !tools.has(spec.id))
      .map(spec => spec.id);
    expect(gaps).toEqual([]);
    for (const id of personOnly) {
      const spec = listActionSpecs().find(candidate => candidate.id === id)!;
      expect(spec.requiredAuthority, id).toBe('present_user');
      expect(spec.surfaces.voice, id).toBe(false);
      expect(tools.has(spec.id), id).toBe(false);
    }
    for (const id of nonVoice) {
      const spec = listActionSpecs().find(candidate => candidate.id === id)!;
      expect(spec.surfaces.voice, id).toBe(false);
      expect(tools.has(spec.id), id).toBe(false);
    }
  });

  it('retains each operation’s approval default and authority when exposed to Voice', () => {
    expect(getActionSpec('workflow.run.pause').approval).toEqual({ result: 'optional', flow: 'deferred' });
    expect(getActionSpec('workflow.run.get').approval).toEqual({ result: 'required' });
    expect(getActionSpec('workflow.definition.delete').safety).toBe('danger');
    expect(getActionSpec('boards.apply').approval).toEqual({ result: 'required' });
    expect(getActionSpec('approval.request.create').approval).toEqual({ result: 'none' });
    expect(getActionSpec('workflow.run.pause').requiredAuthority).toBe('account_automation');
    expect(getActionSpec('workflow.run.invocations.complete_review').surfaces.voice).toBe(true);
    expect(getActionSpec('workflow.run.invocations.complete_review').bindings?.voiceClientToolName).toBe('workflow_run_invocations_complete_review');
    expect(getActionSpec('workflow.run.invocations.complete_review').approvalPolicy).toMatchObject({ agentDefault: 'authority', requiredSurfaces: ['voice'] });
    expect(getActionSpec('session.permission.respond').requiredAuthority).toBe('account_automation');
    expect(getActionSpec('session.permission.respond').approvalPolicy).toMatchObject({ agentDefault: 'authority', requiredSurfaces: ['mcp', 'plugin'] });
  });

  it('exposes all 84 audited UI Actions across UI, Agent, MCP, CLI, and Voice', () => {
    const auditedUiActionIds = [
      'workflow.discussion.round.project', 'workflow.authoring.conversation.bind',
      'workflow.authoring.draft.get', 'workflow.authoring.draft.edit', 'workflow.authoring.draft.undo',
      'workflow.authoring.draft.redo', 'workflow.authoring.draft.save', 'workflow.authoring.draft.discard',
      'workflow.run.review.draft.set', 'workflow.trigger.test', 'workflow.starters.list',
      'workflow.starters.resolve', 'workflow.library.view.get', 'workflow.library.view.set',
      'workflow.library.view.reset', 'workflow.run.view.get', 'workflow.run.view.set', 'workflow.run.view.reset',
      'session.list.view.get', 'session.list.view.set', 'session.list.view.reset',
      'actions.policy.get', 'actions.policy.set', 'actions.policy.reset',
      'projects.sources.list', 'projects.sources.update',
      'artifact.access.grants.list', 'artifact.access.grants.set', 'artifact.access.grants.remove',
      'home.policy.set', 'teams.policy.set', 'launch_profiles.read', 'launch_profiles.search',
      'deployments.environments.list', 'workflow.subjects.list', 'workflow.validate', 'workflow.run.start',
      'workflow.activity.list', 'workflow.run.list', 'workflow.run.summaries', 'workflow.run.get',
      'workflow.run.wait', 'workflow.run.read_state.set', 'workflow.run.pause', 'workflow.run.resume',
      'workflow.run.cancel', 'workflow.run.invocations.list', 'workflow.run.invocations.get',
      'workflow.run.invocations.retry', 'workflow.run.delete', 'workflow.run.invocations.publish_draft',
      'workflow.run.invocations.complete_review', 'workflow.definition.list', 'workflow.definition.get',
      'workflow.definition.create', 'workflow.definition.update', 'workflow.definition.edit',
      'workflow.definition.delete', 'workflow.definition.import', 'workflow.definition.export',
      'workflow.definition.capture', 'workflow.trigger.list', 'workflow.trigger.add',
      'workflow.trigger.update', 'workflow.trigger.remove', 'workflow.trigger.run_now', 'workflow.events.list',
      'action.spec.search', 'action.spec.get', 'action.options.resolve',
      'projects.sessionDefaults.get', 'projects.organization.update', 'projects.list',
      'machines.list', 'machines.agents.list', 'agents.models.list', 'session.approval_profile.set',
      'session.list', 'ui.current_context.read', 'ui.current_context.command.invoke',
      'approval.request.list', 'approval.request.get', 'approval.request.create', 'approval.request.decide',
    ] as const;
    expect(auditedUiActionIds).toHaveLength(84);
    const voiceTools = new Set(listVoiceToolActionSpecs().map(spec => spec.id));
    for (const id of auditedUiActionIds) {
      const spec = getActionSpec(id);
      for (const surface of ['ui', 'agent', 'mcp', 'cli', 'voice'] as const) {
        expect(spec.surfaces[surface], `${id}:${surface}`).toBe(true);
      }
      expect(spec.bindings?.voiceClientToolName, id).toBeTruthy();
      expect(voiceTools.has(id), id).toBe(true);
    }
  });
});
