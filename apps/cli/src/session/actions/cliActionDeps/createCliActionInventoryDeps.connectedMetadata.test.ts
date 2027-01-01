import axios from 'axios';
import { afterEach, expect, it, vi } from 'vitest';
import { AccountProfileSchema } from '@happier-dev/protocol/account/profile';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import { AccountSettingsV2UpdateRequestSchema } from '@happier-dev/protocol/account/settings/accountSettingsApiV2';
import type { StoredCredentials } from '@/persistence';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { getActiveAccountSettingsSnapshot, resetActiveAccountSettingsSnapshotForTests, setActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { createInvocationSavedSecretOperationContextV1 } from "@/settings/secrets/savedSecretOperationContext";
import { createCliActionInventoryDeps } from './createCliActionInventoryDeps';

afterEach(() => { vi.restoreAllMocks(); resetActiveAccountSettingsSnapshotForTests(); });

it.each(['ready', 'partial', 'unavailable'] as const)('projects real connected inventory with a %s presentation catalog in captured requester custody', async status => {
  const alice: StoredCredentials = { token: 'alice-inventory', encryption: null };
  const credentials: StoredCredentials = { token: 'bob-inventory', encryption: null };
  const service = { pluginId: 'happier.agent.codex', localId: 'openai-codex' };
  const account = { service, accountId: 'work' };
  const unsupportedKindService = { pluginId: 'happier.agent.kimi', localId: 'kimi-code' };
  const group = { service, groupId: 'team' };
  const raw = { futurePreference: 'retained', connectedServicesProfileLabelByKey: { 'happier.agent.codex%2Fopenai-codex/work': 'Stale Settings' } };
  setActiveAccountSettingsSnapshot({ source: 'network', settings: accountSettingsParse({}), rawSettings: {},
    settingsVersion: 9, loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey(alice) });
  const incumbent = getActiveAccountSettingsSnapshot();
  const operationContext = createInvocationSavedSecretOperationContextV1({ credentials,
    serverHttpBaseUrl: 'https://bob-inventory.test', isCurrent: async () => true,
    snapshot: { source: 'network', settings: accountSettingsParse(raw), rawSettings: raw, settingsVersion: 7,
      loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey(credentials) } });
  const profile = AccountProfileSchema.parse({ id: 'bob', connectedAccountsV4: [{ ref: account, status: 'connected',
    authenticationModeId: 'oauth', kind: 'oauth', revisionSemantics: 'legacy_unfenced', credentialRevision: null,
    configurationReady: true, configurationRevision: null, scopes: [], displayName: 'Native Account',
    providerIdentity: { accountId: 'private-provider-identity', email: 'work@example.test' } },
  // Accounts without a name: one stored its own id as its name, one is signed out and still has its number.
  ...([['acct_first', 'connected'], ['acct_signed_out', 'needs_reauth'], ['acct_third', 'connected']] as const).map(([accountId, accountStatus]) => ({
    ref: { service, accountId }, status: accountStatus, authenticationModeId: 'oauth', kind: 'oauth' as const,
    revisionSemantics: 'legacy_unfenced' as const, credentialRevision: null, configurationReady: true, configurationRevision: null,
    scopes: [], ...(accountId === 'acct_first' ? { displayName: accountId } : {}) })), {
    ref: { service: unsupportedKindService, accountId: 'unsupported-oauth' }, status: 'connected',
    authenticationModeId: 'oauth', kind: 'oauth', revisionSemantics: 'legacy_unfenced', credentialRevision: null,
    configurationReady: true, configurationRevision: null, scopes: [], displayName: 'Unsupported OAuth Kimi' }],
  connectedAccountGroupsV4: [{ v: 1, ref: group, incarnation: 'group-1', displayName: 'Native Group',
    policy: { autoSwitch: false }, activeConnectedAccountId: 'work', generation: 4, runtimeStateRevision: 0,
    state: {}, createdAt: 1, updatedAt: 1, members: [{ v: 1, connectedAccountId: 'work', priority: 100,
      enabled: true, state: {}, createdAt: 1, updatedAt: 1 }, { v: 1, memberKey: 'borrowed', priority: 50,
      teamCredential: { teamId: 'other-team', resourceId: 'shared-account' }, enabled: true, state: {}, createdAt: 1, updatedAt: 1 }] }] });
  const profileReads = new Set<string>();
  vi.spyOn(axios, 'get').mockImplementation(async (input, options) => {
    const url = new URL(String(input));
    if (url.pathname.includes('/connected-metadata/')) expect(url.origin).toBe('https://bob-inventory.test');
    const path = url.pathname;
    if (path === '/v1/account/encryption/currentness') return { status: 200, data: { mode: 'plain', version: 1,
      signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
    if (path === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
    if (path === '/v2/account/settings') return { status: 200, data: { version: 7, content: { t: 'plain', v: raw } } };
    if (path === '/v2/account/settings/history') return { status: 200, data: { snapshots: [] } };
    if (path === '/v1/account/profile') {
      profileReads.add(`${url.origin} ${String(options?.headers?.Authorization)}`);
      expect(options?.headers).toMatchObject({ Authorization: 'Bearer bob-inventory' });
      return { status: 200, data: profile };
    }
    if (path === '/v1/account/entity-rows/connected-accounts/purposes') return { status: 200, data: { status: 'present', revision: 1,
      content: { t: 'plain', v: { key: 'purposes', value: { v: 1, bindings: [] } } } } };
    if (path.endsWith('/connected-metadata/presentation') && status === 'unavailable') return { status: 403, data: { error: 'forbidden' } };
    if (path.endsWith('/connected-metadata/presentation')) return { status: 200, data: { status: 'present', revision: 3,
      content: { t: 'plain', v: { v: 1, entries: [
        { v: 1, subject: { kind: 'account', account }, label: 'Row Account' },
        ...['acct_first', 'acct_third'].map(accountId => ({
          v: 1, subject: { kind: 'account', account: { service, accountId } }, label: 'Shared name',
        })),
        { v: 1, subject: { kind: 'group', ...group }, label: 'Row Group' },
        ...(status === 'partial' ? [{ v: 99, subject: { kind: 'future' }, label: 'Opaque future entry' }] : []),
      ] } } } };
    if (path.endsWith('/connected-metadata/acknowledgements')) return { status: 200, data: { status: 'present', revision: 2,
      content: { t: 'plain', v: { v: 1, entries: [] } } } };
    throw new Error(`Unexpected inventory GET: ${path}`);
  });
  const writes: unknown[] = [];
  vi.spyOn(axios, 'post').mockImplementation(async (input, body: unknown) => {
    expect(new URL(String(input)).pathname).toBe('/v2/account/settings');
    const mutation = AccountSettingsV2UpdateRequestSchema.parse(body);
    expect(mutation.content?.t).toBe('plain');
    if (mutation.content?.t === 'plain') writes.push(mutation.content.v);
    return { status: 200, data: { success: true, version: 8 } };
  });
  const deps = createCliActionInventoryDeps({ token: credentials.token, credentials, sessionId: 'session',
    mode: 'plain', ctx: null, ...{ savedSecretOperationContext: operationContext } });
  const result = await deps.spawnConnectedServicesList!({ agentId: 'codex', backendTargetKey: 'agent:happier.agent.codex/codex' }, { surface: 'cli' });
  const accountLabel = status === 'unavailable' ? 'ChatGPT wo•••' : 'Row Account';
  const firstLabel = status === 'unavailable' ? 'ChatGPT acct_•••st' : 'Shared name · acct_•••st';
  const thirdLabel = status === 'unavailable' ? 'ChatGPT acct_•••rd' : 'Shared name · acct_•••rd';
  const groupLabel = status === 'unavailable' ? 'Native Group' : 'Row Group';
  expect(result).toMatchObject({ profileOptionsByServiceId: {
    'happier.agent.kimi/kimi-code': [{ profileId: 'unsupported-oauth', kind: 'oauth',
      status: 'unsupported_kind', requiredCredentialKinds: ['token'] }],
  } });
  expect(result).not.toMatchObject({ items: expect.arrayContaining([
    expect.objectContaining({ value: 'happier.agent.kimi/kimi-code:profile:unsupported-oauth' }),
  ]) });
  expect(result).toMatchObject({ agentId: 'codex', supportedServiceIds: expect.arrayContaining([
    'happier.agent.codex/openai-codex', 'happier.agent.kimi/kimi-code',
  ]),
    profileOptionsByServiceId: { 'happier.agent.codex/openai-codex': [{ profileId: 'work', label: accountLabel,
      status: 'connected', kind: 'oauth' },
      { profileId: 'acct_first', label: firstLabel }, { profileId: 'acct_signed_out', label: 'ChatGPT acct_•••ut' },
      { profileId: 'acct_third', label: thirdLabel }] },
    groupOptionsByServiceId: { 'happier.agent.codex/openai-codex': [{ groupId: 'team', label: groupLabel,
      activeProfileId: 'work', memberProfileIds: ['work'], generation: 4, enabledMemberCount: 2, autoSwitch: false, status: 'ready' }] },
    items: [{ value: 'happier.agent.codex/openai-codex:profile:work', label: accountLabel },
      { value: 'happier.agent.codex/openai-codex:profile:acct_first', label: firstLabel },
      { value: 'happier.agent.codex/openai-codex:profile:acct_third', label: thirdLabel }] });
  expect(profileReads).toEqual(new Set(['https://bob-inventory.test Bearer bob-inventory']));
  expect(JSON.stringify(result)).not.toContain('private-provider-identity');
  expect(JSON.stringify(result)).not.toContain('work@example.test');
  expect(writes).toEqual(status === 'ready' ? [{ futurePreference: 'retained' }] : []);
  expect(getActiveAccountSettingsSnapshot()).toBe(incumbent);
});
