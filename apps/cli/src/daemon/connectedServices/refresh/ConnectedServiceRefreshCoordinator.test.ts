import { lstat, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { PassThrough, Writable } from 'node:stream';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AxiosError, AxiosHeaders } from 'axios';

import { sealAccountScopedBlobCiphertext } from '@happier-dev/protocol';
import { openConnectedServiceCredentialCiphertext } from '@happier-dev/protocol';
import { ConnectedServiceCredentialRecordV1Schema } from '@happier-dev/protocol';

import type { Credentials } from '@/persistence';
import type { ApiClient } from '@/api/api';
import { logger } from '@/ui/logger';
import { buildConnectedServiceCredentialRecord } from '@happier-dev/protocol';
import { writeClaudeCodeCredentialsFile } from '@/backends/claude/connectedServices/nativeAuth/claudeCodeCredentialFile';
import { resolveClaudeConnectedServiceStableConfigDir } from '@/backends/claude/connectedServices/resolveClaudeConnectedServiceStableAuthDir';
import {
  classifyConnectedServiceMaterializationDiagnosticForCredentialRefresh,
  ConnectedServiceRefreshCoordinator,
} from './ConnectedServiceRefreshCoordinator';
import { HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY } from '../connectedServiceChildEnvironment';
import { normalizeMaterializationKeyForPath } from '../materialize/normalizeMaterializationKeyForPath';
import { resolveConnectedServiceSelectionHomeDir, type ConnectedServiceHomeSelection } from '../homes/resolveConnectedServiceHomeDir';
import { buildDefaultConnectedServiceCredentialLifecycleDescriptor } from '../credentials/lifecycleTypes';
import { ConnectedServiceRuntimeRegistry } from '../runtimeRegistry/registry';
import { computeConnectedServiceAccessTokenFingerprint } from './credentialFreshness/tokenFingerprint';
import { ConnectedServiceQuotasCoordinator } from '../quotas/ConnectedServiceQuotasCoordinator';
import { createConnectedServiceSessionAuthSwitchCore } from '../runtimeAuth/connectedServiceSessionAuthSwitchCore';
import { prepareConnectedServiceAuthGroupCandidateForSwitch } from './prepareConnectedServiceAuthGroupCandidateForSwitch';
import { handleConnectedServiceRuntimeAuthFailureForSession } from '../runtimeAuth/handleConnectedServiceRuntimeAuthFailureForSession';
import { SPAWN_SESSION_ERROR_CODES } from '@happier-dev/protocol';
import { createDaemonControlApp } from '@/daemon/controlServer';
import { ConnectedServiceRuntimeAuthSwitchAttemptTracker } from '../runtimeAuth/ConnectedServiceRuntimeAuthSwitchAttemptTracker';

const { spawnSpy } = vi.hoisted(() => ({
  spawnSpy: vi.fn(),
}));

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  return {
    ...actual,
    spawn: spawnSpy,
  };
});

function resolveCodexHomeForMaterialization(
  activeServerDir: string,
  selection: ConnectedServiceHomeSelection = { kind: 'profile', profileId: 'work' },
): string {
  return join(resolveConnectedServiceSelectionHomeDir({
    activeServerDir, serviceId: 'openai-codex', agentId: 'codex', fallbackProfileId: 'work', selection,
  }), 'codex-home');
}

type ExternalCredentialUpdateInput = Parameters<
  ConnectedServiceRefreshCoordinator['handleExternalCredentialUpdate']
>[0];

function revisionedExternalCredentialUpdate<
  const ServiceId extends ExternalCredentialUpdateInput['serviceId'],
>(
  serviceId: ServiceId,
  profileId: string,
): ExternalCredentialUpdateInput & Readonly<{ serviceId: ServiceId }> {
  return {
    serviceId,
    profileId,
    credentialBoundary: {
      status: 'present',
      revisionSemantics: 'revisioned',
      credentialRevision: `csr_${'a'.repeat(22)}`,
    },
    executionAuthority: 'passive_projection',
  };
}

/** A scheduled check doesn't wait for its hand-out; these tests look at what the hand-out left behind. */
async function checkAndHandOut(coordinator: ConnectedServiceRefreshCoordinator): Promise<void> {
  await coordinator.tickOnce();
  const running = coordinator as unknown as Readonly<{
    inFlightRefreshes: ReadonlyMap<string, unknown>;
    scheduledHandOuts: ReadonlySet<string>;
  }>;
  await vi.waitFor(() => expect(running.inFlightRefreshes.size + running.scheduledHandOuts.size).toBe(0), { timeout: 5_000 });
}

describe('ConnectedServiceRefreshCoordinator', () => {
  beforeEach(() => {
    spawnSpy.mockImplementation((_command: string, args: readonly string[]) => {
      const child = new EventEmitter() as EventEmitter & {
        stdin: Writable;
        stdout: PassThrough;
        stderr: PassThrough;
        kill: ReturnType<typeof vi.fn>;
      };
      child.stdin = new Writable({ write(_chunk, _encoding, callback) { callback(); } });
      child.stdout = new PassThrough();
      child.stderr = new PassThrough();
      child.kill = vi.fn();
      queueMicrotask(() => {
        if (args[0] === 'find-generic-password') {
          child.stderr.write('not found');
          child.emit('close', 44);
          return;
        }
        child.emit('close', 0);
      });
      return child;
    });
  });

afterEach(() => {
    spawnSpy.mockReset();
  });

  it('keeps provider-specific materialization diagnostic codes out of the generic refresh coordinator', async () => {
    const source = await readFile(new URL('./ConnectedServiceRefreshCoordinator.ts', import.meta.url), 'utf8');

    expect(source).not.toContain('claude_subscription_');
    expect(source).not.toContain('resolveMissingClaude');
    expect(source).not.toContain('missing_claude_code_scope');
  });

  it('classifies materialization diagnostics without turning local runtime-home failures into provider 403', () => {
    expect(classifyConnectedServiceMaterializationDiagnosticForCredentialRefresh({
      code: 'claude_subscription_missing_claude_code_scope',
      providerId: 'claude',
      severity: 'blocking',
      serviceId: 'claude-subscription',
      reason: 'missing_required_scope',
      credentialRefreshFailure: {
        category: 'provider_403',
        providerStatus: 403,
        providerErrorCode: 'claude_subscription_missing_claude_code_scope',
      },
    })).toEqual({
      category: 'provider_403',
      providerStatus: 403,
      providerErrorCode: 'claude_subscription_missing_claude_code_scope',
    });

    expect(classifyConnectedServiceMaterializationDiagnosticForCredentialRefresh({
      code: 'claude_subscription_native_auth_materialization_failed',
      providerId: 'claude',
      severity: 'blocking',
      serviceId: 'claude-subscription',
      reason: 'credential_file_write_failed',
    })).toEqual({
      category: 'unknown',
      providerErrorCode: 'claude_subscription_native_auth_materialization_failed',
    });

    expect(classifyConnectedServiceMaterializationDiagnosticForCredentialRefresh({
      code: 'claude_subscription_native_auth_materialization_failed',
      providerId: 'claude',
      severity: 'blocking',
      serviceId: 'claude-subscription',
      reason: 'missing_access_token',
      credentialRefreshFailure: {
        category: 'missing_access_token',
        providerErrorCode: 'claude_subscription_native_auth_materialization_failed',
      },
    })).toEqual({
      category: 'missing_access_token',
      providerErrorCode: 'claude_subscription_native_auth_materialization_failed',
    });

    expect(classifyConnectedServiceMaterializationDiagnosticForCredentialRefresh({
      code: 'claude_subscription_native_auth_materialization_failed',
      providerId: 'claude',
      severity: 'blocking',
      serviceId: 'claude-subscription',
      reason: 'missing_refresh_token',
      credentialRefreshFailure: {
        category: 'missing_refresh_token',
        providerErrorCode: 'claude_subscription_native_auth_materialization_failed',
      },
    })).toEqual({
      category: 'missing_refresh_token',
      providerErrorCode: 'claude_subscription_native_auth_materialization_failed',
    });

    expect(classifyConnectedServiceMaterializationDiagnosticForCredentialRefresh({
      code: 'claude_subscription_native_auth_keychain_write_failed',
      providerId: 'claude',
      severity: 'blocking',
      serviceId: 'claude-subscription',
      reason: 'keychain_write_failed',
    })).toEqual({
      category: 'unknown',
      providerErrorCode: 'claude_subscription_native_auth_keychain_write_failed',
    });
  });

  it('refreshes an expiring openai-codex credential and re-materializes for active spawn targets', async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-refresh-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-server-refresh-'));

    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    if (credentials.encryption.type !== 'legacy') throw new Error('fixture');
    const legacySecret = credentials.encryption.secret;

    const now = 1_000_000;
    const record = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'openai-codex',
      profileId: 'work',
      kind: 'oauth',
      expiresAt: now + 30_000,
      oauth: {
        accessToken: 'old-access',
        refreshToken: 'old-refresh',
        idToken: null,
        scope: null,
        tokenType: null,
        providerAccountId: 'acct',
        providerEmail: null,
      },
    });

    let sealedCiphertext = sealAccountScopedBlobCiphertext({
      kind: 'connected_service_credential',
      material: { type: 'legacy', secret: legacySecret },
      payload: record,
      randomBytes: (length) => randomBytes(length),
    });

	    const api = {
	      getConnectedServiceCredentialSealed: vi.fn(async () => ({
	        sealed: { format: 'account_scoped_v1', ciphertext: sealedCiphertext },
	        metadata: { kind: 'oauth', providerEmail: null, providerAccountId: 'acct', expiresAt: now + 30_000 },
	      })),
	      acquireConnectedServiceRefreshLease: vi.fn(async () => ({ acquired: true, leaseUntil: now + 60_000 })),
	      registerConnectedServiceCredentialSealed: vi.fn(async (params: { sealed: { ciphertext: string } }) => {
	        sealedCiphertext = params.sealed.ciphertext;
	      }),
	      updateConnectedServiceCredentialHealth: vi.fn(async () => {}),
	    } as unknown as ApiClient;
    completeCredentialAuthorityBoundaryFixture(api);

	    const fetchMock = vi.fn(async () => ({
	      ok: true,
	      json: async () => ({
	        access_token: 'new-access',
	        refresh_token: 'new-refresh',
	        id_token: 'new-id',
	        expires_in: 3600,
	      }),
	    }));
	    vi.stubGlobal('fetch', fetchMock as unknown as typeof fetch);

    const coordinator = new ConnectedServiceRefreshCoordinator({
      api,
      credentials,
      machineIdProvider: () => 'machine-1',
      ownerIdProvider: () => 'machine-1:daemon-a',
      activeServerDir,
      baseDir,
      refreshWindowMs: 60_000,
      refreshLeaseMs: 30_000,
      now: () => now,
      logRefreshDiagnostic: vi.fn(),
    });

    coordinator.registerSpawnTarget({
      pid: 123,
      agentId: 'codex',
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: { 'openai-codex': { source: 'connected', profileId: 'work' } },
      },
      materializationKey: 'session-1',
    });

    await checkAndHandOut(coordinator);

    expect(api.acquireConnectedServiceRefreshLease).toHaveBeenCalledTimes(1);
    expect(api.registerConnectedServiceCredentialSealed).toHaveBeenCalledTimes(1);

    const codexHome = resolveCodexHomeForMaterialization(activeServerDir);
    const auth = JSON.parse(await readFile(join(codexHome, 'auth.json'), 'utf8'));
    expect(auth.access_token).toBe('new-access');
    expect(api.updateConnectedServiceCredentialHealth).toHaveBeenCalledWith({
      serviceId: 'openai-codex',
      profileId: 'work',
      expectedCredentialRevision: expect.any(String),
      health: {
        v: 1,
        status: 'connected',
        reconnectRequired: false,
        lastRefreshAttemptAt: now,
        lastRefreshSuccessAt: now,
      },
    });
  });

  it('refreshes plaintext credentials through the plaintext credential endpoint', async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-refresh-plain-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-server-refresh-plain-'));

    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;

    const now = 1_000_000;
    let storedRecord = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'openai-codex',
      profileId: 'work',
      kind: 'oauth',
      expiresAt: now + 30_000,
      oauth: {
        accessToken: 'old-access',
        refreshToken: 'old-refresh',
        idToken: null,
        scope: null,
        tokenType: null,
        providerAccountId: 'acct',
        providerEmail: null,
      },
    });
    let credentialRevision = 'csr_abcdefghijklmnopqrstuv';
    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
      getConnectedServiceCredentialPlain: vi.fn(async () => ({ credentialRevision, content: { t: 'plain' as const, v: storedRecord } })),
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
      acquireConnectedServiceRefreshLease: vi.fn(async () => ({ acquired: true, leaseUntil: now + 60_000, ownerId: 'machine-scope-preserve', credentialRevision: 'csr_abcdefghijklmnopqrstuv' })),
      registerConnectedServiceCredentialPlain: vi.fn(async (params: { content: { v: typeof storedRecord } }) => {
        storedRecord = params.content.v;
        credentialRevision = 'csr_1234567890123456789012';
        return { success: true as const, credentialRevision };
      }),
      registerConnectedServiceCredentialSealed: vi.fn(async () => {}),
    } as unknown as ApiClient;
    completeCredentialAuthorityBoundaryFixture(api);

    const fetchMock = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        access_token: 'new-access',
        refresh_token: 'new-refresh',
        id_token: 'new-id',
        expires_in: 3600,
      }),
    }));
    vi.stubGlobal('fetch', fetchMock as unknown as typeof fetch);

    const coordinator = new ConnectedServiceRefreshCoordinator({
      api,
      credentials,
      machineIdProvider: () => 'machine-plain',
      activeServerDir,
      baseDir,
      refreshWindowMs: 60_000,
      refreshLeaseMs: 30_000,
      now: () => now,
    });

    coordinator.registerSpawnTarget({
      pid: 456,
      agentId: 'codex',
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: { 'openai-codex': { source: 'connected', profileId: 'work' } },
      },
      materializationKey: 'session-plain',
    });

    await checkAndHandOut(coordinator);

    const typedApi = api as unknown as {
      getConnectedServiceCredentialPlain: ReturnType<typeof vi.fn>;
      getConnectedServiceCredentialSealed: ReturnType<typeof vi.fn>;
      registerConnectedServiceCredentialPlain: ReturnType<typeof vi.fn>;
      registerConnectedServiceCredentialSealed: ReturnType<typeof vi.fn>;
    };
    expect(typedApi.getConnectedServiceCredentialPlain).toHaveBeenCalled();
    expect(typedApi.getConnectedServiceCredentialSealed).not.toHaveBeenCalled();
    expect(typedApi.registerConnectedServiceCredentialPlain).toHaveBeenCalledTimes(1);
    expect(typedApi.registerConnectedServiceCredentialSealed).not.toHaveBeenCalled();
    expect(storedRecord.oauth?.accessToken).toBe('new-access');

    const codexHome = resolveCodexHomeForMaterialization(activeServerDir);
    const auth = JSON.parse(await readFile(join(codexHome, 'auth.json'), 'utf8'));
    expect(auth.access_token).toBe('new-access');
  });

  it('fails closed before lease or provider I/O when a legacy-unfenced credential needs refresh', async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-refresh-legacy-unfenced-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-server-refresh-legacy-unfenced-'));
    const now = 1_000_000;
    const record = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'openai-codex',
      profileId: 'work',
      kind: 'oauth',
      expiresAt: now - 1,
      oauth: {
        accessToken: 'legacy-access',
        refreshToken: 'legacy-refresh',
        idToken: null,
        scope: null,
        tokenType: null,
        providerAccountId: 'acct',
        providerEmail: null,
      },
    });
    const acquireConnectedServiceRefreshLease = vi.fn();
    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
      getConnectedServiceCredentialPlain: vi.fn(async () => ({
        revisionSemantics: 'legacy_unfenced' as const,
        credentialRevision: null,
        content: { t: 'plain' as const, v: record },
      })),
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
      acquireConnectedServiceRefreshLease,
    } as unknown as ApiClient;
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock as unknown as typeof fetch);

    const coordinator = new ConnectedServiceRefreshCoordinator({
      api,
      credentials: {
        token: 'happy-token',
        encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
      },
      machineIdProvider: () => 'machine-legacy-unfenced',
      activeServerDir,
      baseDir,
      refreshWindowMs: 60_000,
      refreshLeaseMs: 30_000,
      now: () => now,
    });

    await expect(coordinator.refreshConnectedServiceCredentialForSpawnPreflight({
      serviceId: 'openai-codex',
      profileId: 'work',
      force: true,
    })).resolves.toMatchObject({
      status: 'lease_not_acquired',
      credential: null,
      diagnostic: { status: 'lease_not_acquired' },
    });
    expect(acquireConnectedServiceRefreshLease).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('falls back to plaintext credentials when the account-mode probe errors', async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-refresh-plain-fallback-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-server-refresh-plain-fallback-'));

    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;

    const now = 1_000_000;
    let storedRecord = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'openai-codex',
      profileId: 'work',
      kind: 'oauth',
      expiresAt: now + 30_000,
      oauth: {
        accessToken: 'old-access',
        refreshToken: 'old-refresh',
        idToken: null,
        scope: null,
        tokenType: null,
        providerAccountId: 'acct',
        providerEmail: null,
      },
    });

    const api = {
      getAccountEncryptionMode: vi.fn(async () => {
        throw new Error('mode probe failed');
      }),
      getConnectedServiceCredentialPlain: vi.fn(async () => ({ content: { t: 'plain' as const, v: storedRecord } })),
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
      acquireConnectedServiceRefreshLease: vi.fn(async () => ({ acquired: true, leaseUntil: now + 60_000 })),
      registerConnectedServiceCredentialPlain: vi.fn(async (params: { content: { v: typeof storedRecord } }) => {
        storedRecord = params.content.v;
      }),
      registerConnectedServiceCredentialSealed: vi.fn(async () => {}),
    } as unknown as ApiClient;
    completeCredentialAuthorityBoundaryFixture(api);

    const fetchMock = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        access_token: 'new-access',
        refresh_token: 'new-refresh',
        id_token: 'new-id',
        expires_in: 3600,
      }),
    }));
    vi.stubGlobal('fetch', fetchMock as unknown as typeof fetch);

    const coordinator = new ConnectedServiceRefreshCoordinator({
      api,
      credentials,
      machineIdProvider: () => 'machine-plain-fallback',
      activeServerDir,
      baseDir,
      refreshWindowMs: 60_000,
      refreshLeaseMs: 30_000,
      now: () => now,
    });

    coordinator.registerSpawnTarget({
      pid: 456,
      agentId: 'codex',
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: { 'openai-codex': { source: 'connected', profileId: 'work' } },
      },
      materializationKey: 'session-plain-fallback',
    });

    await checkAndHandOut(coordinator);

    const typedApi = api as unknown as {
      getConnectedServiceCredentialPlain: ReturnType<typeof vi.fn>;
      getConnectedServiceCredentialSealed: ReturnType<typeof vi.fn>;
      registerConnectedServiceCredentialPlain: ReturnType<typeof vi.fn>;
      registerConnectedServiceCredentialSealed: ReturnType<typeof vi.fn>;
    };
    expect(typedApi.getConnectedServiceCredentialPlain).toHaveBeenCalled();
    expect(typedApi.getConnectedServiceCredentialSealed).not.toHaveBeenCalled();
    expect(typedApi.registerConnectedServiceCredentialPlain).toHaveBeenCalledTimes(1);
    expect(typedApi.registerConnectedServiceCredentialSealed).not.toHaveBeenCalled();
    expect(storedRecord.oauth?.accessToken).toBe('new-access');

    const codexHome = resolveCodexHomeForMaterialization(activeServerDir);
    const auth = JSON.parse(await readFile(join(codexHome, 'auth.json'), 'utf8'));
    expect(auth.access_token).toBe('new-access');
  });

  it('falls back to sealed credentials when the account-mode probe errors and plaintext read fails', async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-refresh-sealed-fallback-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-server-refresh-sealed-fallback-'));

    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    if (credentials.encryption.type !== 'legacy') throw new Error('fixture');
    const legacySecret = credentials.encryption.secret;

    const now = 1_000_000;
    let storedRecord = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'openai-codex',
      profileId: 'work',
      kind: 'oauth',
      expiresAt: now + 30_000,
      oauth: {
        accessToken: 'old-access',
        refreshToken: 'old-refresh',
        idToken: null,
        scope: null,
        tokenType: null,
        providerAccountId: 'acct',
        providerEmail: null,
      },
    });

    let sealedCiphertext = sealAccountScopedBlobCiphertext({
      kind: 'connected_service_credential',
      material: { type: 'legacy', secret: legacySecret },
      payload: storedRecord,
      randomBytes: (length) => randomBytes(length),
    });

    const api = {
      getAccountEncryptionMode: vi.fn(async () => {
        throw new Error('mode probe failed');
      }),
      getConnectedServiceCredentialPlain: vi.fn(async () => {
        throw new Error('plain read failed');
      }),
      getConnectedServiceCredentialSealed: vi.fn(async () => ({
        sealed: { format: 'account_scoped_v1' as const, ciphertext: sealedCiphertext },
        metadata: { kind: 'oauth', providerEmail: null, providerAccountId: 'acct', expiresAt: now + 30_000 },
      })),
      acquireConnectedServiceRefreshLease: vi.fn(async () => ({ acquired: true, leaseUntil: now + 60_000 })),
      registerConnectedServiceCredentialPlain: vi.fn(async () => {}),
      registerConnectedServiceCredentialSealed: vi.fn(async (params: { sealed: { ciphertext: string } }) => {
        sealedCiphertext = params.sealed.ciphertext;
        const opened = openConnectedServiceCredentialCiphertext({
          material: { type: 'legacy', secret: legacySecret },
          ciphertext: params.sealed.ciphertext,
        });
        if (!opened?.value) throw new Error('expected opened record');
        storedRecord = ConnectedServiceCredentialRecordV1Schema.parse(opened.value);
      }),
    } as unknown as ApiClient;
    completeCredentialAuthorityBoundaryFixture(api);

    const fetchMock = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        access_token: 'new-access',
        refresh_token: 'new-refresh',
        id_token: 'new-id',
        expires_in: 3600,
      }),
    }));
    vi.stubGlobal('fetch', fetchMock as unknown as typeof fetch);

    const coordinator = new ConnectedServiceRefreshCoordinator({
      api,
      credentials,
      machineIdProvider: () => 'machine-sealed-fallback',
      activeServerDir,
      baseDir,
      refreshWindowMs: 60_000,
      refreshLeaseMs: 30_000,
      now: () => now,
    });

    coordinator.registerSpawnTarget({
      pid: 456,
      agentId: 'codex',
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: { 'openai-codex': { source: 'connected', profileId: 'work' } },
      },
      materializationKey: 'session-sealed-fallback',
    });

    await checkAndHandOut(coordinator);

    const typedApi = api as unknown as {
      getConnectedServiceCredentialPlain: ReturnType<typeof vi.fn>;
      getConnectedServiceCredentialSealed: ReturnType<typeof vi.fn>;
      registerConnectedServiceCredentialPlain: ReturnType<typeof vi.fn>;
      registerConnectedServiceCredentialSealed: ReturnType<typeof vi.fn>;
    };
    expect(typedApi.getConnectedServiceCredentialPlain).toHaveBeenCalled();
    expect(typedApi.getConnectedServiceCredentialSealed).toHaveBeenCalled();
    expect(typedApi.registerConnectedServiceCredentialPlain).not.toHaveBeenCalled();
    expect(typedApi.registerConnectedServiceCredentialSealed).toHaveBeenCalledTimes(1);
    expect(storedRecord.oauth?.accessToken).toBe('new-access');

    const codexHome = resolveCodexHomeForMaterialization(activeServerDir);
    const auth = JSON.parse(await readFile(join(codexHome, 'auth.json'), 'utf8'));
    expect(auth.access_token).toBe('new-access');
  });

  it('uses active account settings when refresh re-materializes Codex auth', async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-refresh-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-server-refresh-'));
    const sourceCodexHome = await mkdtemp(join(tmpdir(), 'happier-source-codex-home-refresh-'));
    await writeFile(join(sourceCodexHome, 'config.toml'), 'model = "gpt-5.2-codex"\n');

    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    if (credentials.encryption.type !== 'legacy') throw new Error('fixture');

    const now = 1_000_000;
    const record = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'openai-codex',
      profileId: 'work',
      kind: 'oauth',
      expiresAt: now + 30_000,
      oauth: {
        accessToken: 'old-access',
        refreshToken: 'old-refresh',
        idToken: null,
        scope: null,
        tokenType: null,
        providerAccountId: 'acct',
        providerEmail: null,
      },
    });

    let sealedCiphertext = sealAccountScopedBlobCiphertext({
      kind: 'connected_service_credential',
      material: { type: 'legacy', secret: credentials.encryption.secret },
      payload: record,
      randomBytes: (length) => randomBytes(length),
    });

    const api = {
      getConnectedServiceCredentialSealed: vi.fn(async () => ({
        sealed: { format: 'account_scoped_v1', ciphertext: sealedCiphertext },
        metadata: { kind: 'oauth', providerEmail: null, providerAccountId: 'acct', expiresAt: now + 30_000 },
      })),
      acquireConnectedServiceRefreshLease: vi.fn(async () => ({ acquired: true, leaseUntil: now + 60_000 })),
      registerConnectedServiceCredentialSealed: vi.fn(async (params: { sealed: { ciphertext: string } }) => {
        sealedCiphertext = params.sealed.ciphertext;
      }),
      // Canonical group state matches the target's snapshot (active 'backup' at generation 7).
      getConnectedServiceAuthGroup: vi.fn(async () => ({
        serviceId: 'openai-codex',
        groupId: 'main',
        activeProfileId: 'backup',
        generation: 7,
      })),
    } as unknown as ApiClient;
    completeCredentialAuthorityBoundaryFixture(api);

    const fetchMock = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        access_token: 'new-access',
        refresh_token: 'new-refresh',
        id_token: 'new-id',
        expires_in: 3600,
      }),
    }));
    vi.stubGlobal('fetch', fetchMock as unknown as typeof fetch);

    const previousCodexHome = process.env.CODEX_HOME;
    process.env.CODEX_HOME = sourceCodexHome;
    try {
      const coordinatorParams = {
        api,
        credentials,
        machineIdProvider: () => 'machine-1',
        activeServerDir,
        baseDir,
        refreshWindowMs: 60_000,
        refreshLeaseMs: 30_000,
        now: () => now,
        accountSettingsProvider: () => ({
          connectedServicesProviderStateSharingSettingsV1: {
            v: 1,
            defaults: {
              configMode: 'isolated',
              stateMode: 'isolated',
            },
            byAgentId: {},
            acknowledgedRisksByAgentId: {},
          },
        }),
        processEnv: process.env,
      };
      const coordinator = new ConnectedServiceRefreshCoordinator(coordinatorParams);

      coordinator.registerSpawnTarget({
        pid: 123,
        agentId: 'codex',
        connectedServicesBindingsRaw: {
          v: 1,
          bindingsByServiceId: { 'openai-codex': { source: 'connected', profileId: 'work' } },
        },
        materializationKey: 'session-1',
      });

      await checkAndHandOut(coordinator);

      const codexHome = resolveCodexHomeForMaterialization(activeServerDir);
      const auth = JSON.parse(await readFile(join(codexHome, 'auth.json'), 'utf8'));
      expect(auth.access_token).toBe('new-access');
      await expect(lstat(join(codexHome, 'config.toml'))).rejects.toThrow();
    } finally {
      if (previousCodexHome === undefined) {
        delete process.env.CODEX_HOME;
      } else {
        process.env.CODEX_HOME = previousCodexHome;
      }
    }
  });

  it('invokes onAuthUpdated callback with affected targets after refresh', async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-refresh-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-server-refresh-'));

    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    if (credentials.encryption.type !== 'legacy') throw new Error('fixture');

    const now = 1_000_000;
    const record = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'openai-codex',
      profileId: 'work',
      kind: 'oauth',
      expiresAt: now + 30_000,
      oauth: {
        accessToken: 'old-access',
        refreshToken: 'old-refresh',
        idToken: null,
        scope: null,
        tokenType: null,
        providerAccountId: 'acct',
        providerEmail: null,
      },
    });

    let sealedCiphertext = sealAccountScopedBlobCiphertext({
      kind: 'connected_service_credential',
      material: { type: 'legacy', secret: credentials.encryption.secret },
      payload: record,
      randomBytes: (length) => randomBytes(length),
    });

	    const api = {
	      getConnectedServiceCredentialSealed: vi.fn(async () => ({
	        sealed: { format: 'account_scoped_v1', ciphertext: sealedCiphertext },
	        metadata: { kind: 'oauth', providerEmail: null, providerAccountId: 'acct', expiresAt: now + 30_000 },
	      })),
	      acquireConnectedServiceRefreshLease: vi.fn(async () => ({ acquired: true, leaseUntil: now + 60_000 })),
	      registerConnectedServiceCredentialSealed: vi.fn(async (params: { sealed: { ciphertext: string } }) => {
	        sealedCiphertext = params.sealed.ciphertext;
	      }),
	    } as unknown as ApiClient;
    completeCredentialAuthorityBoundaryFixture(api);

	    const fetchMock = vi.fn(async () => ({
	      ok: true,
	      json: async () => ({
	        access_token: 'new-access',
	        refresh_token: 'new-refresh',
	        id_token: 'new-id',
	        expires_in: 3600,
	      }),
	    }));
	    vi.stubGlobal('fetch', fetchMock as unknown as typeof fetch);

    const onAuthUpdated = vi.fn();
    const coordinator = new ConnectedServiceRefreshCoordinator({
      api,
      credentials,
      machineIdProvider: () => 'machine-1',
      ownerIdProvider: () => 'machine-1:daemon-a',
      activeServerDir,
      baseDir,
      refreshWindowMs: 60_000,
      refreshLeaseMs: 30_000,
      now: () => now,
      onAuthUpdated,
    });

    coordinator.registerSpawnTarget({
      pid: 123,
      agentId: 'pi',
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: { 'openai-codex': { source: 'connected', profileId: 'work' } },
      },
      materializationKey: 'session-1',
    });

    await checkAndHandOut(coordinator);

    expect(onAuthUpdated).toHaveBeenCalledWith(expect.objectContaining({
      binding: { serviceId: 'openai-codex', profileId: 'work' },
      affectedTargets: [expect.objectContaining({ pid: 123, agentId: 'pi' })],
    }));
  });

  it.each(['direct-only', 'pool-unavailable', 'pool-missing', 'pool-unselected', 'unrelated-pool-missing', 'recipient-reregistered'] as const)(
    'rematerializes available targets on credential replacement (%s)', async (groupState) => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-external-update-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-server-external-update-'));

    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    if (credentials.encryption.type !== 'legacy') throw new Error('fixture');

    const now = 1_000_000;
    const update = revisionedExternalCredentialUpdate('openai-codex', 'work');
    const applicationFailure = new Error('Second Session runtime unavailable');
    const record = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'openai-codex',
      profileId: 'work',
      kind: 'oauth',
      expiresAt: now + 3_600_000,
      oauth: {
        accessToken: 'reconnected-access',
        refreshToken: 'reconnected-refresh',
        idToken: null,
        scope: null,
        tokenType: null,
        providerAccountId: 'acct',
        providerEmail: 'user@example.com',
      },
    });

    const sealedCiphertext = sealAccountScopedBlobCiphertext({
      kind: 'connected_service_credential',
      material: { type: 'legacy', secret: credentials.encryption.secret },
      payload: record,
      randomBytes: (length) => randomBytes(length),
    });
    const api = {
      getConnectedServiceAuthGroup: vi.fn(async () => {
        if (groupState === 'pool-unavailable') throw new Error('Pool read unavailable');
        return groupState === 'pool-unselected' ? { activeProfileId: null, generation: 1 } : null;
      }),
      getConnectedServiceCredentialSealed: vi.fn(async () => ({
        credentialRevision: `csr_${'a'.repeat(22)}`,
        sealed: { format: 'account_scoped_v1' as const, ciphertext: sealedCiphertext },
        metadata: {
          kind: 'oauth',
          providerEmail: 'user@example.com',
          providerAccountId: 'acct',
          expiresAt: now + 3_600_000,
        },
      })),
    } as unknown as ApiClient;
    completeCredentialAuthorityBoundaryFixture(api);

    const runtimeRegistry = new ConnectedServiceRuntimeRegistry();
    const previousRevision = `csr_${'b'.repeat(22)}`;
    type OnAuthUpdated = NonNullable<ConstructorParameters<typeof ConnectedServiceRefreshCoordinator>[0]['onAuthUpdated']>;
    const onAuthUpdated = vi.fn<OnAuthUpdated>(({ affectedTargets }) => {
      if (groupState === 'recipient-reregistered') {
        // A live apply can publish a replacement registration before handing back its report.
        runtimeRegistry.registerTarget({ pid: 123, sessionDirectory: '/new-workspace' });
        return {
          appliedRuntimeIdentityKeys: new Set(affectedTargets.map(target => target.runtimeIdentityKey)),
          applicationFailure: { cause: applicationFailure },
        };
      }
      const partialApplication = affectedTargets.some((target) => target.pid === 123)
        && affectedTargets.some((target) => target.pid === 125);
      return {
        appliedRuntimeIdentityKeys: new Set(affectedTargets
          .filter((target) => !partialApplication || target.pid !== 125)
          .map((target) => target.runtimeIdentityKey)),
        ...(partialApplication ? { applicationFailure: { cause: applicationFailure } } : {}),
      };
    });
    const coordinator = new ConnectedServiceRefreshCoordinator({
      api,
      credentials,
      machineIdProvider: () => 'machine-1',
      activeServerDir,
      baseDir,
      runtimeRegistry,
      refreshWindowMs: 60_000,
      refreshLeaseMs: 30_000,
      now: () => now,
      onAuthUpdated,
    });

    const registerDirectTarget = (pid: number) => coordinator.registerSpawnTarget({
      pid,
      agentId: 'codex',
      sessionId: `session-openai-${pid}`,
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: { 'openai-codex': { source: 'connected', profileId: 'work' } },
      },
      connectedServiceSelectionsEnv: {
        [HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY]: JSON.stringify([{
          kind: 'profile', serviceId: 'openai-codex', profileId: 'work', credentialRevision: previousRevision,
        }]),
      },
      materializationKey: `session-openai-${pid}`,
    });
    registerDirectTarget(123);
    if (groupState === 'pool-unavailable') registerDirectTarget(125);

    if (groupState === 'unrelated-pool-missing') {
      coordinator.registerSpawnTarget({
        pid: 124,
        agentId: 'opencode',
        sessionId: 'session-mixed',
        connectedServicesBindingsRaw: {
          v: 1,
          bindingsByServiceId: {
            'openai-codex': { source: 'connected', profileId: 'work' },
            'claude-subscription': { source: 'connected', selection: 'group', groupId: 'claude-pool', profileId: 'work' },
          },
        },
        connectedServiceSelectionsEnv: {
          [HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY]: JSON.stringify([{
            kind: 'profile',
            serviceId: 'openai-codex',
            profileId: 'work',
            credentialRevision: `csr_${'b'.repeat(22)}`,
          }, {
            kind: 'group',
            serviceId: 'claude-subscription',
            groupId: 'claude-pool',
            activeProfileId: 'work',
            fallbackProfileId: 'work',
            generation: 1,
          }]),
        },
        materializationKey: 'session-mixed',
      });
    } else if (groupState !== 'direct-only' && groupState !== 'recipient-reregistered') {
      coordinator.registerSpawnTarget({
        pid: 124,
        agentId: 'codex',
        sessionId: 'session-openai-pool',
        connectedServicesBindingsRaw: {
          v: 1,
          bindingsByServiceId: {
            'openai-codex': { source: 'connected', selection: 'group', groupId: 'pool-a', profileId: 'work' },
          },
        },
        connectedServiceSelectionsEnv: {
          [HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY]: JSON.stringify([{
            kind: 'group',
            serviceId: 'openai-codex',
            groupId: 'pool-a',
            activeProfileId: 'work',
            fallbackProfileId: 'work',
            generation: 1,
          }]),
        },
        materializationKey: 'session-openai-pool',
      });
    }

    const [registration] = runtimeRegistry.listTargetRegistrations();
    const delivery = coordinator.handleExternalCredentialUpdate({
      ...update,
      ...(groupState === 'recipient-reregistered' && registration
        ? { isCurrent: () => runtimeRegistry.isCurrentTargetRegistration(registration) }
        : {}),
    });
    if (groupState === 'pool-unavailable') {
      await expect(delivery).rejects.toBe(applicationFailure);
      await expect(coordinator.handleExternalCredentialUpdate(update)).rejects.toMatchObject({
        diagnostic: { providerErrorCode: 'canonical_group_state_unavailable' },
      });
    } else if (groupState === 'recipient-reregistered') {
      await expect(delivery).rejects.toBe(applicationFailure);
      expect(runtimeRegistry.getByPid(123)?.activeBindings[0]?.credentialRevision).toBe(previousRevision);
    } else if (groupState === 'unrelated-pool-missing') {
      await expect(delivery).rejects.toMatchObject({
        diagnostic: { providerErrorCode: 'canonical_group_state_unavailable' },
      });
    } else {
      await delivery;
    }

    const codexHome = resolveCodexHomeForMaterialization(activeServerDir);
    const auth = JSON.parse(await readFile(join(codexHome, 'auth.json'), 'utf8'));
    expect(auth.access_token).toBe('reconnected-access');
    expect(onAuthUpdated).toHaveBeenNthCalledWith(1, expect.objectContaining({
      binding: { serviceId: 'openai-codex', profileId: 'work' },
      mutation: 'replaced',
    }));
    expect(onAuthUpdated.mock.calls.map(([event]) => event.affectedTargets.map((target) => target.pid)))
      .toEqual(groupState === 'pool-unavailable' ? [[123, 125], [125]] : [[123]]);
    expect(api.getConnectedServiceCredentialSealed).toHaveBeenCalledTimes(groupState === 'pool-unavailable' ? 3 : 1);
  });

  it.each(['missing', 'present', 'unavailable', 'new-recipient'] as const)('checks current profile presence before applying projected deletion (%s)', async (profilePresence) => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-external-delete-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-server-external-delete-'));
    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    const listConnectedServiceProfiles = vi.fn(async () => {
      if (profilePresence === 'unavailable') throw new Error('profile list temporarily unavailable');
      if (profilePresence === 'new-recipient') registerTarget(457);
      return {
        serviceId: 'openai-codex' as const,
        profiles: profilePresence === 'present'
          ? [{ profileId: 'work', status: 'needs_reauth' as const }]
          : [],
      };
    });
    const api = {
      listConnectedServiceProfiles,
      getConnectedServiceCredentialSealed: vi.fn(async () => {
        throw new Error('deleted credential must not be resolved');
      }),
    } as unknown as ApiClient;
    completeCredentialAuthorityBoundaryFixture(api);
    const onAuthUpdated = vi.fn();
    const coordinator = new ConnectedServiceRefreshCoordinator({
      api,
      credentials,
      machineIdProvider: () => 'machine-1',
      activeServerDir,
      baseDir,
      refreshWindowMs: 60_000,
      refreshLeaseMs: 30_000,
      now: () => 1_000_000,
      onAuthUpdated,
    });
    const registerTarget = (pid: number) => coordinator.registerSpawnTarget({
      pid,
      agentId: 'codex',
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: { 'openai-codex': { source: 'connected', profileId: 'work' } },
      },
      materializationKey: `session-openai-${pid}`,
    });
    registerTarget(456);

    const delivery = coordinator.handleExternalCredentialUpdate({
      serviceId: 'openai-codex',
      profileId: 'work',
      credentialBoundary: { status: 'absent' },
      executionAuthority: 'passive_projection',
    });
    if (profilePresence === 'unavailable') {
      await expect(delivery).rejects.toMatchObject({
        diagnostic: { providerErrorCode: 'credential_deletion_unconfirmed' },
      });
    } else {
      await delivery;
    }

    expect(listConnectedServiceProfiles).toHaveBeenCalledWith({ serviceId: 'openai-codex', forceRefresh: true });
    expect(api.getConnectedServiceCredentialSealed).not.toHaveBeenCalled();
    if (profilePresence === 'present' || profilePresence === 'unavailable') {
      expect(onAuthUpdated).not.toHaveBeenCalled();
      return;
    }
    expect(onAuthUpdated).toHaveBeenCalledWith({
      binding: { serviceId: 'openai-codex', profileId: 'work' },
      affectedTargets: [expect.objectContaining({ pid: 456, agentId: 'codex' })],
      credentialRevision: null,
      mutation: 'deleted',
      trigger: 'reconnect_propagation',
    });
  });

  it('applies replacement lifecycle policy even for passive projection reconciliation', async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-passive-replace-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-server-passive-replace-'));
    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    if (credentials.encryption.type !== 'legacy') throw new Error('fixture');
    const now = 1_000_000;
    const record = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'openai-codex',
      profileId: 'work',
      kind: 'oauth',
      expiresAt: now + 3_600_000,
      oauth: {
        accessToken: 'passive-replacement',
        refreshToken: 'refresh',
        idToken: null,
        scope: null,
        tokenType: null,
        providerAccountId: 'acct',
        providerEmail: null,
      },
    });
    const sealedCiphertext = sealAccountScopedBlobCiphertext({
      kind: 'connected_service_credential',
      material: { type: 'legacy', secret: credentials.encryption.secret },
      payload: record,
      randomBytes: (length) => randomBytes(length),
    });
    const api = {
      getConnectedServiceCredentialSealed: vi.fn(async () => ({
        credentialRevision: `csr_${'a'.repeat(22)}`,
        sealed: { format: 'account_scoped_v1' as const, ciphertext: sealedCiphertext },
        metadata: {
          kind: 'oauth',
          providerEmail: null,
          providerAccountId: 'acct',
          expiresAt: now + 3_600_000,
        },
      })),
    } as unknown as ApiClient;
    completeCredentialAuthorityBoundaryFixture(api);
    const onAuthUpdated = vi.fn();
    const coordinator = new ConnectedServiceRefreshCoordinator({
      api,
      credentials,
      machineIdProvider: () => 'machine-1',
      activeServerDir,
      baseDir,
      refreshWindowMs: 60_000,
      refreshLeaseMs: 30_000,
      now: () => now,
      onAuthUpdated,
    });
    coordinator.registerSpawnTarget({
      pid: 457,
      agentId: 'codex',
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: { 'openai-codex': { source: 'connected', profileId: 'work' } },
      },
      materializationKey: 'session-openai',
    });

    await coordinator.handleExternalCredentialUpdate(
      revisionedExternalCredentialUpdate('openai-codex', 'work'),
    );

    expect(onAuthUpdated).toHaveBeenCalledWith(expect.objectContaining({
      mutation: 'replaced',
      affectedTargets: [expect.objectContaining({ pid: 457 })],
    }));
  });

  it('rematerializes into the selected stable profile home without an orphan run or sha256 auth home', async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-identity-root-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-server-identity-root-'));

    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    if (credentials.encryption.type !== 'legacy') throw new Error('fixture');

    const now = 1_000_000;
    const record = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'openai-codex',
      profileId: 'work',
      kind: 'oauth',
      expiresAt: now + 3_600_000,
      oauth: {
        accessToken: 'rotated-access',
        refreshToken: 'rotated-refresh',
        idToken: null,
        scope: null,
        tokenType: null,
        providerAccountId: 'acct',
        providerEmail: 'user@example.com',
      },
    });

    const sealedCiphertext = sealAccountScopedBlobCiphertext({
      kind: 'connected_service_credential',
      material: { type: 'legacy', secret: credentials.encryption.secret },
      payload: record,
      randomBytes: (length) => randomBytes(length),
    });
    const api = {
      getConnectedServiceCredentialSealed: vi.fn(async () => ({
        sealed: { format: 'account_scoped_v1' as const, ciphertext: sealedCiphertext },
        metadata: {
          kind: 'oauth',
          providerEmail: 'user@example.com',
          providerAccountId: 'acct',
          expiresAt: now + 3_600_000,
        },
      })),
    } as unknown as ApiClient;
    completeCredentialAuthorityBoundaryFixture(api);

    const coordinator = new ConnectedServiceRefreshCoordinator({
      api,
      credentials,
      machineIdProvider: () => 'machine-1',
      activeServerDir,
      baseDir,
      refreshWindowMs: 60_000,
      refreshLeaseMs: 30_000,
      now: () => now,
    });

    // The run identity remains an attempt key, not the owner of durable profile credentials.
    const identityId = `csm_${'a'.repeat(32)}`;
    coordinator.registerSpawnTarget({
      pid: 124,
      agentId: 'codex',
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: { 'openai-codex': { source: 'connected', profileId: 'work' } },
      },
      materializationKey: identityId,
    });

    const externalUpdate = coordinator as unknown as {
      handleExternalCredentialUpdate?: (input: Readonly<{ serviceId: 'openai-codex'; profileId: string }>) => Promise<void>;
    };
    await externalUpdate.handleExternalCredentialUpdate!(
      revisionedExternalCredentialUpdate('openai-codex', 'work'),
    );

    const profileHome = resolveCodexHomeForMaterialization(activeServerDir);
    const auth = JSON.parse(await readFile(join(profileHome, 'auth.json'), 'utf8'));
    expect(auth.access_token).toBe('rotated-access');
    await expect(lstat(join(baseDir, identityId, 'codex', 'codex-home'))).rejects.toMatchObject({ code: 'ENOENT' });
    const orphanHome = join(baseDir, normalizeMaterializationKeyForPath(identityId), 'codex', 'codex-home');
    await expect(lstat(orphanHome)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('rematerializes with the tracked session directory so Claude workspace trust targets the session cwd (RD-MAT-6)', async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-session-dir-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-server-session-dir-'));
    const sourceHomeDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-source-home-'));
    const sessionDirectory = await mkdtemp(join(tmpdir(), 'happier-connected-services-project-'));

    // The user's own home carries the trust grant for the session directory; the refresh-driven
    // rematerialization must project it into the target home FOR THAT DIRECTORY — not for the
    // daemon's cwd, which is what a sessionDirectory-less rematerialization falls back to.
    await writeFile(join(sourceHomeDir, '.claude.json'), JSON.stringify({
      projects: { [sessionDirectory]: { hasTrustDialogAccepted: true } },
    }));

    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    if (credentials.encryption.type !== 'legacy') throw new Error('fixture');

    const now = 1_000_000;
    const record = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'claude-subscription',
      profileId: 'work',
      kind: 'oauth',
      expiresAt: now + 3_600_000,
      oauth: {
        accessToken: 'trusted-access',
        refreshToken: 'trusted-refresh',
        idToken: null,
        scope: 'user:inference user:profile user:sessions:claude_code',
        tokenType: 'Bearer',
        providerAccountId: 'acct',
        providerEmail: 'user@example.com',
      },
    });

    const sealedCiphertext = sealAccountScopedBlobCiphertext({
      kind: 'connected_service_credential',
      material: { type: 'legacy', secret: credentials.encryption.secret },
      payload: record,
      randomBytes: (length) => randomBytes(length),
    });
    const api = {
      getConnectedServiceCredentialSealed: vi.fn(async () => ({
        sealed: { format: 'account_scoped_v1' as const, ciphertext: sealedCiphertext },
        metadata: {
          kind: 'oauth',
          providerEmail: 'user@example.com',
          providerAccountId: 'acct',
          expiresAt: now + 3_600_000,
        },
      })),
    } as unknown as ApiClient;
    completeCredentialAuthorityBoundaryFixture(api);

    const coordinator = new ConnectedServiceRefreshCoordinator({
      api,
      credentials,
      machineIdProvider: () => 'machine-1',
      activeServerDir,
      baseDir,
      refreshWindowMs: 60_000,
      refreshLeaseMs: 30_000,
      now: () => now,
      processEnv: { HOME: sourceHomeDir },
    });

    coordinator.registerSpawnTarget({
      pid: 125,
      agentId: 'claude',
      sessionDirectory,
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: { 'claude-subscription': { source: 'connected', profileId: 'work' } },
      },
      materializationKey: 'session-claude-trust',
    });

    const externalUpdate = coordinator as unknown as {
      handleExternalCredentialUpdate?: (input: Readonly<{ serviceId: 'claude-subscription'; profileId: string }>) => Promise<void>;
    };
    await externalUpdate.handleExternalCredentialUpdate!(
      revisionedExternalCredentialUpdate('claude-subscription', 'work'),
    );

    const stableConfigDir = join(
      activeServerDir,
      'daemon',
      'connected-services',
      'homes',
      'claude-subscription',
      'work',
      'claude',
      'claude-config',
    );
    const rootConfig = JSON.parse(await readFile(join(stableConfigDir, '.claude.json'), 'utf8'));
    expect(rootConfig.projects?.[sessionDirectory]).toMatchObject({ hasTrustDialogAccepted: true });
  });

  it('rematerializes active Claude homes after a runtime-auth forced refresh', async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-runtime-auth-remat-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-server-runtime-auth-remat-'));
    const sourceHomeDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-source-home-'));
    const sessionDirectory = await mkdtemp(join(tmpdir(), 'happier-connected-services-project-'));

    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    if (credentials.encryption.type !== 'legacy') throw new Error('fixture');

    const now = 1_000_000;
    const record = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'claude-subscription',
      profileId: 'work',
      kind: 'oauth',
      // Far outside the scheduled refresh window: this must still rotate and rematerialize because
      // provider 401 proof is stronger than source-side expiry metadata.
      expiresAt: now + 10 * 60_000,
      oauth: {
        accessToken: 'old-access',
        refreshToken: 'old-refresh',
        idToken: null,
        scope: 'user:inference user:profile user:sessions:claude_code',
        tokenType: 'Bearer',
        providerAccountId: 'acct',
        providerEmail: 'user@example.com',
      },
    });

    let sealedCiphertext = sealAccountScopedBlobCiphertext({
      kind: 'connected_service_credential',
      material: { type: 'legacy', secret: credentials.encryption.secret },
      payload: record,
      randomBytes: (length) => randomBytes(length),
    });
    const api = {
      getConnectedServiceCredentialSealed: vi.fn(async () => ({
        sealed: { format: 'account_scoped_v1' as const, ciphertext: sealedCiphertext },
        metadata: {
          kind: 'oauth',
          providerEmail: 'user@example.com',
          providerAccountId: 'acct',
          expiresAt: now + 10 * 60_000,
        },
      })),
      acquireConnectedServiceRefreshLease: vi.fn(async () => ({ acquired: true, leaseUntil: now + 60_000 })),
      registerConnectedServiceCredentialSealed: vi.fn(async (params: { sealed: { ciphertext: string } }) => {
        sealedCiphertext = params.sealed.ciphertext;
      }),
      updateConnectedServiceCredentialHealth: vi.fn(async () => {}),
    } as unknown as ApiClient;
    completeCredentialAuthorityBoundaryFixture(api);

    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      json: async () => ({
        access_token: 'runtime-access',
        refresh_token: 'runtime-refresh',
        expires_in: 3600,
      }),
    })) as unknown as typeof fetch);

    const onAuthUpdated = vi.fn();
    const coordinator = new ConnectedServiceRefreshCoordinator({
      api,
      credentials,
      machineIdProvider: () => 'machine-1',
      activeServerDir,
      baseDir,
      refreshWindowMs: 60_000,
      refreshLeaseMs: 30_000,
      now: () => now,
      processEnv: { HOME: sourceHomeDir },
      onAuthUpdated,
    });

    coordinator.registerSpawnTarget({
      pid: 125,
      agentId: 'claude',
      sessionDirectory,
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: { 'claude-subscription': { source: 'connected', profileId: 'work' } },
      },
      materializationKey: 'session-claude-runtime-refresh',
    });

    const result = await coordinator.refreshConnectedServiceCredentialForRuntimeAuthFailure({
      serviceId: 'claude-subscription',
      profileId: 'work',
    });

    expect(result.status).toBe('refreshed');
    const stableConfigDir = join(
      activeServerDir,
      'daemon',
      'connected-services',
      'homes',
      'claude-subscription',
      'work',
      'claude',
      'claude-config',
    );
    const credential = JSON.parse(await readFile(join(stableConfigDir, '.credentials.json'), 'utf8'));
    expect(credential.claudeAiOauth.accessToken).toBe('runtime-access');
    expect(credential.claudeAiOauth).not.toHaveProperty('refreshToken');
    expect(credential.claudeAiOauth.scopes).toEqual(['user:inference', 'user:profile', 'user:sessions:claude_code']);
    expect(onAuthUpdated).toHaveBeenCalledWith({
      binding: { serviceId: 'claude-subscription', profileId: 'work' },
      affectedTargets: [expect.objectContaining({ pid: 125, agentId: 'claude' })],
      credentialRevision: 'csr_0000000000000000000001',
      trigger: 'refresh_triggered_restart',
    });
  });

  it('repairs a stale live Claude home even when the store credential is outside the refresh window', async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-home-freshness-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-server-home-freshness-'));
    const sourceHomeDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-source-home-freshness-'));
    const sessionDirectory = await mkdtemp(join(tmpdir(), 'happier-connected-services-project-home-freshness-'));

    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    if (credentials.encryption.type !== 'legacy') throw new Error('fixture');

    const now = 1_000_000;
    const record = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'claude-subscription',
      profileId: 'work',
      kind: 'oauth',
      expiresAt: now + 10 * 60_000,
      oauth: {
        accessToken: 'store-fresh-access',
        refreshToken: 'store-refresh',
        idToken: null,
        scope: 'user:inference user:profile user:sessions:claude_code',
        tokenType: 'Bearer',
        providerAccountId: 'acct',
        providerEmail: 'user@example.com',
      },
    });

    const sealedCiphertext = sealAccountScopedBlobCiphertext({
      kind: 'connected_service_credential',
      material: { type: 'legacy', secret: credentials.encryption.secret },
      payload: record,
      randomBytes: (length) => randomBytes(length),
    });
    const api = {
      getConnectedServiceCredentialSealed: vi.fn(async () => ({
        sealed: { format: 'account_scoped_v1' as const, ciphertext: sealedCiphertext },
        metadata: {
          kind: 'oauth',
          providerEmail: 'user@example.com',
          providerAccountId: 'acct',
          expiresAt: now + 10 * 60_000,
        },
      })),
      acquireConnectedServiceRefreshLease: vi.fn(async () => ({ acquired: true, leaseUntil: now + 60_000 })),
      registerConnectedServiceCredentialSealed: vi.fn(async () => {}),
      updateConnectedServiceCredentialHealth: vi.fn(async () => {}),
    } as unknown as ApiClient;
    completeCredentialAuthorityBoundaryFixture(api);
    vi.stubGlobal('fetch', vi.fn(async () => {
      throw new Error('store refresh should not run');
    }) as unknown as typeof fetch);

    const onAuthUpdated = vi.fn();
    const coordinator = new ConnectedServiceRefreshCoordinator({
      api,
      credentials,
      machineIdProvider: () => 'machine-1',
      activeServerDir,
      baseDir,
      refreshWindowMs: 60_000,
      refreshLeaseMs: 30_000,
      now: () => now,
      processEnv: { HOME: sourceHomeDir },
      onAuthUpdated,
    });
    coordinator.registerSpawnTarget({
      pid: 125,
      agentId: 'claude',
      sessionDirectory,
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: { 'claude-subscription': { source: 'connected', profileId: 'work' } },
      },
      materializationKey: 'session-claude-home-freshness',
    });

    const externalUpdate = coordinator as unknown as {
      handleExternalCredentialUpdate(input: Readonly<{ serviceId: 'claude-subscription'; profileId: string }>): Promise<void>;
    };
    await externalUpdate.handleExternalCredentialUpdate(
      revisionedExternalCredentialUpdate('claude-subscription', 'work'),
    );
    onAuthUpdated.mockClear();

    const stableConfigDir = join(
      activeServerDir,
      'daemon',
      'connected-services',
      'homes',
      'claude-subscription',
      'work',
      'claude',
      'claude-config',
    );
    await writeClaudeCodeCredentialsFile({
      claudeConfigDir: stableConfigDir,
      payload: {
        claudeAiOauth: {
          accessToken: 'stale-home-access',
          expiresAt: now + 30_000,
          scopes: ['user:inference', 'user:profile', 'user:sessions:claude_code'],
        },
      },
      preserveNewerExistingCredential: false,
    });

    await checkAndHandOut(coordinator);

    expect(api.acquireConnectedServiceRefreshLease).not.toHaveBeenCalled();
    expect(api.registerConnectedServiceCredentialSealed).not.toHaveBeenCalled();
    const credential = JSON.parse(await readFile(join(stableConfigDir, '.credentials.json'), 'utf8'));
    expect(credential.claudeAiOauth.accessToken).toBe('store-fresh-access');
    expect(onAuthUpdated).toHaveBeenCalledWith({
      binding: { serviceId: 'claude-subscription', profileId: 'work' },
      affectedTargets: [expect.objectContaining({ pid: 125, agentId: 'claude' })],
      credentialRevision: null,
      trigger: 'refresh_triggered_restart',
    });
  });

  it('consults the injected lifecycle descriptor materializedHomeMaintenance hook, not a hardcoded provider (RR-9)', async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-home-hook-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-server-home-hook-'));
    const sourceHomeDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-source-home-hook-'));
    const sessionDirectory = await mkdtemp(join(tmpdir(), 'happier-connected-services-project-home-hook-'));

    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    if (credentials.encryption.type !== 'legacy') throw new Error('fixture');

    const now = 1_000_000;
    const record = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'claude-subscription',
      profileId: 'work',
      kind: 'oauth',
      expiresAt: now + 10 * 60_000,
      oauth: {
        accessToken: 'store-fresh-access',
        refreshToken: 'store-refresh',
        idToken: null,
        scope: 'user:inference user:profile user:sessions:claude_code',
        tokenType: 'Bearer',
        providerAccountId: 'acct',
        providerEmail: 'user@example.com',
      },
    });

    const sealedCiphertext = sealAccountScopedBlobCiphertext({
      kind: 'connected_service_credential',
      material: { type: 'legacy', secret: credentials.encryption.secret },
      payload: record,
      randomBytes: (length) => randomBytes(length),
    });
    const api = {
      getConnectedServiceCredentialSealed: vi.fn(async () => ({
        sealed: { format: 'account_scoped_v1' as const, ciphertext: sealedCiphertext },
        metadata: { kind: 'oauth', providerEmail: 'user@example.com', providerAccountId: 'acct', expiresAt: now + 10 * 60_000 },
      })),
      acquireConnectedServiceRefreshLease: vi.fn(async () => ({ acquired: true, leaseUntil: now + 60_000 })),
      registerConnectedServiceCredentialSealed: vi.fn(async () => {}),
      updateConnectedServiceCredentialHealth: vi.fn(async () => {}),
    } as unknown as ApiClient;
    completeCredentialAuthorityBoundaryFixture(api);
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('store refresh should not run'); }) as unknown as typeof fetch);

    // A descriptor whose home-maintenance hook reports NOT stale. If the coordinator still hardcoded
    // the Claude freshness path it would detect the stale home below and distribute; consuming the
    // injected hook instead suppresses that.
    const hasStaleMaterializedHomeForBinding = vi.fn(async () => false);
    const resolveLifecycleDescriptor = vi.fn(async (agentId: 'claude') => ({
      ...buildDefaultConnectedServiceCredentialLifecycleDescriptor(agentId),
      serviceIds: ['claude-subscription'] as const,
      materializedHomeMaintenance: { hasStaleMaterializedHomeForBinding },
    }));

    const onAuthUpdated = vi.fn();
    const coordinator = new ConnectedServiceRefreshCoordinator({
      api,
      credentials,
      machineIdProvider: () => 'machine-1',
      activeServerDir,
      baseDir,
      refreshWindowMs: 60_000,
      refreshLeaseMs: 30_000,
      now: () => now,
      processEnv: { HOME: sourceHomeDir },
      onAuthUpdated,
      resolveLifecycleDescriptor: resolveLifecycleDescriptor as never,
    });
    coordinator.registerSpawnTarget({
      pid: 127,
      agentId: 'claude',
      sessionDirectory,
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: { 'claude-subscription': { source: 'connected', profileId: 'work' } },
      },
      materializationKey: 'session-claude-home-hook',
    });

    const externalUpdate = coordinator as unknown as {
      handleExternalCredentialUpdate(input: Readonly<{ serviceId: 'claude-subscription'; profileId: string }>): Promise<void>;
    };
    await externalUpdate.handleExternalCredentialUpdate(
      revisionedExternalCredentialUpdate('claude-subscription', 'work'),
    );
    onAuthUpdated.mockClear();

    const stableConfigDir = join(
      activeServerDir, 'daemon', 'connected-services', 'homes', 'claude-subscription', 'work', 'claude', 'claude-config',
    );
    await writeClaudeCodeCredentialsFile({
      claudeConfigDir: stableConfigDir,
      payload: {
        claudeAiOauth: {
          accessToken: 'stale-home-access',
          expiresAt: now + 30_000,
          scopes: ['user:inference', 'user:profile', 'user:sessions:claude_code'],
        },
      },
      preserveNewerExistingCredential: false,
    });

    await coordinator.tickOnce();

    expect(hasStaleMaterializedHomeForBinding).toHaveBeenCalledWith(
      expect.objectContaining({ binding: { serviceId: 'claude-subscription', profileId: 'work' } }),
    );
    expect(onAuthUpdated).not.toHaveBeenCalled();
    const credential = JSON.parse(await readFile(join(stableConfigDir, '.credentials.json'), 'utf8'));
    expect(credential.claudeAiOauth.accessToken).toBe('stale-home-access');
  });

  it('redistributes a clock-valid Claude home when its access token differs from the store credential', async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-home-fingerprint-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-server-home-fingerprint-'));
    const sourceHomeDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-source-home-fingerprint-'));
    const sessionDirectory = await mkdtemp(join(tmpdir(), 'happier-connected-services-project-home-fingerprint-'));

    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    if (credentials.encryption.type !== 'legacy') throw new Error('fixture');

    const now = 1_000_000;
    const record = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'claude-subscription',
      profileId: 'work',
      kind: 'oauth',
      expiresAt: now + 10 * 60_000,
      oauth: {
        accessToken: 'store-fresh-access',
        refreshToken: 'store-refresh',
        idToken: null,
        scope: 'user:inference user:profile user:sessions:claude_code',
        tokenType: 'Bearer',
        providerAccountId: 'acct',
        providerEmail: 'user@example.com',
      },
    });

    const sealedCiphertext = sealAccountScopedBlobCiphertext({
      kind: 'connected_service_credential',
      material: { type: 'legacy', secret: credentials.encryption.secret },
      payload: record,
      randomBytes: (length) => randomBytes(length),
    });
    const api = {
      getConnectedServiceCredentialSealed: vi.fn(async () => ({
        sealed: { format: 'account_scoped_v1' as const, ciphertext: sealedCiphertext },
        metadata: {
          kind: 'oauth',
          providerEmail: 'user@example.com',
          providerAccountId: 'acct',
          expiresAt: now + 10 * 60_000,
        },
      })),
      acquireConnectedServiceRefreshLease: vi.fn(async () => ({ acquired: true, leaseUntil: now + 60_000 })),
      registerConnectedServiceCredentialSealed: vi.fn(async () => {}),
      updateConnectedServiceCredentialHealth: vi.fn(async () => {}),
    } as unknown as ApiClient;
    completeCredentialAuthorityBoundaryFixture(api);
    vi.stubGlobal('fetch', vi.fn(async () => {
      throw new Error('store refresh should not run');
    }) as unknown as typeof fetch);

    const onAuthUpdated = vi.fn();
    const coordinator = new ConnectedServiceRefreshCoordinator({
      api,
      credentials,
      machineIdProvider: () => 'machine-1',
      activeServerDir,
      baseDir,
      refreshWindowMs: 60_000,
      refreshLeaseMs: 30_000,
      now: () => now,
      processEnv: { HOME: sourceHomeDir },
      onAuthUpdated,
    });
    coordinator.registerSpawnTarget({
      pid: 126,
      agentId: 'claude',
      sessionDirectory,
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: { 'claude-subscription': { source: 'connected', profileId: 'work' } },
      },
      materializationKey: 'session-claude-home-fingerprint',
    });

    const externalUpdate = coordinator as unknown as {
      handleExternalCredentialUpdate(input: Readonly<{ serviceId: 'claude-subscription'; profileId: string }>): Promise<void>;
    };
    await externalUpdate.handleExternalCredentialUpdate(
      revisionedExternalCredentialUpdate('claude-subscription', 'work'),
    );
    onAuthUpdated.mockClear();

    const stableConfigDir = join(
      activeServerDir,
      'daemon',
      'connected-services',
      'homes',
      'claude-subscription',
      'work',
      'claude',
      'claude-config',
    );
    await writeClaudeCodeCredentialsFile({
      claudeConfigDir: stableConfigDir,
      payload: {
        claudeAiOauth: {
          accessToken: 'old-home-access',
          expiresAt: now + 60 * 60_000,
          scopes: ['user:inference', 'user:profile', 'user:sessions:claude_code'],
        },
      },
      preserveNewerExistingCredential: false,
    });

    await checkAndHandOut(coordinator);

    expect(api.acquireConnectedServiceRefreshLease).not.toHaveBeenCalled();
    expect(api.registerConnectedServiceCredentialSealed).not.toHaveBeenCalled();
    const credential = JSON.parse(await readFile(join(stableConfigDir, '.credentials.json'), 'utf8'));
    expect(credential.claudeAiOauth.accessToken).toBe('store-fresh-access');
    expect(onAuthUpdated).toHaveBeenCalledWith({
      binding: { serviceId: 'claude-subscription', profileId: 'work' },
      affectedTargets: [expect.objectContaining({ pid: 126, agentId: 'claude' })],
      credentialRevision: null,
      trigger: 'refresh_triggered_restart',
    });
  });

  // The shared group home is OWNED by the group's active profile. A refresh cycle for any other
  // member binding must neither treat the active token as stale nor write its own credential into
  // the shared home (live incident 2026-07-08: member-vs-active fingerprint confusion caused a
  // cross-account clobber of the pool home plus a 30s restart loop).
  async function buildGroupHomeOwnershipHarness(
    overrides: Partial<ConstructorParameters<typeof ConnectedServiceRefreshCoordinator>[0]> = {},
  ) {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-group-owner-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-server-group-owner-'));
    const sourceHomeDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-source-group-owner-'));
    const sessionDirectory = await mkdtemp(join(tmpdir(), 'happier-connected-services-project-group-owner-'));

    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    if (credentials.encryption.type !== 'legacy') throw new Error('fixture');

    const now = 1_000_000;
    let clock = now;
    const buildProfileRecord = (profileId: string, accessToken: string) => buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'claude-subscription',
      profileId,
      kind: 'oauth',
      expiresAt: now + 60 * 60_000,
      oauth: {
        accessToken,
        refreshToken: `${profileId}-refresh`,
        idToken: null,
        scope: 'user:inference user:profile user:sessions:claude_code',
        tokenType: 'Bearer',
        providerAccountId: `acct-${profileId}`,
        providerEmail: `${profileId}@example.com`,
      },
    });
    const sealedByProfileId = new Map<string, string>([
      ['workA', sealAccountScopedBlobCiphertext({
        kind: 'connected_service_credential',
        material: { type: 'legacy', secret: credentials.encryption.secret },
        payload: buildProfileRecord('workA', 'active-access'),
        randomBytes: (length) => randomBytes(length),
      })],
      ['workB', sealAccountScopedBlobCiphertext({
        kind: 'connected_service_credential',
        material: { type: 'legacy', secret: credentials.encryption.secret },
        payload: buildProfileRecord('workB', 'member-access'),
        randomBytes: (length) => randomBytes(length),
      })],
    ]);
    let canonicalActiveProfileId = 'workA';
    let canonicalGeneration = 4;
    const api = {
      getConnectedServiceCredentialSealed: vi.fn(async (input: { profileId: string }) => {
        const ciphertext = sealedByProfileId.get(input.profileId);
        if (!ciphertext) return null;
        return {
          sealed: { format: 'account_scoped_v1' as const, ciphertext },
          metadata: {
            kind: 'oauth',
            providerEmail: `${input.profileId}@example.com`,
            providerAccountId: `acct-${input.profileId}`,
            expiresAt: now + 60 * 60_000,
          },
        };
      }),
      acquireConnectedServiceRefreshLease: vi.fn(async () => ({ acquired: true, leaseUntil: now + 60_000 })),
      // Round-trip: rotations persist back into the sealed store so redistribution reads the
      // FRESH record (the live daemon's store behaves this way).
      registerConnectedServiceCredentialSealed: vi.fn(async (input: { profileId: string; sealed: { ciphertext: string } }) => {
        sealedByProfileId.set(input.profileId, input.sealed.ciphertext);
      }),
      updateConnectedServiceCredentialHealth: vi.fn(async () => {}),
      // Canonical group state (server truth): active profile is workA at generation 4.
      getConnectedServiceAuthGroup: vi.fn(async () => ({
        serviceId: 'claude-subscription',
        groupId: 'pool',
        activeProfileId: canonicalActiveProfileId,
        generation: canonicalGeneration,
      })),
    } as unknown as ApiClient;
    completeCredentialAuthorityBoundaryFixture(api);
    vi.stubGlobal('fetch', vi.fn(async () => {
      throw new Error('store refresh should not run');
    }) as unknown as typeof fetch);

    const onAuthUpdated = vi.fn();
    const coordinator = new ConnectedServiceRefreshCoordinator({
      api,
      credentials,
      machineIdProvider: () => 'machine-1',
      activeServerDir,
      baseDir,
      refreshWindowMs: 60_000,
      refreshLeaseMs: 30_000,
      now: () => clock,
      processEnv: { HOME: sourceHomeDir },
      onAuthUpdated,
      ...overrides,
    });
    // Target A: session spawned when the canonical active (workA) matched its snapshot.
    const selectionA = {
      kind: 'group' as const,
      serviceId: 'claude-subscription' as const,
      groupId: 'pool',
      activeProfileId: 'workA',
      fallbackProfileId: 'workB',
      generation: 4,
    };
    coordinator.registerSpawnTarget({
      pid: 127,
      agentId: 'claude',
      sessionId: 'session-group-owner-a',
      sessionDirectory,
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: {
          'claude-subscription': {
            source: 'connected',
            selection: 'group',
            groupId: 'pool',
            profileId: 'workA',
          },
        },
      },
      connectedServiceSelectionsEnv: {
        [HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY]: JSON.stringify([selectionA]),
      },
      materializationKey: 'session-claude-group-owner-a',
    });
    // Target B: session respawned with a STALE snapshot claiming workB is active at an older
    // generation — the divergent-snapshot shape from the 2026-07-08 live restart-loop incident.
    const selectionB = {
      kind: 'group' as const,
      serviceId: 'claude-subscription' as const,
      groupId: 'pool',
      activeProfileId: 'workB',
      fallbackProfileId: 'workA',
      generation: 3,
    };
    coordinator.registerSpawnTarget({
      pid: 128,
      agentId: 'claude',
      sessionId: 'session-group-owner-b',
      sessionDirectory,
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: {
          'claude-subscription': {
            source: 'connected',
            selection: 'group',
            groupId: 'pool',
            profileId: 'workB',
          },
        },
      },
      connectedServiceSelectionsEnv: {
        [HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY]: JSON.stringify([selectionB]),
      },
      materializationKey: 'session-claude-group-owner-b',
    });

    const groupConfigDir = resolveClaudeConnectedServiceStableConfigDir({
      activeServerDir,
      serviceId: 'claude-subscription',
      fallbackProfileId: 'workB',
      selection: { ...selectionA, record: null as never, policy: null },
    });
    if (!groupConfigDir) throw new Error('fixture: group config dir must resolve');

    return {
      coordinator,
      onAuthUpdated,
      groupConfigDir,
      now,
      api,
      setClock(value: number) {
        clock = value;
      },
      setCanonicalGroupState(activeProfileId: string, generation: number) {
        canonicalActiveProfileId = activeProfileId;
        canonicalGeneration = generation;
      },
      async rotateOnAnotherMachine(profileId: string, accessToken: string, expiresAt = now + 60 * 60_000) {
        await api.registerConnectedServiceCredentialSealed({
          serviceId: 'claude-subscription',
          profileId,
          sealed: {
            format: 'account_scoped_v1',
            ciphertext: sealAccountScopedBlobCiphertext({
              kind: 'connected_service_credential',
              material: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
              payload: buildProfileRecord(profileId, accessToken),
              randomBytes: (length) => randomBytes(length),
            }),
          },
          metadata: { kind: 'oauth', expiresAt },
        });
      },
    };
  }

  it('distributes a spawn-preflight rotation to registered targets after making it available for spawn', async () => {
    const harness = await buildGroupHomeOwnershipHarness();

    // Group home holds the current active token; the ACTIVE profile then rotates via a
    // spawn-preflight forced refresh. Distribution must be BY CONSTRUCTION on the single
    // 'refreshed' completion path — a preflight rotation that skipped distribution left group
    // siblings holding the superseded (murdered) token until the next scheduler tick.
    await writeClaudeCodeCredentialsFile({
      claudeConfigDir: harness.groupConfigDir,
      payload: {
        claudeAiOauth: {
          accessToken: 'active-access',
          expiresAt: harness.now + 60 * 60_000,
          scopes: ['user:inference', 'user:profile', 'user:sessions:claude_code'],
        },
      },
      preserveNewerExistingCredential: false,
    });
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      json: async () => ({
        access_token: 'rotated-access',
        refresh_token: 'rotated-refresh',
        expires_in: 3600,
      }),
    })) as unknown as typeof fetch);

    const result = await harness.coordinator.refreshConnectedServiceCredentialForSpawnPreflight({
      serviceId: 'claude-subscription',
      profileId: 'workA',
      force: true,
    });

    expect(result.status).toBe('refreshed');
    await expect.poll(async () => {
      const credential = JSON.parse(await readFile(join(harness.groupConfigDir, '.credentials.json'), 'utf8'));
      return credential.claudeAiOauth.accessToken;
    }).toBe('rotated-access');
    await expect.poll(() => harness.onAuthUpdated.mock.calls.length).toBe(1);
  });

  it('lets a respawn preflight adopt an already-persisted rotation while its distribution is waiting for that respawn', async () => {
    const harness = await buildGroupHomeOwnershipHarness();
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      json: async () => ({
        access_token: 'rotated-access',
        refresh_token: 'rotated-refresh',
        expires_in: 3600,
      }),
    })) as unknown as typeof fetch);

    let releaseDistribution!: () => void;
    const distributionReleased = new Promise<void>((resolve) => {
      releaseDistribution = resolve;
    });
    let observeDistributionStarted!: () => void;
    const distributionStarted = new Promise<void>((resolve) => {
      observeDistributionStarted = resolve;
    });
    harness.onAuthUpdated.mockImplementation(async () => {
      observeDistributionStarted();
      await distributionReleased;
    });

    let initiatingPreflightStatus: string | null = null;
    const distributionOwner = harness.coordinator.refreshConnectedServiceCredentialForSpawnPreflight({
      serviceId: 'claude-subscription',
      profileId: 'workA',
      force: true,
    }).then((result) => { initiatingPreflightStatus = result.status; });

    try {
      await distributionStarted;
      await expect.poll(() => initiatingPreflightStatus).toBe('refreshed');
      let respawnPreflightResult: Awaited<ReturnType<
        typeof harness.coordinator.refreshConnectedServiceCredentialForSpawnPreflight
      >> | null = null;
      void harness.coordinator.refreshConnectedServiceCredentialForSpawnPreflight({
        serviceId: 'claude-subscription',
        profileId: 'workA',
        force: true,
      }).then((result) => {
        respawnPreflightResult = result;
      });

      await expect.poll(() => respawnPreflightResult, { timeout: 2_000 }).toMatchObject({
        status: 'refreshed',
        credential: expect.objectContaining({
          oauth: expect.objectContaining({ accessToken: 'rotated-access' }),
        }),
      });
    } finally {
      releaseDistribution();
      await distributionOwner;
    }

    expect(harness.onAuthUpdated).toHaveBeenCalledTimes(1);
  });

  it('gives a joining spawn preflight the stored credential when another machine rotated it while distribution is still pending', async () => {
    const harness = await buildGroupHomeOwnershipHarness();
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      json: async () => ({
        access_token: 'rotated-here',
        refresh_token: 'rotated-here-refresh',
        expires_in: 3600,
      }),
    })) as unknown as typeof fetch);

    let releaseDistribution!: () => void;
    const distributionReleased = new Promise<void>((resolve) => {
      releaseDistribution = resolve;
    });
    let observeDistributionStarted!: () => void;
    const distributionStarted = new Promise<void>((resolve) => {
      observeDistributionStarted = resolve;
    });
    harness.onAuthUpdated.mockImplementation(async () => {
      observeDistributionStarted();
      await distributionReleased;
    });
    const binding = { serviceId: 'claude-subscription', profileId: 'workA' } as const;
    const distributionOwner = harness.coordinator.refreshConnectedServiceCredentialForSpawnPreflight({
      ...binding,
      force: true,
    });

    try {
      await distributionStarted;
      await harness.rotateOnAnotherMachine('workA', 'rotated-elsewhere');
      const stored = await harness.api.getConnectedServiceCredentialSealed(binding);

      const joined = await harness.coordinator.refreshConnectedServiceCredentialForSpawnPreflight({
        ...binding,
        force: true,
      });

      expect(joined).toMatchObject({
        status: 'refreshed',
        credential: { oauth: { accessToken: 'rotated-elsewhere' } },
        credentialRevision: stored?.credentialRevision,
      });
    } finally {
      releaseDistribution();
      await distributionOwner;
    }
  });

  it.each([
    { change: 'deleted', status: 'credential_missing' },
    { change: 'marked as needing a reconnect', status: 'blocked_by_credential_health' },
    { change: 'already expired', status: 'lease_not_acquired' },
    { change: 'expiring during the health check', status: 'lease_not_acquired' },
    { change: 'replaced during the health check', status: 'lease_not_acquired' },
    { change: 'rotated here and marked as needing a reconnect', status: 'blocked_by_credential_health' },
    { change: 'rotated here and has since expired', status: 'lease_not_acquired' },
  ] as const)('does not hand a joining spawn preflight a credential that was $change while distribution is still pending', async ({ change, status }) => {
    const harness = await buildGroupHomeOwnershipHarness();
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      json: async () => ({ access_token: 'rotated-here', refresh_token: 'rotated-here-refresh', expires_in: 3600 }),
    })) as unknown as typeof fetch);
    let releaseDistribution!: () => void;
    const distributionReleased = new Promise<void>((resolve) => {
      releaseDistribution = resolve;
    });
    let observeDistributionStarted!: () => void;
    const distributionStarted = new Promise<void>((resolve) => {
      observeDistributionStarted = resolve;
    });
    harness.onAuthUpdated.mockImplementation(async () => {
      observeDistributionStarted();
      await distributionReleased;
    });
    const preflight = { serviceId: 'claude-subscription', profileId: 'workA', force: true } as const;
    const distributionOwner = harness.coordinator.refreshConnectedServiceCredentialForSpawnPreflight(preflight);

    try {
      await distributionStarted;
      if (change === 'deleted') {
        vi.spyOn(harness.api, 'getConnectedServiceCredentialSealed').mockResolvedValueOnce(null);
      } else if (change === 'rotated here and has since expired') {
        harness.setClock(harness.now + 3600_000);
      } else if (change !== 'rotated here and marked as needing a reconnect') {
        await harness.rotateOnAnotherMachine(
          'workA',
          'rotated-elsewhere',
          change === 'already expired'
            ? harness.now - 1
            : change === 'expiring during the health check' ? harness.now + 1 : undefined,
        );
      }
      if (change === 'expiring during the health check') {
        Object.assign(harness.api, {
          listConnectedServiceProfiles: vi.fn(async () => {
            harness.setClock(harness.now + 1);
            return {
              serviceId: 'claude-subscription',
              profiles: [{ profileId: 'workA', status: 'connected' as const }],
            };
          }),
        });
      }
      if (change === 'replaced during the health check') {
        Object.assign(harness.api, {
          listConnectedServiceProfiles: vi.fn(async () => {
            await harness.rotateOnAnotherMachine('workA', 'newer-than-health-check-start');
            return {
              serviceId: 'claude-subscription',
              profiles: [{ profileId: 'workA', status: 'connected' as const }],
            };
          }),
        });
      }
      if (change === 'marked as needing a reconnect' || change === 'rotated here and marked as needing a reconnect') {
        Object.assign(harness.api, {
          listConnectedServiceProfiles: vi.fn(async () => ({
            serviceId: 'claude-subscription',
            profiles: [{ profileId: 'workA', status: 'needs_reauth' as const }],
          })),
        });
      }

      await expect(harness.coordinator.refreshConnectedServiceCredentialForSpawnPreflight(preflight))
        .resolves.toMatchObject({ status, credential: null });
    } finally {
      releaseDistribution();
      await distributionOwner;
    }
  });

  it('lets two sessions of one profile recover from an auth failure at the same time', async () => {
    const harness = await buildGroupHomeOwnershipHarness();
    const sessionIds = ['session-group-owner-a', 'session-group-owner-c'];
    const connectedServices = {
      v: 1 as const,
      bindingsByServiceId: {
        'claude-subscription': {
          source: 'connected' as const,
          selection: 'group' as const,
          groupId: 'pool',
          profileId: 'workA',
        },
      },
    };
    harness.coordinator.registerSpawnTarget({
      pid: 129,
      agentId: 'claude',
      sessionId: 'session-group-owner-c',
      sessionDirectory: await mkdtemp(join(tmpdir(), 'happier-connected-services-project-group-owner-c-')),
      connectedServicesBindingsRaw: connectedServices,
      connectedServiceSelectionsEnv: {
        [HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY]: JSON.stringify([{
          kind: 'group',
          serviceId: 'claude-subscription',
          groupId: 'pool',
          activeProfileId: 'workA',
          fallbackProfileId: 'workB',
          generation: 4,
        }]),
      },
      materializationKey: 'session-claude-group-owner-c',
    });
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      json: async () => ({
        access_token: 'rotated-access',
        refresh_token: 'rotated-refresh',
        expires_in: 3600,
      }),
    })) as unknown as typeof fetch);

    // The daemon shares one lock registry between recovery and the application of refreshed auth.
    const switchCore = createConnectedServiceSessionAuthSwitchCore();
    const appliedSessionIds = new Set<string>();
    harness.onAuthUpdated.mockImplementation(async (event: Readonly<{
      affectedTargets: ReadonlyArray<Readonly<{ sessionId: string }>>;
    }>) => {
      for (const { sessionId } of event.affectedTargets) {
        await switchCore.run({
          sessionId,
          reason: 'automatic_runtime_failure',
          execute: async () => { appliedSessionIds.add(sessionId); },
        });
      }
    });

    const outcomes = new Map<string, Readonly<{ status: string; applied: boolean }>>();
    for (const sessionId of sessionIds) {
      void handleConnectedServiceRuntimeAuthFailureForSession({
        getChildren: () => sessionIds.map((happySessionId, index) => ({
          startedBy: 'daemon',
          happySessionId,
          pid: index === 0 ? 127 : 129,
          spawnOptions: { directory: '/tmp/project', connectedServices },
        })),
        switchCoordinator: { switchAfterClassifiedFailure: vi.fn() },
        switchCore,
        credentialRefreshService: harness.coordinator,
        sessionId,
        switchesThisTurn: 0,
        classification: {
          kind: 'auth_expired',
          limitCategory: 'auth_invalid',
          serviceId: 'claude-subscription',
          profileId: 'workA',
          groupId: 'pool',
          resetsAtMs: null,
          planType: null,
          rateLimits: null,
          source: 'structured_provider_error',
        },
      }).then(
        ({ status }) => outcomes.set(sessionId, { status, applied: appliedSessionIds.has(sessionId) }),
        (error: unknown) => outcomes.set(sessionId, { status: String(error), applied: false }),
      );
    }

    await expect.poll(() => Object.fromEntries(outcomes), { timeout: 2_000 }).toEqual({
      'session-group-owner-a': { status: 'credential_refreshed', applied: true },
      'session-group-owner-c': { status: 'credential_refreshed', applied: true },
    });
    expect(harness.api.registerConnectedServiceCredentialSealed).toHaveBeenCalledTimes(1);
    expect(harness.onAuthUpdated).toHaveBeenCalledTimes(1);
  });

  it('lets two sessions switch to each other\'s profile at the same time', async () => {
    const harness = await buildGroupHomeOwnershipHarness();
    const sessions = [
      { sessionId: 'session-profile-a', pid: 130, profileId: 'workA', candidateProfileId: 'workB' },
      { sessionId: 'session-profile-b', pid: 131, profileId: 'workB', candidateProfileId: 'workA' },
    ] as const;
    for (const { sessionId, pid, profileId } of sessions) {
      harness.coordinator.registerSpawnTarget({
        pid,
        agentId: 'claude',
        sessionId,
        sessionDirectory: await mkdtemp(join(tmpdir(), `happier-connected-services-project-${sessionId}-`)),
        connectedServicesBindingsRaw: {
          v: 1,
          bindingsByServiceId: {
            'claude-subscription': { source: 'connected', selection: 'profile', profileId },
          },
        },
        connectedServiceSelectionsEnv: {
          [HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY]: JSON.stringify([{
            kind: 'profile',
            serviceId: 'claude-subscription',
            profileId,
          }]),
        },
        materializationKey: sessionId,
      });
    }
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      json: async () => ({ access_token: 'rotated-access', refresh_token: 'rotated-refresh', expires_in: 3600 }),
    })) as unknown as typeof fetch);

    // The daemon shares one lock registry between recovery and the application of refreshed auth.
    const switchCore = createConnectedServiceSessionAuthSwitchCore();
    const appliedSessionIds = new Set<string>();
    harness.onAuthUpdated.mockImplementation(async (event: Readonly<{
      affectedTargets: ReadonlyArray<Readonly<{ sessionId: string }>>;
    }>) => {
      for (const { sessionId } of event.affectedTargets) {
        await switchCore.run({
          sessionId,
          reason: 'automatic_runtime_failure',
          execute: async () => { appliedSessionIds.add(sessionId); },
        });
      }
    });

    let holders = 0;
    let observeBothHeld!: () => void;
    const bothHeld = new Promise<void>((resolve) => {
      observeBothHeld = resolve;
    });
    const outcomes = new Map<string, string>();
    for (const { sessionId, candidateProfileId } of sessions) {
      void switchCore.run({
        sessionId,
        reason: 'automatic_runtime_failure',
        execute: async () => {
          holders += 1;
          if (holders === sessions.length) observeBothHeld();
          await bothHeld;
          return await prepareConnectedServiceAuthGroupCandidateForSwitch({
            serviceId: 'claude-subscription',
            profileId: candidateProfileId,
            reason: 'auth_expired',
            refreshService: harness.coordinator,
          });
        },
      }).then(
        ({ status }) => outcomes.set(sessionId, status),
        (error: unknown) => outcomes.set(sessionId, String(error)),
      );
    }

    await expect.poll(() => Object.fromEntries(outcomes), { timeout: 2_000 }).toEqual({
      'session-profile-a': 'ready',
      'session-profile-b': 'ready',
    });
    await expect.poll(() => [...appliedSessionIds]).toEqual(expect.arrayContaining(['session-profile-a', 'session-profile-b']));
  });

  it('reports a successful old-member refresh as superseded when the session materializes current group truth', async () => {
    const harness = await buildGroupHomeOwnershipHarness();
    harness.setCanonicalGroupState('workB', 5);
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      json: async () => ({
        access_token: 'rotated-old-member-access',
        refresh_token: 'rotated-old-member-refresh',
        expires_in: 3600,
      }),
    })) as unknown as typeof fetch);

    const result = await harness.coordinator.refreshConnectedServiceCredentialForRuntimeAuthFailure({
      serviceId: 'claude-subscription',
      profileId: 'workA',
      sessionId: 'session-group-owner-a',
    });
    expect(result).toMatchObject({
      status: 'refreshed',
      runtimeAuthDisposition: 'superseded_by_current_group',
    });
  });

  it('keeps a shared group home stable across divergent-snapshot member sessions (no clobber, no restart loop)', async () => {
    const harness = await buildGroupHomeOwnershipHarness();

    // Group home holds the CANONICAL active profile's current token — correct content.
    await writeClaudeCodeCredentialsFile({
      claudeConfigDir: harness.groupConfigDir,
      payload: {
        claudeAiOauth: {
          accessToken: 'active-access',
          expiresAt: harness.now + 60 * 60_000,
          scopes: ['user:inference', 'user:profile', 'user:sessions:claude_code'],
        },
      },
      preserveNewerExistingCredential: false,
    });

    // Two refresh cycles: with a stale-snapshot session (claiming workB is active) present, the
    // pre-fix corridor rewrote the home to the snapshot account and requested a restart EVERY
    // cycle — the 2026-07-08 live restart loop. Canonical ownership must keep it untouched.
    await harness.coordinator.tickOnce();
    await harness.coordinator.tickOnce();

    const credential = JSON.parse(await readFile(join(harness.groupConfigDir, '.credentials.json'), 'utf8'));
    expect(credential.claudeAiOauth.accessToken).toBe('active-access');
    expect(harness.onAuthUpdated).not.toHaveBeenCalled();
  });

  it('repairs a stale shared group home with the CANONICAL active credential exactly once', async () => {
    const harness = await buildGroupHomeOwnershipHarness();

    // Group home holds a dead token matching NEITHER canonical active nor any snapshot.
    await writeClaudeCodeCredentialsFile({
      claudeConfigDir: harness.groupConfigDir,
      payload: {
        claudeAiOauth: {
          accessToken: 'dead-old-access',
          expiresAt: harness.now + 60 * 60_000,
          scopes: ['user:inference', 'user:profile', 'user:sessions:claude_code'],
        },
      },
      preserveNewerExistingCredential: false,
    });

    await checkAndHandOut(harness.coordinator);

    // The repair must write the group's CANONICAL active credential — never a snapshot's — and
    // must converge in ONE repair (no ping-pong between divergent-snapshot sessions).
    const credential = JSON.parse(await readFile(join(harness.groupConfigDir, '.credentials.json'), 'utf8'));
    expect(credential.claudeAiOauth.accessToken).toBe('active-access');
    expect(harness.onAuthUpdated).toHaveBeenCalledTimes(1);

    // A subsequent cycle must see the repaired home as fresh — no further writes or restarts.
    harness.onAuthUpdated.mockClear();
    await harness.coordinator.tickOnce();
    expect(harness.onAuthUpdated).not.toHaveBeenCalled();
  });

  it('hands a renewed credential to the remaining sessions when the pool moves during the hand-out', async () => {
    let movePool: (() => void) | null = null;
    // Read once per session, right after its pool state and before the shared home is written.
    const harness = await buildGroupHomeOwnershipHarness({ accountSettingsProvider: () => {
      movePool?.();
      movePool = null;
      return null;
    } });
    harness.setCanonicalGroupState('workA', 4);
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      json: async () => ({ access_token: 'renewed-access', refresh_token: 'renewed-refresh', expires_in: 3600 }),
    })) as unknown as typeof fetch);
    const sessionIds = ['hand-out-1', 'hand-out-2', 'hand-out-3'];
    sessionIds.forEach((sessionId, index) => harness.coordinator.registerSpawnTarget({
      pid: 127 + index, agentId: 'claude', sessionId, sessionDirectory: tmpdir(), materializationKey: sessionId,
      connectedServicesBindingsRaw: { v: 1, bindingsByServiceId: {
        'claude-subscription': { source: 'connected', selection: 'group', groupId: 'pool', profileId: 'workA' } } },
      connectedServiceSelectionsEnv: { [HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY]: JSON.stringify([{
        kind: 'group', serviceId: 'claude-subscription', groupId: 'pool', activeProfileId: 'workA', fallbackProfileId: 'workB', generation: 4 }]) },
    }));
    movePool = () => harness.setCanonicalGroupState('workB', 5);

    await harness.coordinator.refreshConnectedServiceCredentialForSpawnPreflight({
      serviceId: 'claude-subscription', profileId: 'workA', force: true });

    // Only the session being written at that moment is left to the pool's own switch.
    await vi.waitFor(() => expect(harness.onAuthUpdated.mock.calls
      .flatMap(([event]) => event.affectedTargets.map((target: { sessionId: string }) => target.sessionId)))
      .toEqual(['hand-out-2', 'hand-out-3']));
    const credential = JSON.parse(await readFile(join(harness.groupConfigDir, '.credentials.json'), 'utf8'));
    expect(credential.claudeAiOauth.accessToken).toBe('member-access');
  });

  it('uses the canonical active credential when distributing from a stale member binding', async () => {
    const harness = await buildGroupHomeOwnershipHarness();

    await writeClaudeCodeCredentialsFile({
      claudeConfigDir: harness.groupConfigDir,
      payload: {
        claudeAiOauth: {
          accessToken: 'dead-old-access',
          expiresAt: harness.now + 60 * 60_000,
          scopes: ['user:inference', 'user:profile', 'user:sessions:claude_code'],
        },
      },
      preserveNewerExistingCredential: false,
    });

    const rematerialize = harness.coordinator as unknown as {
      rematerializeTargetsForBindingDetailed(binding: Readonly<{
        serviceId: 'claude-subscription';
        profileId: string;
      }>): Promise<unknown>;
    };
    await rematerialize.rematerializeTargetsForBindingDetailed({
      serviceId: 'claude-subscription',
      profileId: 'workB',
    });

    const credential = JSON.parse(await readFile(join(harness.groupConfigDir, '.credentials.json'), 'utf8'));
    expect(credential.claudeAiOauth.accessToken).toBe('active-access');
    expect(harness.api.getConnectedServiceCredentialSealed).toHaveBeenCalledWith({
      serviceId: 'claude-subscription',
      profileId: 'workA',
    });
  });

  it('re-reads canonical group truth before a shared-home mutation', async () => {
    const harness = await buildGroupHomeOwnershipHarness();
    const coordinatorInternals = harness.coordinator as unknown as {
      resolveCanonicalGroupStateForRefresh(
        input: Readonly<{ serviceId: 'claude-subscription'; groupId: string }>,
        now: number,
      ): Promise<unknown>;
      rematerializeTargetsForBindingDetailed(binding: Readonly<{
        serviceId: 'claude-subscription';
        profileId: string;
      }>): Promise<unknown>;
    };

    await coordinatorInternals.resolveCanonicalGroupStateForRefresh({
      serviceId: 'claude-subscription',
      groupId: 'pool',
    }, harness.now);
    harness.setCanonicalGroupState('workB', 5);
    vi.mocked(harness.api.getConnectedServiceCredentialSealed).mockClear();

    await coordinatorInternals.rematerializeTargetsForBindingDetailed({
      serviceId: 'claude-subscription',
      profileId: 'workA',
    });

    const credential = JSON.parse(await readFile(join(harness.groupConfigDir, '.credentials.json'), 'utf8'));
    expect(credential.claudeAiOauth.accessToken).toBe('member-access');
    expect(harness.api.getConnectedServiceCredentialSealed).toHaveBeenCalledWith({
      serviceId: 'claude-subscription',
      profileId: 'workB',
    });
  });

  it('does not roll a pool home back when group truth changes after refresh credential resolution', async () => {
    const harness = await buildGroupHomeOwnershipHarness();
    const readCredential = vi.mocked(harness.api.getConnectedServiceCredentialSealed).getMockImplementation();
    if (!readCredential) throw new Error('Expected the Account API fixture');
    let switched = false;
    vi.mocked(harness.api.getConnectedServiceCredentialSealed).mockImplementation(async (input) => {
      const result = await readCredential(input);
      if (!switched && input.profileId === 'workA') {
        switched = true;
        harness.setCanonicalGroupState('workB', 5);
        // The Account API response arrives after another pool cutover published B.
        await writeClaudeCodeCredentialsFile({
          claudeConfigDir: harness.groupConfigDir,
          payload: { claudeAiOauth: {
            accessToken: 'member-access', expiresAt: harness.now + 60 * 60_000,
            scopes: ['user:inference', 'user:profile', 'user:sessions:claude_code'],
          } },
          preserveNewerExistingCredential: false,
        });
      }
      return result;
    });
    const rematerialize = harness.coordinator as unknown as {
      rematerializeTargetsForBindingDetailed(binding: Readonly<{
        serviceId: 'claude-subscription'; profileId: string;
      }>): Promise<unknown>;
    };
    await rematerialize.rematerializeTargetsForBindingDetailed({ serviceId: 'claude-subscription', profileId: 'workA' });
    const credential = JSON.parse(await readFile(join(harness.groupConfigDir, '.credentials.json'), 'utf8'));
    expect(credential.claudeAiOauth.accessToken).toBe('member-access');
  });

  describe('credentials refused by the provider and reported by running Sessions', () => {
    const sessionIds = ['session-group-owner-a', 'session-group-owner-b'];

    async function createRefusedSessions(options: Readonly<{ vendorSignedOut?: boolean; renewedForSeconds?: number; vendorAnswers?: Promise<void>;
      coordinator?: Partial<ConstructorParameters<typeof ConnectedServiceRefreshCoordinator>[0]> }> = {}) {
      const runtimeRegistry = new ConnectedServiceRuntimeRegistry();
      const harness = await buildGroupHomeOwnershipHarness({ runtimeRegistry, ...options.coordinator });
      const currentRevision = async () => {
        const stored = await harness.api.getConnectedServiceCredentialSealed({ serviceId: 'claude-subscription', profileId: 'workA' });
        if (!stored || !('credentialRevision' in stored) || !stored.credentialRevision) throw new Error('fixture');
        return stored.credentialRevision;
      };
      const issuedRevision = await currentRevision();
      const sessions = sessionIds.map((happySessionId, index) => ({ startedBy: 'daemon', pid: 127 + index, happySessionId }));
      for (const { pid, happySessionId } of sessions) {
        harness.coordinator.registerSpawnTarget({
          pid, agentId: 'claude', sessionId: happySessionId, sessionDirectory: tmpdir(), materializationKey: happySessionId,
          connectedServicesBindingsRaw: { v: 1, bindingsByServiceId: {
            'claude-subscription': { source: 'connected', selection: 'group', groupId: 'pool', profileId: 'workA' } } },
          connectedServiceSelectionsEnv: { [HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY]: JSON.stringify([{
            kind: 'group', serviceId: 'claude-subscription', groupId: 'pool', activeProfileId: 'workA',
            fallbackProfileId: 'workB', generation: 4, credentialRevision: issuedRevision }]) },
        });
      }
      // The vendor: every accepted renewal issues the next token and ends the one before it.
      const renewals = vi.fn();
      vi.stubGlobal('fetch', vi.fn(async (_input: unknown, init?: RequestInit) => {
        if (init?.method !== 'POST') return { ok: true, status: 200, json: async () => ({}) };
        renewals();
        const next = renewals.mock.calls.length;
        await options.vendorAnswers;
        if (options.vendorSignedOut) {
          return { ok: false, status: 400, text: async () => JSON.stringify({ error: 'invalid_grant' }), json: async () => ({ error: 'invalid_grant' }) };
        }
        return { ok: true, status: 200, json: async () => ({ access_token: `renewed-access-${next}`, refresh_token: `renewed-refresh-${next}`,
          scope: 'user:inference user:profile user:sessions:claude_code', expires_in: options.renewedForSeconds ?? 8 * 3_600 }) };
      }) as unknown as typeof fetch);

      const switchCore = createConnectedServiceSessionAuthSwitchCore();
      // A running Session takes the credential over only when it acknowledges the update.
      let acknowledges = false;
      const updatedSessions: string[] = [];
      harness.onAuthUpdated.mockImplementation(async (event: Readonly<{
        affectedTargets: ReadonlyArray<Readonly<{ sessionId?: string | null; runtimeIdentityKey: string }>>;
      }>) => {
        // As in the daemon, a Session takes an update under its own switch lock.
        for (const target of event.affectedTargets) {
          await switchCore.run({ sessionId: target.sessionId ?? '', reason: 'automatic_runtime_failure',
            execute: async () => { updatedSessions.push(target.sessionId ?? ''); } });
        }
        return { appliedRuntimeIdentityKeys: new Set(acknowledges ? event.affectedTargets.map((target) => target.runtimeIdentityKey) : []) };
      });
      const heldBinding = (sessionId: string) => runtimeRegistry.getBySessionId(sessionId)?.activeBindings
        .find((candidate) => candidate.serviceId === 'claude-subscription') ?? null;
      const switchAfterClassifiedFailure = vi.fn(async () => ({
        status: 'no_eligible_member' as const, generation: 4, groupExhausted: true as const, retryAtMs: null, excluded: [] }));
      const switchAttemptTracker = new ConnectedServiceRuntimeAuthSwitchAttemptTracker({ nowMs: () => harness.now, windowMs: 60_000 });
      const app = createDaemonControlApp({
        getChildren: () => sessions, machineId: 'machine', controlToken: 'token',
        stopSession: async () => ({ status: 'not_found' as const }),
        spawnSession: async () => ({ type: 'error', errorCode: SPAWN_SESSION_ERROR_CODES.UNEXPECTED, errorMessage: 'unused' }),
        requestShutdown: () => {}, onHappySessionWebhook: () => {},
        handleConnectedServiceRuntimeAuthFailure: async (input) => await handleConnectedServiceRuntimeAuthFailureForSession({
          ...input, getChildren: () => sessions, switchCoordinator: { switchAfterClassifiedFailure }, switchAttemptTracker, switchCore,
          credentialRefreshService: harness.coordinator,
          resolveRegisteredRuntimeAuthFailureSource: ({ sessionId }) => heldBinding(sessionId),
        }),
      });
      const reportRefusal = async (sessionId: string, known: Readonly<Record<string, unknown>>) => {
        const response = await app.inject({ method: 'POST', url: '/connected-service-runtime-auth/failure',
          headers: { 'x-happier-daemon-token': 'token' }, payload: { sessionId, classification: { kind: 'auth_expired',
            serviceId: 'claude-subscription', groupId: 'pool', profileId: 'workA', groupGeneration: 4, resetsAtMs: null,
            planType: null, rateLimits: null, source: 'structured_provider_error', ...known } } });
        return response.json();
      };
      // A Session start answers as soon as the credential is ready; wait for the hand-out behind it.
      const renew = async () => {
        const result = await harness.coordinator.refreshConnectedServiceCredentialForSpawnPreflight({
          serviceId: 'claude-subscription', profileId: 'workA', force: true });
        await vi.waitFor(() => expect(updatedSessions).toHaveLength(sessionIds.length));
        await new Promise((resolve) => setTimeout(resolve, 0));
        return result;
      };
      return { ...harness, app, renewals, issuedRevision, currentRevision, updatedSessions, heldBinding, reportRefusal, renew,
        switchAfterClassifiedFailure, switchCore, acknowledge: () => { acknowledges = true; } };
    }

    it.each([
      { evidence: 'credential revision', known: (issued: string) => ({ credentialRevision: issued }) },
      { evidence: 'token fingerprint', known: (issued: string) => ({ credentialRevision: issued,
        failingAccessTokenFingerprint: computeConnectedServiceAccessTokenFingerprint('active-access') }) },
      { evidence: 'nothing but the Session binding', known: () => ({}) },
    ])('hands the current credential to Sessions refused with its predecessor ($evidence)', async ({ known }) => {
      const h = await createRefusedSessions();
      try {
        expect((await h.renew()).status).toBe('refreshed');
        h.updatedSessions.length = 0;
        vi.mocked(h.api.updateConnectedServiceCredentialHealth).mockClear();
        h.acknowledge();

        const reports = await Promise.all(sessionIds.map((id) => h.reportRefusal(id, known(h.issuedRevision))));

        expect(h.renewals).toHaveBeenCalledTimes(1);
        expect(reports.map((report) => report.result?.status)).toEqual(['credential_refreshed', 'credential_refreshed']);
        expect([...h.updatedSessions].sort()).toEqual(sessionIds);
        const current = await h.currentRevision();
        expect(current).not.toBe(h.issuedRevision);
        expect(sessionIds.map((id) => h.heldBinding(id)?.credentialRevision)).toEqual([current, current]);
        expect(h.switchAfterClassifiedFailure).not.toHaveBeenCalled();
        for (const [update] of vi.mocked(h.api.updateConnectedServiceCredentialHealth).mock.calls) {
          expect(update.health.status).toBe('connected');
        }
      } finally { await h.app.close(); }
    });

    it('renews once when Sessions without token evidence are refused one after another', async () => {
      const h = await createRefusedSessions();
      try {
        expect((await h.reportRefusal(sessionIds[0]!, {})).result.status).toBe('credential_refreshed');
        h.acknowledge();
        expect((await h.reportRefusal(sessionIds[1]!, {})).result.status).toBe('credential_refreshed');
        expect(h.renewals).toHaveBeenCalledTimes(1);
        expect(h.switchAfterClassifiedFailure).not.toHaveBeenCalled();
      } finally { await h.app.close(); }
    });

    it('renews the current credential exactly once when both Sessions were refused with it', async () => {
      const h = await createRefusedSessions();
      try {
        h.acknowledge();
        const reports = await Promise.all(sessionIds.map((id) => h.reportRefusal(id, { credentialRevision: h.issuedRevision })));
        expect(reports.map((report) => report.result?.status)).toEqual(['credential_refreshed', 'credential_refreshed']);
        expect(h.renewals).toHaveBeenCalledTimes(1);
      } finally { await h.app.close(); }
    });

    it('keeps checking other accounts while the renewal of one account is still running', async () => {
      let vendorAnswers!: () => void;
      const logRefreshDiagnostic = vi.fn();
      const h = await createRefusedSessions({
        vendorAnswers: new Promise<void>((resolve) => { vendorAnswers = resolve; }),
        coordinator: { logRefreshDiagnostic, projectedPoolProfilesProvider: () => [{ serviceId: 'claude-subscription',
          profileId: 'workB', status: 'connected', expiresAt: 1_000_000 + 30_000, credentialRevision: null }] as never },
      });
      const renewal = h.renew();
      try {
        await vi.waitFor(() => expect(h.renewals).toHaveBeenCalled());
        let checked = false;
        const tick = h.coordinator.tickOnce().then(() => { checked = true; });
        await vi.waitFor(() => expect(checked).toBe(true), { timeout: 3_000 });
        expect(logRefreshDiagnostic).toHaveBeenCalledWith(expect.objectContaining({ profileId: 'workB', reason: 'scheduled' }));
        vendorAnswers();
        await Promise.all([tick, renewal]);
        expect(h.renewals).toHaveBeenCalledTimes(1);
      } finally { vendorAnswers(); await renewal; await h.app.close(); }
    });

    it.each([
      { handedOut: 'a renewed credential', refreshWindowMs: 2 * 3_600_000, renewals: 2 },
      { handedOut: 'the credential of a stale home', refreshWindowMs: 60_000, renewals: 0 },
    ])('checks the other accounts while $handedOut waits for a busy Session', async ({ refreshWindowMs, renewals }) => {
      const checkedProfiles: string[] = [];
      const h = await createRefusedSessions({ coordinator: {
        refreshWindowMs,
        logRefreshDiagnostic: (diagnostic) => { checkedProfiles.push(diagnostic.profileId); },
        projectedPoolProfilesProvider: () => [{ serviceId: 'claude-subscription',
          profileId: 'workB', status: 'connected', expiresAt: 1_000_000 + 30_000, credentialRevision: null }] as never,
        resolveLifecycleDescriptor: async () => ({ serviceIds: ['claude-subscription'], materializedHomeMaintenance: {
          hasStaleMaterializedHomeForBinding: async ({ binding }: { binding: { profileId: string } }) => binding.profileId === 'workA' } }) as never,
      } });
      let endSwitch!: () => void;
      const busy = h.switchCore.run({ sessionId: sessionIds[0]!, reason: 'manual',
        execute: () => new Promise<void>((resolve) => { endSwitch = resolve; }) });
      await vi.waitFor(() => expect(endSwitch).toBeTypeOf('function'));
      let checked = false;
      const tick = h.coordinator.tickOnce().then(() => { checked = true; });
      try {
        await vi.waitFor(() => expect(checked).toBe(true), { timeout: 3_000 });
        await vi.waitFor(() => expect(checkedProfiles).toContain('workB'), { timeout: 3_000 });
        expect(h.renewals).toHaveBeenCalledTimes(renewals);
        expect(h.updatedSessions).not.toContain(sessionIds[0]);
        await h.coordinator.tickOnce();
        expect(h.renewals).toHaveBeenCalledTimes(renewals);
        endSwitch();
        await vi.waitFor(() => expect([...h.updatedSessions].sort()).toEqual(expect.arrayContaining(sessionIds)));
      } finally { endSwitch(); await Promise.all([busy, tick]); await h.app.close(); }
    });

    it('hands a credential out again at the next check when the first hand-out failed', async () => {
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
      const h = await createRefusedSessions({ coordinator: {
        resolveLifecycleDescriptor: async () => ({ serviceIds: ['claude-subscription'], materializedHomeMaintenance: {
          hasStaleMaterializedHomeForBinding: async ({ binding }: { binding: { profileId: string } }) => binding.profileId === 'workA' } }) as never,
      } });
      h.onAuthUpdated.mockImplementationOnce(async () => { throw new Error('hand-out failed'); });
      try {
        await checkAndHandOut(h.coordinator);
        expect(warn).toHaveBeenCalledWith(expect.stringContaining('could not be applied'), expect.anything());
        expect(h.updatedSessions).toEqual([]);
        await checkAndHandOut(h.coordinator);
        expect([...h.updatedSessions].sort()).toEqual(sessionIds);
        expect(h.renewals).not.toHaveBeenCalled();
      } finally { warn.mockRestore(); await h.app.close(); }
    });

    it('still renews an ending credential for a Session start while another Session takes it over', async () => {
      const h = await createRefusedSessions({ renewedForSeconds: 30 });
      try {
        await h.renew();
        h.acknowledge();
        const [, start] = await Promise.all([
          h.coordinator.refreshConnectedServiceCredentialForRuntimeAuthFailure({ serviceId: 'claude-subscription',
            profileId: 'workA', sessionId: sessionIds[0]!, refusedCredential: { credentialRevision: h.issuedRevision } }),
          h.coordinator.refreshConnectedServiceCredentialForSpawnPreflight({ serviceId: 'claude-subscription', profileId: 'workA' }),
        ]);
        expect(h.renewals).toHaveBeenCalledTimes(2);
        expect(start.credential?.oauth?.accessToken).toBe('renewed-access-2');
      } finally { await h.app.close(); }
    });

    it('still asks to sign in again when the vendor ended the account', async () => {
      const h = await createRefusedSessions({ vendorSignedOut: true });
      try {
        const report = await h.reportRefusal(sessionIds[0]!, { credentialRevision: h.issuedRevision });
        expect(h.renewals).toHaveBeenCalledTimes(1);
        expect(report.result).toMatchObject({ status: 'recovery_action_required', action: { kind: 'reconnect_profile' } });
        expect(h.api.updateConnectedServiceCredentialHealth).toHaveBeenCalledWith(expect.objectContaining({
          health: expect.objectContaining({ status: 'needs_reauth', reconnectRequired: true }) }));
      } finally { await h.app.close(); }
    });
  });

  it('reports runtime-auth refresh as failed when the failing active Claude home cannot be rematerialized', async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-runtime-auth-remat-blocked-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-server-runtime-auth-remat-blocked-'));
    const sourceHomeDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-source-home-blocked-'));

    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    if (credentials.encryption.type !== 'legacy') throw new Error('fixture');

    const now = 1_000_000;
    const record = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'claude-subscription',
      profileId: 'work',
      kind: 'oauth',
      expiresAt: now + 10 * 60_000,
      oauth: {
        accessToken: 'old-access',
        refreshToken: 'old-refresh',
        idToken: null,
        scope: 'user:inference user:profile user:sessions:claude_code',
        tokenType: 'Bearer',
        providerAccountId: 'acct',
        providerEmail: 'user@example.com',
      },
    });

    let sealedCiphertext = sealAccountScopedBlobCiphertext({
      kind: 'connected_service_credential',
      material: { type: 'legacy', secret: credentials.encryption.secret },
      payload: record,
      randomBytes: (length) => randomBytes(length),
    });
    const updateConnectedServiceCredentialHealth = vi.fn(async () => {});
    const api = {
      getConnectedServiceCredentialSealed: vi.fn(async () => ({
        sealed: { format: 'account_scoped_v1' as const, ciphertext: sealedCiphertext },
        metadata: {
          kind: 'oauth',
          providerEmail: 'user@example.com',
          providerAccountId: 'acct',
          expiresAt: now + 10 * 60_000,
        },
      })),
      acquireConnectedServiceRefreshLease: vi.fn(async () => ({ acquired: true, leaseUntil: now + 60_000 })),
      registerConnectedServiceCredentialSealed: vi.fn(async (params: { sealed: { ciphertext: string } }) => {
        sealedCiphertext = params.sealed.ciphertext;
      }),
      updateConnectedServiceCredentialHealth,
    } as unknown as ApiClient;
    completeCredentialAuthorityBoundaryFixture(api);

    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      json: async () => ({
        access_token: 'runtime-access-without-claude-code',
        refresh_token: 'runtime-refresh',
        // Missing user:sessions:claude_code must block active-home rematerialization.
        scope: 'user:inference user:profile',
        expires_in: 3600,
      }),
    })) as unknown as typeof fetch);

    const onAuthUpdated = vi.fn();
    const runtimeRegistry = new ConnectedServiceRuntimeRegistry();
    const adoptCredentialRevision = vi.spyOn(runtimeRegistry, 'adoptCredentialRevisionForProfile');
    const coordinator = new ConnectedServiceRefreshCoordinator({
      api,
      credentials,
      machineIdProvider: () => 'machine-1',
      activeServerDir,
      baseDir,
      refreshWindowMs: 60_000,
      refreshLeaseMs: 30_000,
      now: () => now,
      processEnv: { HOME: sourceHomeDir },
      onAuthUpdated,
      runtimeRegistry,
    });

    coordinator.registerSpawnTarget({
      pid: 125,
      agentId: 'claude',
      sessionId: 'sess_1',
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: { 'claude-subscription': { source: 'connected', profileId: 'work' } },
      },
      materializationKey: 'session-claude-runtime-refresh',
    });

    const result = await coordinator.refreshConnectedServiceCredentialForRuntimeAuthFailure({
      serviceId: 'claude-subscription',
      profileId: 'work',
      sessionId: 'sess_1',
    });

    expect(result).toEqual(expect.objectContaining({
      status: 'refresh_failed',
      diagnostic: expect.objectContaining({
        serviceId: 'claude-subscription',
        profileId: 'work',
        reason: 'runtime_auth_failure',
        status: 'refresh_failed',
        category: 'provider_403',
        providerStatus: 403,
        providerErrorCode: 'claude_subscription_missing_claude_code_scope',
      }),
    }));
    expect(onAuthUpdated).not.toHaveBeenCalled();
    expect(adoptCredentialRevision).not.toHaveBeenCalled();
    expect(updateConnectedServiceCredentialHealth).toHaveBeenLastCalledWith({
      serviceId: 'claude-subscription',
      profileId: 'work',
      health: expect.objectContaining({
        v: 1,
        status: 'needs_reauth',
        reconnectRequired: true,
        lastRefreshFailureKind: 'provider_403',
        providerHttpStatus: 403,
        providerErrorCode: 'claude_subscription_missing_claude_code_scope',
      }),
    });
  });

  it('reports runtime-auth refresh as failed when the requested live session has no registered rematerialization target', async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-runtime-auth-missing-target-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-server-runtime-auth-missing-target-'));

    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    if (credentials.encryption.type !== 'legacy') throw new Error('fixture');

    const now = 1_000_000;
    const record = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'openai-codex',
      profileId: 'primary',
      kind: 'oauth',
      expiresAt: now - 1_000,
      oauth: {
        accessToken: 'old-access',
        refreshToken: 'old-refresh',
        idToken: null,
        scope: null,
        tokenType: 'Bearer',
        providerAccountId: 'acct',
        providerEmail: 'user@example.com',
      },
    });

    let sealedCiphertext = sealAccountScopedBlobCiphertext({
      kind: 'connected_service_credential',
      material: { type: 'legacy', secret: credentials.encryption.secret },
      payload: record,
      randomBytes: (length) => randomBytes(length),
    });
    const updateConnectedServiceCredentialHealth = vi.fn(async () => {});
    const api = {
      getConnectedServiceCredentialSealed: vi.fn(async () => ({
        sealed: { format: 'account_scoped_v1' as const, ciphertext: sealedCiphertext },
        metadata: {
          kind: 'oauth',
          providerEmail: 'user@example.com',
          providerAccountId: 'acct',
          expiresAt: now - 1_000,
        },
      })),
      acquireConnectedServiceRefreshLease: vi.fn(async () => ({ acquired: true, leaseUntil: now + 60_000 })),
      registerConnectedServiceCredentialSealed: vi.fn(async (params: { sealed: { ciphertext: string } }) => {
        sealedCiphertext = params.sealed.ciphertext;
      }),
      updateConnectedServiceCredentialHealth,
    } as unknown as ApiClient;
    completeCredentialAuthorityBoundaryFixture(api);

    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      json: async () => ({
        access_token: 'new-access',
        refresh_token: 'new-refresh',
        expires_in: 3600,
      }),
    })) as unknown as typeof fetch);

    const onAuthUpdated = vi.fn();
    const coordinator = new ConnectedServiceRefreshCoordinator({
      api,
      credentials,
      machineIdProvider: () => 'machine-1',
      activeServerDir,
      baseDir,
      refreshWindowMs: 60_000,
      refreshLeaseMs: 30_000,
      now: () => now,
      onAuthUpdated,
    });

    coordinator.registerSpawnTarget({
      pid: 125,
      agentId: 'codex',
      sessionId: 'sess_other',
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: { 'openai-codex': { source: 'connected', profileId: 'primary' } },
      },
      materializationKey: 'session-codex-runtime-refresh',
    });

    const result = await coordinator.refreshConnectedServiceCredentialForRuntimeAuthFailure({
      serviceId: 'openai-codex',
      profileId: 'primary',
      sessionId: 'sess_missing',
    });

    expect(result).toEqual(expect.objectContaining({
      status: 'refresh_failed',
      diagnostic: expect.objectContaining({
        serviceId: 'openai-codex',
        profileId: 'primary',
        reason: 'runtime_auth_failure',
        status: 'refresh_failed',
        category: 'unknown',
        providerErrorCode: 'runtime_auth_target_not_registered',
      }),
    }));
    // RR-1: the rotation itself distributes BY CONSTRUCTION, so the OTHER registered target for
    // this binding is redistributed + notified even though the REQUESTED session (which has no
    // registered target) still gets the failure result above.
    expect(onAuthUpdated).toHaveBeenCalledWith(expect.objectContaining({
      binding: expect.objectContaining({ serviceId: 'openai-codex', profileId: 'primary' }),
      trigger: 'refresh_triggered_restart',
    }));
    expect(updateConnectedServiceCredentialHealth).toHaveBeenLastCalledWith({
      serviceId: 'openai-codex',
      profileId: 'primary',
      health: expect.objectContaining({
        v: 1,
        status: 'refresh_failed_retryable',
        reconnectRequired: false,
        lastRefreshFailureKind: 'unknown',
        providerErrorCode: 'runtime_auth_target_not_registered',
      }),
    });
  });

  it('does not restart affected Claude targets when external credential rematerialization is blocking', async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-external-update-blocked-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-server-external-update-blocked-'));

    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    if (credentials.encryption.type !== 'legacy') throw new Error('fixture');

    const now = 1_000_000;
    const record = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'claude-subscription',
      profileId: 'work',
      kind: 'oauth',
      expiresAt: now + 3_600_000,
      oauth: {
        accessToken: 'narrow-access',
        refreshToken: 'narrow-refresh',
        idToken: null,
        scope: 'user:inference',
        tokenType: 'Bearer',
        providerAccountId: 'acct',
        providerEmail: 'user@example.com',
      },
    });

    const sealedCiphertext = sealAccountScopedBlobCiphertext({
      kind: 'connected_service_credential',
      material: { type: 'legacy', secret: credentials.encryption.secret },
      payload: record,
      randomBytes: (length) => randomBytes(length),
    });
    const updateConnectedServiceCredentialHealth = vi.fn(async () => {});
    const api = {
      getConnectedServiceCredentialSealed: vi.fn(async () => ({
        sealed: { format: 'account_scoped_v1' as const, ciphertext: sealedCiphertext },
        metadata: {
          kind: 'oauth',
          providerEmail: 'user@example.com',
          providerAccountId: 'acct',
          expiresAt: now + 3_600_000,
        },
      })),
      updateConnectedServiceCredentialHealth,
    } as unknown as ApiClient;
    completeCredentialAuthorityBoundaryFixture(api);

    const onAuthUpdated = vi.fn();
    const coordinator = new ConnectedServiceRefreshCoordinator({
      api,
      credentials,
      machineIdProvider: () => 'machine-1',
      activeServerDir,
      baseDir,
      refreshWindowMs: 60_000,
      refreshLeaseMs: 30_000,
      now: () => now,
      onAuthUpdated,
    });

    coordinator.registerSpawnTarget({
      pid: 123,
      agentId: 'claude',
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: { 'claude-subscription': { source: 'connected', profileId: 'work' } },
      },
      materializationKey: 'session-claude',
    });

    const externalUpdate = coordinator as unknown as {
      handleExternalCredentialUpdate?: (input: Readonly<{ serviceId: 'claude-subscription'; profileId: string }>) => Promise<void>;
    };
    expect(externalUpdate.handleExternalCredentialUpdate).toBeTypeOf('function');

    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    try {
      await externalUpdate.handleExternalCredentialUpdate!(
        revisionedExternalCredentialUpdate('claude-subscription', 'work'),
      );
      expect(warn).toHaveBeenCalledWith(
        '[DAEMON RUN] Connected-service rematerialization blocked; skipping auth-update restart',
        expect.objectContaining({
          serviceId: 'claude-subscription',
          profileId: 'work',
          agentId: 'claude',
          materializationCode: 'claude_subscription_missing_claude_code_scope',
        }),
      );
    } finally {
      warn.mockRestore();
    }

    expect(onAuthUpdated).not.toHaveBeenCalled();
    expect(updateConnectedServiceCredentialHealth).toHaveBeenCalledWith({
      serviceId: 'claude-subscription',
      profileId: 'work',
      health: expect.objectContaining({
        v: 1,
        status: 'needs_reauth',
        reconnectRequired: true,
        lastRefreshAttemptAt: now,
        lastRefreshFailureAt: now,
        lastRefreshFailureKind: 'provider_403',
        providerHttpStatus: 403,
        providerErrorCode: 'claude_subscription_missing_claude_code_scope',
      }),
    });
    expect(JSON.stringify(updateConnectedServiceCredentialHealth.mock.calls)).not.toContain('narrow-refresh');
  });

  it('does not restart a multi-service target when any rematerialized binding is blocking', async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-external-update-multi-blocked-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-server-external-update-multi-blocked-'));

    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    if (credentials.encryption.type !== 'legacy') throw new Error('fixture');
    const legacySecret = credentials.encryption.secret;

    const now = 1_000_000;
    const codexRecord = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'openai-codex',
      profileId: 'work',
      kind: 'oauth',
      expiresAt: now + 3_600_000,
      oauth: {
        accessToken: 'codex-access',
        refreshToken: 'codex-refresh',
        idToken: null,
        scope: null,
        tokenType: null,
        providerAccountId: 'codex-acct',
        providerEmail: null,
      },
    });
    const claudeRecord = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'claude-subscription',
      profileId: 'claude-work',
      kind: 'oauth',
      expiresAt: now + 3_600_000,
      oauth: {
        accessToken: 'claude-narrow-access',
        refreshToken: 'claude-narrow-refresh',
        idToken: null,
        scope: 'user:inference',
        tokenType: 'Bearer',
        providerAccountId: 'claude-acct',
        providerEmail: null,
      },
    });
    const seal = (payload: typeof codexRecord | typeof claudeRecord) => sealAccountScopedBlobCiphertext({
      kind: 'connected_service_credential',
      material: { type: 'legacy', secret: legacySecret },
      payload,
      randomBytes: (length) => randomBytes(length),
    });
    const ciphertextByKey = new Map([
      ['openai-codex/work', seal(codexRecord)],
      ['claude-subscription/claude-work', seal(claudeRecord)],
    ]);
    const updateConnectedServiceCredentialHealth = vi.fn(async () => {});
    const api = {
      getConnectedServiceCredentialSealed: vi.fn(async (params: { serviceId: string; profileId: string }) => {
        const ciphertext = ciphertextByKey.get(`${params.serviceId}/${params.profileId}`);
        if (!ciphertext) return null;
        const record = params.serviceId === 'openai-codex' ? codexRecord : claudeRecord;
        return {
          sealed: { format: 'account_scoped_v1' as const, ciphertext },
          metadata: {
            kind: 'oauth',
            providerEmail: null,
            providerAccountId: record.kind === 'oauth' ? record.oauth.providerAccountId : null,
            expiresAt: record.expiresAt,
          },
        };
      }),
      updateConnectedServiceCredentialHealth,
    } as unknown as ApiClient;
    completeCredentialAuthorityBoundaryFixture(api);

    const onAuthUpdated = vi.fn();
    const coordinator = new ConnectedServiceRefreshCoordinator({
      api,
      credentials,
      machineIdProvider: () => 'machine-1',
      activeServerDir,
      baseDir,
      refreshWindowMs: 60_000,
      refreshLeaseMs: 30_000,
      now: () => now,
      onAuthUpdated,
    });

    coordinator.registerSpawnTarget({
      pid: 123,
      agentId: 'claude',
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: {
          'openai-codex': { source: 'connected', profileId: 'work' },
          'claude-subscription': { source: 'connected', profileId: 'claude-work' },
        },
      },
      materializationKey: 'session-claude',
    });

    const externalUpdate = coordinator as unknown as {
      handleExternalCredentialUpdate?: (input: Readonly<{ serviceId: 'openai-codex'; profileId: string }>) => Promise<void>;
    };
    expect(externalUpdate.handleExternalCredentialUpdate).toBeTypeOf('function');

    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    try {
      await externalUpdate.handleExternalCredentialUpdate!(
        revisionedExternalCredentialUpdate('openai-codex', 'work'),
      );
    } finally {
      warn.mockRestore();
    }

    expect(onAuthUpdated).not.toHaveBeenCalled();
    expect(updateConnectedServiceCredentialHealth).toHaveBeenCalledWith({
      serviceId: 'claude-subscription',
      profileId: 'claude-work',
      health: expect.objectContaining({
        v: 1,
        status: 'needs_reauth',
        reconnectRequired: true,
        providerErrorCode: 'claude_subscription_missing_claude_code_scope',
      }),
    });
    expect(JSON.stringify(updateConnectedServiceCredentialHealth.mock.calls)).not.toContain('claude-narrow-refresh');
  });

  it('clears a stale id token but preserves friendly account email when the refresh response omits id_token', async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-refresh-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-server-refresh-'));

    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    if (credentials.encryption.type !== 'legacy') throw new Error('fixture');

    const now = 1_000_000;
    const record = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'openai-codex',
      profileId: 'work',
      kind: 'oauth',
      expiresAt: now + 30_000,
      oauth: {
        accessToken: 'old-access',
        refreshToken: 'old-refresh',
        idToken: 'stale-id-token',
        scope: null,
        tokenType: null,
        providerAccountId: 'acct',
        providerEmail: 'known-user@example.test',
      },
    });

    let sealedCiphertext = sealAccountScopedBlobCiphertext({
      kind: 'connected_service_credential',
      material: { type: 'legacy', secret: credentials.encryption.secret },
      payload: record,
      randomBytes: (length) => randomBytes(length),
    });

    const api = {
      getConnectedServiceCredentialSealed: vi.fn(async () => ({
        sealed: { format: 'account_scoped_v1', ciphertext: sealedCiphertext },
        metadata: { kind: 'oauth', providerEmail: 'known-user@example.test', providerAccountId: 'acct', expiresAt: now + 30_000 },
      })),
      acquireConnectedServiceRefreshLease: vi.fn(async () => ({ acquired: true, leaseUntil: now + 60_000 })),
      registerConnectedServiceCredentialSealed: vi.fn(async (params: { sealed: { ciphertext: string } }) => {
        sealedCiphertext = params.sealed.ciphertext;
      }),
    } as unknown as ApiClient;
    completeCredentialAuthorityBoundaryFixture(api);

    const fetchMock = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        access_token: 'new-access',
        refresh_token: 'new-refresh',
        expires_in: 3600,
      }),
    }));
    vi.stubGlobal('fetch', fetchMock as unknown as typeof fetch);

    const coordinator = new ConnectedServiceRefreshCoordinator({
      api,
      credentials,
      machineIdProvider: () => 'machine-1',
      activeServerDir,
      baseDir,
      refreshWindowMs: 60_000,
      refreshLeaseMs: 30_000,
      now: () => now,
    });

    coordinator.registerSpawnTarget({
      pid: 123,
      agentId: 'codex',
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: { 'openai-codex': { source: 'connected', profileId: 'work' } },
      },
      materializationKey: 'session-1',
    });

    await coordinator.tickOnce();

    const opened = openConnectedServiceCredentialCiphertext({
      material: { type: 'legacy', secret: credentials.encryption.secret },
      ciphertext: sealedCiphertext,
    });
    expect(opened?.value).toMatchObject({
      kind: 'oauth',
      oauth: expect.objectContaining({
        accessToken: 'new-access',
        refreshToken: 'new-refresh',
        idToken: null,
        providerEmail: 'known-user@example.test',
      }),
    });
  });

  it.each([false, true])('refreshes Codex bridge tokens without rolling back a superseding pool cutover (cutover=%s)', async (cutover) => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-refresh-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-server-refresh-'));

    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    if (credentials.encryption.type !== 'legacy') throw new Error('fixture');

    const now = 1_000_000;
    const record = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'openai-codex',
      profileId: 'backup',
      kind: 'oauth',
      expiresAt: now + 90_000,
      oauth: {
        accessToken: 'old-access',
        refreshToken: 'old-refresh',
        idToken: 'old-id',
        scope: null,
        tokenType: 'Bearer',
        providerAccountId: 'chatgpt-account',
        providerEmail: 'alice@example.com',
      },
    });

    let sealedCiphertext = sealAccountScopedBlobCiphertext({
      kind: 'connected_service_credential',
      material: { type: 'legacy', secret: credentials.encryption.secret },
      payload: record,
      randomBytes: (length) => randomBytes(length),
    });

    let groupReads = 0;
    let superseded = false;
    const codexHome = resolveCodexHomeForMaterialization(activeServerDir, { kind: 'group', groupId: 'main' });
    const api = {
      getConnectedServiceCredentialSealed: vi.fn(async () => {
        if (cutover && !superseded && groupReads >= 3) {
          // Real Account HTTP response boundary: the bridge's post-rotation distribution captured
          // A, then another pool cutover published B before the under-lock currentness read.
          superseded = true;
          await mkdir(codexHome, { recursive: true });
          await writeFile(join(codexHome, 'auth.json'), JSON.stringify({
            access_token: 'current-pool-access', refresh_token: 'current-pool-refresh',
          }));
        }
        return {
          sealed: { format: 'account_scoped_v1', ciphertext: sealedCiphertext },
          metadata: { kind: 'oauth', providerEmail: 'alice@example.com', providerAccountId: 'chatgpt-account', expiresAt: now + 90_000 },
        };
      }),
      acquireConnectedServiceRefreshLease: vi.fn(async () => ({ acquired: true, leaseUntil: now + 60_000 })),
      registerConnectedServiceCredentialSealed: vi.fn(async (params: { sealed: { ciphertext: string } }) => {
        sealedCiphertext = params.sealed.ciphertext;
      }),
      // Canonical group state matches the bridge request and registered target.
      getConnectedServiceAuthGroup: vi.fn(async () => {
        groupReads += 1;
        return {
          serviceId: 'openai-codex',
          groupId: 'main',
          activeProfileId: superseded ? 'current' : 'backup',
          generation: superseded ? 8 : 7,
        };
      }),
    } as unknown as ApiClient;
    completeCredentialAuthorityBoundaryFixture(api);

    const fetchMock = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        access_token: 'new-access',
        refresh_token: 'rotated-refresh',
        id_token: 'new-id',
        expires_in: 3600,
      }),
    }));
    vi.stubGlobal('fetch', fetchMock as unknown as typeof fetch);

    const coordinator = new ConnectedServiceRefreshCoordinator({
      api,
      credentials,
      machineIdProvider: () => 'machine-1',
      ownerIdProvider: () => 'machine-1:daemon-a',
      activeServerDir,
      baseDir,
      refreshWindowMs: 60_000,
      refreshLeaseMs: 30_000,
      now: () => now,
    });
    const selection = {
      kind: 'group' as const,
      serviceId: 'openai-codex' as const,
      groupId: 'main',
      activeProfileId: 'backup',
      fallbackProfileId: 'work',
      generation: 7,
      credentialRevision: 'csr_0000000000000000000000',
    };
    coordinator.registerSpawnTarget({
      pid: 122,
      agentId: 'codex',
      sessionId: 'happy-session-bridge-group',
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: {
          'openai-codex': {
            source: 'connected',
            selection: 'group',
            groupId: 'main',
            profileId: 'work',
          },
        },
      },
      connectedServiceSelectionsEnv: {
        [HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY]: JSON.stringify([selection]),
      },
      materializationKey: 'openai-codex-refresh-backup',
    });
    const request = {
      sessionId: 'happy-session-bridge-group',
      selection,
      chatgptPlanType: 'plus',
      // Exercise the rotation path explicitly (F6: rotation now requires near-expiry OR force).
      forceRefresh: true,
    };
    const refresh = coordinator.refreshOpenAiCodexChatGptTokensForBridge(request);
    if (cutover) {
      await expect(refresh).rejects.toMatchObject({ name: 'ConnectedServiceBridgeSelectionAuthorizationError' });
    } else {
      const result = await refresh;
      expect(result).toEqual({
        accessToken: 'new-access',
        chatgptAccountId: 'chatgpt-account',
        chatgptPlanType: 'plus',
        credentialRevision: 'csr_0000000000000000000001',
        selection: { kind: 'group', serviceId: 'openai-codex', groupId: 'main',
          activeProfileId: 'backup', fallbackProfileId: 'work', generation: 7 },
      });
      expect(result).not.toHaveProperty('refreshToken');
    }
    expect(api.acquireConnectedServiceRefreshLease).toHaveBeenCalledWith({
      serviceId: 'openai-codex',
      profileId: 'backup',
      machineId: 'machine-1',
      ownerId: 'machine-1:daemon-a',
      leaseMs: 30_000,
      expectedCredentialRevision: expect.any(String),
    });

    const opened = openConnectedServiceCredentialCiphertext({
      material: { type: 'legacy', secret: credentials.encryption.secret },
      ciphertext: sealedCiphertext,
    });
    expect(opened?.value).toMatchObject({
      kind: 'oauth',
      oauth: expect.objectContaining({
        accessToken: 'new-access',
        refreshToken: 'rotated-refresh',
      }),
    });

    const auth = JSON.parse(await readFile(join(codexHome, 'auth.json'), 'utf8'));
    expect(superseded).toBe(cutover);
    expect(auth.access_token).toBe(cutover ? 'current-pool-access' : 'new-access');
    expect(auth.refresh_token).toBe(cutover ? 'current-pool-refresh' : 'rotated-refresh');
  });

  it('refreshes Codex bridge tokens into the selected stable profile home', async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-refresh-bridge-target-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-server-refresh-bridge-target-'));

    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    if (credentials.encryption.type !== 'legacy') throw new Error('fixture');

    const now = 1_000_000;
    const record = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'openai-codex',
      profileId: 'work',
      kind: 'oauth',
      expiresAt: now + 90_000,
      oauth: {
        accessToken: 'old-access',
        refreshToken: 'old-refresh',
        idToken: 'old-id',
        scope: null,
        tokenType: 'Bearer',
        providerAccountId: 'chatgpt-account',
        providerEmail: 'alice@example.com',
      },
    });

    let sealedCiphertext = sealAccountScopedBlobCiphertext({
      kind: 'connected_service_credential',
      material: { type: 'legacy', secret: credentials.encryption.secret },
      payload: record,
      randomBytes: (length) => randomBytes(length),
    });

    const api = {
      getConnectedServiceCredentialSealed: vi.fn(async () => ({
        sealed: { format: 'account_scoped_v1', ciphertext: sealedCiphertext },
        metadata: { kind: 'oauth', providerEmail: 'alice@example.com', providerAccountId: 'chatgpt-account', expiresAt: now + 90_000 },
      })),
      acquireConnectedServiceRefreshLease: vi.fn(async () => ({ acquired: true, leaseUntil: now + 60_000 })),
      registerConnectedServiceCredentialSealed: vi.fn(async (params: { sealed: { ciphertext: string } }) => {
        sealedCiphertext = params.sealed.ciphertext;
      }),
    } as unknown as ApiClient;
    completeCredentialAuthorityBoundaryFixture(api);

    const fetchMock = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        access_token: 'new-access',
        refresh_token: 'rotated-refresh',
        id_token: 'new-id',
        expires_in: 3600,
      }),
    }));
    vi.stubGlobal('fetch', fetchMock as unknown as typeof fetch);

    const coordinator = new ConnectedServiceRefreshCoordinator({
      api,
      credentials,
      machineIdProvider: () => 'machine-1',
      ownerIdProvider: () => 'machine-1:daemon-a',
      activeServerDir,
      baseDir,
      refreshWindowMs: 60_000,
      refreshLeaseMs: 30_000,
      now: () => now,
    });

    coordinator.registerSpawnTarget({
      pid: 123,
      agentId: 'codex',
      sessionId: 'happy-session-bridge',
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: { 'openai-codex': { source: 'connected', profileId: 'work' } },
      },
      materializationKey: 'session-bridge',
    });

    const request = {
      sessionId: 'happy-session-bridge',
      selection: {
        kind: 'profile' as const,
        serviceId: 'openai-codex' as const,
        profileId: 'work',
      },
      chatgptPlanType: 'team',
      forceRefresh: true,
    };

    const result = await coordinator.refreshOpenAiCodexChatGptTokensForBridge(request);

    expect(result).toEqual({
      accessToken: 'new-access',
      chatgptAccountId: 'chatgpt-account',
      chatgptPlanType: 'team',
      credentialRevision: 'csr_0000000000000000000001',
      selection: { kind: 'profile', serviceId: 'openai-codex', profileId: 'work' },
    });
    const activeCodexHome = resolveCodexHomeForMaterialization(activeServerDir);
    const activeAuth = JSON.parse(await readFile(join(activeCodexHome, 'auth.json'), 'utf8'));
    expect(activeAuth.access_token).toBe('new-access');
    expect(activeAuth.refresh_token).toBe('rotated-refresh');
    await expect(lstat(join(baseDir, normalizeMaterializationKeyForPath('openai-codex-refresh-work'), 'codex', 'codex-home'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('returns the CURRENT Codex access token without rotating when valid and forceRefresh is not set (F6)', async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-refresh-bridge-noforce-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-server-refresh-bridge-noforce-'));
    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(11) },
    } satisfies Credentials;
    if (credentials.encryption.type !== 'legacy') throw new Error('fixture');

    const now = 1_000_000;
    const record = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'openai-codex',
      profileId: 'work',
      kind: 'oauth',
      // Far from expiry vs refreshWindowMs below — must NOT rotate the single-use refresh token.
      expiresAt: now + 60 * 60_000,
      oauth: {
        accessToken: 'current-codex-access',
        refreshToken: 'current-codex-refresh-MUST-NOT-ROTATE',
        idToken: 'id',
        scope: null,
        tokenType: 'Bearer',
        providerAccountId: 'chatgpt-account',
        providerEmail: 'alice@example.com',
      },
    });
    const sealed = sealAccountScopedBlobCiphertext({
      kind: 'connected_service_credential',
      material: { type: 'legacy', secret: credentials.encryption.secret },
      payload: record,
      randomBytes: (length) => randomBytes(length),
    });
    const acquireLease = vi.fn(async () => ({ acquired: true, leaseUntil: now + 60_000 }));
    const registerSealed = vi.fn(async () => {});
    const api = {
      getConnectedServiceCredentialSealed: vi.fn(async () => ({
        sealed: { format: 'account_scoped_v1', ciphertext: sealed },
        metadata: { kind: 'oauth', providerEmail: 'alice@example.com', providerAccountId: 'chatgpt-account', expiresAt: now + 60 * 60_000 },
      })),
      acquireConnectedServiceRefreshLease: acquireLease,
      registerConnectedServiceCredentialSealed: registerSealed,
    } as unknown as ApiClient;
    completeCredentialAuthorityBoundaryFixture(api);
    const fetchMock = vi.fn(async () => { throw new Error('must not refresh a still-valid token'); });
    vi.stubGlobal('fetch', fetchMock as unknown as typeof fetch);

    const coordinator = new ConnectedServiceRefreshCoordinator({
      api,
      credentials,
      machineIdProvider: () => 'machine-1',
      ownerIdProvider: () => 'machine-1:daemon-a',
      activeServerDir,
      baseDir,
      refreshWindowMs: 5 * 60_000,
      refreshLeaseMs: 30_000,
      now: () => now,
    });
    coordinator.registerSpawnTarget({
      pid: 124,
      agentId: 'codex',
      sessionId: 'happy-session-bridge-noforce',
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: { 'openai-codex': { source: 'connected', profileId: 'work' } },
      },
      materializationKey: 'happy-session-bridge-noforce',
    });

    const request = {
      sessionId: 'happy-session-bridge-noforce',
      selection: { kind: 'profile' as const, serviceId: 'openai-codex' as const, profileId: 'work' },
      chatgptPlanType: 'plus',
      forceRefresh: false,
    };

    const result = await coordinator.refreshOpenAiCodexChatGptTokensForBridge(request);

    expect(result).toEqual({
      accessToken: 'current-codex-access',
      chatgptAccountId: 'chatgpt-account',
      chatgptPlanType: 'plus',
      credentialRevision: 'csr_abcdefghijklmnopqrstuv',
      selection: { kind: 'profile', serviceId: 'openai-codex', profileId: 'work' },
    });
    // No provider refresh, no lease, no rotation/persist when the token is still valid.
    expect(fetchMock).not.toHaveBeenCalled();
    expect(acquireLease).not.toHaveBeenCalled();
    expect(registerSealed).not.toHaveBeenCalled();
  });

  it('does not cold-cache adopt a future-dated Codex token contradicted by canonical credential health', async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-refresh-bridge-health-gate-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-server-bridge-health-gate-'));
    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(19) },
    } satisfies Credentials;
    if (credentials.encryption.type !== 'legacy') throw new Error('fixture');
    const now = 1_000_000;
    const record = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'openai-codex',
      profileId: 'work',
      kind: 'oauth',
      expiresAt: now + 60 * 60_000,
      oauth: {
        accessToken: 'known-invalid-access',
        refreshToken: 'recoverable-refresh',
        idToken: 'id',
        scope: null,
        tokenType: 'Bearer',
        providerAccountId: 'chatgpt-account',
        providerEmail: 'alice@example.com',
      },
    });
    let sealedCiphertext = sealAccountScopedBlobCiphertext({
      kind: 'connected_service_credential',
      material: { type: 'legacy', secret: credentials.encryption.secret },
      payload: record,
      randomBytes: (length) => randomBytes(length),
    });
    const api = {
      getConnectedServiceCredentialSealed: vi.fn(async () => ({
        sealed: { format: 'account_scoped_v1' as const, ciphertext: sealedCiphertext },
        metadata: { kind: 'oauth', providerEmail: 'alice@example.com', providerAccountId: 'chatgpt-account', expiresAt: now + 60 * 60_000 },
      })),
      listConnectedServiceProfiles: vi.fn(async () => ({
        serviceId: 'openai-codex',
        profiles: [{ profileId: 'work', status: 'needs_reauth' as const }],
      })),
      acquireConnectedServiceRefreshLease: vi.fn(async () => ({ acquired: true, leaseUntil: now + 60_000 })),
      registerConnectedServiceCredentialSealed: vi.fn(async (params: { sealed: { ciphertext: string } }) => {
        sealedCiphertext = params.sealed.ciphertext;
      }),
      updateConnectedServiceCredentialHealth: vi.fn(async () => {}),
    } as unknown as ApiClient;
    completeCredentialAuthorityBoundaryFixture(api);
    const fetchMock = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        access_token: 'provider-proven-access',
        refresh_token: 'provider-proven-refresh',
        expires_in: 3600,
      }),
    }));
    vi.stubGlobal('fetch', fetchMock as unknown as typeof fetch);
    const coordinator = new ConnectedServiceRefreshCoordinator({
      api,
      credentials,
      machineIdProvider: () => 'machine-1',
      ownerIdProvider: () => 'machine-1:daemon-a',
      activeServerDir,
      baseDir,
      refreshWindowMs: 5 * 60_000,
      refreshLeaseMs: 30_000,
      now: () => now,
    });
    coordinator.registerSpawnTarget({
      pid: 125,
      agentId: 'codex',
      sessionId: 'happy-session-bridge-health-gate',
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: { 'openai-codex': { source: 'connected', profileId: 'work' } },
      },
      materializationKey: 'happy-session-bridge-health-gate',
    });

    const result = await coordinator.refreshOpenAiCodexChatGptTokensForBridge({
      sessionId: 'happy-session-bridge-health-gate',
      selection: { kind: 'profile', serviceId: 'openai-codex', profileId: 'work' },
      chatgptPlanType: 'plus',
      forceRefresh: false,
    });

    expect(result.accessToken).toBe('provider-proven-access');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(api.updateConnectedServiceCredentialHealth).toHaveBeenCalledWith({
      serviceId: 'openai-codex',
      profileId: 'work',
      expectedCredentialRevision: expect.any(String),
      health: expect.objectContaining({ status: 'connected', reconnectRequired: false }),
    });
  });

  it('adopts a newer current Codex token despite stale predecessor reauth health', async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-refresh-bridge-newer-token-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-server-bridge-newer-token-'));
    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(20) },
    } satisfies Credentials;
    if (credentials.encryption.type !== 'legacy') throw new Error('fixture');
    const now = 1_000_000;
    const currentAccessToken = 'newer-current-access';
    const record = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'openai-codex',
      profileId: 'work',
      kind: 'oauth',
      expiresAt: now + 60 * 60_000,
      oauth: {
        accessToken: currentAccessToken,
        refreshToken: 'newer-current-refresh',
        idToken: 'id',
        scope: null,
        tokenType: 'Bearer',
        providerAccountId: 'chatgpt-account',
        providerEmail: 'alice@example.com',
      },
    });
    const sealedCiphertext = sealAccountScopedBlobCiphertext({
      kind: 'connected_service_credential',
      material: { type: 'legacy', secret: credentials.encryption.secret },
      payload: record,
      randomBytes: (length) => randomBytes(length),
    });
    const api = {
      getConnectedServiceCredentialSealed: vi.fn(async () => ({
        sealed: { format: 'account_scoped_v1' as const, ciphertext: sealedCiphertext },
        metadata: { kind: 'oauth', providerEmail: 'alice@example.com', providerAccountId: 'chatgpt-account', expiresAt: now + 60 * 60_000 },
      })),
      listConnectedServiceProfiles: vi.fn(async () => ({
        serviceId: 'openai-codex',
        profiles: [{ profileId: 'work', status: 'needs_reauth' as const }],
      })),
      acquireConnectedServiceRefreshLease: vi.fn(async () => ({ acquired: true, leaseUntil: now + 60_000 })),
      registerConnectedServiceCredentialSealed: vi.fn(async () => {}),
      updateConnectedServiceCredentialHealth: vi.fn(async () => {}),
    } as unknown as ApiClient;
    completeCredentialAuthorityBoundaryFixture(api);
    const fetchMock = vi.fn(async () => {
      throw new Error('a newer canonical token must be adopted without rotating its refresh token');
    });
    vi.stubGlobal('fetch', fetchMock as unknown as typeof fetch);
    const coordinator = new ConnectedServiceRefreshCoordinator({
      api,
      credentials,
      machineIdProvider: () => 'machine-1',
      ownerIdProvider: () => 'machine-1:daemon-a',
      activeServerDir,
      baseDir,
      refreshWindowMs: 5 * 60_000,
      refreshLeaseMs: 30_000,
      now: () => now,
    });
    coordinator.registerSpawnTarget({
      pid: 126,
      agentId: 'codex',
      sessionId: 'happy-session-bridge-newer-token',
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: { 'openai-codex': { source: 'connected', profileId: 'work' } },
      },
      materializationKey: 'happy-session-bridge-newer-token',
    });

    await expect(coordinator.refreshOpenAiCodexChatGptTokensForBridge({
      sessionId: 'happy-session-bridge-newer-token',
      selection: { kind: 'profile', serviceId: 'openai-codex', profileId: 'work' },
      chatgptPlanType: 'plus',
      forceRefresh: true,
      failingAccessTokenFingerprint: computeConnectedServiceAccessTokenFingerprint('predecessor-access'),
    })).resolves.toEqual(expect.objectContaining({ accessToken: currentAccessToken }));

    expect(fetchMock).not.toHaveBeenCalled();
    expect(api.acquireConnectedServiceRefreshLease).not.toHaveBeenCalled();
  });

  it('serves the session-owned Codex profile and IGNORES a caller-named foreign profile (identity-only authz)', async () => {
    // Identity-only authz: the caller cannot pick which credential is served. A request naming a
    // foreign `victim-profile` serves the session's OWN `owner-profile` token, never the victim's.
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-refresh-bridge-authz-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-server-bridge-authz-'));
    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(12) },
    } satisfies Credentials;
    if (credentials.encryption.type !== 'legacy') throw new Error('fixture');

    const now = 1_000_000;
    const record = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'openai-codex',
      profileId: 'owner-profile',
      kind: 'oauth',
      expiresAt: now + 60 * 60_000,
      oauth: {
        accessToken: 'owner-codex-access',
        refreshToken: 'owner-codex-refresh',
        idToken: 'id',
        scope: null,
        tokenType: 'Bearer',
        providerAccountId: 'chatgpt-owner',
        providerEmail: 'owner@example.com',
      },
    });
    const sealed = sealAccountScopedBlobCiphertext({
      kind: 'connected_service_credential',
      material: { type: 'legacy', secret: credentials.encryption.secret },
      payload: record,
      randomBytes: (length) => randomBytes(length),
    });
    const getSealed = vi.fn(async (params: { profileId: string }) => {
      if (params.profileId !== 'owner-profile') throw new Error(`foreign profile ${params.profileId} must not be read`);
      return {
        sealed: { format: 'account_scoped_v1', ciphertext: sealed },
        metadata: { kind: 'oauth', providerEmail: 'owner@example.com', providerAccountId: 'chatgpt-owner', expiresAt: now + 60 * 60_000 },
      };
    });
    const api = {
      getConnectedServiceCredentialSealed: getSealed,
      acquireConnectedServiceRefreshLease: vi.fn(async () => ({ acquired: true, leaseUntil: now + 60_000 })),
      registerConnectedServiceCredentialSealed: vi.fn(async () => {}),
    } as unknown as ApiClient;
    completeCredentialAuthorityBoundaryFixture(api);
    const fetchMock = vi.fn(async () => { throw new Error('must not rotate a valid owner token'); });
    vi.stubGlobal('fetch', fetchMock as unknown as typeof fetch);
    const coordinator = new ConnectedServiceRefreshCoordinator({
      api,
      credentials,
      machineIdProvider: () => 'machine-1',
      ownerIdProvider: () => 'machine-1:daemon-a',
      activeServerDir,
      baseDir,
      refreshWindowMs: 5 * 60_000,
      refreshLeaseMs: 30_000,
      now: () => now,
    });
    coordinator.registerSpawnTarget({
      pid: 231,
      agentId: 'codex',
      sessionId: 'sess-owner',
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: { 'openai-codex': { source: 'connected', profileId: 'owner-profile' } },
      },
      materializationKey: 'sess-owner',
    });

    const request = {
      sessionId: 'sess-owner',
      selection: { kind: 'profile' as const, serviceId: 'openai-codex' as const, profileId: 'victim-profile' },
      chatgptPlanType: 'plus',
      forceRefresh: false,
    };

    const result = await coordinator.refreshOpenAiCodexChatGptTokensForBridge(request);

    expect(result).toEqual({
      accessToken: 'owner-codex-access',
      chatgptAccountId: 'chatgpt-owner',
      chatgptPlanType: 'plus',
      credentialRevision: 'csr_abcdefghijklmnopqrstuv',
      selection: { kind: 'profile', serviceId: 'openai-codex', profileId: 'owner-profile' },
    });
    expect(getSealed).toHaveBeenCalledWith(expect.objectContaining({ profileId: 'owner-profile' }));
    expect(fetchMock).not.toHaveBeenCalled();
    expect(api.acquireConnectedServiceRefreshLease).not.toHaveBeenCalled();
  });

  it('accepts Codex bridge requests for the session-owned profile binding', async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-refresh-bridge-authz-ok-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-server-bridge-authz-ok-'));
    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(13) },
    } satisfies Credentials;
    if (credentials.encryption.type !== 'legacy') throw new Error('fixture');

    const now = 1_000_000;
    const record = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'openai-codex',
      profileId: 'owner-profile',
      kind: 'oauth',
      expiresAt: now + 60 * 60_000,
      oauth: {
        accessToken: 'owner-codex-access',
        refreshToken: 'owner-codex-refresh',
        idToken: 'id',
        scope: null,
        tokenType: 'Bearer',
        providerAccountId: 'chatgpt-owner',
        providerEmail: 'owner@example.com',
      },
    });
    const sealed = sealAccountScopedBlobCiphertext({
      kind: 'connected_service_credential',
      material: { type: 'legacy', secret: credentials.encryption.secret },
      payload: record,
      randomBytes: (length) => randomBytes(length),
    });
    const api = {
      getConnectedServiceCredentialSealed: vi.fn(async () => ({
        sealed: { format: 'account_scoped_v1', ciphertext: sealed },
        metadata: { kind: 'oauth', providerEmail: 'owner@example.com', providerAccountId: 'chatgpt-owner', expiresAt: now + 60 * 60_000 },
      })),
      acquireConnectedServiceRefreshLease: vi.fn(async () => ({ acquired: true, leaseUntil: now + 60_000 })),
      registerConnectedServiceCredentialSealed: vi.fn(async () => {}),
    } as unknown as ApiClient;
    completeCredentialAuthorityBoundaryFixture(api);
    const fetchMock = vi.fn(async () => { throw new Error('must not rotate a valid owner token'); });
    vi.stubGlobal('fetch', fetchMock as unknown as typeof fetch);
    const coordinator = new ConnectedServiceRefreshCoordinator({
      api,
      credentials,
      machineIdProvider: () => 'machine-1',
      ownerIdProvider: () => 'machine-1:daemon-a',
      activeServerDir,
      baseDir,
      refreshWindowMs: 5 * 60_000,
      refreshLeaseMs: 30_000,
      now: () => now,
    });
    coordinator.registerSpawnTarget({
      pid: 232,
      agentId: 'codex',
      sessionId: 'sess-owner',
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: { 'openai-codex': { source: 'connected', profileId: 'owner-profile' } },
      },
      materializationKey: 'sess-owner',
    });

    const request = {
      sessionId: 'sess-owner',
      selection: { kind: 'profile' as const, serviceId: 'openai-codex' as const, profileId: 'owner-profile' },
      chatgptPlanType: 'plus',
      forceRefresh: false,
    };
    const result = await coordinator.refreshOpenAiCodexChatGptTokensForBridge(request);

    expect(result).toEqual({
      accessToken: 'owner-codex-access',
      chatgptAccountId: 'chatgpt-owner',
      chatgptPlanType: 'plus',
      credentialRevision: 'csr_abcdefghijklmnopqrstuv',
      selection: { kind: 'profile', serviceId: 'openai-codex', profileId: 'owner-profile' },
    });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(api.acquireConnectedServiceRefreshLease).not.toHaveBeenCalled();
  });

  it('rejects Codex bridge requests from unknown sessions', async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-refresh-bridge-authz-unknown-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-server-bridge-authz-unknown-'));
    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(14) },
    } satisfies Credentials;
    if (credentials.encryption.type !== 'legacy') throw new Error('fixture');
    const now = 1_000_000;
    const api = {
      getConnectedServiceCredentialSealed: vi.fn(async () => {
        throw new Error('must not read credentials for unknown bridge sessions');
      }),
    } as unknown as ApiClient;
    completeCredentialAuthorityBoundaryFixture(api);
    const coordinator = new ConnectedServiceRefreshCoordinator({
      api,
      credentials,
      machineIdProvider: () => 'machine-1',
      ownerIdProvider: () => 'machine-1:daemon-a',
      activeServerDir,
      baseDir,
      refreshWindowMs: 5 * 60_000,
      refreshLeaseMs: 30_000,
      now: () => now,
    });

    const request = {
      sessionId: 'missing-session',
      selection: { kind: 'profile' as const, serviceId: 'openai-codex' as const, profileId: 'owner-profile' },
      chatgptPlanType: 'plus',
      forceRefresh: false,
    };

    await expect(coordinator.refreshOpenAiCodexChatGptTokensForBridge(request))
      .rejects.toThrow('connected_service_bridge_selection_not_authorized');
    expect(api.getConnectedServiceCredentialSealed).not.toHaveBeenCalled();
  });

  it('waits and re-reads credentials when another daemon owns the refresh lease for spawn preflight', async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-refresh-lease-wait-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-server-lease-wait-'));

    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(15) },
    } satisfies Credentials;
    if (credentials.encryption.type !== 'legacy') throw new Error('fixture');

    const now = 1_000_000;
    const staleRecord = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'openai-codex',
      profileId: 'work',
      kind: 'oauth',
      expiresAt: now + 10_000,
      oauth: {
        accessToken: 'stale-access',
        refreshToken: 'stale-refresh',
        idToken: null,
        scope: null,
        tokenType: null,
        providerAccountId: 'acct',
        providerEmail: 'user@example.com',
      },
    });
    const refreshedRecord = buildConnectedServiceCredentialRecord({
      now: now + 50,
      serviceId: 'openai-codex',
      profileId: 'work',
      kind: 'oauth',
      expiresAt: now + 3_600_000,
      oauth: {
        accessToken: 'other-daemon-access',
        refreshToken: 'other-daemon-refresh',
        idToken: 'other-daemon-id',
        scope: null,
        tokenType: null,
        providerAccountId: 'acct',
        providerEmail: 'user@example.com',
      },
    });
    const staleCiphertext = sealAccountScopedBlobCiphertext({
      kind: 'connected_service_credential',
      material: { type: 'legacy', secret: credentials.encryption.secret },
      payload: staleRecord,
      randomBytes: (length) => randomBytes(length),
    });
    const refreshedCiphertext = sealAccountScopedBlobCiphertext({
      kind: 'connected_service_credential',
      material: { type: 'legacy', secret: credentials.encryption.secret },
      payload: refreshedRecord,
      randomBytes: (length) => randomBytes(length),
    });

    let credentialReads = 0;
    const api = {
      getConnectedServiceCredentialSealed: vi.fn(async () => {
        credentialReads += 1;
        const ciphertext = credentialReads === 1 ? staleCiphertext : refreshedCiphertext;
        const expiresAt = credentialReads === 1 ? staleRecord.expiresAt : refreshedRecord.expiresAt;
        return {
          sealed: { format: 'account_scoped_v1', ciphertext },
          metadata: { kind: 'oauth', providerEmail: 'user@example.com', providerAccountId: 'acct', expiresAt },
        };
      }),
      acquireConnectedServiceRefreshLease: vi.fn(async () => ({ acquired: false, leaseUntil: now + 50 })),
      registerConnectedServiceCredentialSealed: vi.fn(async () => {}),
      updateConnectedServiceCredentialHealth: vi.fn(async () => {}),
    } as unknown as ApiClient;
    completeCredentialAuthorityBoundaryFixture(api);
    const sleepMs = vi.fn(async () => {});
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock as unknown as typeof fetch);

    const coordinator = new ConnectedServiceRefreshCoordinator({
      api,
      credentials,
      machineIdProvider: () => 'machine-1',
      ownerIdProvider: () => 'machine-1:daemon-a',
      activeServerDir,
      baseDir,
      refreshWindowMs: 60_000,
      refreshLeaseMs: 30_000,
      leaseContentionWaitMaxMs: 100,
      sleepMs,
      now: () => now,
    });

    const result = await coordinator.refreshConnectedServiceCredentialForSpawnPreflight({
      serviceId: 'openai-codex',
      profileId: 'work',
    });

    expect(result.status).toBe('refreshed');
    expect(result.credential).toMatchObject({
      kind: 'oauth',
      oauth: expect.objectContaining({ accessToken: 'other-daemon-access' }),
    });
    expect(sleepMs).toHaveBeenCalledWith(50);
    expect(api.getConnectedServiceCredentialSealed).toHaveBeenCalledTimes(2);
    expect(api.registerConnectedServiceCredentialSealed).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each(['expired', 'empty_token', 'non_oauth'] as const)(
    'does not adopt a changed but unusable %s credential after losing the refresh lease',
    async (candidateKind) => {
      const baseDir = await mkdtemp(join(tmpdir(), `happier-connected-services-refresh-lease-unusable-${candidateKind}-`));
      const activeServerDir = await mkdtemp(join(tmpdir(), `happier-connected-services-server-lease-unusable-${candidateKind}-`));
      const credentials = {
        token: 'happy-token',
        encryption: { type: 'legacy', secret: new Uint8Array(32).fill(17) },
      } satisfies Credentials;
      if (credentials.encryption.type !== 'legacy') throw new Error('fixture');
      const now = 1_000_000;
      const staleRecord = buildConnectedServiceCredentialRecord({
        now,
        serviceId: 'openai-codex',
        profileId: 'work',
        kind: 'oauth',
        expiresAt: now + 10_000,
        oauth: {
          accessToken: 'stale-access',
          refreshToken: 'stale-refresh',
          idToken: null,
          scope: null,
          tokenType: null,
          providerAccountId: 'acct',
          providerEmail: 'user@example.com',
        },
      });
      const candidateRecord = candidateKind === 'non_oauth'
        ? buildConnectedServiceCredentialRecord({
          now: now + 50,
          serviceId: 'openai-codex',
          profileId: 'work',
          kind: 'token',
          token: {
            token: 'setup-token',
            providerAccountId: 'acct',
            providerEmail: 'user@example.com',
          },
        })
        : buildConnectedServiceCredentialRecord({
          now: now + 50,
          serviceId: 'openai-codex',
          profileId: 'work',
          kind: 'oauth',
          expiresAt: candidateKind === 'expired' ? now - 1 : now + 3_600_000,
          oauth: {
            accessToken: candidateKind === 'empty_token' ? ' ' : 'other-daemon-access',
            refreshToken: 'other-daemon-refresh',
            idToken: null,
            scope: null,
            tokenType: null,
            providerAccountId: 'acct',
            providerEmail: 'user@example.com',
          },
        });
      const staleCiphertext = sealAccountScopedBlobCiphertext({
        kind: 'connected_service_credential',
        material: { type: 'legacy', secret: credentials.encryption.secret },
        payload: staleRecord,
        randomBytes: (length) => randomBytes(length),
      });
      const candidateCiphertext = sealAccountScopedBlobCiphertext({
        kind: 'connected_service_credential',
        material: { type: 'legacy', secret: credentials.encryption.secret },
        payload: candidateRecord,
        randomBytes: (length) => randomBytes(length),
      });
      let credentialReads = 0;
      const api = {
        getConnectedServiceCredentialSealed: vi.fn(async () => {
          credentialReads += 1;
          const record = credentialReads === 1 ? staleRecord : candidateRecord;
          return {
            sealed: {
              format: 'account_scoped_v1' as const,
              ciphertext: credentialReads === 1 ? staleCiphertext : candidateCiphertext,
            },
            metadata: {
              kind: record.kind,
              providerEmail: 'user@example.com',
              providerAccountId: 'acct',
              expiresAt: record.expiresAt,
            },
          };
        }),
        acquireConnectedServiceRefreshLease: vi.fn(async () => ({ acquired: false, leaseUntil: now + 50 })),
        updateConnectedServiceCredentialHealth: vi.fn(async () => {}),
      } as unknown as ApiClient;
    completeCredentialAuthorityBoundaryFixture(api);
      const fetchMock = vi.fn();
      vi.stubGlobal('fetch', fetchMock as unknown as typeof fetch);
      const coordinator = new ConnectedServiceRefreshCoordinator({
        api,
        credentials,
        machineIdProvider: () => 'machine-1',
        ownerIdProvider: () => 'machine-1:daemon-a',
        activeServerDir,
        baseDir,
        refreshWindowMs: 60_000,
        refreshLeaseMs: 30_000,
        leaseContentionWaitMaxMs: 100,
        sleepMs: async () => {},
        now: () => now,
      });

      const result = await coordinator.refreshConnectedServiceCredentialForSpawnPreflight({
        serviceId: 'openai-codex',
        profileId: 'work',
      });

      expect(result.status).toBe('lease_not_acquired');
      expect(result.credential).toBeNull();
      expect(fetchMock).not.toHaveBeenCalled();
      expect(api.updateConnectedServiceCredentialHealth).not.toHaveBeenCalled();
    },
  );

  it('re-reads the canonical credential after a two-controller lease handoff and never submits the consumed predecessor', async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-refresh-two-controller-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-server-two-controller-'));
    const now = 1_000_000;
    const credentials: Credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(16) },
    };
    let storedRecord = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'openai-codex',
      profileId: 'work',
      kind: 'oauth',
      expiresAt: now + 10_000,
      oauth: {
        accessToken: 'predecessor-access',
        refreshToken: 'predecessor-refresh',
        idToken: null,
        scope: null,
        tokenType: null,
        providerAccountId: 'acct',
        providerEmail: 'user@example.com',
      },
    });
    let credentialRevision = 'csr_abcdefghijklmnopqrstuv';

    let resolveBothAtLease: () => void = () => {};
    const bothAtLease = new Promise<void>((resolve) => {
      resolveBothAtLease = resolve;
    });
    let leaseEntrants = 0;
    let resolveFirstPersistence: () => void = () => {};
    const firstPersistence = new Promise<void>((resolve) => {
      resolveFirstPersistence = resolve;
    });
    const updateConnectedServiceCredentialHealth = vi.fn(async (_params: unknown) => {});
    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
      getConnectedServiceCredentialPlain: vi.fn(async () => ({
        credentialRevision,
        content: { t: 'plain' as const, v: storedRecord },
      })),
      acquireConnectedServiceRefreshLease: vi.fn(async (params: { machineId: string }) => {
        leaseEntrants += 1;
        if (leaseEntrants === 2) resolveBothAtLease();
        if (params.machineId === 'machine-a') {
          await bothAtLease;
          return {
            acquired: true,
            leaseUntil: now + 60_000,
            ownerId: 'machine-a:daemon',
            credentialRevision,
          };
        }
        await firstPersistence;
        return {
          acquired: false,
          leaseUntil: now,
          ownerId: 'machine-a:daemon',
          credentialRevision,
        };
      }),
      registerConnectedServiceCredentialPlain: vi.fn(async (params: { content: { v: typeof storedRecord } }) => {
        storedRecord = params.content.v;
        credentialRevision = 'csr_bcdefghijklmnopqrstuvw';
        resolveFirstPersistence();
        return { success: true as const, credentialRevision };
      }),
      updateConnectedServiceCredentialHealth,
    } as unknown as ApiClient;
    completeCredentialAuthorityBoundaryFixture(api);

    const submittedRefreshTokens: string[] = [];
    const fetchMock = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      const body = init?.body;
      const refreshToken = body instanceof URLSearchParams
        ? body.get('refresh_token')
        : new URLSearchParams(String(body ?? '')).get('refresh_token');
      submittedRefreshTokens.push(refreshToken ?? '');
      if (submittedRefreshTokens.length > 1) {
        return {
          ok: false,
          status: 400,
          statusText: 'Bad Request',
          text: async () => JSON.stringify({ error: 'invalid_grant' }),
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          access_token: 'rotated-access',
          refresh_token: 'rotated-refresh',
          expires_in: 3600,
        }),
      };
    });
    vi.stubGlobal('fetch', fetchMock as unknown as typeof fetch);

    const createCoordinator = (machineId: string) => new ConnectedServiceRefreshCoordinator({
      api,
      credentials,
      machineIdProvider: () => machineId,
      ownerIdProvider: () => `${machineId}:daemon`,
      activeServerDir,
      baseDir,
      refreshWindowMs: 60_000,
      refreshLeaseMs: 30_000,
      leaseContentionWaitMaxMs: 100,
      sleepMs: async () => {},
      now: () => now,
    });
    const controllerA = createCoordinator('machine-a');
    const controllerB = createCoordinator('machine-b');

    const [resultA, resultB] = await Promise.all([
      controllerA.refreshConnectedServiceCredentialForQuota({
        serviceId: 'openai-codex',
        profileId: 'work',
        force: true,
      }),
      controllerB.refreshConnectedServiceCredentialForQuota({
        serviceId: 'openai-codex',
        profileId: 'work',
        force: true,
      }),
    ]);

    expect(resultA?.record?.oauth?.accessToken).toBe('rotated-access');
    expect(resultB?.record?.oauth?.accessToken).toBe('rotated-access');
    expect(submittedRefreshTokens).toEqual(['predecessor-refresh']);
    expect(api.registerConnectedServiceCredentialPlain).toHaveBeenCalledTimes(1);
    expect(updateConnectedServiceCredentialHealth).toHaveBeenCalledTimes(2);
    for (const [healthUpdate] of updateConnectedServiceCredentialHealth.mock.calls) {
      expect(healthUpdate).toEqual(expect.objectContaining({
        expectedCredentialRevision: credentialRevision,
      }));
    }
  });

  it('rejects a post-persist same-token credential that moved beyond the minted revision', async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-refresh-post-persist-aba-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-server-post-persist-aba-'));
    const now = 1_000_000;
    const sourceRevision = 'csr_abcdefghijklmnopqrstuv';
    const mintedRevision = 'csr_bcdefghijklmnopqrstuvw';
    const supersedingRevision = 'csr_cdefghijklmnopqrstuvwx';
    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(21) },
    } satisfies Credentials;
    let storedRecord = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'openai-codex',
      profileId: 'work',
      kind: 'oauth',
      expiresAt: now - 1,
      oauth: {
        accessToken: 'old-access',
        refreshToken: 'old-refresh',
        idToken: null,
        scope: null,
        tokenType: null,
        providerAccountId: 'acct',
        providerEmail: 'user@example.com',
      },
    });
    let credentialReads = 0;
    const updateConnectedServiceCredentialHealth = vi.fn(async () => ({ success: true as const, credentialRevision: supersedingRevision }));
    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
      getConnectedServiceCredentialPlain: vi.fn(async () => {
        credentialReads += 1;
        return {
          credentialRevision: credentialReads <= 2 ? sourceRevision : supersedingRevision,
          content: { t: 'plain' as const, v: storedRecord },
        };
      }),
      acquireConnectedServiceRefreshLease: vi.fn(async () => ({
        acquired: true,
        leaseUntil: now + 60_000,
        ownerId: 'machine-1:daemon-a',
        credentialRevision: sourceRevision,
      })),
      registerConnectedServiceCredentialPlain: vi.fn(async (params: { content: { v: typeof storedRecord } }) => {
        storedRecord = params.content.v;
        return { success: true as const, credentialRevision: mintedRevision };
      }),
      updateConnectedServiceCredentialHealth,
    } as unknown as ApiClient;
    completeCredentialAuthorityBoundaryFixture(api);
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      json: async () => ({
        access_token: 'new-access',
        refresh_token: 'new-refresh',
        expires_in: 3600,
      }),
    })) as unknown as typeof fetch);

    const coordinator = new ConnectedServiceRefreshCoordinator({
      api,
      credentials,
      machineIdProvider: () => 'machine-1',
      ownerIdProvider: () => 'machine-1:daemon-a',
      activeServerDir,
      baseDir,
      refreshWindowMs: 60_000,
      refreshLeaseMs: 30_000,
      now: () => now,
    });

    const result = await coordinator.refreshConnectedServiceCredentialForQuota({
      serviceId: 'openai-codex',
      profileId: 'work',
      force: true,
    });

    expect(result.record).toBeNull();
    expect(credentialReads).toBeGreaterThanOrEqual(3);
    expect(updateConnectedServiceCredentialHealth).not.toHaveBeenCalled();
  });

  it('does not adopt a changed credential that expires while the lease is being acquired', async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-refresh-lease-clock-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-server-lease-clock-'));
    let clock = 1_000_000;
    const initialNow = clock;
    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(18) },
    } satisfies Credentials;
    const predecessor = buildConnectedServiceCredentialRecord({
      now: initialNow,
      serviceId: 'openai-codex',
      profileId: 'work',
      kind: 'oauth',
      expiresAt: initialNow + 10_000,
      oauth: {
        accessToken: 'predecessor-access',
        refreshToken: 'predecessor-refresh',
        idToken: null,
        scope: null,
        tokenType: null,
        providerAccountId: 'acct',
        providerEmail: 'user@example.com',
      },
    });
    const expiredDuringLease = buildConnectedServiceCredentialRecord({
      now: initialNow + 5_000,
      serviceId: 'openai-codex',
      profileId: 'work',
      kind: 'oauth',
      expiresAt: initialNow + 15_000,
      oauth: {
        accessToken: 'intermediate-access',
        refreshToken: 'intermediate-refresh',
        idToken: null,
        scope: null,
        tokenType: null,
        providerAccountId: 'acct',
        providerEmail: 'user@example.com',
      },
    });
    let credentialReads = 0;
    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
      getConnectedServiceCredentialPlain: vi.fn(async () => {
        credentialReads += 1;
        return {
          content: {
            t: 'plain' as const,
            v: credentialReads === 1 ? predecessor : expiredDuringLease,
          },
        };
      }),
      acquireConnectedServiceRefreshLease: vi.fn(async () => {
        clock = initialNow + 20_000;
        return { acquired: true, leaseUntil: clock + 30_000 };
      }),
      registerConnectedServiceCredentialPlain: vi.fn(async () => {}),
    } as unknown as ApiClient;
    completeCredentialAuthorityBoundaryFixture(api);
    const submittedRefreshTokens: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      const body = init?.body;
      submittedRefreshTokens.push(body instanceof URLSearchParams
        ? body.get('refresh_token') ?? ''
        : new URLSearchParams(String(body ?? '')).get('refresh_token') ?? '');
      return {
        ok: true,
        status: 200,
        json: async () => ({
          access_token: 'final-access',
          refresh_token: 'final-refresh',
          expires_in: 3600,
        }),
      };
    }) as unknown as typeof fetch);
    const coordinator = new ConnectedServiceRefreshCoordinator({
      api,
      credentials,
      machineIdProvider: () => 'machine-1',
      ownerIdProvider: () => 'machine-1:daemon-a',
      activeServerDir,
      baseDir,
      refreshWindowMs: 60_000,
      refreshLeaseMs: 30_000,
      now: () => clock,
    });

    const result = await coordinator.refreshConnectedServiceCredentialForQuota({
      serviceId: 'openai-codex',
      profileId: 'work',
      force: true,
    });

    expect(result?.record?.oauth?.accessToken).toBe('final-access');
    expect(submittedRefreshTokens).toEqual(['intermediate-refresh']);
    expect(api.registerConnectedServiceCredentialPlain).toHaveBeenCalledOnce();
  });

  it('serializes forced refreshes for the same binding inside one daemon process', async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-refresh-singleflight-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-server-refresh-singleflight-'));

    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    if (credentials.encryption.type !== 'legacy') throw new Error('fixture');

    const now = 1_000_000;
    const record = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'openai-codex',
      profileId: 'work',
      kind: 'oauth',
      expiresAt: now + 30_000,
      oauth: {
        accessToken: 'old-access',
        refreshToken: 'old-refresh',
        idToken: null,
        scope: null,
        tokenType: null,
        providerAccountId: 'acct',
        providerEmail: null,
      },
    });

    let sealedCiphertext = sealAccountScopedBlobCiphertext({
      kind: 'connected_service_credential',
      material: { type: 'legacy', secret: credentials.encryption.secret },
      payload: record,
      randomBytes: (length) => randomBytes(length),
    });

    const api = {
      getConnectedServiceCredentialSealed: vi.fn(async () => ({
        sealed: { format: 'account_scoped_v1', ciphertext: sealedCiphertext },
        metadata: { kind: 'oauth', providerEmail: null, providerAccountId: 'acct', expiresAt: now + 30_000 },
      })),
      acquireConnectedServiceRefreshLease: vi.fn(async () => ({ acquired: true, leaseUntil: now + 60_000 })),
      registerConnectedServiceCredentialSealed: vi.fn(async (params: { sealed: { ciphertext: string } }) => {
        sealedCiphertext = params.sealed.ciphertext;
      }),
    } as unknown as ApiClient;
    completeCredentialAuthorityBoundaryFixture(api);

    const fetchMock = vi.fn(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
      return {
        ok: true,
        json: async () => ({
          access_token: 'new-access',
          refresh_token: 'new-refresh',
          expires_in: 3600,
        }),
      };
    });
    vi.stubGlobal('fetch', fetchMock as unknown as typeof fetch);

    const coordinator = new ConnectedServiceRefreshCoordinator({
      api,
      credentials,
      machineIdProvider: () => 'machine-1',
      ownerIdProvider: () => 'machine-1:daemon-a',
      activeServerDir,
      baseDir,
      refreshWindowMs: 60_000,
      refreshLeaseMs: 30_000,
      now: () => now,
    });

    const first = coordinator.refreshConnectedServiceCredentialForQuota({
      serviceId: 'openai-codex',
      profileId: 'work',
      force: true,
    });
    const second = coordinator.refreshConnectedServiceCredentialForQuota({
      serviceId: 'openai-codex',
      profileId: 'work',
      force: true,
    });

    const [firstResult, secondResult] = await Promise.all([first, second]);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(api.acquireConnectedServiceRefreshLease).toHaveBeenCalledTimes(1);
    expect(firstResult?.record?.oauth?.accessToken).toBe('new-access');
    expect(secondResult?.record?.oauth?.accessToken).toBe('new-access');
  });

  it('shares a forced refresh result with joiners while leaf I/O owns timeout behavior', async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-refresh-singleflight-timeout-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-server-refresh-singleflight-timeout-'));

    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    if (credentials.encryption.type !== 'legacy') throw new Error('fixture');

    const now = 1_000_000;
    const record = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'openai-codex',
      profileId: 'work',
      kind: 'oauth',
      expiresAt: now + 30_000,
      oauth: {
        accessToken: 'old-access',
        refreshToken: 'old-refresh',
        idToken: null,
        scope: null,
        tokenType: null,
        providerAccountId: 'acct',
        providerEmail: null,
      },
    });

    let sealedCiphertext = sealAccountScopedBlobCiphertext({
      kind: 'connected_service_credential',
      material: { type: 'legacy', secret: credentials.encryption.secret },
      payload: record,
      randomBytes: (length) => randomBytes(length),
    });

    const api = {
      getConnectedServiceCredentialSealed: vi.fn(async () => ({
        sealed: { format: 'account_scoped_v1', ciphertext: sealedCiphertext },
        metadata: { kind: 'oauth', providerEmail: null, providerAccountId: 'acct', expiresAt: now + 30_000 },
      })),
      acquireConnectedServiceRefreshLease: vi.fn(async () => ({ acquired: true, leaseUntil: now + 60_000 })),
      registerConnectedServiceCredentialSealed: vi.fn(async (params: { sealed: { ciphertext: string } }) => {
        sealedCiphertext = params.sealed.ciphertext;
      }),
    } as unknown as ApiClient;
    completeCredentialAuthorityBoundaryFixture(api);

    let resolveFetchStarted: () => void = () => {};
    const fetchStarted = new Promise<void>((resolve) => {
      resolveFetchStarted = resolve;
    });
    let releaseFetch: () => void = () => {};
    const fetchRelease = new Promise<void>((resolve) => {
      releaseFetch = resolve;
    });
    const fetchMock = vi.fn(async () => {
      resolveFetchStarted();
      await fetchRelease;
      return {
        ok: true,
        json: async () => ({
          access_token: 'new-access',
          refresh_token: 'new-refresh',
          expires_in: 3600,
        }),
      };
    });
    vi.stubGlobal('fetch', fetchMock as unknown as typeof fetch);

    const coordinator = new ConnectedServiceRefreshCoordinator({
      api,
      credentials,
      machineIdProvider: () => 'machine-1',
      ownerIdProvider: () => 'machine-1:daemon-a',
      activeServerDir,
      baseDir,
      refreshWindowMs: 60_000,
      refreshLeaseMs: 30_000,
      now: () => now,
    });

    const first = coordinator.refreshConnectedServiceCredentialForQuota({
      serviceId: 'openai-codex',
      profileId: 'work',
      force: true,
    });
    await fetchStarted;
    const second = coordinator.refreshConnectedServiceCredentialForQuota({
      serviceId: 'openai-codex',
      profileId: 'work',
      force: true,
    });

    releaseFetch();
    await expect(Promise.all([first, second])).resolves.toEqual([
      expect.objectContaining({ record: expect.objectContaining({ oauth: expect.objectContaining({ accessToken: 'new-access' }) }) }),
      expect.objectContaining({ record: expect.objectContaining({ oauth: expect.objectContaining({ accessToken: 'new-access' }) }) }),
    ]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('keeps a joining spawn preflight behind completion when the shared result failed to rotate a credential', async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-refresh-join-not-needed-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-server-refresh-join-not-needed-'));
    const now = 1_000_000;
    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    if (credentials.encryption.type !== 'legacy') throw new Error('fixture');
    const record = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'openai-codex',
      profileId: 'work',
      kind: 'oauth',
      expiresAt: now + 30_000,
      oauth: {
        accessToken: 'current-access',
        refreshToken: 'current-refresh',
        idToken: null,
        scope: null,
        tokenType: null,
        providerAccountId: 'acct',
        providerEmail: null,
      },
    });
    const sealedCiphertext = sealAccountScopedBlobCiphertext({
      kind: 'connected_service_credential',
      material: { type: 'legacy', secret: credentials.encryption.secret },
      payload: record,
      randomBytes: (length) => randomBytes(length),
    });
    let releaseHealthSettlement!: () => void;
    const healthSettlementReleased = new Promise<void>((resolve) => {
      releaseHealthSettlement = resolve;
    });
    let observeHealthSettlementStarted!: () => void;
    const healthSettlementStarted = new Promise<void>((resolve) => {
      observeHealthSettlementStarted = resolve;
    });
    const api = {
      getConnectedServiceCredentialSealed: vi.fn(async () => ({
        sealed: { format: 'account_scoped_v1', ciphertext: sealedCiphertext },
        metadata: { kind: 'oauth', providerEmail: null, providerAccountId: 'acct', expiresAt: now + 30_000 },
      })),
      acquireConnectedServiceRefreshLease: vi.fn(async () => ({ acquired: true, leaseUntil: now + 60_000 })),
      updateConnectedServiceCredentialHealth: vi.fn(async () => {
        observeHealthSettlementStarted();
        await healthSettlementReleased;
      }),
    } as unknown as ApiClient;
    completeCredentialAuthorityBoundaryFixture(api);
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: false,
      status: 400,
      statusText: 'Bad Request',
      text: async () => JSON.stringify({ error: 'invalid_grant' }),
    })) as unknown as typeof fetch);
    const coordinator = new ConnectedServiceRefreshCoordinator({
      api,
      credentials,
      machineIdProvider: () => 'machine-1',
      activeServerDir,
      baseDir,
      refreshWindowMs: 60_000,
      refreshLeaseMs: 30_000,
      now: () => now,
    });

    const owner = coordinator.refreshConnectedServiceCredentialForSpawnPreflight({
      serviceId: 'openai-codex',
      profileId: 'work',
    });
    await healthSettlementStarted;
    let joinerSettled = false;
    const joiner = coordinator.refreshConnectedServiceCredentialForSpawnPreflight({
      serviceId: 'openai-codex',
      profileId: 'work',
    }).then((result) => {
      joinerSettled = true;
      return result;
    });

    try {
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(joinerSettled).toBe(false);
    } finally {
      releaseHealthSettlement();
      await Promise.all([owner, joiner]);
    }
    await expect(Promise.all([owner, joiner])).resolves.toEqual([
      expect.objectContaining({ status: 'refresh_failed' }),
      expect.objectContaining({ status: 'refresh_failed' }),
    ]);
    expect(api.updateConnectedServiceCredentialHealth).toHaveBeenCalledTimes(1);
  });

  it('does not satisfy a forced refresh from an in-flight non-forced not-needed refresh', async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-refresh-force-class-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-server-refresh-force-class-'));

    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    if (credentials.encryption.type !== 'legacy') throw new Error('fixture');

    const now = 1_000_000;
    const record = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'openai-codex',
      profileId: 'work',
      kind: 'oauth',
      expiresAt: now + 10 * 60_000,
      oauth: {
        accessToken: 'old-access',
        refreshToken: 'old-refresh',
        idToken: null,
        scope: null,
        tokenType: null,
        providerAccountId: 'acct',
        providerEmail: null,
      },
    });

    let sealedCiphertext = sealAccountScopedBlobCiphertext({
      kind: 'connected_service_credential',
      material: { type: 'legacy', secret: credentials.encryption.secret },
      payload: record,
      randomBytes: (length) => randomBytes(length),
    });

    let releaseCredentialRead: () => void = () => {};
    const credentialReadReleased = new Promise<void>((resolve) => {
      releaseCredentialRead = resolve;
    });
    let resolveCredentialReadStarted: () => void = () => {};
    const credentialReadStarted = new Promise<void>((resolve) => {
      resolveCredentialReadStarted = resolve;
    });
    const api = {
      getConnectedServiceCredentialSealed: vi.fn(async () => {
        resolveCredentialReadStarted();
        await credentialReadReleased;
        return {
          sealed: { format: 'account_scoped_v1', ciphertext: sealedCiphertext },
          metadata: { kind: 'oauth', providerEmail: null, providerAccountId: 'acct', expiresAt: now + 10 * 60_000 },
        };
      }),
      acquireConnectedServiceRefreshLease: vi.fn(async () => ({ acquired: true, leaseUntil: now + 60_000 })),
      registerConnectedServiceCredentialSealed: vi.fn(async (params: { sealed: { ciphertext: string } }) => {
        sealedCiphertext = params.sealed.ciphertext;
      }),
    } as unknown as ApiClient;
    completeCredentialAuthorityBoundaryFixture(api);

    const fetchMock = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        access_token: 'forced-access',
        refresh_token: 'forced-refresh',
        expires_in: 3600,
      }),
    }));
    vi.stubGlobal('fetch', fetchMock as unknown as typeof fetch);

    const coordinator = new ConnectedServiceRefreshCoordinator({
      api,
      credentials,
      machineIdProvider: () => 'machine-1',
      activeServerDir,
      baseDir,
      refreshWindowMs: 60_000,
      refreshLeaseMs: 30_000,
      now: () => now,
    });

    coordinator.registerSpawnTarget({
      pid: 123,
      agentId: 'codex',
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: { 'openai-codex': { source: 'connected', profileId: 'work' } },
      },
      materializationKey: 'session-1',
    });

    const nonForced = coordinator.tickOnce();
    await credentialReadStarted;
    const forced = coordinator.refreshConnectedServiceCredentialForQuota({
      serviceId: 'openai-codex',
      profileId: 'work',
      force: true,
    });
    releaseCredentialRead();

    const [, forcedResult] = await Promise.all([nonForced, forced]);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(api.acquireConnectedServiceRefreshLease).toHaveBeenCalledTimes(1);
    expect(forcedResult?.record?.oauth?.accessToken).toBe('forced-access');
  });

  it('coalesces a concurrent forced and non-forced refresh of the same near-expiry binding into one rotation', async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-refresh-coalesce-rotation-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-server-refresh-coalesce-rotation-'));

    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    if (credentials.encryption.type !== 'legacy') throw new Error('fixture');

    const now = 1_000_000;
    // Near-expiry inside the refresh window so the NON-forced refresh actually performs a network rotation.
    const record = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'claude-subscription',
      profileId: 'work',
      kind: 'oauth',
      expiresAt: now + 10_000,
      oauth: {
        accessToken: 'old-access',
        refreshToken: 'rt0',
        idToken: null,
        scope: 'user:inference user:profile user:sessions:claude_code',
        tokenType: null,
        providerAccountId: 'acct',
        providerEmail: null,
      },
    });

    let sealedCiphertext = sealAccountScopedBlobCiphertext({
      kind: 'connected_service_credential',
      material: { type: 'legacy', secret: credentials.encryption.secret },
      payload: record,
      randomBytes: (length) => randomBytes(length),
    });

    const api = {
      getConnectedServiceCredentialSealed: vi.fn(async () => ({
        sealed: { format: 'account_scoped_v1', ciphertext: sealedCiphertext },
        metadata: { kind: 'oauth', providerEmail: null, providerAccountId: 'acct', expiresAt: now + 10_000 },
      })),
      acquireConnectedServiceRefreshLease: vi.fn(async () => ({ acquired: true, leaseUntil: now + 60_000 })),
      registerConnectedServiceCredentialSealed: vi.fn(async (params: { sealed: { ciphertext: string } }) => {
        sealedCiphertext = params.sealed.ciphertext;
      }),
    } as unknown as ApiClient;
    completeCredentialAuthorityBoundaryFixture(api);

    // Each refresh-token POST rotates: rt0 -> rt1 (only the FIRST POST is honored). A second concurrent
    // POST presenting the already-consumed rt0 would mint a superseded token. We assert it never happens.
    const issuedRefreshTokens = new Set<string>();
    const fetchMock = vi.fn(async (_input: unknown, init?: RequestInit) => {
      if (init?.method === 'GET') {
        return {
          ok: true,
          status: 200,
          json: async () => ({}),
        };
      }
      await new Promise((resolve) => setTimeout(resolve, 10));
      const tokenSuffix = issuedRefreshTokens.size + 1;
      issuedRefreshTokens.add(`rt${tokenSuffix}`);
      return {
        ok: true,
        json: async () => ({
          access_token: `access-${tokenSuffix}`,
          refresh_token: `rt${tokenSuffix}`,
          expires_in: 3600,
        }),
      };
    });
    vi.stubGlobal('fetch', fetchMock as unknown as typeof fetch);

    const coordinator = new ConnectedServiceRefreshCoordinator({
      api,
      credentials,
      machineIdProvider: () => 'machine-1',
      activeServerDir,
      baseDir,
      refreshWindowMs: 60_000,
      refreshLeaseMs: 30_000,
      now: () => now,
    });

    coordinator.registerSpawnTarget({
      pid: 123,
      agentId: 'claude',
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: { 'claude-subscription': { source: 'connected', profileId: 'work' } },
      },
      materializationKey: 'session-1',
    });

    const nonForced = coordinator.tickOnce();
    const forced = coordinator.refreshConnectedServiceCredentialForRuntimeAuthFailure({
      serviceId: 'claude-subscription',
      profileId: 'work',
    });

    const [, forcedResult] = await Promise.all([nonForced, forced]);

    // Exactly ONE network rotation and ONE lease acquisition for the shared binding.
    expect(fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(1);
    expect(api.acquireConnectedServiceRefreshLease).toHaveBeenCalledTimes(1);
    expect(api.registerConnectedServiceCredentialSealed).toHaveBeenCalledTimes(1);
    // The forced caller adopts the single coalesced rotation rather than racing a second one.
    expect(forcedResult.status).toBe('refreshed');
    expect(forcedResult.credential?.kind).toBe('oauth');
    expect(forcedResult.credential?.oauth?.accessToken).toBe('access-1');
  });

  it('runs a forced refresh after an in-flight forced refresh adopts the first rotation', async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-refresh-forced-join-forced-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-server-refresh-forced-join-forced-'));

    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    if (credentials.encryption.type !== 'legacy') throw new Error('fixture');

    const now = 1_000_000;
    const record = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'claude-subscription',
      profileId: 'work',
      kind: 'oauth',
      // Far-future expiry: a non-forced refresh would early-return not_needed; both callers here are forced.
      expiresAt: now + 10 * 60_000,
      oauth: {
        accessToken: 'old-access',
        refreshToken: 'rt0',
        idToken: null,
        scope: null,
        tokenType: null,
        providerAccountId: 'acct',
        providerEmail: null,
      },
    });

    let sealedCiphertext = sealAccountScopedBlobCiphertext({
      kind: 'connected_service_credential',
      material: { type: 'legacy', secret: credentials.encryption.secret },
      payload: record,
      randomBytes: (length) => randomBytes(length),
    });

    const api = {
      getConnectedServiceCredentialSealed: vi.fn(async () => ({
        sealed: { format: 'account_scoped_v1', ciphertext: sealedCiphertext },
        metadata: { kind: 'oauth', providerEmail: null, providerAccountId: 'acct', expiresAt: now + 10 * 60_000 },
      })),
      acquireConnectedServiceRefreshLease: vi.fn(async () => ({ acquired: true, leaseUntil: now + 60_000 })),
      registerConnectedServiceCredentialSealed: vi.fn(async (params: { sealed: { ciphertext: string } }) => {
        sealedCiphertext = params.sealed.ciphertext;
      }),
    } as unknown as ApiClient;
    completeCredentialAuthorityBoundaryFixture(api);

    const fetchMock = vi.fn(async (_input: unknown, init?: RequestInit) => {
      if (init?.method === 'GET') {
        return {
          ok: true,
          status: 200,
          json: async () => ({}),
        };
      }
      await new Promise((resolve) => setTimeout(resolve, 10));
      return {
        ok: true,
        json: async () => ({ access_token: 'access-1', refresh_token: 'rt1', expires_in: 3600 }),
      };
    });
    vi.stubGlobal('fetch', fetchMock as unknown as typeof fetch);

    const coordinator = new ConnectedServiceRefreshCoordinator({
      api,
      credentials,
      machineIdProvider: () => 'machine-1',
      activeServerDir,
      baseDir,
      refreshWindowMs: 60_000,
      refreshLeaseMs: 30_000,
      now: () => now,
    });

    const first = coordinator.refreshConnectedServiceCredentialForRuntimeAuthFailure({
      serviceId: 'claude-subscription',
      profileId: 'work',
    });
    const second = coordinator.refreshConnectedServiceCredentialForRuntimeAuthFailure({
      serviceId: 'claude-subscription',
      profileId: 'work',
    });

    const [firstResult, secondResult] = await Promise.all([first, second]);

    expect(fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(1);
    expect(api.acquireConnectedServiceRefreshLease).toHaveBeenCalledTimes(1);
    expect(firstResult.credential?.oauth?.accessToken).toBe('access-1');
    expect(secondResult.credential?.oauth?.accessToken).toBe('access-1');
  });

  it('still allows a sequential forced refresh after a prior refresh completes', async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-refresh-sequential-forced-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-server-refresh-sequential-forced-'));

    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    if (credentials.encryption.type !== 'legacy') throw new Error('fixture');

    const now = 1_000_000;
    const record = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'claude-subscription',
      profileId: 'work',
      kind: 'oauth',
      expiresAt: now + 10_000,
      oauth: {
        accessToken: 'old-access',
        refreshToken: 'rt0',
        idToken: null,
        scope: null,
        tokenType: null,
        providerAccountId: 'acct',
        providerEmail: null,
      },
    });

    let sealedCiphertext = sealAccountScopedBlobCiphertext({
      kind: 'connected_service_credential',
      material: { type: 'legacy', secret: credentials.encryption.secret },
      payload: record,
      randomBytes: (length) => randomBytes(length),
    });

    const api = {
      getConnectedServiceCredentialSealed: vi.fn(async () => ({
        sealed: { format: 'account_scoped_v1', ciphertext: sealedCiphertext },
        metadata: { kind: 'oauth', providerEmail: null, providerAccountId: 'acct', expiresAt: now + 10_000 },
      })),
      acquireConnectedServiceRefreshLease: vi.fn(async () => ({ acquired: true, leaseUntil: now + 60_000 })),
      registerConnectedServiceCredentialSealed: vi.fn(async (params: { sealed: { ciphertext: string } }) => {
        sealedCiphertext = params.sealed.ciphertext;
      }),
    } as unknown as ApiClient;
    completeCredentialAuthorityBoundaryFixture(api);

    let rotation = 0;
    const fetchMock = vi.fn(async (_input: unknown, init?: RequestInit) => {
      if (init?.method === 'GET') {
        return {
          ok: true,
          status: 200,
          json: async () => ({}),
        };
      }
      rotation += 1;
      const current = rotation;
      return {
        ok: true,
        json: async () => ({ access_token: `access-${current}`, refresh_token: `rt${current}`, expires_in: 3600 }),
      };
    });
    vi.stubGlobal('fetch', fetchMock as unknown as typeof fetch);

    const coordinator = new ConnectedServiceRefreshCoordinator({
      api,
      credentials,
      machineIdProvider: () => 'machine-1',
      activeServerDir,
      baseDir,
      refreshWindowMs: 60_000,
      refreshLeaseMs: 30_000,
      now: () => now,
    });

    const firstResult = await coordinator.refreshConnectedServiceCredentialForRuntimeAuthFailure({
      serviceId: 'claude-subscription',
      profileId: 'work',
    });
    const secondResult = await coordinator.refreshConnectedServiceCredentialForRuntimeAuthFailure({
      serviceId: 'claude-subscription',
      profileId: 'work',
    });

    // Two fully sequential forced refreshes (no overlap) each perform their own rotation.
    expect(fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(2);
    expect(firstResult.credential?.oauth?.accessToken).toBe('access-1');
    expect(secondResult.credential?.oauth?.accessToken).toBe('access-2');
  });

  it('refreshes distinct bindings concurrently without cross-binding serialization', async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-refresh-distinct-bindings-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-server-refresh-distinct-bindings-'));

    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    if (credentials.encryption.type !== 'legacy') throw new Error('fixture');

    const now = 1_000_000;
    const recordFor = (profileId: string) => buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'claude-subscription',
      profileId,
      kind: 'oauth',
      expiresAt: now + 10_000,
      oauth: {
        accessToken: `old-access-${profileId}`,
        refreshToken: `rt0-${profileId}`,
        idToken: null,
        scope: null,
        tokenType: null,
        providerAccountId: 'acct',
        providerEmail: null,
      },
    });
    const sealedByProfile = new Map<string, string>([
      ['work', sealAccountScopedBlobCiphertext({
        kind: 'connected_service_credential',
        material: { type: 'legacy', secret: credentials.encryption.secret },
        payload: recordFor('work'),
        randomBytes: (length) => randomBytes(length),
      })],
      ['home', sealAccountScopedBlobCiphertext({
        kind: 'connected_service_credential',
        material: { type: 'legacy', secret: credentials.encryption.secret },
        payload: recordFor('home'),
        randomBytes: (length) => randomBytes(length),
      })],
    ]);

    let concurrentReads = 0;
    let maxConcurrentReads = 0;
    const api = {
      getConnectedServiceCredentialSealed: vi.fn(async (params: { profileId: string }) => {
        concurrentReads += 1;
        maxConcurrentReads = Math.max(maxConcurrentReads, concurrentReads);
        await new Promise((resolve) => setTimeout(resolve, 10));
        concurrentReads -= 1;
        return {
          sealed: { format: 'account_scoped_v1', ciphertext: sealedByProfile.get(params.profileId)! },
          metadata: { kind: 'oauth', providerEmail: null, providerAccountId: 'acct', expiresAt: now + 10_000 },
        };
      }),
      acquireConnectedServiceRefreshLease: vi.fn(async () => ({ acquired: true, leaseUntil: now + 60_000 })),
      registerConnectedServiceCredentialSealed: vi.fn(async (params: { profileId: string; sealed: { ciphertext: string } }) => {
        sealedByProfile.set(params.profileId, params.sealed.ciphertext);
      }),
    } as unknown as ApiClient;
    completeCredentialAuthorityBoundaryFixture(api);

    const fetchMock = vi.fn(async () => ({
      ok: true,
      json: async () => ({ access_token: 'new-access', refresh_token: 'new-refresh', expires_in: 3600 }),
    }));
    vi.stubGlobal('fetch', fetchMock as unknown as typeof fetch);

    const coordinator = new ConnectedServiceRefreshCoordinator({
      api,
      credentials,
      machineIdProvider: () => 'machine-1',
      activeServerDir,
      baseDir,
      refreshWindowMs: 60_000,
      refreshLeaseMs: 30_000,
      now: () => now,
    });

    const [resultWork, resultHome] = await Promise.all([
      coordinator.refreshConnectedServiceCredentialForRuntimeAuthFailure({ serviceId: 'claude-subscription', profileId: 'work' }),
      coordinator.refreshConnectedServiceCredentialForRuntimeAuthFailure({ serviceId: 'claude-subscription', profileId: 'home' }),
    ]);

    expect(resultWork.status).toBe('refreshed');
    expect(resultHome.status).toBe('refreshed');
    expect(maxConcurrentReads).toBe(2);
  });

  it('propagates a refresh rejection to every coalesced joiner of the same binding', async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-refresh-error-propagation-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-server-refresh-error-propagation-'));

    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    if (credentials.encryption.type !== 'legacy') throw new Error('fixture');

    const now = 1_000_000;
    const record = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'claude-subscription',
      profileId: 'work',
      kind: 'oauth',
      expiresAt: now + 10_000,
      oauth: {
        accessToken: 'old-access',
        refreshToken: 'rt0',
        idToken: null,
        scope: null,
        tokenType: null,
        providerAccountId: 'acct',
        providerEmail: null,
      },
    });

    const sealedCiphertext = sealAccountScopedBlobCiphertext({
      kind: 'connected_service_credential',
      material: { type: 'legacy', secret: credentials.encryption.secret },
      payload: record,
      randomBytes: (length) => randomBytes(length),
    });

    const api = {
      getConnectedServiceCredentialSealed: vi.fn(async () => {
        await new Promise((resolve) => setTimeout(resolve, 10));
        throw new Error('credential read exploded');
      }),
      acquireConnectedServiceRefreshLease: vi.fn(async () => ({ acquired: true, leaseUntil: now + 60_000 })),
      registerConnectedServiceCredentialSealed: vi.fn(async () => {}),
    } as unknown as ApiClient;
    completeCredentialAuthorityBoundaryFixture(api);
    void sealedCiphertext;

    vi.stubGlobal('fetch', vi.fn() as unknown as typeof fetch);

    const coordinator = new ConnectedServiceRefreshCoordinator({
      api,
      credentials,
      machineIdProvider: () => 'machine-1',
      activeServerDir,
      baseDir,
      refreshWindowMs: 60_000,
      refreshLeaseMs: 30_000,
      now: () => now,
    });

    const first = coordinator.refreshConnectedServiceCredentialForRuntimeAuthFailure({ serviceId: 'claude-subscription', profileId: 'work' });
    const second = coordinator.refreshConnectedServiceCredentialForRuntimeAuthFailure({ serviceId: 'claude-subscription', profileId: 'work' });

    await expect(first).rejects.toThrow('credential read exploded');
    await expect(second).rejects.toThrow('credential read exploded');
    expect(api.getConnectedServiceCredentialSealed).toHaveBeenCalledTimes(1);
  });

  it('revision-guards missing-refresh-token health against a superseding credential', async () => {
    const now = 1_000_000;
    const leasedRevision = 'csr_abcdefghijklmnopqrstuv';
    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(17) },
    } satisfies Credentials;
    const record = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'openai-codex',
      profileId: 'work',
      kind: 'oauth',
      expiresAt: now - 1,
      oauth: {
        accessToken: 'old-access',
        refreshToken: ' ',
        idToken: null,
        scope: null,
        tokenType: null,
        providerAccountId: 'acct',
        providerEmail: null,
      },
    });
    const updateConnectedServiceCredentialHealth = vi.fn(async () => ({
      error: 'connect_credential_mutation_superseded' as const,
      reason: 'revision_mismatch' as const,
      credentialRevision: 'csr_bcdefghijklmnopqrstuvw',
    }));
    const onCredentialHealthNotification = vi.fn(async () => {});
    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
      getConnectedServiceCredentialPlain: vi.fn(async () => ({
        credentialRevision: leasedRevision,
        content: { t: 'plain' as const, v: record },
      })),
      acquireConnectedServiceRefreshLease: vi.fn(async () => ({
        acquired: true,
        leaseUntil: now + 60_000,
        ownerId: 'machine-1:daemon-a',
        credentialRevision: leasedRevision,
      })),
      updateConnectedServiceCredentialHealth,
    } as unknown as ApiClient;
    completeCredentialAuthorityBoundaryFixture(api);
    const coordinator = new ConnectedServiceRefreshCoordinator({
      api,
      credentials,
      machineIdProvider: () => 'machine-1',
      ownerIdProvider: () => 'machine-1:daemon-a',
      activeServerDir: '/tmp/happier-active',
      baseDir: '/tmp/happier-base',
      refreshWindowMs: 60_000,
      refreshLeaseMs: 30_000,
      now: () => now,
      onCredentialHealthNotification,
    });

    const result = await coordinator.refreshConnectedServiceCredentialForSpawnPreflight({
      serviceId: 'openai-codex',
      profileId: 'work',
    });

    expect(result.status).toBe('refresh_failed');
    expect(updateConnectedServiceCredentialHealth).toHaveBeenCalledWith(expect.objectContaining({
      expectedCredentialRevision: leasedRevision,
      health: expect.objectContaining({
        status: 'needs_reauth',
        lastRefreshFailureKind: 'missing_refresh_token',
      }),
    }));
    expect(onCredentialHealthNotification).not.toHaveBeenCalled();
  });

  it('persists reauth-required credential health for invalid provider refresh grants without raw provider bodies', async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-refresh-invalid-grant-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-server-refresh-invalid-grant-'));

    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    if (credentials.encryption.type !== 'legacy') throw new Error('fixture');

    const now = 1_000_000;
    const record = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'openai-codex',
      profileId: 'work',
      kind: 'oauth',
      expiresAt: now + 10 * 60_000,
      oauth: {
        accessToken: 'old-access',
        refreshToken: 'secret-refresh-token',
        idToken: null,
        scope: null,
        tokenType: null,
        providerAccountId: 'acct',
        providerEmail: null,
      },
    });

    const sealedCiphertext = sealAccountScopedBlobCiphertext({
      kind: 'connected_service_credential',
      material: { type: 'legacy', secret: credentials.encryption.secret },
      payload: record,
      randomBytes: (length) => randomBytes(length),
    });

    const updateConnectedServiceCredentialHealth = vi.fn(async () => {});
    const api = {
      getConnectedServiceCredentialSealed: vi.fn(async () => ({
        sealed: { format: 'account_scoped_v1', ciphertext: sealedCiphertext },
        metadata: { kind: 'oauth', providerEmail: null, providerAccountId: 'acct', expiresAt: now + 10 * 60_000 },
      })),
      acquireConnectedServiceRefreshLease: vi.fn(async () => ({ acquired: true, leaseUntil: now + 60_000 })),
      registerConnectedServiceCredentialSealed: vi.fn(async () => {}),
      updateConnectedServiceCredentialHealth,
    } as unknown as ApiClient;
    completeCredentialAuthorityBoundaryFixture(api);

    const fetchMock = vi.fn(async () => ({
      ok: false,
      status: 400,
      statusText: 'bad request',
      text: async () => JSON.stringify({ error: 'invalid_grant', refresh_token: 'secret-refresh-token' }),
    }));
    vi.stubGlobal('fetch', fetchMock as unknown as typeof fetch);

    const logRefreshDiagnostic = vi.fn();
    const onCredentialHealthNotification = vi.fn(async () => {
      throw new AxiosError('notification unavailable Authorization: Bearer SECRET', 'ECONNRESET', {
        method: 'post',
        url: 'https://api.example.test/health?token=SECRET',
        headers: new AxiosHeaders({ Authorization: 'Bearer SECRET' }),
        data: { refresh_token: 'secret-refresh-token' },
      });
    });
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    const debug = vi.spyOn(logger, 'debug').mockImplementation(() => {});
    let result: Awaited<ReturnType<ConnectedServiceRefreshCoordinator['refreshConnectedServiceCredentialForQuota']>> | undefined;
    try {
      const coordinator = new ConnectedServiceRefreshCoordinator({
        api,
        credentials,
        machineIdProvider: () => 'machine-1',
        activeServerDir,
        baseDir,
        refreshWindowMs: 60_000,
        refreshLeaseMs: 30_000,
        now: () => now,
        logRefreshDiagnostic,
        onCredentialHealthNotification,
      } as unknown as ConstructorParameters<typeof ConnectedServiceRefreshCoordinator>[0]);

      const targetRegistration = {
        pid: 123,
        agentId: 'codex',
        connectedServicesBindingsRaw: {
          v: 1,
          bindingsByServiceId: { 'openai-codex': { source: 'connected', profileId: 'work' } },
        },
        materializationKey: 'materialization-identity-1',
        sessionId: 'happy-session-1',
      } as Parameters<ConnectedServiceRefreshCoordinator['registerSpawnTarget']>[0] & {
        sessionId: string;
      };
      coordinator.registerSpawnTarget(targetRegistration);

      result = await coordinator.refreshConnectedServiceCredentialForQuota({
        serviceId: 'openai-codex',
        profileId: 'work',
        force: true,
      });

      expect(warn).toHaveBeenCalledWith(
        '[DAEMON RUN] Failed to dispatch connected-service credential health notification',
        expect.objectContaining({
          serviceId: 'openai-codex',
          profileId: 'work',
          status: 'refresh_failed',
          category: 'invalid_grant',
        }),
      );
      expect(debug).not.toHaveBeenCalledWith(
        '[DAEMON RUN] Failed to dispatch connected-service credential health notification',
        expect.anything(),
      );
      const warned = JSON.stringify(warn.mock.calls);
      expect(warned).not.toContain('Bearer SECRET');
      expect(warned).not.toContain('secret-refresh-token');
      expect(warned).not.toContain('"headers"');
      expect(warned).not.toContain('"data"');
    } finally {
      warn.mockRestore();
      debug.mockRestore();
    }

    expect(result).toEqual({ record: null, reauthRequired: true });
    expect(api.updateConnectedServiceCredentialHealth).toHaveBeenCalledWith({
      serviceId: 'openai-codex',
      profileId: 'work',
      expectedCredentialRevision: expect.any(String),
      health: {
        v: 1,
        status: 'needs_reauth',
        reconnectRequired: true,
        lastRefreshAttemptAt: now,
        lastRefreshFailureAt: now,
        lastRefreshFailureKind: 'invalid_grant',
        providerHttpStatus: 400,
        providerErrorCode: 'invalid_grant',
      },
    });
    expect(logRefreshDiagnostic).toHaveBeenCalledWith(expect.objectContaining({
      serviceId: 'openai-codex',
      profileId: 'work',
      reason: 'quota_bridge',
      status: 'refresh_failed',
      category: 'invalid_grant',
      providerStatus: 400,
      providerErrorCode: 'invalid_grant',
      expiryAgeMs: -600_000,
      refreshWindowMs: 60_000,
    }));
    expect(onCredentialHealthNotification).toHaveBeenCalledWith(expect.objectContaining({
      diagnostic: expect.objectContaining({
        serviceId: 'openai-codex',
        profileId: 'work',
        status: 'refresh_failed',
        category: 'invalid_grant',
        providerStatus: 400,
        providerErrorCode: 'invalid_grant',
      }),
      healthStatus: 'reconnect_required',
      affectedTargets: [expect.objectContaining({
        pid: 123,
        agentId: 'codex',
        sessionId: 'happy-session-1',
      })],
    }));
    expect(JSON.stringify(updateConnectedServiceCredentialHealth.mock.calls)).not.toContain('secret-refresh-token');
    expect(JSON.stringify(logRefreshDiagnostic.mock.calls)).not.toContain('secret-refresh-token');
    expect(JSON.stringify(onCredentialHealthNotification.mock.calls)).not.toContain('secret-refresh-token');
  });

  it('keeps a token-endpoint 403 without an OAuth grant verdict retryable instead of latching reconnect for every machine', async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-refresh-forbidden-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-server-refresh-forbidden-'));

    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    if (credentials.encryption.type !== 'legacy') throw new Error('fixture');

    const now = 1_000_000;
    const record = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'claude-subscription',
      profileId: 'work',
      kind: 'oauth',
      expiresAt: now + 6 * 60 * 60_000,
      oauth: {
        accessToken: 'old-access',
        refreshToken: 'secret-refresh-token',
        idToken: null,
        scope: null,
        tokenType: null,
        providerAccountId: 'acct',
        providerEmail: null,
      },
    });

    const sealedCiphertext = sealAccountScopedBlobCiphertext({
      kind: 'connected_service_credential',
      material: { type: 'legacy', secret: credentials.encryption.secret },
      payload: record,
      randomBytes: (length) => randomBytes(length),
    });

    const updateConnectedServiceCredentialHealth = vi.fn(async () => {});
    const api = {
      getConnectedServiceCredentialSealed: vi.fn(async () => ({
        sealed: { format: 'account_scoped_v1', ciphertext: sealedCiphertext },
        metadata: { kind: 'oauth', providerEmail: null, providerAccountId: 'acct', expiresAt: now + 6 * 60 * 60_000 },
      })),
      acquireConnectedServiceRefreshLease: vi.fn(async () => ({ acquired: true, leaseUntil: now + 60_000 })),
      registerConnectedServiceCredentialSealed: vi.fn(async () => {}),
      updateConnectedServiceCredentialHealth,
    } as unknown as ApiClient;
    completeCredentialAuthorityBoundaryFixture(api);

    // An edge or policy block on one machine's network: the provider never judged the grant.
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: false,
      status: 403,
      statusText: 'Forbidden',
      text: async () => JSON.stringify({ error: 'forbidden' }),
    })) as unknown as typeof fetch);

    const onCredentialHealthNotification = vi.fn(async () => {});
    const coordinator = new ConnectedServiceRefreshCoordinator({
      api,
      credentials,
      machineIdProvider: () => 'machine-1',
      activeServerDir,
      baseDir,
      refreshWindowMs: 60_000,
      refreshLeaseMs: 30_000,
      now: () => now,
      onCredentialHealthNotification,
    } as unknown as ConstructorParameters<typeof ConnectedServiceRefreshCoordinator>[0]);

    const result = await coordinator.refreshConnectedServiceCredentialForQuota({
      serviceId: 'claude-subscription',
      profileId: 'work',
      force: true,
    });

    expect(result).toEqual({ record: null, reauthRequired: false });
    expect(updateConnectedServiceCredentialHealth).toHaveBeenCalledWith({
      serviceId: 'claude-subscription',
      profileId: 'work',
      expectedCredentialRevision: expect.any(String),
      health: {
        v: 1,
        status: 'refresh_failed_retryable',
        reconnectRequired: false,
        lastRefreshAttemptAt: now,
        lastRefreshFailureAt: now,
        lastRefreshFailureKind: 'unknown',
        providerHttpStatus: 403,
        providerErrorCode: 'forbidden',
      },
    });
    expect(onCredentialHealthNotification).toHaveBeenCalledWith(expect.objectContaining({
      healthStatus: 'refresh_failed_retryable',
    }));
  });

  it('does not harvest a Claude Code refresh token from a materialized profile home before persisting invalid-grant health', async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-claude-harvest-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-server-claude-harvest-'));

    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    if (credentials.encryption.type !== 'legacy') throw new Error('fixture');

    const now = 1_000_000;
    const record = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'claude-subscription',
      profileId: 'work',
      kind: 'oauth',
      expiresAt: now + 10 * 60_000,
      oauth: {
        accessToken: 'old-access',
        refreshToken: 'stale-daemon-refresh',
        idToken: null,
        scope: 'user:inference user:profile user:sessions:claude_code',
        tokenType: 'Bearer',
        providerAccountId: 'acct',
        providerEmail: 'claude@example.com',
      },
    });

    let sealedCiphertext = sealAccountScopedBlobCiphertext({
      kind: 'connected_service_credential',
      material: { type: 'legacy', secret: credentials.encryption.secret },
      payload: record,
      randomBytes: (length) => randomBytes(length),
    });

    const profileClaudeConfigDir = resolveClaudeConnectedServiceStableConfigDir({
      activeServerDir,
      serviceId: 'claude-subscription',
      fallbackProfileId: 'work',
      selection: {
        kind: 'profile',
        serviceId: 'claude-subscription',
        profileId: 'work',
        record,
      },
    });
    if (!profileClaudeConfigDir) throw new Error('expected profile config dir');
    await mkdir(profileClaudeConfigDir, { recursive: true });
    await writeFile(
      join(profileClaudeConfigDir, '.credentials.json'),
      `${JSON.stringify({
        claudeAiOauth: {
          accessToken: 'rotated-materialized-access',
          refreshToken: 'rotated-materialized-refresh',
          expiresAt: now + 20 * 60_000,
          scopes: ['user:inference', 'user:profile', 'user:sessions:claude_code'],
        },
      })}\n`,
    );

    const updateConnectedServiceCredentialHealth = vi.fn(async () => {});
    const api = {
      getConnectedServiceCredentialSealed: vi.fn(async () => ({
        sealed: { format: 'account_scoped_v1', ciphertext: sealedCiphertext },
        metadata: {
          kind: 'oauth',
          providerEmail: 'claude@example.com',
          providerAccountId: 'acct',
          expiresAt: now + 10 * 60_000,
        },
      })),
      acquireConnectedServiceRefreshLease: vi.fn(async () => ({ acquired: true, leaseUntil: now + 60_000 })),
      registerConnectedServiceCredentialSealed: vi.fn(async (params: { sealed: { ciphertext: string } }) => {
        sealedCiphertext = params.sealed.ciphertext;
      }),
      updateConnectedServiceCredentialHealth,
    } as unknown as ApiClient;
    completeCredentialAuthorityBoundaryFixture(api);

    const refreshTokensSeen: string[] = [];
    const fetchMock = vi.fn(async (_input: unknown, init?: RequestInit) => {
      const body = typeof init?.body === 'string' ? JSON.parse(init.body) as { refresh_token?: string } : {};
      refreshTokensSeen.push(body.refresh_token ?? '');
      if (body.refresh_token === 'stale-daemon-refresh') {
        return {
          ok: false,
          status: 400,
          statusText: 'bad request',
          text: async () => JSON.stringify({ error: 'invalid_grant' }),
        };
      }
      return {
        ok: true,
        json: async () => ({
          access_token: 'recovered-claude-access',
          refresh_token: 'recovered-claude-refresh',
          expires_in: 3600,
          scope: 'user:inference user:profile user:sessions:claude_code',
          token_type: 'Bearer',
          account: { uuid: 'acct', email_address: 'claude@example.com' },
        }),
      };
    });
    vi.stubGlobal('fetch', fetchMock as unknown as typeof fetch);

    const logRefreshDiagnostic = vi.fn();
    const coordinator = new ConnectedServiceRefreshCoordinator({
      api,
      credentials,
      machineIdProvider: () => 'machine-1',
      activeServerDir,
      baseDir,
      refreshWindowMs: 60_000,
      refreshLeaseMs: 30_000,
      now: () => now,
      logRefreshDiagnostic,
    });

    await expect(coordinator.refreshConnectedServiceCredentialForQuota({
      serviceId: 'claude-subscription',
      profileId: 'work',
      force: true,
    })).resolves.toEqual({ record: null, reauthRequired: true });

    expect(refreshTokensSeen).toEqual(['stale-daemon-refresh']);
    expect(updateConnectedServiceCredentialHealth).toHaveBeenCalledWith({
      serviceId: 'claude-subscription',
      profileId: 'work',
      expectedCredentialRevision: expect.any(String),
      health: {
        v: 1,
        status: 'needs_reauth',
        reconnectRequired: true,
        lastRefreshAttemptAt: now,
        lastRefreshFailureAt: now,
        lastRefreshFailureKind: 'invalid_grant',
        providerHttpStatus: 400,
        providerErrorCode: 'invalid_grant',
      },
    });
    expect(JSON.stringify(updateConnectedServiceCredentialHealth.mock.calls)).not.toContain('rotated-materialized-refresh');
    expect(JSON.stringify(logRefreshDiagnostic.mock.calls)).not.toContain('rotated-materialized-refresh');
    expect(api.registerConnectedServiceCredentialSealed).not.toHaveBeenCalled();
  });

  it('warns when credential health persistence fails after refresh', async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-refresh-health-warn-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-server-refresh-health-warn-'));

    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    if (credentials.encryption.type !== 'legacy') throw new Error('fixture');

    const now = 1_000_000;
    const record = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'openai-codex',
      profileId: 'work',
      kind: 'oauth',
      expiresAt: now + 10 * 60_000,
      oauth: {
        accessToken: 'old-access',
        refreshToken: 'secret-refresh-token',
        idToken: null,
        scope: null,
        tokenType: null,
        providerAccountId: 'acct',
        providerEmail: null,
      },
    });

    const sealedCiphertext = sealAccountScopedBlobCiphertext({
      kind: 'connected_service_credential',
      material: { type: 'legacy', secret: credentials.encryption.secret },
      payload: record,
      randomBytes: (length) => randomBytes(length),
    });

    const api = {
      getConnectedServiceCredentialSealed: vi.fn(async () => ({
        sealed: { format: 'account_scoped_v1', ciphertext: sealedCiphertext },
        metadata: { kind: 'oauth', providerEmail: null, providerAccountId: 'acct', expiresAt: now + 10 * 60_000 },
      })),
      acquireConnectedServiceRefreshLease: vi.fn(async () => ({ acquired: true, leaseUntil: now + 60_000 })),
      registerConnectedServiceCredentialSealed: vi.fn(async () => {}),
      updateConnectedServiceCredentialHealth: vi.fn(async () => {
        throw new AxiosError('health write unavailable Authorization: Bearer SECRET', 'ECONNRESET', {
          method: 'post',
          url: 'https://api.example.test/health?token=SECRET',
          headers: new AxiosHeaders({ Authorization: 'Bearer SECRET' }),
          data: { refresh_token: 'secret-refresh-token' },
        });
      }),
    } as unknown as ApiClient;
    completeCredentialAuthorityBoundaryFixture(api);

    const fetchMock = vi.fn(async () => ({
      ok: false,
      status: 400,
      statusText: 'bad request',
      text: async () => JSON.stringify({ error: 'invalid_grant', refresh_token: 'secret-refresh-token' }),
    }));
    vi.stubGlobal('fetch', fetchMock as unknown as typeof fetch);

    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    const debug = vi.spyOn(logger, 'debug').mockImplementation(() => {});
    try {
      const coordinator = new ConnectedServiceRefreshCoordinator({
        api,
        credentials,
        machineIdProvider: () => 'machine-1',
        activeServerDir,
        baseDir,
        refreshWindowMs: 60_000,
        refreshLeaseMs: 30_000,
        now: () => now,
      } as unknown as ConstructorParameters<typeof ConnectedServiceRefreshCoordinator>[0]);

      await expect(coordinator.refreshConnectedServiceCredentialForQuota({
        serviceId: 'openai-codex',
        profileId: 'work',
        force: true,
      })).resolves.toEqual({ record: null, reauthRequired: true });

      expect(warn).toHaveBeenCalledWith(
        '[DAEMON RUN] Failed to update connected-service credential health after refresh',
        expect.objectContaining({
          serviceId: 'openai-codex',
          profileId: 'work',
          status: 'refresh_failed',
          category: 'invalid_grant',
        }),
      );
      expect(debug).not.toHaveBeenCalledWith(
        '[DAEMON RUN] Failed to update connected-service credential health after refresh',
        expect.anything(),
      );
      const warned = JSON.stringify(warn.mock.calls);
      expect(warned).not.toContain('Bearer SECRET');
      expect(warned).not.toContain('secret-refresh-token');
      expect(warned).not.toContain('"headers"');
      expect(warned).not.toContain('"data"');
    } finally {
      warn.mockRestore();
      debug.mockRestore();
    }
  });

  it('reprobes scheduled reconnect-required credentials and clears health after a successful refresh', async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-refresh-needs-reauth-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-server-refresh-needs-reauth-'));

    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    if (credentials.encryption.type !== 'legacy') throw new Error('fixture');

    const now = 1_000_000;
    const record = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'openai-codex',
      profileId: 'work',
      kind: 'oauth',
      expiresAt: now + 30_000,
      oauth: {
        accessToken: 'old-access',
        refreshToken: 'recoverable-refresh',
        idToken: null,
        scope: null,
        tokenType: null,
        providerAccountId: 'acct',
        providerEmail: null,
      },
    });

    const sealedCiphertext = sealAccountScopedBlobCiphertext({
      kind: 'connected_service_credential',
      material: { type: 'legacy', secret: credentials.encryption.secret },
      payload: record,
      randomBytes: (length) => randomBytes(length),
    });

    const api = {
      getConnectedServiceCredentialSealed: vi.fn(async () => ({
        sealed: { format: 'account_scoped_v1', ciphertext: sealedCiphertext },
        metadata: { kind: 'oauth', providerEmail: null, providerAccountId: 'acct', expiresAt: now + 30_000 },
      })),
      listConnectedServiceProfiles: vi.fn(async () => ({
        serviceId: 'openai-codex',
        profiles: [{
          profileId: 'work',
          status: 'needs_reauth' as const,
          kind: 'oauth' as const,
          providerEmail: null,
          providerAccountId: 'acct',
          expiresAt: now + 30_000,
        }],
      })),
      acquireConnectedServiceRefreshLease: vi.fn(async () => ({ acquired: true, leaseUntil: now + 60_000 })),
      registerConnectedServiceCredentialSealed: vi.fn(async () => {}),
      updateConnectedServiceCredentialHealth: vi.fn(async () => {}),
    } as unknown as ApiClient;
    completeCredentialAuthorityBoundaryFixture(api);

    const fetchMock = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        access_token: 'recovered-access',
        refresh_token: 'recovered-refresh',
        expires_in: 3600,
      }),
    }));
    vi.stubGlobal('fetch', fetchMock as unknown as typeof fetch);

    const coordinator = new ConnectedServiceRefreshCoordinator({
      api,
      credentials,
      machineIdProvider: () => 'machine-1',
      activeServerDir,
      baseDir,
      refreshWindowMs: 60_000,
      refreshLeaseMs: 30_000,
      now: () => now,
      resolveProjectedCredentialHealth: () => ({ kind: 'present_but_unusable', status: 'needs_reauth' }),
    });

    coordinator.registerSpawnTarget({
      pid: 123,
      agentId: 'codex',
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: { 'openai-codex': { source: 'connected', profileId: 'work' } },
      },
      materializationKey: 'session-1',
    });

    await checkAndHandOut(coordinator);
    expect(api.listConnectedServiceProfiles).not.toHaveBeenCalled();

    expect(api.acquireConnectedServiceRefreshLease).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(api.updateConnectedServiceCredentialHealth).toHaveBeenCalledWith({
      serviceId: 'openai-codex',
      profileId: 'work',
      expectedCredentialRevision: expect.any(String),
      health: {
        v: 1,
        status: 'connected',
        reconnectRequired: false,
        lastRefreshAttemptAt: now,
        lastRefreshSuccessAt: now,
      },
    });
  });

  it.each(['pushed', 'unknown', 'stale usable'] as const)('backs off reconnect-required reprobes with %s health after a transient failure', async (projection) => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-refresh-needs-reauth-backoff-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-server-refresh-needs-reauth-backoff-'));

    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    if (credentials.encryption.type !== 'legacy') throw new Error('fixture');

    let now = 1_000_000;
    const expiresAt = now + 30_000;
    let credentialRevision = 'csr_abcdefghijklmnopqrstuv';
    const record = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'openai-codex',
      profileId: 'work',
      kind: 'oauth',
      expiresAt,
      oauth: {
        accessToken: 'old-access',
        refreshToken: 'invalid-refresh',
        idToken: null,
        scope: null,
        tokenType: null,
        providerAccountId: 'acct',
        providerEmail: null,
      },
    });

    const sealedCiphertext = sealAccountScopedBlobCiphertext({
      kind: 'connected_service_credential',
      material: { type: 'legacy', secret: credentials.encryption.secret },
      payload: record,
      randomBytes: (length) => randomBytes(length),
    });

    const api = {
      getConnectedServiceCredentialSealed: vi.fn(async () => ({
        credentialRevision,
        sealed: { format: 'account_scoped_v1', ciphertext: sealedCiphertext },
        metadata: { kind: 'oauth', providerEmail: null, providerAccountId: 'acct', expiresAt },
      })),
      listConnectedServiceProfiles: vi.fn(async () => ({
        serviceId: 'openai-codex',
        profiles: [{
          profileId: 'work',
          status: 'needs_reauth' as const,
          kind: 'oauth' as const,
          providerEmail: null,
          providerAccountId: 'acct',
          expiresAt,
        }],
      })),
      acquireConnectedServiceRefreshLease: vi.fn(async () => ({ acquired: true, leaseUntil: now + 60_000 })),
      registerConnectedServiceCredentialSealed: vi.fn(async () => {}),
      updateConnectedServiceCredentialHealth: vi.fn(async () => {}),
    } as unknown as ApiClient;
    completeCredentialAuthorityBoundaryFixture(api);

    const fetchMock = vi.fn(async () => ({
      ok: false,
      status: 503,
      statusText: 'service unavailable',
      text: async () => JSON.stringify({ error: 'temporarily_unavailable' }),
    }));
    vi.stubGlobal('fetch', fetchMock as unknown as typeof fetch);

    const logRefreshDiagnostic = vi.fn();
    const coordinator = new ConnectedServiceRefreshCoordinator({
      api,
      credentials,
      machineIdProvider: () => 'machine-1',
      activeServerDir,
      baseDir,
      refreshWindowMs: 60_000,
      refreshLeaseMs: 30_000,
      now: () => now,
      resolveProjectedCredentialHealth: () => {
        if (projection === 'pushed') return { kind: 'present_but_unusable', status: 'needs_reauth' };
        if (projection === 'stale usable') return { kind: 'usable', status: 'connected' };
        return { kind: 'unknown' };
      },
      logRefreshDiagnostic,
    });

    coordinator.registerSpawnTarget({
      pid: 123,
      agentId: 'codex',
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: { 'openai-codex': { source: 'connected', profileId: 'work' } },
      },
      materializationKey: 'session-1',
    });

    if (projection === 'unknown') {
      now -= 60_000;
      await expect(coordinator.tickOnce()).resolves.toBeUndefined();
      expect(api.listConnectedServiceProfiles).not.toHaveBeenCalled();
      expect(fetchMock).not.toHaveBeenCalled();
      now += 60_000;
    }

    if (projection === 'stale usable') {
      fetchMock.mockResolvedValueOnce({
        ok: false,
        status: 400,
        statusText: 'bad request',
        text: async () => JSON.stringify({ error: 'invalid_grant' }),
      });
      await expect(coordinator.tickOnce()).rejects.toThrow('Connected services refresh tick failed');
      expect(api.updateConnectedServiceCredentialHealth).toHaveBeenCalledWith(expect.objectContaining({
        health: expect.objectContaining({ status: 'needs_reauth', reconnectRequired: true }),
      }));
      fetchMock.mockClear();
      vi.mocked(api.updateConnectedServiceCredentialHealth).mockClear();
      now += 30_000;
      await expect(coordinator.tickOnce()).resolves.toBeUndefined();
      expect(fetchMock).not.toHaveBeenCalled();
      now += 30_000;
    }

    await expect(coordinator.tickOnce()).resolves.toBeUndefined();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(api.updateConnectedServiceCredentialHealth).not.toHaveBeenCalled();
    expect(logRefreshDiagnostic).toHaveBeenLastCalledWith(expect.objectContaining({
      status: 'blocked_by_credential_health',
      reason: 'scheduled',
    }));

    now += 30_000;
    await expect(coordinator.tickOnce()).resolves.toBeUndefined();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(logRefreshDiagnostic).toHaveBeenLastCalledWith(expect.objectContaining({
      status: 'blocked_by_credential_health',
      reason: 'scheduled',
    }));

    now += projection === 'stale usable' ? 270_000 : 30_000;
    await expect(coordinator.tickOnce()).resolves.toBeUndefined();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(api.updateConnectedServiceCredentialHealth).not.toHaveBeenCalled();
    if (projection !== 'unknown') expect(api.listConnectedServiceProfiles).not.toHaveBeenCalled();

    if (projection === 'stale usable') {
      // A replacement from the credential authority retires the old revision's backoff.
      credentialRevision = 'csr_0000000000000000000001';
      await expect(coordinator.tickOnce()).rejects.toThrow('Connected services refresh tick failed');
      expect(fetchMock).toHaveBeenCalledTimes(3);
      expect(api.updateConnectedServiceCredentialHealth).toHaveBeenCalledWith(expect.objectContaining({
        expectedCredentialRevision: credentialRevision,
        health: expect.objectContaining({ status: 'refresh_failed_retryable', reconnectRequired: false }),
      }));
    }
  });

  it('returns an honest blocked-health spawn preflight result before the expiry-window shortcut', async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-spawn-health-gate-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-server-spawn-health-gate-'));

    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    if (credentials.encryption.type !== 'legacy') throw new Error('fixture');

    const now = 1_000_000;
    const record = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'openai-codex',
      profileId: 'work',
      kind: 'oauth',
      expiresAt: now + 10 * 60_000,
      oauth: {
        accessToken: 'old-access',
        refreshToken: 'invalid-refresh',
        idToken: null,
        scope: null,
        tokenType: null,
        providerAccountId: 'acct',
        providerEmail: null,
      },
    });

    const sealedCiphertext = sealAccountScopedBlobCiphertext({
      kind: 'connected_service_credential',
      material: { type: 'legacy', secret: credentials.encryption.secret },
      payload: record,
      randomBytes: (length) => randomBytes(length),
    });

    const api = {
      getConnectedServiceCredentialSealed: vi.fn(async () => ({
        sealed: { format: 'account_scoped_v1', ciphertext: sealedCiphertext },
        metadata: { kind: 'oauth', providerEmail: null, providerAccountId: 'acct', expiresAt: now + 10 * 60_000 },
      })),
      listConnectedServiceProfiles: vi.fn(async () => ({
        serviceId: 'openai-codex',
        profiles: [{
          profileId: 'work',
          status: 'needs_reauth' as const,
          kind: 'oauth' as const,
          providerEmail: null,
          providerAccountId: 'acct',
          expiresAt: now + 10 * 60_000,
        }],
      })),
      acquireConnectedServiceRefreshLease: vi.fn(async () => ({ acquired: true, leaseUntil: now + 60_000 })),
      registerConnectedServiceCredentialSealed: vi.fn(async () => {}),
      updateConnectedServiceCredentialHealth: vi.fn(async () => {}),
    } as unknown as ApiClient;
    completeCredentialAuthorityBoundaryFixture(api);

    const fetchMock = vi.fn(async () => {
      throw new Error('spawn preflight should not reach provider for reconnect-required credentials');
    });
    vi.stubGlobal('fetch', fetchMock as unknown as typeof fetch);

    const coordinator = new ConnectedServiceRefreshCoordinator({
      api,
      credentials,
      machineIdProvider: () => 'machine-1',
      activeServerDir,
      baseDir,
      refreshWindowMs: 60_000,
      refreshLeaseMs: 30_000,
      now: () => now,
    });

    const result = await coordinator.refreshConnectedServiceCredentialForSpawnPreflight({
      serviceId: 'openai-codex',
      profileId: 'work',
    });

    expect(result.status).toBe('blocked_by_credential_health');
    expect(result.diagnostic).toEqual(expect.objectContaining({
      serviceId: 'openai-codex',
      profileId: 'work',
      reason: 'spawn_preflight',
      expiresAt: now + 10 * 60_000,
    }));
    expect(result.diagnostic.category).toBeUndefined();
    expect(api.listConnectedServiceProfiles).toHaveBeenCalledWith({ serviceId: 'openai-codex', forceRefresh: true });
    expect(api.acquireConnectedServiceRefreshLease).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(api.updateConnectedServiceCredentialHealth).not.toHaveBeenCalled();
  });

  it('honors forced Claude spawn preflight refresh for future-dated OAuth credentials', async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-forced-claude-spawn-refresh-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-server-forced-claude-spawn-refresh-'));

    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    if (credentials.encryption.type !== 'legacy') throw new Error('fixture');

    const now = 1_000_000;
    let sealedCiphertext = sealAccountScopedBlobCiphertext({
      kind: 'connected_service_credential',
      material: { type: 'legacy', secret: credentials.encryption.secret },
      payload: buildConnectedServiceCredentialRecord({
        now,
        serviceId: 'claude-subscription',
        profileId: 'work',
        kind: 'oauth',
        expiresAt: now + 10 * 60_000,
        oauth: {
          accessToken: 'future-access',
          refreshToken: 'future-refresh',
          idToken: null,
          scope: 'user:inference user:profile user:sessions:claude_code',
          tokenType: 'Bearer',
          providerAccountId: 'acct',
          providerEmail: null,
        },
      }),
      randomBytes: (length) => randomBytes(length),
    });

    const api = {
      getConnectedServiceCredentialSealed: vi.fn(async () => ({
        sealed: { format: 'account_scoped_v1', ciphertext: sealedCiphertext },
        metadata: {
          kind: 'oauth',
          providerEmail: null,
          providerAccountId: 'acct',
          expiresAt: now + 10 * 60_000,
        },
      })),
      acquireConnectedServiceRefreshLease: vi.fn(async () => ({ acquired: true, leaseUntil: now + 60_000 })),
      registerConnectedServiceCredentialSealed: vi.fn(async (params: { sealed: { ciphertext: string } }) => {
        sealedCiphertext = params.sealed.ciphertext;
      }),
      updateConnectedServiceCredentialHealth: vi.fn(async () => {}),
    } as unknown as ApiClient;
    completeCredentialAuthorityBoundaryFixture(api);

    const fetchMock = vi.fn(async (_input: unknown, init?: RequestInit) => {
      if (init?.method === 'GET') {
        return {
          ok: true,
          status: 200,
          json: async () => ({}),
        };
      }
      return {
        ok: true,
        json: async () => ({
          access_token: 'forced-access',
          refresh_token: 'forced-refresh',
          expires_in: 3600,
        }),
      };
    });
    vi.stubGlobal('fetch', fetchMock as unknown as typeof fetch);

    const coordinator = new ConnectedServiceRefreshCoordinator({
      api,
      credentials,
      machineIdProvider: () => 'machine-1',
      activeServerDir,
      baseDir,
      refreshWindowMs: 60_000,
      refreshLeaseMs: 30_000,
      now: () => now,
    });

    const result = await coordinator.refreshConnectedServiceCredentialForSpawnPreflight({
      serviceId: 'claude-subscription',
      profileId: 'work',
      force: true,
    });

    expect(result.status).toBe('refreshed');
    expect(fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(1);
    expect(api.acquireConnectedServiceRefreshLease).toHaveBeenCalledTimes(1);
    expect(result.credential?.kind).toBe('oauth');
    if (!result.credential || result.credential.kind !== 'oauth') {
      throw new Error('expected oauth credential');
    }
    expect(result.credential.oauth.accessToken).toBe('forced-access');
  });

  it('redacts profile-health read failures before refresh', async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-spawn-health-read-redaction-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-server-spawn-health-read-redaction-'));

    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    if (credentials.encryption.type !== 'legacy') throw new Error('fixture');

    const now = 1_000_000;
    const record = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'openai-codex',
      profileId: 'work',
      kind: 'oauth',
      expiresAt: now + 10 * 60_000,
      oauth: {
        accessToken: 'old-access',
        refreshToken: 'old-refresh',
        idToken: null,
        scope: null,
        tokenType: null,
        providerAccountId: 'acct',
        providerEmail: null,
      },
    });

    const sealedCiphertext = sealAccountScopedBlobCiphertext({
      kind: 'connected_service_credential',
      material: { type: 'legacy', secret: credentials.encryption.secret },
      payload: record,
      randomBytes: (length) => randomBytes(length),
    });
    const warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => {});

    const api = {
      getConnectedServiceCredentialSealed: vi.fn(async () => ({
        sealed: { format: 'account_scoped_v1', ciphertext: sealedCiphertext },
        metadata: { kind: 'oauth', providerEmail: null, providerAccountId: 'acct', expiresAt: now + 10 * 60_000 },
      })),
      listConnectedServiceProfiles: vi.fn(async () => {
        throw new AxiosError('Request failed with Authorization: Bearer MESSAGE_SECRET', 'ERR_BAD_RESPONSE', {
          method: 'get',
          url: 'https://api.example.test/v3/connect/openai-codex/profiles?token=QUERY_SECRET',
          headers: new AxiosHeaders({ Authorization: 'Bearer HEADER_SECRET' }),
          data: { access_token: 'BODY_SECRET' },
        });
      }),
      acquireConnectedServiceRefreshLease: vi.fn(async () => ({ acquired: true, leaseUntil: now + 60_000 })),
      registerConnectedServiceCredentialSealed: vi.fn(async () => {}),
      updateConnectedServiceCredentialHealth: vi.fn(async () => {}),
    } as unknown as ApiClient;
    completeCredentialAuthorityBoundaryFixture(api);

    const coordinator = new ConnectedServiceRefreshCoordinator({
      api,
      credentials,
      machineIdProvider: () => 'machine-1',
      activeServerDir,
      baseDir,
      refreshWindowMs: 60_000,
      refreshLeaseMs: 30_000,
      now: () => now,
    });

    await expect(coordinator.refreshConnectedServiceCredentialForSpawnPreflight({
      serviceId: 'openai-codex',
      profileId: 'work',
    })).resolves.toEqual(expect.objectContaining({ status: 'not_needed' }));

    const payload = JSON.stringify(warnSpy.mock.calls.at(-1)?.[1]);
    expect(payload).toContain('https://api.example.test/v3/connect/openai-codex/profiles');
    expect(payload).not.toContain('MESSAGE_SECRET');
    expect(payload).not.toContain('QUERY_SECRET');
    expect(payload).not.toContain('HEADER_SECRET');
    expect(payload).not.toContain('BODY_SECRET');
    expect(payload).not.toContain('"headers"');
    expect(payload).not.toContain('"data"');
  });

  it('lets forced quota-bridge refresh bypass reconnect-required backoff and clear health', async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-quota-health-gate-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-server-quota-health-gate-'));

    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    if (credentials.encryption.type !== 'legacy') throw new Error('fixture');

    const now = 1_000_000;
    const record = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'openai-codex',
      profileId: 'work',
      kind: 'oauth',
      expiresAt: now + 10 * 60_000,
      oauth: {
        accessToken: 'old-access',
        refreshToken: 'recoverable-refresh',
        idToken: null,
        scope: null,
        tokenType: null,
        providerAccountId: 'acct',
        providerEmail: null,
      },
    });

    const sealedCiphertext = sealAccountScopedBlobCiphertext({
      kind: 'connected_service_credential',
      material: { type: 'legacy', secret: credentials.encryption.secret },
      payload: record,
      randomBytes: (length) => randomBytes(length),
    });

    const api = {
      getConnectedServiceCredentialSealed: vi.fn(async () => ({
        sealed: { format: 'account_scoped_v1', ciphertext: sealedCiphertext },
        metadata: { kind: 'oauth', providerEmail: null, providerAccountId: 'acct', expiresAt: now + 10 * 60_000 },
      })),
      listConnectedServiceProfiles: vi.fn(async () => ({
        serviceId: 'openai-codex',
        profiles: [{
          profileId: 'work',
          status: 'needs_reauth' as const,
          kind: 'oauth' as const,
          providerEmail: null,
          providerAccountId: 'acct',
          expiresAt: now + 10 * 60_000,
        }],
      })),
      acquireConnectedServiceRefreshLease: vi.fn(async () => ({ acquired: true, leaseUntil: now + 60_000 })),
      registerConnectedServiceCredentialSealed: vi.fn(async () => {}),
      updateConnectedServiceCredentialHealth: vi.fn(async () => {}),
    } as unknown as ApiClient;
    completeCredentialAuthorityBoundaryFixture(api);

    const fetchMock = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        access_token: 'quota-recovered-access',
        refresh_token: 'quota-recovered-refresh',
        expires_in: 3600,
      }),
    }));
    vi.stubGlobal('fetch', fetchMock as unknown as typeof fetch);

    const coordinator = new ConnectedServiceRefreshCoordinator({
      api,
      credentials,
      machineIdProvider: () => 'machine-1',
      activeServerDir,
      baseDir,
      refreshWindowMs: 60_000,
      refreshLeaseMs: 30_000,
      now: () => now,
    });

    await expect(coordinator.refreshConnectedServiceCredentialForQuota({
      serviceId: 'openai-codex',
      profileId: 'work',
      force: true,
    })).resolves.toEqual(expect.objectContaining({
      record: expect.objectContaining({ kind: 'oauth' }),
      reauthRequired: false,
    }));

    expect(api.listConnectedServiceProfiles).toHaveBeenCalledWith({ serviceId: 'openai-codex', forceRefresh: true });
    expect(api.acquireConnectedServiceRefreshLease).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(api.updateConnectedServiceCredentialHealth).toHaveBeenCalledWith({
      serviceId: 'openai-codex',
      profileId: 'work',
      expectedCredentialRevision: expect.any(String),
      health: {
        v: 1,
        status: 'connected',
        reconnectRequired: false,
        lastRefreshAttemptAt: now,
        lastRefreshSuccessAt: now,
      },
    });
  });

  it('refreshes the active group profile and re-materializes the selected group home for tracked group spawn targets', async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-refresh-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-server-refresh-'));

    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    if (credentials.encryption.type !== 'legacy') throw new Error('fixture');

    const now = 1_000_000;
    const record = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'openai-codex',
      profileId: 'backup',
      kind: 'oauth',
      expiresAt: now + 30_000,
      oauth: {
        accessToken: 'old-access',
        refreshToken: 'old-refresh',
        idToken: 'old-id',
        scope: null,
        tokenType: 'Bearer',
        providerAccountId: 'acct',
        providerEmail: 'alice@example.com',
      },
    });

    let sealedCiphertext = sealAccountScopedBlobCiphertext({
      kind: 'connected_service_credential',
      material: { type: 'legacy', secret: credentials.encryption.secret },
      payload: record,
      randomBytes: (length) => randomBytes(length),
    });

    const api = {
      getConnectedServiceCredentialSealed: vi.fn(async (params: { serviceId: string; profileId: string }) => {
        if (params.serviceId !== 'openai-codex' || params.profileId !== 'backup') {
          return null;
        }
        return {
          sealed: { format: 'account_scoped_v1', ciphertext: sealedCiphertext },
          metadata: {
            kind: 'oauth',
            providerEmail: 'alice@example.com',
            providerAccountId: 'acct',
            expiresAt: now + 30_000,
          },
        };
      }),
      acquireConnectedServiceRefreshLease: vi.fn(async () => ({ acquired: true, leaseUntil: now + 60_000 })),
      registerConnectedServiceCredentialSealed: vi.fn(async (params: { sealed: { ciphertext: string } }) => {
        sealedCiphertext = params.sealed.ciphertext;
      }),
      // Canonical group state matches the target's snapshot (active 'backup' at generation 7).
      getConnectedServiceAuthGroup: vi.fn(async () => ({
        serviceId: 'openai-codex',
        groupId: 'main',
        activeProfileId: 'backup',
        generation: 7,
      })),
    } as unknown as ApiClient;
    completeCredentialAuthorityBoundaryFixture(api);

    const fetchMock = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        access_token: 'new-access',
        refresh_token: 'new-refresh',
        id_token: 'new-id',
        expires_in: 3600,
      }),
    }));
    vi.stubGlobal('fetch', fetchMock as unknown as typeof fetch);

    const coordinator = new ConnectedServiceRefreshCoordinator({
      api,
      credentials,
      machineIdProvider: () => 'machine-1',
      activeServerDir,
      baseDir,
      refreshWindowMs: 60_000,
      refreshLeaseMs: 30_000,
      now: () => now,
    });

    const targetRegistration = {
      pid: 123,
      agentId: 'codex',
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: {
          'openai-codex': {
            source: 'connected',
            selection: 'group',
            profileId: 'work',
            groupId: 'main',
          },
        },
      },
      materializationKey: 'session-1',
      connectedServiceSelectionsEnv: {
        [HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY]: JSON.stringify([{
          kind: 'group',
          serviceId: 'openai-codex',
          groupId: 'main',
          activeProfileId: 'backup',
          fallbackProfileId: 'work',
          generation: 7,
        }]),
      },
    } as Parameters<ConnectedServiceRefreshCoordinator['registerSpawnTarget']>[0] & {
      connectedServiceSelectionsEnv: Record<string, string>;
    };

    coordinator.registerSpawnTarget(targetRegistration);

    await checkAndHandOut(coordinator);

    expect(api.getConnectedServiceCredentialSealed).toHaveBeenCalledWith({
      serviceId: 'openai-codex',
      profileId: 'backup',
    });

    const codexHome = resolveCodexHomeForMaterialization(activeServerDir, { kind: 'group', groupId: 'main' });
    const auth = JSON.parse(await readFile(join(codexHome, 'auth.json'), 'utf8'));
    expect(auth.access_token).toBe('new-access');
    expect(auth.refresh_token).toBe('new-refresh');
  });

  it('continues refreshing other bindings when one binding refresh fails', async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-refresh-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-server-refresh-'));

    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    if (credentials.encryption.type !== 'legacy') throw new Error('fixture');

    const now = 1_000_000;
    const openaiRecord = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'openai-codex',
      profileId: 'work',
      kind: 'oauth',
      expiresAt: now + 30_000,
      oauth: {
        accessToken: 'old-access',
        refreshToken: 'old-refresh',
        idToken: null,
        scope: null,
        tokenType: null,
        providerAccountId: 'acct',
        providerEmail: null,
      },
    });
    const geminiRecord = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'gemini',
      profileId: 'work',
      kind: 'oauth',
      expiresAt: now + 30_000,
      oauth: {
        accessToken: 'g-old-access',
        refreshToken: 'g-old-refresh',
        idToken: null,
        scope: null,
        tokenType: null,
        providerAccountId: null,
        providerEmail: null,
      },
    });

    const sealedByServiceId = new Map<string, string>();
    sealedByServiceId.set('openai-codex', sealAccountScopedBlobCiphertext({
      kind: 'connected_service_credential',
      material: { type: 'legacy', secret: credentials.encryption.secret },
      payload: openaiRecord,
      randomBytes: (length) => randomBytes(length),
    }));
    sealedByServiceId.set('gemini', sealAccountScopedBlobCiphertext({
      kind: 'connected_service_credential',
      material: { type: 'legacy', secret: credentials.encryption.secret },
      payload: geminiRecord,
      randomBytes: (length) => randomBytes(length),
    }));

    const api = {
      getConnectedServiceCredentialSealed: vi.fn(async (params: { serviceId: string }) => ({
        sealed: { format: 'account_scoped_v1', ciphertext: sealedByServiceId.get(params.serviceId)! },
        metadata: { kind: 'oauth', providerEmail: null, providerAccountId: null, expiresAt: now + 30_000 },
      })),
      acquireConnectedServiceRefreshLease: vi.fn(async () => ({ acquired: true, leaseUntil: now + 60_000 })),
      registerConnectedServiceCredentialSealed: vi.fn(async (params: { serviceId: string; sealed: { ciphertext: string } }) => {
        sealedByServiceId.set(params.serviceId, params.sealed.ciphertext);
      }),
      updateConnectedServiceCredentialHealth: vi.fn(async () => {}),
    } as unknown as ApiClient;
    completeCredentialAuthorityBoundaryFixture(api);

    const fetchMock = vi.fn(async (input: any) => {
      const url = String(input);
      if (url.includes('auth.openai.com')) {
        return { ok: false, status: 500, statusText: 'fail', text: async () => 'boom' } as any;
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          access_token: 'g-new-access',
          refresh_token: 'g-new-refresh',
          expires_in: 3600,
        }),
        text: async () => '',
      } as any;
    });
    vi.stubGlobal('fetch', fetchMock as unknown as typeof fetch);

    const logRefreshDiagnostic = vi.fn();
    const coordinator = new ConnectedServiceRefreshCoordinator({
      api,
      credentials,
      machineIdProvider: () => 'machine-1',
      activeServerDir,
      baseDir,
      refreshWindowMs: 60_000,
      refreshLeaseMs: 30_000,
      now: () => now,
      logRefreshDiagnostic,
    });

    coordinator.registerSpawnTarget({
      pid: 1,
      agentId: 'codex',
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: { 'openai-codex': { source: 'connected', profileId: 'work' } },
      },
      materializationKey: 'session-openai',
    });
    coordinator.registerSpawnTarget({
      pid: 2,
      agentId: 'gemini',
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: { gemini: { source: 'connected', profileId: 'work' } },
      },
      materializationKey: 'session-gemini',
    });

    await expect(coordinator.tickOnce()).rejects.toThrow();

    // Even though OpenAI refresh failed, Gemini should still have been refreshed and registered.
    expect(api.registerConnectedServiceCredentialSealed).toHaveBeenCalledWith(expect.objectContaining({ serviceId: 'gemini' }));
    expect(api.updateConnectedServiceCredentialHealth).toHaveBeenCalledWith({
      serviceId: 'openai-codex',
      profileId: 'work',
      expectedCredentialRevision: expect.any(String),
      health: {
        v: 1,
        status: 'refresh_failed_retryable',
        reconnectRequired: false,
        lastRefreshAttemptAt: now,
        lastRefreshFailureAt: now,
        lastRefreshFailureKind: 'unknown',
        providerHttpStatus: 500,
      },
    });
    expect(logRefreshDiagnostic).toHaveBeenCalledWith({
      serviceId: 'openai-codex',
      profileId: 'work',
      reason: 'scheduled',
      status: 'refresh_failed',
      category: 'unknown',
      providerStatus: 500,
      providerErrorCode: null,
      expiresAt: now + 30_000,
      expiryAgeMs: -30_000,
      refreshWindowMs: 60_000,
    });
    expect(JSON.stringify(logRefreshDiagnostic.mock.calls)).not.toContain('old-refresh');
  });

  it.each(['missing', 'joined', 'present', 'unavailable', 'different_user'] as const)(
    'enriches unexpired provider context through the credential authority (%s)', async (context) => {
      const baseDir = await mkdtemp(join(tmpdir(), 'happier-context-enrichment-'));
      const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-context-server-'));
      const now = 1_000_000;
      const credentials = {
        token: 'happy-token',
        encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
      } satisfies Credentials;
      let storedRecord = buildConnectedServiceCredentialRecord({
        now: now - 100,
        serviceId: 'claude-subscription', profileId: 'work', kind: 'oauth', expiresAt: now + 3_600_000,
        oauth: {
          accessToken: 'unchanged-access', refreshToken: 'unchanged-refresh', idToken: null,
          scope: 'user:profile', tokenType: 'Bearer', providerAccountId: 'acct', providerEmail: 'user@example.com',
          raw: context === 'present' ? { claudeAiOauth: { organizationUuid: 'org-existing' } } : null,
        },
      });
      const originalRecord = structuredClone(storedRecord);
      let credentialRevision = 'csr_abcdefghijklmnopqrstuv';
      let releaseRead = () => {};
      let markReadStarted = () => {};
      const readReleased = new Promise<void>((resolve) => { releaseRead = resolve; });
      const readStarted = new Promise<void>((resolve) => { markReadStarted = resolve; });
      let readCount = 0;
      const readBoundary = vi.fn(async () => {
        readCount += 1;
        if (context === 'joined' && readCount === 1) {
          markReadStarted();
          await readReleased;
        }
        return {
          revisionSemantics: 'revisioned' as const, credentialRevision,
          content: { t: 'plain' as const, v: storedRecord },
        };
      });
      const writeBoundary = vi.fn(async (params: { content: { v: typeof storedRecord } }) => {
        storedRecord = params.content.v;
        credentialRevision = 'csr_bcdefghijklmnopqrstuvw';
        return { success: true as const, credentialRevision };
      });
      const healthBoundary = vi.fn(async () => ({ success: true as const }));
      // The API persistence/lease transport is the genuine boundary; all refresh logic stays real.
      const api = {
        getAccountEncryptionMode: async () => 'plain' as const,
        getConnectedServiceCredentialPlain: readBoundary,
        acquireConnectedServiceRefreshLease: async () => ({
          acquired: true, leaseUntil: now + 60_000, ownerId: 'machine-context', credentialRevision,
        }),
        registerConnectedServiceCredentialPlain: writeBoundary,
        updateConnectedServiceCredentialHealth: healthBoundary,
        getConnectedServiceQuotaSnapshotPlain: async () => null,
        getConnectedServiceQuotaSnapshotSealed: async () => null,
      } as unknown as ApiClient;
      const providerRequests: Array<{ url: string; method: string }> = [];
      vi.stubGlobal('fetch', vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
        providerRequests.push({ url: String(url), method: init?.method ?? 'GET' });
        return new Response(JSON.stringify({
          account: { uuid: context === 'different_user' ? 'other-acct' : 'acct' },
          organization: { uuid: 'org-attested' },
        }), { status: context === 'unavailable' ? 503 : 200 });
      }));
      const coordinator = new ConnectedServiceRefreshCoordinator({
        api, credentials, machineIdProvider: () => 'machine-context', activeServerDir, baseDir,
        refreshWindowMs: 60_000, refreshLeaseMs: 30_000, now: () => now,
      });
      const ordinary = context === 'joined' ? coordinator.refreshConnectedServiceCredentialForSpawnPreflight({
        serviceId: 'claude-subscription', profileId: 'work', force: false,
      }) : null;
      if (ordinary) await readStarted;
      const quotaRecords: unknown[] = [];
      let quotaRefreshResult: Awaited<ReturnType<typeof coordinator.refreshConnectedServiceCredentialForQuota>> | undefined;
      const quotaCoordinator = new ConnectedServiceQuotasCoordinator({
        api, credentials, now: () => now, randomBytes,
        quotaFetchers: [{ serviceId: 'claude-subscription', fetch: async ({ record }) => {
          quotaRecords.push(record);
          return null;
        } }],
        refreshConnectedServiceCredentialForQuota: async (input) => {
          quotaRefreshResult = await coordinator.refreshConnectedServiceCredentialForQuota(input);
          return quotaRefreshResult;
        },
      });
      quotaCoordinator.registerSpawnTarget({
        pid: 123,
        connectedServicesBindingsRaw: { v: 1, bindingsByServiceId: {
          'claude-subscription': { source: 'connected', profileId: 'work' },
        } },
      });
      const enrichment = context === 'missing'
        ? quotaCoordinator.tickOnce().then(() => quotaRefreshResult)
        : coordinator.refreshConnectedServiceCredentialForQuota({
          serviceId: 'claude-subscription', profileId: 'work', force: false, reason: 'provider_context',
        });
      releaseRead();
      if (ordinary) await ordinary;
      const result = await enrichment;
      expect(providerRequests.every((request) => request.method === 'GET')).toBe(true);
      expect(providerRequests).toHaveLength(context === 'present' ? 0 : 1);
      const shouldEnrich = context === 'missing' || context === 'joined';
      expect(storedRecord.oauth).toEqual(shouldEnrich
        ? { ...originalRecord.oauth, raw: { claudeAiOauth: { organizationUuid: 'org-attested' } } }
        : originalRecord.oauth);
      expect(storedRecord.expiresAt).toBe(originalRecord.expiresAt);
      expect(writeBoundary).toHaveBeenCalledTimes(shouldEnrich ? 1 : 0);
      expect(healthBoundary).not.toHaveBeenCalled();
      expect(result?.record).toEqual(storedRecord);
      expect(result?.credentialRevision).toBe(credentialRevision);
      if (context === 'missing') expect(quotaRecords).toEqual([expect.objectContaining({
        oauth: expect.objectContaining({ raw: { claudeAiOauth: { organizationUuid: 'org-attested' } } }),
      })]);
      if (shouldEnrich) {
        expect(writeBoundary).toHaveBeenCalledWith(expect.objectContaining({
          expectedCredentialRevision: 'csr_abcdefghijklmnopqrstuv', refreshLeaseOwnerId: 'machine-context',
        }));
        const again = await coordinator.refreshConnectedServiceCredentialForQuota({
          serviceId: 'claude-subscription', profileId: 'work', force: false, reason: 'provider_context',
        });
        expect(again.record).toEqual(storedRecord);
        expect(providerRequests).toHaveLength(1);
      }
    },
  );

  it('keeps a quota tick from rotating a backed-off revision through the provider-context lookup', async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-context-backoff-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-context-backoff-server-'));
    const now = 1_000_000;
    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    const storedRecord = buildConnectedServiceCredentialRecord({
      now: now - 100,
      serviceId: 'claude-subscription', profileId: 'work', kind: 'oauth', expiresAt: now + 30_000,
      oauth: {
        accessToken: 'near-expiry-access', refreshToken: 'near-expiry-refresh', idToken: null,
        scope: 'user:profile', tokenType: 'Bearer', providerAccountId: 'acct', providerEmail: 'user@example.com',
        raw: null,
      },
    });
    const credentialRevision = 'csr_abcdefghijklmnopqrstuv';
    // The API persistence/lease transport and the provider HTTP endpoint are the genuine boundaries.
    const api = {
      getAccountEncryptionMode: async () => 'plain' as const,
      getConnectedServiceCredentialPlain: async () => ({
        revisionSemantics: 'revisioned' as const, credentialRevision,
        content: { t: 'plain' as const, v: storedRecord },
      }),
      acquireConnectedServiceRefreshLease: async () => ({
        acquired: true, leaseUntil: now + 60_000, ownerId: 'machine-context-backoff', credentialRevision,
      }),
      registerConnectedServiceCredentialPlain: vi.fn(async () => ({ success: true as const, credentialRevision })),
      updateConnectedServiceCredentialHealth: vi.fn(async () => ({ success: true as const })),
      getConnectedServiceQuotaSnapshotPlain: async () => null,
      getConnectedServiceQuotaSnapshotSealed: async () => null,
    } as unknown as ApiClient;
    const tokenRequests: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      if ((init?.method ?? 'GET') === 'POST') {
        tokenRequests.push(String(url));
        return new Response(JSON.stringify({ error: 'server_error' }), { status: 500, headers: { 'content-type': 'application/json' } });
      }
      return new Response('{}', { status: 503 });
    }));
    const coordinator = new ConnectedServiceRefreshCoordinator({
      api, credentials, machineIdProvider: () => 'machine-context-backoff', activeServerDir, baseDir,
      refreshWindowMs: 60_000, refreshLeaseMs: 30_000, now: () => now,
    });
    const quotaCoordinator = new ConnectedServiceQuotasCoordinator({
      api, credentials, now: () => now, randomBytes,
      credentialRefreshWindowMs: 60_000,
      quotaFetchers: [{ serviceId: 'claude-subscription', fetch: async () => null }],
      refreshConnectedServiceCredentialForQuota: async (input) => await coordinator.refreshConnectedServiceCredentialForQuota(input),
    });
    quotaCoordinator.registerSpawnTarget({
      pid: 123,
      connectedServicesBindingsRaw: { v: 1, bindingsByServiceId: {
        'claude-subscription': { source: 'connected', profileId: 'work' },
      } },
    });

    await quotaCoordinator.tickOnce();

    // The near-expiry rotation failed and armed the revision's backoff; the context lookup must not rotate again.
    expect(tokenRequests).toHaveLength(1);
  });

  it('preserves stored OAuth scope and token type when refresh omits them', async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-refresh-scope-preserve-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-server-refresh-scope-preserve-'));
    const now = 1_000_000;
    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    let storedRecord = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'claude-subscription',
      profileId: 'work',
      kind: 'oauth',
      expiresAt: now - 1,
      oauth: {
        accessToken: 'old-access',
        refreshToken: 'old-refresh',
        idToken: null,
        scope: 'user:inference user:profile user:sessions:claude_code',
        tokenType: 'Bearer',
        providerAccountId: 'acct',
        providerEmail: 'user@example.com',
      },
    });
    let credentialRevision = 'csr_abcdefghijklmnopqrstuv';
    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
      getConnectedServiceCredentialPlain: vi.fn(async () => ({
        credentialRevision,
        content: { t: 'plain' as const, v: storedRecord },
      })),
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
      acquireConnectedServiceRefreshLease: vi.fn(async () => ({
        acquired: true,
        leaseUntil: now + 60_000,
        ownerId: 'machine-scope-preserve',
        credentialRevision,
      })),
      registerConnectedServiceCredentialPlain: vi.fn(async (params: { content: { v: typeof storedRecord } }) => {
        storedRecord = params.content.v;
        credentialRevision = 'csr_bcdefghijklmnopqrstuvw';
        return { success: true as const, credentialRevision };
      }),
    } as unknown as ApiClient;
    completeCredentialAuthorityBoundaryFixture(api);
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      json: async () => ({
        access_token: 'new-access',
        refresh_token: 'new-refresh',
        expires_in: 3600,
      }),
    })) as unknown as typeof fetch);

    const coordinator = new ConnectedServiceRefreshCoordinator({
      api,
      credentials,
      machineIdProvider: () => 'machine-scope-preserve',
      activeServerDir,
      baseDir,
      refreshWindowMs: 60_000,
      refreshLeaseMs: 30_000,
      now: () => now,
    });

    const result = await coordinator.refreshConnectedServiceCredentialForQuota({
      serviceId: 'claude-subscription',
      profileId: 'work',
      force: true,
    });

    expect(result?.record?.kind).toBe('oauth');
    expect(result?.record?.oauth?.scope).toBe('user:inference user:profile user:sessions:claude_code');
    expect(result?.record?.oauth?.tokenType).toBe('Bearer');
    expect(storedRecord.oauth?.scope).toBe('user:inference user:profile user:sessions:claude_code');
    expect(storedRecord.oauth?.tokenType).toBe('Bearer');
    expect(api.acquireConnectedServiceRefreshLease).toHaveBeenCalledWith(expect.objectContaining({
      expectedCredentialRevision: 'csr_abcdefghijklmnopqrstuv',
    }));
    expect(api.registerConnectedServiceCredentialPlain).toHaveBeenCalledWith(expect.objectContaining({
      expectedCredentialRevision: 'csr_abcdefghijklmnopqrstuv',
      refreshLeaseOwnerId: 'machine-scope-preserve',
    }));
  });

  it('updates stored OAuth scope and token type when refresh returns replacements', async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-refresh-scope-update-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-connected-services-server-refresh-scope-update-'));
    const now = 1_000_000;
    const credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } satisfies Credentials;
    let storedRecord = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'claude-subscription',
      profileId: 'work',
      kind: 'oauth',
      expiresAt: now - 1,
      oauth: {
        accessToken: 'old-access',
        refreshToken: 'old-refresh',
        idToken: null,
        scope: 'user:inference user:profile',
        tokenType: 'Bearer',
        providerAccountId: 'acct',
        providerEmail: 'user@example.com',
      },
    });
    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
      getConnectedServiceCredentialPlain: vi.fn(async () => ({ content: { t: 'plain' as const, v: storedRecord } })),
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
      acquireConnectedServiceRefreshLease: vi.fn(async () => ({ acquired: true, leaseUntil: now + 60_000 })),
      registerConnectedServiceCredentialPlain: vi.fn(async (params: { content: { v: typeof storedRecord } }) => {
        storedRecord = params.content.v;
      }),
    } as unknown as ApiClient;
    completeCredentialAuthorityBoundaryFixture(api);
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      json: async () => ({
        access_token: 'new-access',
        refresh_token: 'new-refresh',
        expires_in: 3600,
        scope: 'user:inference user:profile user:sessions:claude_code user:mcp_servers user:file_upload',
        token_type: 'Bearer',
      }),
    })) as unknown as typeof fetch);

    const coordinator = new ConnectedServiceRefreshCoordinator({
      api,
      credentials,
      machineIdProvider: () => 'machine-scope-update',
      activeServerDir,
      baseDir,
      refreshWindowMs: 60_000,
      refreshLeaseMs: 30_000,
      now: () => now,
    });

    const result = await coordinator.refreshConnectedServiceCredentialForQuota({
      serviceId: 'claude-subscription',
      profileId: 'work',
      force: true,
    });

    expect(result?.record?.kind).toBe('oauth');
    expect(result?.record?.oauth?.scope).toBe('user:inference user:profile user:sessions:claude_code user:mcp_servers user:file_upload');
    expect(result?.record?.oauth?.tokenType).toBe('Bearer');
    expect(storedRecord.oauth?.scope).toBe('user:inference user:profile user:sessions:claude_code user:mcp_servers user:file_upload');
    expect(storedRecord.oauth?.tokenType).toBe('Bearer');
  });

  it('proactively checks near-expiry standby pool OAuth profiles via projectedPoolProfilesProvider and settles with zero polls when unexpired', async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-pool-refresh-base-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-pool-refresh-server-'));
    const credentials: Credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    };

    let now = 1_700_000_000_000;
    const healthyBackup = buildConnectedServiceCredentialRecord({
      now: now - 3_600_000,
      serviceId: 'claude-subscription',
      profileId: 'backup-healthy',
      kind: 'oauth',
      expiresAt: now + 3_600_000,
      oauth: {
        accessToken: 'access-healthy',
        refreshToken: 'refresh-healthy',
        idToken: null,
        scope: 'user:inference user:profile user:sessions:claude_code',
        tokenType: 'Bearer',
        providerAccountId: 'acct-healthy',
        providerEmail: 'healthy@example.com',
      },
    });
    const expiringBackup = buildConnectedServiceCredentialRecord({
      now: now - 3_600_000,
      serviceId: 'claude-subscription',
      profileId: 'backup-expiring',
      kind: 'oauth',
      expiresAt: now + 60_000,
      oauth: {
        accessToken: 'access-expiring',
        refreshToken: 'refresh-expiring',
        idToken: null,
        scope: 'user:inference user:profile user:sessions:claude_code',
        tokenType: 'Bearer',
        providerAccountId: 'acct-expiring',
        providerEmail: 'expiring@example.com',
      },
    });
    const revokedBackup = buildConnectedServiceCredentialRecord({
      now: now - 3_600_000,
      serviceId: 'claude-subscription',
      profileId: 'backup-revoked',
      kind: 'oauth',
      expiresAt: now - 60_000,
      oauth: {
        accessToken: 'access-revoked',
        refreshToken: 'refresh-revoked',
        idToken: null,
        scope: 'user:inference user:profile user:sessions:claude_code',
        tokenType: 'Bearer',
        providerAccountId: 'acct-revoked',
        providerEmail: 'revoked@example.com',
      },
    });

    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
      getConnectedServiceCredentialPlain: vi.fn(async ({ profileId }: { profileId: string }) => {
        const v = profileId === 'backup-healthy'
          ? healthyBackup
          : profileId === 'backup-expiring'
            ? expiringBackup
            : revokedBackup;
        return { content: { t: 'plain' as const, v } };
      }),
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
      acquireConnectedServiceRefreshLease: vi.fn(async () => ({ acquired: true, leaseUntil: now + 60_000 })),
      registerConnectedServiceCredentialPlain: vi.fn(async () => {}),
      updateConnectedServiceCredentialHealth: vi.fn(async () => {}),
      listConnectedServiceAuthGroups: vi.fn(async () => []),
    } as unknown as ApiClient;
    completeCredentialAuthorityBoundaryFixture(api);

    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('/api/oauth/profile')) {
        return new Response(JSON.stringify({
          organization: { uuid: 'org-expiring', organization_type: 'claude_max' },
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      const bodyText = typeof init?.body === 'string' ? init.body : '';
      if (bodyText.includes('refresh-expiring')) {
        return new Response(JSON.stringify({
          access_token: 'access-refreshed',
          refresh_token: 'refresh-refreshed',
          expires_in: 28800,
          token_type: 'Bearer',
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      return new Response(JSON.stringify({
        error: 'invalid_grant',
        error_description: 'Refresh token revoked',
      }), { status: 400, headers: { 'content-type': 'application/json' } });
    }) as unknown as typeof fetch);

    const notifications: Array<{ profileId: string; healthStatus: string }> = [];
    const coordinator = new ConnectedServiceRefreshCoordinator({
      api,
      credentials,
      machineIdProvider: () => 'machine-pool',
      ownerIdProvider: () => 'machine-pool:daemon-1',
      activeServerDir,
      baseDir,
      refreshWindowMs: 10 * 60_000,
      refreshLeaseMs: 30_000,
      now: () => now,
      projectedPoolProfilesProvider: () => [
        { serviceId: 'claude-subscription', profileId: 'backup-healthy', status: 'connected', expiresAt: now + 3_600_000 },
        { serviceId: 'claude-subscription', profileId: 'backup-expiring', status: 'connected', expiresAt: now + 60_000 },
        { serviceId: 'claude-subscription', profileId: 'backup-revoked', status: 'connected', expiresAt: now - 60_000 },
      ],
      onCredentialHealthNotification: ({ diagnostic, healthStatus }) => {
        notifications.push({ profileId: diagnostic.profileId, healthStatus });
      },
    });

    await expect(coordinator.tickOnce()).rejects.toThrow();

    expect((api as any).getConnectedServiceCredentialPlain).not.toHaveBeenCalledWith(
      expect.objectContaining({ profileId: 'backup-healthy' }),
    );
    expect((api as any).registerConnectedServiceCredentialPlain).toHaveBeenCalledWith(
      expect.objectContaining({ profileId: 'backup-expiring' }),
    );
    expect((api as any).updateConnectedServiceCredentialHealth).toHaveBeenCalledWith(expect.objectContaining({
      serviceId: 'claude-subscription',
      profileId: 'backup-revoked',
      health: expect.objectContaining({
        status: 'needs_reauth',
        reconnectRequired: true,
        lastRefreshFailureKind: 'invalid_grant',
      }),
    }));
    expect(notifications).toEqual([{ profileId: 'backup-revoked', healthStatus: 'reconnect_required' }]);

    // Subsequent settled tick (30s later, before reprobe backoff and before refreshed expiry window) issues zero server reads
    const plainCallsAfterTick1 = (api as any).getConnectedServiceCredentialPlain.mock.calls.length;
    now += 30_000;
    await coordinator.tickOnce();
    expect((api as any).getConnectedServiceCredentialPlain).toHaveBeenCalledTimes(plainCallsAfterTick1);
  });

  it('invalidates stale verified expiry and reprobe backoff when an idle standby pool profile is replaced at a new credentialRevision', async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-pool-rev-replace-base-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-pool-rev-replace-server-'));
    const credentials: Credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    };

    let now = 1_700_000_000_000;
    let currentRevision = 'csr_revaaaaaaaaaaaaaaa0001';
    let currentRecord = buildConnectedServiceCredentialRecord({
      now: now - 3_600_000,
      serviceId: 'claude-subscription',
      profileId: 'backup',
      kind: 'oauth',
      expiresAt: now - 60_000,
      oauth: {
        accessToken: 'access-rev-a',
        refreshToken: 'refresh-revoked-a',
        idToken: null,
        scope: 'user:inference user:profile user:sessions:claude_code',
        tokenType: 'Bearer',
        providerAccountId: 'acct-backup',
        providerEmail: 'backup@example.com',
      },
    });
    let projectedProfile = {
      serviceId: 'claude-subscription' as const,
      profileId: 'backup',
      status: 'connected' as const,
      expiresAt: now - 60_000,
      credentialRevision: currentRevision as string | null,
    };

    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
      getConnectedServiceCredentialPlain: vi.fn(async () => ({
        revisionSemantics: 'revisioned' as const,
        credentialRevision: currentRevision,
        content: { t: 'plain' as const, v: currentRecord },
      })),
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
      acquireConnectedServiceRefreshLease: vi.fn(async () => ({
        acquired: true,
        leaseUntil: now + 60_000,
        credentialRevision: currentRevision,
      })),
      registerConnectedServiceCredentialPlain: vi.fn(async (params: {
        content?: { t: 'plain'; v: typeof currentRecord };
      }) => {
        if (params.content?.v) {
          currentRecord = params.content.v;
        }
        currentRevision = `${currentRevision}_refreshed`;
        return {
          success: true,
          credentialRevision: currentRevision,
        };
      }),
      updateConnectedServiceCredentialHealth: vi.fn(async () => {}),
      listConnectedServiceAuthGroups: vi.fn(async () => []),
    } as unknown as ApiClient;

    vi.stubGlobal('fetch', vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
      const bodyText = typeof init?.body === 'string' ? init.body : '';
      if (bodyText.includes('refresh-revoked-a')) {
        return new Response(JSON.stringify({
          error: 'invalid_grant',
          error_description: 'Revoked A',
        }), { status: 400, headers: { 'content-type': 'application/json' } });
      }
      return new Response(JSON.stringify({
        access_token: 'access-refreshed-b',
        refresh_token: 'refresh-refreshed-b',
        expires_in: 28800,
        token_type: 'Bearer',
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }) as unknown as typeof fetch);

    const coordinator = new ConnectedServiceRefreshCoordinator({
      api,
      credentials,
      machineIdProvider: () => 'machine-pool-rev',
      ownerIdProvider: () => 'machine-pool-rev:daemon-1',
      activeServerDir,
      baseDir,
      refreshWindowMs: 10 * 60_000,
      refreshLeaseMs: 30_000,
      now: () => now,
      projectedPoolProfilesProvider: () => [projectedProfile],
    });

    // Tick 1: Revision A fails permanently -> arms credentialHealthReprobeState for csr_rev_aaaaaaaaaaaa0001
    await expect(coordinator.tickOnce()).rejects.toThrow();

    // User reconnects idle standby pool member -> Revision B arrives near-expiry, still not referenced by any live session
    now += 30_000;
    currentRevision = 'csr_revbbbbbbbbbbbbbbb0002';
    currentRecord = buildConnectedServiceCredentialRecord({
      now: now - 3_500_000,
      serviceId: 'claude-subscription',
      profileId: 'backup',
      kind: 'oauth',
      expiresAt: now + 60_000,
      oauth: {
        accessToken: 'access-rev-b',
        refreshToken: 'refresh-valid-b',
        idToken: null,
        scope: 'user:inference user:profile user:sessions:claude_code',
        tokenType: 'Bearer',
        providerAccountId: 'acct-backup',
        providerEmail: 'backup@example.com',
      },
    });
    projectedProfile = {
      serviceId: 'claude-subscription',
      profileId: 'backup',
      status: 'connected',
      expiresAt: now + 60_000,
      credentialRevision: currentRevision,
    };

    // Even if only projectedPoolProfilesProvider advances (before or after boundary event), tickOnce invalidates Revision A reprobe state
    await checkAndHandOut(coordinator);

    expect((api as any).registerConnectedServiceCredentialPlain).toHaveBeenCalledTimes(1);

    // Update projection to match the refreshed Revision B; a subsequent settled tick performs zero server credential reads
    projectedProfile = {
      serviceId: 'claude-subscription',
      profileId: 'backup',
      status: 'connected',
      expiresAt: currentRecord.expiresAt ?? now + 60_000,
      credentialRevision: currentRevision,
    };
    const readsAfterRevisionBRefresh = (api as any).getConnectedServiceCredentialPlain.mock.calls.length;
    now += 30_000;
    await checkAndHandOut(coordinator);
    expect((api as any).getConnectedServiceCredentialPlain).toHaveBeenCalledTimes(readsAfterRevisionBRefresh);

    // Replace with Revision C expiring soon via handleProjectedCredentialBoundariesChanged while verifiedScheduledExpiryByKey is populated for Revision B
    currentRevision = 'csr_revccccccccccccccc0003';
    currentRecord = buildConnectedServiceCredentialRecord({
      now: now - 3_500_000,
      serviceId: 'claude-subscription',
      profileId: 'backup',
      kind: 'oauth',
      expiresAt: now + 60_000,
      oauth: {
        accessToken: 'access-rev-c',
        refreshToken: 'refresh-valid-c',
        idToken: null,
        scope: 'user:inference user:profile user:sessions:claude_code',
        tokenType: 'Bearer',
        providerAccountId: 'acct-backup',
        providerEmail: 'backup@example.com',
      },
    });
    projectedProfile = {
      serviceId: 'claude-subscription',
      profileId: 'backup',
      status: 'connected',
      expiresAt: now + 60_000,
      credentialRevision: currentRevision,
    };
    await coordinator.handleProjectedCredentialBoundariesChanged([
      {
        serviceId: 'claude-subscription',
        profileId: 'backup',
        credentialBoundary: {
          status: 'present',
          revisionSemantics: 'revisioned',
          credentialRevision: currentRevision,
        },
      },
    ]);
    await checkAndHandOut(coordinator);
    expect((api as any).registerConnectedServiceCredentialPlain).toHaveBeenCalledTimes(2);
  });

  it('skips forced auth_failure rotation and adopts current healthy credential when expectedCredentialRevision has already rotated', async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-expected-rev-mismatch-base-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-expected-rev-mismatch-server-'));
    const credentials: Credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    };

    const now = 1_700_000_000_000;
    const rotatedRecord = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'claude-subscription',
      profileId: 'backup',
      kind: 'oauth',
      expiresAt: now + 3_600_000,
      oauth: {
        accessToken: 'access-fresh-b',
        refreshToken: 'refresh-fresh-b',
        idToken: null,
        scope: 'user:inference user:profile user:sessions:claude_code',
        tokenType: 'Bearer',
        providerAccountId: 'acct-backup',
        providerEmail: 'backup@example.com',
        raw: { claudeAiOauth: { organizationUuid: 'org-backup' } },
      },
    });

    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
      getConnectedServiceCredentialPlain: vi.fn(async () => ({
        revisionSemantics: 'revisioned' as const,
        credentialRevision: 'csr_revbbbbbbbbbbbbbbb0002',
        content: { t: 'plain' as const, v: rotatedRecord },
      })),
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
      acquireConnectedServiceRefreshLease: vi.fn(async () => ({ acquired: true, leaseUntil: now + 60_000 })),
      registerConnectedServiceCredentialPlain: vi.fn(async () => {}),
    } as unknown as ApiClient;
    const fetchMock = vi.fn(async () => {
      throw new Error('must not call OAuth token endpoint when expectedCredentialRevision already rotated to a fresh token');
    });
    vi.stubGlobal('fetch', fetchMock as unknown as typeof fetch);

    const coordinator = new ConnectedServiceRefreshCoordinator({
      api,
      credentials,
      machineIdProvider: () => 'machine-expected-rev',
      activeServerDir,
      baseDir,
      refreshWindowMs: 10 * 60_000,
      refreshLeaseMs: 30_000,
      now: () => now,
    });

    const outcome = await coordinator.refreshConnectedServiceCredentialForQuota({
      serviceId: 'claude-subscription',
      profileId: 'backup',
      force: true,
      reason: 'auth_failure',
      expectedCredentialRevision: 'csr_revaaaaaaaaaaaaaaa0001',
    });

    expect(fetchMock).not.toHaveBeenCalled();
    expect(outcome).toEqual({
      record: rotatedRecord,
      reauthRequired: false,
      credentialRevision: 'csr_revbbbbbbbbbbbbbbb0002',
    });
  });

  it('scopes scheduledRetryBackoffByKey to credentialRevision and retries terminal health settlement without another exchange', async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-retry-rev-base-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-retry-rev-server-'));
    const credentials: Credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    };

    let now = 1_700_000_000_000;
    let currentRevision = 'csr_retryaaaaaaaaaaaaa0001';
    let currentRecord = buildConnectedServiceCredentialRecord({
      now: now - 3_600_000,
      serviceId: 'claude-subscription',
      profileId: 'backup',
      kind: 'oauth',
      expiresAt: now + 60_000,
      oauth: {
        accessToken: 'access-a',
        refreshToken: 'refresh-transient-a',
        idToken: null,
        scope: 'user:inference user:profile user:sessions:claude_code',
        tokenType: 'Bearer',
        providerAccountId: 'acct-backup',
        providerEmail: 'backup@example.com',
      },
    });
    let projectedProfile = {
      serviceId: 'claude-subscription' as const,
      profileId: 'backup',
      status: 'connected' as const,
      expiresAt: now + 60_000,
      credentialRevision: currentRevision,
    };
    const updateConnectedServiceCredentialHealth = vi.fn()
      .mockResolvedValueOnce({ success: true })
      .mockResolvedValueOnce({ success: true })
      .mockResolvedValueOnce({ error: 'transient_server_error' })
      .mockResolvedValue({ success: true });
    const onCredentialHealth = vi.fn();
    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
      getConnectedServiceCredentialPlain: vi.fn(async () => ({
        revisionSemantics: 'revisioned' as const,
        credentialRevision: currentRevision,
        content: { t: 'plain' as const, v: currentRecord },
      })),
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
      acquireConnectedServiceRefreshLease: vi.fn(async () => ({
        acquired: true,
        leaseUntil: now + 60_000,
        credentialRevision: currentRevision,
      })),
      registerConnectedServiceCredentialPlain: vi.fn(async (params: { content?: { t: 'plain'; v: typeof currentRecord } }) => {
        if (params.content?.v) currentRecord = params.content.v;
        currentRevision = `${currentRevision}_ok`;
        return { success: true, credentialRevision: currentRevision };
      }),
      updateConnectedServiceCredentialHealth,
      listConnectedServiceAuthGroups: vi.fn(async () => []),
    } as unknown as ApiClient;

    let failMode: 'transient' | 'invalid_grant' | 'ok' = 'transient';
    const providerFetch = vi.fn(async () => {
      if (failMode === 'transient') {
        return new Response(JSON.stringify({ error: 'server_error' }), { status: 500, headers: { 'content-type': 'application/json' } });
      }
      if (failMode === 'invalid_grant') {
        return new Response(JSON.stringify({ error: 'invalid_grant' }), { status: 400, headers: { 'content-type': 'application/json' } });
      }
      return new Response(JSON.stringify({
        access_token: 'access-refreshed',
        refresh_token: 'refresh-refreshed',
        expires_in: 28800,
        token_type: 'Bearer',
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    });
    vi.stubGlobal('fetch', providerFetch);

    const coordinator = new ConnectedServiceRefreshCoordinator({
      api,
      credentials,
      machineIdProvider: () => 'machine-retry-rev',
      ownerIdProvider: () => 'machine-retry-rev:daemon-1',
      activeServerDir,
      baseDir,
      refreshWindowMs: 10 * 60_000,
      refreshLeaseMs: 30_000,
      now: () => now,
      projectedPoolProfilesProvider: () => [projectedProfile],
      onCredentialHealthNotification: onCredentialHealth,
    });

    // Tick 1: transient 500 on Revision A arms retry backoff for csr_retry_revision_aaaaaa0001
    await expect(coordinator.tickOnce()).rejects.toThrow();

    // Same revision 5s later is deferred by retry backoff
    const readsBeforeSameRevTick = (api as any).getConnectedServiceCredentialPlain.mock.calls.length;
    now += 5_000;
    await coordinator.tickOnce();
    expect((api as any).getConnectedServiceCredentialPlain).toHaveBeenCalledTimes(readsBeforeSameRevTick);

    const automaticQuotaRefresh = {
      serviceId: 'claude-subscription',
      profileId: 'backup',
      force: false,
      reason: 'near_expiry',
      expectedCredentialRevision: currentRevision,
    } as const;
    await coordinator.refreshConnectedServiceCredentialForQuota(automaticQuotaRefresh);
    expect(providerFetch).toHaveBeenCalledTimes(1);
    // A context lookup for the same near-expiry revision would rotate it, so the same backoff applies.
    await coordinator.refreshConnectedServiceCredentialForQuota({ ...automaticQuotaRefresh, reason: 'provider_context' });
    expect(providerFetch).toHaveBeenCalledTimes(1);

    await coordinator.refreshConnectedServiceCredentialForQuota({ ...automaticQuotaRefresh, bypassRetryBackoff: true });
    expect(providerFetch).toHaveBeenCalledTimes(2);
    onCredentialHealth.mockClear();
    updateConnectedServiceCredentialHealth.mockClear();

    // Revision B arrives on projectedPoolProfilesProvider without calling boundary handler -> must NOT inherit Revision A backoff
    currentRevision = 'csr_retrybbbbbbbbbbbbb0002';
    currentRecord = buildConnectedServiceCredentialRecord({
      now: now - 3_500_000,
      serviceId: 'claude-subscription',
      profileId: 'backup',
      kind: 'oauth',
      expiresAt: now + 60_000,
      oauth: {
        accessToken: 'access-b',
        refreshToken: 'refresh-b',
        idToken: null,
        scope: 'user:inference user:profile user:sessions:claude_code',
        tokenType: 'Bearer',
        providerAccountId: 'acct-backup',
        providerEmail: 'backup@example.com',
      },
    });
    projectedProfile = {
      serviceId: 'claude-subscription',
      profileId: 'backup',
      status: 'connected',
      expiresAt: now + 60_000,
      credentialRevision: currentRevision,
    };
    failMode = 'invalid_grant';
    await expect(coordinator.tickOnce()).rejects.toThrow();
    expect(onCredentialHealth.mock.calls.filter(([event]) => event.healthStatus === 'reconnect_required')).toHaveLength(0);

    now += 60_000;
    await coordinator.tickOnce();
    expect(providerFetch).toHaveBeenCalledTimes(3);
    expect(updateConnectedServiceCredentialHealth).toHaveBeenLastCalledWith(expect.objectContaining({
      expectedCredentialRevision: currentRevision,
      health: expect.objectContaining({
        status: 'needs_reauth',
        providerHttpStatus: 400,
        providerErrorCode: 'invalid_grant',
        lastRefreshFailureAt: now - 60_000,
      }),
    }));
    expect(onCredentialHealth.mock.calls.filter(([event]) => event.healthStatus === 'reconnect_required')).toHaveLength(1);

    const blockedOutcome = await coordinator.refreshConnectedServiceCredentialForQuota({
      serviceId: 'claude-subscription',
      profileId: 'backup',
      force: false,
      reason: 'near_expiry',
    });
    expect(blockedOutcome.reauthRequired).toBe(true);
    expect(blockedOutcome.reauthCredentialRevision).toBe(currentRevision);
    expect(providerFetch).toHaveBeenCalledTimes(3);
    expect(onCredentialHealth.mock.calls.filter(([event]) => event.healthStatus === 'reconnect_required')).toHaveLength(1);
  });

  it('exposes the committed storage credential to quota consumers even when runtime target materialization fails non-terminally', async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-dist-fail-quota-base-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-dist-fail-quota-server-'));
    const credentials: Credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    };
    const now = 1_700_000_000_000;
    let currentRevision = 'csr_distaaaaaaaaaaaaaa0001';
    let currentRecord = buildConnectedServiceCredentialRecord({
      now: now - 3_600_000,
      serviceId: 'openai-codex',
      profileId: 'work',
      kind: 'oauth',
      expiresAt: now - 60_000,
      oauth: {
        accessToken: 'old-access',
        refreshToken: 'old-refresh',
        idToken: null,
        scope: null,
        tokenType: 'Bearer',
        providerAccountId: 'acct-codex',
        providerEmail: 'codex@example.com',
      },
    });
    const getConnectedServiceAuthGroup = vi.fn(async () => { throw new Error('Pool read unavailable'); });
    const updateConnectedServiceCredentialHealth = vi.fn(async () => {});
    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
      getConnectedServiceCredentialPlain: vi.fn(async () => ({
        revisionSemantics: 'revisioned' as const,
        credentialRevision: currentRevision,
        content: { t: 'plain' as const, v: currentRecord },
      })),
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
      acquireConnectedServiceRefreshLease: vi.fn(async () => ({
        acquired: true,
        leaseUntil: now + 60_000,
        credentialRevision: currentRevision,
      })),
      registerConnectedServiceCredentialPlain: vi.fn(async (params: { content?: { t: 'plain'; v: typeof currentRecord } }) => {
        if (params.content?.v) currentRecord = params.content.v;
        currentRevision = 'csr_distbbbbbbbbbbbbbb0002';
        return { success: true, credentialRevision: currentRevision };
      }),
      getConnectedServiceAuthGroup,
      updateConnectedServiceCredentialHealth,
    } as unknown as ApiClient;
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      access_token: 'new-access-committed',
      refresh_token: 'new-refresh-committed',
      expires_in: 3600,
      token_type: 'Bearer',
    }), { status: 200, headers: { 'content-type': 'application/json' } })) as unknown as typeof fetch);

    const coordinator = new ConnectedServiceRefreshCoordinator({
      api,
      credentials,
      machineIdProvider: () => 'machine-dist-fail',
      activeServerDir,
      baseDir,
      refreshWindowMs: 10 * 60_000,
      refreshLeaseMs: 30_000,
      now: () => now,
    });
    // Group selection while getConnectedServiceAuthGroup returns null records canonical_group_state_unavailable in failedTargets
    coordinator.registerSpawnTarget({
      pid: 999,
      agentId: 'codex',
      sessionId: 'sess-dist-fail',
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: {
          'openai-codex': {
            source: 'connected',
            selection: 'group',
            groupId: 'pool-a',
            profileId: 'work',
          },
        },
      },
      connectedServiceSelectionsEnv: {
        [HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY]: JSON.stringify([{
          kind: 'group',
          serviceId: 'openai-codex',
          groupId: 'pool-a',
          activeProfileId: 'work',
          fallbackProfileId: 'work',
          generation: 1,
        }]),
      },
      materializationKey: 'sess-dist-fail',
    });

    const outcome = await coordinator.refreshConnectedServiceCredentialForQuota({
      serviceId: 'openai-codex',
      profileId: 'work',
      force: false,
      reason: 'near_expiry',
    });

    expect(getConnectedServiceAuthGroup).toHaveBeenCalled();
    expect(updateConnectedServiceCredentialHealth).toHaveBeenCalledWith(expect.objectContaining({
      serviceId: 'openai-codex',
      profileId: 'work',
      expectedCredentialRevision: 'csr_distbbbbbbbbbbbbbb0002',
      health: expect.objectContaining({
        status: 'refresh_failed_retryable',
        reconnectRequired: false,
      }),
    }));
    expect(outcome.reauthRequired).toBe(false);
    expect(outcome.credentialRevision).toBe('csr_distbbbbbbbbbbbbbb0002');
    expect(outcome.record?.kind === 'oauth' ? outcome.record.oauth.accessToken : null).toBe('new-access-committed');
  });

  it('exposes the committed storage credential to concurrent quota callers when runtime auth distribution rejects', async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-dist-reject-quota-base-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-dist-reject-quota-server-'));
    const credentials: Credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    };
    const now = 1_700_000_000_000;
    let currentRevision = 'csr_rejectaaaaaaaaaaaa0001';
    let currentRecord = buildConnectedServiceCredentialRecord({
      now: now - 3_600_000,
      serviceId: 'openai-codex',
      profileId: 'work',
      kind: 'oauth',
      expiresAt: now - 60_000,
      oauth: {
        accessToken: 'old-access',
        refreshToken: 'old-refresh',
        idToken: null,
        scope: null,
        tokenType: 'Bearer',
        providerAccountId: 'acct-codex',
        providerEmail: 'codex@example.com',
      },
    });
    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
      getConnectedServiceCredentialPlain: vi.fn(async () => ({
        revisionSemantics: 'revisioned' as const,
        credentialRevision: currentRevision,
        content: { t: 'plain' as const, v: currentRecord },
      })),
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
      acquireConnectedServiceRefreshLease: vi.fn(async () => ({
        acquired: true,
        leaseUntil: now + 60_000,
        credentialRevision: currentRevision,
      })),
      registerConnectedServiceCredentialPlain: vi.fn(async (params: { content?: { t: 'plain'; v: typeof currentRecord } }) => {
        if (params.content?.v) currentRecord = params.content.v;
        currentRevision = 'csr_rejectbbbbbbbbbbbb0002';
        return { success: true, credentialRevision: currentRevision };
      }),
      updateConnectedServiceCredentialHealth: vi.fn(async () => {}),
    } as unknown as ApiClient;
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      access_token: 'new-access-after-reject',
      refresh_token: 'new-refresh-after-reject',
      expires_in: 3600,
      token_type: 'Bearer',
    }), { status: 200, headers: { 'content-type': 'application/json' } })) as unknown as typeof fetch);

    const onAuthUpdated = vi.fn(async () => {
      throw new Error('distribution_rejected');
    });
    const coordinator = new ConnectedServiceRefreshCoordinator({
      api,
      credentials,
      machineIdProvider: () => 'machine-dist-reject',
      activeServerDir,
      baseDir,
      refreshWindowMs: 10 * 60_000,
      refreshLeaseMs: 30_000,
      now: () => now,
      onAuthUpdated,
    });
    coordinator.registerSpawnTarget({
      pid: 998,
      agentId: 'codex',
      sessionId: 'sess-dist-reject',
      connectedServicesBindingsRaw: {
        v: 1,
        bindingsByServiceId: { 'openai-codex': { source: 'connected', profileId: 'work' } },
      },
      materializationKey: 'sess-dist-reject',
    });

    const [quotaOutcome1, quotaOutcome2, runtimeOutcome] = await Promise.allSettled([
      coordinator.refreshConnectedServiceCredentialForQuota({
        serviceId: 'openai-codex',
        profileId: 'work',
        force: false,
        reason: 'near_expiry',
      }),
      coordinator.refreshConnectedServiceCredentialForQuota({
        serviceId: 'openai-codex',
        profileId: 'work',
        force: false,
        reason: 'near_expiry',
      }),
      coordinator.refreshConnectedServiceCredentialForRuntimeAuthFailure({
        serviceId: 'openai-codex',
        profileId: 'work',
        sessionId: 'sess-dist-reject',
      }),
    ]);

    expect(onAuthUpdated).toHaveBeenCalledTimes(1);

    expect(quotaOutcome1.status).toBe('fulfilled');
    expect(quotaOutcome2.status).toBe('fulfilled');
    if (quotaOutcome1.status === 'fulfilled' && quotaOutcome2.status === 'fulfilled') {
      expect(quotaOutcome1.value.reauthRequired).toBe(false);
      expect(quotaOutcome1.value.credentialRevision).toBe('csr_rejectbbbbbbbbbbbb0002');
      expect(quotaOutcome1.value.record?.kind === 'oauth' ? quotaOutcome1.value.record.oauth.accessToken : null).toBe('new-access-after-reject');
      expect(quotaOutcome2.value.reauthRequired).toBe(false);
      expect(quotaOutcome2.value.credentialRevision).toBe('csr_rejectbbbbbbbbbbbb0002');
      expect(quotaOutcome2.value.record?.kind === 'oauth' ? quotaOutcome2.value.record.oauth.accessToken : null).toBe('new-access-after-reject');
    }
    expect(runtimeOutcome.status).toBe('rejected');
    if (runtimeOutcome.status === 'rejected') {
      expect(runtimeOutcome.reason).toBeInstanceOf(Error);
      expect((runtimeOutcome.reason as Error).message).toBe('distribution_rejected');
    }
  });

  it('retries pending health writes for idle needs_reauth profiles unless the projected credential revision changed', async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-pending-health-idle-base-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-pending-health-idle-server-'));
    const credentials: Credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    };
    let now = 1_700_000_000_000;
    let currentRevision = 'csr_pendingaaaaaaaaaaa0001';
    let currentRecord = buildConnectedServiceCredentialRecord({
      now: now - 3_600_000,
      serviceId: 'claude-subscription',
      profileId: 'backup',
      kind: 'oauth',
      expiresAt: now + 60_000,
      oauth: {
        accessToken: 'access-a',
        refreshToken: 'refresh-revoked-a',
        idToken: null,
        scope: 'user:inference user:profile user:sessions:claude_code',
        tokenType: 'Bearer',
        providerAccountId: 'acct-backup',
        providerEmail: 'backup@example.com',
      },
    });
    let projectedProfile: {
      serviceId: 'claude-subscription';
      profileId: 'backup';
      status: 'connected' | 'needs_reauth';
      expiresAt: number;
      credentialRevision: string;
    } = {
      serviceId: 'claude-subscription',
      profileId: 'backup',
      status: 'connected',
      expiresAt: now + 60_000,
      credentialRevision: currentRevision,
    };
    const updateConnectedServiceCredentialHealth = vi.fn()
      .mockResolvedValueOnce({ error: 'transient_server_error' })
      .mockResolvedValue({ success: true });
    const onCredentialHealth = vi.fn();
    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
      getConnectedServiceCredentialPlain: vi.fn(async () => ({
        revisionSemantics: 'revisioned' as const,
        credentialRevision: currentRevision,
        content: { t: 'plain' as const, v: currentRecord },
      })),
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
      acquireConnectedServiceRefreshLease: vi.fn(async () => ({
        acquired: true,
        leaseUntil: now + 60_000,
        credentialRevision: currentRevision,
      })),
      registerConnectedServiceCredentialPlain: vi.fn(async () => ({ success: true, credentialRevision: currentRevision })),
      updateConnectedServiceCredentialHealth,
      listConnectedServiceAuthGroups: vi.fn(async () => []),
    } as unknown as ApiClient;

    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: 'invalid_grant' }), {
      status: 400,
      headers: { 'content-type': 'application/json' },
    })) as unknown as typeof fetch);

    const coordinator = new ConnectedServiceRefreshCoordinator({
      api,
      credentials,
      machineIdProvider: () => 'machine-pending-health-idle',
      ownerIdProvider: () => 'machine-pending-health-idle:daemon-1',
      activeServerDir,
      baseDir,
      refreshWindowMs: 10 * 60_000,
      refreshLeaseMs: 30_000,
      now: () => now,
      projectedPoolProfilesProvider: () => [projectedProfile],
      onCredentialHealthNotification: onCredentialHealth,
    });

    // Server stores needs_reauth even though HTTP response was lost; projected status flips to needs_reauth before retry.
    await expect(coordinator.tickOnce()).rejects.toThrow();
    expect(onCredentialHealth.mock.calls.filter(([event]) => event.healthStatus === 'reconnect_required')).toHaveLength(0);

    projectedProfile = {
      ...projectedProfile,
      status: 'needs_reauth',
      expiresAt: now + 86_400_000,
    };
    now += 60_000;
    await coordinator.tickOnce();
    expect(updateConnectedServiceCredentialHealth).toHaveBeenCalledTimes(2);
    expect(onCredentialHealth.mock.calls.filter(([event]) => event.healthStatus === 'reconnect_required')).toHaveLength(1);
  });

  it('arms revision-scoped automatic retry backoff when a refresh lease is busy', async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'happier-lease-busy-backoff-base-'));
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-lease-busy-backoff-server-'));
    const credentials: Credentials = {
      token: 'happy-token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    };
    const now = 1_700_000_000_000;
    const revA = 'csr_leaseaaaaaaaaaaaaa0001';
    const revB = 'csr_leasebbbbbbbbbbbbb0002';
    let currentRevision = revA;
    const record = buildConnectedServiceCredentialRecord({
      now: now - 3_600_000,
      serviceId: 'claude-subscription',
      profileId: 'backup',
      kind: 'oauth',
      expiresAt: now + 60_000,
      oauth: {
        accessToken: 'access-lease',
        refreshToken: 'refresh-lease',
        idToken: null,
        scope: 'user:inference user:profile user:sessions:claude_code',
        tokenType: 'Bearer',
        providerAccountId: 'acct-backup',
        providerEmail: 'backup@example.com',
      },
    });
    const acquireConnectedServiceRefreshLease = vi.fn(async () => ({
      acquired: false,
      leaseUntil: now,
      credentialRevision: currentRevision,
    }));
    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
      getConnectedServiceCredentialPlain: vi.fn(async () => ({
        revisionSemantics: 'revisioned' as const,
        credentialRevision: currentRevision,
        content: { t: 'plain' as const, v: record },
      })),
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
      acquireConnectedServiceRefreshLease,
      registerConnectedServiceCredentialPlain: vi.fn(async () => ({ success: true, credentialRevision: currentRevision })),
      updateConnectedServiceCredentialHealth: vi.fn(async () => ({ success: true })),
      listConnectedServiceAuthGroups: vi.fn(async () => []),
    } as unknown as ApiClient;

    const coordinator = new ConnectedServiceRefreshCoordinator({
      api,
      credentials,
      machineIdProvider: () => 'machine-lease-busy',
      activeServerDir,
      baseDir,
      refreshWindowMs: 10 * 60_000,
      refreshLeaseMs: 30_000,
      now: () => now,
    });

    await coordinator.refreshConnectedServiceCredentialForQuota({
      serviceId: 'claude-subscription',
      profileId: 'backup',
      force: false,
      reason: 'near_expiry',
      expectedCredentialRevision: revA,
    });
    expect(acquireConnectedServiceRefreshLease).toHaveBeenCalledTimes(1);

    // Second automatic caller for the same revision is deferred by backoff without re-acquiring the lease.
    await coordinator.refreshConnectedServiceCredentialForQuota({
      serviceId: 'claude-subscription',
      profileId: 'backup',
      force: false,
      reason: 'near_expiry',
      expectedCredentialRevision: revA,
    });
    expect(acquireConnectedServiceRefreshLease).toHaveBeenCalledTimes(1);

    // Explicit bypass and replacement revisions proceed immediately.
    await coordinator.refreshConnectedServiceCredentialForQuota({
      serviceId: 'claude-subscription',
      profileId: 'backup',
      force: false,
      reason: 'near_expiry',
      expectedCredentialRevision: revA,
      bypassRetryBackoff: true,
    });
    expect(acquireConnectedServiceRefreshLease).toHaveBeenCalledTimes(2);

    currentRevision = revB;
    await coordinator.refreshConnectedServiceCredentialForQuota({
      serviceId: 'claude-subscription',
      profileId: 'backup',
      force: false,
      reason: 'near_expiry',
      expectedCredentialRevision: revB,
    });
    expect(acquireConnectedServiceRefreshLease).toHaveBeenCalledTimes(3);
  });
});

/**
 * Completes narrow API boundary fakes with the revision/lease facts the real server always returns.
 * Individual race tests can still return explicit revisions; those values take precedence and
 * advance the fake's canonical revision for subsequent reads.
 */
function completeCredentialAuthorityBoundaryFixture(api: ApiClient): void {
  // Boundary fixtures intentionally use dynamic method replacement so the 50+ focused scenarios
  // exercise one canonical server contract instead of reimplementing revision minting in each test.
  const boundary = api as any;
  const revisions = new Map<string, string>();
  const persistedRepresentations = new Map<string, Record<string, unknown>>();
  let revisionSequence = 0;
  const fallbackRevision = 'csr_abcdefghijklmnopqrstuv';
  const keyOf = (params: { serviceId: string; profileId: string }) => `${params.serviceId}::${params.profileId}`;
  const mintRevision = () => {
    revisionSequence += 1;
    return `csr_${String(revisionSequence).padStart(22, '0')}`;
  };

  for (const methodName of ['getConnectedServiceCredentialPlain', 'getConnectedServiceCredentialSealed'] as const) {
    const original = boundary[methodName];
    if (typeof original !== 'function') continue;
    boundary[methodName] = vi.fn(async (params: { serviceId: string; profileId: string }) => {
      const result = await original.call(boundary, params);
      if (!result) return result;
      const key = keyOf(params);
      const persistedRepresentation = persistedRepresentations.get(key);
      const credentialRevision = typeof result.credentialRevision === 'string'
        ? result.credentialRevision
        : revisions.get(key) ?? fallbackRevision;
      revisions.set(key, credentialRevision);
      return {
        ...result,
        ...(typeof result.credentialRevision !== 'string' && persistedRepresentation
          ? persistedRepresentation
          : {}),
        revisionSemantics: 'revisioned',
        credentialRevision,
      };
    });
  }

  const originalLease = boundary.acquireConnectedServiceRefreshLease;
  if (typeof originalLease === 'function') {
    boundary.acquireConnectedServiceRefreshLease = vi.fn(async (params: {
      serviceId: string;
      profileId: string;
      machineId: string;
      ownerId?: string;
      expectedCredentialRevision?: string;
    }) => {
      const result = await originalLease.call(boundary, params);
      const key = keyOf(params);
      const credentialRevision = typeof result.credentialRevision === 'string'
        ? result.credentialRevision
        : revisions.get(key) ?? params.expectedCredentialRevision ?? fallbackRevision;
      revisions.set(key, credentialRevision);
      return {
        ...result,
        ownerId: typeof result.ownerId === 'string' ? result.ownerId : params.ownerId ?? params.machineId,
        credentialRevision,
      };
    });
  }

  for (const methodName of ['registerConnectedServiceCredentialPlain', 'registerConnectedServiceCredentialSealed'] as const) {
    const original = boundary[methodName];
    if (typeof original !== 'function') continue;
    boundary[methodName] = vi.fn(async (params: {
      serviceId: string;
      profileId: string;
      content?: unknown;
      sealed?: unknown;
      metadata?: unknown;
    }) => {
      const result = await original.call(boundary, params);
      if (result && typeof result === 'object' && 'error' in result) return result;
      const key = keyOf(params);
      const credentialRevision = result && typeof result === 'object' && typeof result.credentialRevision === 'string'
        ? result.credentialRevision
        : mintRevision();
      revisions.set(key, credentialRevision);
      persistedRepresentations.set(key, params.content
        ? { content: params.content }
        : { sealed: params.sealed, metadata: params.metadata });
      return { success: true, credentialRevision };
    });
  }
}
