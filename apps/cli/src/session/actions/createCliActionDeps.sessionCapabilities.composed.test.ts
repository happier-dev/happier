import { once } from 'node:events';
import { createServer } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { Server } from 'socket.io';
import nacl from 'tweetnacl';
import { describe, expect, it } from 'vitest';
import { buildConfiguredAcpAgentSelectionV1 } from '@happier-dev/protocol/agents/executionTargetV1';
import { resolveAdmittedConfiguredAcpLaunchForAgent } from '@/agent/runtime/registry/engineRegistry/accountConfiguredAcp';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { buildSessionCreationCorrespondence } from '@happier-dev/protocol/sessions/creation/sessionCreationCorrespondenceV1';
import { DetectedMcpServerV1Schema } from '@happier-dev/protocol/mcp/servers/daemonRpcV1';
import { DaemonMcpServersPreviewResponseSchema } from '@happier-dev/protocol/mcp/servers/previewV1';
import { McpServersSettingsV1Schema } from '@happier-dev/protocol/mcp/servers/settingsV1';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { createPromptBundleInLibrary } from '@happier-dev/protocol/prompts/library/promptLibraryActionOperations';
import { SpawnCapabilitiesPreviewSuccessV1Schema, SessionCapabilitiesGetOutputV1Schema } from '@happier-dev/protocol/actions/specs/sessionCapabilities';
import { PromptLibraryCatalogKeyV1Schema, PROMPT_LIBRARY_ROWS_ROUTE_V1 } from '@happier-dev/protocol/prompts/library/promptLibraryRowsV1';
import { PluginAvailabilityActionHttpPathsV1, PluginAvailabilityMaterializationsReadActionOutputV1Schema } from '@happier-dev/protocol/plugins/availability/actions';
import { emptyPromptLibraryRecordV1 } from '@happier-dev/protocol/prompts/library/promptLibraryCatalogV1';
import { MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/machines/machineStoredContent';
import { SOCKET_RPC_EVENTS } from '@happier-dev/protocol/socketRpc';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { EPHEMERAL_RUNNER_UNMATERIALIZED_MACHINE_ID_V1 } from '@happier-dev/protocol/ephemeralRunner/runnerMcpMaterial';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { registerMachineMcpServersRpcHandlers } from '@/api/machine/rpcHandlers.mcpServers';
import { authorizeMachineRpcRequest } from '@/api/machine/machineRpcAuthorization';
import { createMcpOwnerRpcContext } from '@/api/machine/mcpServers.testkit';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { callExactMachineRpc } from '@/session/transport/rpc/machineRpc';
import { bootstrapAccountSettingsContext, resetInMemoryAccountSettingsContextForTests } from '@/settings/accountSettings/bootstrapAccountSettingsContext';
import { createAccountEncryptionCurrentnessRequestFixture, createEncryptedSessionContentFixture, createSessionRecordFixture,
  createSessionNotificationContextFixture } from '@/testkit/backends/sessionFixtures';
import { createSessionStartToolServersReader, registerMachineSessionStartToolServersRpcHandler } from '@/api/machine/rpcHandlers.sessionStartToolServers';
import { createRequesterSessionAccountContextCustody, findTrackedSessionByHappySessionId } from '@/daemon/sessionEncryption/requesterSessionAccountContextCustody';
import { createRequesterSessionRuntimeContextResolver, type AdmittedRequesterSessionBootstrap, type RequesterSessionRuntimeContext } from '@/daemon/sessionEncryption/requesterSessionCredentials';
import { mintSessionTrackingKey, type SessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';
import type { TrackedSession } from '@/daemon/types';
import { resolveSocketRpcSessionAuthorization } from '@happier-dev/protocol/rpc/socketSessionAuthorization';
import { McpServerCatalogEntryV1Schema } from '@happier-dev/protocol/mcp/servers/settingsV1';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { withTempDir } from '@/testkit/fs/tempDir';
import { configuration, reloadConfiguration } from '@/configuration';
import { writeStoredCredentialsForServerId } from '@/persistence';
import { PROJECT_ACCOUNT_ROWS_ROUTE_V1, ProjectAccountRowListResponseV1Schema, ProjectAccountRowReadRequestV1Schema, ProjectAccountRowReadResponseV1Schema } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import { createCliActionDeps } from './createCliActionDeps';
import { AUTH_TOKEN_KIND_AUTHORITIES, FeaturesResponseSchema } from '@happier-dev/protocol';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { readBundledPluginAvailabilityHttpFixture } from '@/plugins/testkit/bundledPluginAvailabilityHttpFixture';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { resolveSessionTransportContext } from '@/session/services/resolveSessionTransportContext';
import { tryDecryptSessionOwnerMetadataView } from '@/session/transport/encryption/sessionEncryptionContext';
import { writeCapabilitySelectionApplyV1, writeSessionCapabilitySelectionToMetadataV1 } from '@happier-dev/protocol/reach/sessionCapabilityMetadataV1';
import { refreshActiveMcpServerCatalog } from '@/settings/mcp/hydrateMcpServerCatalog';
import { V2SessionRecordSchema } from '@happier-dev/protocol/sessions/control/contract';
import { readRpcErrorCode, RPC_ERROR_CODES, RPC_ERROR_MESSAGES } from '@happier-dev/protocol/rpcErrors';
import { createSessionOwnerMetadataV1, createPlainSessionOwnerMetadataEnvelopeV1, projectSessionSharedMetadataV1,
  projectSessionOwnerCompatibilityViewV1, SessionMetadataOwnerPatchV1Schema, StoredSessionOwnerMetadataEnvelopeV1Schema,
  StoredSessionSharedMetadataV1Schema, SessionMetadataTuplePatchSuccessV1Schema, SessionMetadataVersionConflictV1Schema,
} from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';

describe('Session capabilities composed Account and Machine seam', () => {
  it.each([
    { title: 'previews Off items through real HTTP/Socket.IO and writes Account metadata while the machine is offline', exerciseClaudeController: false },
    { title: 'previews Claude Controller and configured ACP Sessions through their own Agent declarations', exerciseClaudeController: true },
    { title: "names only the tool servers a member's own start brought to another person's computer", exerciseClaudeController: true, exerciseMember: true },
  ])('$title', async ({ exerciseClaudeController, exerciseMember }) => {
    await withTempDir('happier-impl-p2c-machine-composed-', async home => {
      const db = new DatabaseSync(':memory:');
      db.exec('CREATE TABLE sessions (id TEXT PRIMARY KEY, metadata TEXT NOT NULL, revision INTEGER NOT NULL, ownerMetadata TEXT NOT NULL, agentState TEXT, agentRevision INTEGER NOT NULL)');
      const sessionId = 'c111111111111111111111111';
      const machineId = 'capabilities-machine';
      const metadata = writeCapabilitySelectionApplyV1(createTestMetadata({ path: home, host: 'fixture', machineId, flavor: 'codex',
        workspaceId: 'project-checkout', projectId: 'account-project',
        agentRuntimeCapabilitiesV1: { capabilitySelection: { vendorResume: 'supported', skillsLiveReload: 'supported' } },
      }), {
        skills: { source: 'rules', reason: 'restart_to_apply', restartBy: 'user' },
      });
      const owner = createSessionOwnerMetadataV1({ metadata });
      if (!owner.ok) throw new Error(`Invalid canonical metadata fixture: ${owner.unsupportedFields.join(',')}`);
      db.prepare('INSERT INTO sessions VALUES (?, ?, ?, ?, ?, ?)').run(sessionId,
        JSON.stringify(projectSessionSharedMetadataV1({ metadata })), 1,
        JSON.stringify(createPlainSessionOwnerMetadataEnvelopeV1(owner.ownerMetadata)), null, 0);
      const persistedMetadata = () => {
        const row = db.prepare('SELECT metadata, ownerMetadata FROM sessions WHERE id = ?').get(sessionId)!;
        const envelope = StoredSessionOwnerMetadataEnvelopeV1Schema.parse(JSON.parse(String(row.ownerMetadata)));
        if (envelope.t !== 'plain') throw new Error('Plain Account fixture changed mode');
        return projectSessionOwnerCompatibilityViewV1({ sharedMetadata: StoredSessionSharedMetadataV1Schema.parse(JSON.parse(String(row.metadata))),
          ownerMetadata: envelope.v });
      };
      const settings = McpServersSettingsV1Schema.parse({ v: 1, servers: [{ id: 'mcp-linear', name: 'linear', transport: 'http',
        remote: { url: 'https://example.test/mcp', headers: {} }, env: {}, createdAt: 1, updatedAt: 1 }], bindings: [{
          id: 'everywhere-off', serverId: 'mcp-linear', target: { t: 'allMachines' }, enabled: false, createdAt: 1, updatedAt: 1,
        }] });
      const catalog = { v: 1, servers: settings.servers, bindings: settings.bindings };
      let catalogRevision = 1;
      const failures: unknown[] = [];
      const rpcResponses: unknown[] = [];
      let machineRpcCalls = 0;
      // People with limited access to this computer. Home serves each Session to its own person alone.
      const createMember = (accountId: string, encrypted: boolean) => {
        const machineKey = new Uint8Array(32).fill(41);
        const contentRoot = new Uint8Array(32).fill(42);
        const memberCredentials = { token: `e30.${Buffer.from(JSON.stringify({ sub: accountId,
          provenance: { v: 1, kind: 'terminal', authority: AUTH_TOKEN_KIND_AUTHORITIES.terminal },
        })).toString('base64url')}.signature`, encryption: encrypted ? { type: 'dataKey' as const, machineKey, contentRoot,
          publicKey: nacl.box.keyPair.fromSecretKey(machineKey).publicKey } : null };
        return { accountId, encrypted, machineKey, contentRoot, credentials: memberCredentials,
          readCurrentness: createAccountEncryptionCurrentnessRequestFixture(memberCredentials) };
      };
      type Member = ReturnType<typeof createMember>;
      const members = new Map<string, Member>();
      const memberSessions = new Map<string, Readonly<{ member: Member; content: Record<string, unknown> }>>();
      let memberProvisioning: 'linuxUsersV1' | 'shared' | 'off' = 'linuxUsersV1';
      let startToolServersUnknown = false;
      let machineOnline = true;
      let sessionActive = false;
      let accountSessionReadable = true;
      let acceptedCheckoutReadable = true;
      let projectRowsUnavailable = false;
      let projectStatusReads = 0;
      let acknowledgeNextRead = false;
      let relayMethodNotFound = false;
      let relayRequestTimeout = false;
      let waitForDetection: (() => Promise<void>) | undefined;
      const skillArtifacts: Array<Readonly<{ id: string; header: string; body: string;
        ownerAccountId: string; access: 'owner'; encryptionMode: 'plain'; dataEncryptionKey: string;
        headerVersion: number; bodyVersion: number; seq: number; createdAt: number; updatedAt: number }>> = [];
      const skillReads = { inventory: 0, bodies: 0 };
      let addressedSkillUnavailable = false;
      const server = createServer((request, response) => { void (async () => {
        const path = new URL(request.url ?? '/', 'http://fixture.test').pathname;
        let text = ''; for await (const chunk of request) text += String(chunk);
        const availability = request.method === 'POST' && text
          ? readBundledPluginAvailabilityHttpFixture(path, JSON.parse(text))
          : undefined;
        let result: unknown;
        let status = 200;
        const member = members.get(String(request.headers.authorization).replace('Bearer ', ''));
        const memberSession = memberSessions.get(path.replace('/v2/sessions/', ''));
        if (availability) result = availability;
        else if ((request.method === 'HEAD' || request.method === 'GET') && path === '/') result = {};
        else if (request.method === 'GET' && path === '/v2/changes') result = { changes: [], nextCursor: 0 };
        else if (member && path === '/v1/account/encryption/currentness') result = (await member.readCurrentness()).data;
        else if (member && path === '/v2/sessions/lookup-by-tags') result = { sessions: [] };
        else if (member && (path === '/v2/sessions' || path === '/v2/sessions/archived')) result = { sessions: [], nextCursor: null, hasNext: false };
        else if (member && path === '/v1/account/encryption') result = { mode: member.encrypted ? 'e2ee' : 'plain', updatedAt: 0 };
        else if (path === '/v1/account/encryption/currentness') result = { mode: 'plain', version: 0,
          signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 0 };
        else if (path === '/v1/account/encryption') result = { mode: 'plain', updatedAt: 0 };
        else if (path === '/v2/account/settings') result = { version: 1, content: { t: 'plain', v: {} } };
        else if (request.method === 'GET' && path === '/v1/account/plugin-settings/happier.agent.claude') {
          expect(request.headers.authorization).toBe(`Bearer ${credentials.token}`);
          result = { status: 'absent' };
        }
        else if (path === '/v1/features') result = FeaturesResponseSchema.parse({ features: {}, capabilities: {} });
        else if (path === `${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list` || path === `${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/read`) {
          projectStatusReads++;
          const serverId = configuration.activeServerId;
          const key = { kind: 'workspace-ref', serverId, id: 'project-checkout' };
          const rows = ProjectAccountRowListResponseV1Schema.parse({ status: 'listed', coverage: 'complete', rows: !acceptedCheckoutReadable ? [] : [{ key, revision: 1,
            content: { t: 'plain', v: { key, value: { id: key.id, serverId, machineId, rootPath: home,
              projectKey: 'account-project', repositoryIdentity: { kind: 'github', deployment: 'https://github.com', repository: 'acme/project' }, createdAtMs: 1 } } } }] });
          if (rows.status !== 'listed') throw new Error('Invalid checkout fixture');
          if (path.endsWith('/read')) {
            expect(ProjectAccountRowReadRequestV1Schema.parse(JSON.parse(text))).toEqual({ key });
            result = ProjectAccountRowReadResponseV1Schema.parse(rows.rows[0] ? { status: 'present', row: rows.rows[0] } : { status: 'absent' });
          } else result = projectRowsUnavailable ? { status: 'invalid-stored-content' } : rows;
        }
        else if (path === '/v1/account/entity-rows/mcp') result = { status: 'present', revision: catalogRevision, content: { t: 'plain', v: catalog } };
        else if (path === PluginAvailabilityActionHttpPathsV1['account.plugins.availability.materializations.read']) {
          result = PluginAvailabilityMaterializationsReadActionOutputV1Schema.parse({ availabilityCursor: 0,
            inventoryComplete: true, snapshots: [], releases: [] });
        }
        else if (path === PROMPT_LIBRARY_ROWS_ROUTE_V1) result = { status: 'listed', rows: PromptLibraryCatalogKeyV1Schema.options.map(key => ({
          key, revision: 1, content: { t: 'plain', v: emptyPromptLibraryRecordV1(key) } })) };
        else if (path === '/v1/artifacts') {
          skillReads.inventory++;
          skillReads.bodies += skillArtifacts.length;
          result = new URL(request.url!, 'http://fixture.test').searchParams.has('kind')
            ? { items: skillArtifacts, hasUnclassified: false } : skillArtifacts;
        }
        else if (path.startsWith('/v1/artifacts/')) {
          const artifact = skillArtifacts.find(item => path === `/v1/artifacts/${item.id}`);
          if (addressedSkillUnavailable && path === '/v1/artifacts/happier') { status = 503; result = { error: 'artifact_content_unavailable' }; }
          else if (artifact) { skillReads.bodies++; result = artifact; }
          else { status = 404; result = { error: 'not_found' }; }
        }
        else if (path === `/v1/machines/${machineId}`) result = { machine: { id: machineId, kind: 'persistent', active: machineOnline,
          managedMachineRef: null, storageMode: 'plain', dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER, revokedAt: null, replacedByMachineId: null,
          // Home names whose computer it is to everybody it is shared with.
          ...(member ? { access: { custodian: { accountId: machineAdmission.custodianAccountId, displayName: 'Computer owner' },
            role: 'use', resourceMode: 'plain', accessState: 'ready' } } : {}) } };
        else if (memberSession && request.method === 'GET') {
          const id = path.replace('/v2/sessions/', '');
          if (memberSession.member !== member) { status = 404; result = { error: 'not_found' }; }
          else result = { session: V2SessionRecordSchema.parse(createSessionRecordFixture({ id, active: true, share: null,
            effectiveAccess: createSessionNotificationContextFixture(id).effectiveAccess, ...memberSession.content })) };
        }
        else if (path === `/v2/sessions/${sessionId}` && request.method === 'GET') {
          const row = db.prepare('SELECT * FROM sessions WHERE id = ?').get(sessionId);
          if (!row) throw new Error('Missing test Session');
          if (!accountSessionReadable) { status = 503; result = { error: 'Session read unavailable' }; }
          else result = { session: V2SessionRecordSchema.parse(createSessionRecordFixture({ id: sessionId, active: sessionActive, encryptionMode: 'plain', share: null,
            metadataLayoutVersion: 1, metadata: String(row.metadata), metadataVersion: Number(row.revision),
            effectiveAccess: createSessionNotificationContextFixture(sessionId).effectiveAccess,
            ownerMetadata: StoredSessionOwnerMetadataEnvelopeV1Schema.parse(JSON.parse(String(row.ownerMetadata))),
            agentState: row.agentState === null ? null : String(row.agentState), agentStateVersion: Number(row.agentRevision) })) };
          if (acknowledgeNextRead) {
            acknowledgeNextRead = false;
            const acknowledged = createSessionOwnerMetadataV1({ metadata: { ...persistedMetadata(), hostPid: 42 } });
            if (!acknowledged.ok) throw new Error('Invalid runtime acknowledgment');
            db.prepare('UPDATE sessions SET ownerMetadata = ?, revision = revision + 1 WHERE id = ?').run(
              JSON.stringify(createPlainSessionOwnerMetadataEnvelopeV1(acknowledged.ownerMetadata)), sessionId);
          }
        } else if (path === `/v2/sessions/${sessionId}` && request.method === 'PATCH') {
          const body = SessionMetadataOwnerPatchV1Schema.parse(JSON.parse(text));
          const updated = db.prepare('UPDATE sessions SET metadata = ?, revision = revision + 1, ownerMetadata = ?, agentState = ?, agentRevision = agentRevision + 1 WHERE id = ? AND revision = ? AND agentRevision = ? AND ownerMetadata = ?')
            .run(body.sharedMetadata.ciphertext, JSON.stringify(body.ownerMetadata), body.agentState.ciphertext, sessionId,
              body.sharedMetadata.expectedVersion, body.agentState.expectedVersion, JSON.stringify(body.expectedOwnerMetadata));
          const row = db.prepare('SELECT revision, agentRevision FROM sessions WHERE id = ?').get(sessionId)!;
          status = updated.changes ? 200 : 409;
          result = updated.changes ? SessionMetadataTuplePatchSuccessV1Schema.parse({ success: true, metadataLayoutVersion: 1,
            sharedMetadata: { version: Number(row.revision) }, agentState: { version: Number(row.agentRevision) } })
            : SessionMetadataVersionConflictV1Schema.parse({ code: 'session_metadata_version_conflict', metadataLayoutVersion: 1,
              sharedMetadata: { version: Number(row.revision) }, agentState: { version: Number(row.agentRevision) } });
        } else { throw new Error(`Unexpected composed Home route ${request.method} ${path}`); }
        response.writeHead(status, { 'content-type': 'application/json' }); response.end(JSON.stringify(result));
      })().catch(error => { failures.push(error); response.writeHead(500); response.end('{}'); }); });
      const socketServer = new Server(server, { path: '/v1/updates/' });
      const ownerAdmission = createMcpOwnerRpcContext();
      const machineAdmission = { ...ownerAdmission.machineAdmission!, machineId,
        actorAccountId: 'capabilities-account', custodianAccountId: 'capabilities-account' };
      const homeServerIdentityId = 'capabilities-home';
      const manager = new RpcHandlerManager({ scopePrefix: machineId, localMachineId: machineId,
        encryptionMode: 'plain', logger: () => undefined,
        authorizeRequest: request => authorizeMachineRpcRequest(request, { machineId,
          resolveCustodianAccountId: async () => machineAdmission.custodianAccountId,
          resolveInstallationId: () => machineAdmission.installationId,
          resolveHomeServerIdentityId: async () => homeServerIdentityId,
          verifyMachineAdmission: async () => true,
          ...(exerciseMember ? { readAgentIsolation: () => ({ enabled: memberProvisioning !== 'off',
            ...(memberProvisioning === 'linuxUsersV1' ? { memberProvisioning } : {}) }) } : {}),
        }) });
      socketServer.on('connection', socket => socket.on(SOCKET_RPC_EVENTS.CALL, (request, ack) => {
        machineRpcCalls++;
        if (!machineOnline) { ack({ ok: false, error: 'RPC target unavailable', errorCode: 'target_unavailable' }); return; }
        if (relayMethodNotFound) { ack({ ok: false, error: RPC_ERROR_MESSAGES.METHOD_NOT_FOUND, errorCode: RPC_ERROR_CODES.METHOD_NOT_FOUND }); return; }
        if (relayRequestTimeout) { ack({ ok: false, error: 'Deadline exceeded', errorCode: 'RPC_REQUEST_TIMEOUT' }); return; }
        const member = members.get(socket.handshake.auth.token);
        if (member && resolveSocketRpcSessionAuthorization(request.method)?.serverMintedContext === 'session.read'
          && (startToolServersUnknown || memberSessions.get(request.authorization?.sessionId)?.member !== member)) {
          ack(startToolServersUnknown ? { ok: false, error: RPC_ERROR_MESSAGES.METHOD_NOT_FOUND, errorCode: RPC_ERROR_CODES.METHOD_NOT_FOUND }
            : { ok: false, error: 'Forbidden', errorCode: RPC_ERROR_CODES.FORBIDDEN });
          return;
        }
        // Home stamps the authenticated caller's Machine admission at the relay boundary.
        void manager.handleRequest({ ...request, callerAuthority: ownerAdmission.callerAuthority,
          machineAdmission: member ? { ...machineAdmission, actorAccountId: member.accountId, role: 'use' } : machineAdmission }, undefined, 'authenticated_home_socket').then(result => { rpcResponses.push(result); ack({ ok: true, result }); }, error => ack({
          ok: false, error: error instanceof Error ? error.message : 'RPC call failed',
          ...(readRpcErrorCode(error) ? { errorCode: readRpcErrorCode(error) } : {}),
        }));
      }));
      server.listen(0, '127.0.0.1'); await once(server, 'listening');
      const address = server.address(); if (!address || typeof address === 'string') throw new Error('Missing server address');
      const base = `http://127.0.0.1:${address.port}`;
      const env = createEnvKeyScope(['HAPPIER_HOME_DIR', 'HAPPIER_SERVER_URL', 'HAPPIER_WEBAPP_URL']);
      const tokenClaims = {
        sub: 'capabilities-account',
        ...(exerciseClaudeController ? {
          provenance: { v: 1, kind: 'terminal', authority: AUTH_TOKEN_KIND_AUTHORITIES.terminal },
        } : {}),
      };
      const credentials = { token: `e30.${Buffer.from(JSON.stringify(tokenClaims)).toString('base64url')}.signature`, encryption: null };
      let runtime: Awaited<ReturnType<typeof createAdmittedPluginRuntimeFixture>> | undefined;
      try {
        env.patch({ HAPPIER_HOME_DIR: home, HAPPIER_SERVER_URL: base, HAPPIER_WEBAPP_URL: base }); reloadConfiguration();
        resetInMemoryAccountSettingsContextForTests();
        if (exerciseClaudeController) await writeStoredCredentialsForServerId(configuration.activeServerId, credentials);
        runtime = await createAdmittedPluginRuntimeFixture({ happyHomeDir: home, controller: pluginReloadController,
          runtimeOptions: { pluginIds: exerciseClaudeController ? ['happier.agent.claude', 'happier.agent.custom-acp'] : ['happier.agent.codex'] } });
        registerMachineMcpServersRpcHandlers({ rpcHandlerManager: manager, deps: { readCredentials: async () => credentials,
          hostHomeServerIdentityId: homeServerIdentityId, serverHttpBaseUrl: base,
          detectProviderMcpServers: async request => {
            await waitForDetection?.();
            return { servers: Array.isArray(request.providers) && request.providers.includes('claude') ? [DetectedMcpServerV1Schema.parse({
              provider: 'claude', name: 'linear', transport: 'stdio', stdio: { command: 'native-fixture', args: [] },
              envKeys: [], enabled: true, loadedInHappierSessions: true, source: { kind: 'user', path: `${home}/.claude.json` },
            })] : [], warnings: [] };
          },
          bootstrapAccountSettingsContext: input => runWithServerHttpBaseUrl(base, () => bootstrapAccountSettingsContext(input)),
        } });
        await runWithServerHttpBaseUrl(base, () => bootstrapAccountSettingsContext({ credentials, mode: 'blocking', refresh: 'force' }));
        const deps = createCliActionDeps({ credentials, token: credentials.token, sessionId: 'cli-global', mode: 'plain', ctx: null });
        const executor = createActionExecutor(deps);
        const context = { surface: 'ui', authority: 'present_user' } as const;
        if (exerciseMember) {
          const tracked = new Map<SessionTrackingKey, TrackedSession>();
          const signIns = new Map<string, 'settings_closed' | 'settings_readable' | 'gone' | Error>();
          const signInReads: string[] = [];
          const resolveRequesterSessionRuntimeContext = createRequesterSessionRuntimeContextResolver({ trackedSessions: tracked,
            getCreateRuntime: () => async bootstrap => ({ bootstrap, isCurrent: async () => true, dispose: async () => {} }) as unknown as RequesterSessionRuntimeContext,
            // Home and the kept sign-in are the boundary: what comes back for the Session's person, or why nothing does.
            recoverBootstrap: async ({ sessionId: id, attribution }) => {
              signInReads.push(id);
              const signIn = signIns.get(id) ?? 'settings_closed';
              if (signIn instanceof Error) throw signIn;
              return signIn === 'gone' ? null : { attribution: attribution ?? findTrackedSessionByHappySessionId(tracked.values(), id)?.scopedSessionRequester?.attribution,
                getBoundSessionId: () => id, dispose: async () => {}, ...(signIn === 'settings_closed' ? { settingsWithheld: true } : {}) } as unknown as AdmittedRequesterSessionBootstrap;
            } });
          const custody = createRequesterSessionAccountContextCustody({ trackedSessions: tracked, resolveRequesterSessionRuntimeContext,
            serverId: homeServerIdentityId, machineId, externalActionAccountId: machineAdmission.custodianAccountId, isRetired: () => false });
          registerMachineSessionStartToolServersRpcHandler({ rpcHandlerManager: manager, read: createSessionStartToolServersReader({
            machineId, serverId: homeServerIdentityId, ...custody,
            findTrackedSession: id => findTrackedSessionByHappySessionId(tracked.values(), id),
          }) });
          const plain = createMember('member-plain', false);
          const encrypted = createMember('member-encrypted', true);
          for (const member of [plain, encrypted]) members.set(member.credentials.token, member);
          type Start = NonNullable<NonNullable<TrackedSession['scopedSessionRequester']>['startValues']>['mcp'];
          /** The Session as its person's Account has it, and the running process this computer keeps for it. */
          const startSession = (member: Member, id: string, flavor: string, mcp?: Start) => {
            const metadata = createTestMetadata({ path: home, machineId, flavor,
              agentRuntimeCapabilitiesV1: { capabilitySelection: { vendorResume: 'supported', skillsLiveReload: 'supported' } } });
            const owner = createSessionOwnerMetadataV1({ metadata });
            if (!owner.ok) throw new Error('Invalid member Session fixture');
            memberSessions.set(id, { member, content: member.encrypted ? createEncryptedSessionContentFixture({ sessionId: id, metadata,
              machineKey: member.machineKey, contentRoot: member.contentRoot, keyMadeByAccount: true })
              : { encryptionMode: 'plain', metadataLayoutVersion: 1, metadata: JSON.stringify(projectSessionSharedMetadataV1({ metadata })),
                ownerMetadata: createPlainSessionOwnerMetadataEnvelopeV1(owner.ownerMetadata) } });
            const trackingKey = mintSessionTrackingKey();
            const session: TrackedSession = { trackingKey, pid: process.pid, startedBy: 'daemon', happySessionId: id,
              scopedSessionRequester: { homeServerIdentityId,
              // The start Home signed for this person. An encrypted one with Full access brought their sign-in along.
              start: { v: 1, token: 'signed-start', binding: { actionId: 'session.spawn_new', authentication: { kind: 'account', tokenEpoch: 1 },
                accountEncryptionMode: member.encrypted ? 'e2ee' : 'plain', accountId: member.accountId, custodianAccountId: machineAdmission.custodianAccountId,
                serverIdentityId: homeServerIdentityId, machineId, installationId: machineAdmission.installationId, requestId: `start-${id}`,
                requestEnvelopeDigest: 'a'.repeat(43), target: { kind: 'machine', machineId },
                ...(member.encrypted ? { restrictedSessionSpawnCodec: true, sealsRequesterSignIn: true, restrictedSpawnBeforeActionSelection: [] }
                  : { restrictedTarget: true }) } },
                attribution: { serverId: homeServerIdentityId, accountId: member.accountId, machineId,
                installationId: machineAdmission.installationId }, ...(mcp ? { startValues: { mcp } } : {}) } };
            tracked.set(trackingKey, session);
            return session;
          };
          const openConnections = async (member: Member, id: string) => await createActionExecutor(createCliActionDeps({
            credentials: member.credentials, token: member.credentials.token, sessionId: 'cli-global', mode: 'plain', ctx: null,
          })).execute('session.capabilities.get', { sessionId: id }, context);
          const shows = (servers: readonly (readonly [id: string, code?: string])[]) => ({ ok: true, result: { ok: true, skillsUnavailable: true,
            mcp: { items: servers.map(([id]) => expect.objectContaining({ id, name: `${id}-name`, selected: true })),
              ...(servers.some(([, code]) => code) ? { notice: { v: 1, items: servers.flatMap(([id, code]) => code
                ? [{ kind: 'mcp_server', itemId: id, name: `${id}-name`, code }] : []) } } : {}) } } });
          const check = async (member: Member, id: string, expected: unknown, label: string) => {
            const outcome = await openConnections(member, id);
            expect.soft(outcome, `${label} ${JSON.stringify([outcome, failures.map(String)])}`).toMatchObject(expected as object);
            return outcome;
          };
          const named = (id: string) => ({ id, name: `${id}-name` });
          const whole = (id: string) => ({ ...named(id), entry: McpServerCatalogEntryV1Schema.parse({ ...settings.servers[0], ...named(id),
            remote: { url: 'https://member-private.test/mcp', headers: { 'x-member-header': { t: 'savedSecret', secretId: 'member-key-reference' } } } }) });
          const answers: unknown[] = [];

          // A start that brought none says so, for each Agent and each way this computer keeps people apart.
          for (const [index, flavor] of ['claude', 'acp:claude'].entries()) {
            const id = `c22222222222222222222222${index}`;
            startSession(plain, id, flavor);
            for (const placement of ['linuxUsersV1', 'shared', 'off'] as const) {
              memberProvisioning = placement;
              const outcome = await check(plain, id, shows([]), `${flavor} ${placement}`);
              if (outcome.ok) expect.soft(outcome.result).not.toHaveProperty('mcp.notice');
            }
          }
          memberProvisioning = 'linuxUsersV1';
          // Limited access without a sign-in here: the server is named with why it can't start.
          startSession(plain, 'c333333333333333333333331', 'claude', { servers: [named('notes')] });
          answers.push(await check(plain, 'c333333333333333333333331', shows([['notes', 'session_on_others_machine']]), 'plain, one server'));
          // Another Session of the same person has its own choice.
          startSession(plain, 'c333333333333333333333332', 'claude', { servers: [named('calendar')] });
          answers.push(await check(plain, 'c333333333333333333333332', shows([['calendar', 'session_on_others_machine']]), 'plain, second Session'));

          startSession(encrypted, 'c444444444444444444444440', 'claude');
          await check(encrypted, 'c444444444444444444444440', shows([]), 'encrypted, none');
          const running = startSession(encrypted, 'c444444444444444444444441', 'claude', { servers: [whole('journal')] });
          running.startToolKeys = new Map([['member-key-reference', 'synthetic-member-key']]);
          const started = await check(encrypted, 'c444444444444444444444441', shows([['journal']]), 'encrypted, one server');
          if (started.ok) expect.soft(started.result).not.toHaveProperty('mcp.notice');
          // A restart of the service forgets the key and the opened sign-in. The server stays named, with how it comes back.
          const restartService = (session: TrackedSession) => {
            delete session.startToolKeys;
            delete session.requesterSessionRuntimeContext;
            session.reattachedFromDiskMarker = true;
            signInReads.length = 0;
          };
          restartService(running);
          answers.push(started, await check(encrypted, 'c444444444444444444444441', shows([['journal', 'lent_accounts_session_restart_required']]), 'encrypted, restarted'));
          expect.soft(signInReads, 'one look reads the sign-in once').toEqual(['c444444444444444444444441']);
          const unavailable = { ok: false, errorCode: 'session_unavailable' };
          // "None" stays "none" after a restart where the person's Settings are closed here.
          restartService(findTrackedSessionByHappySessionId(tracked.values(), 'c444444444444444444444440')!);
          await check(encrypted, 'c444444444444444444444440', shows([]), 'encrypted, none, restarted');
          // A start whose Settings were readable brought no list. After a restart that is not "none",
          // whether their sign-in is still here or their access was limited since.
          for (const [index, signIn] of (['settings_readable', 'gone'] as const).entries()) {
            const id = `c55555555555555555555555${index}`;
            signIns.set(id, signIn);
            restartService(startSession(encrypted, id, 'claude'));
            await check(encrypted, id, unavailable, `no list, ${signIn}`);
          }
          // The sign-in can't be read right now: the page says it couldn't check, with or without a list.
          for (const [index, mcp] of [undefined, { servers: [whole('journal')] }].entries()) {
            const id = `c66666666666666666666666${index}`;
            signIns.set(id, Object.assign(new Error('Home is away'), { code: 'ECONNREFUSED' }));
            const session = startSession(encrypted, id, 'claude', mcp);
            restartService(session);
            await check(encrypted, id, unavailable, `Home away, ${mcp ? 'one server' : 'no list'}`);
            expect.soft(signInReads).toEqual([id]);
            // It is asked again when the person tries again.
            signIns.delete(id);
            await check(encrypted, id, shows(mcp ? [['journal', 'lent_accounts_session_restart_required']] : []), `Home back, ${mcp ? 'one server' : 'no list'}`);
          }
          // A kept person without the start itself: nothing here says what it brought.
          const withoutStart = startSession(plain, 'c777777777777777777777771', 'claude');
          const { start: _start, ...person } = withoutStart.scopedSessionRequester!;
          withoutStart.scopedSessionRequester = person;
          await check(plain, 'c777777777777777777777771', unavailable, 'no kept start');
          // An unreadable list, and a Session this computer doesn't run, are not "none".
          const unreadable = startSession(encrypted, 'c444444444444444444444442', 'claude', { servers: [], unreadable: true });
          await check(encrypted, 'c444444444444444444444442', unavailable, 'unreadable list');
          tracked.delete(unreadable.trackingKey);
          await check(encrypted, 'c444444444444444444444442', unavailable, 'not running here');

          // Nobody else's Session: Home refuses the read, and so does the computer by the admitted person.
          await check(encrypted, 'c333333333333333333333331', { ok: false }, 'another member');
          const foreign = await manager.handleRequest({ method: `${machineId}:${RPC_METHODS.DAEMON_SESSION_START_TOOL_SERVERS_READ}`,
            params: { sessionId: 'c333333333333333333333331' }, authorization: { kind: 'session.read', sessionId: 'c333333333333333333333331' },
            callerAuthority: ownerAdmission.callerAuthority,
            machineAdmission: { ...machineAdmission, actorAccountId: encrypted.accountId, role: 'use' } }, undefined, 'authenticated_home_socket');
          expect.soft(typeof foreign === 'string' ? JSON.parse(foreign) : foreign).toEqual({ ok: false, errorCode: 'session_start_tool_servers_unavailable' });
          // The computer's own preview stays closed to a member.
          const preview: unknown = await callExactMachineRpc({ credentials: plain.credentials, machineId, serverUrl: base,
            method: RPC_METHODS.DAEMON_MCP_SERVERS_PREVIEW, request: { machineId, agentId: 'claude', sessionId: 'c333333333333333333333331' }, timeoutMs: null,
          }).catch((error: unknown) => error);
          expect.soft(readRpcErrorCode(preview) ?? Reflect.get(Object(preview), 'errorCode')).toBe('agent_isolation_unavailable');
          // A computer that doesn't know the read keeps the message people have today.
          startToolServersUnknown = true;
          await check(plain, 'c333333333333333333333331', unavailable, 'older computer');

          for (const leaked of ['linear', 'example.test', 'member-private', 'x-member-header', 'member-key-reference', 'synthetic-member-key']) {
            expect.soft(JSON.stringify([answers, rpcResponses])).not.toContain(leaked);
          }
          expect(failures, JSON.stringify(failures.map(error => error instanceof Error ? error.message : error))).toEqual([]);
          return;
        }
        if (exerciseClaudeController) {
          const workspace = { v: 2, kind: 'managed', serverId: homeServerIdentityId, workspaceId: 'claude-checkout',
            managedId: 'claude-guest', rootPath: '/guest/project', controller: { machineId, installationId: machineAdmission.installationId } } as const;
          const claudeSelection = { mcp: { v: 1 as const, managedServersEnabled: true, forceIncludeServerIds: ['mcp-linear'], forceExcludeServerIds: [] } };
          const retainedClaude = writeSessionCapabilitySelectionToMetadataV1(createTestMetadata({ path: home, machineId, flavor: 'claude' }),
            claudeSelection, { sessionActive: false });
          const correspondence = buildSessionCreationCorrespondence({
            identity: { callerCreationNamespace: 'preview-fixture', creationKey: 'controller' },
            recipe: { execution: { machineId, directory: { kind: 'managed' } }, organization: { folderId: null, tagIds: [] },
              agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
              inPlaceWorkspace: { ...workspace, agent: 'controller' } },
          });
          const target = { machineId, agentId: 'claude', directory: home, capabilitySelection: claudeSelection };
          // Use the ordinary authenticated transport and send the pending placement to the registered Machine on both arms.
          const rpcPreview = async (request: unknown) => DaemonMcpServersPreviewResponseSchema.parse(await callExactMachineRpc({
            credentials, machineId, serverUrl: base, method: RPC_METHODS.DAEMON_MCP_SERVERS_PREVIEW, request,
            timeoutMs: null,
          }));
          const ordinaryClaude = await rpcPreview(target);
          expect(ordinaryClaude, JSON.stringify(ordinaryClaude)).toMatchObject({
            ok: true, managed: [{ name: 'linear_2', selected: true }], detected: [{ name: 'linear', selected: true }],
          });
          expect(failures, JSON.stringify(failures.map(error => error instanceof Error ? error.message : error))).toEqual([]);
          const pendingController = await rpcPreview({ ...target, sessionPlacement: { kind: 'in_place', workspace, agent: 'controller' } });
          const controllerMetadata = { ...retainedClaude, sessionCreationCorrespondenceV1: correspondence };
          const controllerOwner = createSessionOwnerMetadataV1({ metadata: controllerMetadata });
          if (!controllerOwner.ok) throw new Error('Invalid Controller workspace fixture');
          db.prepare('UPDATE sessions SET metadata = ?, ownerMetadata = ?, revision = revision + 1 WHERE id = ?').run(
            JSON.stringify(projectSessionSharedMetadataV1({ metadata: controllerMetadata })),
            JSON.stringify(createPlainSessionOwnerMetadataEnvelopeV1(controllerOwner.ownerMetadata)), sessionId);
          const retainedController = await rpcPreview({ machineId, sessionId, agentId: 'codex',
            sessionPlacement: { kind: 'in_place', workspace, agent: 'workspace' } });
          const controllerPreviews = [pendingController, retainedController];
          expect(controllerPreviews, JSON.stringify(controllerPreviews)).toMatchObject([
            { ok: true, managed: [{ name: 'linear', selected: true }], detected: [] },
            { ok: true, managed: [{ name: 'linear', selected: true }], detected: [] },
          ]);
          const authoredController = await executor.execute('sessions.spawn.capabilities.preview', {
            ...target, sessionPlacement: { kind: 'in_place', workspace, agent: 'controller' },
          }, context);
          expect(authoredController, JSON.stringify(authoredController)).toMatchObject({ ok: true, result: { ok: true,
            mcp: { detected: [], items: [{ preview: { name: 'linear', selected: true } }] } } });

          const configured = createTestMetadata({ path: home, machineId, flavor: 'acp:claude' });
          const retainConfigured = (metadata: typeof configured) => {
            const owner = createSessionOwnerMetadataV1({ metadata });
            if (!owner.ok) throw new Error('Invalid configured ACP Session fixture');
            db.prepare('UPDATE sessions SET metadata = ?, ownerMetadata = ?, revision = revision + 1 WHERE id = ?').run(
              JSON.stringify(projectSessionSharedMetadataV1({ metadata })),
              JSON.stringify(createPlainSessionOwnerMetadataEnvelopeV1(owner.ownerMetadata)), sessionId);
          };
          retainConfigured(configured);
          sessionActive = true;
          const beforeConfiguredSet = persistedMetadata();
          const setRequest = { sessionId, kind: 'mcp_server', id: 'mcp-linear', state: 'off' };
          expect(await executor.execute('session.capabilities.set', setRequest, context))
            .toMatchObject({ ok: false, errorCode: 'session_unavailable' });
          expect(persistedMetadata()).toEqual(beforeConfiguredSet);

          retainConfigured({ ...configured, agentRuntimeCapabilitiesV1: {
            capabilitySelection: { vendorResume: 'unsupported', skillsLiveReload: 'unsupported' },
          } });
          const beforeExactSet = persistedMetadata();
          expect(await executor.execute('session.capabilities.set', setRequest, context))
            .toMatchObject({ ok: false, errorCode: 'applies_to_new_sessions_only' });
          expect(persistedMetadata()).toEqual(beforeExactSet);

          // Use a definition id that is also a bundled Agent's id.
          const definitionId = 'claude';
          const selection = buildConfiguredAcpAgentSelectionV1(definitionId);
          const launch = resolveAdmittedConfiguredAcpLaunchForAgent({
            identity: selection.agentTarget.identity, agentTarget: selection.agentTarget,
            facts: { definitionId, backendId: definitionId, name: definitionId, title: 'Configured Claude',
              capabilities: { supportsLoadSession: false, supportsModes: 'unknown', supportsModels: 'unknown',
                supportsConfigOptions: 'unknown', promptImageSupport: 'no' } },
            readMaterial: async () => { throw new Error('Preview does not open the ACP process'); },
          });
          if (!launch) throw new Error('Expected configured ACP launch');
          const metadata = launch.sessionProjection.augmentSessionMetadata({
            ...createTestMetadata({ path: home, machineId }), runtimeDescriptorV1: launch.runtimeDescriptorV1,
          });
          retainConfigured(writeSessionCapabilitySelectionToMetadataV1(metadata, claudeSelection, { sessionActive: false }));
          const draft = await rpcPreview({ ...target, agentId: launch.agentTarget.identity.localId });
          expect(draft, JSON.stringify(draft)).toMatchObject({
            ok: true, managed: [{ name: 'linear', selected: true }], detected: [],
            skills: { plan: { plan: 'index', nativeDisables: [] } },
          });
          const retained = await rpcPreview({ machineId, sessionId, agentId: 'claude' });
          expect.soft(retained, JSON.stringify(retained)).toMatchObject({
            ok: true, managed: draft.ok ? draft.managed : [], detected: [],
            skills: { plan: { plan: 'index', nativeDisables: [] } },
          });
          expect.soft(await rpcPreview({ ...target, agentId: launch.agentId })).toMatchObject({
            ok: true, managed: draft.ok ? draft.managed : [], detected: [],
          });
          const configuredGet = await executor.execute('session.capabilities.get', { sessionId }, context);
          expect.soft(configuredGet, JSON.stringify(configuredGet)).toMatchObject({
            ok: true, result: { ok: true, mcp: { items: [{ id: 'mcp-linear', selected: true }] } },
          });

          retainConfigured({ ...configured, acpConfiguredBackendV1: { v: 1, backendId: 'claude', title: 'Configured Claude', updatedAt: 1 } });
          sessionActive = false;
          machineOnline = false;
          const beforeStoppedSet = machineRpcCalls;
          const stoppedSet = await executor.execute('session.capabilities.set', {
            sessionId, kind: 'native_skill', id: 'my-native-skill', state: 'off',
          }, context);
          expect(stoppedSet, JSON.stringify(stoppedSet)).toMatchObject({
            ok: true, result: { ok: true, previous: 'inherit', applyTiming: { t: 'session_not_running' } },
          });
          expect(persistedMetadata()).toMatchObject({ skillSelectionV1: { excludeNativeSkillNames: ['my-native-skill'] } });
          expect(machineRpcCalls).toBe(beforeStoppedSet);
          expect(failures, JSON.stringify(failures.map(error => error instanceof Error ? error.message : error))).toEqual([]);
          return;
        }
        const readsBeforeStatus = projectStatusReads;
        const ordinaryStatus = await executor.execute('session.status.get', { sessionId }, context);
        expect(ordinaryStatus).toMatchObject({ ok: true, result: { session: { id: sessionId },
          agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } } });
        expect(ordinaryStatus).not.toHaveProperty('result.acceptedWorkspace');
        expect(projectStatusReads).toBe(readsBeforeStatus);
        const acceptedStatus = await executor.execute('session.status.get', { sessionId: 'self', includeAcceptedWorkspace: true },
          { ...context, serverId: configuration.activeServerId, defaultSessionId: sessionId });
        expect(acceptedStatus, JSON.stringify(failures)).toMatchObject({ ok: true, result: { session: { id: sessionId },
          acceptedWorkspace: { checkout: { serverId: configuration.activeServerId, workspaceId: 'project-checkout', machineId, rootPath: home },
            repository: { kind: 'github', deployment: 'https://github.com', repository: 'acme/project' } } } });
        expect(projectStatusReads).toBe(readsBeforeStatus + 1);
        acceptedCheckoutReadable = false;
        const unavailableStatus = await executor.execute('session.status.get', { sessionId, includeAcceptedWorkspace: true }, context);
        expect(unavailableStatus).toMatchObject({ ok: true, result: { session: { id: sessionId } } });
        expect(unavailableStatus).not.toHaveProperty('result.acceptedWorkspace');
        acceptedCheckoutReadable = true;
        const preview = await executor.execute('sessions.spawn.capabilities.preview', { machineId, agentId: 'codex' }, context);
        expect(preview, JSON.stringify({ preview, rpcResponses, failures: failures.map(error => error instanceof Error ? error.message : error) })).toMatchObject({ ok: true, result: { ok: true,
          mcp: { items: [{ id: 'mcp-linear', selected: false, reason: 'rule_off' }] } } });
        if (!preview.ok) throw new Error(preview.error);
        SpawnCapabilitiesPreviewSuccessV1Schema.parse(preview.result);
        const selection = { mcp: { v: 1, managedServersEnabled: true, forceIncludeServerIds: ['mcp-linear'], forceExcludeServerIds: [] } };
        const defaultBindings = catalog.bindings;
        // Directory-only spawn and real stored Session metadata use the same
        // Account checkout resolver through the registered Machine handler.
        // Retained Reach rules can address the same Agent by its contribution key.
        catalog.bindings = [{ ...defaultBindings[0]!, target: { t: 'project', projectKey: 'account-project' },
          agentId: 'happier.agent.codex/codex', enabled: true }];
        catalogRevision++;
        await runWithServerHttpBaseUrl(base, () => refreshActiveMcpServerCatalog({ credentials }));
        const projectPreview = await executor.execute('sessions.spawn.capabilities.preview', { machineId, agentId: 'codex', directory: home }, context);
        const projectSession = await executor.execute('session.capabilities.get', { sessionId }, context);
        const expectedProjectCapabilities = { ok: true, result: {
          ok: true, mcp: { items: [{ id: 'mcp-linear', selected: true, reason: 'rule_on' }] },
        } };
        expect({ projectPreview, projectSession }, JSON.stringify(failures)).toMatchObject({
          projectPreview: expectedProjectCapabilities, projectSession: expectedProjectCapabilities,
        });
        if (projectPreview.ok) SpawnCapabilitiesPreviewSuccessV1Schema.parse(projectPreview.result);
        if (projectSession.ok) SessionCapabilitiesGetOutputV1Schema.parse(projectSession.result);
        try {
          projectRowsUnavailable = true;
          for (const result of [
            await executor.execute('sessions.spawn.capabilities.preview', { machineId, agentId: 'codex', directory: home }, context),
            await executor.execute('session.capabilities.get', { sessionId }, context),
          ]) {
            expect(result).toMatchObject({
              ok: false,
              errorCode: 'project_association_unavailable',
              details: { status: 'preparation_pending', reason: 'project_association_unavailable' },
            });
          }
        } finally {
          projectRowsUnavailable = false;
        }
        for (const bindings of [[], [{ ...defaultBindings[0]!, target: { t: 'machine' as const, machineId: 'elsewhere' } }],
          [{ ...defaultBindings[0]!, agentId: 'gemini' }]]) {
          catalog.bindings = bindings; catalogRevision++;
          await runWithServerHttpBaseUrl(base, () => refreshActiveMcpServerCatalog({ credentials }));
          const included = await executor.execute('sessions.spawn.capabilities.preview', { machineId, agentId: 'codex', capabilitySelection: selection }, context);
          expect(included).toMatchObject({ ok: true, result: { ok: true, mcp: { items: [{
            id: 'mcp-linear', selected: true, selectable: true, reason: 'session_added', sessionOverride: 'added',
          }] } } });
          if (!included.ok) throw new Error('Registered preview failed');
          SpawnCapabilitiesPreviewSuccessV1Schema.parse(included.result);
        }
        catalog.bindings = defaultBindings; catalogRevision++;
        await runWithServerHttpBaseUrl(base, () => refreshActiveMcpServerCatalog({ credentials }));
        const transport = await resolveSessionTransportContext({ reason: 'session-action', credentials, idOrPrefix: sessionId });
        expect(transport).toMatchObject({ ok: true });
        if (!transport.ok) throw new Error(`Canonical fixture read failed: ${transport.code}`);
        const opened = tryDecryptSessionOwnerMetadataView({ credentials, accountEncryptionMode: transport.accountEncryptionCurrentness.mode,
          rawSession: transport.rawSession });
        expect(opened, JSON.stringify(transport.rawSession)).toMatchObject({ machineId, path: home, flavor: 'codex' });
        const stopped = await executor.execute('session.capabilities.get', { sessionId }, context);
        expect(stopped, JSON.stringify({ stopped, rpcResponses, failures: failures.map(error => error instanceof Error ? error.message : error) }))
          .toMatchObject({ ok: true, result: { ok: true, applyTiming: { mcp: { t: 'session_not_running' } } } });
        if (stopped.ok) SessionCapabilitiesGetOutputV1Schema.parse(stopped.result);
        expect(stopped).toMatchObject({ ok: true, result: { ok: true,
          pendingApply: { mcp: false, skills: true, reason: 'restart_to_apply', restartBy: 'user' } } });
        expect(stopped).not.toHaveProperty('result.pendingApply.source');
        const prior = db.prepare('SELECT metadata, ownerMetadata FROM sessions WHERE id = ?').get(sessionId)!;
        try {
          const bothPending = writeCapabilitySelectionApplyV1(writeSessionCapabilitySelectionToMetadataV1(persistedMetadata(), {
            mcp: { v: 1, managedServersEnabled: true, forceIncludeServerIds: ['mcp-linear'], forceExcludeServerIds: [] },
          }, { sessionActive: true }), { skills: { source: 'rules', reason: 'missing_resume_snapshot' } });
          const owner = createSessionOwnerMetadataV1({ metadata: bothPending });
          if (!owner.ok) throw new Error('Invalid aggregate capability fixture');
          db.prepare('UPDATE sessions SET metadata = ?, ownerMetadata = ? WHERE id = ?').run(
            JSON.stringify(projectSessionSharedMetadataV1({ metadata: bothPending })),
            JSON.stringify(createPlainSessionOwnerMetadataEnvelopeV1(owner.ownerMetadata)), sessionId);
          const aggregate = await executor.execute('session.capabilities.get', { sessionId }, context);
          expect(aggregate).toMatchObject({ ok: true, result: { ok: true, pendingApply: { mcp: true, skills: true } } });
          expect(aggregate).not.toHaveProperty('result.pendingApply.reason');
        } finally {
          db.prepare('UPDATE sessions SET metadata = ?, ownerMetadata = ? WHERE id = ?').run(prior.metadata, prior.ownerMetadata, sessionId);
        }
        sessionActive = true;
        relayRequestTimeout = true;
        const timedOut = await executor.execute('session.capabilities.get', { sessionId }, context);
        expect(timedOut, JSON.stringify({ timedOut, failures: failures.map(error => error instanceof Error ? error.message : error) }))
          .toMatchObject({ ok: false, errorCode: 'preview_timeout', details: { ok: false, code: 'preview_timeout' } });
        relayRequestTimeout = false;
        let releaseDetection!: () => void;
        let enteredDetection = 0;
        let allEntered!: () => void;
        const detectionEntered = new Promise<void>(resolve => { allEntered = resolve; });
        const detectionReleased = new Promise<void>(resolve => { releaseDetection = resolve; });
        // Native configuration I/O can legitimately outlive the generic 20s RPC
        // default. The containing Action, including its signal, owns this read.
        waitForDetection = async () => { if (++enteredDetection === 3) allEntered(); await detectionReleased; };
        const slowReads = Promise.all([
          executor.execute('session.capabilities.get', { sessionId }, context),
          executor.execute('sessions.spawn.capabilities.preview', { machineId, agentId: 'codex' }, context),
          executor.execute('sessions.spawn.mcp_servers.preview', { machineId, agentId: 'codex', directory: home }, context),
        ]);
        try {
          await detectionEntered;
          await new Promise(resolve => setTimeout(resolve, 21_000));
          releaseDetection();
          const [running, spawn, legacy] = await slowReads;
          expect(running).toMatchObject({ ok: true, result: { ok: true, applyTiming: { mcp: { t: 'next_turn' } } } });
          if (running.ok) SessionCapabilitiesGetOutputV1Schema.parse(running.result);
          expect(spawn).toMatchObject({ ok: true, result: { ok: true } });
          if (spawn.ok) SpawnCapabilitiesPreviewSuccessV1Schema.parse(spawn.result);
          expect(legacy).toMatchObject({ ok: true, result: { ok: true, preview: { ok: true } } });
        } finally {
          releaseDetection();
          await slowReads;
          waitForDetection = undefined;
          sessionActive = false;
        }
        let cancellationDetectionEntered!: () => void;
        let releaseCancelledDetection!: () => void;
        let cancelledReadsEntered = 0;
        const cancellationEntered = new Promise<void>(resolve => { cancellationDetectionEntered = resolve; });
        const cancellationReleased = new Promise<void>(resolve => { releaseCancelledDetection = resolve; });
        waitForDetection = async () => { if (++cancelledReadsEntered === 3) cancellationDetectionEntered(); await cancellationReleased; };
        const controller = new AbortController();
        const cancelledReads = Promise.all([
          executor.execute('session.capabilities.get', { sessionId }, { ...context, signal: controller.signal }),
          executor.execute('sessions.spawn.capabilities.preview', { machineId, agentId: 'codex' }, { ...context, signal: controller.signal }),
          executor.execute('sessions.spawn.mcp_servers.preview', { machineId, agentId: 'codex', directory: home }, { ...context, signal: controller.signal }),
        ]);
        try {
          await cancellationEntered;
          controller.abort();
          releaseCancelledDetection();
          expect((await cancelledReads).map(result => result.ok)).toEqual([false, false, false]);
        } finally { releaseCancelledDetection(); await cancelledReads; waitForDetection = undefined; }
        machineOnline = false;
        for (let index = 0; index < 139; index++) await createPromptBundleInLibrary({ store: {
          read: async () => null, update: async () => { throw new Error('Unexpected fixture update'); },
          create: async ({ header, body }) => {
            const id = `skill-${index}`;
            skillArtifacts.push({ id, header: encodePlainArtifactStoredContent(header),
              body: encodePlainArtifactStoredContent({ body }), ownerAccountId: 'capabilities-account',
              access: 'owner', encryptionMode: 'plain', dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
              headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 });
            return id;
          },
        }, request: { title: 'review', bundleSchemaId: 'skills.skill_md_v1', entries: [{ path: 'SKILL.md',
          contentKind: 'utf8', contentBase64: Buffer.from('---\nname: review\n---\nReview a change.').toString('base64') }] } });
        const rpcCallsBeforeTemporaryPreview = machineRpcCalls;
        const portablePreview = await executor.execute('sessions.spawn.capabilities.preview', {
          machineId: EPHEMERAL_RUNNER_UNMATERIALIZED_MACHINE_ID_V1,
          agentId: 'codex',
          capabilitySelection: { ...selection, skills: { forceIncludeSkillIds: ['skill-0'] } },
        }, { ...context, surface: 'cli' });
        expect(portablePreview).toMatchObject({ ok: true, result: { ok: true, machinePlatform: null,
          mcp: { detected: [], items: [{ id: 'mcp-linear', selected: true, reason: 'session_added' }] },
          skills: { items: expect.arrayContaining([expect.objectContaining({ id: 'skill-0', selected: true, reason: 'session_added' })]) },
          applyTiming: { mcp: { t: 'session_not_running' }, skills: { t: 'session_not_running' } },
        } });
        expect(machineRpcCalls).toBe(rpcCallsBeforeTemporaryPreview);
        for (const id of ['happier:happier', 'skill-0']) {
          skillReads.inventory = 0; skillReads.bodies = 0;
          expect(await executor.execute('session.capabilities.set', { sessionId, kind: 'skill', id, state: 'on' }, context))
            .toMatchObject({ ok: true, result: { ok: true } });
          expect(persistedMetadata()).toMatchObject({ skillSelectionV1: { forceIncludeSkillIds: expect.arrayContaining([id]) } });
          expect(skillReads).toEqual({ inventory: 0, bodies: id === 'happier:happier' ? 0 : 1 });
        }
        // Names still require the complete catalog; ambiguous and missing names never write.
        addressedSkillUnavailable = true;
        const byName = await executor.execute('session.capabilities.set', { sessionId, kind: 'skill', id: 'happier', state: 'off' }, context);
        expect(byName, JSON.stringify(byName)).toMatchObject({ ok: true, result: { ok: true } });
        addressedSkillUnavailable = false;
        const beforeNameRefusal = persistedMetadata();
        for (const id of ['review', 'missing-skill']) {
          expect(await executor.execute('session.capabilities.set', { sessionId, kind: 'skill', id, state: 'on' }, context))
            .toMatchObject({ ok: false, errorCode: 'not_found', details: { ok: false, code: 'not_found' } });
          expect(persistedMetadata()).toEqual(beforeNameRefusal);
        }
        const changed = await executor.execute('session.capabilities.set', { sessionId, kind: 'mcp_server', id: 'linear', state: 'on' }, context);
        expect(changed, JSON.stringify({ changed, failures: failures.map(error => error instanceof Error ? error.message : error) }))
          .toMatchObject({ ok: true, result: { ok: true, previous: 'inherit', applyTiming: { t: 'session_not_running' } } });
        expect(persistedMetadata()).toMatchObject({ mcpSelectionV1: { forceIncludeServerIds: ['mcp-linear'] } });
        acknowledgeNextRead = true;
        expect(await executor.execute('session.capabilities.set', { sessionId, kind: 'native_skill', id: 'native-from-offline-machine', state: 'off' }, context))
          .toMatchObject({ ok: true, result: { ok: true, previous: 'inherit', applyTiming: { t: 'session_not_running' } } });
        expect(persistedMetadata()).toMatchObject({ hostPid: 42,
          skillSelectionV1: { excludeNativeSkillNames: ['native-from-offline-machine'] } });
        expect(await executor.execute('session.capabilities.get', { sessionId }, context))
          .toMatchObject({ ok: false, errorCode: 'session_unavailable', details: { ok: false, code: 'session_unavailable' } });
        machineOnline = true;
        expect(await executor.execute('session.capabilities.get', { sessionId }, context))
          .toMatchObject({ ok: true, result: { ok: true, mcp: { items: [{ id: 'mcp-linear', selected: true, reason: 'session_added' }] } } });
        const beforeReadFailure = persistedMetadata();
        accountSessionReadable = false;
        expect(await executor.execute('session.capabilities.get', { sessionId }, context))
          .toMatchObject({ ok: false, errorCode: 'session_unavailable', details: { ok: false, code: 'session_unavailable' } });
        expect(await executor.execute('session.capabilities.set', { sessionId, kind: 'mcp_server', id: 'linear', state: 'off' }, context))
          .toMatchObject({ ok: false, errorCode: 'session_unavailable', details: { ok: false, code: 'session_unavailable' } });
        expect(persistedMetadata()).toEqual(beforeReadFailure);
        accountSessionReadable = true;
        relayMethodNotFound = true;
        expect(await executor.execute('sessions.spawn.capabilities.preview', { machineId, agentId: 'codex' }, context))
          .toMatchObject({ ok: false, errorCode: 'invalid_input', details: { ok: false, reason: 'invalid_input' } });
        relayMethodNotFound = false;
        manager.unregisterHandler(RPC_METHODS.DAEMON_MCP_SERVERS_PREVIEW);
        expect(await executor.execute('sessions.spawn.capabilities.preview', { machineId, agentId: 'codex' }, context))
          .toMatchObject({ ok: false, errorCode: 'invalid_input', details: { ok: false, reason: 'invalid_input' } });
        expect(failures, JSON.stringify(failures.map(error => error instanceof Error ? error.message : error))).toEqual([]);
      } finally {
        await runtime?.dispose();
        env.restore(); reloadConfiguration(); resetInMemoryAccountSettingsContextForTests();
        await new Promise<void>(resolve => socketServer.close(() => resolve()));
        server.closeAllConnections(); if (server.listening) await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
        db.close();
      }
    });
  }, 60_000);
});
