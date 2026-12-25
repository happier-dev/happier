import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { roleInstructionsFromTextV1 } from '@happier-dev/protocol/prompts/roles/roleInstructionsV1';
import axios from 'axios';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION, deriveSessionCreationTagV1, SessionCreationCorrespondenceV1Schema, snapshotSessionRolesAtSpawnV1, type SessionRolesV1 } from '@happier-dev/protocol';
import { ApiClient } from '@/api/api';
import type { Metadata } from '@/api/types';
import { reloadConfiguration } from '@/configuration';
import { SpawnDaemonSessionRequestSchema, pickDefinedSpawnSessionOptions } from '@/rpc/handlers/spawnSessionOptionsContract';
import { createSpawnedSession } from '@/session/services/createSpawnedSession';
import { getOrCreateSessionByTag } from '@/session/transport/http/sessionsHttp';
import { buildSessionMetadataEnvelopeCreateFields } from '@/session/metadata/buildSessionMetadataEnvelopeCreateFields';
import { resolveSpawnChildEnvironment } from './resolveSpawnChildEnvironment';
import { buildSpawnChildProcessEnv } from './buildSpawnChildProcessEnv';
import { SessionSpawnNewActionInputV2Schema, SessionServerStartSpawnDraftV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';
import { buildCommittedLaunchMetadata } from '@/agent/runtime/createSessionMetadata';
import { commitDaemonLaunchSession, withoutFreshSessionCreationFields } from './commitDaemonLaunchSession';

const originEnvKey = 'HAPPIER_SESSION_CREATE_ORIGIN_V1_JSON';
const origin = { originKind: 'run_step' as const, originRunId: 'workflow-run-1', workDepth: 7 };
const credentials = { token: 'origin-transport-token', encryption: null } as const;
const rolesEnvKey = 'HAPPIER_SESSION_CREATE_ROLES_V1_JSON';
const initialSessionRolesV1: SessionRolesV1 = {
  ...snapshotSessionRolesAtSpawnV1({
    leadSessionId: 'lead-1', notes: 'Keep the agreed boundary',
    roles: { builder: { roleId: 'builder', name: 'Builder', instructions: roleInstructionsFromTextV1('Resolved lead instructions'),
      engine: { agentTargetKey: 'agent:codex', modelId: 'worker-model', effort: 'high' },
      runsAs: { kind: 'session' }, workspaceWrites: 'allow', secondOpinion: 'encouraged', enabled: true } },
  }),
  roleId: 'builder',
};
const runnerMetadata = {
  path: '/repo', host: 'test', homeDir: '/test-home', happyHomeDir: '/test-home/happier',
  happyLibDir: '/test-lib', happyToolsDir: '/test-tools',
} satisfies Metadata;

describe('host-stamped Session creation facts transport', () => {
  const authoringOrigin = { kind: 'project' as const, accountId: 'original-account',
    workspace: { serverId: 'original-home', workspaceId: 'original-workspace', machineId: 'original-machine', rootPath: '/original/repo' }, page: 'scripts' as const };
  const authoringEnvKey = 'HAPPIER_SESSION_CREATE_AUTHORING_ORIGIN_V1_JSON';

  it('admits private authoring provenance only for birth and excludes it from server-visible drafts', () => {
    const request = { directory: '/repo', authoringOrigin };
    expect(SpawnDaemonSessionRequestSchema.safeParse(request).success).toBe(true);
    expect(pickDefinedSpawnSessionOptions(SpawnDaemonSessionRequestSchema.parse(request))).toMatchObject({ authoringOrigin });
    for (const value of [{ ...authoringOrigin, extra: true }, { ...authoringOrigin, workspace: { machineId: 'missing-home' } }]) {
      expect(SpawnDaemonSessionRequestSchema.safeParse({ ...request, authoringOrigin: value }).success).toBe(false);
    }
    expect(SpawnDaemonSessionRequestSchema.safeParse({ ...request, existingSessionId: 'existing' }).success).toBe(false);
    expect(SpawnDaemonSessionRequestSchema.safeParse({ ...request, type: 'resume-session' }).success).toBe(false);
    const action = { executionTarget: { serverId: 'target-home', machineId: 'target-machine' },
      directory: { kind: 'path', path: '/repo' }, agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } }, authoringOrigin };
    expect(SessionSpawnNewActionInputV2Schema.safeParse(action).success).toBe(true);
    expect(SessionServerStartSpawnDraftV1Schema.safeParse(action).success).toBe(false);
  });

  it('writes authoring provenance into the initial owner envelope', async () => {
    const options = SpawnDaemonSessionRequestSchema.parse({ directory: '/repo', authoringOrigin });
    const post = vi.spyOn(axios, 'post').mockRejectedValue(new Error('observed-create-boundary'));
    const patch = vi.spyOn(axios, 'patch');
    const api = await ApiClient.create(credentials);
    await expect(commitDaemonLaunchSession({ api, credentials, directory: options.directory, options,
      accountSettings: {},
    })).rejects.toMatchObject({ code: 'outcome_unknown' });
    // The HTTP owner may retry an unknown transport outcome. Every attempt
    // remains the same birth writer; no separate metadata PATCH is admitted.
    expect(post).toHaveBeenCalled();
    for (const [, attempt] of post.mock.calls) {
      expect(attempt).toMatchObject({ ownerMetadata: { t: 'plain', v: { work: { authoringOriginV1: authoringOrigin } } } });
    }
    expect(patch).not.toHaveBeenCalled();
    const body = post.mock.calls[0]?.[1] as { ownerMetadata: unknown; sharedMetadata: { ciphertext: string } };
    expect(body.ownerMetadata).toMatchObject({ t: 'plain', v: { work: { authoringOriginV1: authoringOrigin } } });
    expect(JSON.stringify(body.sharedMetadata)).not.toContain('/original/repo');
    expect(body).not.toHaveProperty('authoringOrigin');
    expect(body).not.toHaveProperty('authoringOriginV1');
    const committed = buildCommittedLaunchMetadata({ options: { ...options, initialSessionRolesV1 }, directory: '/repo' });
    expect(committed.work).toMatchObject({ authoringOriginV1: authoringOrigin, sessionRolesV1: initialSessionRolesV1 });
    expect(withoutFreshSessionCreationFields(options)).not.toHaveProperty('authoringOrigin');
  });

  it('keeps authoring provenance out of the runner environment', async () => {
    const prepared = await resolveSpawnChildEnvironment({ options: { directory: '/repo' },
      profileEnvironmentVariables: { [authoringEnvKey]: JSON.stringify(authoringOrigin) },
      daemonSpawnHooks: { augmentEnv: () => ({ [authoringEnvKey]: JSON.stringify(authoringOrigin) }) },
      processEnv: { [authoringEnvKey]: JSON.stringify(authoringOrigin) }, logDebug: () => {}, logInfo: () => {}, logWarn: () => {},
    });
    if (!prepared.ok) throw new Error(prepared.errorMessage);
    expect(buildSpawnChildProcessEnv({ processEnv: { [authoringEnvKey]: JSON.stringify(authoringOrigin) },
      extraEnv: prepared.extraEnvForChild })).not.toHaveProperty(authoringEnvKey);

  });

  it('opens the stored original origin when a birth tag rejoins instead of replacing it with a new candidate', async () => {
    const stored = buildSessionMetadataEnvelopeCreateFields({ writePolicy: admitAccountWritePolicy({ mode: 'plain', accountScopedWriteV2At: null }), credentials, accountEncryptionMode: 'plain', storedContentMode: 'plain',
      metadata: { ...runnerMetadata, work: { authoringOriginV1: authoringOrigin } }, agentState: null });
    const candidate = { ...authoringOrigin, page: 'code' as const };
    const post = vi.spyOn(axios, 'post').mockResolvedValue({ status: 200, data: {
      created: false, organizationPlacement: { folderId: null, tagIds: [] },
      session: { id: 'rejoined-authoring', seq: 0, metadataLayoutVersion: stored.metadataLayoutVersion,
        metadata: stored.sharedMetadata.ciphertext, ownerMetadata: stored.ownerMetadata, metadataVersion: 1,
        encryptionMode: 'plain', dataEncryptionKey: null, agentState: null, agentStateVersion: 0 },
    } });
    const patch = vi.spyOn(axios, 'patch');
    const api = await ApiClient.create(credentials);
    const result = await api.getOrCreateSession({ tag: 'accepted-authoring-tag',
      metadata: { ...runnerMetadata, work: { authoringOriginV1: candidate } }, state: null });
    expect(result?.metadata.work?.authoringOriginV1).toEqual(authoringOrigin);
    expect(result?.sessionCreationOutcome?.disposition).toBe('rejoined');
    expect(post.mock.calls[0]?.[1]).toMatchObject({ ownerMetadata: { t: 'plain', v: { work: { authoringOriginV1: candidate } } } });
    expect(patch).not.toHaveBeenCalled();
  });
  beforeEach(() => {
    vi.stubEnv('HAPPIER_SERVER_URL', 'http://origin.example.test');
    reloadConfiguration();
    // Only HTTP is replaced. Encryption policy, metadata composition and all
    // create/spawn/startup logic remain the real production path.
    vi.stubGlobal('fetch', vi.fn(async (input: Parameters<typeof fetch>[0]) => {
      const url = String(input);
      if (url.endsWith('/v1/account/profile')) {
        return Response.json({ id: 'account-1' });
      }
      if (url.endsWith('/v1/features')) {
        return Response.json({ features: {}, capabilities: {
          accountStoredContentCompatibility: {
            v: 1, minimumProtocolVersion: 2,
            currentProtocolVersion: CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION,
            declarationTransport: 'http-header-and-socket-auth-v1',
          },
          encryption: { storagePolicy: 'plaintext_only', allowAccountOptOut: false, defaultAccountMode: 'plain' },
        } });
      }
      throw new Error(`Unexpected fetch ${url}`);
    }));
    vi.spyOn(axios, 'get').mockResolvedValue({ status: 200, data: {
      mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
      recipientEnvelopeReadiness: { status: 'unavailable', reason: 'plain_account' },
    } });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    reloadConfiguration();
  });

  it.each([
    origin,
    { originKind: 'session' as const, originSessionId: 'lead-1', workDepth: 0 },
    { originKind: 'discussion' as const, discussionParticipant: { discussionId: 'discussion-1', participantSlotId: 'slot-1' },
      discussionParticipantLaunch: { executionTarget: { serverId: 'home', machineId: 'machine-1' }, directory: { kind: 'path' as const, path: '/repo' },
        agentTarget: { kind: 'agent' as const, identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } }, workDepth: 7 },
  ])('preserves flat facts across daemon ingress and birth: %j', async (facts) => {
    const options = SpawnDaemonSessionRequestSchema.parse(pickDefinedSpawnSessionOptions(
      SpawnDaemonSessionRequestSchema.parse({ directory: '/repo', ...facts }),
    ));
    const post = vi.spyOn(axios, 'post').mockRejectedValue(new Error('observed-create-boundary'));
    const api = await ApiClient.create(credentials);
    await expect(commitDaemonLaunchSession({ api, credentials, directory: options.directory, options,
      accountSettings: {},
    })).rejects.toMatchObject({ code: 'outcome_unknown' });

    expect(post.mock.calls[0]?.[1]).toMatchObject(facts);
    expect(post.mock.calls[0]?.[1]).not.toHaveProperty('origin');
  });

  it('rejects inconsistent origin columns before daemon admission', () => {
    for (const invalid of [
      { originKind: 'none', originSessionId: 'lead-1' },
      { originKind: 'session', originRunId: 'run-1' },
      { originKind: 'run_step', originSessionId: 'lead-1' },
      { originKind: 'execution_run', originSessionId: 'lead-1', workDepth: -1 },
      { originKind: 'session', originSessionId: 'lead-1', workDepth: 1.5 },
      { origin: { kind: 'session', sessionId: 'lead-1' } },
    ]) {
      expect(SpawnDaemonSessionRequestSchema.safeParse({ directory: '/repo', ...invalid }).success).toBe(false);
    }
    expect(SpawnDaemonSessionRequestSchema.parse({ directory: '/repo' })).not.toHaveProperty('originKind');
  });

  it('requires fresh Discussion origin and disallows birth-time triggers', () => {
    const discussionParticipantLaunch = { executionTarget: { serverId: 'home', machineId: 'machine-1' },
      directory: { kind: 'path' as const, path: '/repo' },
      agentTarget: { kind: 'agent' as const, identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } };
    const request = { directory: '/repo', originKind: 'discussion',
      discussionParticipant: { discussionId: 'discussion', participantSlotId: 'slot' }, discussionParticipantLaunch };
    expect(SpawnDaemonSessionRequestSchema.safeParse(request).success).toBe(true);
    expect(SpawnDaemonSessionRequestSchema.safeParse({ ...request, initialTriggers: [] }).success).toBe(true);
    const initialTriggers = [{
      automationId: 'automation-initial', name: 'Prepare workspace', enabled: true,
      workflowDefinitionId: 'builtin:review-and-converge', assignments: [{ machineId: 'machine-1', enabled: true }],
      executionRecipe: { v: 2, templateVersion: 0, triggerEvidence: null,
        workflow: { t: 'plain', v: { workspace: { directory: '/repo' }, executionTarget: { kind: 'session' } } } },
      triggers: [{ triggerId: 'trigger-initial', trigger: { kind: 'sessionLifecycle', enabled: true,
        events: ['sessionStarted'], policy: { kind: 'firstMatch' } } }],
    }];
    expect(SpawnDaemonSessionRequestSchema.safeParse({ directory: '/repo', initialTriggers }).success).toBe(true);
    expect(SpawnDaemonSessionRequestSchema.safeParse({ ...request, initialTriggers }).success).toBe(false);
    const sessionCreationTag = deriveSessionCreationTagV1({ callerCreationNamespace: 'discussion', creationKey: 'slot' });
    const sessionCreationCorrespondence = SessionCreationCorrespondenceV1Schema.parse({ v: 1, sessionCreationTag,
      recipe: { execution: { machineId: 'machine-1', directory: discussionParticipantLaunch.directory },
        organization: { folderId: null, tagIds: [] }, agentTarget: discussionParticipantLaunch.agentTarget,
        discussionParticipant: request.discussionParticipant, modelSelection: null, profileId: null,
        requestedPermissionMode: null, agentModeId: null, configuration: null, connectedServices: null,
        capabilitySelection: null, transcriptStorage: null, terminal: null, agentSessionStartupInstructionsMarkerV1: null, checkout: null },
    });
    const correspondenceOnly = { directory: '/repo', sessionCreationTag, sessionCreationCorrespondence };
    expect(SpawnDaemonSessionRequestSchema.safeParse(correspondenceOnly).success).toBe(false);
    expect(SpawnDaemonSessionRequestSchema.safeParse({ ...request, ...correspondenceOnly }).success).toBe(true);
    expect(SpawnDaemonSessionRequestSchema.safeParse({ ...request, ...correspondenceOnly,
      discussionParticipant: { ...request.discussionParticipant, participantSlotId: 'different-slot' },
    }).success).toBe(false);
    for (const type of ['spawn-in-directory', 'resume-session'] as const) {
      expect(SpawnDaemonSessionRequestSchema.safeParse({ ...correspondenceOnly, existingSessionId: 'session-existing', type,
      }).success).toBe(true);
    }
    expect(SpawnDaemonSessionRequestSchema.safeParse({ ...correspondenceOnly, initialTriggers }).success).toBe(false);
  });

  it('does not inherit creation facts from profiles, hooks or the parent process', async () => {
    const prepared = await resolveSpawnChildEnvironment({
      options: { directory: '/repo' },
      profileEnvironmentVariables: { [originEnvKey]: JSON.stringify(origin) },
      daemonSpawnHooks: { augmentEnv: () => ({ [originEnvKey]: JSON.stringify(origin) }) },
      processEnv: { [originEnvKey]: JSON.stringify(origin) },
      logDebug: () => {}, logInfo: () => {}, logWarn: () => {},
    });
    if (!prepared.ok) throw new Error(prepared.errorMessage);
    expect(prepared.extraEnvForChild).not.toHaveProperty(originEnvKey);
    expect(buildSpawnChildProcessEnv({
      processEnv: { [originEnvKey]: JSON.stringify(origin) },
      extraEnv: prepared.extraEnvForChild,
      unsetEnvKeys: prepared.unsetEnvKeys,
    })).not.toHaveProperty(originEnvKey);
  });

  it('carries the same facts through the replay-seeded HTTP creator', async () => {
    const post = vi.spyOn(axios, 'post').mockRejectedValue(new Error('observed-create-boundary'));
    await expect(getOrCreateSessionByTag({
      credentials, tag: 'replay-origin-tag', metadata: {}, agentState: null, ...origin,
    })).rejects.toMatchObject({ code: 'outcome_unknown' });
    expect(post.mock.calls[0]?.[1]).toMatchObject(origin);
    expect(post.mock.calls[0]?.[1]).not.toHaveProperty('origin');
  });

  it('carries host facts from the canonical spawned-session creator to daemon admission', async () => {
    let admitted: unknown;
    await expect(createSpawnedSession({
      credentials, directory: '/repo', ...origin, authoringOrigin,
      directTransport: {
        spawn: async (request: unknown) => { admitted = request; throw new Error('observed-spawn-boundary'); },
        resolveSpawnSessionByNonce: async () => ({ status: 'not_found' }),
      },
    })).rejects.toThrow('observed-spawn-boundary');
    expect(SpawnDaemonSessionRequestSchema.parse(admitted)).toMatchObject({ ...origin, authoringOrigin });
  });

  it('commits the chosen lead and worker role with the Session', async () => {
    const manager = { sessionId: 'lead-1' };
    const options = SpawnDaemonSessionRequestSchema.parse({ directory: '/repo', manager, initialSessionRolesV1 });
    const post = vi.spyOn(axios, 'post').mockRejectedValue(new Error('observed-create-boundary'));
    const api = await ApiClient.create(credentials);
    await expect(commitDaemonLaunchSession({ api, credentials, directory: options.directory, options,
      accountSettings: {},
    })).rejects.toMatchObject({ code: 'outcome_unknown' });
    const input = post.mock.calls[0]?.[1] as { ownerMetadata: { t: 'plain'; v: unknown }; sharedMetadata: { ciphertext: string } };
    expect(input).toMatchObject({ manager, ownerMetadata: { t: 'plain', v: { work: { sessionRolesV1: initialSessionRolesV1 } } } });
    expect(JSON.parse(input.sharedMetadata.ciphertext)).not.toHaveProperty('work');
    expect(input).not.toHaveProperty('initialSessionRolesV1');
  });

  it('carries host roles through the canonical spawn creator but refuses them on an existing-session attach', async () => {
    const lead = buildSessionMetadataEnvelopeCreateFields({ writePolicy: admitAccountWritePolicy({ mode: 'plain', accountScopedWriteV2At: null }), credentials, accountEncryptionMode: 'plain',
      storedContentMode: 'plain', metadata: runnerMetadata, agentState: null });
    vi.mocked(axios.get).mockImplementation(async url => String(url).includes('/v2/sessions/lead-1')
      ? { status: 200, data: { session: { id: 'lead-1', seq: 0, createdAt: 1, updatedAt: 1, active: true, activeAt: 1,
        metadataLayoutVersion: lead.metadataLayoutVersion, metadata: lead.sharedMetadata.ciphertext,
        ownerMetadata: lead.ownerMetadata, metadataVersion: 1, encryptionMode: 'plain',
        agentState: null, agentStateVersion: 0, dataEncryptionKey: null, share: null } } }
      : { status: 200, data: { mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
        recipientEnvelopeReadiness: { status: 'unavailable', reason: 'plain_account' } } });
    let admitted: unknown;
    await expect(createSpawnedSession({
      credentials, directory: '/repo', initialSessionRolesV1,
      directTransport: {
        spawn: async (request) => { admitted = request; throw new Error('observed-spawn-boundary'); },
        resolveSpawnSessionByNonce: async () => ({ status: 'not_found' }),
      },
    })).rejects.toThrow('observed-spawn-boundary');
    expect(admitted).toMatchObject({ initialSessionRolesV1 });
    expect(SpawnDaemonSessionRequestSchema.safeParse({ directory: '/repo', existingSessionId: 'existing', initialSessionRolesV1 }).success).toBe(false);
    expect(SpawnDaemonSessionRequestSchema.safeParse({ directory: '/repo', initialSessionRolesV1: { ...initialSessionRolesV1, inventedAuthority: true } }).success).toBe(false);
  });

  it.each(['runner', 'replay'] as const)('creates a worker without lead Session context at the %s HTTP creator', async (creator) => {
    const currentness = { mode: 'plain', version: 1, signingKeyFingerprint: null,
      contentKeyFingerprint: null, updatedAt: 1,
      recipientEnvelopeReadiness: { status: 'unavailable', reason: 'plain_account' } };
    const post = vi.spyOn(axios, 'post').mockRejectedValue(new Error('observed-create-boundary'));
    const api = await ApiClient.create(credentials);
      vi.mocked(axios.get).mockResolvedValueOnce({ status: 200, data: currentness });
      const metadata = { ...runnerMetadata, work: { sessionRolesV1: initialSessionRolesV1 } };
      const create = creator === 'runner'
        ? api.getOrCreateSession({ tag: 'worker-create', metadata, state: null })
        : getOrCreateSessionByTag({ credentials, tag: 'worker-create', metadata, agentState: null });
      await expect(create).rejects.toMatchObject({ code: 'outcome_unknown' });
      const input = post.mock.calls.at(-1)?.[1];
      expect(input).toMatchObject({ ownerMetadata: { t: 'plain', v: { work: { sessionRolesV1: {
        roleId: 'builder', sessionRoles: initialSessionRolesV1.sessionRoles, notes: initialSessionRolesV1.notes,
      } } } } });
      expect(input).not.toHaveProperty('ownerMetadata.v.work.sessionRolesV1.memoryDocRef');
      expect(input).not.toHaveProperty('ownerMetadata.v.work.promptStack');
  });

  it('does not inherit role creation content from profile, hook or parent process', async () => {
    const prepared = await resolveSpawnChildEnvironment({
      options: { directory: '/repo' }, profileEnvironmentVariables: { [rolesEnvKey]: JSON.stringify(initialSessionRolesV1) },
      daemonSpawnHooks: { augmentEnv: () => ({ [rolesEnvKey]: JSON.stringify(initialSessionRolesV1) }) },
      processEnv: { [rolesEnvKey]: JSON.stringify(initialSessionRolesV1) },
      logDebug: () => {}, logInfo: () => {}, logWarn: () => {},
    });
    if (!prepared.ok) throw new Error(prepared.errorMessage);
    expect(buildSpawnChildProcessEnv({ processEnv: { [rolesEnvKey]: JSON.stringify(initialSessionRolesV1) },
      extraEnv: prepared.extraEnvForChild })).not.toHaveProperty(rolesEnvKey);
  });
});
