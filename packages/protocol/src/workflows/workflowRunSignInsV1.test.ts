import { expect, it, vi } from 'vitest';
import { buildBackendTargetKeyV2 } from '../backends/targets/backendTargetRefV2.js';
import { ConnectedServiceBindingsV2Schema } from '../connect/connectedServiceBindings.js';
import { WorkflowDefinitionV1Schema } from './workflowV1.js';
import { readWorkflowRunSignInNeedsV1, readWorkflowStartContentProbesV1 } from './workflowRunLaunchProfilesV1.js';
import { listBackgroundRunOwnAgentTargetsV1, listWorkflowRunLentAccountsV1, readBackgroundRunAccountsV1, readBackgroundRunSignInNeedsV1, readWorkflowRunPoolAccountsV1, replaceWorkflowRunPoolsV1, readBackgroundRunSignInRefusalV1, selectWorkflowStepSignInGrantsV1, WorkflowRunSignInsV1Schema } from './workflowRunSignInsV1.js';

const agent = (localId: string) => ({ kind: 'agent' as const, identity: { pluginId: 'happier.agent.claude', localId } });
const bindings = (binding: Record<string, unknown>) => ({ v: 2, bindingsByServiceId: { 'happier.agent.claude/anthropic': binding } });
const work = { connected: { source: 'connected', selection: 'profile', profileId: 'work' }, pool: { source: 'connected', selection: 'group', groupId: 'pool' } };

it('requests the personal Provider without asking for the Agent default', () => {
  const backendTarget = agent('claude');
  const modelSelection = { agentTargetKey: buildBackendTargetKeyV2(backendTarget), providerConnectionId: 'pc_personal', modelId: 'model-a' };
  const input = { backendTarget, modelSelection };
  expect(readBackgroundRunSignInNeedsV1(input)).toMatchObject({
    agentTargets: new Map(), connectedServices: [], providerConnectionIds: new Set(['pc_personal']),
  });
  expect(readBackgroundRunSignInRefusalV1(input, undefined)).toBeNull();
});

it('requests a personal Provider alongside the named account and Pool, preserving an account refusal', () => {
  const backendTarget = agent('claude');
  const modelSelection = { agentTargetKey: buildBackendTargetKeyV2(backendTarget), providerConnectionId: 'pc_personal', modelId: 'model-a' };
  const connectedServices = ConnectedServiceBindingsV2Schema.parse({ v: 2, bindingsByServiceId: {
    'happier.agent.claude/anthropic': work.connected, 'happier.agent.codex/openai-codex': work.pool,
  } });
  const input = { backendTarget, modelSelection, connectedServices };
  expect(readBackgroundRunSignInNeedsV1(input)).toMatchObject({
    agentTargets: new Map(), connectedServices: [connectedServices], providerConnectionIds: new Set(['pc_personal']),
  });
  const signIns = WorkflowRunSignInsV1Schema.parse({ defaultsByAgentTargetKey: {}, accounts: [{
    account: { service: { pluginId: 'happier.agent.claude', localId: 'anthropic' }, accountId: work.connected.profileId },
    content: { refusal: 'connected_service_credential_reconnect_required' },
  }] });
  expect(readBackgroundRunSignInRefusalV1(input, signIns)).toBe('connected_service_credential_reconnect_required');
});

it('preserves account lending for Runs inside Sessions and Runs on Team Providers', () => {
  const backendTarget = agent('claude');
  const agentTargetKey = buildBackendTargetKeyV2(backendTarget);
  const model = { agentTargetKey, modelId: 'model-a' };
  const base = { backendTarget, connectedServices: bindings(work.connected) };
  for (const input of [
    { ...base, sessionId: 'session', modelSelection: { ...model, providerConnectionId: 'pc_personal' } },
    { ...base, teamCredentialModel: { ...model, kind: 'team_credential_provider_model', teamId: 'team', resourceId: 'provider', expectedResourceRevision: 1, deliveryMode: 'brokered' } },
  ]) {
    expect(readBackgroundRunSignInNeedsV1(input)).toMatchObject({
      agentTargets: new Map(), connectedServices: [base.connectedServices], providerConnectionIds: new Set(),
    });
    expect(readBackgroundRunSignInRefusalV1(input, undefined)).toBe('connected_account_not_lendable');
  }
});

it('names only the Agents and accounts chosen by actual starts', () => {
  const step = (id: string, execution: Record<string, unknown>) => ({ kind: 'step', id, document: { text: 'Go' }, execution });
  const definition = WorkflowDefinitionV1Schema.parse({ version: 1, inputs: [], defaults: { agentTarget: agent('claude') },
    blocks: [step('one', { roleId: 'my-planner', connectedServices: bindings(work.connected) }), step('two', { connectedServices: bindings(work.pool) })] });
  // A Role names its Agent by key only.
  const role = (roleId: string, agentTargetKey: string) => ({ roleId, name: roleId, instructions: [], engine: { agentTargetKey }, runsAs: { kind: 'background_run', intent: 'task' } });
  const saved = { version: 1, inputs: [], defaults: {}, blocks: [step('three', { agentTarget: agent('other') })],
    roles: [role('helper', buildBackendTargetKeyV2(agent('helper'))), role('reviewer', 'happier.agent.claude/reviewer'), role('broken', 'not a key')] };
  const needs = readWorkflowRunSignInNeedsV1({ request: { source: { kind: 'inline', definition }, inputs: { engine: { agentTarget: agent('picked') }, second: { role: 'my-critic' } } },
    // This Role goes along, so its Agent's accounts do too.
    roles: { changes: { status: 'ready', overrides: {} }, leftOut: [], own: { status: 'ready', entries: [{ roleId: 'my-planner', role: { name: 'Planner', instructions: [],
      engine: { agentTargetKey: buildBackendTargetKeyV2(agent('planner')) }, runsAs: { kind: 'background_run', intent: 'task' }, workspaceWrites: 'deny', secondOpinion: 'off', enabled: true } }] } },
    savedSources: [{ artifactId: '00000001-0000-4000-8000-000000000000', revision: { headerVersion: 1, bodyVersion: 1 }, header: {},
      body: JSON.stringify({ definition: saved }), access: 'owner' }] });
  expect([...needs.agentTargets.keys()].sort()).toEqual(['claude', 'planner'].map(id => buildBackendTargetKeyV2(agent(id))));
  expect([...needs.roleIds]).toEqual(['my-planner']);
  // A Pool names no account by itself. The one it uses now goes along, see below.
  expect(listWorkflowRunLentAccountsV1([...needs.connectedServices, ...needs.connectedServices]))
    .toEqual([{ service: { pluginId: 'happier.agent.claude', localId: 'anthropic' }, accountId: 'work' }]);
});

it('looks up the default of a background Run only when it names no account, and refuses one it can\'t lend', () => {
  const key = buildBackendTargetKeyV2(agent('claude'));
  const start = { backendTarget: agent('claude') };
  const named = { ...start, connectedServices: bindings(work.connected) };
  expect(readBackgroundRunSignInNeedsV1(start)).toEqual({ connectedServices: [], roleIds: new Set(), providerConnectionIds: new Set(), agentTargets: new Map([[key, agent('claude')]]) });
  expect(readBackgroundRunSignInNeedsV1(named)).toMatchObject({ connectedServices: [bindings(work.connected)], agentTargets: new Map() });
  expect([...readBackgroundRunSignInNeedsV1({ ...start, runnerAgentTarget: agent('other') }).agentTargets.keys()]).toEqual([buildBackendTargetKeyV2(agent('other'))]);
  // "No account" is a choice, so no default replaces it.
  expect(readBackgroundRunSignInNeedsV1({ ...start, connectedServices: null })).toEqual({ connectedServices: [], roleIds: new Set(), providerConnectionIds: new Set(), agentTargets: new Map() });
  const signIns = (content: Record<string, unknown>, defaults = {}) => WorkflowRunSignInsV1Schema.parse({ defaultsByAgentTargetKey: defaults,
    accounts: [{ account: { service: { pluginId: 'happier.agent.claude', localId: 'anthropic' }, accountId: 'work' }, content }] });
  const lent = { kind: 'connectedService', authenticationModeId: 'api-key', credentialRevision: `csr_${'a'.repeat(22)}`, payload: { v: 1, values: { apiKey: 'fixture' } } };
  expect(readBackgroundRunSignInRefusalV1(named, signIns(lent))).toBeNull();
  expect(readBackgroundRunSignInRefusalV1(start, undefined)).toBeNull();
  expect(readBackgroundRunSignInRefusalV1(named, signIns({ refusal: 'access_only_expired' }))).toBe('access_only_expired');
  expect(readBackgroundRunSignInRefusalV1(start, signIns({ refusal: 'access_only_expired' }, { [key]: bindings(work.connected) }))).toBe('access_only_expired');
  expect(readBackgroundRunSignInRefusalV1({ ...start, connectedServices: bindings(work.pool) }, undefined)).toBe('connected_account_not_lendable');
});

it('sends an own Agent into a Session with only the accounts the Run asks for', () => {
  const own = { kind: 'agent' as const, identity: { pluginId: 'happier.agent.custom-acp', localId: 'custom-acp' }, definitionId: 'mine' };
  const start = { sessionId: 's', backendTarget: own };
  expect(listBackgroundRunOwnAgentTargetsV1(start)).toEqual([own]);
  expect(readBackgroundRunSignInNeedsV1(start)).toEqual({ connectedServices: [], roleIds: new Set(), providerConnectionIds: new Set(), agentTargets: new Map() });
  expect(readBackgroundRunSignInNeedsV1({ ...start, connectedServices: bindings(work.connected) }).connectedServices).toEqual([bindings(work.connected)]);
  // The Agent's default goes along only when the Run asks for it.
  expect([...readBackgroundRunSignInNeedsV1({ ...start, childSelection: 'agentDefault' }).agentTargets.values()]).toEqual([own]);
});

it('starts a Run with the accounts it names, else with the default of its Agent, and a Pool as the account it used', () => {
  const key = buildBackendTargetKeyV2(agent('claude'));
  const signIns = (chosen: typeof work.connected | typeof work.pool) => WorkflowRunSignInsV1Schema.parse({ accounts: [], defaultsByAgentTargetKey: { [key]: bindings(chosen) },
    pools: [{ service: { pluginId: 'happier.agent.claude', localId: 'anthropic' }, groupId: work.pool.groupId, accountId: 'work' }] });
  expect(readBackgroundRunAccountsV1({ agentTargetKey: key }, signIns(work.connected))).toEqual(bindings(work.connected));
  expect(readBackgroundRunAccountsV1({ agentTargetKey: key }, signIns(work.pool))).toEqual(bindings(work.connected));
  expect(readBackgroundRunAccountsV1({ agentTargetKey: key, connectedServices: null }, signIns(work.connected))).toBeNull();
  expect(readBackgroundRunAccountsV1({ agentTargetKey: 'agent:other/other' }, signIns(work.connected))).toBeUndefined();
  expect(readBackgroundRunAccountsV1({ agentTargetKey: key, connectedServices: ConnectedServiceBindingsV2Schema.parse(bindings(work.pool)) }, undefined)).toEqual(bindings(work.pool));
});

it('lends for a Pool the account it uses when the Run starts, once, and keeps to that account', async () => {
  const service = { pluginId: 'happier.agent.claude', localId: 'anthropic' };
  const choices = [work.pool, work.pool, { ...work.pool, groupId: 'empty' }, work.connected].map(binding => ConnectedServiceBindingsV2Schema.parse(bindings(binding)));
  const [pool, , empty] = choices;
  const readPoolAccount = vi.fn(async ({ groupId }: { groupId: string }) => groupId === 'pool' ? 'spare' : null);
  const pools = await readWorkflowRunPoolAccountsV1(choices, readPoolAccount);
  expect(readPoolAccount.mock.calls).toEqual([[{ service, groupId: 'pool' }], [{ service, groupId: 'empty' }]]);
  expect(pools).toEqual([{ service, groupId: 'pool', accountId: 'spare' }]);
  expect(listWorkflowRunLentAccountsV1(choices, pools)).toEqual([{ service, accountId: 'spare' }, { service, accountId: 'work' }]);
  const content = { kind: 'connectedService', authenticationModeId: 'api-key', credentialRevision: `csr_${'a'.repeat(22)}`, payload: { v: 1, values: { apiKey: 'fixture' } } };
  const signIns = WorkflowRunSignInsV1Schema.parse({ defaultsByAgentTargetKey: {}, pools, accounts: [{ account: { service, accountId: 'spare' }, content }] });
  expect(replaceWorkflowRunPoolsV1(pool!, signIns.pools)).toEqual(bindings({ ...work.connected, profileId: 'spare' }));
  const lent = selectWorkflowStepSignInGrantsV1(signIns, pool);
  if (!lent.ok) throw new Error(lent.code);
  expect(lent.selected.map(({ credential }) => credential)).toEqual([{ kind: 'connectedService', service, accountId: 'spare' }]);
  expect(readBackgroundRunSignInRefusalV1({ connectedServices: bindings(work.pool) }, signIns)).toBeNull();
  // A Pool without an account to use stops its own step only.
  expect(selectWorkflowStepSignInGrantsV1(signIns, empty)).toEqual({ ok: false, code: 'connected_account_not_lendable' });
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
  // A Pool that wasn't read and a Team's account don't go along, so their step stops instead of starting without the account it names.
  for (const binding of [work.pool, { ...work.pool, profileId: 'work' }, { source: 'team_resource', resourceId: 'shared', deliveryMode: 'brokered' },
    { source: 'team_resource', resourceId: 'shared', deliveryMode: 'direct', disclosedMember: { service, accountId: 'work' } }]) {
    expect.soft(choose(binding), JSON.stringify(binding)).toEqual({ ok: false, code: 'connected_account_not_lendable' });
  }
});

it('looks for content left behind by a Review step too', () => {
  const agentTarget = { kind: 'agent' as const, identity: { pluginId: 'happier.agent.codex', localId: 'codex' } };
  expect(readWorkflowStartContentProbesV1({ savedSources: [], cwd: '/project', agentTargets: [agentTarget], request: { source: { kind: 'inline', definition: {
    version: 1, inputs: [], defaults: {}, blocks: [{ kind: 'action', id: 'review', actionId: 'review.start', input: {
      reviewers: { kind: 'literal', value: [{ kind: 'engine', engineId: 'codex' }] } } }],
  } } } })).toEqual([{ agentTarget, cwd: '/project' }]);
});
