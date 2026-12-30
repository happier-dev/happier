import { describe, expect, it } from 'vitest';
import { pluginActionRequiresPresentUserIntent, PluginActionContributionV2Schema } from '@happier-dev/protocol';
import { compilePluginJsonSchema, isValidPluginJsonSchemaValue } from '@happier-dev/protocol';
import { PluginEventAutomationSetupResultV1Schema } from '@happier-dev/plugin-sdk/events';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { assertTriageSourceContributionV1 } from '@happier-dev/triage-protocol/testing/v1';
import { TriageListScopeUnitsResultV1Schema, TriageScanResultV1Schema, TriageTaskWriteResultV1Schema } from '@happier-dev/triage-protocol/v1';
import { runTriageScanPass } from '../../triage/src/projection/scanPass.js';
import { LINEAR_PLUGIN } from './manifest.js';
import { LINEAR_ACTIONS, LINEAR_CREATE_FIELDS } from './contracts.js';
import { LINEAR_AUTOMATION_EVENT_IDS } from './automationEvents.js';
import { account, host, instance, issue, page } from './fixtures.test-support.js';

describe('public Linear source composition', () => {
  const automationTeam = { id: '72b2a2dc-6f4f-4423-9d34-24b5bd10634a', name: 'Engineering', key: 'ENG' };
  const assigneeId = 'aacdca22-6266-4c0a-ab3c-8fa70a26765c';
  const setupInput = { credentialRef: account, teamId: automationTeam.id,
    allowedActorIds: ['b5ea5f1f-8adc-4f52-b4bd-ab4e84cf51ba'] };

  function automationSource(kind: keyof typeof LINEAR_AUTOMATION_EVENT_IDS) {
    const event = LINEAR_PLUGIN.manifest.contributes.events.find(({ id }) => id === LINEAR_AUTOMATION_EVENT_IDS[kind]);
    if (event?.kind !== 'event' || !event.automation) throw new Error('Expected a Linear Automation Event');
    return event.automation.source;
  }

  it.each(['ui', 'agent', 'cli'] as const)('rejects assignment setup without an assignee from %s before reading Linear', async (surface) => {
    const h = host(() => ({ team: automationTeam }));
    const kit = await createPluginTestkit({ manifest: LINEAR_PLUGIN.manifest, module: LINEAR_PLUGIN, services: h.context.services });
    try {
      await expect(kit.invokeAction(automationSource('issueAssigned').setupActionRef.localId, setupInput, { surface }))
        .rejects.toMatchObject({ code: 'plugin_action_input_schema_invalid' });
      expect(h.request).not.toHaveBeenCalled();
    } finally { await kit.dispose(); }
  });

  it('accepts a selected assignment and an assignee-free mention under their saved-source declarations', async () => {
    const h = host(({ operationName, variables }) => {
      expect(operationName).toBe('LinearAutomationTeam');
      expect(variables).toEqual({ id: automationTeam.id });
      return { team: automationTeam };
    });
    const kit = await createPluginTestkit({ manifest: LINEAR_PLUGIN.manifest, module: LINEAR_PLUGIN, services: h.context.services });
    try {
      const assignment = automationSource('issueAssigned');
      const mention = automationSource('commentMentioned');
      const configured = PluginEventAutomationSetupResultV1Schema.parse(await kit.invokeAction(
        assignment.setupActionRef.localId, { ...setupInput, assigneeId }, { surface: 'cli' }));
      const mentioned = PluginEventAutomationSetupResultV1Schema.parse(await kit.invokeAction(
        mention.setupActionRef.localId, setupInput, { surface: 'ui' }));
      const validateAssignment = compilePluginJsonSchema(assignment.sourceConfigSchema);
      const validateMention = compilePluginJsonSchema(mention.sourceConfigSchema);
      expect(configured.sourceConfig).toMatchObject({ assigneeId });
      expect(isValidPluginJsonSchemaValue(validateAssignment, configured.sourceConfig)).toBe(true);
      expect(mentioned.sourceConfig).not.toHaveProperty('assigneeId');
      expect(isValidPluginJsonSchemaValue(validateMention, mentioned.sourceConfig)).toBe(true);
      expect(isValidPluginJsonSchemaValue(validateAssignment, mentioned.sourceConfig)).toBe(false);
    } finally { await kit.dispose(); }
  });

  it('lists Account-configured issue subjects through the declared safe read Action', async () => {
    const h = host(({ operationName, variables }) => operationName === 'LinearViewer' ? { viewer: { id: 'viewer-1' } }
      : { issues: variables.after ? page([{ ...issue, id: 'issue-2', identifier: 'ENG-124' }]) : page([issue], true, 'next') });
    const kit = await createPluginTestkit({ manifest: LINEAR_PLUGIN.manifest, module: LINEAR_PLUGIN, services: {
      ...h.context.services,
      actions: { ...h.context.services.actions, execute: async () => ({ kind: 'read', status: 'complete', instances: [
        { v: 1, lifecycle: 'active', configured: instance },
        { v: 1, lifecycle: 'retired', configured: { ...instance, instance: { ...instance.instance, sourceInstanceId: '22222222-2222-4222-8222-222222222222' } } },
      ] }) },
    } });
    try {
      const kind = LINEAR_PLUGIN.manifest.contributes.subjectKinds?.find(entry => entry.id === 'issue');
      expect(kind).toBeDefined();
      if (!kind) throw new Error('Missing Linear issue subjects');
      const first = await kit.invokeAction(kind.listAction, { limit: 1 });
      expect(first).toMatchObject({ items: [{ identity: { kindId: 'issue', collisionScope: 'linear', entryId: issue.id }, label: expect.stringContaining('ENG-123') }], nextCursor: expect.any(String) });
      if (!first || typeof first !== 'object' || Array.isArray(first) || typeof first.nextCursor !== 'string') throw new Error('Missing issue cursor');
      expect(await kit.invokeAction(kind.listAction, { limit: 1, cursor: first.nextCursor })).toMatchObject({
        items: [{ identity: { kindId: 'issue', collisionScope: 'linear', entryId: 'issue-2' } }], nextCursor: null,
      });
      expect(h.request).toHaveBeenCalledTimes(3);
    } finally { await kit.dispose(); }
  });

  it('takes a person’s own press as the yes for every Linear change, and still asks everybody else', () => {
    const asks = (id: string, surface: string, authority?: 'present_user') => {
      const action = LINEAR_PLUGIN.manifest.contributes.actions?.find(value => value.id === id);
      if (!action) throw new Error(`Missing Action: ${id}`);
      return pluginActionRequiresPresentUserIntent(PluginActionContributionV2Schema.parse(action), surface, {}, authority);
    };
    const direct = [LINEAR_ACTIONS.create, LINEAR_ACTIONS.edit, LINEAR_ACTIONS.transition, LINEAR_ACTIONS.comment];
    expect(direct.filter(id => asks(id, 'ui', 'present_user'))).toEqual([]);
    expect(direct.filter(id => !asks(id, 'agent') || !asks(id, 'ui'))).toEqual([]);
  });
  it('advertises only approval facts supported by the Linear create write', () => {
    const declared = LINEAR_PLUGIN.manifest.contributes.actions?.find(action => action.id === LINEAR_ACTIONS.create);
    const facts = declared?.confirmation?.inputFields ?? [];
    expect(facts.map(fact => fact.path)).toEqual([
      'instance.locator.displayLabel', 'kindId', ...LINEAR_CREATE_FIELDS.map(field => `fields.${field}`),
    ]);
    expect(facts.every(fact => Boolean(fact.title))).toBe(true);
  });
  it('lists searchable, paged teams through the safe registered source role and projects configuration without HTTP', async () => {
    const h = host(({ operationName, variables }) => {
      expect(operationName).toBe('LinearTeams');
      expect(variables.filter).toEqual({ or: [{ name: { containsIgnoreCase: 'ops' } }, { key: { containsIgnoreCase: 'ops' } }] });
      return { teams: variables.after ? page([{ id: 'team-3', name: 'Ops Europe', key: 'OPE' }])
        : page([{ id: 'team-2', name: 'Operations', key: 'OPS' }], true, 'teams-next') };
    });
    const kit = await createPluginTestkit({ manifest: LINEAR_PLUGIN.manifest, module: LINEAR_PLUGIN, services: h.context.services });
    const draft = { v: 1, binding: instance.binding, localInstanceKey: 'linear', keyStability: 'stable',
      configuration: { v: 1, token: JSON.stringify({ v: 1, involvement: 'mine', teams: { kind: 'selected', unitIds: ['team-2'] },
        teamUnits: [{ id: 'team-2', label: 'Operations', secondaryText: 'OPS', collisionScope: 'untrusted-team-scope' }] }) }, locator: { v: 1, displayLabel: 'Linear workspace' } };
    try {
      const contribution = LINEAR_PLUGIN.manifest.contributes.targetedPluginContributions[0]!;
      expect(contribution.operations.listScopeUnits).toBeTypeOf('string');
      const action = contribution.operations.listScopeUnits!;
      const configured = TriageListScopeUnitsResultV1Schema.parse(await kit.invokeAction(action, { v: 1, draft, mode: 'configured' }));
      expect(configured).toEqual({ kind: 'page', status: 'complete', selection: { kind: 'selected', unitIds: ['team-2'] },
        units: [{ id: 'team-2', label: 'Operations', secondaryText: 'OPS' }] });
      expect(h.request).not.toHaveBeenCalled();
      expect(h.materializeListedAccount).not.toHaveBeenCalled();
      const first = TriageListScopeUnitsResultV1Schema.parse(await kit.invokeAction(action, { v: 1, draft, query: 'ops' }));
      expect(first).toMatchObject({ kind: 'page', status: 'partial', units: [{ id: 'team-2', label: 'Operations', secondaryText: 'OPS' }],
        nextCursor: { v: 1, token: expect.any(String) } });
      if (first.kind !== 'page' || first.status !== 'partial') throw new Error('expected a continuation');
      expect(await kit.invokeAction(action, { v: 1, draft, query: 'ops', cursor: first.nextCursor }))
        .toMatchObject({ kind: 'page', status: 'complete', units: [{ id: 'team-3', label: 'Ops Europe' }] });
      expect(await kit.invokeAction(action, { v: 1, draft, query: 'engineering', cursor: first.nextCursor }))
        .toMatchObject({ kind: 'failed', failure: { code: 'linear/continuationChanged' } });
      expect(LINEAR_PLUGIN.manifest.contributes.actions.find((entry) => entry.id === action))
        .toMatchObject({ dangerLevel: 'safe', surfaces: expect.arrayContaining(['agent', 'mcp', 'cli', 'ui']) });
    } finally { await kit.dispose(); }
  });

  it('exposes the canonical create role as the registered outward-write Action', async () => {
    let created = false;
    const h = host(({ operationName }) => {
      if (operationName === 'LinearViewer') return { viewer: { id: 'viewer-1' } };
      if (operationName === 'LinearTeam') return { team: issue.team };
      if (operationName === 'LinearCreate') { created = true; return { issueCreate: { success: true, issue: { id: issue.id } } }; }
      return { issue: { ...issue, title: created ? 'Composed task' : issue.title } };
    });
    const kit = await createPluginTestkit({ manifest: LINEAR_PLUGIN.manifest, module: LINEAR_PLUGIN, services: h.context.services });
    try {
      const contribution = LINEAR_PLUGIN.manifest.contributes.targetedPluginContributions[0]!;
      const result = TriageTaskWriteResultV1Schema.parse(await kit.invokeAction(contribution.operations.create!,
        { v: 1, instance, kindId: 'issue', fields: { title: 'Composed task' } }));
      expect(result).toMatchObject({ kind: 'applied', observation: { snapshot: { title: 'Composed task' } } });
      expect(LINEAR_PLUGIN.manifest.contributes.actions.find((action) => action.id === contribution.operations.create)?.dangerLevel).toBe('writesRemote');
    } finally { await kit.dispose(); }
  });
  it('reaches provider HTTP through the declared role and registered Action, then qualifies the row in the real aggregate', async () => {
    assertTriageSourceContributionV1(LINEAR_PLUGIN.manifest);
    const h = host(({ operationName, variables }) => operationName === 'LinearViewer' ? { viewer: { id: 'viewer-1' } }
      : { issues: page([{ ...issue, id: variables.after ? 'issue-2' : issue.id }], !variables.after, variables.after ? null : 'next') });
    const kit = await createPluginTestkit({ manifest: LINEAR_PLUGIN.manifest, module: LINEAR_PLUGIN, services: h.context.services });
    try {
      const contribution = LINEAR_PLUGIN.manifest.contributes.targetedPluginContributions[0]!;
      const result = await runTriageScanPass({
        lanes: [{ sourceInstanceId: instance.instance.sourceInstanceId, source: instance.instance.source,
          declaredKindIds: ['issue'], configured: instance,
          scan: async (input, options) => TriageScanResultV1Schema.parse(await kit.invokeAction(contribution.operations.scan!, input, { signal: options?.signal })),
        }], pageLimit: 1, observationBudget: 2, nowMs: () => 1000,
      });
      expect(result.lanes[0]?.health).toEqual({ kind: 'walkFinished' });
      expect(result.lanes[0]?.exhausted).toBe(true);
      expect(result.observations.map((observation) => observation.entryRef.entryId)).toEqual(['issue-1', 'issue-2']);
      expect(h.request).toHaveBeenCalled();
    } finally { await kit.dispose(); }
  });
});
