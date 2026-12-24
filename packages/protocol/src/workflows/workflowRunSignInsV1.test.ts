import { expect, it } from 'vitest';
import { buildBackendTargetKeyV2 } from '../backends/targets/backendTargetRefV2.js';
import { ConnectedServiceBindingsV2Schema } from '../connect/connectedServiceBindings.js';
import { WorkflowDefinitionV1Schema } from './workflowV1.js';
import { listWorkflowRunLentAccountsV1, readWorkflowRunSignInNeedsV1, selectWorkflowStepSignInGrantsV1, WorkflowRunSignInsV1Schema } from './workflowRunSignInsV1.js';

const agent = (localId: string) => ({ kind: 'agent' as const, identity: { pluginId: 'happier.agent.claude', localId } });
const bindings = (binding: Record<string, unknown>) => ({ v: 2, bindingsByServiceId: { 'happier.agent.claude/anthropic': binding } });
const work = { connected: { source: 'connected', selection: 'profile', profileId: 'work' }, pool: { source: 'connected', selection: 'group', groupId: 'pool' } };

it('names only the Agents and accounts the Workflows and their inputs choose', () => {
  const step = (id: string, execution: Record<string, unknown>) => ({ kind: 'step', id, document: { text: 'Go' }, execution });
  const definition = WorkflowDefinitionV1Schema.parse({ version: 1, inputs: [], defaults: { agentTarget: agent('claude') },
    blocks: [step('one', { connectedServices: bindings(work.connected) }), step('two', { connectedServices: bindings(work.pool) })] });
  const saved = { version: 1, inputs: [], defaults: {}, blocks: [step('three', { agentTarget: agent('other') })] };
  const needs = readWorkflowRunSignInNeedsV1({ request: { source: { kind: 'inline', definition }, inputs: { engine: { agentTarget: agent('picked') } } },
    savedSources: [{ artifactId: '00000001-0000-4000-8000-000000000000', revision: { headerVersion: 1, bodyVersion: 1 }, header: {},
      body: JSON.stringify({ definition: saved }), access: 'owner' }] });
  expect([...needs.agentTargets.keys()].sort()).toEqual(['claude', 'other', 'picked'].map(id => buildBackendTargetKeyV2(agent(id))));
  // A Pool names several accounts, so none of them goes along.
  expect(listWorkflowRunLentAccountsV1([...needs.connectedServices, ...needs.connectedServices]))
    .toEqual([{ service: { pluginId: 'happier.agent.claude', localId: 'anthropic' }, accountId: 'work' }]);
});

it('gives a step its account, or the reason that account could not be lent', async () => {
  const service = { pluginId: 'happier.agent.claude', localId: 'anthropic' };
  const content = { kind: 'connectedService' as const, authenticationModeId: 'api-key', credentialRevision: `csr_${'a'.repeat(22)}`, payload: { v: 1 as const, values: { apiKey: 'fixture' } } };
  const signIns = WorkflowRunSignInsV1Schema.parse({ defaultsByAgentTargetKey: {}, accounts: [
    { account: { service, accountId: 'work' }, content }, { account: { service, accountId: 'old' }, content: { refusal: 'access_only_expired' } }] });
  const select = (profileId: string) => selectWorkflowStepSignInGrantsV1(signIns, { v: 2, bindingsByServiceId: {
    'happier.agent.claude/anthropic': { source: 'connected', selection: 'profile', profileId } } });
  const lent = select('work');
  if (!lent.ok) throw new Error(lent.code);
  expect(await lent.selected[0]?.open()).toEqual(content);
  expect(select('old')).toEqual({ ok: false, code: 'access_only_expired' });
  expect(select('never-sent')).toEqual({ ok: false, code: 'connected_account_not_lendable' });
  expect(selectWorkflowStepSignInGrantsV1(undefined, null)).toEqual({ ok: true, selected: [] });
  // The Agent's own sign-in on that computer is a choice too, and lends nothing.
  const choose = (binding: Record<string, unknown>) => selectWorkflowStepSignInGrantsV1(signIns, ConnectedServiceBindingsV2Schema.parse(bindings(binding)));
  expect(choose({ source: 'native' })).toEqual({ ok: true, selected: [] });
  // A Pool and a Team's account don't go along, so their step stops instead of starting without the account it names.
  for (const binding of [work.pool, { ...work.pool, profileId: 'work' }, { source: 'team_resource', resourceId: 'shared', deliveryMode: 'brokered' },
    { source: 'team_resource', resourceId: 'shared', deliveryMode: 'direct', disclosedMember: { service, accountId: 'work' } }]) {
    expect.soft(choose(binding), JSON.stringify(binding)).toEqual({ ok: false, code: 'connected_account_not_lendable' });
  }
});
