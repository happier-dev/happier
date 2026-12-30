import { expect, it } from 'vitest';
import { normalizeStrictJsonValue } from '../../json/strictJsonValue.js';
import { admitSessionSpawnNewActionInputV2, projectSessionSpawnNewActionInputV2 } from './sessionSpawnNewInputV2.js';
import { buildBackendTargetKeyV2 } from '../../backends/targets/backendTargetRefV2.js';
import { LaunchProfileV2Schema, SESSION_PRESET_BODY_VERSION } from '../../profiles/v2/schema.js';
import { TeamCredentialResourceCatalogEntryV1Schema } from '../../teams/credentials/resourceV1.js';
import { buildQualifiedPluginContributionKey } from '../../plugins/contributionIdentity.js';
import { readSessionSetupConnectedResourceIdsV1, usesRequesterSessionSetupConnectedAccountsV1,
  type SessionStartConnectedServiceFactsV1 } from './sessionStartConnectedServicesV1.js';
import type { ManagedSessionDefaultsContext } from '../../teams/managedDefaults.js';
import { projectSessionSpawnStartV1, readSessionStartSetupConnectedAccountsV1 } from './projectSessionSpawnStartV1.js';
import { SessionSpawnNewActionInputV2Schema } from './sessionSpawnNewInputV2.js';

it('uses native sign-in from a Preset over saved and Crew accounts, unless the start chooses an account', () => {
  const agentTarget = { kind: 'agent', identity: { pluginId: 'test.agent', localId: 'agent' } } as const;
  const key = buildBackendTargetKeyV2(agentTarget);
  const service = { pluginId: 'test.accounts', localId: 'auth' };
  const purpose = { consumer: agentTarget.identity, purpose: 'auth' };
  const account = (accountId: string) => ({ kind: 'account' as const, account: { service, accountId } });
  const serviceId = buildQualifiedPluginContributionKey(service);
  const preset = LaunchProfileV2Schema.parse({ v: SESSION_PRESET_BODY_VERSION, id: 'native', name: 'Native',
    createdAt: 1, updatedAt: 1, connectedAccounts: null });
  const row = { connectedAccounts: [{ purpose, choice: { account: 'personal' as const, target: account('crew') } }] };
  const start = (documents: { preset: typeof preset; row?: typeof row }, connectedServices?: Parameters<typeof projectSessionSpawnStartV1>[0]['connectedServices']) => {
    const input = { agentTarget, connectedServices };
    const choices = readSessionStartSetupConnectedAccountsV1(input, documents);
    return projectSessionSpawnStartV1(input, { documents, managed: {},
      routingFor: candidate => candidate === key ? { target: agentTarget, key } : undefined,
      setupConnectedServiceFacts: choices === undefined ? undefined
        : { purposes: [{ purpose, service, teamResource: null, target: account('saved') }] },
    });
  };
  const native = { v: 2, bindingsByServiceId: { [serviceId]: { source: 'native' } } };
  expect.soft(start({ preset })).toMatchObject({ ok: true, input: { connectedServices: native } });
  expect.soft(start({ preset, row })).toMatchObject({ ok: true, input: { connectedServices: native } });
  const explicit = { v: 2, bindingsByServiceId: {
    [serviceId]: { source: 'connected', selection: 'profile', profileId: 'launch' },
  } } as const;
  expect(start({ preset, row }, explicit)).toMatchObject({ ok: true, input: { connectedServices: explicit } });
});

it('reads both saved account purposes before completing a Session start', () => {
  const agentTarget = { kind: 'agent', identity: { pluginId: 'test.agent', localId: 'agent' } } as const;
  const key = buildBackendTargetKeyV2(agentTarget);
  const choice = (id: string) => {
    const service = { pluginId: 'test.accounts', localId: id };
    const purpose = { consumer: agentTarget.identity, purpose: id };
    const selection = { source: 'team_resource', resourceId: id, deliveryMode: 'brokered' } as const;
    const resource = TeamCredentialResourceCatalogEntryV1Schema.parse({
      id, teamId: 'studio', resourceRevision: 7, readiness: { kind: 'available' }, mayBroker: true, mayReceiveDirect: false,
      displayName: null, sourceOwnerDisplayName: null, recoveryAction: null, directMaterialState: 'never_delivered',
      sessionUsePolicy: 'personal_allowed', providerModels: [], connectedServiceSelections: [selection],
      sourcePresentation: { kind: 'connected_service', service },
    });
    return { selected: { purpose, choice: { account: 'team' as const, resourceId: id } },
      fact: { purpose, service, target: null, teamResource: null }, resource };
  };
  const auth = choice('auth');
  const search = choice('search');
  const preset = LaunchProfileV2Schema.parse({ v: SESSION_PRESET_BODY_VERSION, id: 'work', name: 'Work',
    createdAt: 1, updatedAt: 1, connectedAccounts: [auth.selected] });
  const documents = { preset, row: { connectedAccounts: [search.selected] } };
  const input = { agentTarget };
  const choices = readSessionStartSetupConnectedAccountsV1(input, documents);
  if (choices === undefined) throw new Error('Expected saved account choices');
  const purposes = [auth.fact, search.fact];
  const resourceIds = readSessionSetupConnectedResourceIdsV1(choices, purposes, input);
  const start = (facts: SessionStartConnectedServiceFactsV1) => projectSessionSpawnStartV1(input, { documents, managed: {},
    routingFor: candidate => candidate === key ? { target: agentTarget, key } : undefined,
    setupConnectedServiceFacts: facts,
  });
  expect(start({ purposes, resources: [auth.resource, search.resource].filter(item => resourceIds.includes(item.id)) }))
    .toMatchObject({ ok: true, input: { teamCredentialBindings: [
      { resourceId: 'auth', deliveryMode: 'brokered' }, { resourceId: 'search', deliveryMode: 'brokered' },
    ] } });

  const resourceDiscovery = { resourceIds, failures: [
    { teamId: 'search-team', error: 'team_authentication_required' as const },
  ] };
  const unknownOwner = { purposes, resources: [], resourceDiscovery };
  const genericRefusal = { ok: false, refusal: { code: 'resource_unavailable', purpose: auth.fact.purpose,
    recovery: 'use_own_account_for_start' } };
  expect(start(unknownOwner)).toMatchObject(genericRefusal);

  const knownOwner = { ...unknownOwner, purposes: [{ ...auth.fact, teamResource: {
    teamId: auth.resource.teamId, selection: auth.resource.connectedServiceSelections[0]!,
  } }, search.fact] };
  expect(start(knownOwner)).toMatchObject(genericRefusal);
  expect(start({ ...knownOwner, resourceDiscovery: { ...resourceDiscovery, failures: [...resourceDiscovery.failures,
    { teamId: auth.resource.teamId, error: 'team_authentication_policy_unavailable' as const },
  ] } })).toMatchObject({ ok: false, refusal: { code: 'team_authentication_policy_unavailable', purpose: auth.fact.purpose,
    recovery: 'use_own_account_for_start' } });
});

it('preserves the Home refusal for a saved Team account whose routes are unavailable', () => {
  const target = { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } as const;
  const targetKey = buildBackendTargetKeyV2(target);
  const purpose = { consumer: target.identity, purpose: 'auth' };
  const service = { pluginId: 'happier.agent.codex', localId: 'openai-codex' };
  const resourceId = 'team-credential';
  const selection = { source: 'team_resource', resourceId, deliveryMode: 'brokered' } as const;
  const resource = TeamCredentialResourceCatalogEntryV1Schema.parse({
    id: resourceId, teamId: 'team-a', displayName: null, sourceOwnerDisplayName: null, resourceRevision: 7,
    readiness: { kind: 'available' }, recoveryAction: null, mayBroker: true, mayReceiveDirect: false,
    directMaterialState: 'never_delivered', sessionUsePolicy: 'personal_allowed', providerModels: [],
    connectedServiceSelections: [selection], sourcePresentation: { kind: 'connected_service', service },
  });
  const preset = LaunchProfileV2Schema.parse({ v: SESSION_PRESET_BODY_VERSION, id: 'my-work', name: 'Work',
    createdAt: 1, updatedAt: 1, connectedAccounts: [{ purpose, choice: { account: 'team', resourceId } }] });
  const launch = (row: typeof resource) => projectSessionSpawnStartV1({
    agentTarget: target, directory: { kind: 'managed' }, executionTarget: { serverId: 'home', machineId: 'machine' },
  }, {
    documents: { preset }, routingFor: candidate => candidate === targetKey ? { target, key: targetKey } : undefined,
    managed: {}, setupConnectedServiceFacts: { purposes: [{ purpose, service, target: null, teamResource: null }], resources: [row] },
  });
  expect(launch(resource)).toMatchObject({ ok: true, input: { teamCredentialBindings: [
    { resourceId, expectedResourceRevision: 7, deliveryMode: 'brokered' },
  ] } });
  expect(launch({ ...resource, readiness: { kind: 'update_required' }, connectedServiceSelections: [] }))
    .toMatchObject({ ok: false, refusal: { code: 'update_required', purpose } });
});

it('overrides only the named service and skips readiness for its displaced Team purpose', () => {
  const agentTarget = { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } as const;
  const key = buildBackendTargetKeyV2(agentTarget);
  const auth = { consumer: agentTarget.identity, purpose: 'auth' };
  const publish = { consumer: agentTarget.identity, purpose: 'publish' };
  const authService = { pluginId: 'test.accounts', localId: 'auth' };
  const publishService = { pluginId: 'test.accounts', localId: 'publish' };
  const personal = { kind: 'group', service: authService, groupId: 'requester-group' } as const;
  const purposes = [
    { purpose: auth, service: authService, target: personal, teamResource: null },
    { purpose: publish, service: publishService, target: null, teamResource: null },
  ];
  const publishBinding = { source: 'team_resource', resourceId: 'publisher', deliveryMode: 'brokered' } as const;
  const publisher = TeamCredentialResourceCatalogEntryV1Schema.parse({
    id: 'publisher', teamId: 'team-a', displayName: null, sourceOwnerDisplayName: null, resourceRevision: 7,
    readiness: { kind: 'available' }, recoveryAction: null, mayBroker: true, mayReceiveDirect: false,
    directMaterialState: 'never_delivered', sessionUsePolicy: 'personal_allowed', providerModels: [],
    connectedServiceSelections: [publishBinding], sourcePresentation: { kind: 'connected_service', service: publishService },
  });
  const blockedAuth = TeamCredentialResourceCatalogEntryV1Schema.parse({
    ...publisher, id: 'auth', readiness: { kind: 'update_required' }, connectedServiceSelections: [],
    sourcePresentation: { kind: 'connected_service', service: authService },
  });
  const preset = LaunchProfileV2Schema.parse({ v: SESSION_PRESET_BODY_VERSION, id: 'publish', name: 'Publish',
    createdAt: 1, updatedAt: 1, connectedAccounts: [
      { purpose: auth, choice: { account: 'team', resourceId: blockedAuth.id } },
      { purpose: publish, choice: { account: 'team', resourceId: publisher.id } },
    ],
  });
  const nativeAuth = { v: 2, bindingsByServiceId: {
    [buildQualifiedPluginContributionKey(authService)]: { source: 'native' },
  } } as const;
  const decide = (connectedServices?: typeof nativeAuth | null, useOwnAccountForPurpose?: typeof auth,
    facts: SessionStartConnectedServiceFactsV1['purposes'] = purposes, managed: ManagedSessionDefaultsContext = {}) => {
    const input = {
      agentTarget, directory: { kind: 'managed' } as const, executionTarget: { serverId: 'home', machineId: 'machine' },
      connectedServices, ...(useOwnAccountForPurpose ? { useOwnAccountForPurpose } : {}),
    };
    // Null is a resolver-only control. The one-start choice goes through public Action admission.
    const parsed = useOwnAccountForPurpose ? SessionSpawnNewActionInputV2Schema.safeParse(input) : null;
    if (parsed) {
      expect(parsed.success, parsed.success ? undefined : JSON.stringify(parsed.error.issues)).toBe(true);
      if (!parsed.success) throw parsed.error;
    }
    return projectSessionSpawnStartV1(parsed?.data ?? input, {
      documents: { preset }, routingFor: candidate => candidate === key ? { target: agentTarget, key } : undefined,
      managed, setupConnectedServiceFacts: { purposes: facts, resources: [blockedAuth, publisher] },
    });
  };

  expect(readSessionSetupConnectedResourceIdsV1({ preset: preset.connectedAccounts! }, purposes, { connectedServices: nativeAuth }))
    .toEqual([publisher.id]);
  expect(decide(nativeAuth)).toMatchObject({ ok: true, input: {
    connectedServices: { v: 2, bindingsByServiceId: {
      ...nativeAuth.bindingsByServiceId, [buildQualifiedPluginContributionKey(publishService)]: publishBinding,
    } },
    teamCredentialBindings: [{ resourceId: 'publisher', expectedResourceRevision: 7, deliveryMode: 'brokered' }],
  } });
  expect(decide(null)).toMatchObject({ ok: true, input: { connectedServices: null } });
  expect(decide()).toMatchObject({ ok: false, refusal: {
    code: 'update_required', purpose: auth, recovery: 'use_own_account_for_start',
  } });

  expect(readSessionSetupConnectedResourceIdsV1({ preset: preset.connectedAccounts! }, purposes, { useOwnAccountForPurpose: auth }))
    .toEqual([publisher.id]);
  expect(usesRequesterSessionSetupConnectedAccountsV1({ preset: preset.connectedAccounts! }, purposes, { useOwnAccountForPurpose: auth })).toBe(true);
  const own = decide(undefined, auth);
  expect(own).toMatchObject({ ok: true, input: {
    connectedServices: { v: 2, bindingsByServiceId: {
      [buildQualifiedPluginContributionKey(authService)]: { source: 'connected', selection: 'group', groupId: personal.groupId },
      [buildQualifiedPluginContributionKey(publishService)]: publishBinding,
    } },
    teamCredentialBindings: [{ resourceId: 'publisher', expectedResourceRevision: 7, deliveryMode: 'brokered' }],
  } });
  if (own.ok) expect(own.input).not.toHaveProperty('useOwnAccountForPurpose');
  expect(decide()).toMatchObject({ ok: false, refusal: { code: 'update_required', purpose: auth } });
  expect(decide(undefined, auth, purposes.map(purpose => ({ ...purpose, target: null }))))
    .toMatchObject({ ok: false, refusal: { code: 'connected_services_default_unavailable', purpose: auth } });
  expect(decide(undefined, auth, purposes, { policyDefaults: { locked: true, organization: 'Example', values: {
    connectedServicesByAgentTargetKey: { [key]: [{ ...purposes[0], target: null }] },
  } } })).toMatchObject({ ok: false, refusal: { code: 'permission_denied', purpose: auth } });
});

it('signs an Agent in with the account named for this start, then the one its Preset names, and leaves out the alternatives', () => {
  const agentTarget = { kind: 'agent', identity: { pluginId: 'test.agent', localId: 'agent' } } as const;
  const key = buildBackendTargetKeyV2(agentTarget);
  const service = (localId: string) => ({ pluginId: 'test.accounts', localId });
  const purposeOf = (purpose: string) => ({ consumer: agentTarget.identity, purpose });
  const saved = (localId: string, accountId: string) => ({ kind: 'account' as const, account: { service: service(localId), accountId } });
  const purposes = [
    { purpose: purposeOf('subscription'), service: service('subscription'), target: saved('subscription', 'saved-subscription'), teamResource: null, exclusiveGroup: 'model' },
    { purpose: purposeOf('key'), service: service('key'), target: saved('key', 'saved-key'), teamResource: null, exclusiveGroup: 'model' },
    { purpose: purposeOf('search'), service: service('search'), target: null, teamResource: null },
  ];
  const personal = (localId: string) => ({ purpose: purposeOf(localId), choice: { account: 'personal', target: saved(localId, `preset-${localId}`) } });
  const own = (localId: string) => ({ purpose: purposeOf(localId), choice: { account: 'own' } });
  const bound = (localId: string, profileId: string) => ({ [`test.accounts/${localId}`]: { source: 'connected' as const, selection: 'profile' as const, profileId } });
  const native = (localId: string) => ({ [`test.accounts/${localId}`]: { source: 'native' as const } });
  const decide = (connectedAccounts: (ReturnType<typeof personal> | ReturnType<typeof own>)[], named?: Record<string, ReturnType<typeof bound>[string] | ReturnType<typeof native>[string]>) => {
    const start = projectSessionSpawnStartV1({ agentTarget, directory: { kind: 'managed' }, executionTarget: { serverId: 'home', machineId: 'machine' },
      ...(named ? { connectedServices: { v: 2, bindingsByServiceId: named } } : {}) }, {
      documents: { preset: LaunchProfileV2Schema.parse({ v: SESSION_PRESET_BODY_VERSION, id: 'preset', name: 'Preset', createdAt: 1, updatedAt: 1, connectedAccounts }) },
      routingFor: candidate => candidate === key ? { target: agentTarget, key } : undefined,
      managed: {}, setupConnectedServiceFacts: { purposes },
    });
    return start.ok ? start.input.connectedServices?.bindingsByServiceId : start.refusal;
  };

  expect(decide([personal('subscription'), personal('search')], bound('key', 'mine'))).toEqual({ ...bound('key', 'mine'), ...bound('search', 'preset-search') });
  expect(decide([personal('key')], bound('subscription', 'mine'))).toEqual(bound('subscription', 'mine'));
  expect(decide([own('subscription'), personal('key')])).toEqual(bound('key', 'preset-key'));
  expect(decide([personal('key')], native('subscription'))).toEqual({ ...native('subscription'), ...bound('key', 'preset-key') });
  // Nothing here says which of the two is meant: both saved, or both sent by an App that names every account.
  expect(decide([own('subscription'), own('key')])).toEqual({ ...bound('subscription', 'saved-subscription'), ...bound('key', 'saved-key') });
  expect(decide([], { ...bound('subscription', 'mine'), ...bound('key', 'mine') })).toEqual({ ...bound('subscription', 'mine'), ...bound('key', 'mine') });
  expect(decide([personal('subscription'), personal('key')])).toMatchObject({ code: 'connected_account_selection_conflict' });

  const team = [{ purpose: purposeOf('subscription'), choice: { account: 'team' as const, resourceId: 'team-subscription' } }];
  expect(readSessionSetupConnectedResourceIdsV1({ preset: team }, purposes)).toEqual(['team-subscription']);
  expect(readSessionSetupConnectedResourceIdsV1({ preset: team }, purposes, { connectedServices: { v: 2, bindingsByServiceId: bound('key', 'mine') } })).toEqual([]);
});

it.each([{}, { approvalProfileId: null }])('projects an independent Start as JSON while preserving an explicit profile clear (%j)', approval => {
  const agentTarget = { kind: 'agent', identity: { pluginId: 'happier.agent.opencode', localId: 'opencode' } } as const;
  const executionTarget = { serverId: 'home', machineId: 'machine' };
  const directory = { kind: 'path', path: '/workspace/project' } as const;
  const key = buildBackendTargetKeyV2(agentTarget);
  const start = projectSessionSpawnStartV1({ agentTarget, executionTarget, directory, ...approval }, {
    routingFor: candidate => candidate === key ? { target: agentTarget, key } : undefined,
    managed: {},
  });
  if (!start.ok) throw new Error(start.refusal.code);
  const admitted = admitSessionSpawnNewActionInputV2(start.input);
  const projected = projectSessionSpawnNewActionInputV2(admitted);
  expect(() => normalizeStrictJsonValue(projected)).not.toThrow();
  const action = normalizeStrictJsonValue(projected);
  expect(action).toMatchObject({ agentTarget, executionTarget, directory, ...approval });
  if (!Object.hasOwn(approval, 'approvalProfileId')) expect(action).not.toHaveProperty('approvalProfileId');
  expect(action).not.toHaveProperty('capabilitySelection');
});

it('leaves an inherited approval profile to its source instead of submitting it as a chosen one', () => {
  const agentTarget = { kind: 'agent', identity: { pluginId: 'happier.agent.opencode', localId: 'opencode' } } as const;
  const key = buildBackendTargetKeyV2(agentTarget);
  const start = (approvalProfileId?: string | null) => projectSessionSpawnStartV1({ agentTarget,
    executionTarget: { serverId: 'home', machineId: 'machine' }, directory: { kind: 'path', path: '/workspace/project' },
    ...(approvalProfileId === undefined ? {} : { approvalProfileId }),
  }, {
    routingFor: candidate => candidate === key ? { target: agentTarget, key } : undefined,
    managed: { teamDefaults: { team: { approvalProfileId: 'team-profile' }, groups: {} } },
  });
  // A Team's profile may only tighten the member's own approvals; a chosen one replaces them.
  const inherited = start();
  if (!inherited.ok) throw new Error(inherited.refusal.code);
  expect(inherited.input.approvalProfileId).toBeUndefined();
  expect(inherited.managed.approvalProfileId).toMatchObject({ value: 'team-profile', teamOrGroupDerived: true });
  expect(start('chosen-profile')).toMatchObject({ ok: true, input: { approvalProfileId: 'chosen-profile' } });
  expect(start(null)).toMatchObject({ ok: true, input: { approvalProfileId: null } });
});
