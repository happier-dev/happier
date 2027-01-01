import Fastify from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Credentials, StoredCredentials } from '@/persistence';
import { encodeBase64 } from '@/api/encryption';
import { encryptStoredSessionPayload } from '@/session/transport/encryption/sessionEncryptionContext';
import { createAccountEncryptionCurrentnessFixture, createAccountEncryptionCurrentnessRequestFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import { resolveServerHttpBaseUrl } from '@/session/transport/http/serverHttpBaseUrl';

const {
  readStoredCredentialsMock,
} = vi.hoisted(() => ({
  readStoredCredentialsMock: vi.fn(async (): Promise<StoredCredentials | null> => null),
}));

// Credential storage is an OS boundary; attach identity, HTTP parsing and crypto stay real.
vi.mock('@/persistence', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/persistence')>(),
  readStoredCredentials: readStoredCredentialsMock,
}));

import { mapExistingSessionAttachFailureToSpawnError, resolveSpawnBackendIdentity } from './resolveSpawnBackendIdentity';
import { configuration } from '@/configuration';
import { getResolvedContributionRegistry } from '@/plugins/projection/registry/builtIn/snapshot';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createCustomAcpAdmittedRuntimeFixture } from '@/plugins/testkit/customAcp';
import { AgentExecutionTargetV1Schema, CUSTOM_ACP_AGENT_CONTRIBUTION_IDENTITY_V1 } from '@happier-dev/protocol/agents/executionTargetV1';
import { resolveDaemonCatalogAgentIdFromBackendTarget, resolveDaemonCliSubcommandFromBackendTarget } from '../backendTargetRouting';
import { resolveBundledPluginIdForBackendTarget } from '../bundledBackendPluginMetadata';
import { BackendTargetRefV2Schema, buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { buildHappySessionControlArgs } from '../sessionSpawnArgs';
import { resolveSessionCreationAgentTarget } from '@/session/creation/resolveSessionCreationAgentTarget';
import { resolveTrackedSessionCatalogAgentId } from '../sessions/resolveTrackedSessionCatalogAgentId';
import { resolveExistingSessionAttachContext } from '../sessionEncryption/resolveExistingSessionAttachContext';
import { resolveRespawnSessionOptionsWithRuntimeSnapshot } from '../sessions/runtimeSnapshot/respawn';

let runtime: Awaited<ReturnType<typeof createCustomAcpAdmittedRuntimeFixture>>;
const app = Fastify();
let restoreHttp: (() => void) | undefined;
let session = createSessionRecordFixture({ id: 'session', encryptionMode: 'plain', metadata: '{}' });
let accountCurrentness = createAccountEncryptionCurrentnessFixture();
let acceptedToken: string | undefined;
let sessionStatus = 200;
beforeAll(async () => {
  app.get('/v2/sessions/:sessionId', async (request, reply) => {
    if (acceptedToken && request.headers.authorization !== `Bearer ${acceptedToken}`) return reply.code(401).send({ error: 'unauthorized' });
    if (sessionStatus !== 200) return reply.code(sessionStatus).send({ error: 'unavailable' });
    const { sessionId } = request.params as { sessionId: string };
    return { session: { ...session, id: sessionId } };
  });
  app.get('/v1/account/encryption/currentness', async () => accountCurrentness);
  await app.ready();
  restoreHttp = installAxiosFastifyAdapter({ app, origin: new URL(resolveServerHttpBaseUrl()).origin });
  // Codex and Antigravity are installed next to the active Custom ACP plugin.
  runtime = await createCustomAcpAdmittedRuntimeFixture({ happyHomeDir: configuration.happyHomeDir,
    controller: pluginReloadController, runtimeOptions: { contributes: getResolvedContributionRegistry() } });
});
afterAll(async () => {
  try { await runtime?.dispose(); } finally { restoreHttp?.(); await app.close(); }
});
beforeEach(() => {
  readStoredCredentialsMock.mockReset();
  readStoredCredentialsMock.mockResolvedValue(null);
  acceptedToken = undefined;
  sessionStatus = 200;
  accountCurrentness = createAccountEncryptionCurrentnessFixture();
  session = createSessionRecordFixture({ id: 'session', encryptionMode: 'plain', metadata: '{}' });
});

function setPlainMetadata(metadata: Readonly<Record<string, unknown>>) {
  session = createSessionRecordFixture({ id: 'session', encryptionMode: 'plain', metadata: JSON.stringify(metadata) });
}

function linkedMetadata(remoteSessionId: string, vendorSessionId = remoteSessionId) {
  return { directSessionV1: { v: 1, providerId: 'antigravity', machineId: 'machine-1', remoteSessionId,
    source: { kind: 'antigravityCliPrint', brainDir: '/tmp/antigravity-brain' } }, antigravitySessionId: vendorSessionId };
}

function createLegacyCredentials(token: string, seed: number): Credentials & { encryption: { type: 'legacy'; secret: Uint8Array } } {
  return {
    token,
    encryption: {
      type: 'legacy',
      secret: new Uint8Array(32).fill(seed),
    },
  };
}

/** A plain Account holds no client Account data-encryption material. */
function createPlainCredentials(token: string): StoredCredentials {
  return { token, encryption: null };
}

describe('resolveSpawnBackendIdentity credential precedence', () => {
  it('opens the current encrypted Skill selection on the replacement after a pending wake', async () => {
    const sessionId = 'sess-live';
    const credentials = createLegacyCredentials('live-token', 1);
    accountCurrentness = (await createAccountEncryptionCurrentnessRequestFixture(credentials)()).data;
    const metadata = { flavor: 'codex', codexSessionId: 'live-native-session' };
    const setEncryptedMetadata = (metadataVersion: number, payload: Record<string, unknown>) => {
      session = createSessionRecordFixture({ id: sessionId, encryptionMode: 'e2ee', metadataVersion,
        metadata: encryptStoredSessionPayload({ mode: 'e2ee',
          ctx: { encryptionKey: credentials.encryption.secret, encryptionVariant: 'legacy' }, payload }) });
    };
    setEncryptedMetadata(7, metadata);
    const context = await resolveExistingSessionAttachContext({ token: credentials.token, sessionId, credentials });
    if (!context.ok) throw new Error(`Expected pending-wake attach context: ${context.reason}`);
    const wakeOptions = { directory: '/repo', existingSessionId: sessionId,
      admittedPendingSessionAttach: { sessionId, context } };

    const skillSelectionV1 = { v: 1 as const, forceIncludeSkillIds: ['approved-skill'],
      forceExcludeSkillIds: [], excludeNativeSkillNames: [] };
    const current = { ...metadata, skillSelectionV1 };
    setEncryptedMetadata(8, current);
    const replacementOptions = await resolveRespawnSessionOptionsWithRuntimeSnapshot({
      sessionId, spawnOptions: wakeOptions, vendorResumeId: 'live-native-session',
      defaultOptions: wakeOptions, readPersistedSessionMetadata: async () => current,
    });
    const result = await resolveSpawnBackendIdentity({
      existingSessionId: sessionId, resume: replacementOptions.resume ?? '',
      agentTarget: replacementOptions.agentTarget, backendTarget: replacementOptions.backendTarget,
      credentials, admittedPendingSessionAttach: replacementOptions.admittedPendingSessionAttach,
    });

    expect(result).toMatchObject({ ok: true, effectiveResume: 'live-native-session',
      sessionAttachPayload: { snapshot: { metadataVersion: 8, metadata: { skillSelectionV1 } } } });
  });

  it('preserves a safe Session-detail diagnostic in the typed spawn failure', () => {
    expect(mapExistingSessionAttachFailureToSpawnError({
      ok: false,
      reason: 'fetchFailed',
      diagnostic: {
        errorClass: 'Error',
        errorCode: 'session_detail_invalid_response',
        httpStatus: null,
        stackFrames: [],
      },
    })).toMatchObject({
      type: 'error',
      errorCode: 'UNEXPECTED',
      errorDetail: {
        kind: 'launch_error',
        code: 'session_detail_invalid_response',
      },
    });
  });

  it('prefers caller-provided credentials over persisted credentials for existing-session attach context', async () => {
    const liveCredentials = createLegacyCredentials('live-token', 1);
    const stalePersistedCredentials = createLegacyCredentials('stale-token', 9);
    readStoredCredentialsMock.mockResolvedValueOnce(stalePersistedCredentials);
    acceptedToken = liveCredentials.token;
    accountCurrentness = (await createAccountEncryptionCurrentnessRequestFixture(liveCredentials)()).data;
    session = createSessionRecordFixture({ id: 'sess-live', encryptionMode: 'e2ee',
      metadata: encryptStoredSessionPayload({ mode: 'e2ee',
        ctx: { encryptionKey: liveCredentials.encryption.secret, encryptionVariant: 'legacy' },
        payload: { flavor: 'codex', codexSessionId: 'live-native-session' } }) });

    const result = await resolveSpawnBackendIdentity({
      existingSessionId: 'sess-live',
      resume: '',
      agentTarget: undefined,
      backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' },
      credentials: liveCredentials,
    });

    expect(result).toMatchObject({ ok: true, effectiveResume: 'live-native-session',
      sessionAttachPayload: { v: 2, encryptionMode: 'e2ee', encryptionVariant: 'legacy',
        encryptionKeyBase64: encodeBase64(liveCredentials.encryption.secret) } });
  });

  it('accepts canonical V2 backend targets directly on the spawn path', async () => {
    const liveCredentials = createPlainCredentials('live-token');
    const creationTarget = resolveSessionCreationAgentTarget(AgentExecutionTargetV1Schema.parse({
      kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' },
    }));
    const sessionModeDescriptor = getResolvedContributionRegistry().agentDefinitionsById.get('codex')
      ?.richDefinition?.definition.sessionModeDescriptor;
    expect(sessionModeDescriptor).toBeDefined();
    expect(creationTarget).toEqual({
      agentId: 'codex', nativeSandboxAvailable: true, sessionModeDescriptor,
      backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' },
    });

    const result = await resolveSpawnBackendIdentity({
      existingSessionId: 'sess-live-v2',
      resume: '',
      agentTarget: undefined,
      backendTarget: {
        kind: 'backend',
        backendId: 'codex',
        sourceKind: 'built_in',
      },
      credentials: liveCredentials,
    });

    expect(result).toMatchObject({
      ok: true,
      effectiveBackendTargetV2: {
        kind: 'backend',
        backendId: 'codex',
        sourceKind: 'built_in',
      },
      catalogAgentId: 'codex',
    });
  });

  it('falls back to persisted credentials only when caller credentials are null', async () => {
    const persistedCredentials: StoredCredentials = {
      token: 'persisted-token',
      encryption: null,
    };
    readStoredCredentialsMock.mockResolvedValueOnce(persistedCredentials);
    acceptedToken = persistedCredentials.token;
    setPlainMetadata({ flavor: 'codex', codexSessionId: 'persisted-native-session' });

    const result = await resolveSpawnBackendIdentity({
      existingSessionId: 'sess-persisted',
      resume: '',
      agentTarget: undefined,
      backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' },
      credentials: null,
    });

    expect(result).toMatchObject({ ok: true, effectiveResume: 'persisted-native-session',
      sessionAttachPayload: { v: 2, encryptionMode: 'plain' } });
  });

  it('requires canonical attach identity instead of reviving a local handoff overlay backend identity', async () => {
    const liveCredentials = createPlainCredentials('live-token');
    setPlainMetadata({ handoffSourceSessionId: 'sess-handoff-direct' });
    const result = await resolveSpawnBackendIdentity({
      existingSessionId: 'sess-handoff-source',
      resume: '',
      agentTarget: undefined,
      backendTarget: undefined,
      credentials: liveCredentials,
    });

    expect(result).toEqual({
      ok: false,
      error: {
        type: 'error',
        errorCode: 'INVALID_REQUEST',
        errorMessage: 'Unknown Agent or backend target',
      },
    });
  });

  it('rejects a resume whose canonical attach context has no backend target', async () => {
    const liveCredentials = createPlainCredentials('live-token');
    setPlainMetadata({});

    const result = await resolveSpawnBackendIdentity({
      existingSessionId: 'sess-handoff-source',
      resume: '',
      agentTarget: undefined,
      backendTarget: undefined,
      credentials: liveCredentials,
    });

    expect(result).toEqual({
      ok: false,
      error: {
        type: 'error',
        errorCode: 'INVALID_REQUEST',
        errorMessage: 'Unknown Agent or backend target',
      },
    });
  });

  it('does not infer an external Agent identity from retired handoff metadata', async () => {
    const liveCredentials = createPlainCredentials('live-token');
    setPlainMetadata({ path: '/tmp/external', nativeSessionId: 'acme-session-1' });

    const result = await resolveSpawnBackendIdentity({
      existingSessionId: 'sess-external',
      resume: '',
      agentTarget: undefined,
      backendTarget: undefined,
      credentials: liveCredentials,
    });

    expect(result).toEqual({
      ok: false,
      error: {
        type: 'error',
        errorCode: 'INVALID_REQUEST',
        errorMessage: 'Unknown Agent or backend target',
      },
    });
  });

  it('fails closed when an external Agent is unavailable rather than falling back to Claude', async () => {
    expect(resolveSessionCreationAgentTarget(AgentExecutionTargetV1Schema.parse({
      kind: 'agent', identity: { pluginId: 'com.acme.agent', localId: 'acme-agent' },
    }))).toBeNull();
    const result = await resolveSpawnBackendIdentity({
      existingSessionId: '',
      resume: '',
      agentTarget: undefined,
      backendTarget: { kind: 'backend', backendId: 'acme-agent', sourceKind: 'built_in' },
      credentials: createLegacyCredentials('live-token', 15),
    });

    expect(result).toEqual({
      ok: false,
      error: {
        type: 'error',
        errorCode: 'INVALID_REQUEST',
        errorMessage: 'Unknown backend target',
      },
    });
  });

  it('refuses an existing-session spawn when linked resume identity is unavailable', async () => {
    const liveCredentials = createPlainCredentials('live-token');
    setPlainMetadata(linkedMetadata('verified-linked-id', 'stale-vendor-id'));
    const result = await resolveSpawnBackendIdentity({
      existingSessionId: 'sess-linked-stale',
      resume: 'caller-supplied-stale-id',
      agentTarget: undefined,
      backendTarget: { kind: 'backend', backendId: 'antigravity', sourceKind: 'built_in' },
      credentials: liveCredentials,
    });

    expect(result).toMatchObject({
      ok: false,
      error: {
        type: 'error',
        errorCode: 'SPAWN_VALIDATION_FAILED',
      },
    });
  });

  it('uses the verified linked vendor resume id instead of a caller-supplied resume id', async () => {
    const liveCredentials = createPlainCredentials('live-token');
    setPlainMetadata(linkedMetadata('verified-linked-id'));

    const result = await resolveSpawnBackendIdentity({
      existingSessionId: 'sess-linked-current',
      resume: 'caller-supplied-stale-id',
      agentTarget: undefined,
      backendTarget: { kind: 'backend', backendId: 'antigravity', sourceKind: 'built_in' },
      credentials: liveCredentials,
    });

    expect(result).toMatchObject({
      ok: true,
      effectiveResume: 'verified-linked-id',
      effectiveBackendTargetV2: {
        kind: 'backend',
        backendId: 'antigravity',
        sourceKind: 'built_in',
      },
    });
  });

  it('preserves configured ACP backend targets as canonical V2 targets', async () => {
    const liveCredentials = createPlainCredentials('live-token');
    setPlainMetadata({ flavor: 'acp:review-bot' });

    const result = await resolveSpawnBackendIdentity({
      existingSessionId: 'sess-configured',
      resume: '',
      agentTarget: undefined,
      backendTarget: undefined,
      credentials: liveCredentials,
    });

    expect(result).toMatchObject({
      ok: true,
      effectiveBackendTargetV2: {
        kind: 'backend',
        backendId: 'custom-acp',
        sourceKind: 'built_in',
      },
      effectiveAgentTarget: { kind: 'agent',
        identity: { pluginId: 'happier.agent.custom-acp', localId: 'custom-acp' }, definitionId: 'review-bot' },
      catalogAgentId: 'custom-acp',
    });
  });

  it('preserves the qualified definition selection through real admission and launch catalog routing', async () => {
    expect(resolveSessionCreationAgentTarget({
      kind: 'agent', identity: CUSTOM_ACP_AGENT_CONTRIBUTION_IDENTITY_V1,
    })).toBeNull();
    const agentTarget = AgentExecutionTargetV1Schema.parse({
      kind: 'agent', identity: CUSTOM_ACP_AGENT_CONTRIBUTION_IDENTITY_V1, definitionId: 'review-bot',
    });
    const creationTarget = resolveSessionCreationAgentTarget(agentTarget);
    expect(creationTarget).not.toBeNull();
    if (!creationTarget) throw new Error('Expected authored Session/Bot selection');
    expect(buildBackendTargetKeyV2(BackendTargetRefV2Schema.parse(creationTarget.backendTarget)))
      .toBe(buildBackendTargetKeyV2(agentTarget));
    const result = await resolveSpawnBackendIdentity({
      existingSessionId: '', resume: '', agentTarget, backendTarget: creationTarget.backendTarget, credentials: null,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error('Expected qualified Custom ACP admission');
    expect(AgentExecutionTargetV1Schema.parse(result.effectiveAgentTarget)).toEqual(agentTarget);
    expect(BackendTargetRefV2Schema.parse(result.effectiveBackendTargetV2)).toMatchObject({
      backendId: 'custom-acp', configuredBackendId: agentTarget.definitionId, sourceKind: 'built_in',
    });
    expect(buildBackendTargetKeyV2(result.effectiveBackendTargetV2)).toBe(buildBackendTargetKeyV2(agentTarget));
    expect(result.catalogAgentId).toBe('custom-acp');
    expect(resolveDaemonCatalogAgentIdFromBackendTarget(result.effectiveBackendTargetV2)).toBe(result.catalogAgentId);
    expect(resolveDaemonCliSubcommandFromBackendTarget(result.effectiveBackendTargetV2)).toBe('custom-acp');
    expect(resolveBundledPluginIdForBackendTarget(result.effectiveBackendTargetV2)).toBe(agentTarget.identity.pluginId);
    expect(buildHappySessionControlArgs({ backendTarget: result.effectiveBackendTargetV2 })).toEqual([]);
    expect(resolveTrackedSessionCatalogAgentId({
      spawnOptions: { directory: '/tmp/custom-acp-admission', backendTarget: result.effectiveBackendTargetV2 },
    })).toBe(result.catalogAgentId);
  });

  it('canonicalizes configured ACP targets that still carry the legacy customAcp family marker', async () => {
    const liveCredentials = createLegacyCredentials('live-token', 8);

    const result = await resolveSpawnBackendIdentity({
      existingSessionId: '',
      resume: '',
      agentTarget: undefined,
      backendTarget: {
        kind: 'backend',
        backendId: 'customAcp',
        configuredBackendId: 'review-bot',
        sourceKind: 'configured',
      } as never,
      credentials: liveCredentials,
    });

    expect(result).toMatchObject({
      ok: true,
      effectiveBackendTargetV2: {
        kind: 'backend',
        backendId: 'custom-acp',
        sourceKind: 'built_in',
      },
      effectiveAgentTarget: { kind: 'agent',
        identity: { pluginId: 'happier.agent.custom-acp', localId: 'custom-acp' }, definitionId: 'review-bot' },
      catalogAgentId: 'custom-acp',
    });
  });

  it('fails closed when a fresh spawn explicitly provides customAcp as a built-in backend target', async () => {
    const liveCredentials = createLegacyCredentials('live-token', 6);

    const result = await resolveSpawnBackendIdentity({
      existingSessionId: '',
      resume: '',
      agentTarget: undefined,
      backendTarget: { kind: 'backend', backendId: 'customAcp', sourceKind: 'built_in' },
      credentials: liveCredentials,
    });

    expect(result).toEqual({
      ok: false,
      error: {
        type: 'error',
        errorCode: 'INVALID_REQUEST',
        errorMessage: 'Unknown Agent or backend target',
      },
    });
  });
});

describe('resolveSpawnBackendIdentity reopening a Session', () => {
  const claude = { kind: 'backend', backendId: 'claude', sourceKind: 'built_in' } as const;
  const reopen = async (input: Partial<Parameters<typeof resolveSpawnBackendIdentity>[0]>) => await resolveSpawnBackendIdentity({
    existingSessionId: 'sess-reopen', resume: '', agentTarget: undefined, backendTarget: claude,
    credentials: createPlainCredentials('live-token'), ...input,
  });

  it.each([null, { accessLevel: 'edit', canApprovePermissions: false }] as const)(
    'refuses a plain row for a Session known to be encrypted with sharing %s',
    async share => {
      setPlainMetadata({ path: '/tmp/source', flavor: 'claude' });
      session = { ...session, share };
      const resumeIntent = { resume: 'original-conversation', sessionEncryptionMode: 'e2ee' as const };
      await expect(reopen(resumeIntent)).resolves.toMatchObject({
        ok: false, error: { errorDetail: { code: 'account_mode_downgrade_unverified' } },
      });
    },
  );

  it('resumes a plaintext Session when the request predates Session mode', async () => {
    setPlainMetadata({ path: '/tmp/source', flavor: 'claude' });
    await expect(reopen({ resume: 'original-conversation' })).resolves.toMatchObject({
      ok: true, sessionAttachPayload: { encryptionMode: 'plain' },
    });
  });

  it.each(['e2ee', 'plain'] as const)('uses the admitted %s mode when replacing a runner', async (sessionEncryptionMode) => {
    setPlainMetadata({ path: '/tmp/source', flavor: 'claude' });
    const defaults = { directory: '/tmp/source', backendTarget: claude };
    const tracked = { ...defaults, sessionEncryptionMode };
    const replacement = await resolveRespawnSessionOptionsWithRuntimeSnapshot({
      sessionId: 'sess-reopen', spawnOptions: tracked, defaultOptions: defaults,
      vendorResumeId: 'original-conversation', readPersistedSessionMetadata: async () => null,
    });
    await expect(reopen(replacement)).resolves.toMatchObject(sessionEncryptionMode === 'e2ee'
      ? { ok: false, error: { errorDetail: { code: 'account_mode_downgrade_unverified' } } }
      : { ok: true, sessionAttachPayload: { encryptionMode: 'plain' } });
  });

  it.each([
    [404, 'INVALID_REQUEST', 'Existing session not found or access denied for resume.'],
    [500, 'UNEXPECTED', 'Failed to fetch existing session for resume.'],
  ] as const)('refuses to reopen a Session its Home answers with %s', async (status, errorCode, errorMessage) => {
    sessionStatus = status;
    await expect(reopen({})).resolves.toMatchObject({ ok: false, error: { type: 'error', errorCode, errorMessage } });
  });

  it.each([
    ['the Session names another conversation', { flavor: 'claude', path: '/tmp/source', claudeSessionId: 'stored-conversation' }],
    ['the Session names no Agent', { path: '/tmp/source' }],
  ] as const)('starts the conversation and Agent the request names when %s', async (_case, metadata) => {
    setPlainMetadata(metadata);
    await expect(reopen({ resume: 'requested-conversation' })).resolves.toMatchObject({
      ok: true, normalizedExistingSessionId: 'sess-reopen', effectiveResume: 'requested-conversation',
      effectiveBackendTargetV2: claude, catalogAgentId: 'claude',
    });
  });

  it.each([
    ['original-conversation', { path: '/tmp/source', flavor: 'claude' }],
    ['stored-conversation', { path: '/tmp/source', flavor: 'claude', claudeSessionId: 'stored-conversation' }],
  ] as const)('uses %s after reading Home for a replacement runner', async (effectiveResume, metadata) => {
    setPlainMetadata(metadata);
    const spawnOptions = { directory: '/tmp/source', backendTarget: claude };
    const replacement = await resolveRespawnSessionOptionsWithRuntimeSnapshot({
      sessionId: 'sess-reopen', spawnOptions, defaultOptions: spawnOptions, vendorResumeId: 'original-conversation',
      readPersistedSessionMetadata: async () => null,
    });
    await expect(reopen({ observedRespawnVendorResumeId: replacement.observedRespawnVendorResumeId })).resolves.toMatchObject({
      ok: true, normalizedExistingSessionId: 'sess-reopen', effectiveResume,
    });
  });

  it('does not pass the retiring Claude identity to the different Agent selected at attach', async () => {
    const spawnOptions = { directory: '/tmp/source', backendTarget: claude };
    const replacement = await resolveRespawnSessionOptionsWithRuntimeSnapshot({
      sessionId: 'sess-reopen', spawnOptions, defaultOptions: spawnOptions, vendorResumeId: 'claude-conversation',
      readPersistedSessionMetadata: async () => ({ path: '/tmp/source', flavor: 'claude' }),
    });
    setPlainMetadata({ path: '/tmp/source', flavor: 'codex' });
    await expect(reopen({
      backendTarget: replacement.backendTarget,
      observedRespawnVendorResumeId: replacement.observedRespawnVendorResumeId,
    })).resolves.toMatchObject({ ok: true, catalogAgentId: 'codex', effectiveResume: '' });
  });

  it('refuses a fresh start that names no Agent', async () => {
    await expect(reopen({ existingSessionId: '', backendTarget: undefined })).resolves.toMatchObject({
      ok: false, error: { errorCode: 'INVALID_REQUEST', errorMessage: 'Agent target is required for fresh session spawn.' },
    });
  });
});

describe('resolveSpawnBackendIdentity opaque Agent resume id', () => {
  /** The Agent minted these bytes; the daemon hands them straight back. */
  const OPAQUE_RESUME_ID = ' provider\nsession ';

  it('carries the exact resume bytes into the resolved backend identity', async () => {
    const result = await resolveSpawnBackendIdentity({
      existingSessionId: '',
      resume: OPAQUE_RESUME_ID,
      agentTarget: undefined,
      backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' },
      credentials: null,
    });

    expect(result).toMatchObject({ ok: true, effectiveResume: OPAQUE_RESUME_ID });
  });

  it('does not use resume bytes as a retired local metadata lookup key', async () => {
    const result = await resolveSpawnBackendIdentity({
      existingSessionId: 'sess-handoff',
      resume: OPAQUE_RESUME_ID,
      agentTarget: undefined,
      backendTarget: undefined,
      credentials: null,
    });

    expect(result).toMatchObject({ ok: false });
  });

  it('adopts an attached Session vendor resume id without renormalizing its bytes', async () => {
    readStoredCredentialsMock.mockResolvedValue({ token: 'plain-token', encryption: null });
    setPlainMetadata({ flavor: 'codex', codexSessionId: OPAQUE_RESUME_ID });

    const result = await resolveSpawnBackendIdentity({
      existingSessionId: 'sess-attached',
      resume: '',
      agentTarget: undefined,
      backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' },
      credentials: null,
    });

    expect(result).toMatchObject({ ok: true, effectiveResume: OPAQUE_RESUME_ID });
  });
});
