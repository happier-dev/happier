import { join } from 'node:path';
import axios from 'axios';
import { expect, it, onTestFinished, vi } from 'vitest';
import { AgentExecutionTargetV1Schema } from '@happier-dev/protocol/agents/executionTargetV1';
import { projectSessionAccessCapabilitiesV1 } from '@happier-dev/protocol/sessions/access/sessionEffectiveAccessV1';
import { ConnectedServiceRuntimeRegistry } from '@/daemon/connectedServices/runtimeRegistry/registry';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { absentAccountPluginAvailabilityHttpResponse } from '@/testkit/http/accountPluginAvailability';
import { createProjectSessionRuntimeFixture } from '../testkit/projectSessionRuntimeFixture';
import { createRequesterSessionControlRuntimeFixture } from '../testkit/requesterSessionControlRuntimeFixture';

// Home endpoints and the physical listener are the boundaries. The daemon's start and resume entries,
// requester recovery and the installed Account's Session custody are real. Every name is synthetic.
vi.mock('@/daemon/controlServer', () => ({ startDaemonControlServer: async () => ({ port: 44322, stop: async () => {} }) }));

const refusal = { type: 'error', errorCode: 'DAEMON_RPC_UNAVAILABLE', errorMessage: 'Requester Account runtime unavailable' };

/** The Machine owner's daemon, holding no sign-in for the person whose Session is reopened. */
async function createOwnerDaemon(session: 'own' | 'shared with the owner' | 'not visible to the owner') {
  const sessionId = 'canotherpersonreopen00002';
  const serverId = 'reopen-home', serverUrl = 'https://reopen-home.test', homeId = 'srv_reopen_home';
  const home = await createProjectSessionRuntimeFixture({ accountId: 'machine-owner', serverId, serverUrl,
    homeServerIdentityId: homeId, storeTerminalSignIn: true, readAdditionalHttpResponse: async url => {
      if (new URL(url).pathname !== `/v2/sessions/${sessionId}`) return undefined;
      if (session === 'not visible to the owner') return { status: 404, data: { error: 'not_found' } };
      const owner = session === 'own';
      return { status: 200, data: { session: { ...createSessionRecordFixture({ id: sessionId, encryptionMode: 'plain',
        metadata: JSON.stringify(createTestMetadata({ machineId: 'machine', path: '/reopened' })), dataEncryptionKey: null, share: null }),
        effectiveAccess: { v: 1, level: owner ? 'owner' : 'edit',
          sources: [owner ? { kind: 'owner' } : { kind: 'direct', shareId: 'shared-back' }],
          capabilities: projectSessionAccessCapabilitiesV1({ owner, grants: owner ? [] : [{ accessLevel: 'edit', canApprovePermissions: false }] }) } } } };
    } });
  if (!home.storedTerminalSignIn) throw new Error('Expected the Machine owner to be signed in');
  const host = await createRequesterSessionControlRuntimeFixture({ happyHomeDir: home.directory,
    activeServerDir: join(home.directory, 'servers', serverId), serverId, serverHttpBaseUrl: serverUrl, machineId: 'machine',
    custodianAccountId: 'machine-owner', credentials: home.storedTerminalSignIn,
    connectedServicesMaterializationBaseDir: join(home.directory, 'materialized'), registry: new ConnectedServiceRuntimeRegistry(),
    trackedSessions: new Map(), getRequester: () => null, resolveQualifiedConnectedAccountV4Support: () => 'indeterminate',
    startup: { resolveSessionSpawnDirectTargetTransport: () => { throw new Error('This reopening uses no Action transport'); },
      resolveCurrentMachineExecutionOriginContext: async () => ({ machineId: 'machine', serverIdentityId: homeId }) } });
  onTestFinished(host.dispose);
  const missing = join(home.directory, 'not-created');
  return { runtime: host.runtime, happyHomeDir: home.directory, missing, options: { existingSessionId: sessionId, directory: missing,
    agentTarget: AgentExecutionTargetV1Schema.parse({ kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } }),
    terminal: { mode: 'plain' as const }, environmentVariables: { ANTHROPIC_API_KEY: 'selected-key' } } };
}

it.each([
  { session: 'shared with the owner', entry: 'spawnSession' },
  { session: 'shared with the owner', entry: 'spawnSessionForInternalResume' },
  { session: 'not visible to the owner', entry: 'spawnSession' },
  { session: 'not visible to the owner', entry: 'spawnSessionForInternalResume' },
] as const)("never reopens another person's Session as the Machine owner: $session, $entry", async ({ session, entry }) => {
  const { runtime, options } = await createOwnerDaemon(session);
  expect(await runtime[entry](options)).toMatchObject(refusal);
});

it('still reopens a Session of the Machine owner', async () => {
  const { runtime, options, missing, happyHomeDir } = await createOwnerDaemon('own');
  const homePost = vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
    const answered = absentAccountPluginAvailabilityHttpResponse(url, body);
    if (!answered) throw new Error(`Unexpected Home write: ${new URL(url).pathname}`);
    return answered;
  });
  onTestFinished(() => homePost.mockRestore());
  const plugins = await createAdmittedPluginRuntimeFixture({ happyHomeDir, controller: pluginReloadController,
    runtimeOptions: { pluginIds: ['happier.agent.claude'] } });
  onTestFinished(() => plugins.dispose());
  // Custody is settled before the workspace; a folder that needs approval stops this launch there.
  const result = await runtime.spawnSession({ ...options, approvedNewDirectoryCreation: false,
    executionAuthorization: { provenance: 'user_request', requestId: 'reopen', requestedAt: Date.now() } });
  expect(result, JSON.stringify(result)).toEqual({ type: 'requestToApproveDirectoryCreation', directory: missing });
}, 60_000);
