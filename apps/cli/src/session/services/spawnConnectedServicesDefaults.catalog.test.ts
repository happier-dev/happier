import axios from 'axios';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import { PROFILE_TRANSFER_ROUTE_V1 } from '@happier-dev/protocol/profiles/profileTransferV1';
import { createInvocationSavedSecretOperationContextV1 } from "@/settings/secrets/savedSecretOperationContext";
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { publishServerHttpRuntimeOrigin, runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { resolveDirectCliConnectedServiceBindings } from '@/cli/connectedServices/resolveDirectCliConnectedServiceBindings';
import { resetActiveAccountSettingsSnapshotForTests, setActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { readCurrentContributionRegistry } from '@/agent/catalog/snapshot';
import { resolveQualifiedPurposeDeclarationSnapshotForAgentSpawn } from '@/daemon/connectedServices/requestAuth/prepareConnectedAccountRequestAuthForSpawn';
import { requireSessionSpawnConnectedServicesPurposeCatalog, resolveSessionSpawnConnectedServicesDefaultsPayload, resolveSpawnConnectedServicesDefaultDisposition } from './spawnConnectedServicesDefaults';
import { normalizeActionExecutorThrownError } from '@happier-dev/protocol/actions/executor/resultProjection';
import { acquireRequesterAccountEncryptionCurrentness } from '@/api/client/accountEncryptionCurrentnessObservation';
import { createRequesterCurrentnessSocketHarness } from '@/testkit/backends/requesterCurrentnessSocketHarness';

afterEach(() => { vi.restoreAllMocks(); resetActiveAccountSettingsSnapshotForTests(); });

function declaredPurpose() {
  const purpose = resolveQualifiedPurposeDeclarationSnapshotForAgentSpawn({ agentId: 'codex',
    contributions: readCurrentContributionRegistry() })?.authorizedPurposes.find(scope => scope.serviceRefs[0]?.localId === 'openai-codex');
  if (!purpose) throw new Error('Bundled Codex purpose is unavailable');
  return purpose;
}

describe('spawn defaults from the current purpose catalog', () => {
  it.each(['warm', 'refused', 'withdrawn', 'answered before interruption', 'different sign-in', 'cold'] as const)(
    'reads bare-start defaults during a Home connection failure (%s)', async scenario => {
      const base = 'https://bare-start-purpose-catalog.example';
      const credentialsFor = (sid: string) => ({
        token: `header.${Buffer.from(JSON.stringify({ sub: 'bare-start-account', sid })).toString('base64url')}.signature`,
        encryption: null,
      });
      const credentials = credentialsFor('observed');
      const scope = declaredPurpose();
      const service = scope.serviceRefs[0]!;
      const selection = { source: 'connected', selection: 'group', groupId: 'selected-group' };
      const selected = { connectedServices: { v: 2, bindingsByServiceId: {
        [`${service.pluginId}/${service.localId}`]: selection,
      } } };
      let home: 'online' | 'forbidden' | 'withdrawn' | 'interrupted' | 'offline' = 'online';
      let currentnessReadAfterInterruption = 0;
      vi.spyOn(axios, 'get').mockImplementation(async input => {
        const path = new URL(String(input)).pathname;
        if (home === 'offline' || (path.endsWith('/currentness') && (home === 'forbidden'
          || (home === 'interrupted' && ++currentnessReadAfterInterruption > 1)))) {
          throw Object.assign(new Error('Connection refused'), { code: 'ECONNREFUSED' });
        }
        if (path.endsWith('/currentness')) return { status: 200, data: { mode: 'plain', version: 1, settingsVersion: 7,
          signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
        if (path.endsWith('/connected-accounts/purposes')) return home === 'forbidden'
          ? { status: 403, data: {} } : { status: 200, data: { status: 'present', revision: home === 'withdrawn' ? 3 : 2,
            content: { t: 'plain', v: { key: 'purposes', value: { v: 1, bindings: home === 'withdrawn' ? [] : [
              { purpose: scope.purpose, target: { kind: 'group', service, groupId: selection.groupId } },
            ] } } } } };
        throw new Error(`Unexpected Home demand: ${path}`);
      });
      await runWithServerHttpBaseUrl(base, async () => {
        setActiveAccountSettingsSnapshot({ source: 'network', scopeKey: resolveAccountSettingsScopeKey(credentials),
          loadedAtMs: 1, settingsVersion: 7, settings: accountSettingsParse({}), rawSettings: {}, settingsSecretsReadKeys: [] });
        const start = (signIn = credentials) => resolveDirectCliConnectedServiceBindings({ agentId: 'codex',
          credentials: signIn, authRaw: undefined, authJsonRaw: undefined });
        if (scenario !== 'cold') await expect(start()).resolves.toMatchObject(selected);
        if (scenario === 'refused') {
          home = 'forbidden';
          await expect(start()).rejects.toMatchObject({ catalogReason: 'forbidden' });
        }
        if (scenario === 'withdrawn') {
          home = 'withdrawn';
          await expect(start()).resolves.toBeNull();
        }
        if (scenario === 'answered before interruption') {
          home = 'interrupted';
          await expect(start()).rejects.toMatchObject({ catalogReason: 'unreachable' });
        }
        home = 'offline';
        const offline = start(scenario === 'different sign-in' ? credentialsFor('another-sign-in') : credentials);
        if (scenario === 'warm') await expect(offline).resolves.toMatchObject(selected);
        else if (scenario === 'withdrawn') await expect(offline).resolves.toBeNull();
        else await expect(offline).rejects.toMatchObject({
          message: 'Connect to your Home once before starting a Session offline.',
        });
      });
    },
  );

  it('keeps the accepted selection when this Home changes its local carrier', async () => {
    const credentials = { token: 'carrier-start-account', encryption: null };
    let online = true;
    vi.spyOn(axios, 'get').mockImplementation(async input => {
      if (!online) throw Object.assign(new Error('Connection refused'), { code: 'ECONNREFUSED' });
      const path = new URL(String(input)).pathname;
      if (path.endsWith('/currentness')) return { status: 200, data: { mode: 'plain', version: 1, settingsVersion: 7,
        signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
      if (path.endsWith('/connected-accounts/purposes')) return { status: 200, data: { status: 'absent' } };
      throw new Error(`Unexpected Home demand: ${path}`);
    });
    const first = publishServerHttpRuntimeOrigin('http://127.0.0.1:49162', 'iroh');
    try {
      setActiveAccountSettingsSnapshot({ source: 'network', scopeKey: resolveAccountSettingsScopeKey(credentials),
        loadedAtMs: 1, settingsVersion: 7, settings: accountSettingsParse({}), rawSettings: {}, settingsSecretsReadKeys: [] });
      const start = () => resolveDirectCliConnectedServiceBindings({ agentId: 'codex',
        credentials, authRaw: undefined, authJsonRaw: undefined });
      await expect(start()).resolves.toBeNull();
      online = false;
      const second = publishServerHttpRuntimeOrigin('http://127.0.0.1:49163', 'https');
      try {
        await expect(start()).resolves.toBeNull();
        await runWithServerHttpBaseUrl('https://different-home.example', async () => {
          await expect(start()).rejects.toMatchObject({
            message: 'Connect to your Home once before starting a Session offline.',
          });
        });
      } finally {
        second();
      }
    } finally {
      first();
    }
  });

  it('reports a disconnected live observation despite healthy HTTP and recovers the same invocation on reconnect', async () => {
    const accountId = 'spawn-default-observation';
    const credentials = { token: `header.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`, encryption: null };
    const base = 'https://purpose-observation.example';
    const currentness = { mode: 'plain', version: 1, settingsVersion: 7,
      signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 };
    const purposeRow = { status: 'present', revision: 32,
      content: { t: 'plain', v: { key: 'purposes', value: { v: 1, bindings: [] } } } };
    const channel = await createRequesterCurrentnessSocketHarness();
    vi.spyOn(axios, 'get').mockImplementation(async input => {
      const path = new URL(String(input)).pathname;
      if (path.endsWith('/currentness')) return { status: 200, data: currentness };
      if (path.endsWith('/connected-accounts/purposes')) return { status: 200, data: purposeRow };
      if (path === '/v2/account/settings') return { status: 200, data: { version: 7, content: { t: 'plain', v: {} } } };
      return { status: 404, data: { error: 'unsupported' } };
    });
    const holder = acquireRequesterAccountEncryptionCurrentness({ accountId, token: credentials.token, serverBaseUrl: base });
    try {
      await holder.read();
      await runWithServerHttpBaseUrl(base, async () => {
        const operationContext = createInvocationSavedSecretOperationContextV1({ credentials, serverHttpBaseUrl: base,
          snapshot: { source: 'network', scopeKey: resolveAccountSettingsScopeKey(credentials), loadedAtMs: 1,
            settingsVersion: 7, settings: accountSettingsParse({}), rawSettings: {}, settingsSecretsReadKeys: [],
            connectedPurposeCatalog: { status: 'unavailable', reason: 'unreachable' } },
          isCurrent: async () => true });
        const admit = () => resolveSessionSpawnConnectedServicesDefaultsPayload({ agentId: 'codex', credentials, operationContext });
        await expect(admit()).resolves.toBeNull();
        await channel.disconnect();
        expect((await axios.get(`${base}/v1/account/encryption/currentness`)).status).toBe(200);
        expect((await axios.get(`${base}/v1/account/entity-rows/connected-accounts/purposes`)).data).toEqual(purposeRow);
        const refusal = await admit().then(() => { throw new Error('Expected disconnected observation refusal'); },
          error => normalizeActionExecutorThrownError(error));
        expect(refusal).toMatchObject({ errorCode: 'connected_services_default_unavailable', details: {
          reason: 'connected_account_purpose_catalog_unavailable', catalogReason: 'unreachable',
        } });
        await channel.reconnect();
        await expect(admit()).resolves.toBeNull();
      });
    } finally {
      await holder.dispose();
      await channel.close();
    }
  });

  it.each(['forbidden', 'account-mode-mismatch'] as const)(
    'preserves the %s purpose admission refusal through the Action boundary', async catalogReason => {
      const credentials = { token: `purpose-refusal-${catalogReason}`, encryption: null };
      vi.spyOn(axios, 'get').mockImplementation(async input => {
        const path = new URL(String(input)).pathname;
        if (path === '/v2/account/settings') return { status: 200,
          data: { version: 7, content: { t: 'plain', v: {} } } };
        if (path.endsWith('/currentness')) return { status: 200, data: { mode: 'plain', version: 1,
          signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
        if (path.endsWith('/connected-accounts/purposes')) return catalogReason === 'forbidden'
          ? { status: 403, data: { error: 'forbidden' } }
          : { status: 200, data: { status: 'present', revision: 32, content: { t: 'encrypted', c: 'synthetic-invalid-content' } } };
        if (path === PROFILE_TRANSFER_ROUTE_V1) return { status: 404, data: { error: 'unsupported' } };
        throw new Error(`Unexpected Home demand: ${path}`);
      });
      await runWithServerHttpBaseUrl('https://purpose-refusal.example', async () => {
        const operationContext = createInvocationSavedSecretOperationContextV1({ credentials,
          serverHttpBaseUrl: 'https://purpose-refusal.example',
          snapshot: { source: 'network', scopeKey: resolveAccountSettingsScopeKey(credentials), loadedAtMs: 1,
            settingsVersion: 7, settings: accountSettingsParse({}), rawSettings: {}, settingsSecretsReadKeys: [] },
          isCurrent: async () => true });
        const refusal = await resolveSessionSpawnConnectedServicesDefaultsPayload({ agentId: 'codex', credentials, operationContext })
          .then(() => { throw new Error('Expected purpose admission refusal'); }, error => normalizeActionExecutorThrownError(error));
        expect(refusal).toMatchObject({ errorCode: 'connected_services_default_unavailable', details: {
          v: 1, source: 'account_default', reason: 'connected_account_purpose_catalog_unavailable',
          phase: 'purpose_binding', catalogReason,
        } });
      });
    },
  );

  it.each(['launch defaults', 'purpose catalog', 'terminal start', 'Team model'] as const)('keeps an unconfirmed encryption change its own refusal (%s)', async demand => {
    const credentials = { token: 'purpose-held-keys', encryption: { type: 'legacy' as const, secret: new Uint8Array(32).fill(7) } };
    vi.spyOn(axios, 'get').mockImplementation(async input => {
      const path = new URL(String(input)).pathname;
      if (path === '/v2/account/settings') return { status: 200, data: { version: 7, content: { t: 'plain', v: {} } } };
      if (path.endsWith('/currentness')) return { status: 200, data: { mode: 'plain', version: 1, settingsVersion: 7,
        signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
      if (path.endsWith('/connected-accounts/purposes')) return { status: 200, data: { status: 'present', revision: 32,
        content: { t: 'plain', v: { key: 'purposes', value: { v: 1, bindings: [] } } } } };
      return { status: 404, data: { error: 'unsupported' } };
    });
    const serverHttpBaseUrl = 'https://purpose-held-keys.example';
    await runWithServerHttpBaseUrl(serverHttpBaseUrl, async () => {
      const snapshot = { source: 'network' as const, scopeKey: resolveAccountSettingsScopeKey(credentials), loadedAtMs: 1,
        settingsVersion: 7, settings: accountSettingsParse({}), rawSettings: {}, settingsSecretsReadKeys: [] };
      if (demand === 'terminal start') setActiveAccountSettingsSnapshot(snapshot);
      const operationContext = createInvocationSavedSecretOperationContextV1({ credentials, serverHttpBaseUrl, snapshot,
        isCurrent: async () => true });
      if (demand === 'Team model') {
        const warnings: unknown[] = [];
        // A Team model has its own admission, so an unreadable default only warns.
        await resolveSessionSpawnConnectedServicesDefaultsPayload({ agentId: 'codex', credentials, operationContext,
          explicitBindings: { v: 2, bindingsByServiceId: { 'happier.agent.codex/openai-codex': { source: 'native' } } },
          teamCredentialModel: { kind: 'team_credential_provider_model', teamId: 'team', resourceId: 'resource',
            expectedResourceRevision: 3, deliveryMode: 'brokered', agentTargetKey: 'agent:happier.agent.codex/codex', modelId: 'team-model' },
          onConnectedServicesDefaultWarning: warning => { warnings.push(warning); } });
        expect(warnings).toMatchObject([{ reason: 'connected_account_purpose_catalog_unavailable', catalogReason: 'account-mode-mismatch' }]);
        return;
      }
      await expect(demand === 'terminal start'
        ? resolveDirectCliConnectedServiceBindings({ agentId: 'codex', credentials,
          authRaw: undefined, authJsonRaw: undefined })
        : demand === 'purpose catalog'
        ? requireSessionSpawnConnectedServicesPurposeCatalog({ credentials, operationContext })
        : resolveSessionSpawnConnectedServicesDefaultsPayload({ agentId: 'codex', credentials, operationContext }),
      ).rejects.toMatchObject({ code: 'account_mode_downgrade_unverified', message: expect.stringContaining('happier auth keep-encryption-keys') });
    });
  });

  it('does not call encrypted settings without a key here an unreachable Home', async () => {
    vi.spyOn(axios, 'get').mockImplementation(async input => new URL(String(input)).pathname === '/v2/account/settings'
      ? { status: 200, data: { version: 7, content: { t: 'encrypted', c: 'sealed' } } }
      : { status: 200, data: { mode: 'e2ee', version: 1, settingsVersion: 7, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } });
    await runWithServerHttpBaseUrl('https://settings-without-key.example', async () => {
      await expect(resolveSessionSpawnConnectedServicesDefaultsPayload({ agentId: 'codex',
        credentials: { token: 'settings-without-key', encryption: null }, isCurrent: async () => true }))
        .rejects.toMatchObject({ code: 'connected_services_default_unavailable', catalogReason: 'encryption-material-unavailable' });
    });
  });

  it('projects the qualified declared group and native purposes without a Settings mirror', () => {
    const scope = declaredPurpose();
    const service = scope.serviceRefs[0]!;
    expect(resolveSpawnConnectedServicesDefaultDisposition({ accountSettings: {}, agentId: 'codex',
      ...{ purposeCatalog: { status: 'ready' as const, revision: 3, record: { key: 'purposes' as const,
        value: { v: 1 as const, bindings: [{ purpose: scope.purpose, target: { kind: 'group' as const, service, groupId: 'selected-group' } }] } } } },
    })).toEqual({ kind: 'connected', bindings: { v: 2, bindingsByServiceId: {
      [`${service.pluginId}/${service.localId}`]: { source: 'connected', selection: 'group', groupId: 'selected-group' },
      'happier.agent.codex/openai-codex-access-token': { source: 'native' },
      'happier.agent.kimi/kimi-code': { source: 'native' },
      'happier.voice.openai/openai': { source: 'native' },
    } } });
  });

  it('refuses unavailable catalog truth instead of using a retained legacy default', () => {
    expect(resolveSpawnConnectedServicesDefaultDisposition({ agentId: 'codex', accountSettings: {
      connectedServicesDefaultAuthByAgentIdV1: { v: 1, bindingsByAgentId: { codex: { v: 1, bindingsByServiceId: {
        'openai-codex': { source: 'connected', selection: 'profile', profileId: 'legacy-account' },
      } } } },
    }, ...{ purposeCatalog: { status: 'unavailable' as const, reason: 'account-mode-mismatch' as const } },
    })).toEqual({ kind: 'unavailable', reason: 'connected_account_purpose_catalog_unavailable', catalogReason: 'account-mode-mismatch' });
  });

  it.each(['connectedServicesDefaultAuthByAgentIdV1', 'connectedServicesAdditionalDefaultAuthByAgentIdV1'] as const)(
    'does not resurrect predecessor %s after an opened purpose row is cleared', carrier => {
      expect(resolveSpawnConnectedServicesDefaultDisposition({ agentId: 'codex', accountSettings: {
        [carrier]: { v: 1, bindingsByAgentId: { codex: { v: 1, bindingsByServiceId: {
          'openai-codex': { source: 'connected', selection: 'profile', profileId: 'legacy-account' },
        } } } },
      }, ...{ purposeCatalog: { status: 'ready' as const, revision: 3, record: { key: 'purposes' as const,
        value: { v: 1 as const, bindings: [] } } } },
      })).toEqual({ kind: 'native' });
    },
  );

  it('does not resurrect a predecessor default cleared after bootstrap but before the purpose row is opened', async () => {
    const credentials = { token: 'spawn-carrier-retirement', encryption: null };
    const initialRaw = { connectedServicesDefaultAuthByAgentIdV1: { v: 1, bindingsByAgentId: {
      codex: { v: 1, bindingsByServiceId: { 'openai-codex': {
        source: 'connected', selection: 'profile', profileId: 'retired-default',
      } } },
    } } };
    const currentRaw = { connectedServicesDefaultAuthByAgentIdV1: { v: 1, bindingsByAgentId: {} } };
    let settingsReads = 0;
    // Real bootstrap, invocation custody and catalog loading; only Home HTTP
    // is replaced to expose the actual paired-clear frontier between reads.
    vi.spyOn(axios, 'get').mockImplementation(async input => {
      const path = new URL(String(input)).pathname;
      if (path === '/v2/account/settings') {
        settingsReads += 1;
        return { status: 200, data: { version: settingsReads === 1 ? 7 : 9,
          content: { t: 'plain', v: settingsReads === 1 ? initialRaw : currentRaw } } };
      }
      if (path.endsWith('/currentness')) return { status: 200, data: { mode: 'plain', version: 1,
        signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
      if (path.endsWith('/connected-accounts/purposes')) return { status: 200, data: { status: 'present', revision: 4,
        content: { t: 'plain', v: { key: 'purposes', value: { v: 1, bindings: [] } } } } };
      if (path === PROFILE_TRANSFER_ROUTE_V1) return { status: 404, data: { error: 'unsupported' } };
      throw new Error(`Unexpected Home demand: ${path}`);
    });
    await runWithServerHttpBaseUrl('https://spawn-home.example', async () => {
      const operationContext = createInvocationSavedSecretOperationContextV1({ credentials, serverHttpBaseUrl: 'https://spawn-home.example',
        snapshot: { source: 'network', scopeKey: resolveAccountSettingsScopeKey(credentials), loadedAtMs: 1,
          settingsVersion: 7, settings: accountSettingsParse(initialRaw), rawSettings: initialRaw, settingsSecretsReadKeys: [] },
        isCurrent: async () => true });
      await expect(resolveSessionSpawnConnectedServicesDefaultsPayload({ agentId: 'codex', credentials, operationContext })).resolves.toBeNull();
      // The opened row is authoritative at admission, even while the obsolete
      // Settings carrier is retained. Source/history cleanup must not block it.
      expect(operationContext.readSnapshot()).toMatchObject({
        settingsVersion: 7,
        rawSettings: initialRaw,
        connectedPurposeCatalog: {
          status: 'ready', revision: 4, record: { key: 'purposes', value: { v: 1, bindings: [] } },
        },
      });
    });
  });
});
