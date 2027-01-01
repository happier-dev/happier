import '@/testkit/http/vendorNetworkGuard';
import { mutateQualifiedConnectedAccountCredentialHealthV4 } from '@/api/client/qualifiedConnectedAccountApi';
import axios from 'axios';
import { createAccountScopedCryptoMaterialSnapshotV1 } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import { ConnectedServiceSpawnCredentialRefreshError } from '../resolveConnectedServiceAuthForSpawn';
import { buildConnectedServiceCredentialRefreshSpawnErrorResult } from '../diagnostics/buildConnectedServiceDiagnosticSpawnErrorResult';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildConnectedServiceCredentialRecord,
  openQualifiedConnectedAccountContentEnvelope,
  parseQualifiedConnectedAccountCredentialPlaintextV1,
  QualifiedConnectedAccountCredentialSnapshotV4Schema,
  QualifiedConnectedAccountCredentialHealthPatchV4Schema,
  QualifiedConnectedAccountCredentialMutationV4Schema,
  QualifiedConnectedAccountRefreshLeaseV4Schema,
  QualifiedProviderAccountUsageWriteV4Schema,
  sealQualifiedConnectedAccountContentEnvelope,
  type QualifiedConnectedAccountProfileV4,
  type QualifiedConnectedAccountCredentialSnapshotV4,
} from '@happier-dev/protocol';

import type { ApiClient } from '@/api/api';
import { createAccountEncryptionCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import type { Credentials } from '@/persistence';
import { logger } from '@/ui/logger';
import type { PluginReloadController } from '@/plugins/runtime/reload/controller';
import type {
  ConnectedAccountConfigurationRecord,
} from '@happier-dev/cli-common/connectedAccounts';
import { resolveExecutablePluginRuntimeRegistry } from '@/plugins/runtime/resolveExecutablePluginRuntimeRegistry';
import { createAdmittedPluginRuntimeFixture, retireAdmittedPluginRuntimeRegistry } from '@/plugins/testkit/admittedRuntime';
import { writeCommittedLocalPathPluginFixture } from '@/plugins/store/state.testkit';
import {
  createLocalPathPluginDistributionIdentity,
  createPluginTrustRecord,
} from '@/plugins/store/install/trustIdentity';

import { createQualifiedConnectedAccountEstablishedRuntimeOwner } from '../qualifiedConnectedAccountEstablishedRuntimeOwner';
import {
  createConnectedAccountDaemonRuntime,
  type ConnectedAccountDaemonPersistence,
} from '../ConnectedAccountDaemonRuntime';
import {
  ConnectedServiceRefreshCoordinator,
  type QualifiedConnectedAccountRefreshRuntime,
} from './ConnectedServiceRefreshCoordinator';
import { ConnectedServiceQuotasCoordinator } from '../quotas/ConnectedServiceQuotasCoordinator';
import { createBuiltInQualifiedRefreshHarness } from './ConnectedServiceRefreshCoordinator.qualifiedRefresh.testkit';
import { settleQualifiedConnectedAccountRenewals } from './refreshQualifiedConnectedAccount';
import { persistConnectedServiceCredentialHealthForMaterializationFailure } from './failureHealth';
import { createConnectedServiceSessionAuthSwitchCore } from '../runtimeAuth/connectedServiceSessionAuthSwitchCore';

const service = Object.freeze({
  pluginId: 'happier.agent.codex',
  localId: 'openai-codex',
});
const account = Object.freeze({ service, accountId: 'work' });
const firstRevision = 'csr_abcdefghijklmnopqrstuv';
const secondRevision = 'csr_bcdefghijklmnopqrstuvw';
const thirdRevision = 'csr_cdefghijklmnopqrstuvwx';
const now = 1_000_000;
const createdDirectories: string[] = [];
const createdRegistries: Array<Readonly<{ dispose(): Promise<void> }>> = [];

async function createTrustedLocalLinkInstall(input: Readonly<{
  pluginId: string;
  sourceRootPath: string;
}>) {
  return {
    mode: 'link' as const,
    manifestVersion: '1.0.0',
    installedPath: null,
    trust: createPluginTrustRecord({
      pluginId: input.pluginId,
      distribution:
        await createLocalPathPluginDistributionIdentity(input.sourceRootPath),
      approvedAtMs: 1,
    }),
  };
}

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  await Promise.all(createdRegistries.splice(0).map(async (registry) => {
    await registry.dispose();
  }));
  await Promise.all(createdDirectories.splice(0).map(async (directory) => {
    await rm(directory, { recursive: true, force: true });
  }));
});

describe('ConnectedServiceRefreshCoordinator qualified refresh integration', () => {
  it('keeps the recorded sign-in refusal for a second Session during probe backoff', async () => {
    const harness = await createBuiltInQualifiedRefreshHarness();
    createdRegistries.push(harness);
    const exchange = vi.fn(async () => Response.json({ error: 'invalid_grant' }, { status: 400 }));
    vi.stubGlobal('fetch', exchange);
    const renew = (sessionId: string) => harness.coordinator.refreshConnectedServiceCredentialForRuntimeAuthFailure({
      serviceId: 'openai-codex', profileId: harness.account.accountId, sessionId,
    });

    await expect(renew('first-session')).resolves.toMatchObject({ status: 'blocked_by_credential_health' });
    expect((await harness.readCredential()).health).toMatchObject({ status: 'needs_reauth' });
    await expect(renew('second-session')).resolves.toMatchObject({ status: 'blocked_by_credential_health' });
    expect(exchange).toHaveBeenCalledOnce();
  });

  it('delivers a retained rotation from the refresh loop even when the previous credential needs reconnect', async () => {
    const updated = vi.fn(async () => {});
    const harness = await createBuiltInQualifiedRefreshHarness({
      primaryAccountId: 'deferred',
      refreshLeaseMs: 250,
      onQualifiedConnectedAccountCredentialUpdated: updated,
    });
    createdRegistries.push(harness);
    const exchange = vi.fn(async () => Response.json({
      access_token: 'access-new', refresh_token: 'refresh-new', expires_in: 3600,
    }));
    vi.stubGlobal('fetch', exchange);
    const originalSave = harness.mutateCredential.getMockImplementation();
    harness.mutateCredential.mockRejectedValue(Object.assign(new Error('Home unavailable'), { status: 503 }));
    try {
      await expect(harness.coordinator.refreshQualifiedConnectedAccountCredentialForRequestAuth({
        account: harness.account, expectedCredentialRevision: firstRevision,
      })).resolves.toBe(false);
      harness.storeHealth(harness.account.accountId, 'needs_reauth');
      expect((await harness.readCredential()).credentialRevision).toBe(firstRevision);
      harness.mutateCredential.mockReset().mockImplementation(originalSave!);

      await harness.coordinator.tickOnce({ skipQualified: true });

      expect(await harness.readCredential()).toMatchObject({ credentialRevision: secondRevision, health: { status: 'connected' } });
      await vi.waitFor(() => expect(updated).toHaveBeenCalledWith(harness.account, {
        renewal: { credentialRevision: secondRevision, configurationRevision: null },
      }));
      expect(exchange).toHaveBeenCalledOnce();
    } finally {
      await settleQualifiedConnectedAccountRenewals(harness.credentials.token);
    }
  });

  it('uses the single-use grant once Home commits it even when the compatibility reader goes away', async () => {
    const harness = await createBuiltInQualifiedRefreshHarness();
    createdRegistries.push(harness);
    const exchange = vi.fn(async () => Response.json({
      access_token: 'access-new', refresh_token: 'refresh-new', expires_in: 3600,
    }));
    vi.stubGlobal('fetch', exchange);
    const mutate = harness.mutateCredential.getMockImplementation()!;
    const readCredential = harness.readCredential.getMockImplementation()!;
    harness.mutateCredential.mockImplementation(async (input) => {
      const committed = await mutate(input);
      harness.readCredential.mockImplementation(async (request) => {
        if (request?.requestPurpose === 'connected-accounts:purpose-binding') throw new Error('Home reader unavailable');
        return await readCredential(request);
      });
      return committed;
    });

    await expect(harness.coordinator.refreshConnectedServiceCredentialForQuota({
      serviceId: 'openai-codex', profileId: 'work', force: true,
    })).resolves.toMatchObject({ kind: 'oauth', oauth: { accessToken: 'access-new', refreshToken: 'refresh-new' } });
    const accepted = await harness.readCredential();
    expect(accepted.credentialRevision).toBe(harness.secondRevision);
    expect(harness.mutateCredential).toHaveBeenCalledOnce();
    expect(exchange).toHaveBeenCalledOnce();

    harness.readCredential.mockImplementation(readCredential);
    // Another computer can commit a newer sign-in after the first caller has received its renewal.
    const laterExpiry = harness.now + 3_600_000;
    await mutate({ token: 'fixture-only', mutation: {
      ref: harness.account,
      authenticationModeId: accepted.authenticationModeId,
      expectedCredentialRevision: harness.secondRevision,
      expectedConfigurationRevision: null,
      refreshLeaseOwnerId: 'other-computer',
      metadata: accepted.metadata,
      content: sealQualifiedConnectedAccountContentEnvelope({
        kind: 'credential', accountMode: 'plain',
        payload: { v: 1, values: { accessToken: 'access-later', refreshToken: 'refresh-later',
          providerAccountId: 'work', expiresAtMs: String(laterExpiry) } },
        randomBytes: (length) => new Uint8Array(length),
      }),
    } });
    await expect(harness.coordinator.refreshConnectedServiceCredentialForSpawnPreflight({
      serviceId: 'openai-codex', profileId: 'work',
    })).resolves.toMatchObject({ status: 'not_needed', credentialRevision: harness.thirdRevision });
    await expect(harness.establishedRuntimeOwner.readMaterialSnapshot({ account: harness.account })).resolves.toMatchObject({
      credentialRevision: harness.thirdRevision, credential: { values: { accessToken: 'access-later' } },
    });
    expect(harness.mutateCredential).toHaveBeenCalledOnce();
    expect(exchange).toHaveBeenCalledOnce();
    expect(harness.mutateCredentialHealth.mock.calls.map(([{ patch }]) => patch)).not.toContainEqual(
      expect.objectContaining({ health: expect.objectContaining({ reconnectRequired: true }) }),
    );
  });

  it('starts handing out an accepted renewal while the Home still settles its health', async () => {
    const handOut = vi.fn(async () => {});
    const harness = await createBuiltInQualifiedRefreshHarness({ onQualifiedConnectedAccountCredentialUpdated: handOut });
    createdRegistries.push(harness);
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({
      access_token: 'access-new', refresh_token: 'refresh-new', expires_in: 3600,
    })));
    const settleHealth = harness.mutateCredentialHealth.getMockImplementation()!;
    let releaseHealth!: () => void;
    const pendingHealth = new Promise<void>((resolve) => { releaseHealth = resolve; });
    harness.mutateCredentialHealth.mockImplementation(async (input) => {
      await pendingHealth;
      return await settleHealth(input);
    });
    const renewal = harness.coordinator.refreshQualifiedCredential({
      account: harness.account, expectedCredentialRevision: harness.firstRevision,
    });
    try {
      await vi.waitFor(() => expect(harness.mutateCredentialHealth).toHaveBeenCalledOnce());
      await expect(harness.readCredential()).resolves.toMatchObject({ credentialRevision: harness.secondRevision });
      await vi.waitFor(() => expect(handOut).toHaveBeenCalledWith(harness.account, { renewal: {
        credentialRevision: harness.secondRevision, configurationRevision: null,
      } }));
    } finally {
      releaseHealth();
      await renewal;
    }
  });

  it('refuses Claude Direct export on a confirmed profile mismatch and tolerates an unreachable profile', async () => {
    const harness = await createBuiltInQualifiedRefreshHarness({ serviceId: 'claude-subscription' });
    createdRegistries.push(harness);
    const profileRequest = vi.fn<typeof fetch>()
      .mockRejectedValueOnce(new TypeError('Profile service unreachable'))
      .mockResolvedValueOnce(Response.json({ account: { uuid: 'different-account' }, organization: { uuid: 'other-org' } }));
    vi.stubGlobal('fetch', profileRequest);
    const enrich = vi.spyOn(harness.coordinator, 'enrichQualifiedConnectedAccountCredentialContext');
    const readForDirect = () => harness.establishedRuntimeOwner.readMaterialSnapshot({ account: harness.account });

    await expect(readForDirect()).resolves.toMatchObject({
      accessOnlyExport: expect.any(Object),
      credential: { values: { accessToken: 'access-old' } },
    });
    await expect(enrich.mock.results[0]?.value).resolves.toEqual({ status: 'unavailable' });

    await expect(readForDirect()).rejects.toMatchObject({ code: 'connected_service_credential_reconnect_required' });
    await expect(enrich.mock.results[1]?.value).resolves.toMatchObject({
      status: 'reconnect_required', diagnostic: { code: 'claude_subscription_profile_identity_mismatch' },
    });
    expect(profileRequest).toHaveBeenCalledTimes(2);
    expect(String(profileRequest.mock.calls[0]?.[0])).toMatch(/\/profile$/);
  });
  it.each(['connected', 'refresh_failed_retryable'] as const)('admits a non-expiring GitHub token with %s health without an SCM identity probe', async status => {
    const harness = await createBuiltInQualifiedRefreshHarness({ additionalPluginIds: ['happier.scm.forge.github'] });
    createdRegistries.push(harness);
    const ref = { service: { pluginId: 'happier.scm.forge.github', localId: 'github-account' },
      accountId: 'ca_0b16429d-6307-4700-b908-e56aee0e86f8' };
    const profile: QualifiedConnectedAccountProfileV4 = {
      ref, authenticationModeId: 'native-import', status, kind: 'token', expiresAt: null,
      revisionSemantics: 'revisioned', credentialRevision: firstRevision,
      configurationRevision: null, configurationReady: true, displayName: 'fixture', scopes: [],
    };
    const credential = QualifiedConnectedAccountCredentialSnapshotV4Schema.parse({
      ref, authenticationModeId: profile.authenticationModeId, revisionSemantics: 'revisioned',
      credentialRevision: firstRevision, configurationRevision: null, metadata: { scopes: [] },
      content: sealQualifiedConnectedAccountContentEnvelope({ kind: 'credential', accountMode: 'plain',
        payload: { v: 1, values: { token: 'github_pat_fixture' } }, randomBytes: length => new Uint8Array(length) }),
    });
    if (credential.revisionSemantics !== 'revisioned') throw new Error('Expected revisioned fixture');
    harness.readCredential.mockImplementation(async () => credential);
    // Captured r1115i /user response: SCM core rate limiting must not gate token delivery to Pi.
    const transport = vi.fn(async () => new Response('{}', { status: 403,
      headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-resource': 'core' } }));
    vi.stubGlobal('fetch', transport);
    await expect(harness.coordinator.refreshQualifiedConnectedAccountCredentialForSpawnPreflight({ profile }))
      .resolves.toMatchObject({ status: 'ready', profile: { ...profile, status: 'connected' } });
    expect(transport).not.toHaveBeenCalled();
    expect(harness.mutateCredentialHealth).not.toHaveBeenCalled();
    await expect(harness.coordinator.refreshQualifiedConnectedAccountCredentialForSpawnPreflight({
      profile: { ...profile, status: 'needs_reauth' },
    })).resolves.toMatchObject({ status: 'reconnect_required' });
  });

  it('leaves renewal of an expired Broker-held OAuth credential to the Broker', async () => {
    const harness = await createBuiltInQualifiedRefreshHarness();
    createdRegistries.push(harness);
    const vendor = vi.fn(async () => new Response('{}', { status: 503 }));
    vi.stubGlobal('fetch', vendor);
    const profile: QualifiedConnectedAccountProfileV4 = {
      ref: harness.account, authenticationModeId: 'oauth', status: 'connected', kind: 'oauth',
      expiresAt: now - 1, revisionSemantics: 'revisioned', credentialRevision: firstRevision,
      configurationRevision: null, configurationReady: true, displayName: 'fixture', scopes: [],
      secretLocation: 'broker',
    };
    await expect(harness.coordinator.refreshQualifiedConnectedAccountCredentialForSpawnPreflight({ profile }))
      .resolves.toEqual({ status: 'ready', profile });
    expect(vendor).not.toHaveBeenCalled();
    expect(harness.acquireRefreshLease).not.toHaveBeenCalled();
    await expect(harness.coordinator.refreshQualifiedConnectedAccountCredentialForSpawnPreflight({
      profile: { ...profile, status: 'needs_reauth' },
    })).resolves.toMatchObject({ status: 'reconnect_required' });
  });

  it('still refuses an expired OAuth credential when refresh is unavailable', async () => {
    const harness = await createBuiltInQualifiedRefreshHarness();
    createdRegistries.push(harness);
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 503 })));
    await expect(harness.coordinator.refreshQualifiedConnectedAccountCredentialForSpawnPreflight({
      profile: { ref: harness.account, authenticationModeId: 'oauth', status: 'connected', kind: 'oauth',
        expiresAt: now - 1, revisionSemantics: 'revisioned', credentialRevision: firstRevision,
        configurationRevision: null, configurationReady: true, displayName: 'fixture', scopes: [] },
    })).resolves.toMatchObject({ status: 'refresh_failed' });
  });

  it.each([
    ['ready', 'another computer renews it', 'connected', 30_000],
    ['refresh_failed', 'another computer renews it', 'connected', -1],
    ['ready', 'the provider is away', 'connected', 30_000],
    ['reconnect_required', 'the provider refuses it', 'connected', 30_000],
  ] as const)('answers %s when %s for a %s sign-in that ends in %i ms', async (expected, cause, status, validForMs) => {
    const harness = await createBuiltInQualifiedRefreshHarness();
    createdRegistries.push(harness);
    const exchange = vi.fn(async () => cause === 'the provider refuses it'
      ? Response.json({ error: 'invalid_grant' }, { status: 400 }) : new Response('{}', { status: 503 }));
    vi.stubGlobal('fetch', exchange);
    if (cause === 'another computer renews it') {
      harness.acquireRefreshLease.mockResolvedValue({ acquired: false, ownerId: 'other-computer',
        credentialRevision: firstRevision, leaseUntil: now + 60_000 });
    }
    const profile = { ref: harness.account, authenticationModeId: 'oauth' as const, status, kind: 'oauth' as const,
      expiresAt: now + validForMs, revisionSemantics: 'revisioned' as const, credentialRevision: firstRevision,
      configurationRevision: null, configurationReady: true, displayName: 'fixture', scopes: [] };
    await expect(harness.coordinator.refreshQualifiedConnectedAccountCredentialForSpawnPreflight({ profile }))
      .resolves.toMatchObject({ status: expected, ...(expected === 'ready' ? { profile } : {}) });
    expect(exchange).toHaveBeenCalledTimes(cause === 'another computer renews it' ? 0 : 1);
  });

  it('retains the typed HTTP409 cause when authoritative health settlement fails', async () => {
    const harness = await createBuiltInQualifiedRefreshHarness();
    createdRegistries.push(harness);
    const warn = vi.spyOn(logger, 'warn');
    const stored = await harness.readCredential();
    harness.readCredential.mockImplementation(async () => ({ ...stored,
      health: { v: 1, status: 'refresh_failed_retryable', reconnectRequired: false } }));
    // This is the authoritative status-health settlement, distinct from the derived export projection.
    harness.mutateCredentialHealth.mockImplementationOnce(async input => {
      await mutateQualifiedConnectedAccountCredentialHealthV4(input);
      return { success: true, credentialRevision: harness.firstRevision, configurationRevision: null };
    });
    // Home refuses the export declaration of the same superseded revision too.
    vi.spyOn(axios, 'patch').mockResolvedValue({ status: 409, data: {
      error: 'connect_credential_mutation_superseded', reason: 'credential_revision_mismatch',
      credentialRevision: null, configurationRevision: null,
    } });
    const result = await harness.coordinator.refreshQualifiedConnectedAccountCredentialForSpawnPreflight({
      profile: { ref: harness.account, status: 'connected', authenticationModeId: 'oauth',
        revisionSemantics: 'revisioned', credentialRevision: harness.firstRevision,
        configurationRevision: null, configurationReady: true, kind: 'oauth',
        expiresAt: null, displayName: 'work', scopes: ['openid'] },
    });
    const reason = 'connect_credential_mutation_superseded:credential_revision_mismatch';
    expect(result).toMatchObject({ status: 'refresh_failed', reason });
    if (result.status === 'ready') throw new Error('Expected status-health settlement refusal');
    const refusal = buildConnectedServiceCredentialRefreshSpawnErrorResult({ agentId: 'opencode',
      error: new ConnectedServiceSpawnCredentialRefreshError({ kind: 'transient_refresh_failed',
        serviceId: 'happier.agent.codex/openai-codex', profileId: harness.account.accountId, reason: result.reason }),
    });
    expect(refusal).toMatchObject({ errorDetail: { uxDiagnostic: {
      code: 'connected_service_credential_refresh_unavailable', retryable: true, diagnostics: { reason },
    } } });
    expect(JSON.stringify(warn.mock.calls)).toContain(reason);
  });

  it.each(['request_auth', 'spawn', 'configuration'] as const)(
    'publishes committed refresh after registry retirement through %s', async entryPoint => {
      const onCredentialUpdated = vi.fn();
      const harness = await createBuiltInQualifiedRefreshHarness({
        onQualifiedConnectedAccountCredentialUpdated: onCredentialUpdated,
      });
      createdRegistries.push(harness);
      const status = await harness.establishedRuntimeOwner.invokeWithReceipt({
        account: harness.account, operation: { kind: 'status' },
      });
      const persist = harness.mutateCredential.getMockImplementation()!;
      harness.mutateCredential.mockImplementationOnce(async params => {
        await retireAdmittedPluginRuntimeRegistry({
          controller: harness.controller, registry: harness.registry, happyHomeDir: harness.happyHomeDir,
        });
        return persist(params);
      });
      vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
        access_token: 'access-new', refresh_token: 'refresh-new', expires_in: 3600,
      }), { status: 200, headers: { 'content-type': 'application/json' } })));
      if (entryPoint === 'request_auth') {
        await expect(harness.coordinator.refreshQualifiedConnectedAccountCredentialForRequestAuth({
          account: harness.account, expectedCredentialRevision: harness.firstRevision,
        })).resolves.toBe(true);
      } else if (entryPoint === 'spawn') {
        await expect(harness.coordinator.refreshQualifiedConnectedAccountCredentialForSpawnPreflight({
          profile: { ref: harness.account, status: 'connected', authenticationModeId: 'oauth',
            revisionSemantics: 'revisioned', credentialRevision: harness.firstRevision,
            configurationRevision: null, configurationReady: true, kind: 'oauth',
            expiresAt: harness.now - 1, displayName: 'work', scopes: ['openid'] },
        })).resolves.toMatchObject({ status: 'ready', profile: { credentialRevision: harness.secondRevision } });
      } else {
        await expect(harness.coordinator.applyQualifiedConnectedAccountConfigurationConsequence({
          account: harness.account, authenticationModeId: 'oauth', configurationScope: 'service',
          behavior: 'refresh', runtimeConfigurationRevision: status.basis.runtimeConfigurationRevision!,
        })).resolves.toBeUndefined();
      }
      expect(harness.controller.isRuntimeRegistryCurrent(harness.registry)).toBe(false);
      expect(await harness.readCredential()).toMatchObject({ credentialRevision: harness.secondRevision,
        metadata: { kind: 'oauth' },
        health: { status: 'connected', reconnectRequired: false } });
      expect(harness.mutateCredential).toHaveBeenCalledOnce();
      expect(harness.mutateCredentialHealth).toHaveBeenCalledOnce();
      expect(onCredentialUpdated.mock.calls).toEqual(entryPoint === 'configuration'
        ? [[harness.account]]
        : [[harness.account, { renewal: { credentialRevision: harness.secondRevision, configurationRevision: null } }]]);
      expect(fetch).toHaveBeenCalledOnce();
    },
  );

  describe('a start whose sign-in is renewed first', () => {
    // Every Session on the account takes the renewed sign-in over under its own switch lock, as in the daemon.
    const startFixture = async (sessionIds: readonly string[]) => {
      const switches = createConnectedServiceSessionAuthSwitchCore();
      const applied: string[] = [];
      const handOut = vi.fn(async () => {
        const results = await Promise.allSettled(sessionIds.map(sessionId => switches.run({
          sessionId, reason: 'automatic_runtime_failure', execute: async () => { applied.push(sessionId); },
        })));
        const failure = results.find(result => result.status === 'rejected');
        if (failure) throw failure.reason;
      });
      const harness = await createBuiltInQualifiedRefreshHarness({ onQualifiedConnectedAccountCredentialUpdated: handOut });
      createdRegistries.push(harness);
      vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
        access_token: 'access-new', refresh_token: 'refresh-new', expires_in: 3600,
      }), { status: 200, headers: { 'content-type': 'application/json' } })));
      const start = () => harness.coordinator.refreshQualifiedConnectedAccountCredentialForSpawnPreflight({
        profile: { ref: harness.account, status: 'connected', authenticationModeId: 'oauth',
          revisionSemantics: 'revisioned', credentialRevision: harness.firstRevision,
          configurationRevision: null, configurationReady: true, kind: 'oauth',
          expiresAt: harness.now - 1, displayName: 'work', scopes: ['openid'] },
      });
      const ready = { status: 'ready', profile: expect.objectContaining({ credentialRevision: harness.secondRevision }) };
      return { switches, applied, handOut, start, ready };
    };

    it('goes on while another Session on the account is still busy', async () => {
      const { switches, applied, handOut, start, ready } = await startFixture(['busy', 'idle']);
      let finishBusy!: () => void;
      const busy = switches.run({ sessionId: 'busy', reason: 'manual',
        execute: () => new Promise<void>(resolve => { finishBusy = resolve; }) });
      const started = vi.fn();
      const starting = start().then(started);
      await vi.waitFor(() => expect(started).toHaveBeenCalledExactlyOnceWith(expect.objectContaining(ready)))
        .finally(() => finishBusy());
      await Promise.all([busy, starting]);
      await vi.waitFor(() => expect([...applied].sort()).toEqual(['busy', 'idle']));
      expect(handOut).toHaveBeenCalledOnce();
      expect(fetch).toHaveBeenCalledOnce();
    });

    it('lets two Sessions that switch at the same moment both go on', async () => {
      const { switches, applied, start, ready } = await startFixture(['first', 'second']);
      const switched = vi.fn();
      const switching = ['first', 'second'].map(sessionId => switches.run({
        sessionId, reason: 'automatic_runtime_failure', execute: async () => switched(await start()),
      }));
      await vi.waitFor(() => expect(switched).toHaveBeenCalledTimes(2));
      await Promise.all(switching);
      expect(switched.mock.calls).toEqual([[expect.objectContaining(ready)], [expect.objectContaining(ready)]]);
      await vi.waitFor(() => expect(new Set(applied)).toEqual(new Set(['first', 'second'])));
      expect(fetch).toHaveBeenCalledOnce();
    });

    it('reports a Session that could not take the renewed sign-in over, and still goes on', async () => {
      const { handOut, start, ready } = await startFixture([]);
      const warn = vi.spyOn(logger, 'warn');
      handOut.mockRejectedValueOnce(new Error('take-over refused'));
      await expect(start()).resolves.toMatchObject(ready);
      await vi.waitFor(() => expect(warn).toHaveBeenCalledWith(
        '[DAEMON RUN] Qualified Connected Account credential update application failed', expect.anything()));
    });
  });

  it('writes V4 credential bytes with the switched Account policy after refresh', async () => {
    const harness = await createBuiltInQualifiedRefreshHarness({ accountMode: 'e2ee' });
    createdRegistries.push(harness);
    const material = harness.credentials.encryption;
    if (!material || material.type === 'rotatedContent') throw new Error('Expected predecessor encryption material');
    const snapshot = createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee', material });
    const contentKeyFingerprint = convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(snapshot.contentPublicKeyFingerprint);
    vi.spyOn(axios, 'get').mockImplementation(async (url) => {
      expect(url).toEqual(expect.stringContaining('/v1/account/encryption/currentness'));
      return { status: 200, data: { mode: 'e2ee', version: 1, updatedAt: 940,
        signingKeyFingerprint: null, contentKeyFingerprint, accountScopedWriteV2At: 940 } };
    });
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      access_token: 'access-new', refresh_token: 'refresh-new', expires_in: 3600,
    }), { status: 200, headers: { 'content-type': 'application/json' } })));
    await expect(harness.coordinator.refreshQualifiedConnectedAccountCredentialForRequestAuth({
      account: harness.account, expectedCredentialRevision: harness.firstRevision,
    })).resolves.toBe(true);
    expect(await harness.readCredential()).toMatchObject({
      credentialRevision: harness.secondRevision,
      content: { t: 'encrypted', c: expect.stringMatching(/^pqc2:/) },
    });
  });
  it('publishes successful refresh health when the caller cancels at credential persistence', async () => {
    const harness = await createBuiltInQualifiedRefreshHarness();
    createdRegistries.push(harness);
    const warn = vi.spyOn(logger, 'warn');
    const controller = new AbortController();
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      access_token: 'access-new', refresh_token: 'refresh-new', expires_in: 3600,
    }), { status: 200, headers: { 'content-type': 'application/json' } })));
    // The admitted Account mode is reused after exchange. Cancel at the Home
    // write boundary, before the replacement is persisted, rather than relying
    // on a second Account-mode read to trigger cancellation.
    const persist = harness.mutateCredential.getMockImplementation()!;
    harness.mutateCredential.mockImplementationOnce(async params => {
      controller.abort();
      if ('signal' in params && params.signal instanceof AbortSignal) params.signal.throwIfAborted();
      return persist(params);
    });
    await expect(harness.coordinator.refreshQualifiedConnectedAccountCredentialForRequestAuth({
      account: harness.account, expectedCredentialRevision: harness.firstRevision, signal: controller.signal,
    })).resolves.toBe(true);
    expect(controller.signal.aborted).toBe(true);
    const persisted = await harness.readCredential();
    expect(persisted).toMatchObject({ credentialRevision: harness.secondRevision, health: {
      status: 'connected', reconnectRequired: false, lastRefreshSuccessAt: harness.now,
    } });
    if (persisted.authenticationModeId === null) throw new Error('Refreshed credential lost its authentication mode');
    expect(parseQualifiedConnectedAccountCredentialPlaintextV1({
      ref: persisted.ref, authenticationModeId: persisted.authenticationModeId,
      metadata: persisted.metadata, plaintext: openQualifiedConnectedAccountContentEnvelope({
        kind: 'credential', accountMode: 'plain', envelope: persisted.content,
      }),
    }).values).toMatchObject({ accessToken: 'access-new', refreshToken: 'refresh-new' });
    expect(harness.mutateCredential).toHaveBeenCalledOnce();
    expect(harness.mutateCredentialHealth).toHaveBeenCalledOnce();
    expect(fetch).toHaveBeenCalledOnce();
    expect(warn.mock.calls.filter(([event]) => typeof event === 'string' && event.includes('did not settle'))).toEqual([]);
  });

  it.each(['write_failure', 'cancelled_write', 'quota_write_failure'] as const)('logs successful exchange with unconfirmed persistence without retrying the provider (%s)', async scenario => {
    const harness = await createBuiltInQualifiedRefreshHarness();
    createdRegistries.push(harness);
    const warn = vi.spyOn(logger, 'warn');
    const controller = new AbortController();
    harness.mutateCredential.mockImplementationOnce(async () => {
      if (scenario === 'cancelled_write') controller.abort();
      throw new Error('credential write response lost');
    });
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      access_token: 'access-new', refresh_token: 'refresh-new', expires_in: 3600,
    }), { status: 200, headers: { 'content-type': 'application/json' } })));

    const refresh = scenario === 'quota_write_failure'
      ? harness.coordinator.refreshConnectedServiceCredentialForQuota({
        serviceId: 'openai-codex', profileId: harness.account.accountId, force: true,
        expectedCredentialRevision: harness.firstRevision,
      })
      : harness.coordinator.refreshQualifiedConnectedAccountCredentialForRequestAuth({
        account: harness.account, expectedCredentialRevision: harness.firstRevision, signal: controller.signal,
      });
    if (scenario === 'cancelled_write') await expect(refresh).rejects.toMatchObject({ name: 'AbortError' });
    else if (scenario === 'quota_write_failure') await expect(refresh).resolves.toBeNull();
    else await expect(refresh).resolves.toBe(false);
    expect(warn).toHaveBeenCalledWith(
      '[DAEMON RUN] Qualified Connected Account refresh did not settle',
      expect.objectContaining({
        account: harness.account, credentialRevision: harness.firstRevision,
        providerExchange: 'succeeded', persistenceOutcome: 'unknown',
      }),
    );
    expect(fetch).toHaveBeenCalledOnce();
    expect(harness.mutateCredential).toHaveBeenCalledOnce();
    // Quota retains its independent pre-refresh status observation; this lane
    // does not change that health policy into a rotation-settlement receipt.
    if (scenario !== 'quota_write_failure') expect(harness.mutateCredentialHealth).not.toHaveBeenCalled();
  });

  it.each(['provider_401', 'provider_403', 'invalid_client'] as const)(
    'does not latch materialization health from the broad %s category', async category => {
      const harness = await createBuiltInQualifiedRefreshHarness();
      createdRegistries.push(harness);
      await persistConnectedServiceCredentialHealthForMaterializationFailure({
        binding: { serviceId: 'openai-codex', profileId: 'work' }, now: harness.now,
        diagnostic: { code: 'synthetic_resource_failure', providerId: 'codex', severity: 'blocking',
          serviceId: 'openai-codex', reason: 'missing_access_token', credentialRefreshFailure: { category } },
        qualifiedCredential: { token: harness.credentials.token, ref: harness.account,
          expectedCredentialRevision: harness.firstRevision, expectedConfigurationRevision: null },
        mutateCredentialHealth: harness.mutateCredentialHealth,
      });
      expect((await harness.readCredential()).health).toMatchObject({
        status: 'refresh_failed_retryable', reconnectRequired: false, lastRefreshFailureKind: category,
      });
    });

  it.each(['recovered', 'resource_still_unauthorized', 'refresh_reused', 'refresh_unknown', 'lease_contended', 'resource_forbidden'] as const)(
    'recovers a resource 401 through one leased refresh before settling health (%s)', async (scenario) => {
      const harness = await createBuiltInQualifiedRefreshHarness();
      createdRegistries.push(harness);
      const debug = vi.spyOn(logger, 'debug');
      if (scenario === 'lease_contended') harness.acquireRefreshLease.mockResolvedValueOnce({
        acquired: false, leaseUntil: harness.now + 60_000, ownerId: 'other-refresh-owner', credentialRevision: harness.firstRevision,
      });
      let resourceCalls = 0;
      let tokenCalls = 0;
      const order: string[] = [];
      vi.stubGlobal('fetch', vi.fn(async (request: string | URL | Request) => {
        const url = String(request);
        if (url.includes('/oauth/token')) {
          tokenCalls += 1; order.push('token');
          return new Response(JSON.stringify(scenario === 'refresh_reused'
            ? { error: { code: 'refresh_token_reused' } }
            : scenario === 'refresh_unknown' ? { error: 'other_error' }
              : { access_token: 'synthetic-fresh-access', refresh_token: 'synthetic-fresh-refresh', expires_in: 3600 }),
          { status: scenario.startsWith('refresh_') ? 401 : 200 });
        }
        if (url.includes('/usage')) {
          resourceCalls += 1; order.push('resource');
          return new Response('{}', { status: scenario === 'resource_forbidden' ? 403
            : resourceCalls === 1 || scenario === 'resource_still_unauthorized' ? 401 : 200 });
        }
        throw new Error('Unexpected synthetic provider request');
      }));
      const profile: QualifiedConnectedAccountProfileV4 = {
        ref: harness.account, status: 'connected', authenticationModeId: 'oauth', revisionSemantics: 'revisioned',
        credentialRevision: harness.firstRevision, configurationRevision: null, configurationReady: true,
        kind: 'oauth', expiresAt: null, displayName: 'work', scopes: [],
      };
      const quotas = new ConnectedServiceQuotasCoordinator({
        api: harness.api,
        credentials: harness.credentials, now: () => harness.now,
        randomBytes: length => new Uint8Array(length),
        qualifiedHealth: harness.coordinator,
        qualifiedConnectedAccountRuntime: {
          resolvePeerClass: () => 'advertised_v4', establishedRuntimeOwner: harness.establishedRuntimeOwner,
          listScheduledAccounts: async () => [profile], readQuota: async () => null,
          writeProviderAccountUsage: async () => ({ success: true }),
        },
      });
      try {
        await quotas.tickOnce();
        const noExchange = scenario === 'lease_contended' || scenario === 'resource_forbidden';
        const refreshed = !noExchange && !scenario.startsWith('refresh_');
        expect(order).toEqual(noExchange ? ['resource']
          : refreshed ? ['resource', 'token', 'resource'] : ['resource', 'token']);
        expect(tokenCalls).toBe(noExchange ? 0 : 1);
        expect(resourceCalls).toBe(refreshed ? 2 : 1);
        expect(harness.acquireRefreshLease).toHaveBeenCalledTimes(scenario === 'resource_forbidden' ? 0 : 1);
        expect(harness.mutateCredential).toHaveBeenCalledTimes(refreshed ? 1 : 0);
        const { health } = await harness.readCredential();
        // Without an exchange the account stays healthy, so nothing is stored for it.
        if (noExchange) expect(health).toBeUndefined();
        else expect(health).toMatchObject({
          status: scenario === 'refresh_reused' ? 'needs_reauth'
            : scenario === 'refresh_unknown' ? 'refresh_failed_retryable' : 'connected',
          reconnectRequired: scenario === 'refresh_reused',
        });
        if (refreshed) {
          expect((await harness.readCredential()).health).toMatchObject({
            lastRefreshAttemptAt: harness.now, lastRefreshSuccessAt: harness.now,
          });
        } else if (scenario === 'refresh_reused' || scenario === 'refresh_unknown') {
          expect((await harness.readCredential()).health).toMatchObject({
            lastRefreshAttemptAt: harness.now, lastRefreshFailureAt: harness.now,
            providerHttpStatus: 401,
            providerErrorCode: scenario === 'refresh_reused' ? 'refresh_token_reused' : 'openai_codex_oauth_rejected',
          });
        }
        if (scenario !== 'resource_forbidden') {
          expect(debug).toHaveBeenCalledWith('[ConnectedServiceRefreshCoordinator] refresh lease', {
            account: harness.account, credentialRevision: harness.firstRevision, configurationRevision: null,
            machineId: 'machine-1', ownerId: 'machine-1:runtime-1', acquired: scenario !== 'lease_contended',
            leaseOwnerId: scenario === 'lease_contended' ? 'other-refresh-owner' : 'machine-1:runtime-1',
            leaseCredentialRevision: harness.firstRevision,
          });
        }
        if (scenario === 'refresh_reused') {
          expect(debug).toHaveBeenCalledWith('[ConnectedServiceRefreshCoordinator] credential health write', expect.objectContaining({
            account: harness.account, credentialRevision: harness.firstRevision, configurationRevision: null,
            afterStatus: 'needs_reauth',
          }));
        }
      } finally {
        await quotas.disposeInBandQuotaPersistence();
      }
    }, 30_000);

  it.each([
    ['an unclassified reconnect', 'unknown'],
    ['a provider grant rejection', 'invalid_grant'],
  ] as const)('keeps needs_reauth after %s across a scheduled status read, which checks local facts only', async (_case, statusReason) => {
    const harness = await createBuiltInQualifiedRefreshHarness();
    createdRegistries.push(harness);
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('A status read makes no provider request'); }));
    const profile: QualifiedConnectedAccountProfileV4 = {
      ref: harness.account, status: 'needs_reauth', statusReason, authenticationModeId: 'oauth', revisionSemantics: 'revisioned',
      credentialRevision: harness.firstRevision, configurationRevision: null, configurationReady: true,
      kind: 'oauth', expiresAt: null, displayName: 'work', scopes: [],
    };
    const quotas = new ConnectedServiceQuotasCoordinator({
      api: harness.api,
      credentials: harness.credentials, now: () => harness.now,
      randomBytes: length => new Uint8Array(length),
      qualifiedHealth: harness.coordinator,
      qualifiedConnectedAccountRuntime: {
        resolvePeerClass: () => 'advertised_v4', establishedRuntimeOwner: harness.establishedRuntimeOwner,
        listScheduledAccounts: async () => [profile], readQuota: async () => null,
        writeProviderAccountUsage: async () => ({ success: true }),
      },
    });
    try {
      await quotas.tickOnce();
      const healthWrites = harness.mutateCredentialHealth.mock.calls.map(([input]) => (input.patch as { health?: { status?: string } }).health?.status);
      // A local read cannot prove a rejected grant works again; only a provider check or refresh clears it.
      expect(healthWrites).toEqual([]);
    } finally {
      await quotas.disposeInBandQuotaPersistence();
    }
  }, 30_000);

  it('parks a healthy bound V4 OAuth account without expiry instead of polling its credential', async () => {
    const harness = await createBuiltInQualifiedRefreshHarness();
    createdRegistries.push(harness);
    harness.coordinator.registerSpawnTarget({ pid: 123, agentId: 'codex',
      materializationKey: 'deadline-bound', connectedServicesBindingsRaw: { v: 1,
        bindingsByServiceId: { 'openai-codex': { source: 'connected', profileId: 'work' } } } });
    expect(await harness.coordinator.tickOnce()).toEqual({ nextAutomaticRunAfterMs: null });
    const initialReads = harness.readCredential.mock.calls.length;
    expect(initialReads).toBeGreaterThan(0);
    expect(await harness.coordinator.tickOnce()).toEqual({ nextAutomaticRunAfterMs: null });
    expect(harness.readCredential).toHaveBeenCalledTimes(initialReads);
  });

  it('rejects a failed revision that becomes stale while the qualified status probe awaits', async () => {
    const credentials: Credentials = {
      token: 'happier-token',
      encryption: {
        type: 'legacy',
        secret: new Uint8Array(32).fill(8),
      },
    };
    const legacyRecord = buildConnectedServiceCredentialRecord({
      now,
      serviceId: 'openai-codex',
      profileId: 'work',
      kind: 'oauth',
      expiresAt: now + 1,
      oauth: {
        accessToken: 'access-old',
        refreshToken: 'refresh-old',
        idToken: null,
        providerAccountId: 'work',
        providerEmail: null,
        scope: null,
        tokenType: 'Bearer',
      },
    });
    const qualifiedContent = sealQualifiedConnectedAccountContentEnvelope({
      kind: 'credential',
      accountMode: 'plain',
      payload: {
        v: 1,
        values: {
          accessToken: 'access-newer',
          refreshToken: 'refresh-newer',
          providerAccountId: 'work',
        },
      },
      randomBytes: (length) => new Uint8Array(length),
    });
    let authoritativeRevision = firstRevision;
    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
      getConnectedServiceCredentialPlain: vi.fn(async () => ({
        content: { t: 'plain' as const, v: legacyRecord },
        revisionSemantics: 'revisioned' as const,
        credentialRevision: authoritativeRevision,
      })),
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
    } as unknown as ApiClient;
    const invokeWithReceipt = vi.fn(async () => {
      authoritativeRevision = secondRevision;
      return {
        result: {
          status: 'connected' as const,
          displayName: 'work',
          scopes: [],
        },
        basis: {
          credentialRevision: secondRevision,
          credentialConfigurationRevision: null,
          runtimeConfigurationRevision: 'runtime-2',
          generation: 'generation-2',
          immutableGenerationId: 'immutable-2',
          isCurrent: () => true,
          prepareCredentialReplacement: vi.fn(),
        },
      };
    });
    // The system-boundary fake is narrowed through unknown because the real owner method is
    // operation-indexed; only the status operation is reachable in this stale-revision case.
    const establishedRuntimeOwner = {
      invokeWithReceipt,
    } as unknown as QualifiedConnectedAccountRefreshRuntime['establishedRuntimeOwner'];
    const readCredential = vi.fn(async () => (
      QualifiedConnectedAccountCredentialSnapshotV4Schema.parse({
        ref: account,
        authenticationModeId: 'device',
        revisionSemantics: 'revisioned',
        credentialRevision: authoritativeRevision,
        configurationRevision: null,
        content: qualifiedContent,
        metadata: {
          providerIdentity: { accountId: 'work' },
          displayName: 'work',
          scopes: [],
        },
      })
    ));
    const mutateCredentialHealth = vi.fn(async () => ({
      credentialRevision: authoritativeRevision,
      configurationRevision: null,
    }));
    const acquireRefreshLease = vi.fn(async () => {
      throw new Error('stale revision must not acquire a refresh lease');
    });
    const mutateCredential = vi.fn(async () => {
      throw new Error('stale revision must not mutate a credential');
    });
    const coordinator = new ConnectedServiceRefreshCoordinator({
      api,
      credentials,
      machineIdProvider: () => 'machine-1',
      ownerIdProvider: () => 'machine-1:runtime-1',
      activeServerDir: '/tmp/happier-active',
      baseDir: '/tmp/happier-base',
      refreshWindowMs: 60_000,
      refreshLeaseMs: 30_000,
      now: () => now,
      qualifiedConnectedAccountRuntime: {
        resolvePeerClass: () => 'advertised_v4',
        establishedRuntimeOwner,
        readCredential,
        acquireRefreshLease,
        mutateCredential,
        mutateCredentialHealth,
      },
    });

    await expect(coordinator.refreshConnectedServiceCredentialForQuota({
      serviceId: 'openai-codex',
      profileId: 'work',
      force: true,
      expectedCredentialRevision: firstRevision,
    })).rejects.toThrow('connected_service_credential_revision_mismatch');

    expect(mutateCredentialHealth).not.toHaveBeenCalled();
    expect(acquireRefreshLease).not.toHaveBeenCalled();
    expect(mutateCredential).not.toHaveBeenCalled();
  });

  it.each([
    ['happier.agent.codex', 'openai-codex', 'quota', 200],
    ['happier.agent.codex', 'openai-codex', 'scheduled_metadata_retry', 503],
    ['happier.agent.codex', 'openai-codex', 'scheduled_bound_metadata_retry', 503],
    ['happier.agent.codex', 'openai-codex', 'scheduled_lease_failure', 200],
    ['happier.agent.codex', 'openai-codex', 'scheduled_bound_lease_failure', 200],
    ['happier.agent.codex', 'openai-codex', 'scheduled_credential_read_failure', 200],
    ['happier.agent.codex', 'openai-codex', 'scheduled_revoked_lease_failure', 200],
    ['happier.agent.claude', 'claude-subscription', 'scheduled', 200],
    ['happier.agent.claude', 'claude-subscription', 'scheduled_deadline', 200],
    ['happier.agent.codex', 'openai-codex', 'scheduled_deadline', 200],
    ['happier.agent.claude', 'claude-subscription', 'enrich_known_private', 200],
    ['happier.agent.claude', 'claude-subscription', 'enrich_unknown_public', 200],
    ['happier.agent.claude', 'claude-subscription', 'scheduled', 400],
    ['happier.agent.codex', 'openai-codex', 'scheduled', 400],
    ['happier.agent.claude', 'claude-subscription', 'overlap_quota', 200],
    ['happier.agent.claude', 'claude-subscription', 'overlap_request_auth', 200],
    ['happier.agent.claude', 'claude-subscription', 'overlap_spawn', 200],
    ['happier.agent.claude', 'claude-subscription', 'overlap_configuration', 200],
    ['happier.agent.claude', 'claude-subscription', 'spawn_null_expiry', 200],
    ['happier.agent.claude', 'claude-subscription', 'spawn_null_expiry', 400],
    ['happier.agent.claude', 'claude-subscription', 'spawn_null_expiry', 503],
    ['happier.agent.claude', 'claude-subscription', 'spawn_window_retryable', 200],
    ['happier.agent.claude', 'claude-subscription', 'spawn_health_write_failure', 200],
    ['happier.agent.claude', 'claude-subscription', 'spawn_health_write_failure', 400],
    ['happier.agent.claude', 'claude-subscription', 'scheduled_rejected_retry', 400],
    ['happier.agent.claude', 'claude-subscription', 'scheduled_rejected_health_write_retry', 400],
    ['happier.agent.claude', 'claude-subscription', 'quota_rejected_retry', 400],
    ['happier.agent.codex', 'openai-codex', 'revoked_refresh', 200],
    ['happier.agent.codex', 'openai-codex', 'coordinator_read_revoked', 200],
    ['happier.agent.codex', 'openai-codex', 'owner_read_revoked', 200],
    ['happier.agent.codex', 'openai-codex', 'owner_invoke_revoked', 200],
  ] as const)('settles expired %s / %s via %s after provider HTTP %i', async (pluginId, serviceId, entryPoint, providerStatus) => {
    const service = Object.freeze({ pluginId, localId: serviceId });
    const account = Object.freeze({ service, accountId: 'work' });
    const contextEnrichment = entryPoint === 'enrich_known_private' || entryPoint === 'enrich_unknown_public';
    const overlapping = entryPoint.startsWith('overlap_');
    let releaseProvider!: () => void;
    const providerGate = new Promise<void>((resolve) => { releaseProvider = resolve; });
    let providerEntered!: () => void;
    const providerStarted = new Promise<void>((resolve) => { providerEntered = resolve; });
    let foregroundCredentialRead!: () => void;
    const foregroundRead = new Promise<void>((resolve) => { foregroundCredentialRead = resolve; });
    let foregroundStarted = false;
    let clock = now;
    const deadlineScenario = entryPoint === 'scheduled_deadline';
    const codexDeadline = deadlineScenario && serviceId === 'openai-codex';
    const deadlineLifetimeMs = codexDeadline ? 900_000 : 360_000;
    const accessJwt = (expiresAt: number) => `${Buffer.from('{}').toString('base64url')}.${Buffer.from(JSON.stringify({ exp: expiresAt / 1000 })).toString('base64url')}.signature`;
    if (deadlineScenario) vi.spyOn(Date, 'now').mockImplementation(() => clock);
    let profileStatus: QualifiedConnectedAccountProfileV4['status'] = entryPoint.endsWith('metadata_retry')
      || entryPoint.startsWith('scheduled_') && entryPoint.endsWith('_failure')
      || deadlineScenario ? 'connected' : 'refresh_failed_retryable';
    let accountRuntimeCurrent = true;
    const effectAdmissions: boolean[] = [];
    const tokenExchangeRequests = () => vi.mocked(fetch).mock.calls.filter(([request, init]) => {
      const url = request instanceof Request ? request.url : String(request);
      const method = init?.method ?? (request instanceof Request ? request.method : 'GET');
      return method === 'POST' && new URL(url).pathname.endsWith('/oauth/token');
    });
    vi.stubGlobal('fetch', vi.fn(async () => {
      if (contextEnrichment) {
        return new Response(JSON.stringify({ account: { uuid: 'work' }, organization: { uuid: 'organization-known' } }), {
          status: 200, headers: { 'content-type': 'application/json' },
        });
      }
      providerEntered();
      if (overlapping) await providerGate;
      if (entryPoint === 'revoked_refresh') accountRuntimeCurrent = false;
      return new Response(JSON.stringify(providerStatus === 400 ? {
        error: 'invalid_grant', error_description: 'private-provider-detail',
        access_token: 'private-response-access', refresh_token: 'private-response-refresh',
      } : {
        access_token: codexDeadline ? accessJwt(clock + 3_600_000) : 'access-new',
        refresh_token: 'refresh-new',
        id_token: 'id-new',
        ...(codexDeadline ? {} : { expires_in: 3600 }),
        account: { uuid: 'work' },
      }), {
        status: providerStatus,
        headers: { 'content-type': 'application/json' },
      });
    }));
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-qualified-refresh-coordinator-'));
    createdDirectories.push(happyHomeDir);
    const admitted = await createAdmittedPluginRuntimeFixture({
      happyHomeDir,
      runtimeOptions: {
        pluginIds: [service.pluginId],
      },
    });
    const registry = admitted.registry;
    createdRegistries.push(admitted);
    const credentials: Credentials = {
      token: 'happier-token',
      encryption: {
        type: 'legacy',
        secret: new Uint8Array(32).fill(8),
      },
    };
    let qualifiedRevision = firstRevision;
    let qualifiedContent = sealQualifiedConnectedAccountContentEnvelope({
      kind: 'credential',
      accountMode: 'plain',
      payload: {
        v: 1,
        values: {
          accessToken: codexDeadline ? accessJwt(now + deadlineLifetimeMs) : 'access-old',
          refreshToken: 'refresh-old',
          idToken: 'id-old',
          providerAccountId: 'work',
          ...(codexDeadline ? {} : { expiresAtMs: contextEnrichment ? '4102444800000' : String(deadlineScenario ? now + deadlineLifetimeMs : entryPoint === 'spawn_window_retryable' ? now + 1 : now - 1) }),
          ...(contextEnrichment ? { organizationUuid: 'organization-known' } : {}),
        },
      },
      randomBytes: (length) => new Uint8Array(length),
    });
    let legacyRecord = buildConnectedServiceCredentialRecord({
      now,
      serviceId,
      profileId: 'work',
      kind: 'oauth',
      expiresAt: deadlineScenario ? now + 360_000 : entryPoint === 'spawn_window_retryable' ? now + 1 : now - 1,
      oauth: {
        accessToken: 'access-old',
        refreshToken: 'refresh-old',
        idToken: 'id-old',
        providerAccountId: 'work',
        providerEmail: null,
        scope: null,
        tokenType: 'Bearer',
      },
    });
    let qualifiedMetadata: QualifiedConnectedAccountCredentialSnapshotV4['metadata'] = {
      providerIdentity: entryPoint === 'enrich_unknown_public'
        ? { accountId: null, organizationId: null, email: null } : { accountId: 'work' },
      displayName: 'work', scopes: ['openid'],
    };
    const initialHealth: QualifiedConnectedAccountCredentialSnapshotV4['health'] = contextEnrichment
      ? { v: 1, status: 'refresh_failed_retryable', reconnectRequired: false,
          providerErrorCode: 'network_error', lastRefreshFailureAt: now - 1 }
      : undefined;
    let qualifiedHealth = initialHealth;
    const readCredential = vi.fn(async () => {
      if (entryPoint === 'owner_read_revoked' || entryPoint === 'owner_invoke_revoked'
        || entryPoint === 'coordinator_read_revoked') accountRuntimeCurrent = false;
      return {
        ref: account,
        authenticationModeId: serviceId === 'openai-codex' ? 'device' : 'oauth',
        revisionSemantics: 'revisioned' as const,
        credentialRevision: qualifiedRevision,
        configurationRevision: null,
        content: qualifiedContent,
        metadata: qualifiedMetadata,
        ...(qualifiedHealth ? { health: qualifiedHealth } : {}),
      };
    });
    const establishedRuntimeOwner =
      createQualifiedConnectedAccountEstablishedRuntimeOwner({
        reloadController: admitted.controller,
        credentials,
        ...(entryPoint === 'owner_read_revoked' || entryPoint === 'owner_invoke_revoked'
          ? { isAccountRuntimeCurrent: async () => accountRuntimeCurrent }
          : {}),
        getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
        readCredential,
        readConfiguration: vi.fn(async () => null),
        configuration: {
          read: vi.fn(async () => null),
          secrets: {
            admit: vi.fn(async () => undefined),
            has: vi.fn(async () => false),
            read: vi.fn(async () => null),
          },
        },
      });
    const api = {
      getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
      getConnectedServiceCredentialPlain: vi.fn(async () => ({
        content: { t: 'plain' as const, v: legacyRecord },
        revisionSemantics: 'revisioned' as const,
        credentialRevision: qualifiedRevision,
      })),
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
      updateConnectedServiceCredentialHealth: vi.fn(async () => undefined),
    } as unknown as ApiClient;
    const acquireRefreshLease = vi.fn(async () => {
      if (entryPoint === 'scheduled_revoked_lease_failure') accountRuntimeCurrent = false;
      if (entryPoint.endsWith('lease_failure')) throw new Error('refresh_lease_transport_unavailable');
      effectAdmissions.push(accountRuntimeCurrent);
      return {
        acquired: true,
        leaseUntil: now + 60_000,
        ownerId: 'machine-1:runtime-1',
        credentialRevision: qualifiedRevision,
      };
    });
    const mutateCredentialHealth = vi.fn(async (_input: Readonly<{
      token: string;
      patch: unknown;
    }>) => {
      if (entryPoint === 'spawn_health_write_failure') throw new Error('database_transaction_conflict_exhausted');
      effectAdmissions.push(accountRuntimeCurrent);
      const patch = _input.patch;
      if (patch && typeof patch === 'object' && 'health' in patch) {
        const health = patch.health;
        qualifiedHealth = QualifiedConnectedAccountCredentialHealthPatchV4Schema.parse(patch).health;
        if (health && typeof health === 'object' && 'status' in health
          && (health.status === 'connected' || health.status === 'needs_reauth' || health.status === 'refresh_failed_retryable')) {
          profileStatus = health.status;
        }
      }
      if (entryPoint === 'scheduled_rejected_health_write_retry' && mutateCredentialHealth.mock.calls.length === 1) {
        throw new Error('response lost after server accepted health write');
      }
      return {
        success: true as const,
        credentialRevision: qualifiedRevision,
        configurationRevision: null,
      };
    });
    const mutateCredential = vi.fn(async (input: Readonly<{
      token: string;
      mutation: unknown;
    }>) => {
      effectAdmissions.push(accountRuntimeCurrent);
      const mutation =
        QualifiedConnectedAccountCredentialMutationV4Schema.parse(
          input.mutation,
        );
      const plaintext = openQualifiedConnectedAccountContentEnvelope({
        kind: 'credential',
        accountMode: 'plain',
        envelope: mutation.content,
      });
      const opened =
        parseQualifiedConnectedAccountCredentialPlaintextV1({
          ref: mutation.ref,
          authenticationModeId: mutation.authenticationModeId,
          plaintext,
          metadata: mutation.metadata,
        });
      qualifiedContent = mutation.content;
      qualifiedMetadata = mutation.metadata;
      qualifiedRevision = secondRevision;
      // Credential CAS preserves committed health; its separate settlement
      // decides whether a refresh recovered, as the server repository does.
      legacyRecord = buildConnectedServiceCredentialRecord({
        now,
        serviceId,
        profileId: 'work',
        kind: 'oauth',
        expiresAt: Number(opened.values.expiresAtMs),
        oauth: {
          accessToken: opened.values.accessToken!,
          refreshToken: opened.values.refreshToken!,
          idToken: opened.values.idToken!,
          providerAccountId: opened.values.providerAccountId!,
          providerEmail: null,
          scope: null,
          tokenType: 'Bearer',
        },
      });
      return {
        success: true as const,
        credentialRevision: secondRevision,
        configurationRevision: null,
      };
    });
    const requestedInventoryServices: unknown[] = [];
    const reauthEvents: unknown[] = [];
    const attentionEvents: unknown[] = [];
    const coordinator = new ConnectedServiceRefreshCoordinator({
      api,
      credentials,
      machineIdProvider: () => 'machine-1',
      ownerIdProvider: () => 'machine-1:runtime-1',
      activeServerDir: join(happyHomeDir, 'active'),
      baseDir: join(happyHomeDir, 'materialized'),
      refreshWindowMs: codexDeadline ? 600_000 : 60_000,
      refreshLeaseMs: 30_000,
      now: () => clock,
      isAccountRuntimeCurrent: async () => accountRuntimeCurrent,
      qualifiedConnectedAccountRuntime: {
        resolvePeerClass: () => 'advertised_v4',
        establishedRuntimeOwner,
        readCredential: async () => {
          if (entryPoint.endsWith('credential_read_failure')) throw new Error('credential_transport_unavailable');
          const snapshot = await readCredential();
          if (foregroundStarted) foregroundCredentialRead();
          return snapshot;
        },
        listScheduledAccounts: async (service): Promise<readonly QualifiedConnectedAccountProfileV4[]> => {
          requestedInventoryServices.push(service);
          return [{
          ref: account,
          status: profileStatus,
          authenticationModeId: 'oauth',
          revisionSemantics: 'revisioned',
          credentialRevision: qualifiedRevision,
          configurationReady: false,
          configurationRevision: null,
          kind: null,
          expiresAt: null,
          displayName: 'work',
          scopes: ['openid'],
        }]; },
        acquireRefreshLease,
        mutateCredential,
        mutateCredentialHealth,
        onReauthRequired: async (event: unknown) => { reauthEvents.push(event); },
        onCredentialHealthChanged: (event: unknown) => { attentionEvents.push(event); },
      },
    });

    if (deadlineScenario) {
      expect(await coordinator.tickOnce()).toEqual({ nextAutomaticRunAfterMs: 300_000 });
      expect(tokenExchangeRequests()).toHaveLength(0);
      clock += 300_000;
      expect(await coordinator.tickOnce()).toEqual({ nextAutomaticRunAfterMs: codexDeadline ? 3_000_000 : 3_540_000 });
      expect(tokenExchangeRequests()).toHaveLength(1);
      expect(qualifiedRevision).toBe(secondRevision);
      return;
    }
    if (entryPoint.startsWith('scheduled_') && entryPoint.endsWith('_failure')) {
      if (entryPoint.startsWith('scheduled_bound_')) coordinator.registerSpawnTarget({
        pid: 123, agentId: 'codex', materializationKey: 'interrupted-refresh',
        connectedServicesBindingsRaw: { v: 1, bindingsByServiceId: {
          'openai-codex': { source: 'connected', profileId: 'work' },
        } },
      });
      // The real plugin observed expiry, but the Home transport fails before
      // any provider exchange. That observation must still reach the row.
      await coordinator.tickOnce().catch(() => undefined);
      expect(tokenExchangeRequests()).toHaveLength(0);
      if (entryPoint === 'scheduled_revoked_lease_failure') {
        expect(mutateCredentialHealth).not.toHaveBeenCalled();
        expect(effectAdmissions).not.toContain(false);
        return;
      }
      expect(mutateCredentialHealth).toHaveBeenCalledOnce();
      expect(profileStatus).toBe('refresh_failed_retryable');
      return;
    }

    if (entryPoint.endsWith('metadata_retry')) {
      const bound = entryPoint === 'scheduled_bound_metadata_retry';
      if (bound) coordinator.registerSpawnTarget({
        pid: 123, agentId: 'codex', materializationKey: 'metadata-retry',
        connectedServicesBindingsRaw: { v: 1, bindingsByServiceId: {
          'openai-codex': { source: 'connected', profileId: 'work' },
        } },
      });
      // Bound and unbound Accounts share the qualified health settlement and
      // recovery deadline; an observed provider failure is settled health.
      const failedRefresh = async () => {
        expect(await coordinator.tickOnce()).toEqual({ nextAutomaticRunAfterMs: 30_000 });
      };
      await failedRefresh();
      expect(profileStatus).toBe('refresh_failed_retryable');
      expect(qualifiedHealth).toMatchObject({
        lastRefreshAttemptAt: clock,
        lastRefreshFailureAt: clock,
        providerHttpStatus: providerStatus,
      });
      expect(tokenExchangeRequests()).toHaveLength(1);
      expect(mutateCredentialHealth).toHaveBeenCalledOnce();
      clock += 1;
      // The failed refresh's own health write changes listing metadata, not
      // credential authority, and cannot shorten the existing recovery delay.
      expect(await coordinator.tickOnce()).toEqual({ nextAutomaticRunAfterMs: 29_999 });
      expect(tokenExchangeRequests()).toHaveLength(1);
      profileStatus = 'connected';
      expect(await coordinator.tickOnce()).toEqual({ nextAutomaticRunAfterMs: 29_999 });
      expect(tokenExchangeRequests()).toHaveLength(1);
      clock += 29_999;
      await failedRefresh();
      expect(tokenExchangeRequests()).toHaveLength(2);
      expect(mutateCredentialHealth).toHaveBeenCalledTimes(2);
      // Reconnection replaces the admitted credential rather than inheriting
      // the old credential's health failure suppression.
      qualifiedRevision = secondRevision;
      profileStatus = 'connected';
      qualifiedHealth = undefined;
      await failedRefresh();
      expect(tokenExchangeRequests()).toHaveLength(3);
      return;
    }

    if (contextEnrichment) {
      const before = parseQualifiedConnectedAccountCredentialPlaintextV1({
        ref: account, authenticationModeId: 'oauth', metadata: qualifiedMetadata,
        plaintext: openQualifiedConnectedAccountContentEnvelope({ kind: 'credential', accountMode: 'plain', envelope: qualifiedContent }),
      });
      expect(qualifiedMetadata.providerIdentity).toEqual(entryPoint === 'enrich_unknown_public'
        ? { accountId: null, organizationId: null, email: null } : { accountId: 'work' });
      await expect(coordinator.enrichQualifiedConnectedAccountCredentialContext({
        account, expectedCredentialRevision: firstRevision,
      })).resolves.toEqual({ status: 'enriched', credentialRevision: secondRevision });
      const current = await readCredential();
      const after = parseQualifiedConnectedAccountCredentialPlaintextV1({
        ref: account, authenticationModeId: 'oauth', metadata: current.metadata,
        plaintext: openQualifiedConnectedAccountContentEnvelope({ kind: 'credential', accountMode: 'plain', envelope: current.content }),
      });
      expect(after.values).toEqual(before.values);
      expect(current.health).toEqual(initialHealth);
      expect(current.metadata.providerIdentity).toEqual({ accountId: 'work', organizationId: 'organization-known' });
      expect(mutateCredential).toHaveBeenCalledOnce();
      expect(acquireRefreshLease).toHaveBeenCalledOnce();
      expect(tokenExchangeRequests()).toHaveLength(0);
      expect(vi.mocked(fetch).mock.calls.map(([, init]) => init?.method)).toEqual(['GET']);
      expect(mutateCredentialHealth).not.toHaveBeenCalled();
      expect(profileStatus).toBe('refresh_failed_retryable');
      return;
    }

    if (entryPoint === 'scheduled_rejected_health_write_retry') {
      const firstAttemptAt = clock;
      await expect(coordinator.tickOnce()).rejects.toThrow('Connected services refresh tick failed');
      expect(profileStatus).toBe('needs_reauth');
      expect(reauthEvents).toHaveLength(0);
      const schedule = await coordinator.tickOnce();
      expect(tokenExchangeRequests()).toHaveLength(1);
      expect(schedule.nextAutomaticRunAfterMs).toBeGreaterThan(0);

      clock += schedule.nextAutomaticRunAfterMs!;
      await coordinator.tickOnce();
      expect(tokenExchangeRequests()).toHaveLength(1);
      expect(mutateCredentialHealth).toHaveBeenLastCalledWith(expect.objectContaining({
        patch: expect.objectContaining({ expectedCredentialRevision: firstRevision,
          health: expect.objectContaining({ status: 'needs_reauth', lastRefreshFailureAt: firstAttemptAt }) }),
      }));
      expect(reauthEvents).toEqual([{ account, credentialRevision: firstRevision }]);
      expect(attentionEvents).toEqual([{ kind: 'credential_health', account,
        status: 'needs_reauth', reason: 'invalid_grant', occurredAt: firstAttemptAt }]);
      return;
    }

    if (entryPoint === 'scheduled_rejected_retry' || entryPoint === 'quota_rejected_retry') {
      await coordinator.tickOnce();
      expect(profileStatus).toBe('needs_reauth');
      expect(reauthEvents).toEqual([{ account, credentialRevision: firstRevision }]);
      expect(attentionEvents).toEqual([{ kind: 'credential_health', account,
        status: 'needs_reauth', reason: 'invalid_grant', occurredAt: clock }]);
      expect(tokenExchangeRequests()).toHaveLength(1);
      clock += 60_001;
      if (entryPoint === 'scheduled_rejected_retry') {
        expect(await coordinator.tickOnce()).toEqual({ nextAutomaticRunAfterMs: null });
      } else {
        await expect(coordinator.refreshConnectedServiceCredentialForQuota({
          serviceId, profileId: 'work', force: true,
        })).resolves.toBeNull();
      }
      expect(tokenExchangeRequests()).toHaveLength(1);
      expect(profileStatus).toBe('needs_reauth');
      expect(reauthEvents).toHaveLength(1);
      expect(attentionEvents).toHaveLength(1);
      expect(JSON.stringify(attentionEvents)).not.toMatch(/access-old|refresh-old|id-old|providerErrorCode/);
      // A new admitted credential clears the persisted latch; no daemon-local
      // reconnect flag may prevent refreshing that replacement revision.
      qualifiedRevision = secondRevision;
      profileStatus = 'connected';
      qualifiedHealth = undefined;
      clock += 60_001;
      await coordinator.tickOnce();
      expect(tokenExchangeRequests()).toHaveLength(2);
      return;
    }
    if (entryPoint === 'spawn_null_expiry' || entryPoint === 'spawn_health_write_failure' || entryPoint === 'spawn_window_retryable') {
      await expect(coordinator.refreshQualifiedConnectedAccountCredentialForSpawnPreflight({
        profile: {
          ref: account, status: 'refresh_failed_retryable', authenticationModeId: 'oauth',
          revisionSemantics: 'revisioned', credentialRevision: firstRevision,
          configurationReady: false, configurationRevision: null,
          kind: null, expiresAt: entryPoint === 'spawn_window_retryable' ? now + 1 : null, displayName: 'work', scopes: ['openid'],
        },
      })).resolves.toMatchObject({ status: providerStatus === 400 ? 'reconnect_required'
        : providerStatus === 503 ? 'refresh_failed' : 'ready',
        ...(providerStatus === 200 ? { profile: { ref: account, credentialRevision: secondRevision } } : {}),
      });
      expect(requestedInventoryServices).toHaveLength(0);
      expect(readCredential).toHaveBeenCalled();
      expect(tokenExchangeRequests()).toHaveLength(1);
      if (providerStatus === 200) {
        expect(qualifiedRevision).toBe(secondRevision);
        if (entryPoint === 'spawn_null_expiry') {
          expect(profileStatus).toBe('connected');
          expect(mutateCredentialHealth.mock.calls.at(-1)?.[0].patch).toMatchObject({
            expectedCredentialRevision: secondRevision,
            health: { status: 'connected', reconnectRequired: false },
          });
        }
      } else if (entryPoint !== 'spawn_health_write_failure') {
        expect(mutateCredential).not.toHaveBeenCalled();
        expect(mutateCredentialHealth.mock.calls.at(-1)?.[0].patch).toMatchObject({
          health: { status: providerStatus === 400 ? 'needs_reauth' : 'refresh_failed_retryable',
            reconnectRequired: providerStatus === 400 },
        });
      }
      return;
    }
    if (overlapping) {
      const statusReceipt = await establishedRuntimeOwner.invokeWithReceipt({ account, operation: { kind: 'status' } });
      const scheduled = coordinator.tickOnce();
      await providerStarted;
      foregroundStarted = true;
      const foreground = entryPoint === 'overlap_quota'
        ? coordinator.refreshConnectedServiceCredentialForQuota({ serviceId, profileId: 'work', force: true })
        : entryPoint === 'overlap_configuration'
        ? coordinator.applyQualifiedConnectedAccountConfigurationConsequence({
            account, authenticationModeId: 'oauth', configurationScope: 'service', behavior: 'refresh',
            runtimeConfigurationRevision: statusReceipt.basis.runtimeConfigurationRevision,
          })
        : entryPoint === 'overlap_spawn'
        ? coordinator.refreshQualifiedConnectedAccountCredentialForSpawnPreflight({
            profile: { ref: account, status: 'connected', authenticationModeId: 'oauth',
              revisionSemantics: 'revisioned', credentialRevision: firstRevision,
              configurationReady: false, configurationRevision: null,
              kind: 'oauth', expiresAt: now - 1, displayName: 'work', scopes: ['openid'] },
          })
        : coordinator.refreshQualifiedConnectedAccountCredentialForRequestAuth({
            account, expectedCredentialRevision: firstRevision,
          });
      await foregroundRead;
      // All internal awaits below this HTTP read are already resolved; the
      // provider boundary is the only pending operation. Let both paths enter it.
      await new Promise<void>((resolve) => setImmediate(resolve));
      releaseProvider();
      await expect(scheduled).resolves.toBeDefined();
      if (entryPoint === 'overlap_quota') {
        await expect(foreground).resolves.toMatchObject({ kind: 'oauth', oauth: { accessToken: 'access-new' } });
      } else if (entryPoint === 'overlap_configuration') {
        await expect(foreground).resolves.toBeUndefined();
      } else if (entryPoint === 'overlap_spawn') {
        await expect(foreground).resolves.toMatchObject({ status: 'ready', profile: { ref: account, credentialRevision: secondRevision } });
      } else {
        await expect(foreground).resolves.toBe(true);
      }
      expect(tokenExchangeRequests()).toHaveLength(1);
      expect(mutateCredential).toHaveBeenCalledOnce();
      expect(qualifiedRevision).toBe(secondRevision);
      return;
    }

    if (entryPoint === 'owner_read_revoked') {
      // Revocation during an admitted finite read does not discard its result.
      await expect(establishedRuntimeOwner.readCredentialRevision({ account }))
        .resolves.toBe(firstRevision);
      expect(qualifiedRevision).toBe(firstRevision);
      const admittedReads = readCredential.mock.calls.length;
      await expect(establishedRuntimeOwner.readCredentialRevision({ account }))
        .rejects.toThrow('connected_account_runtime_not_current');
      expect(readCredential).toHaveBeenCalledTimes(admittedReads);
      return;
    }
    if (entryPoint === 'owner_invoke_revoked') {
      await expect(establishedRuntimeOwner.invokeWithReceipt({ account, operation: { kind: 'status' } }))
        .resolves.toMatchObject({ result: { status: 'expired' } });
      const admittedReads = readCredential.mock.calls.length;
      await expect(establishedRuntimeOwner.invokeWithReceipt({ account, operation: { kind: 'status' } }))
        .rejects.toThrow('connected_account_runtime_not_current');
      expect(readCredential).toHaveBeenCalledTimes(admittedReads);
      expect(fetch).not.toHaveBeenCalled();
      return;
    }
    if (entryPoint === 'revoked_refresh' || entryPoint === 'coordinator_read_revoked') {
      await coordinator.refreshConnectedServiceCredentialForQuota({
        serviceId,
        profileId: 'work',
        force: true,
      }).catch(() => null);
      expect(accountRuntimeCurrent).toBe(false);
      expect(qualifiedRevision).toBe(firstRevision);
      expect(legacyRecord.oauth).toMatchObject({
        accessToken: 'access-old', refreshToken: 'refresh-old',
      });
      expect(mutateCredential).not.toHaveBeenCalled();
      expect(effectAdmissions).not.toContain(false);
      return;
    }
    if (entryPoint === 'scheduled') {
      try {
        await coordinator.tickOnce();
      } catch (error) {
        // Keep the real activation refusal visible when the aggregate refresh
        // error would otherwise hide the unavailable installed contribution.
        throw new Error(JSON.stringify(registry.pluginDiagnosticsByPluginId[service.pluginId] ?? []), { cause: error });
      }
      if (providerStatus === 400) {
        expect(legacyRecord.oauth).toMatchObject({ accessToken: 'access-old', refreshToken: 'refresh-old' });
        expect(mutateCredential).not.toHaveBeenCalled();
        expect(mutateCredentialHealth.mock.calls.at(-1)?.[0].patch).toMatchObject({
          health: { status: 'needs_reauth', reconnectRequired: true,
            lastRefreshFailureKind: 'invalid_grant',
            providerErrorCode: 'invalid_grant' },
        });
        expect(JSON.stringify(mutateCredentialHealth.mock.calls)).not.toMatch(/private-provider-detail|private-response-access|private-response-refresh/);
        return;
      }
      expect(legacyRecord.oauth).toMatchObject({ accessToken: 'access-new', refreshToken: 'refresh-new' });
    } else {
      await expect(coordinator.refreshConnectedServiceCredentialForQuota({
        serviceId,
        profileId: 'work',
        force: true,
      })).resolves.toMatchObject({
        kind: 'oauth',
        oauth: {
          accessToken: 'access-new',
          refreshToken: 'refresh-new',
          idToken: 'id-new',
        },
      });
    }

    expect(mutateCredentialHealth).toHaveBeenCalledOnce();
    expect(mutateCredentialHealth.mock.calls[0]?.[0].patch).toMatchObject({
      health: { status: 'connected', reconnectRequired: false },
    });
    expect(acquireRefreshLease).toHaveBeenCalled();
    expect(mutateCredential).toHaveBeenCalledOnce();
    expect(mutateCredential.mock.calls[0]![0]).toMatchObject({
      token: 'happier-token',
      mutation: {
        ref: account,
        expectedCredentialRevision: firstRevision,
        expectedConfigurationRevision: null,
        refreshLeaseOwnerId: 'machine-1:runtime-1',
      },
    });
  });

  it('schedules a novel qualified service through the real coordinator and current plugin runtime without a legacy enum id', async () => {
    const happyHomeDir = await mkdtemp(
      join(tmpdir(), 'happier-novel-qualified-refresh-home-'),
    );
    const pluginRoot = await mkdtemp(
      join(tmpdir(), 'happier-novel-qualified-refresh-plugin-'),
    );
    createdDirectories.push(happyHomeDir, pluginRoot);
    await mkdir(join(pluginRoot, '.happier-plugin'), { recursive: true });
    await writeFile(
      join(pluginRoot, '.happier-plugin', 'plugin.json'),
      JSON.stringify({
        schemaVersion: 2,
        id: 'acme.novel.refresh',
        version: '1.0.0',
        displayName: 'Novel refresh',
        engines: { happier: '^0.3.0' },
        runtime: { apiVersion: 1 },
        entrypoints: { daemon: './daemon.mjs' },
        contributes: {
          connectedAccountDescriptors: [{
            id: 'novel-service',
            title: 'Novel service',
            authentication: {
              defaultModeId: 'manual',
              modes: [{
                id: 'manual',
                kind: 'manual',
                outcomeReconciliation: 'none',
                configuration: {
                  scope: 'service',
                  changeBehavior: 'refresh',
                  fields: [{
                    id: 'endpoint',
                    title: 'Endpoint',
                    schema: { type: 'string', minLength: 1 },
                    required: true,
                  }],
                },
                fields: [{
                  id: 'token',
                  title: 'Token',
                  schema: { type: 'string' },
                  secret: true,
                }],
              }],
            },
          }],
        },
      }),
      'utf8',
    );
    await writeFile(
      join(pluginRoot, 'daemon.mjs'),
      `export function activate(api) {
        api.connectedAccounts.register('novel-service', {
          authentication: {
            modes: {
              manual: {
                kind: 'manual',
                async complete() {
                  return {
                    status: 'connected',
                    accountId: 'novel-account',
                    displayName: 'Novel account',
                    scopes: [],
                  };
                },
              },
            },
          },
          async status(context) {
            if (await context.credentials.get('token') === 'rejected-test-token') return {
              status: 'reconnectRequired', diagnostic: { code: 'novel_rejected', message: 'Reconnect this account.' },
            };
            return { status: 'connected', displayName: 'Novel account', scopes: [] };
          },
          async enrichCredentialContext(context) {
            const token = await context.credentials.get('token');
            if (token === 'context-unknown' || token === 'context-rejected') return {
              status: token === 'context-unknown' ? 'outcomeUnknown' : 'reconnectRequired',
              diagnostic: { code: token === 'context-unknown' ? 'novel_context_unknown' : 'novel_context_rejected',
                message: 'private-provider-message' },
            };
            if (await context.credentials.get('providerContext')) return { status: 'connected' };
            await context.stagedCredentials.set('providerContext', 'organization-1');
            return { status: 'connected', providerIdentity: {
              accountId: 'novel-provider-account', organizationId: 'organization-1',
            } };
          },
          async refresh(context) {
            if (await context.credentials.get('token') === 'refresh-rejected') return {
              status: 'reconnectRequired',
              diagnostic: { code: 'novel_refresh_rejected', message: 'private-provider-message' },
            };
            await context.stagedCredentials.set('token', 'novel-token-refreshed');
            return { status: 'connected', displayName: 'Novel account', scopes: [] };
          },
          async quota() {
            return {
              observedAtMs: 1000000,
              limits: [{
                id: 'requests',
                used: 40,
                remaining: 60,
                resetsAtMs: 1060000,
              }, {
                id: 'optional-diagnostic',
              }],
            };
          },
          async revoke() {
            return { status: 'remoteUnsupported' };
          },
          async materialize() {
            return { kind: 'environment', env: {} };
          },
        });
      }`,
      'utf8',
    );
    await writeCommittedLocalPathPluginFixture({
      happyHomeDir,
      pluginId: 'acme.novel.refresh',
      sourceRootPath: pluginRoot,
      plugin: {
        source: {
          kind: 'path',
          locator: pluginRoot,
          trustPolicy: 'local_trusted',
          installPolicy: 'link',
          resolvedPath: pluginRoot,
          manifestPath: join(
            pluginRoot,
            '.happier-plugin',
            'plugin.json',
          ),
        },
        compatibility: { status: 'unknown', diagnostics: [] },
        install: await createTrustedLocalLinkInstall({
          pluginId: 'acme.novel.refresh',
          sourceRootPath: pluginRoot,
        }),
        state: { enabled: true },
      },
    });
    const registry = await resolveExecutablePluginRuntimeRegistry({
      happyHomeDir,
      resolveDevelopmentSourceAuthority: ({ pluginId, rootPath }) => ({
        kind: 'development', registeredRootId: `qualified-coordinator:${pluginId}`,
        canonicalRoot: rootPath, observedRevision: 1,
      }),
    });
    createdRegistries.push(registry);
    const novelService = Object.freeze({
      pluginId: 'acme.novel.refresh',
      localId: 'novel-service',
    });
    const novelAccount = Object.freeze({
      service: novelService,
      accountId: 'novel-account',
    });
    const credentials: Credentials = {
      token: 'happier-token',
      encryption: {
        type: 'legacy',
        secret: new Uint8Array(32).fill(9),
      },
    };
    let revision = firstRevision;
    let serviceConfiguration: ConnectedAccountConfigurationRecord = {
      revision: 'configuration-1',
      values: { endpoint: 'https://old.example.test' },
      secretRefs: {},
    };
    let content = sealQualifiedConnectedAccountContentEnvelope({
      kind: 'credential',
      accountMode: 'plain',
      payload: { v: 1, values: { token: 'novel-token-old' } },
      randomBytes: (length) => new Uint8Array(length),
    });
    let metadata: QualifiedConnectedAccountCredentialSnapshotV4['metadata'] = {
      displayName: 'Novel account', scopes: [], kind: 'oauth',
    };
    let storedHealth: QualifiedConnectedAccountCredentialSnapshotV4['health'];
    const readCredential = vi.fn(async () => ({
      ref: novelAccount,
      authenticationModeId: 'manual',
      revisionSemantics: 'revisioned' as const,
      credentialRevision: revision,
      configurationRevision: null,
      content,
      metadata,
      ...(storedHealth ? { health: storedHealth } : {}),
    }));
    const establishedRuntimeOwner =
      createQualifiedConnectedAccountEstablishedRuntimeOwner({
        reloadController: {
          async acquireRuntimeRegistry() {
            return {
              registry,
              source: 'active' as const,
              durableRevision: registry.durableRevision ?? -1,
              release: vi.fn(async () => undefined),
            };
          },
          isRuntimeRegistryCurrent(candidate: typeof registry) {
            return candidate === registry;
          },
        },
        credentials,
        getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
        readCredential,
        readConfiguration: vi.fn(async () => null),
        configuration: {
          read: vi.fn(async () => serviceConfiguration),
          secrets: {
            admit: vi.fn(async () => undefined),
            has: vi.fn(async () => false),
            read: vi.fn(async () => null),
          },
        },
      });
    const mutateCredential = vi.fn(async (input: Readonly<{
      token: string;
      mutation: unknown;
    }>) => {
      const mutation = QualifiedConnectedAccountCredentialMutationV4Schema.parse(
        input.mutation,
      );
      content = mutation.content;
      metadata = mutation.metadata;
      revision = revision === firstRevision
        ? secondRevision
        : thirdRevision;
      return {
        success: true as const,
        credentialRevision: revision,
        configurationRevision: null,
      };
    });
    // The first hand-out waits for a busy Session for good; the scheduled check must end without it.
    const onCredentialUpdated = vi.fn(async () => {}).mockImplementationOnce(() => new Promise<void>(() => {}));
    const onReauthRequired = vi.fn(async () => undefined);
    const onCredentialHealthNotification = vi.fn(async () => undefined);
    const acquireRefreshLease = vi.fn(async (input: Readonly<{
      token: string;
      lease: unknown;
    }>) => {
      const lease = QualifiedConnectedAccountRefreshLeaseV4Schema.parse(
        input.lease,
      );
      return {
        acquired: true,
        leaseUntil: now + 60_000,
        ownerId: lease.ownerId,
        credentialRevision: lease.expectedCredentialRevision,
      };
    });
    const mutateCredentialHealth = vi.fn(async () => ({
      success: true as const,
      credentialRevision: revision,
      configurationRevision: null,
    }));
    const coordinator = new ConnectedServiceRefreshCoordinator({
      api: {
        getAccountEncryptionMode: vi.fn(async () => 'plain' as const),
      } as unknown as ApiClient,
      credentials,
      machineIdProvider: () => 'machine-1',
      ownerIdProvider: () => 'machine-1:runtime-1',
      activeServerDir: join(happyHomeDir, 'active'),
      baseDir: join(happyHomeDir, 'materialized'),
      refreshWindowMs: 60_000,
      refreshLeaseMs: 30_000,
      now: () => now,
      onCredentialHealthNotification,
      qualifiedConnectedAccountRuntime: {
        resolvePeerClass: () => 'advertised_v4',
        establishedRuntimeOwner,
        readCredential,
        listScheduledAccounts: vi.fn(async (): Promise<
          readonly QualifiedConnectedAccountProfileV4[]
        > => [{
          ref: novelAccount,
          status: 'connected',
          authenticationModeId: 'manual',
          revisionSemantics: 'revisioned',
          credentialRevision: firstRevision,
          configurationReady: true,
          configurationRevision: null,
          kind: 'oauth',
          expiresAt: now + 1,
          displayName: 'Novel account',
          scopes: [],
        }]),
        acquireRefreshLease,
        mutateCredential,
        mutateCredentialHealth,
        onCredentialUpdated,
        onReauthRequired,
      },
    });

    await expect(coordinator.tickOnce()).resolves.toEqual({ nextAutomaticRunAfterMs: null });

    expect(mutateCredential).toHaveBeenCalledWith(expect.objectContaining({
      mutation: expect.objectContaining({
        ref: novelAccount,
        expectedCredentialRevision: firstRevision,
        expectedConfigurationRevision: null,
        metadata: expect.objectContaining({ kind: 'oauth' }),
      }),
    }));
    expect(onCredentialUpdated).toHaveBeenCalledWith(novelAccount,
      { renewal: { credentialRevision: revision, configurationRevision: null } });

    const persistence: ConnectedAccountDaemonPersistence = {
      profiles: {
        list: vi.fn(async () => [{
          ref: novelAccount,
          status: 'connected' as const,
          authenticationModeId: 'manual',
          revisionSemantics: 'revisioned' as const,
          credentialRevision: revision,
          configurationReady: true,
          configurationRevision: null,
          kind: 'oauth' as const,
          expiresAt: now + 60_000,
          displayName: 'Novel account',
          scopes: [],
        }]),
      },
      configuration: {
        read: vi.fn(async () => serviceConfiguration),
        replaceForControl: vi.fn(async (input) => {
          if (input.expectedRevision !== serviceConfiguration.revision) {
            return {
              status: 'conflict' as const,
              code: 'connected_account_configuration_changed',
            };
          }
          serviceConfiguration = {
            revision: 'configuration-2',
            values: input.values,
            secretRefs: input.currentSecretRefs,
          };
          return {
            status: 'committed' as const,
            record: serviceConfiguration,
          };
        }),
        replace: vi.fn(async (input) => {
          if (input.expectedRevision !== serviceConfiguration.revision) {
            return {
              status: 'conflict' as const,
              code: 'connected_account_configuration_changed',
            };
          }
          serviceConfiguration = {
            revision: 'configuration-2',
            ...input.replacement,
          };
          return {
            status: 'committed' as const,
            record: serviceConfiguration,
          };
        }),
        destroyAttempt: vi.fn(),
        secrets: {
          admit: vi.fn(async () => undefined),
          has: vi.fn(async () => false),
          read: vi.fn(async () => null),
        },
      },
      attempts: {
        accounts: {
          readExact: vi.fn(async () => ({
            account: novelAccount,
            authenticationModeId: 'manual',
            credentialRevision: revision,
            configurationRevision: null,
          })),
        },
        oauth: { create: vi.fn() },
        settlement: { settle: vi.fn() },
      },
    };
    const lease = () => ({
      registry,
      source: 'active' as const,
      release: vi.fn(async () => undefined),
    });
    const reloadController = {
      acquireRuntimeRegistry: vi.fn(async () => lease()),
      tryAcquireRuntimeRegistry: vi.fn(() => lease()),
      isRuntimeRegistryCurrent: vi.fn(
        (candidate: typeof registry) => candidate === registry,
      ),
    } as unknown as PluginReloadController;
    const controlRuntime = createConnectedAccountDaemonRuntime({
      reloadController,
      persistence,
      configurationConsequences: {
        assertAvailable: async () => undefined,
        async apply(input) {
          await coordinator
            .applyQualifiedConnectedAccountConfigurationConsequence(input);
        },
      },
      revocation: {
        token: credentials.token,
        establishedRuntimeOwner,
        resolveV4Support: () => 'advertised',
        resolveRemovalReviewSupport: () => 'absent',
        deleteCredential: vi.fn(async () => ({ success: true as const })),
      },
    });

    await expect(controlRuntime.control({
      operation: 'replaceConfiguration',
      target: {
        kind: 'service',
        service: novelService,
        modeId: 'manual',
      },
      expectedRevision: 'configuration-1',
      values: { endpoint: 'https://new.example.test' },
      secretValues: {},
    })).resolves.toMatchObject({
      status: 'configurationCommitted',
      configuration: {
        revision: 'configuration-2',
        values: { endpoint: 'https://new.example.test' },
      },
    });

    expect(mutateCredential).toHaveBeenCalledTimes(2);
    expect(mutateCredential).toHaveBeenLastCalledWith(expect.objectContaining({
      mutation: expect.objectContaining({
        ref: novelAccount,
        expectedCredentialRevision: secondRevision,
        expectedConfigurationRevision: null,
      }),
    }));
    expect(acquireRefreshLease).toHaveBeenLastCalledWith(expect.objectContaining({
      lease: expect.objectContaining({
        expectedCredentialRevision: secondRevision,
        ownerId: 'machine-1:runtime-1',
      }),
    }));
    expect(onCredentialUpdated).toHaveBeenCalledTimes(2);

    await expect(
      coordinator.applyQualifiedConnectedAccountConfigurationConsequence({
        account: novelAccount,
        authenticationModeId: 'manual',
        configurationScope: 'service',
        behavior: 'reconnect',
        runtimeConfigurationRevision: 'configuration-2',
      }),
    ).resolves.toBeUndefined();
    expect(mutateCredentialHealth).toHaveBeenLastCalledWith({
      token: 'happier-token',
      patch: {
        ref: novelAccount,
        expectedCredentialRevision: thirdRevision,
        expectedConfigurationRevision: null,
        health: {
          v: 1,
          status: 'needs_reauth',
          reconnectRequired: true,
          providerErrorCode:
            'connected_account_configuration_changed',
        },
      },
    });
    expect(onCredentialUpdated).toHaveBeenCalledTimes(3);

    expect(onReauthRequired).toHaveBeenCalledExactlyOnceWith({
      account: novelAccount, credentialRevision: thirdRevision,
    });

    acquireRefreshLease.mockResolvedValueOnce({
      acquired: false,
      leaseUntil: now + 60_000,
      ownerId: 'another-refresh-owner',
      credentialRevision: thirdRevision,
    });
    await expect(
      coordinator.applyQualifiedConnectedAccountConfigurationConsequence({
        account: novelAccount,
        authenticationModeId: 'manual',
        configurationScope: 'service',
        behavior: 'refresh',
        runtimeConfigurationRevision: 'configuration-2',
      }),
    ).rejects.toMatchObject({
      code: 'connected_account_configuration_consequence_unavailable',
    });
    expect(mutateCredential).toHaveBeenCalledTimes(2);
    expect(onCredentialUpdated).toHaveBeenCalledTimes(3);

    const writeProviderAccountUsage = vi.fn(async (input: Readonly<{
      token: string;
      write: unknown;
    }>) => {
      QualifiedProviderAccountUsageWriteV4Schema.parse(input.write);
      return { success: true as const };
    });
    const quotaCoordinator = new ConnectedServiceQuotasCoordinator({
      api: {
        getAccountEncryptionCurrentness: async () => createAccountEncryptionCurrentnessFixture(),
      } as unknown as ConstructorParameters<
        typeof ConnectedServiceQuotasCoordinator
      >[0]['api'],
      credentials,
      now: () => now,
      randomBytes: (length) => new Uint8Array(length),
      qualifiedConnectedAccountRuntime: {
        resolvePeerClass: () => 'advertised_v4',
        establishedRuntimeOwner,
        listScheduledAccounts: vi.fn(async (): Promise<
          readonly QualifiedConnectedAccountProfileV4[]
        > => [{
          ref: novelAccount,
          status: 'connected',
          authenticationModeId: 'manual',
          revisionSemantics: 'revisioned',
          credentialRevision: thirdRevision,
          configurationReady: true,
          configurationRevision: null,
          kind: 'oauth',
          expiresAt: now + 60_000,
          displayName: 'Novel account',
          scopes: [],
        }]),
        readQuota: vi.fn(async () => null),
        writeProviderAccountUsage,
      },
    });

    await quotaCoordinator.tickOnce();

    expect(writeProviderAccountUsage).toHaveBeenCalledWith(
      expect.objectContaining({
        token: 'happier-token',
        write: expect.objectContaining({
          source: {
            ref: novelAccount,
            bindingKind: 'account',
          },
          expectedCredentialRevision: thirdRevision,
          expectedConfigurationRevision: null,
          payloadMode: 'plain_json_v1',
          status: 'ok',
          snapshot: expect.objectContaining({
            observedAtMs: now,
            meters: expect.arrayContaining([expect.objectContaining({
              meterId: 'requests',
              used: 40,
              remaining: 60,
              limit: 100,
            })]),
          }),
        }),
      }),
    );

    const currentProfile: QualifiedConnectedAccountProfileV4 = {
      ref: novelAccount, status: 'refresh_failed_retryable', authenticationModeId: 'manual',
      revisionSemantics: 'revisioned', credentialRevision: revision, configurationReady: true,
      configurationRevision: null, expiresAt: now + 3_600_000, scopes: [],
    };
    const revisionBeforeFreshReplacement = revision;
    await expect(coordinator.refreshQualifiedConnectedAccountCredentialForSpawnPreflight({
      profile: { ...currentProfile, status: 'connected', expiresAt: now + 1 }, allowEarlyRefresh: false,
    })).resolves.toMatchObject({ status: 'ready', profile: { ref: novelAccount, credentialRevision: revision } });
    expect(revision).toBe(revisionBeforeFreshReplacement);
    mutateCredentialHealth.mockClear();
    storedHealth = { v: 1, status: 'refresh_failed_retryable', reconnectRequired: false };
    await expect(coordinator.refreshQualifiedConnectedAccountCredentialForSpawnPreflight({ profile: currentProfile }))
      .resolves.toMatchObject({ status: 'ready', profile: { ref: novelAccount, credentialRevision: revision } });
    expect(mutateCredentialHealth).toHaveBeenCalledWith(expect.objectContaining({ patch: expect.objectContaining({
      health: { v: 1, status: 'connected', reconnectRequired: false },
    }) }));
    storedHealth = undefined;

    content = sealQualifiedConnectedAccountContentEnvelope({ kind: 'credential', accountMode: 'plain',
      payload: { v: 1, values: { token: 'rejected-test-token' } }, randomBytes: length => new Uint8Array(length) });
    revision = 'csr_defghijklmnopqrstuvwxy';
    mutateCredentialHealth.mockRejectedValueOnce(new Error('database_transaction_conflict_exhausted'));
    await expect(coordinator.refreshQualifiedConnectedAccountCredentialForSpawnPreflight({ profile: { ...currentProfile, credentialRevision: revision } }))
      .resolves.toEqual({ status: 'reconnect_required' });

    // Metadata settlement keeps the rejected token and its existing auth health.
    const tokenBeforeContext = parseQualifiedConnectedAccountCredentialPlaintextV1({
      ref: novelAccount, authenticationModeId: 'manual', metadata: { scopes: [] },
      plaintext: openQualifiedConnectedAccountContentEnvelope({
        kind: 'credential', accountMode: 'plain', envelope: content,
      }),
    });
    mutateCredential.mockClear();
    mutateCredentialHealth.mockClear();
    onCredentialUpdated.mockClear();
    await expect(coordinator.enrichQualifiedConnectedAccountCredentialContext({
      account: novelAccount, expectedCredentialRevision: revision,
    })).resolves.toEqual({ status: 'enriched', credentialRevision: thirdRevision });
    const enriched = parseQualifiedConnectedAccountCredentialPlaintextV1({
      ref: novelAccount, authenticationModeId: 'manual', metadata: { scopes: [] },
      plaintext: openQualifiedConnectedAccountContentEnvelope({
        kind: 'credential', accountMode: 'plain', envelope: content,
      }),
    });
    expect(enriched).toEqual({ ...tokenBeforeContext, values: {
      ...tokenBeforeContext.values, providerContext: 'organization-1',
    } });
    expect(mutateCredential).toHaveBeenCalledOnce();
    expect(metadata.providerIdentity).toEqual({
      accountId: 'novel-provider-account', organizationId: 'organization-1',
    });
    expect((await readCredential()).metadata.providerIdentity).toEqual(metadata.providerIdentity);
    expect(mutateCredentialHealth).not.toHaveBeenCalled();
    expect(onCredentialUpdated).toHaveBeenCalledExactlyOnceWith(novelAccount, { reason: 'provider_context' });
    mutateCredential.mockClear();
    onCredentialUpdated.mockClear();
    await expect(coordinator.enrichQualifiedConnectedAccountCredentialContext({
      account: novelAccount, expectedCredentialRevision: revision,
    })).resolves.toEqual({ status: 'unchanged', credentialRevision: thirdRevision });
    expect(mutateCredential).not.toHaveBeenCalled();
    expect(mutateCredentialHealth).not.toHaveBeenCalled();
    expect(onCredentialUpdated).not.toHaveBeenCalled();

    // A context demand joining a token exchange re-enters enrichment against
    // the new revision, rather than mistaking rotation for complete context.
    content = sealQualifiedConnectedAccountContentEnvelope({ kind: 'credential', accountMode: 'plain',
      payload: { v: 1, values: { token: 'novel-token-old' } }, randomBytes: length => new Uint8Array(length) });
    revision = firstRevision;
    let releaseTokenCas!: () => void;
    let tokenCasEntered!: () => void;
    const tokenCasGate = new Promise<void>(resolve => { releaseTokenCas = resolve; });
    const tokenCasStarted = new Promise<void>(resolve => { tokenCasEntered = resolve; });
    mutateCredential.mockImplementationOnce(async (input) => {
      tokenCasEntered();
      await tokenCasGate;
      const mutation = QualifiedConnectedAccountCredentialMutationV4Schema.parse(input.mutation);
      content = mutation.content;
      metadata = mutation.metadata;
      revision = secondRevision;
      return { success: true, credentialRevision: revision, configurationRevision: null };
    });
    const rotating = coordinator.refreshQualifiedConnectedAccountCredentialForRequestAuth({
      account: novelAccount, expectedCredentialRevision: firstRevision,
    });
    await tokenCasStarted;
    const enriching = coordinator.enrichQualifiedConnectedAccountCredentialContext({
      account: novelAccount, expectedCredentialRevision: firstRevision,
    });
    releaseTokenCas();
    await expect(rotating).resolves.toBe(true);
    await expect(enriching).resolves.toEqual({ status: 'enriched', credentialRevision: thirdRevision });
    expect(parseQualifiedConnectedAccountCredentialPlaintextV1({
      ref: novelAccount, authenticationModeId: 'manual', metadata: { scopes: [] },
      plaintext: openQualifiedConnectedAccountContentEnvelope({ kind: 'credential', accountMode: 'plain', envelope: content }),
    }).values).toEqual({ token: 'novel-token-refreshed', providerContext: 'organization-1' });

    // A token-refresh caller cannot accept a metadata-only revision as rotation.
    content = sealQualifiedConnectedAccountContentEnvelope({ kind: 'credential', accountMode: 'plain',
      payload: { v: 1, values: { token: 'novel-token-old' } }, randomBytes: length => new Uint8Array(length) });
    revision = firstRevision;
    let releaseContextCas!: () => void;
    let contextCasEntered!: () => void;
    const contextCasGate = new Promise<void>(resolve => { releaseContextCas = resolve; });
    const contextCasStarted = new Promise<void>(resolve => { contextCasEntered = resolve; });
    mutateCredential.mockClear();
    mutateCredentialHealth.mockClear();
    mutateCredential.mockImplementationOnce(async (input) => {
      contextCasEntered();
      await contextCasGate;
      const mutation = QualifiedConnectedAccountCredentialMutationV4Schema.parse(input.mutation);
      content = mutation.content;
      metadata = mutation.metadata;
      revision = secondRevision;
      return { success: true, credentialRevision: revision, configurationRevision: null };
    });
    const contextFirst = coordinator.enrichQualifiedConnectedAccountCredentialContext({
      account: novelAccount, expectedCredentialRevision: firstRevision,
    });
    await contextCasStarted;
    const refreshAfterContext = coordinator.refreshQualifiedConnectedAccountCredentialForRequestAuth({
      account: novelAccount, expectedCredentialRevision: firstRevision,
    });
    releaseContextCas();
    await expect(contextFirst).resolves.toEqual({ status: 'enriched', credentialRevision: secondRevision });
    await expect(refreshAfterContext).resolves.toBe(false);
    expect(mutateCredential).toHaveBeenCalledOnce();
    expect(mutateCredentialHealth).not.toHaveBeenCalled();
    expect(parseQualifiedConnectedAccountCredentialPlaintextV1({
      ref: novelAccount, authenticationModeId: 'manual', metadata: { scopes: [] },
      plaintext: openQualifiedConnectedAccountContentEnvelope({ kind: 'credential', accountMode: 'plain', envelope: content }),
    }).values).toEqual({ token: 'novel-token-old', providerContext: 'organization-1' });

    const warn = vi.spyOn(logger, 'warn');
    try {
      for (const [token, status, diagnosticCode] of [
        ['context-unknown', 'outcome_unknown', 'novel_context_unknown'],
        ['context-rejected', 'not_connected', 'novel_context_rejected'],
      ] as const) {
        content = sealQualifiedConnectedAccountContentEnvelope({ kind: 'credential', accountMode: 'plain',
          payload: { v: 1, values: { token } }, randomBytes: length => new Uint8Array(length) });
        mutateCredential.mockClear();
        mutateCredentialHealth.mockClear();
        onCredentialUpdated.mockClear();
        warn.mockClear();
        await expect(coordinator.enrichQualifiedConnectedAccountCredentialContext({
          account: novelAccount, expectedCredentialRevision: revision,
        })).resolves.toEqual(status === 'not_connected'
          ? { status: 'reconnect_required', diagnostic: { code: diagnosticCode, message: 'private-provider-message' } }
          : { status: 'unavailable' });
        expect(warn).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({
          service: novelService, status, diagnosticCode,
        }));
        expect(JSON.stringify(warn.mock.calls)).not.toContain('private-provider-message');
        expect(mutateCredential).not.toHaveBeenCalled();
        expect(mutateCredentialHealth).not.toHaveBeenCalled();
        expect(onCredentialUpdated).not.toHaveBeenCalled();
      }
    } finally {
      warn.mockRestore();
    }

    content = sealQualifiedConnectedAccountContentEnvelope({ kind: 'credential', accountMode: 'plain',
      payload: { v: 1, values: { token: 'refresh-rejected' } }, randomBytes: length => new Uint8Array(length) });
    for (const pid of [901, 902]) coordinator.registerSpawnTarget({
      pid, agentId: null, sessionId: `novel-health-${pid}`, materializationKey: `novel-materialization-${pid}`,
      connectedServicesBindingsRaw: { v: 2, bindingsByServiceId: {
        'acme.novel.refresh/novel-service': { source: 'connected', profileId: novelAccount.accountId },
      } },
    });
    expect(onCredentialHealthNotification).not.toHaveBeenCalled();
    await coordinator.applyQualifiedConnectedAccountConfigurationConsequence({
      account: novelAccount,
      authenticationModeId: 'manual',
      configurationScope: 'service',
      behavior: 'refresh',
      runtimeConfigurationRevision: 'configuration-2',
    });
    expect(onCredentialHealthNotification).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      diagnostic: expect.objectContaining({
        serviceId: 'acme.novel.refresh/novel-service',
        profileId: novelAccount.accountId,
        providerErrorCode: 'novel_refresh_rejected',
      }),
      healthStatus: 'reconnect_required',
      affectedTargets: [901, 902].map((pid) => ({ pid, agentId: null, sessionId: `novel-health-${pid}` })),
    }));
    expect(JSON.stringify(onCredentialHealthNotification.mock.calls)).not.toContain('private-provider-message');

    // A Session that meets the refusal a check already stored tells nothing new, whatever its reason; a refusal after a reconnect does.
    const refuse = () => coordinator.applyQualifiedConnectedAccountConfigurationConsequence({
      account: novelAccount, authenticationModeId: 'manual', configurationScope: 'service', behavior: 'refresh',
      runtimeConfigurationRevision: 'configuration-2',
    });
    storedHealth = { v: 1, status: 'needs_reauth', reconnectRequired: true, lastRefreshFailureKind: 'invalid_grant' };
    mutateCredentialHealth.mockClear();
    await refuse();
    expect(mutateCredentialHealth).toHaveBeenCalled();
    expect(onCredentialHealthNotification).toHaveBeenCalledOnce();
    storedHealth = { v: 1, status: 'connected', reconnectRequired: false };
    await refuse();
    expect(onCredentialHealthNotification).toHaveBeenCalledTimes(2);
  });
});
