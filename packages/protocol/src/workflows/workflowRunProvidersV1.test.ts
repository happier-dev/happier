import type { WorkflowRunStartRequestV1 } from './actionsV1.js';
import { expect, it } from 'vitest';

import { formatSharedSavedSecretRefV1 } from '../account/settings/savedSecretReferenceV1.js';
import { readExternalActionRequesterAccountContentDemandV1 } from '../actions/actionSpecs.js';
import { MACHINE_SETUP_APPLY_ACTION_ID_V1 } from '../machines/managed/actionIdsV1.js';
import { MachineSetupApplyInputV1Schema, type MachineSetupApplyTargetV1 } from '../machines/managed/actionsV1.js';
import { WorkflowActionFailureV1Schema } from './workflowProgressV1.js';
import { buildBackendTargetKeyV2 } from '../backends/targets/backendTargetRefV2.js';
import { createAccountProviderActionExecuteV1, type AccountProviderDeclarationV1 } from '../providers/connections/accountProviderActionV1.js';
import { DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1, type ProviderConnectionsCatalogV1 } from '../providers/connections/connectionRowsV1.js';
import { LaunchProfileV2Schema, SESSION_PRESET_BODY_VERSION } from '../profiles/v2/schema.js';
import type { RequesterRolesV1 } from '../prompts/roles/requesterRolesV1.js';
import { ProviderContributionV1Schema } from '../providers/contributions/v1.js';
import { parseProviderActionRequestV1 } from '../providers/providerActionsV1.js';
import { SessionModelSelectionV2Schema } from '../providers/selection/v2.js';
import { lendRunProviderKeysV1, listRunProviderKeyRefsV1, readRunProviderRefusalV1, readRunProvidersV1, readRunProviderVersionsV1 } from './workflowRunProvidersV1.js';
import { readArmedWorkflowSignInNeedsV1, readRestrictedWorkflowActionRefusalV1, readRestrictedWorkflowRunStepActionIdsV1, readWorkflowRunSignInNeedsV1 } from './workflowRunLaunchProfilesV1.js';
import { selectWorkflowStepProviderV1, WorkflowRunSignInsV1Schema } from './workflowRunSignInsV1.js';
import type { WorkflowRunSavedSourceV1 } from './workflowRunSourcesV1.js';
import { WorkflowDefinitionV1Schema } from './workflowV1.js';

const agentTarget = { kind: 'agent' as const, identity: { pluginId: 'happier.agent.claude', localId: 'claude' } };
const unknown = { streaming: 'unknown', toolRoundTrips: 'unknown', statefulResponses: 'unknown', reasoningControls: 'unknown' };
const definitions: AccountProviderDeclarationV1[] = [{ contributionKey: 'happier.provider.example/example', provenance: 'first_party',
  definition: ProviderContributionV1Schema.parse({ v: 1, id: 'example', name: 'Example', websiteUrl: 'https://models.example.com', kind: 'aggregator',
    endpointTemplates: [{ id: 'example-chat', protocol: 'openai-chat', baseUrl: 'https://models.example.com/v1', capabilities: unknown }],
    credential: { kind: 'apiKey', slotId: 'apiKey', required: true, transports: [{ id: 'example-bearer', protocols: ['openai-chat'], uses: ['probe', 'runtime'],
      destination: { kind: 'httpHeader', name: 'Authorization', format: 'bearer' } }] },
    catalog: { source: 'static', manualModelPolicy: 'catalog-only', staticModels: [{ id: 'model-a', name: 'Model A' }] },
    usageSources: [{ id: 'credits', endpointTemplateId: 'example-chat', path: '/v1/credits', parser: 'openrouter-account-credits',
      billingCredential: { slotId: 'managementKey', title: 'Management key', destination: { kind: 'httpHeader', name: 'authorization', format: 'bearer' } } }] }) }];
const keyRef = (name: string) => formatSharedSavedSecretRefV1(`${name}-key`);
const model = (providerConnectionId: string) => SessionModelSelectionV2Schema.parse({ v: 2, updatedAt: 1,
  ref: { source: 'account_provider_connection', agentTargetKey: buildBackendTargetKeyV2(agentTarget), providerConnectionId, modelId: 'model-a' } });
const workflow = (...ids: string[]) => WorkflowDefinitionV1Schema.parse({ version: 1, inputs: [], defaults: { agentTarget }, blocks: ids.map(id => ({
  kind: 'step', id: `step-${id}`, document: { text: 'Go' }, execution: { modelSelection: model(id) } })) });

/** The person's own list, made through the Actions they use: `all` is on for all their computers, `named` only for "friend". */
async function connections() {
  let catalog: ProviderConnectionsCatalogV1 = DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1, revision = 1;
  const execute = createAccountProviderActionExecuteV1({ assertCurrent() {}, now: () => 10, readDefinitions: async () => definitions,
    readCatalog: async () => ({ status: 'ready', revision, catalog }), writeCatalog: async input => { catalog = input.catalog; revision++; return { status: 'updated' }; } });
  const add = async (name: string, enable: boolean) => expect(await execute(parseProviderActionRequestV1('providers.connections.create_contribution', {
    action: 'createContribution', connectionId: name, contributionKey: definitions[0]!.contributionKey, displayName: `My ${name}`,
    savedSecretId: keyRef(name), enable }), {})).toMatchObject({ ok: true });
  await add('all', true);
  await add('other', true);
  await add('named', false);
  const [grant] = catalog.accountGrants;
  catalog = { ...catalog, machineGrants: [{ ...grant!, connectionId: 'named', machineId: 'friend', endpointSetFingerprint: 'address' }],
    secretBindingsByConnectionId: { ...catalog.secretBindingsByConnectionId, all: { account: { ...catalog.secretBindingsByConnectionId.all?.account, managementKey: keyRef('billing') } } } };
  return { get snapshot() { return { status: 'ready' as const, revision, catalog }; }, change(next: (current: ProviderConnectionsCatalogV1) => ProviderConnectionsCatalogV1) { catalog = next(catalog); revision++; } };
}

it('takes along only the connections the steps name, with their model keys by name and no key for billing', async () => {
  const own = await connections();
  const { providerConnectionIds } = readArmedWorkflowSignInNeedsV1({ definition: { inlineDefinition: workflow('all') } });
  const providers = readRunProvidersV1(providerConnectionIds, { snapshot: own.snapshot, definitions, computer: { kind: 'new-own' } });
  expect(providers).toMatchObject([{ connectionId: 'all', content: { catalog: { connections: [{ id: 'all' }], machineGrants: [] } } }]);
  expect(WorkflowRunSignInsV1Schema.parse({ defaultsByAgentTargetKey: {}, accounts: [], providers }).providers).toEqual(providers);
  const refs = listRunProviderKeyRefsV1(providers, { machineId: 'new-computer', own: true });
  expect(refs).toEqual([keyRef('all')]);
  expect(JSON.stringify(providers)).not.toMatch(/billing|My other|other-key|My named|named-key/u);
  expect(readRunProviderRefusalV1(providers, [workflow('all')])).toBeUndefined();
  expect(readRunProviderRefusalV1(providers, [workflow('all')], refs)).toEqual({ code: 'placement_cannot_use_provider', blockId: 'step-all' });
});

it('lends only the connection chosen by a carried Preset', async () => {
  const guest = await connections();
  const preferredModelSelection = model('named');
  const profile = LaunchProfileV2Schema.parse({ v: SESSION_PRESET_BODY_VERSION, id: 'guest-preset', name: 'Guest Preset',
    createdAt: 1, updatedAt: 1, preferredModelSelection });
  const source = WorkflowDefinitionV1Schema.parse({ version: 1, inputs: [], defaults: { agentTarget },
    blocks: [{ kind: 'step', id: 'review', document: { text: 'Review' }, execution: { profileId: 'guest-preset' } }] });
  const { providerConnectionIds } = readWorkflowRunSignInNeedsV1({ request: { source }, savedSources: [], launchProfiles: [profile] });
  const providers = readRunProvidersV1(providerConnectionIds, { snapshot: guest.snapshot, definitions,
    computer: { kind: 'machine', machineId: 'friend' } });
  expect(providers).toMatchObject([{ connectionId: 'named', content: { catalog: { connections: [{ id: 'named' }] } } }]);
  expect(listRunProviderKeyRefsV1(providers, { machineId: 'friend', own: false })).toEqual([keyRef('named')]);
});

it('counts "All machines" only on the person\'s own computer, and a named computer only there', async () => {
  const own = await connections();
  const read = (id: string, computer: Parameters<typeof readRunProvidersV1>[1]['computer']) =>
    readRunProvidersV1([id], { snapshot: own.snapshot, definitions, computer })[0]!.content;
  expect(read('named', { kind: 'new-own' })).toEqual({ refusal: 'placement_cannot_use_provider', label: 'My named' });
  expect(read('named', { kind: 'machine', machineId: 'friend' })).toMatchObject({ catalog: { machineGrants: [{ machineId: 'friend' }] } });
  for (const [id, machineId] of [['all', 'friend'], ['named', 'another-friend']] as const) {
    expect(read(id, { kind: 'machine', machineId })).toEqual({ refusal: 'provider_not_enabled_on_machine', label: `My ${id}` });
  }
  expect(readRunProviderRefusalV1(readRunProvidersV1(['all', 'named'], { snapshot: own.snapshot, definitions, computer: { kind: 'new-own' } }),
    [workflow('all', 'named')])).toEqual({ code: 'placement_cannot_use_provider', blockId: 'step-named' });
  // A start sealed for the person's own computers gives a friend's computer nothing it wasn't turned on for.
  const forOwn = { providers: readRunProvidersV1(['all'], { snapshot: own.snapshot, definitions, computer: { kind: 'new-own' } }),
    providerKeys: [{ ref: keyRef('all'), content: { value: 'fixture-all' } }] };
  expect(selectWorkflowStepProviderV1(forOwn, model('all'), { machineId: 'friend', own: false })).toEqual({ ok: false, code: 'provider_not_enabled_on_machine', label: 'My all' });
});

it('refuses a gateway that is on for every computer only where the computer is made for the Run, because its accounts don\'t travel', async () => {
  const definition = ProviderContributionV1Schema.parse({ ...definitions[0]!.definition, connectedAccounts: [{ purpose: 'upstream', service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' } }],
    managedRuntime: { kind: 'managed', endpointTemplateIds: ['example-chat'] } });
  const gateways = [{ ...definitions[0]!, definition }];
  let catalog: ProviderConnectionsCatalogV1 = DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1;
  const execute = createAccountProviderActionExecuteV1({ assertCurrent() {}, now: () => 10, readDefinitions: async () => gateways,
    readCatalog: async () => ({ status: 'ready', revision: 1, catalog }), writeCatalog: async input => { catalog = input.catalog; return { status: 'updated' }; } });
  expect(await execute(parseProviderActionRequestV1('providers.connections.create_contribution', { action: 'createContribution', connectionId: 'gateway',
    contributionKey: gateways[0]!.contributionKey, displayName: 'My gateway', savedSecretId: null, enable: true, deployment: { kind: 'managedLocal', purposeBindingDefaults: {
      upstream: { kind: 'group', service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' }, groupId: 'pool' } } } }), {})).toMatchObject({ ok: true });
  catalog = { ...catalog, machineGrants: [{ ...catalog.accountGrants[0]!, machineId: 'friend', endpointSetFingerprint: 'address' }] };
  const read = (computer: Parameters<typeof readRunProvidersV1>[1]['computer']) =>
    readRunProvidersV1(['gateway'], { snapshot: { status: 'ready', revision: 1, catalog }, definitions: gateways, computer })[0]!.content;
  expect(read({ kind: 'new-own' })).toEqual({ refusal: 'placement_cannot_use_provider', label: 'My gateway' });
  expect(catalog.accountGrants).toMatchObject([{ connectionId: 'gateway' }]);
  const checkPlacement = () => readRunProvidersV1(['gateway'], {
    snapshot: { status: 'ready', revision: 1, catalog }, definitions: gateways,
    computer: { kind: 'new-own', checkPlacement: { kind: 'switch', workflows: [workflow('gateway')] } },
  });
  expect(checkPlacement).toThrow(expect.objectContaining({ code: 'placement_cannot_use_provider',
    message: 'placement_cannot_use_provider', details: { connectionId: 'gateway', label: 'My gateway', blockId: 'step-gateway' } }));
  catalog = { ...catalog, accountGrants: [] };
  expect(checkPlacement).toThrow(expect.objectContaining({ code: 'placement_cannot_use_provider',
    message: expect.stringContaining('Turn on All machines for My gateway') }));
  expect(read({ kind: 'machine', machineId: 'friend' })).toMatchObject({ catalog: { connections: [{ id: 'gateway' }] } });
});

it('gives a step its own connection and key only, or says by name what is missing', async () => {
  const own = await connections();
  const providers = readRunProvidersV1(['all', 'other', 'gone'], { snapshot: own.snapshot, definitions, computer: { kind: 'new-own' } });
  const refs = listRunProviderKeyRefsV1(providers, { machineId: 'new-computer', own: true });
  const providerKeys = await lendRunProviderKeysV1(refs, async () => new Map([[keyRef('all'), { value: 'fixture-all', sendable: true }],
    [keyRef('other'), { value: 'fixture-other', sendable: false }]]));
  const select = (id: string, held: Parameters<typeof selectWorkflowStepProviderV1>[0] = { providers, providerKeys }) =>
    selectWorkflowStepProviderV1(held, model(id), { machineId: 'new-computer', own: true });
  const chosen = select('all');
  expect(chosen).toMatchObject({ ok: true, provider: { machineId: 'new-computer', catalog: { connections: [{ id: 'all' }],
    manualModelsByConnectionId: { all: [{ id: 'model-a' }] } } }, keys: { HAPPIER_SESSION_PROVIDER_KEY_1: 'fixture-all' } });
  expect(JSON.stringify(chosen)).not.toMatch(/fixture-other|"other"/u);
  expect(JSON.stringify(chosen?.ok && chosen.provider)).not.toContain('fixture-all');
  expect(select('other')).toEqual({ ok: false, code: 'provider_secret_unavailable', label: 'My other' });
  expect(select('gone')).toEqual({ ok: false, code: 'provider_connection_not_found' });
  expect(select('all', { providers, providerKeys: [{ ref: keyRef('all'), content: { refusal: 'hosted_worker_use_not_allowed', label: 'Work key' } }] }))
    .toEqual({ ok: false, code: 'hosted_worker_use_not_allowed', label: 'Work key' });
  // A start saved by an App that doesn't send connections yet: never the Agent's own sign-in in its place.
  expect(select('all', {})).toEqual({ ok: false, code: 'placement_cannot_use_provider' });
  expect(selectWorkflowStepProviderV1(undefined, null, { machineId: 'new-computer', own: true })).toBeNull();
});

it('notices a connection that is turned off, moved to a new address, given another key or deleted, and never reads an unread list as gone', async () => {
  const own = await connections();
  const version = () => readRunProviderVersionsV1(['all'], own.snapshot)?.[0]?.version;
  const seen = [version()];
  own.change(current => ({ ...current, connections: current.connections.map(row => row.id === 'other' ? { ...row, displayName: 'Renamed' } : row) }));
  expect(version()).toBe(seen[0]);
  own.change(current => ({ ...current, secretBindingsByConnectionId: { ...current.secretBindingsByConnectionId, all: { account: { apiKey: keyRef('new') } } } }));
  seen.push(version());
  own.change(current => ({ ...current, connections: current.connections.map(row => row.id === 'all'
    ? { ...row, endpointOverrides: [{ endpointTemplateId: 'example-chat', baseUrl: 'https://gateway.example.com/v1' }] } : row) }));
  seen.push(version());
  own.change(current => ({ ...current, accountGrants: [] }));
  seen.push(version());
  own.change(current => ({ ...current, connections: current.connections.filter(({ id }) => id !== 'all') }));
  seen.push(version());
  expect(new Set(seen).size).toBe(5);
  expect(seen[4]).toBeNull();
  const unread = { status: 'unavailable' as const, reason: 'unreachable' as const };
  expect(readRunProviderVersionsV1(['all'], unread)).toBeUndefined();
  expect(() => readRunProvidersV1(['all'], { snapshot: unread, definitions, computer: { kind: 'new-own' } })).toThrow('provider_catalog_unavailable');
});

it('lends only the Providers of Roles selected by authored steps, including saved children', () => {
  const roleIds = ['overridden', 'input-value', 'child-role'];
  const roles: RequesterRolesV1 = { changes: { status: 'ready', overrides: {} }, leftOut: [],
    own: { status: 'ready', entries: roleIds.map(roleId => ({ roleId, role: { name: roleId, instructions: [],
      engine: { agentTargetKey: buildBackendTargetKeyV2(agentTarget), providerConnectionId: roleId, modelId: 'model-a' },
      runsAs: { kind: 'background_run', intent: 'task' }, enabled: true, workspaceWrites: 'deny', secondOpinion: 'off' } })) } };
  const id = '00000001-0000-4000-8000-000000000000';
  const step = (id: string, execution: unknown) => ({ kind: 'step', id, document: { text: 'Go' }, execution });
  const definition = WorkflowDefinitionV1Schema.parse({ version: 1, inputs: [{ name: 'engine', valueType: 'json', required: true }], defaults: { roleId: 'overridden' },
    blocks: [step('native', { agentTarget }), step('input', { engine: { kind: 'input', name: 'engine' } }),
      { kind: 'workflow', id: 'embedded', workflowRef: id, input: {} }] });
  const child = WorkflowDefinitionV1Schema.parse({ version: 1, inputs: [], defaults: {},
    blocks: [step('chosen', { roleId: 'child-role' })] });
  const needs = readWorkflowRunSignInNeedsV1({ request: { source: { kind: 'inline', definition },
    inputs: { engine: { role: 'input-value' }, note: { roleId: 'input-value' } } }, roles,
    savedSources: [{ artifactId: id, revision: { headerVersion: 1, bodyVersion: 1 }, header: {}, access: 'owner',
      body: JSON.stringify({ kind: 'workflow-definition.v1', definition: child }) }] });
  expect(needs.roleIds).toEqual(new Set(['input-value', 'child-role']));
  expect(needs.providerConnectionIds).toEqual(new Set(['input-value', 'child-role']));
});

const roleEngine = (providerConnectionId: string) => ({
  agentTargetKey: buildBackendTargetKeyV2(agentTarget), providerConnectionId, modelId: 'model-a',
});
const localRole = (roleId: string, providerConnectionId: string) => ({
  roleId, name: roleId, instructions: [], engine: roleEngine(providerConnectionId), runsAs: { kind: 'session' },
});
const handAndSave = (definition: ReturnType<typeof WorkflowDefinitionV1Schema.parse>, inputs?: unknown, roleOverrides?: WorkflowRunStartRequestV1['roleOverrides']) => [
  readWorkflowRunSignInNeedsV1({ request: { source: { kind: 'inline', definition }, inputs, roleOverrides }, savedSources: [] }),
  readArmedWorkflowSignInNeedsV1({ definition: { inlineDefinition: definition, inputs, roleOverrides } }),
];

it('Save and hand start skip the Provider of an unused local Role', () => {
  const definition = WorkflowDefinitionV1Schema.parse({ ...workflow('named'), roles: [localRole('unused', 'all')] });
  for (const needs of handAndSave(definition)) expect(needs.providerConnectionIds).toEqual(new Set(['named']));
});

it('Save and hand start select the overridden Role Provider', () => {
  const definition = WorkflowDefinitionV1Schema.parse({ version: 1, inputs: [], defaults: {},
    roles: [localRole('worker', 'all')],
    blocks: [{ kind: 'step', id: 'work', document: { text: 'Go' }, execution: { roleId: 'worker' } }] });
  for (const needs of handAndSave(definition, undefined, [{ roleId: 'worker', engine: roleEngine('named') }])) {
    expect(needs.providerConnectionIds).toEqual(new Set(['named']));
  }
});

it('Save and hand start select a Role through a declared input', () => {
  const definition = WorkflowDefinitionV1Schema.parse({ version: 1,
    inputs: [{ name: 'engine', valueType: 'json', required: true }], defaults: {},
    roles: [localRole('worker', 'named'), localRole('unused', 'other')],
    blocks: [{ kind: 'step', id: 'work', document: { text: 'Go' }, execution: { engine: { kind: 'input', name: 'engine' } } }] });
  for (const needs of handAndSave(definition, { engine: { role: 'worker' }, note: { role: 'unused', providerConnectionId: 'other' } })) {
    expect(needs.providerConnectionIds).toEqual(new Set(['named']));
  }
});

it('collects the Provider of a Role selected through the generated Review participant', async () => {
  const { buildReviewStepsWorkflowV1 } = await import('./builtins/reviewAndConverge.js');
  const { ReviewStartInputSchema } = await import('../reviews/reviewStart.js');
  const review = buildReviewStepsWorkflowV1(ReviewStartInputSchema.parse({ scope: 'repository', instructions: 'Review it.',
    reviewers: [{ kind: 'agent', choice: { kind: 'role', roleId: 'own-reviewer' },
      placement: { executionTarget: { serverId: 'home', machineId: 'friend' }, directory: { kind: 'path', path: '/repo' } } }],
  }), { reviewId: 'review', roundOrdinal: 1 });
  const role = localRole('own-reviewer', 'named');
  const roles: RequesterRolesV1 = { changes: { status: 'ready', overrides: {} }, leftOut: [],
    own: { status: 'ready', entries: [{ roleId: 'own-reviewer', role: { ...role, runsAs: { kind: 'session' },
      enabled: true, workspaceWrites: 'deny', secondOpinion: 'off' } }] } };
  const needs = readWorkflowRunSignInNeedsV1({ request: { source: { kind: 'inline', definition: review.definition }, inputs: review.inputs },
    savedSources: [], roles });
  expect(needs.roleIds).toEqual(new Set(['own-reviewer']));
  expect(needs.providerConnectionIds).toEqual(new Set(['named']));
});

const sharedPlace = { homeId: 'home', machineId: 'shared-computer' };
const unfinishedSetup: MachineSetupApplyTargetV1 = {
  ...sharedPlace, desiredRevision: 99999, recipePlans: [], sources: [{ kind: 'direct', setup: { items: [] } }],
};
const localSetup: MachineSetupApplyTargetV1 = { ...unfinishedSetup, exclusions: [] };

function readRestrictedSetupRefusal(targets: readonly MachineSetupApplyTargetV1[], machineRole: 'manage' | 'use' = 'manage') {
  const input = MachineSetupApplyInputV1Schema.parse({ ...sharedPlace, targets });
  const definition = WorkflowDefinitionV1Schema.parse({
    version: 1, inputs: [], defaults: {}, blocks: [{
      kind: 'action', id: 'apply', name: 'Apply reviewed Setup', actionId: MACHINE_SETUP_APPLY_ACTION_ID_V1,
      input: { homeId: { kind: 'literal', value: input.homeId }, machineId: { kind: 'literal', value: input.machineId },
        targets: { kind: 'literal', value: input.targets } },
    }],
  });
  return readRestrictedWorkflowActionRefusalV1({
    request: { source: { kind: 'inline', definition } }, savedSources: [], machineId: sharedPlace.machineId, machineRole,
  });
}

it('lets someone who may manage a Restricted computer apply reviewed Setup on it', () => {
  expect(readRestrictedSetupRefusal([localSetup])).toBeUndefined();
  expect(readExternalActionRequesterAccountContentDemandV1({
    actionId: MACHINE_SETUP_APPLY_ACTION_ID_V1, input: { ...sharedPlace, targets: [localSetup] },
    target: { kind: 'machine', machineId: sharedPlace.machineId },
  })).toBe(true);
});

it.each<{ reason: string; targets: MachineSetupApplyTargetV1[] }>([
  { reason: 'another computer', targets: [localSetup, { ...localSetup, machineId: 'other' }] },
  { reason: 'a private preset', targets: [{ ...localSetup, sources: [...localSetup.sources, {
    kind: 'accountPresetOpaque', presetId: 'private-preset', presetRevision: 1, contentEncryptionMode: 'e2ee',
  }] }] },
  { reason: 'a removal', targets: [{ ...localSetup, removeItemKeys: ['item'] }] },
  { reason: 'an unfinished review', targets: [unfinishedSetup] },
  { reason: 'combined agent installation', targets: [{ ...localSetup, sources: [{
    kind: 'direct', setup: { items: [{ kind: 'agent', agentId: 'happier.agent.claude/claude' }] },
  }] }] },
])('preserves the typed Restricted Workflow refusal for Setup with $reason', ({ targets }) => {
  expect(WorkflowActionFailureV1Schema.parse(readRestrictedSetupRefusal(targets))).toMatchObject({
    ok: false, errorCode: 'requester_account_material_unavailable', effectAttempted: false,
    details: { blockId: 'apply', blockTitle: 'Apply reviewed Setup', actionId: MACHINE_SETUP_APPLY_ACTION_ID_V1 },
  });
});

it('refuses reviewed Setup before the start when the person may only use the computer', () => {
  expect(readRestrictedSetupRefusal([localSetup], 'use')).toMatchObject({
    ok: false, errorCode: 'requester_account_material_unavailable', effectAttempted: false, details: { blockId: 'apply' },
  });
});

it('refuses a repository file before a Restricted Workflow can start', () => {
  const request = { source: { kind: 'repo', workflow: 'repo:.happier/workflows/review.yaml' } };
  const expected = { errorCode: 'requester_account_material_unavailable', effectAttempted: false };
  const machine = { machineId: 'restricted', machineRole: 'use' } as const;
  for (const kind of ['repo', 'catalog']) {
    expect(readRestrictedWorkflowActionRefusalV1({
      ...machine, request: { source: { ...request.source, kind } }, savedSources: [],
    })).toMatchObject(expected);
  }
});

it('names the Account-only step before a Restricted Workflow can start', () => {
  const definition = WorkflowDefinitionV1Schema.parse({
    version: 1, inputs: [], defaults: {}, blocks: [
      { kind: 'action', id: 'check-account', name: 'List my sections', actionId: 'session.folders.list', input: {} },
    ],
  });
  const result = readRestrictedWorkflowActionRefusalV1({
    request: { source: { kind: 'inline', definition } }, savedSources: [], machineId: 'restricted', machineRole: 'manage',
  });
  expect(result).toMatchObject({ errorCode: 'requester_account_material_unavailable', effectAttempted: false,
    details: { blockId: 'check-account', blockTitle: 'List my sections' } });
});

it('names an unavailable contributed Action before a Restricted Workflow can start', () => {
  const definition = WorkflowDefinitionV1Schema.parse({
    version: 1, inputs: [], defaults: {}, blocks: [
      { kind: 'action', id: 'check-plugin', name: 'Check the release', actionId: 'example.release/actions/check', input: {} },
    ],
  });
  const result = readRestrictedWorkflowActionRefusalV1({
    request: { source: { kind: 'inline', definition } }, savedSources: [], machineId: 'restricted', machineRole: 'manage',
  });
  expect(result).toMatchObject({ errorCode: 'requester_account_material_unavailable', effectAttempted: false,
    details: { blockId: 'check-plugin', blockTitle: 'Check the release' } });
});

it('scopes a Restricted Run to the Actions of its authored and called Workflows', () => {
  const childId = 'c3e0ee20-92d9-4cca-bb3a-6b185cf70066';
  const originalId = 'c3e0ee20-92d9-4cca-bb3a-6b185cf70067';
  const graph = (blocks: unknown[]) => WorkflowDefinitionV1Schema.parse({ version: 1, inputs: [], defaults: {}, blocks });
  const action = (id: string, actionId: string) => ({ kind: 'action', id, actionId, input: {} });
  const saved = (artifactId: string, definition: ReturnType<typeof graph>): WorkflowRunSavedSourceV1 => ({
    artifactId, revision: { headerVersion: 1, bodyVersion: 1 }, header: {}, access: 'owner',
    body: JSON.stringify({ kind: 'workflow-definition.v1', definition }),
  });
  const definition = graph([{ kind: 'workflow', id: 'call', workflowRef: childId, input: {} },
    action('notify', 'notification.notify_me')]);
  const child = graph([{ kind: 'step', id: 'work', document: { text: 'Work' } },
    action('triggers', 'workflow.trigger.list')]);
  const original = graph([action('sessions', 'session.list')]);

  expect(readRestrictedWorkflowRunStepActionIdsV1({
    request: { source: { kind: 'inline', definition, sourceArtifactId: originalId } },
    savedSources: [saved(childId, child), saved(originalId, original)],
  })).toEqual(['notification.notify_me', 'session.spawn_new', 'workflow.trigger.list']);
  expect(readRestrictedWorkflowRunStepActionIdsV1({
    request: { source: { kind: 'inline', definition, sourceArtifactId: originalId,
      replay: { intent: 'from_occurrence', runId: childId, sourceAttemptId: originalId,
        fromOccurrencePath: { blockId: 'sessions', scope: [] }, targetRevision: { headerVersion: 1, bodyVersion: 1 } } } },
    savedSources: [saved(childId, child), saved(originalId, original)],
  })).toEqual(['session.list']);
});
