import axios from 'axios';
import nacl from 'tweetnacl';
import { afterEach, expect, it, vi } from 'vitest';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1 } from '@happier-dev/protocol/teams/credentials/resourceV1';
import { projectRequesterAccountActionAuthorization } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import { createCliActionDeps } from '@/session/actions/createCliActionDeps';
import { createPrepareSessionSpawnInput } from '@/session/creation/prepareSessionSpawnInput';
import { readAgentPurposeDefaults } from '@/session/services/spawnConnectedServicesDefaults';
import { createRequesterCurrentnessSocketHarness } from '@/testkit/backends/requesterCurrentnessSocketHarness';

// Home HTTP is the boundary. The Session issuer's carrier, custody choice and catalog read stay real.
afterEach(() => vi.restoreAllMocks());

const home = { serverId: 'home', serverHttpBaseUrl: 'https://crew-accounts.test' };
const machine = { kind: 'machine', machineId: 'machine' } as const;
const agentTarget = { kind: 'agent', identity: { pluginId: 'happier.agent.muse', localId: 'muse' } } as const;

/** What an Agent's start carries: the root its Session signed, for the person that Session belongs to. */
async function agentStart(custody: 'carried' | 'missing'): Promise<ActionExecutorContext> {
  const caller = { kind: 'session', sessionId: 'lead', starterDepth: 0, turnDepth: 0 } as const;
  const root = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'signed-authorization', binding: {
    accountId: 'requester', custodianAccountId: 'custodian', accountEncryptionMode: 'plain',
    authentication: { kind: 'terminal', tokenEpoch: 1 }, serverIdentityId: home.serverId,
    machineId: machine.machineId, installationId: 'installed', target: machine, actionId: 'session.spawn_new',
    requestId: 'start', requestEnvelopeDigest: 'a'.repeat(43),
    sessionActionOrigin: { v: 1, caller, sourceTurnId: 'turn', callerPermissionMode: null, requestId: 'start' },
    sessionActionSource: { machineId: machine.machineId, installationId: 'installed' },
  } });
  const authorization = custody === 'missing' ? root : await projectRequesterAccountActionAuthorization({
    authorization: root, serverIdentityId: home.serverId,
    bootstrap: { credentials: { token: 'requester-token', encryption: null }, serverHttpBaseUrl: home.serverHttpBaseUrl,
      attribution: { serverId: home.serverId, accountId: 'requester', machineId: machine.machineId, installationId: 'installed' },
      getBoundSessionId: () => caller.sessionId, isCurrent: async () => true },
  });
  if (!authorization) throw new Error('Expected the Session requester transport');
  return { surface: 'mcp', authority: 'account_automation', serverId: home.serverId, actionCaller: caller,
    externalActionExecutionAuthorization: authorization, externalActionTarget: machine };
}

function crewRowFacts(context: ActionExecutorContext, account: 'team' | 'own' = 'team') {
  const [purpose] = readAgentPurposeDefaults({ agentId: 'muse' });
  if (!purpose) throw new Error('The Muse Agent declares no account purpose');
  const deps = createCliActionDeps({ credentials: { token: 'custodian-token', encryption: null }, token: 'custodian-token',
    mode: 'plain', sessionId: 'lead', ctx: null, ...home, serverIdentityId: home.serverId,
    externalActionMachineInstallationId: 'installed', externalActionMachineRequestPrivateKey: nacl.sign.keyPair().secretKey });
  return deps.readCrewRunSetupConnectedServiceFacts!({ agentTarget, machineId: machine.machineId, context,
    choices: [{ purpose: purpose.purpose, choice: account === 'own' ? { account } : { account, resourceId: 'shared' } }] });
}

const shared = { id: 'shared', teamId: 'team', displayName: { content: { t: 'plain', v: 'Shared' }, recipientEnvelope: null }, resourceRevision: 1,
  readiness: { kind: 'available' }, recoveryAction: null, mayBroker: true, mayReceiveDirect: false,
  directMaterialState: 'never_delivered', sessionUsePolicy: 'personal_allowed',
  connectedServiceSelections: [{ source: 'team_resource', resourceId: 'shared', deliveryMode: 'brokered' }],
  sourcePresentation: { kind: 'connected_service', service: { pluginId: 'happier.agent.muse', localId: 'muse-account' } }, providerModels: [] };

/** Home lets only the requester see the shared account. */
async function withHome(visible: boolean, use: (reads: string[]) => Promise<void>) {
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
    return bearer === 'Bearer requester-token' && visible
      ? { status: 200, data: { resources: [shared], nextCursor: null, failures: [] } }
      : { status: 200, data: { resources: [], nextCursor: null, failures: [{ teamId: 'team', error: 'not_found_or_not_visible' }] } };
  });
  try { await use(reads); } finally { await channel.close(); }
}

it('reads a Crew row\'s Team account as the person whose Agent starts it', async () => {
  await withHome(true, async reads => {
    await expect(crewRowFacts(await agentStart('carried'))).resolves.toMatchObject({ resources: [{ id: 'shared' }] });
    expect(reads).toEqual(['Bearer requester-token']);
  });
});

it('refuses a Team account that person cannot use, whoever owns the Machine', async () => {
  await withHome(false, async reads => {
    await expect(crewRowFacts(await agentStart('carried'))).rejects.toMatchObject({ errorCode: 'access_removed' });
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

it('reads the accounts a saved Preset names as the person whose Agent starts it', async () => {
  await withHome(true, async reads => {
    const [purpose] = readAgentPurposeDefaults({ agentId: 'muse' });
    if (!purpose) throw new Error('The Muse Agent declares no account purpose');
    const prepare = createPrepareSessionSpawnInput({ credentials: { token: 'custodian-token', encryption: null }, token: 'custodian-token',
      mode: 'plain', sessionId: 'lead', ctx: null, ...home, serverIdentityId: home.serverId,
      externalActionMachineInstallationId: 'installed', externalActionMachineRequestPrivateKey: nacl.sign.keyPair().secretKey,
    }, home, { spawnConnectedServicesList: async () => { throw new Error('No separate account choice was made'); } });
    const prepared = await prepare({ agentTarget, executionTarget: { serverId: home.serverId, machineId: machine.machineId },
      directory: { kind: 'path', path: '/repo' } }, await agentStart('carried'), { preset: { v: 3, id: 'saved', name: 'Shared account',
      createdAt: 1, updatedAt: 1, connectedAccounts: [{ purpose: purpose.purpose, choice: { account: 'team', resourceId: 'shared' } }] } });
    expect(JSON.stringify(prepared.input.connectedServices)).toContain('"resourceId":"shared"');
    expect(reads).toEqual(['Bearer requester-token']);
  });
});
