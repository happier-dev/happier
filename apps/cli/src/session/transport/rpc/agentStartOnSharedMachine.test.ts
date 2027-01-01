import { readAgentAccountStartSettingsV1 } from '@happier-dev/protocol/sessions/creation/sessionStartProvenanceV1';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { installationKeyPairFixture } from '../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { randomBytes } from 'node:crypto';
import { computeExternalActionRequestEnvelopeDigestV1, ExternalActionExecutionAuthorizationRequestV1Schema } from '@happier-dev/protocol/actions';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions';
import { PROJECT_ACCOUNT_ROWS_ROUTE_V1 } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import { AUTOMATION_ACTION_INDEX_HTTP_PATH_V1 } from '@happier-dev/protocol/actions/executor/actionAutomationAdmission';
import { openExternalActionRequestV2, prepareExternalActionResponseV2 } from '@happier-dev/protocol/actions/externalActionEncryption';
import { projectExternalActionMachineRuntimeDemandV1 } from '@happier-dev/protocol/actions/actionSpecs';
import { createActionAutomationInvocationV1 } from '@happier-dev/protocol/actions/executor/actionSettlement';
import { createXWingDraft11Recipient, loadXWingDraft11 } from '@happier-dev/protocol/crypto/xWingDraft11';
import { signMachineInstallationBindingV1 } from '@happier-dev/protocol/machines/identity/machineInstallationBindingV1';
import { openExternalActionRequesterAccountContextV1, openManagedControllerActionCodecV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { encodeBase64 } from '@/api/encryption';
import { createEmptyActionAutomationPort } from '@/testkit/actionTransportDeps';
import { createAccountEncryptionCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import { enrollPresetRecipient } from '../../../../../../packages/protocol/src/machines/managed/managedMachinePresetContentV1.testkit';
import { createLegacyAccountEncryptionCurrentnessFixture } from '../../../../../ui/sources/dev/testkit/fixtures/accountEncryptionCurrentness';

// Home's HTTP answers are the boundary; the CLI's own dispatch stays real.
const home = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
vi.mock('axios', async (importOriginal) => {
  const axios = await importOriginal<typeof import('axios')>();
  const { answerOtherComputerSignIn } = await import('@/testkit/http/otherComputerSignIn');
  return { ...axios, default: Object.assign(axios.default.create(), {
    get: (...args: unknown[]) => home.get(...args),
    post: (url: string, body: unknown, config?: Readonly<{ headers?: unknown }>) => answerOtherComputerSignIn(url, body, config) ?? home.post(url, body, config),
  }) };
});
import { dispatchRequesterSessionSpawnNewRpc } from './machineRpc';
import { createPrepareSessionSpawnInput } from '@/session/creation/prepareSessionSpawnInput';
import { refuseStartToolServers } from '@/daemon/agentRuntime/prepareAdmittedSessionMcp';
import { DaemonContributionRegistryProjectionDescribeResponseSchema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { MCP_SERVER_CATALOG_ROWS_ROUTE_V1, McpServerCatalogV1Schema } from '@happier-dev/protocol/mcp/servers/serverRowsV1';
import { SessionCreationKeyV1Schema } from '@happier-dev/protocol/sessions/creation/sessionCreationIdentityV1';
import { SESSION_ON_OTHERS_MACHINE_NOTICE_CODE_V1 } from '@happier-dev/protocol/sessions/messages/sessionCapabilityNoticeV1';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import { openSessionOwnerMetadataEnvelopeV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataEnvelopesV1';
import type { SessionOwnerMetadataV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
const reasoningField = 'codexReasoningSummaries';
const reasoningId = 'happier.agent.codex/settings/account/agent-settings/fields/codexReasoningSummaries';
import { createInvocationSavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import * as installationStore from '@/daemon/identity/store';
import { readMachineSecretGrantTestSeedForIdentity } from '@/deployments/secrets/machineSecretGrant.testkit';

beforeEach(() => { vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity); });

afterEach(() => { home.get.mockReset(); home.post.mockReset(); });

/** The computer's keys, signed by Alice, who set it up. */
async function createInstallation() {
  const { census: { signedXWingRecipient, recipientEd25519Pk } } = await enrollPresetRecipient('srv_home', 'alice', 72, randomBytes);
  if (!signedXWingRecipient || !recipientEd25519Pk) throw new Error('Expected the enrolled owner');
  const signing = installationKeyPairFixture(new Uint8Array(32).fill(3));
  const recipient = await createXWingDraft11Recipient(randomBytes(32));
  const installationId = 'alice-installation';
  const installationMlDsa65PublicKey = Buffer.from(signing.publicKey).toString('base64url');
  const installationXWingPublicKey = Buffer.from(recipient.publicKey).toString('base64url');
  const installationBinding = await signMachineInstallationBindingV1({ recoverySecret: new Uint8Array(32).fill(72),
    accountMlDsa65Pk: signedXWingRecipient.binding.mlDsa65Pk, randomBytes,
    payload: { v: 1, homeId: 'srv_home', accountId: 'alice', machineId: 'alice-machine', installationId,
      installationMlDsa65Pk: installationMlDsa65PublicKey, installationXWingPk: installationXWingPublicKey } });
  if (!installationBinding) throw new Error('Expected the signed installation');
  return { signing, xWing: { recipient, kem: await loadXWingDraft11() },
    published: { installationId, installationMlDsa65PublicKey, installationXWingPublicKey, installationBinding,
      custodianRecipient: { recipientEd25519Pk, signedXWingRecipient } } };
}

const agent = { kind: 'session' as const, sessionId: 'bob-session-here', starterDepth: 0, turnDepth: 0 };
const scmGitIdentity = { name: 'Guest Commit Author', email: 'guest-author@example.test' };
it.each([
  { who: 'their Agent', mode: 'plain', context: { surface: 'agent', authority: 'account_automation', actionCaller: agent } },
  { who: 'a connected assistant', mode: 'plain', context: { surface: 'mcp', authority: 'account_automation', actionCaller: { kind: 'host' } } },
  ...(['team', 'preset', 'member'] as const).map(settingSource => ({
    who: `the Agent of an encrypted Account with the ${settingSource} reasoning choice`, mode: 'e2ee' as const,
    context: { surface: 'agent' as const, authority: 'account_automation' as const, actionCaller: agent },
    settingSource,
  })),
  { who: 'an Agent starting a contributed Agent that receives user MCP', mode: 'plain', delivery: 'native_extension', context: { surface: 'agent', authority: 'account_automation', actionCaller: agent } },
  { who: 'an Agent starting a contributed Agent that only uses a shell bridge', mode: 'plain', delivery: 'shell_bridge', context: { surface: 'agent', authority: 'account_automation', actionCaller: agent } },
] satisfies readonly Readonly<{ who: string; mode: 'plain' | 'e2ee'; delivery?: 'native_extension' | 'shell_bridge'; settingSource?: 'team' | 'preset' | 'member'; context: ActionExecutorContext }>[])('starts a Session on a Full computer shared with a person when $who asks, without that person\'s sign-in', async (row) => {
  const { mode, context } = row;
  const settingSource = 'settingSource' in row ? row.settingSource : undefined;
  const choice = settingSource === 'team' ? { decision: { status: 'available', source: 'team' }, value: 'disabled' }
    : settingSource === 'preset' ? { decision: { status: 'available', source: 'preset' }, value: 'enabled' }
    : { decision: { status: 'unavailable', source: 'member', failure: { errorCode: 'requester_account_material_unavailable' } }, value: 'default' };
  const creationDefaults: ActionExecutorContext['sessionCreationDefaults'] = settingSource ? {
    authoredChoices: {}, multiProviderPool: null,
    context: { ...(settingSource === 'team' ? { teamName: 'Requester Team', teamDefaults: {
      team: { fixedSettings: { [reasoningId]: 'disabled' } }, groups: {},
    } } : {}) },
    ...(settingSource !== 'member' ? { nearerSettings: [{ source: 'preset', settings: { [reasoningId]: 'enabled' } }] } : {}),
  } : undefined;
  const delivery = 'delivery' in row ? row.delivery : undefined;
  const installation = await createInstallation();
  const secret = new Uint8Array(32).fill(23);
  const token = `e30.${Buffer.from(JSON.stringify({ sub: 'bob', tokenEpoch: 7,
    provenance: mode === 'e2ee' ? { v: 1, kind: 'terminal', authority: 'account_automation' }
      : { v: 1, kind: 'account', authority: 'present_user' } })).toString('base64url')}.signature`;
  const access = { custodian: { accountId: 'alice', displayName: 'Alice' }, role: 'use', resourceMode: 'plain', accessState: 'ready' };
  const notices: unknown[] = [];
  const catalogReads: string[] = [];
  const agentId = 'example.remote-agent/helper';
  const toolServers = McpServerCatalogV1Schema.parse({ v: 1,
    servers: [{ id: 'selected', name: 'guest-tools', transport: 'stdio', stdio: { command: 'guest-tools', args: [] }, env: {}, createdAt: 1, updatedAt: 1 }],
    bindings: [{ id: 'guest-tools-rule', serverId: 'selected', enabled: true, target: { t: 'machine', machineId: 'alice-machine' }, createdAt: 1, updatedAt: 1 }],
  });
  home.get.mockImplementation(async (address: string, config?: { headers?: { Authorization?: string } }) => {
    const { pathname } = new URL(address);
    if (pathname === '/v2/account/settings') return { status: 200, data: mode === 'plain'
      ? { version: 1, content: { t: 'plain', v: { scmGitIdentity } } } : { version: 0, content: null } };
    if (pathname === MCP_SERVER_CATALOG_ROWS_ROUTE_V1) {
      catalogReads.push(config?.headers?.Authorization ?? '');
      return { status: 200, data: { status: 'present', revision: 1, content: { t: 'plain', v: toolServers } } };
    }
    // Bob chose no default AI account for the Agent.
    if (pathname === '/v1/account/entity-rows/connected-accounts/purposes') return { status: 200, data: { status: 'absent' } };
    if (pathname === AUTOMATION_ACTION_INDEX_HTTP_PATH_V1) return { status: 200, data: { v: 1, rows: [] } };
    if (pathname === '/v1/machines') return { status: 200, data: [{ id: 'alice-machine', kind: 'persistent', active: true,
      revokedAt: null, replacedByMachineId: null, access }] };
    if (pathname === '/v1/account/profile') return { status: 200, data: { id: 'bob', timestamp: 1, firstName: null, lastName: null, avatar: null, github: null } };
    if (pathname === '/v1/account/encryption') return { status: 200, data: { mode, updatedAt: 1 } };
    if (pathname === '/v1/account/encryption/currentness') return { status: 200, data: { ...createAccountEncryptionCurrentnessFixture({ mode, settingsVersion: 0,
      ...(mode === 'e2ee' ? { contentKeyFingerprint: createLegacyAccountEncryptionCurrentnessFixture({ secret }).contentKeyFingerprint } : {}) }),
      accountScopedWriteV2At: 1 } };
    return { status: 200, data: { machine: { storageMode: 'plain', id: 'alice-machine', kind: 'persistent', active: true, revokedAt: null,
      replacedByMachineId: null, installationId: 'alice-installation', installationMlDsa65PublicKey: encodeBase64(installation.signing.publicKey, 'base64url'), accessClass: 'full', access,
      dataEncryptionKey: encodeBase64(new TextEncoder().encode(JSON.stringify({ t: 'plain', v: null }))) } } };
  });
  const asked: unknown[] = [];
  const sent: unknown[] = [];
  const births: unknown[] = [];
  let sealedInvocation: unknown;
  let sealedOwnerMetadata: SessionOwnerMetadataV1 | undefined;
  home.post.mockImplementation(async (address: string, body: unknown) => {
    // Bob has no Project in that folder.
    if (new URL(address).pathname === `${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`) return { status: 200, data: { status: 'listed', rows: [], coverage: 'complete' } };
    const request = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
    if (address.endsWith('/execution-authorization')) {
      asked.push(body);
      return { status: 200, data: { v: 1, token: 'home-proof', binding: { accountId: 'bob', authentication: { kind: mode === 'e2ee' ? 'terminal' : 'account', tokenEpoch: 7 },
        custodianAccountId: 'alice', serverIdentityId: 'srv_home', machineId: 'alice-machine', installationId: 'alice-installation',
      accountEncryptionMode: mode, restrictedTarget: true,
        ...(request.envelope.v === 2 && request.envelope.machineRuntimeDemand ? { machineRuntimeDemand: request.envelope.machineRuntimeDemand } : {}),
        ...(mode === 'e2ee' ? { restrictedSessionSpawnCodec: true, restrictedSpawnBeforeActionSelection: request.restrictedSpawnBeforeActionSelection } : {}),
        actionId: 'session.spawn_new', requestId: request.envelope.requestId,
        target: request.envelope.target, requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(request.envelope) },
      installationRecipient: { ...installation.published, accessClass: 'full' } } };
    }
    sent.push(body);
    const execution = { ok: true as const, result: { type: 'success', disposition: 'created', sessionId: 'bob-session-there',
      executionTarget: { serverId: 'home', machineId: 'alice-machine' }, organizationPlacement: { sectionId: null, tagIds: [] },
      initialInput: { status: 'notRequested' } } };
    const { envelope, executionAuthorization } = request;
    if (envelope.v === 1) {
      expect(envelope.startValues?.gitIdentity).toEqual(scmGitIdentity);
      if (delivery) await refuseStartToolServers(envelope.startValues?.mcp, async notice => { notices.push(notice); });
      expect(envelope.startValues?.mcp?.servers.every(server => !('entry' in server)) ?? true).toBe(true);
      return { status: 200, data: { v: 1, actionId: 'session.spawn_new', requestId: envelope.requestId, execution } };
    }
    // Alice's computer opens the start with its own keys and finds the new Session's key, but no sign-in.
    if (!executionAuthorization) throw new Error('Expected the start Home admitted');
    const sealed = { authorization: executionAuthorization, machineId: 'alice-machine', installationId: 'alice-installation',
      serverIdentityId: 'srv_home', installationXWing: installation.xWing };
    expect(openExternalActionRequesterAccountContextV1({ ...sealed, purpose: { kind: 'external_action' } })).toBeNull();
    const opened = openManagedControllerActionCodecV1({ ...sealed, includeInvocation: true });
    if (!opened) throw new Error('Expected the start this computer can open');
    births.push(opened.restrictedSessionBirth);
    if (opened.restrictedSessionBirth && settingSource) {
      sealedInvocation = opened.invocation?.sessionCreationDefaults;
      const owner = openSessionOwnerMetadataEnvelopeV1({ accountMode: 'e2ee', envelope: opened.restrictedSessionBirth.ownerMetadata,
        material: { type: 'legacy', secret, contentRoot: deriveAccountContentRootV2(secret) } });
      if (owner.ok) sealedOwnerMetadata = owner.ownerMetadata;
    }
    expect(JSON.stringify(opened)).not.toContain(token);
    const binding = { serverIdentityId: 'srv_home', accountId: 'bob', authentication: { kind: mode === 'e2ee' ? 'terminal' as const : 'account' as const, tokenEpoch: 7 },
      actionId: 'session.spawn_new' as const, requestId: envelope.requestId, target: { kind: 'machine' as const, machineId: 'alice-machine' } };
    expect(openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, envelope, binding,
      material: opened.material })?.input).toMatchObject({ creationKey: 'agent-start' });
    return { status: 200, data: prepareExternalActionResponseV2({ request: envelope, binding, material: opened.material,
      executedMachineId: 'alice-machine', randomBytes, execution }).response };
  });

  const credentials = { token, encryption: mode === 'e2ee' ? { type: 'legacy' as const, secret } : null,
    credentialProvenance: 'stored_session' as const };
  const server = { serverId: 'home', serverHttpBaseUrl: 'https://api.example.test' };
  const agentTarget = { kind: 'agent' as const, identity: delivery
    ? { pluginId: 'example.remote-agent', localId: 'helper' } : { pluginId: 'happier.agent.codex', localId: 'codex' } };
  const input = { executionTarget: { serverId: 'home', machineId: 'alice-machine' }, creationKey: SessionCreationKeyV1Schema.parse('agent-start'),
    directory: { kind: 'path' as const, path: '/workspace' }, agentTarget };
  let prepared: Awaited<ReturnType<ReturnType<typeof createPrepareSessionSpawnInput>>> | undefined;
  if (delivery) {
    const operation = createInvocationSavedSecretOperationContextV1({ credentials, serverHttpBaseUrl: server.serverHttpBaseUrl,
      isCurrent: async () => true, snapshot: { settings: accountSettingsParse({}), settingsVersion: 0,
        loadedAtMs: 1, settingsSecretsReadKeys: [], source: 'network', scopeKey: resolveAccountSettingsScopeKey({ token: token }) } });
    const prepare = createPrepareSessionSpawnInput({ ...server, credentials, token, mode, sessionId: agent.sessionId,
      ctx: null, savedSecretOperationContext: operation,
    }, server, {
      spawnConnectedServicesList: async () => { throw new Error('No connected-services intent'); },
      readMachineAgentProjection: async target => {
        expect(target).toEqual(input.executionTarget);
        return DaemonContributionRegistryProjectionDescribeResponseSchema.parse({ protocolVersion: 1,
          projection: { v: 2, generation: 1, familiesById: {}, agentsById: {
            [agentId]: { id: agentId, identity: agentTarget.identity, capabilities: { tools: { delivery } } },
          } },
        }).projection;
      },
    });
    prepared = await prepare(input, { ...context, defaultSessionId: agent.sessionId });
  }
  const source = mode === 'e2ee' ? {
    machineId: 'source-machine',
    installationId: 'source-installation',
    privateKey: installationKeyPairFixture(new Uint8Array(32).fill(7)).secretKey,
    origin: { v: 1 as const, caller: agent, sourceTurnId: 'source-turn', callerPermissionMode: null, requestId: 'start-on-share' },
  } : undefined;
  const start = (placeSessionId?: string) => dispatchRequesterSessionSpawnNewRpc({ credentials, serverId: server.serverId,
    ...(source ? { scopedSessionSource: source } : {}),
    serverUrl: server.serverHttpBaseUrl, serverIdentityId: 'srv_home',
    // The executor has already chosen the person's own Before rules: here, none.
    context: { ...context, ...(source ? { actionRequestId: source.origin.requestId } : {}),
      ...(placeSessionId ? { discussionParticipantSessionId: placeSessionId } : {}),
      ...(prepared || creationDefaults ? { sessionCreationDefaults: prepared?.defaults ?? creationDefaults } : {}),
      actionAutomationAdmission: createActionAutomationInvocationV1({ actionId: 'session.spawn_new', context,
        selection: { status: 'ready', subjects: [], before: [], after: [] }, port: createEmptyActionAutomationPort('bob') }) },
    input: prepared?.input ?? input });
  const result = await start();

  if (delivery === 'native_extension') {
    expect.soft(notices).toEqual([{ v: 1, items: [{ kind: 'mcp_server', name: 'guest-tools', itemId: 'selected',
      code: SESSION_ON_OTHERS_MACHINE_NOTICE_CODE_V1 }] }]);
    expect.soft(catalogReads).toEqual([`Bearer ${token}`]);
  } else if (delivery) {
    expect.soft(notices).toEqual([]);
    expect.soft(catalogReads).toEqual([]);
  }
  expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { type: 'success', sessionId: 'bob-session-there' } });
  // The Agent isn't the person, so the person's computer asks for a start without their sign-in and sends none.
  expect(asked).toEqual([expect.objectContaining({ startsWithoutSignIn: true,
    ...(source ? { sessionActionOrigin: source.origin, sessionActionSource: {
      machineId: source.machineId, installationId: source.installationId,
    }, installationProof: expect.anything() } : {}),
  })]);
  expect(sent).toHaveLength(1);
  expect(sent[0]).not.toHaveProperty('sessionActionOrigin');
  expect(sent[0]).not.toHaveProperty('installationProof');
  expect(JSON.stringify(sent)).not.toContain('source-turn');
  expect(births).toEqual(mode === 'e2ee' ? [expect.objectContaining({ sessionDataKey: expect.any(String) })] : []);
  if (settingSource) {
    expect(sealedInvocation).toMatchObject({ agentAccountSettingsByAgentTargetKey: {
      [buildQualifiedPluginContributionKey(agentTarget.identity)]: { agent: agentTarget.identity, decisions: { [reasoningField]: choice } },
    } });
    expect(readAgentAccountStartSettingsV1(sealedOwnerMetadata?.work)).toMatchObject({ agent: agentTarget.identity, decisions: { [reasoningField]: choice } });
    expect(sealedInvocation).not.toHaveProperty('nearerSettings');
    expect(JSON.stringify(sealedInvocation)).not.toContain(reasoningId);
    expect(home.get.mock.calls.some(([address]) => new URL(address).pathname.startsWith('/v1/account/plugin-settings/'))).toBe(false);
  }
  if (mode === 'plain') expect(JSON.stringify(sent)).not.toContain('requesterAccountContext');
  expect(JSON.stringify(sent)).not.toContain(token);
  // Asked again for a place in a Discussion that already has this Session: the same Session, and no second start.
  expect(await start('bob-session-there')).toMatchObject({ ok: true,
    result: { type: 'pending', outcome: 'accepted', sessionId: 'bob-session-there' } });
  expect(sent).toHaveLength(1);
});
