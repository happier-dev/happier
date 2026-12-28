import fileSystem, { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import type { ConnectedServiceBindingsV2 } from '@happier-dev/protocol';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join, relative, isAbsolute } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { accountSettingsParse, QualifiedConnectedAccountListResponseV4Schema } from '@happier-dev/protocol';
import {
  createPlainSessionOwnerMetadataEnvelopeV1, createSessionOwnerMetadataV1, projectSessionSharedMetadataV1,
} from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { describeOpenedCodexTranscriptSource } from '../../../../../packages/plugins/codex/src/agent/surfaces/sessions/external/models';
import { writeProviderSessionIdSessionState } from '../../../../../packages/agents/src/session/state/bindings/providerSessionId';
import { captureSessionLaunchControlMetadata, createSessionMetadata } from '@/agent/runtime/createSessionMetadata';
import type { ApiClient } from '@/api/api';
import { createForegroundPurposeOwnerFixture } from '@/daemon/agentRuntime/prepareForegroundAdmission.connectedServices.testkit';
import { prepareDaemonConnectedServices } from '@/daemon/spawn/prepareDaemonConnectedServices';
import { resolveInactiveConnectedServiceSessionContext } from '@/daemon/connectedServices/sessionAuthSwitch/persistedState';
import { resolveSharedStateRequiredSwitchContinuity } from '@/daemon/connectedServices/sessionAuthSwitch/sharedStateContinuity';
import { resolveTrackedConnectedServiceSwitchContinuityContext } from '@/daemon/connectedServices/sessionAuthSwitch/resolveTrackedConnectedServiceSwitchContinuityContext';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { recoverSessionHandoffPrepareTargetJobsAfterRestart } from '@/session/handoff/prepare/sessionHandoffPrepareTargetJobStore';
import { validateEnvVarRecordStrict } from '@/terminal/runtime/envVarSanitization';
import { prepareExecuteSpawnSessionRequest } from './prepareExecuteSpawnSessionRequest';

// Observe the real filesystem boundary, including SDK imports loaded before spies.
vi.mock('node:fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return { ...actual,
    open: (...args: Parameters<typeof actual.open>) => actual.open(...args),
    readdir: (...args: Parameters<typeof actual.readdir>) => actual.readdir(...args),
    realpath: (...args: Parameters<typeof actual.realpath>) => actual.realpath(...args),
  };
});
const home = vi.hoisted(() => ({ session: vi.fn(), encryption: vi.fn() }));
vi.mock('@/session/transport/http/sessionsHttp', async importOriginal => ({
  ...await importOriginal<typeof import('@/session/transport/http/sessionsHttp')>(),
  fetchSessionByIdCompat: home.session,
}));
vi.mock('@/api/client/accountEncryptionCurrentness', async importOriginal => ({
  ...await importOriginal<typeof import('@/api/client/accountEncryptionCurrentness')>(),
  fetchAccountEncryptionCurrentness: home.encryption,
  fetchAccountEncryptionCurrentnessFromServer: home.encryption,
}));

const id = '019e7327-46cc-7dca-bb14-8473727db321';
const agents = {
  claude: { service: { pluginId: 'happier.agent.claude', localId: 'claude-subscription' }, homeKey: 'CLAUDE_CONFIG_DIR',
    storeEntry: 'projects', folder: '-project', nameFor: (sessionId: string) => `${sessionId}.jsonl`,
    descriptor: {}, credentialFiles: { '.credentials.json': '{"token":"fixture"}' }, transcriptOpens: 1,
    recordIdentity: (_home: string, transcript: string) => ({ metadataKey: 'claudeSessionId' as const, value: id, nativeSessionLogPath: transcript }) },
  codex: { service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' }, homeKey: 'CODEX_HOME',
    storeEntry: 'sessions', folder: '2026', nameFor: (sessionId: string) => `rollout-2026-11-08T15-02-00-${sessionId}.jsonl`,
    descriptor: { backendMode: 'appServer' }, credentialFiles: { 'auth.json': '{"access_token":"fixture"}' }, transcriptOpens: 0,
    recordIdentity: (home: string, transcript: string) => ({ metadataKey: 'codexSessionId' as const, value: id,
      nativeExternalTranscriptSource: describeOpenedCodexTranscriptSource({ home: 'user', homePath: home }, transcript) }) },
};

describe('persisted native resume → connected-service target reachability', () => {
  let runtime: Awaited<ReturnType<typeof createAdmittedPluginRuntimeFixture>>;
  beforeAll(async () => {
    runtime = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController,
      runtimeOptions: { pluginIds: ['happier.agent.claude', 'happier.agent.codex'] } });
  });
  afterAll(async () => { await runtime?.dispose(); await pluginReloadController.shutdown(); });

  it.each([['claude', 'flat'], ['claude', 'owner'], ['codex', 'owner']] as const)('checks one hinted %s transcript and traverses zero candidates in a store of 4,097 sessions (%s metadata)', async (agentId, layout) => {
    const agent = agents[agentId];
    const root = await mkdtemp(join(tmpdir(), 'resume-hint-spawn-'));
    const native = join(root, 'native');
    const projects = join(native, agent.storeEntry);
    const store = join(projects, agent.folder);
    const transcript = join(store, agent.nameFor(id));
    const { service } = agent;
    const bindings: ConnectedServiceBindingsV2 = { v: 2, bindingsByServiceId: {
      [`${service.pluginId}/${service.localId}`]: { source: 'connected', selection: 'profile', profileId: 'work' },
    } };
    const identity = { v: 1, id: 'csm_resume_hint_fixture', createdAt: 1, source: 'first_spawn' } as const;
    const credentials = { token: 'synthetic-owner', encryption: null };
    const { owner } = createForegroundPurposeOwnerFixture({ consumer: { pluginId: service.pluginId, localId: agentId },
      service, accountId: 'work',
      materializeAccount: async ({ request }) => request.kind === 'environment'
        ? { kind: 'environment', env: Object.fromEntries(request.keys.map(key => [key, 'fixture'])) }
        : { kind: 'files', files: Object.fromEntries(
          Object.entries(agent.credentialFiles).map(([name, contents]) => [name, Buffer.from(contents)])) },
    });
    let result: Awaited<ReturnType<typeof prepareDaemonConnectedServices>> | undefined;
    try {
      await mkdir(store, { recursive: true });
      await Promise.all(Array.from({ length: 4096 }, (_, index) => writeFile(join(store, agent.nameFor(`000-unrelated-${index}`)), '{}\n')));
      await writeFile(transcript, `{"sessionId":"${id}"}\n`);
      const { metadata: initial } = createSessionMetadata({ flavor: agentId, directory: '/project',
        machineId: 'machine-resume-hint', startedBy: 'daemon', runtimeDescriptorV1: { v: 1, agentId, agent: agent.descriptor },
        launchControlMetadata: captureSessionLaunchControlMetadata({ processEnvironment: {} }) });
      const metadata = writeProviderSessionIdSessionState({ ...initial, connectedServices: bindings,
        connectedServiceMaterializationIdentityV1: identity },
      agent.recordIdentity(native, transcript));
      const envelope = createSessionOwnerMetadataV1({ metadata });
      if (!envelope.ok) throw new Error('Invalid resume owner metadata');
      home.encryption.mockResolvedValue({ mode: 'plain', version: 1, signingKeyFingerprint: null,
        contentKeyFingerprint: null, updatedAt: 1 });
      home.session.mockResolvedValue({ id: 'resume-hint-session', seq: 1, active: false, encryptionMode: 'plain',
        metadataVersion: 1, agentStateVersion: 0, agentState: null, dataEncryptionKey: null,
        ...(layout === 'owner' ? { metadataLayoutVersion: 1,
          metadata: JSON.stringify(projectSessionSharedMetadataV1({ metadata })),
          ownerMetadata: createPlainSessionOwnerMetadataEnvelopeV1(envelope.ownerMetadata),
        } : { metadata: JSON.stringify(metadata) }) });
      const prepared = await prepareExecuteSpawnSessionRequest({ request: { credentials,
        options: { directory: '/project', existingSessionId: 'resume-hint-session' } }, validateEnvVarRecordStrict });
      if ('type' in prepared) throw new Error(`Resume preparation failed: ${prepared.type}`);
      const accounts = QualifiedConnectedAccountListResponseV4Schema.parse({ service, accounts: [{
        ref: { service, accountId: 'work' }, status: 'connected', authenticationModeId: 'oauth',
        revisionSemantics: 'revisioned', credentialRevision: 'csr_aaaaaaaaaaaaaaaaaaaaaa',
        configurationReady: true, configurationRevision: null, kind: 'oauth', expiresAt: null, scopes: [],
      }] });
      const settings = accountSettingsParse({ connectedServicesProviderStateSharingSettingsV1: {
        v: 1, defaults: { configMode: 'isolated', stateMode: 'isolated' },
        byAgentId: { [agentId]: { stateMode: 'shared' } }, acknowledgedRisksByAgentId: { [agentId]: true },
      } });
      const opens = vi.spyOn(fileSystem, 'open');
      const reads = vi.spyOn(fileSystem, 'readdir');
      const resolves = vi.spyOn(fileSystem, 'realpath');
      syncBuiltinESMExports();
      try {
        result = await prepareDaemonConnectedServices({ options: { ...prepared, directory: prepared.directory },
          normalizedExistingSessionId: prepared.normalizedExistingSessionId, requestedSessionId: 'resume-hint-session',
          effectiveResume: prepared.effectiveResume, catalogAgentId: prepared.catalogAgentId,
          candidatePersistedSessionFile: prepared.candidatePersistedSessionFile,
          credentials,
          // Home credential bytes are the external boundary; this path uses the qualified owner below.
          api: {} as ApiClient, connectedAccountsOwner: owner, qualifiedConnectedAccountApi: {
            listAccounts: async () => accounts, readGroup: async () => { throw new Error('Unexpected group read'); },
          }, activatePurposeBindings: owner.activatePurposeBindings,
          accountSettingsSnapshot: { source: 'network', settings, settingsVersion: 1, loadedAtMs: 1, settingsSecretsReadKeys: [] },
          connectedServiceRefreshCoordinator: null, activeServerDir: join(root, 'server'),
          connectedServicesMaterializationBaseDir: join(root, 'materialized'),
          processEnv: { HOME: root, USERPROFILE: root, [agent.homeKey]: native },
          pluginRuntimeRegistry: runtime.registry,
        });
        expect(result).toMatchObject({ ok: true, auth: { env: { [agent.homeKey]: expect.any(String) } } });
        const beneathProjects = (path: unknown) => {
          if (typeof path !== 'string') return false;
          const rel = relative(projects, path);
          return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
        };
        const transcriptOpens = opens.mock.calls.filter(([path]) => beneathProjects(path));
        expect(transcriptOpens.map(([path]) => path)).toEqual(Array.from({ length: agent.transcriptOpens }, () => transcript));
        expect(resolves.mock.calls.filter(([path]) => String(path).startsWith(store))).toEqual([[transcript]]);
        expect(reads.mock.calls.filter(([path]) => beneathProjects(path))).toHaveLength(0);
      } finally { opens.mockRestore(); reads.mockRestore(); resolves.mockRestore(); syncBuiltinESMExports(); }
      const inactive = await resolveInactiveConnectedServiceSessionContext({ token: credentials.token,
        credentials, sessionId: 'resume-hint-session', currentMachineId: 'machine-resume-hint' });
      expect(inactive).toMatchObject({ vendorResumeId: id, candidatePersistedSessionFile: transcript });
      for (const tracked of [null, { spawnOptions: { directory: '/project' }, vendorResumeId: id, happySessionMetadataFromLocalWebhook: metadata }]) {
        expect(resolveTrackedConnectedServiceSwitchContinuityContext({ agentId,
          baseDir: join(root, 'materialized'), tracked, persistedSessionMetadata: metadata,
        })).toMatchObject({ vendorResumeId: id, candidatePersistedSessionFile: transcript });
      }
    } finally {
      if (result?.ok) { await result.auth?.materializationPurposeLease?.dispose(); await result.auth?.cleanupOnExit?.(); }
      await rm(root, { recursive: true, force: true });
    }
  });

  it('prepares the original released Session for native continuation after daemon restart with an old transfer export', async () => {
    const root = await mkdtemp(join(tmpdir(), 'handoff-original-session-'));
    const sessionId = 'original-session';
    const handoffId = 'handoff-interrupted';
    const directory = join(root, 'original');
    const handoff = join(root, 'session-handoff', handoffId);
    try {
      await mkdir(directory);
      await mkdir(handoff, { recursive: true });
      const exportFile = join(handoff, 'source-export.json');
      const releasedExport = JSON.stringify({
        t: 'session_handoff_source_export_v1', schemaVersion: 1, handoffId, sessionId,
        sourceMachineId: 'source', targetMachineId: 'target', exportedAtMs: 1,
        providerBundle: {
          transferId: `session-handoff:${handoffId}:provider-bundle-file`,
          filePath: `session-handoff/${handoffId}/provider-bundle.bin`, sizeBytes: 4, manifestHash: `sha256:${'1'.repeat(64)}`,
        },
      });
      await writeFile(exportFile, releasedExport);
      await recoverSessionHandoffPrepareTargetJobsAfterRestart({ activeServerDir: root, nowMs: 2 });
      home.encryption.mockResolvedValue({ mode: 'plain', version: 1, signingKeyFingerprint: null,
        contentKeyFingerprint: null, updatedAt: 1 });
      home.session.mockResolvedValueOnce({ id: sessionId, seq: 1, active: false, encryptionMode: 'plain',
        metadataVersion: 1, agentStateVersion: 0, agentState: null, dataEncryptionKey: null,
        metadata: JSON.stringify({ flavor: 'claude', claudeSessionId: id, path: directory, machineId: 'source' }),
      });
      const prepared = await prepareExecuteSpawnSessionRequest({
        request: { credentials: { token: 'fixture', encryption: null }, options: { directory, existingSessionId: sessionId } },
        validateEnvVarRecordStrict,
      });
      expect(prepared).toMatchObject({
        normalizedExistingSessionId: sessionId, effectiveResume: id, catalogAgentId: 'claude',
        sessionAttachPayload: { snapshot: { metadata: { machineId: 'source', claudeSessionId: id } } },
      });
      expect(await fileSystem.readFile(exportFile, 'utf8')).toBe(releasedExport);
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  const signedOut = { v: 1, scope: 'primary_session', status: 'failed', source: 'auth_error', occurredAt: 2,
    code: 'provider_endpoint_auth_required', agentId: 'claude' };
  it.each([
    { name: 'moves to a connected account after its first start was refused for sign-in', issue: signedOut, nativeId: null, mode: 'restart_rematerialize' },
    { name: 'keeps asking for proof when nothing says why no conversation is recorded', issue: null, nativeId: null, mode: 'unsupported' },
    { name: 'keeps asking for proof when a conversation was recorded before the refusal', issue: signedOut, nativeId: id, mode: 'unsupported' },
  ])('$name', async ({ issue, nativeId, mode }) => {
    const { metadata: initial } = createSessionMetadata({ flavor: 'claude', directory: '/project',
      machineId: 'machine-resume-hint', startedBy: 'daemon', runtimeDescriptorV1: { v: 1, agentId: 'claude', agent: {} },
      launchControlMetadata: captureSessionLaunchControlMetadata({ processEnvironment: {} }) });
    const metadata = { ...initial, ...(nativeId ? { claudeSessionId: nativeId } : {}),
      connectedServiceMaterializationIdentityV1: { v: 1, id: 'csm_refused_first_start', createdAt: 1, source: 'first_spawn' } };
    home.encryption.mockResolvedValue({ mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 });
    home.session.mockResolvedValue({ id: 'refused-first-start', seq: 3, active: false, encryptionMode: 'plain',
      metadataVersion: 1, agentStateVersion: 0, agentState: null, dataEncryptionKey: null, lastRuntimeIssue: issue,
      metadata: JSON.stringify(metadata) });
    const inactive = await resolveInactiveConnectedServiceSessionContext({ token: 'synthetic-owner',
      credentials: { token: 'synthetic-owner', encryption: null }, sessionId: 'refused-first-start', currentMachineId: 'machine-resume-hint' });
    expect(inactive?.vendorResumeId).toBe(nativeId ?? undefined);
    await expect(resolveSharedStateRequiredSwitchContinuity({ agentId: 'claude',
      accountSettings: accountSettingsParse({ connectedServicesProviderStateSharingSettingsV1: {
        v: 1, defaults: { configMode: 'linked', stateMode: 'shared' } } }),
      serviceId: 'happier.agent.claude/claude-subscription', targetMaterializedRoot: join(tmpdir(), 'refused-first-start-home'),
      materializationIdentity: inactive?.connectedServiceMaterializationIdentityV1, vendorResumeId: inactive?.vendorResumeId,
      cwd: inactive?.cwd, candidatePersistedSessionFile: inactive?.candidatePersistedSessionFile,
      failedFirstLaunch: inactive?.failedFirstLaunch })).resolves.toMatchObject({ mode });
  });
});
