import { SessionCreationKeyV1Schema } from '@happier-dev/protocol/sessions/creation/sessionCreationIdentityV1';
import axios from 'axios';
import nacl from 'tweetnacl';
import { afterEach, expect, it, vi } from 'vitest';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { AccountSettingsSchema } from '@happier-dev/protocol/account/settings/accountSettings';
import { projectWorkflowMaterializationLaunchFacts } from '@happier-dev/protocol/automations/automationArmedWorkflowMaterialV1';
import { API_TOKEN_FULL_GRANT_V1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { LaunchProfileV2Schema, SESSION_PRESET_BODY_VERSION } from '@happier-dev/protocol/profiles/v2/schema';
import { TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1,
  type TeamCredentialResourceDiscoveryPageV1 } from '@happier-dev/protocol/teams/credentials/resourceV1';
import { projectRequesterAccountActionAuthorization } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { configuration } from '@/configuration';
import { writeCredentialsTokenOnly } from '@/persistence';
import { createCliActionDeps } from '@/session/actions/createCliActionDeps';
import { createPrepareSessionSpawnInput } from '@/session/creation/prepareSessionSpawnInput';
import { readSessionStartConnectedServiceFacts } from '@/session/creation/readSessionStartConnectedServiceFacts';
import { readAgentPurposeDefaults } from '@/session/services/spawnConnectedServicesDefaults';
import { deriveSessionCreationTagV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationIdentityV1';
import { SessionSpawnNewInputV2Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';
import { resolveAgentStartBaselineSelectionV1 } from '@happier-dev/protocol/actions/executor/agentStartAdmission';
import { resolveLeveledSettingV1 } from '@happier-dev/protocol/teams/managedDefaults';
import type { ManagedSessionDefaultsContext } from '@happier-dev/protocol/teams/managedDefaults';
import type { ManagedConnectedServiceDefaultV1 } from '@happier-dev/protocol/teams/managedSessionDefaultsV1';
import type { SessionStartDocumentsV1 } from '@happier-dev/protocol/sessions/creation/projectSessionSpawnStartV1';
import type { ResolvedRoleV1 } from '@happier-dev/protocol/prompts/roles/rolesV1';
import { createAccountEncryptionCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import { createRequesterCurrentnessSocketHarness } from '@/testkit/backends/requesterCurrentnessSocketHarness';

// Home HTTP is the boundary. The Session issuer's carrier, custody choice and catalog read stay real.
afterEach(() => vi.restoreAllMocks());

const home = { serverId: 'home', serverHttpBaseUrl: 'https://crew-accounts.test' };
const machine = { kind: 'machine', machineId: 'machine' } as const;
const agentTarget = { kind: 'agent', identity: { pluginId: 'happier.agent.muse', localId: 'muse' } } as const;

/** What an Agent's start carries: the root its Session signed, for the person that Session belongs to. */
async function agentStart(custody: 'carried' | 'missing', ownSettings?: object): Promise<ActionExecutorContext> {
  const caller = { kind: 'session', sessionId: 'lead', starterDepth: 0, turnDepth: 0 } as const;
  const root = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'signed-authorization', binding: {
    accountId: 'requester', custodianAccountId: 'custodian', accountEncryptionMode: 'plain',
    authentication: { kind: 'terminal', tokenEpoch: 1 }, serverIdentityId: home.serverId,
    machineId: machine.machineId, installationId: 'installed', target: machine, actionId: 'session.spawn_new',
    requestId: 'start', requestEnvelopeDigest: 'a'.repeat(43),
    sessionActionOrigin: { v: 1, caller, sourceTurnId: 'turn', callerPermissionMode: null, requestId: 'start' },
    sessionActionSource: { machineId: machine.machineId, installationId: 'installed' },
  } });
  const attribution = { serverId: home.serverId, accountId: 'requester', machineId: machine.machineId, installationId: 'installed' };
  const authorization = custody === 'missing' ? root : await projectRequesterAccountActionAuthorization({
    authorization: root, serverIdentityId: home.serverId,
    bootstrap: { credentials: { token: 'requester-token', encryption: null, ...(ownSettings ? { requesterSessionCredentialScope: {
      ...home, requesterSession: { sessionId: caller.sessionId, attribution } } } : {}) }, serverHttpBaseUrl: home.serverHttpBaseUrl,
      attribution, getBoundSessionId: () => caller.sessionId, isCurrent: async () => true,
      // Only some Sessions hold their person's private Settings.
      ...(ownSettings ? { readAccountSettings: async () => ({ ...ownSettings }) } : {}) },
  });
  if (!authorization) throw new Error('Expected the Session requester transport');
  return { surface: 'mcp', authority: 'account_automation', serverId: home.serverId, actionCaller: caller,
    externalActionExecutionAuthorization: authorization, externalActionTarget: machine };
}

const custodian = { token: 'custodian-token', encryption: null };

function crewRowFacts(context: ActionExecutorContext, account: 'team' | 'own' | 'personal' = 'team', credentials = custodian) {
  const [purpose] = readAgentPurposeDefaults({ agentId: 'muse' });
  if (!purpose) throw new Error('The Muse Agent declares no account purpose');
  const deps = createCliActionDeps({ credentials, token: credentials.token,
    mode: 'plain', sessionId: 'lead', ctx: null, ...home, serverIdentityId: home.serverId,
    externalActionMachineInstallationId: 'installed', externalActionMachineRequestPrivateKey: nacl.sign.keyPair().secretKey });
  return deps.readCrewRunSetupConnectedServiceFacts!({ agentTarget, machineId: machine.machineId, context,
    choices: { row: [{ purpose: purpose.purpose, choice: account === 'own' ? { account }
      : account === 'team' ? { account, resourceId: 'shared' }
        : { account, target: { kind: 'account', account: { service: purpose.service, accountId: 'work' } } } }] } });
}

const shared = { id: 'shared', teamId: 'team', displayName: { content: { t: 'plain', v: 'Shared' }, recipientEnvelope: null }, resourceRevision: 1,
  readiness: { kind: 'available' }, recoveryAction: null, mayBroker: true, mayReceiveDirect: false,
  directMaterialState: 'never_delivered', sessionUsePolicy: 'personal_allowed',
  connectedServiceSelections: [{ source: 'team_resource', resourceId: 'shared', deliveryMode: 'brokered' }],
  sourcePresentation: { kind: 'connected_service', service: { pluginId: 'happier.agent.muse', localId: 'muse-account' } }, providerModels: [] };

/** Home lets only the requester see the shared account. */
async function withHome(visible: boolean, use: (reads: string[]) => Promise<void>,
    failures: TeamCredentialResourceDiscoveryPageV1['failures'] = []) {
  const channel = await createRequesterCurrentnessSocketHarness();
  const reads: string[] = [];
  vi.spyOn(axios, 'get').mockImplementation(async url => ({ status: 200, data: String(url).endsWith('/currentness')
    ? { mode: 'plain', version: 0, settingsVersion: 0, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 }
    : { mode: 'plain', updatedAt: 1 } }));
  vi.spyOn(axios, 'request').mockImplementation(async config => {
    if (!String(config.url).endsWith(TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1)) {
      throw new Error(`Unexpected Home request ${config.url}`);
    }
    const bearer = String(config.headers?.Authorization);
    reads.push(bearer);
    const requester = bearer === 'Bearer requester-token';
    return { status: 200, data: { resources: requester && visible ? [shared] : [], nextCursor: null,
      failures: requester ? failures : [] } };
  });
  try { await use(reads); } finally { await channel.close(); }
}

it('reads a Crew row\'s Team account as the person whose Agent starts it', async () => {
  await withHome(true, async reads => {
    await expect(crewRowFacts(await agentStart('carried'))).resolves.toMatchObject({ resources: [{ id: 'shared' }] });
    expect(reads).toEqual(['Bearer requester-token']);
  });
});

it('does not offer a Crew row’s Team account when the requester cannot see it', async () => {
  await withHome(false, async reads => {
    await expect(crewRowFacts(await agentStart('carried'))).resolves.toMatchObject({ resources: [] });
    expect(reads).toEqual(['Bearer requester-token']);
  });
});

it('never reads for a start that carries nobody\'s own custody', async () => {
  await withHome(true, async reads => {
    await expect(crewRowFacts(await agentStart('missing'))).rejects.toMatchObject({ errorCode: 'target_unavailable',
      details: { reason: 'requester_account_unavailable' } });
    expect(reads).toEqual([]);
  });
});

it('does not open private Settings the starting Session does not hold', async () => {
  await withHome(true, async reads => {
    await expect(crewRowFacts(await agentStart('carried'), 'own')).rejects.toMatchObject({ errorCode: 'target_unavailable',
      details: { reason: 'requester_account_unavailable' } });
    expect(reads).toEqual([]);
  });
});

it.each([
  { name: 'admits the selected account', visible: true, refusal: null, failures: [], batch: false },
  { name: 'requires Team sign-in', visible: false, refusal: 'team_authentication_required', batch: false,
    failures: [{ teamId: 'team', error: 'team_authentication_required' }] },
  { name: 'reports a failure from another selected Team', visible: false, refusal: 'resource_unavailable', batch: true,
    failures: [{ teamId: 'other-team', error: 'team_authentication_required' }] },
] as const)('prepares the requester’s Preset when Home $name', async ({ visible, refusal, batch, failures }) => {
  await withHome(visible, async reads => {
    const target = batch ? { kind: 'agent', identity: { pluginId: 'happier.agent.droid', localId: 'droid' } } as const : agentTarget;
    const [purpose, otherPurpose] = readAgentPurposeDefaults({ agentId: batch ? 'droid' : 'muse' });
    if (!purpose || (batch && !otherPurpose)) throw new Error('Expected the Agent’s account purposes');
    const prepare = createPrepareSessionSpawnInput({ credentials: { token: 'custodian-token', encryption: null }, token: 'custodian-token',
      mode: 'plain', sessionId: 'lead', ctx: null, ...home, serverIdentityId: home.serverId,
      externalActionMachineInstallationId: 'installed', externalActionMachineRequestPrivateKey: nacl.sign.keyPair().secretKey,
    }, home, { spawnConnectedServicesList: async () => { throw new Error('No separate account choice was made'); } });
    const preset = LaunchProfileV2Schema.parse({
      v: SESSION_PRESET_BODY_VERSION,
      id: 'saved',
      name: 'Shared account',
      createdAt: 1,
      updatedAt: 1,
      connectedAccounts: [{ purpose: purpose.purpose, choice: { account: 'team', resourceId: 'shared' } },
        ...(batch && otherPurpose ? [{ purpose: otherPurpose.purpose, choice: { account: 'team', resourceId: 'other' } }] : [])],
    });
    const prepared = prepare({ agentTarget: target, executionTarget: { serverId: home.serverId, machineId: machine.machineId },
      directory: { kind: 'path', path: '/repo' } }, await agentStart('carried'), { preset });
    if (refusal) {
      await expect(prepared).rejects.toMatchObject({ errorCode: refusal, effectAttempted: false,
        details: { recovery: 'use_own_account_for_start', purpose: purpose.purpose } });
    } else {
      expect(JSON.stringify((await prepared).input.connectedServices)).toContain('"resourceId":"shared"');
    }
    expect(reads).toEqual(['Bearer requester-token']);
  }, [...failures]);
});

/** A start through the API: the root Home signed for an API token of the person whose computer this is. */
const owner = { token: `fixture.${Buffer.from(JSON.stringify({ sub: 'owner',
  provenance: { v: 1, kind: 'account', authority: 'present_user' } })).toString('base64url')}.signature`, encryption: null };
function tokenStart(options: Readonly<{ limited?: boolean; person?: string }> = {}): ActionExecutorContext {
  const person = options.person ?? 'owner';
  const token = { accountId: person, principalId: person, credentialId: 'token', grant: options.limited
    ? { ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: ['session.spawn_new' as const] }, approve: false } : API_TOKEN_FULL_GRANT_V1 };
  const root = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'signed-token-root', binding: { ...token,
    custodianAccountId: 'owner', serverIdentityId: home.serverId, machineId: machine.machineId, installationId: 'installed',
    target: machine, actionId: 'session.spawn_new', requestId: 'start', requestEnvelopeDigest: 'a'.repeat(43), admittedMachineRole: 'manage' } });
  return { surface: 'api', authority: 'account_automation', serverId: home.serverId, externalActionCredential: token,
    externalActionExecutionAuthorization: root, externalActionTarget: machine };
}

function musePurpose() {
  const [purpose] = readAgentPurposeDefaults({ agentId: 'muse' });
  if (!purpose) throw new Error('The Muse Agent declares no account purpose');
  return purpose;
}

/** Home answers for the computer's own sign-in, and says whether the token is still valid. */
async function withOwnersHome(options: Readonly<{ entitled?: boolean; mode?: 'e2ee'; revoked?: boolean; settings?: object; purposes?: 'unreadable'; saved?: readonly object[] }>, use: (reads: string[]) => Promise<void>) {
  const reads: string[] = [];
  vi.spyOn(axios, 'get').mockImplementation(async url => {
    const path = new URL(String(url)).pathname;
    // Only the owner's private Settings know which account is their saved default.
    if (path === '/v2/account/settings') return { status: 200, data: { version: 1, content: { t: 'plain', v: options.settings ?? {} } } };
    if (path === '/v2/account/settings/history') return { status: 200, data: { snapshots: [] } };
    if (path.endsWith('/account/encryption')) return { status: 200, data: { mode: options.mode ?? 'plain', updatedAt: 1 } };
    if (path.endsWith('/connected-accounts/purposes')) {
      if (options.purposes) return { status: 503, data: { error: 'unavailable' } };
      const { purpose, service } = musePurpose();
      return { status: 200, data: { status: 'present', revision: 1, content: { t: 'plain', v: { key: 'purposes', value: { v: 1,
        bindings: options.saved ?? [{ purpose, target: { kind: 'account', account: { service, accountId: 'default' } } }] } } } } };
    }
    if (!path.endsWith('/currentness')) throw new Error(`Unexpected Home request ${String(url)}`);
    return { status: 200, data: { ...createAccountEncryptionCurrentnessFixture(options.mode ? { mode: options.mode } : {}), settingsVersion: 1 } };
  });
  vi.spyOn(axios, 'post').mockImplementation(async url => options.revoked
    ? { status: 401, data: { error: 'invalid_token' } }
    : { status: 200, data: String(url).endsWith('/lookup-by-tags') ? { sessions: [] } : { ok: true } });
  vi.spyOn(axios, 'request').mockImplementation(async config => {
    if (!String(config.url).endsWith(TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1)) throw new Error(`Unexpected Home request ${config.url}`);
    reads.push(`${JSON.stringify(config.headers)} ${JSON.stringify(config.data)}`);
    return options.entitled === false
      ? { status: 200, data: { resources: [], nextCursor: null, failures: [] } }
      : { status: 200, data: { resources: [shared], nextCursor: null, failures: [] } };
  });
  await use(reads);
}

it('reads the Team account a full token\'s start names as the owner of this computer', async () => {
  await withOwnersHome({}, async reads => {
    await expect(crewRowFacts(tokenStart(), 'team', owner)).resolves.toMatchObject({ resources: [{ id: 'shared' }] });
    expect(reads).toHaveLength(1);
    expect(reads[0]).toContain(`Bearer ${owner.token}`);
    expect(reads[0]).toContain('shared');
    expect(reads[0]).not.toContain('signed-token-root');
  });
});

it('lets a full token\'s start name one of its owner\'s own accounts', async () => {
  await withOwnersHome({}, async reads => {
    await expect(crewRowFacts(tokenStart(), 'personal', owner)).resolves.toMatchObject({ purposes: expect.any(Array) });
    expect(reads).toEqual([]);
  });
});

it('lends a start on somebody else\'s computer the account chosen for the place its Agent runs', async () => {
  await writeCredentialsTokenOnly(owner);
  const factory = { pluginId: 'happier.agent.droid', localId: 'factory-cloud' };
  const consumer = { pluginId: factory.pluginId, localId: 'droid' };
  const saved = (purpose: string) => ({ purpose: { consumer, purpose }, target: { kind: 'account', account: { service: factory, accountId: purpose } } });
  const { readAgentSignInDefault } = await import('@/daemon/connectedServices/sessionGrants/lendConnectedAccounts');
  const lent = async (place: 'local' | 'cloud') => (await readAgentSignInDefault({ credentials: owner, serverHttpBaseUrl: home.serverHttpBaseUrl,
    isCurrent: async () => true }, { kind: 'agent', identity: consumer }, place))?.bindingsByServiceId['happier.agent.droid/factory-cloud'];
  await withOwnersHome({ saved: [saved('factory-api-key'), saved('factory-cloud')] }, async () => {
    await expect(lent('cloud')).resolves.toMatchObject({ profileId: 'factory-cloud' });
    await expect(lent('local')).resolves.toMatchObject({ profileId: 'factory-api-key' });
  });
  await withOwnersHome({ saved: [saved('factory-api-key')] }, async () => {
    expect((await lent('cloud'))?.source ?? 'native').toBe('native');
  });
});

it('uses the saved default account of its owner for a full token\'s start', async () => {
  await writeCredentialsTokenOnly(owner);
  await withOwnersHome({}, async reads => {
    const facts = await runWithServerHttpBaseUrl(home.serverHttpBaseUrl, () => crewRowFacts(tokenStart(), 'own', owner));
    const { purpose, service } = musePurpose();
    expect(facts.purposes.find(entry => entry.purpose.purpose === purpose.purpose)?.target)
      .toEqual({ kind: 'account', account: { service, accountId: 'default' } });
    expect(reads).toEqual([]);
  });
});

it.each([
  { name: 'a limited token', start: { limited: true } },
  { name: 'somebody else\'s token on this computer', start: { person: 'guest' } },
])('never reads the saved default account for $name', async ({ start }) => {
  await withOwnersHome({}, async reads => {
    await expect(crewRowFacts(tokenStart(start), 'own', owner)).rejects.toMatchObject({ errorCode: 'target_unavailable',
      details: { reason: 'requester_account_unavailable' } });
    expect(reads).toEqual([]);
    expect(vi.mocked(axios.get)).not.toHaveBeenCalled();
  });
});

it('does not offer a Team account its owner may no longer use', async () => {
  await withOwnersHome({ entitled: false }, async reads => {
    await expect(crewRowFacts(tokenStart(), 'team', owner)).resolves.toMatchObject({ resources: [] });
    expect(reads).toHaveLength(1);
  });
});

it.each([
  { name: 'a revoked token', home: { revoked: true }, start: {}, reads: 0,
    refusal: { errorCode: 'credential_scope_denied', details: { reason: 'credential_not_current' } } },
  { name: 'an encrypted Account', home: { mode: 'e2ee' as const }, start: {}, reads: 0,
    refusal: { errorCode: 'credential_scope_denied', details: { reason: 'encrypted_account_not_supported' } } },
  { name: 'a limited token', home: {}, start: { limited: true }, reads: 0,
    refusal: { errorCode: 'target_unavailable', details: { reason: 'requester_account_unavailable' } } },
  { name: 'somebody else\'s token on this computer', home: {}, start: { person: 'guest' }, reads: 0,
    refusal: { errorCode: 'target_unavailable', details: { reason: 'requester_account_unavailable' } } },
])('refuses a token\'s start with a named Team account for $name', async ({ home: answers, start, reads: expected, refusal }) => {
  await withOwnersHome(answers, async reads => {
    await expect(crewRowFacts(tokenStart(start), 'team', owner)).rejects.toMatchObject(refusal);
    expect(reads).toHaveLength(expected);
  });
});

const musePlain = 'agent:happier.agent.muse/muse';
const savedDefaults = { sessionDefaultPermissionModeByTargetKey: { [musePlain]: 'yolo' }, providerDefaultModelSelectionsByAgentTargetKeyV1: {
  [musePlain]: { v: 1, ref: { agentTargetKey: musePlain, providerConnectionId: null, modelId: 'saved-model' }, updatedAt: 1 } } };

/** A start through the API that names only an Agent: what this computer launches for it. */
async function startThatNamesNothing(context: ActionExecutorContext, machineId: string = machine.machineId) {
  await writeCredentialsTokenOnly(owner);
  const launched: unknown[] = [];
  const credentials = { ...owner, credentialProvenance: 'stored_session' as const };
  const deps = createCliActionDeps({ credentials, token: owner.token, mode: 'plain', sessionId: '', ctx: null, ...home, serverIdentityId: home.serverId,
    externalActionMachineInstallationId: 'installed', externalActionMachineRequestPrivateKey: nacl.sign.keyPair().secretKey,
    // The launch itself is the system boundary.
    sessionSpawnDirectTargetTransport: { machineId: machine.machineId, readMachineMetadataSnapshot: () => ({ status: 'ready', metadata: {}, metadataVersion: 1 }),
      prepare: async () => ({ ok: true, directory: '/managed', directoryKind: 'managed', directoryCreationRequired: false, checkout: null }),
      spawnedSession: { spawn: async (options: unknown) => { launched.push(options);
        return { type: 'error' as const, errorCode: 'SPAWN_VALIDATION_FAILED' as const, errorMessage: 'Fixture launch refused' }; },
      resolveSpawnSessionByNonce: async () => ({ status: 'not_found' }) } } });
  const prepared = await runWithServerHttpBaseUrl(home.serverHttpBaseUrl, () => deps.prepareSessionSpawnNewInput!({ agentTarget,
    directory: { kind: 'managed' }, ...(machineId === machine.machineId ? {} : { executionTarget: { serverId: home.serverId, machineId } }) }, context));
  const creationKey = SessionCreationKeyV1Schema.parse('names-nothing');
  const settled = machineId !== machine.machineId ? undefined : await runWithServerHttpBaseUrl(home.serverHttpBaseUrl, () => deps.sessionSpawnNew!({
    ...SessionSpawnNewInputV2Schema.parse({ ...prepared.input, creationKey }), creationKey,
    // The computer says that the Agent is installed.
    invokeAgentReadinessAction: async () => ({ ok: true, result: { items: [{ agentId: 'muse', title: 'Muse', installed: true, version: null, latestVersion: null,
      update: { supported: false, command: null }, signIn: { status: 'unknown', loginSupport: 'unsupported' }, platform: { supported: true },
      install: { available: false, mode: 'none', sizeBytes: null, guideUrl: null }, dependencies: [] }] } }),
    actionCaller: { kind: 'host' }, callerSurface: 'api', sessionCreationTag: deriveSessionCreationTagV1({ callerCreationNamespace: 'user', creationKey }),
    context: { ...context, sessionCreationDefaults: prepared.defaults } })).catch((error: unknown) => error);
  return { launched, member: prepared.defaults.context.memberDefaults, settled };
}

it('starts with the saved account, model and permission of its owner when a full token names nothing', async () => {
  await withOwnersHome({ settings: savedDefaults }, async () => {
    const { launched, settled } = await startThatNamesNothing(tokenStart());
    expect(launched, JSON.stringify(settled)).toHaveLength(1);
    expect(launched[0]).toMatchObject({ permissionMode: 'yolo', modelSelection: { ref: { modelId: 'saved-model' } } });
    expect(JSON.stringify(launched[0])).toContain('"profileId":"default"');
  });
});

it('keeps what a locked policy sets before the saved choices of the token\'s owner', async () => {
  const before = Object.getOwnPropertyDescriptor(configuration, 'organizationPolicy');
  Object.defineProperty(configuration, 'organizationPolicy', { configurable: true, value: { status: 'loaded', policy: { schemaVersion: 2,
    organization: 'Example', sessionDefaults: { locked: true, values: { permissionModeByAgentTargetKey: { [musePlain]: 'read-only' },
      modelByAgentTargetKey: { [musePlain]: { v: 1, ref: { agentTargetKey: musePlain, providerConnectionId: null, modelId: 'policy-model' }, updatedAt: 1 } } } } } } });
  try {
    await withOwnersHome({ settings: savedDefaults }, async () => {
      const { launched, settled } = await startThatNamesNothing(tokenStart());
      expect(launched, JSON.stringify(settled)).toHaveLength(1);
      expect(launched[0]).toMatchObject({ permissionMode: 'read-only', modelSelection: { ref: { modelId: 'policy-model' } } });
    });
  } finally {
    if (before) Object.defineProperty(configuration, 'organizationPolicy', before);
    else Reflect.deleteProperty(configuration, 'organizationPolicy');
  }
});

it('fails such a start with the reason when the saved account can\'t be read', async () => {
  await withOwnersHome({ settings: savedDefaults, purposes: 'unreadable' }, async () => {
    const { launched, settled } = await startThatNamesNothing(tokenStart());
    expect(launched).toEqual([]);
    expect(settled).toMatchObject({ code: 'connected_services_default_unavailable',
      reason: 'connected_account_purpose_catalog_unavailable' });
  });
});

it.each([
  { name: 'a limited token', context: () => tokenStart({ limited: true }), machineId: undefined },
  { name: 'somebody else\'s token on this computer', context: () => tokenStart({ person: 'guest' }), machineId: undefined },
  { name: 'a start on another computer', context: () => tokenStart(), machineId: 'elsewhere' },
  { name: 'an Agent\'s own start', context: () => ({ ...tokenStart(), actionCaller: { kind: 'session', sessionId: 'lead', starterDepth: 0, turnDepth: 0 } as const }), machineId: undefined },
])('fills nothing from the owner\'s Settings for $name', async ({ context, machineId }) => {
  await withOwnersHome({ settings: savedDefaults }, async () => {
    const { launched, member } = await startThatNamesNothing(context(), machineId);
    expect(member).toBeNull();
    expect(JSON.stringify(launched)).not.toMatch(/saved-model|yolo|"profileId":"default"/);
    expect(vi.mocked(axios.get).mock.calls.map(([url]) => new URL(String(url)).pathname)).not.toContain('/v2/account/settings');
  });
});

it('starts nothing for a revoked token that names nothing', async () => {
  await withOwnersHome({ settings: savedDefaults, revoked: true }, async () => {
    await expect(startThatNamesNothing(tokenStart())).rejects.toMatchObject({ errorCode: 'credential_scope_denied',
      details: { reason: 'credential_not_current' } });
  });
});

/** An Agent starts a member of its crew as a Session of its own. Returns the accounts that member starts with. */
async function leadStarts(documents: SessionStartDocumentsV1, options: Readonly<{
  saved?: readonly object[]; holdsSettings?: boolean; settings?: object; leadDefaults?: ManagedSessionDefaultsContext;
  /** The lead's own Account asks, instead of another person. */
  sameAccount?: boolean; homeAccount?: ManagedConnectedServiceDefaultV1;
  /** The first read of the saved accounts loses its connection; this is the Home the lead's computer is connected to. */
  interruptedWithComputerAt?: string}> = {}) {
  const channel = await createRequesterCurrentnessSocketHarness();
  try {
    let result: unknown;
    let defaults: Awaited<ReturnType<ReturnType<typeof createPrepareSessionSpawnInput>>>['defaults'] | undefined;
    let bearers: readonly string[] = [];
    await withOwnersHome({ ...(options.saved ? { saved: options.saved } : {}) }, async () => {
      vi.spyOn(axios, 'request').mockResolvedValue({ status: 200, data: { homeDefaults: options.homeAccount
        ? { connectedServicesByAgentTargetKey: { [musePlain]: [options.homeAccount] } } : null } });
      const answer = vi.mocked(axios.get).getMockImplementation()!;
      let interrupted = options.interruptedWithComputerAt === undefined;
      vi.mocked(axios.get).mockImplementation(async (url, config) => {
        if (interrupted || !String(url).endsWith('/connected-accounts/purposes')) return await answer(url, config);
        interrupted = true;
        throw Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' });
      });
      const connection = { phase: 'online', lastConnectedAt: 1 } as const;
      const signIn = options.sameAccount ? { ...custodian,
        token: `x.${Buffer.from(JSON.stringify({ sub: 'requester' })).toString('base64url')}.x` } : custodian;
      const prepare = createPrepareSessionSpawnInput({ credentials: signIn, token: signIn.token,
        mode: 'plain', sessionId: 'lead', ctx: null, ...home, serverIdentityId: home.serverId,
        readCurrentSessionManagedDefaults: async () => options.leadDefaults,
        externalActionMachineInstallationId: 'installed', externalActionMachineRequestPrivateKey: nacl.sign.keyPair().secretKey,
        workflowHomeReadConnection: { read: () => connection, subscribe: listener => { listener(connection); return () => {}; } },
      }, { ...home, serverHttpBaseUrl: options.interruptedWithComputerAt ?? home.serverHttpBaseUrl }, { spawnConnectedServicesList: async () => { throw new Error('No separate account choice was made'); } });
      const context = { ...await agentStart('carried', options.holdsSettings === false ? undefined : options.settings ?? {}), defaultSessionId: 'lead',
        signal: new AbortController().signal };
      const prepared = await runWithServerHttpBaseUrl(home.serverHttpBaseUrl, () => prepare({ ...(documents.row ? { crewRowId: 'member' } : {}),
        executionTarget: { serverId: home.serverId, machineId: machine.machineId }, directory: { kind: 'path', path: '/repo' } }, context, documents));
      result = prepared.input.connectedServices;
      defaults = prepared.defaults;
      bearers = vi.mocked(axios.get).mock.calls.filter(([url]) => String(url).endsWith('/connected-accounts/purposes'))
        .map(([, config]) => String(config?.headers?.Authorization));
    });
    return { connectedServices: result, defaults, bearers };
  } finally { await channel.close(); }
}
const museService = 'happier.agent.muse/muse-account';

it.each([
  { name: 'the lead Project\'s choice over its person\'s own', project: 5, own: null, source: 'personal-project', afterMinutes: 5 },
  { name: 'its person\'s own choice', project: undefined, own: null, source: 'member', afterMinutes: null },
  { name: 'the Team\'s where nobody nearer chose', project: undefined, own: undefined, source: 'team', afterMinutes: 15 },
])('starts an Agent\'s helper with the quiet time that counts: $name', async ({ project, own, source, afterMinutes }) => {
  const id = 'coordinationHelperQuietReport';
  const { defaults } = await leadStarts({}, { sameAccount: true,
    settings: { ...savedDefaults, ...(own === undefined ? {} : { [id]: { afterMinutes: own } }) },
    leadDefaults: { primaryTeamId: 'team', groupIds: [],
      personalProjectDefaults: { approvalProfileId: 'project-approvals', ...(project ? { settings: { [id]: { afterMinutes: project } } } : {}) },
      teamDefaults: { team: { approvalProfileId: 'team-approvals', settings: { [id]: { afterMinutes: 15 } } }, groups: {} } } });
  expect(resolveLeveledSettingV1({ ...defaults?.context, id })).toMatchObject({ status: 'available', source, value: { afterMinutes } });
  // It keeps its lead's setup: no Team, permission or model comes in with the choice.
  expect(defaults?.context.primaryTeamId).toBeNull();
  expect(JSON.stringify(defaults?.context)).not.toMatch(/saved-model|yolo|approvals/);
});

it('leaves a lead\'s Team out when another person asked its Agent for the helper', async () => {
  const id = 'coordinationHelperQuietReport';
  const { defaults } = await leadStarts({}, { settings: { [id]: { afterMinutes: 20 } },
    leadDefaults: { teamDefaults: { team: { settings: { [id]: { afterMinutes: 15 } } }, groups: {} } } });
  expect(resolveLeveledSettingV1({ ...defaults?.context, id })).toMatchObject({ source: 'member', value: { afterMinutes: 20 } });
  expect(defaults?.context.teamDefaults).toBeNull();
});

it('uses the admitted plain Workflow requester’s saved default when its Action starts a Session', async () => {
  const { purpose, service } = musePurpose();
  const homeRead = vi.spyOn(axios, 'get').mockRejectedValue(new Error('This Run has no private Account transport'));
  const facts = await readSessionStartConnectedServiceFacts({
    credentials: { ...custodian, pressedWorkflowRun: {
      runId: 'workflow', requesterAccountId: 'requester',
      launchFacts: projectWorkflowMaterializationLaunchFacts(AccountSettingsSchema.parse({})),
      signIns: { defaultsByAgentTargetKey: { [musePlain]: { v: 2, bindingsByServiceId: {
        [museService]: { source: 'connected', selection: 'profile', profileId: 'saved-by-requester' },
      } } }, accounts: [] },
    } },
    context: { surface: 'cli' }, agentId: 'muse', heldAgentTarget: agentTarget,
    choices: { row: [{ purpose, choice: { account: 'own' } }] },
  });
  expect(facts.purposes).toContainEqual(expect.objectContaining({ purpose,
    target: { kind: 'account', account: { service, accountId: 'saved-by-requester' } } }));
  expect(homeRead).not.toHaveBeenCalled();
});

const musePreset = (body: object = {}) => LaunchProfileV2Schema.parse({ v: SESSION_PRESET_BODY_VERSION, id: 'saved', name: 'Member',
  createdAt: 1, updatedAt: 1, preferredAgentTargetKey: musePlain, ...body });
const museRole = { roleId: 'member', name: 'Member', engine: { agentTargetKey: musePlain } } as unknown as ResolvedRoleV1;

it.each([
  { name: 'a crew row', documents: (): SessionStartDocumentsV1 => ({ row: { preferredAgentTargetKey: musePlain } }) },
  { name: 'a Preset', documents: (): SessionStartDocumentsV1 => ({ preset: musePreset() }) },
  { name: 'a Role', documents: (): SessionStartDocumentsV1 => ({ role: museRole }) },
])('starts $name nobody chose an account in on the default account of the person whose Agent starts it', async ({ documents }) => {
  const { connectedServices, bearers } = await leadStarts(documents());
  expect(connectedServices).toMatchObject({ bindingsByServiceId: { [museService]: { source: 'connected', profileId: 'default' } } });
  // Neither the crew's author nor the owner of the computer is asked.
  expect(new Set(bearers)).toEqual(new Set(['Bearer requester-token']));
});

it('asks again for the saved account after an interruption only when it is on the Home this computer is connected to', async () => {
  const start = (computerAt: string) => leadStarts({ row: { preferredAgentTargetKey: musePlain } }, { interruptedWithComputerAt: computerAt });
  await expect(start('https://this-computer.test')).rejects.toMatchObject({ errorCode: 'connected_services_default_unavailable', effectAttempted: false });
  const { connectedServices, bearers } = await start(home.serverHttpBaseUrl);
  expect(connectedServices).toMatchObject({ bindingsByServiceId: { [museService]: { source: 'connected', profileId: 'default' } } });
  expect(bearers).toHaveLength(3);
});

it('leaves such a start to the sign-in of the computer when the person saved no default account', async () => {
  await expect(leadStarts({ row: { preferredAgentTargetKey: musePlain } }, { saved: [] })).resolves.toMatchObject({ connectedServices: undefined });
});

it('starts it without an account, as before, when the Session does not hold its person\'s Settings', async () => {
  await expect(leadStarts({ row: { preferredAgentTargetKey: musePlain } }, { holdsSettings: false }))
    .resolves.toMatchObject({ connectedServices: undefined, bearers: [] });
});

it('keeps a recorded choice', async () => {
  const { purpose, service } = musePurpose();
  const work = await leadStarts({ row: { preferredAgentTargetKey: musePlain,
    connectedAccounts: [{ purpose, choice: { account: 'personal', target: { kind: 'account', account: { service, accountId: 'work' } } } }] } });
  expect(work.connectedServices).toMatchObject({ bindingsByServiceId: { [museService]: { profileId: 'work' } } });
  const none = await leadStarts({ row: { preferredAgentTargetKey: musePlain, connectedAccounts: null } });
  expect(none.connectedServices).toMatchObject({ bindingsByServiceId: { [museService]: { source: 'native' } } });
});

it('fills nothing for a row that runs on its lead\'s Agent', async () => {
  await expect(leadStarts({ row: {}, parent: { agentTarget } })).resolves.toMatchObject({ connectedServices: undefined, bearers: [] });
  await expect(leadStarts({ row: {}, role: museRole, parent: { agentTarget } })).resolves.toMatchObject({ connectedServices: undefined, bearers: [] });
});

it('leaves the start to an account the Home gives everybody', async () => {
  const { purpose, service } = musePurpose();
  await expect(leadStarts({ row: { preferredAgentTargetKey: musePlain } }, { homeAccount: { purpose, service, teamResource: null,
    target: { kind: 'account', account: { service, accountId: 'home' } } } })).resolves.toMatchObject({ connectedServices: undefined, bearers: [] });
});

it('keeps the Team account of the lead for a Preset on the lead\'s own Agent, also when the person has a private default', async () => {
  const connectedServices = { v: 2 as const, bindingsByServiceId: { [museService]: {
    source: 'team_resource' as const, resourceId: 'shared', deliveryMode: 'brokered' as const } } };
  const started = await leadStarts({ preset: musePreset(), parent: { agentTarget } });
  expect(resolveAgentStartBaselineSelectionV1({ targetKey: musePlain, profileId: 'saved', connectedServices: started.connectedServices },
    { agentTarget, connectedServices })).toMatchObject({ connectedServices });
  expect(started.bearers).toEqual([]);
});
