import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { Server as SocketIoServer } from 'socket.io';
import { expect, it, vi } from 'vitest';
import { FeaturesResponseSchema } from '@happier-dev/protocol';
import { artifactListResponse } from '@/testkit/http/artifactHome';
import { SESSION_PRESET_BODY_VERSION } from '@happier-dev/protocol/profiles/v2/schema';
import { openSessionOwnerMetadataEnvelopeV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataEnvelopesV1';
import { serializeSessionModelSelection } from '@happier-dev/protocol/providers/selection/v2';
import { MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/machines/machineStoredContent';
import { SessionTeamCredentialBindingIntentsV1Schema } from '@happier-dev/protocol/teams/credentials/sessionBindingIntentV1';
import { SESSION_BIRTH_LAUNCH_WITNESS_HEADER_V1 } from '@happier-dev/protocol/sessions/creation/sessionBirthLaunchWitnessV1';

import { ApiMachineClient } from '@/api/apiMachine';
import { configuration, reloadConfiguration } from '@/configuration';
import { installForegroundAgentCliFixture } from '@/daemon/agentRuntime/foregroundAdmission.testkit';
import { createForegroundPurposeOwnerFixture } from '@/daemon/agentRuntime/prepareForegroundAdmission.connectedServices.testkit';
import { resolveComparableCliVersion } from '@/daemon/resolveComparableCliVersion';
import { ConnectedServiceRuntimeRegistry } from '@/daemon/connectedServices/runtimeRegistry/registry';
import { createRequesterSessionControlRuntimeFixture } from '@/daemon/testkit/requesterSessionControlRuntimeFixture';
import { writeCredentialsTokenOnly, writeDaemonState } from '@/persistence';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { projectPath } from '@/projectPath';
import { resetActiveAccountSettingsSnapshotForTests } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { createAccountEncryptionCurrentnessFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { withTempDir } from '@/testkit/fs/tempDir';
import { absentAccountPluginAvailabilityHttpResponse } from '@/testkit/http/accountPluginAvailability';
import { setStdioTtyForTest } from '@/testkit/process/stdio';
import { dispatchCli } from './dispatch';

const accountId = 'terminal-member';
const token = `e30.${Buffer.from(JSON.stringify({
  sub: accountId, sid: 'terminal-sign-in', tokenEpoch: 0,
  provenance: { v: 1, kind: 'account', authority: 'present_user' },
})).toString('base64url')}.fixture`;
const agent = { pluginId: 'happier.agent.codex', localId: 'codex' };
const service = { pluginId: agent.pluginId, localId: 'openai-codex' };
const teamId = 'team-shared-login';
const selection = {
  source: 'team_resource', resourceId: 'shared-codex-login', deliveryMode: 'direct',
  disclosedMember: { service, accountId: 'disclosed-member-login' },
} as const;
const model = {
  v: 2, updatedAt: 1,
  ref: { source: 'team_resource', teamId: 'team-models', resourceId: 'exact-model-resource',
    agentTargetKey: 'agent:happier.agent.codex/codex', modelId: 'exact-team-model',
    deliveryMode: 'brokered', expectedResourceRevision: 11 },
} as const;
const bornId = 'cforegroundteamdefault001';
const resourceRevision = 7;

it.each(['direct Team default', 'exact Team model', 'no default', 'saved Preset', 'personal default', 'withdrawn offer'] as const)(
  'starts ordinary foreground Codex with %s',
  async scenario => withTempDir('happier-terminal-team-default-', async root => {
    const home = join(root, 'home');
    const events: unknown[] = [];
    const errors: unknown[] = [];
    const unmatchedRequests: string[] = [];
    const refused = Symbol('terminal exit');
    const selectedModel = scenario === 'exact Team model';
    const teamDefault = selectedModel || scenario === 'direct Team default' || scenario === 'withdrawn offer';
    const personalDefault = scenario === 'personal default';
    const preset = { v: SESSION_PRESET_BODY_VERSION, id: 'foreground-preset', name: 'Foreground Preset',
      preferredAgentTargetKey: 'agent:happier.agent.codex/codex', createdAt: 1, updatedAt: 2 };
    const presetRevision = 17;
    const transferControl = { status: 'present', revision: 1, content: { t: 'plain', v: {
      v: 1, phase: 'active', sourceSettingsVersion: 1, migratedLogicalRevision: 1, inventory: [] } } };
    const connectedAccounts = createForegroundPurposeOwnerFixture({
      consumer: agent, service, accountId: 'personal-login',
      resolveCredentialRevision: async () => 'csr_0123456789ABCDEFGHJKMNPQRS',
      async materializeAccount({ account, request, credentialRevisionBasis }) {
        events.push(['personal', account.accountId]);
        credentialRevisionBasis?.captureCredentialRevision('csr_0123456789ABCDEFGHJKMNPQRS');
        if (request.kind !== 'files') throw new Error('Expected file materialization for Codex');
        return { kind: 'files', files: { 'auth.json': Buffer.from('{}') } };
      },
      async openTeamDirect({ consumer, origin }) {
        expect(consumer).toEqual({ kind: 'session', sessionId: session?.id });
        expect(origin.teamId).toBe(teamId);
        expect(admittedSlots).toContainEqual(expect.objectContaining(directSlot));
        events.push(['direct', consumer, origin.resourceId]);
        return {
          sourceVersion: 'shared-codex-source-revision',
          async materialize({ request, captureAdmittedResource }) {
            if (request.kind !== 'files') throw new Error('Expected file materialization for Codex');
            captureAdmittedResource?.({ teamId, displayName: null, resourceRevision });
            return { kind: 'files', files: { 'auth.json': Buffer.from('{}') } };
          },
        };
      },
    });
    const directSlot = { slot: { kind: 'connected_service_purpose', purpose: connectedAccounts.purpose },
      resourceId: selection.resourceId, expectedResourceRevision: resourceRevision, deliveryMode: 'direct' };
    let birthRequest: unknown;
    let admittedSlots: ReturnType<typeof SessionTeamCredentialBindingIntentsV1Schema.parse> = [];
    let session: ReturnType<typeof createSessionRecordFixture> | undefined;
    const homeServer = createServer(async (request, response) => {
      const send = (status: number, body: unknown) => {
        response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
      };
      try {
        let wire = '';
        for await (const chunk of request) wire += String(chunk);
        const body = wire ? JSON.parse(wire) : undefined;
        const url = new URL(request.url ?? '/', origin);
        const path = url.pathname;
        const pluginAvailability = absentAccountPluginAvailabilityHttpResponse(url.href, body);
        if (pluginAvailability) return send(pluginAvailability.status, pluginAvailability.data);
        if (path === '/ping') return send(200, { status: 'ok' });
        if (path === '/v1/features') return send(200, FeaturesResponseSchema.parse({ features: {},
          capabilities: { encryption: { storagePolicy: 'optional', allowAccountOptOut: true, defaultAccountMode: 'plain' } } }));
        if (path === '/v1/account/encryption') return send(200, { mode: 'plain', updatedAt: 1 });
        if (path === '/v1/account/encryption/currentness') return send(200, createAccountEncryptionCurrentnessFixture());
        if (path === '/v1/account/profile') return send(200, { id: accountId });
        if (path === '/v2/account/settings') return send(200, { version: 1, content: { t: 'plain', v: {} } });
        if (path === '/v1/artifacts') return send(200, artifactListResponse(url.href, []));
        if (path === '/v1/account/authoring-memory/lastUsedProfile') return send(200, { status: 'present', revision: 1, content: { t: 'plain', v: null } });
        if (path === '/v1/account/entity-rows/profiles') return send(200, {
          status: 'listed', complete: true, nextCursor: null, diagnostics: [], referenceGuardRevision: 1, transferControl,
          rows: [{ id: preset.id, revision: presetRevision, content: { t: 'plain', v: {
            v: 1, id: preset.id, enabled: true, promptStack: [], secretBindings: {}, definition: { kind: 'inline', profile: preset },
          } } }],
        });
        if (path === '/v1/account/entity-rows/profiles/reference-guard') return send(200, { status: 'ready', revision: 1 });
        if (path === '/v1/account/entity-rows/profiles/transfer') return send(200, transferControl);
        if (path === '/v1/account/entity-rows/connected-accounts/purposes') return send(200, {
          status: 'present', revision: 1, content: { t: 'plain', v: { key: 'purposes', value: {
            v: 1, bindings: personalDefault ? [connectedAccounts.binding] : [],
            ...(teamDefault ? { teamResourceSelections: [{ purpose: connectedAccounts.purpose, teamId, selection }] } : {}),
          } } },
        });
        if (path === '/v1/teams/credential-resources/entitled/list') {
          expect(request.headers.authorization).toBe(`Bearer ${token}`);
          events.push(['catalog', body.teamId]);
          return send(200, { resources: scenario === 'direct Team default' && body.teamId === teamId ? [{
            id: selection.resourceId, teamId, resourceRevision,
            sourceOwnerDisplayName: null, displayName: null, readiness: { kind: 'available' }, recoveryAction: null,
            mayBroker: false, mayReceiveDirect: true, directMaterialState: 'current', directDeliveryRecorded: true,
            sessionUsePolicy: 'personal_allowed', providerModels: [], connectedServiceSelections: [selection],
            sourcePresentation: { kind: 'connected_service', service },
          }] : [], nextCursor: null });
        }
        if (path === '/v4/connect/qualified/accounts') return send(200, { service, accounts: [{
          ref: connectedAccounts.binding.target.kind === 'account' ? connectedAccounts.binding.target.account : null,
          status: 'connected', authenticationModeId: 'oauth', revisionSemantics: 'revisioned',
          credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS',
          configurationReady: true, configurationRevision: 'configuration-1', scopes: [],
        }] });
        if (path === '/v1/sessions' && request.method === 'POST') {
          expect(request.headers[SESSION_BIRTH_LAUNCH_WITNESS_HEADER_V1]).toBe('1');
          admittedSlots = SessionTeamCredentialBindingIntentsV1Schema.parse(body.teamCredentialBindings ?? []);
          events.push(['birth', admittedSlots]);
          birthRequest = body;
          expect(body.metadataLayoutVersion).toBe(1);
          session = createSessionRecordFixture({
            id: bornId, encryptionMode: 'plain', metadataLayoutVersion: 1, metadata: body.sharedMetadata.ciphertext,
            ownerMetadata: body.ownerMetadata, agentState: body.agentState, share: null,
          });
          return send(200, { session, created: true, organizationPlacement: { folderId: null, tagIds: [] },
            launchWitness: { v: 1, accountEncryptionMode: 'plain', projectKey: null, pendingExecutionRunIds: [],
              acceptedTeamCredentialBinding: null } });
        }
        if (path === `/v2/sessions/${bornId}` && session) return send(200, { session });
        // The Agent executable is a probe-only shim. It never runs a vendor Session.
        if (path === '/actions/root/execute') errors.push(new Error('Ordinary foreground start handed over to the daemon'));
        unmatchedRequests.push(`${request.method} ${path}`);
        return send(404, { error: 'outside-terminal-start-fixture' });
      } catch (error) {
        errors.push(error);
        return send(500, { error: 'fixture-failed' });
      }
    });
    const socket = new SocketIoServer(homeServer, { path: '/v1/updates' });
    await new Promise<void>(resolve => homeServer.listen(0, '127.0.0.1', resolve));
    const address = homeServer.address();
    if (!address || typeof address === 'string') throw new Error('Home fixture failed to bind');
    const origin = `http://127.0.0.1:${address.port}`;
    const env = createEnvKeyScope(['HAPPIER_HOME_DIR', 'HAPPIER_ACTIVE_SERVER_ID', 'HAPPIER_SERVER_URL',
      'HAPPIER_LOCAL_SERVER_URL', 'HAPPIER_PUBLIC_SERVER_URL', 'HAPPIER_SESSION_AUTOSTART_DAEMON',
      'HAPPIER_TERMINAL_SESSION_EXECUTION_TARGET', 'CODEX_HOME']);
    env.patch({ HAPPIER_HOME_DIR: home, HAPPIER_ACTIVE_SERVER_ID: 'terminal-home', HAPPIER_SERVER_URL: origin,
      HAPPIER_LOCAL_SERVER_URL: undefined, HAPPIER_PUBLIC_SERVER_URL: origin, HAPPIER_SESSION_AUTOSTART_DAEMON: '0',
      HAPPIER_TERMINAL_SESSION_EXECUTION_TARGET: undefined, CODEX_HOME: join(home, 'codex') });
    reloadConfiguration();
    const restoreTty = setStdioTtyForTest({ stdin: true, stdout: true });
    const printed = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(process, 'exit').mockImplementation(() => { throw refused; });
    let plugin: Awaited<ReturnType<typeof createAdmittedPluginRuntimeFixture>> | undefined;
    let daemon: Awaited<ReturnType<typeof createRequesterSessionControlRuntimeFixture>> | undefined;
    let restoreAgent: (() => void) | undefined;
    try {
      await writeCredentialsTokenOnly({ token });
      plugin = await createAdmittedPluginRuntimeFixture({ happyHomeDir: home, controller: pluginReloadController,
        runtimeOptions: { pluginIds: [agent.pluginId], connectedAccounts: connectedAccounts.owner } });
      restoreAgent = await installForegroundAgentCliFixture(plugin.registry, root);
      const activeServerDir = configuration.activeServerDir;
      const machine = new ApiMachineClient(token, {
        id: 'terminal-machine', encryptionMode: 'plain', dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER,
        metadata: {},
        metadataVersion: 1, daemonState: null, daemonStateVersion: 0,
      });
      daemon = await createRequesterSessionControlRuntimeFixture({ happyHomeDir: home, activeServerDir,
        serverId: configuration.activeServerId, serverHttpBaseUrl: origin, machineId: 'terminal-machine',
        custodianAccountId: accountId, credentials: { token, encryption: null },
        connectedServicesMaterializationBaseDir: join(home, 'materialized'), registry: new ConnectedServiceRuntimeRegistry(),
        trackedSessions: new Map(), getRequester: () => null, getApiMachineForSessions: () => machine, resolveQualifiedConnectedAccountV4Support: () => 'advertised',
        processEnv: process.env, startup: { pluginRuntimeController: pluginReloadController,
          activatePurposeBindings: connectedAccounts.owner.activatePurposeBindings,
          activateSessionPurposeBindings: connectedAccounts.owner.activateSessionPurposeBindings,
        },
      });
      writeDaemonState({ pid: process.pid, httpPort: daemon.runtime.controlPort, controlToken: daemon.runtime.controlToken,
        startedAt: Date.now(), startedWithCliVersion: resolveComparableCliVersion({
          fallbackVersion: configuration.currentCliVersion, projectRootPath: projectPath(), readFileSyncImpl: readFileSync,
        }) });
      let failure: unknown;
      try {
        await dispatchCli({ args: ['codex',
          ...(selectedModel ? ['--model-selection-v1', serializeSessionModelSelection(model)] : []),
          ...(scenario === 'saved Preset' ? ['--profile', preset.id] : []),
        ],
          rawArgv: [], terminalRuntime: null });
      } catch (error) { failure = error; }

      expect(errors).toEqual([]);
      const diagnostic = JSON.stringify({ failure: String(failure), printed: printed.mock.calls, unmatchedRequests });
      if (scenario === 'direct Team default') {
        expect(events, diagnostic).toEqual([
          ['catalog', teamId], ['birth', [expect.objectContaining(directSlot)]],
          ['direct', { kind: 'session', sessionId: bornId }, selection.resourceId],
        ]);
      } else if (selectedModel) {
        expect(events, diagnostic).toEqual([['birth', []]]);
        expect(JSON.stringify(birthRequest)).toContain(model.ref.resourceId);
      } else if (personalDefault) {
        expect(events, diagnostic).toEqual([['personal', 'personal-login'], ['birth', []]]);
      } else if (scenario === 'no default' || scenario === 'saved Preset') {
        expect(events, diagnostic).toEqual([['birth', []]]);
        const owner = openSessionOwnerMetadataEnvelopeV1({ accountMode: 'plain', envelope: session?.ownerMetadata });
        if (!owner.ok) throw new Error(`Session birth did not store owner metadata: ${owner.reason}`);
        const provenance = owner.ownerMetadata.work?.sessionStartProvenanceV1;
        if (scenario === 'saved Preset') {
          expect(provenance).toMatchObject({ profileId: preset.id, profileRevision: { record: presetRevision } });
        } else {
          expect(provenance?.profileId).toBeUndefined();
          expect(provenance?.profileRevision).toBeUndefined();
        }
      } else {
        expect(events, diagnostic).toEqual([['catalog', teamId]]);
        expect(diagnostic).toContain('resource_unavailable');
      }
    } finally {
      await daemon?.dispose();
      restoreAgent?.();
      await plugin?.dispose();
      await socket.close();
      vi.restoreAllMocks();
      restoreTty();
      env.restore();
      resetActiveAccountSettingsSnapshotForTests();
      reloadConfiguration();
    }
  }),
  30_000,
);
