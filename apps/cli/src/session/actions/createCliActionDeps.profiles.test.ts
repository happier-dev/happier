import axios from 'axios';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SESSION_PRESET_BODY_VERSION } from '@happier-dev/protocol/profiles/v2/schema';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { PROFILE_ROWS_ROUTE_V1, PROFILE_RECORDS_ROUTE_V1, PROFILE_RECORD_READ_ROUTE_V1, PROFILE_REFERENCE_GUARD_ROUTE_V1, ProfileRecordV1Schema, ProfileRowMutationV1Schema, ProfileRowReadRequestV1Schema, ProfileRowReadWithTransferV1Schema } from '@happier-dev/protocol/profiles/profileRecordV1';
import { PROFILE_TRANSFER_ROUTE_V1 } from '@happier-dev/protocol/profiles/profileTransferV1';
import { AUTHORING_MEMORY_ROUTE_V1, AuthoringMemoryMutationRequestV1Schema } from '@happier-dev/protocol/account/authoringMemory';
import { decodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { FeaturesResponseSchema } from '@happier-dev/protocol/features/payload/featuresResponseSchema';
import { SavedSecretResourceMaterialsResponseV1Schema } from '@happier-dev/protocol/account/settings/savedSecretCatalogV1';
import { accountSettingsParse } from '@happier-dev/protocol';
import { listBuiltInSessionPresets } from '@happier-dev/protocol/profiles/visibilityV1';
import { roleInstructionsFromTextV1 } from '@happier-dev/protocol/prompts/roles/roleInstructionsV1';
import { createCliActionDeps } from './createCliActionDeps';
import { reloadConfiguration } from '@/configuration';
import { createTempDir, removeTempDir } from '@/testkit/fs/tempDir';
import { artifactListResponse } from '@/testkit/http/artifactHome';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { resetActiveAccountSettingsSnapshotForTests } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { bootstrapAccountSettingsContext, resetInMemoryAccountSettingsContextForTests } from '@/settings/accountSettings/bootstrapAccountSettingsContext';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { createInvocationSavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';

const environment = createEnvKeyScope(['HAPPIER_HOME_DIR', 'HAPPIER_SERVER_URL', 'HAPPIER_LOCAL_SERVER_URL',
  'HAPPIER_PUBLIC_SERVER_URL', 'HAPPIER_ACTIVE_SERVER_ID']);
let fixtureHome: string | undefined;
beforeEach(async () => {
  fixtureHome = await createTempDir('happier-profile-actions-');
  environment.patch({ HAPPIER_HOME_DIR: fixtureHome, HAPPIER_SERVER_URL: 'https://profile-home.test',
    HAPPIER_LOCAL_SERVER_URL: undefined, HAPPIER_PUBLIC_SERVER_URL: 'https://profile-home.test', HAPPIER_ACTIVE_SERVER_ID: 'profile-home' });
  reloadConfiguration();
  resetActiveAccountSettingsSnapshotForTests();
  resetInMemoryAccountSettingsContextForTests();
});
afterEach(async () => {
  vi.restoreAllMocks();
  resetActiveAccountSettingsSnapshotForTests();
  resetInMemoryAccountSettingsContextForTests();
  environment.restore();
  reloadConfiguration();
  if (fixtureHome) await removeTempDir(fixtureHome);
  fixtureHome = undefined;
});

describe('CLI Profile entity Action front door', () => {
  it('duplicates a captured MachineLogin source through the canonical closed clone mutation', async () => {
    const token = `header.${Buffer.from(JSON.stringify({ sub: 'profiles-account' })).toString('base64url')}.signature`;
    const record = ProfileRecordV1Schema.parse({ v: 1, id: 'legacy-login', enabled: false, promptStack: [],
      secretBindings: { MASKED: null }, definition: { kind: 'legacy', profile: { id: 'legacy-login', name: 'Login',
        authMode: 'machineLogin', requiresMachineLogin: 'claude', createdAt: 1, updatedAt: 1,
        environmentVariables: [{ name: 'TEAM_FLAG', value: 'keep' }], defaultPermissionModeByAgent: { claude: 'default' } } } });
    if (record.definition.kind !== 'legacy') throw new Error('Expected a captured compatibility source');
    const transferControl = { status: 'present', revision: 1, content: { t: 'plain', v: { v: 1, phase: 'active',
      sourceSettingsVersion: 5, migratedLogicalRevision: 0, inventory: [] } } };
    vi.spyOn(axios, 'get').mockImplementation(async url => {
      const path = new URL(String(url)).pathname;
      if (path === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 0 } };
      if (path === '/v1/account/encryption/currentness') return { status: 200, data: { mode: 'plain', version: 1,
        contentKeyFingerprint: null, signingKeyFingerprint: null, updatedAt: 0 } };
      if (path === '/v2/account/settings') return { status: 200, data: { version: 5, content: { t: 'plain', v: {} } } };
      if (path === PROFILE_REFERENCE_GUARD_ROUTE_V1) return { status: 200, data: { status: 'ready', revision: 4 } };
      if (path === PROFILE_TRANSFER_ROUTE_V1) return { status: 200, data: transferControl };
      if (path === PROFILE_ROWS_ROUTE_V1) return { status: 200, data: { status: 'listed', rows: [{ id: record.id,
        revision: 3, content: { t: 'plain', v: record } }], nextCursor: null, complete: true, diagnostics: [],
        referenceGuardRevision: 4, transferControl } };
      if (path === '/v1/artifacts') return { status: 200, data: artifactListResponse(String(url), []) };
      throw new Error(`unexpected_profile_clone_get:${path}`);
    });
    let saved: unknown;
    vi.spyOn(axios, 'post').mockImplementation(async (url, body: unknown) => {
      expect(new URL(String(url)).pathname).toBe(PROFILE_RECORDS_ROUTE_V1);
      saved = ProfileRowMutationV1Schema.parse(body);
      return { status: 200, data: { status: 'updated', revision: 0, cursor: 5, referenceGuardRevision: 5 } };
    });
    const executor = createActionExecutor(createCliActionDeps({ token, credentials: { token, encryption: null },
      sessionId: 'cli-global', mode: 'plain', ctx: null, serverId: 'profile-home', serverHttpBaseUrl: 'https://profile-home.test' }));
    expect(await executor.execute('launch_profiles.duplicate', { id: record.id, expectedRevision: 3,
      newProfileId: 'login-copy', name: 'Copy', now: 20 }, { serverId: 'profile-home', surface: 'cli', bypassApprovals: true }))
      .toMatchObject({ ok: true, result: { status: 'updated', id: 'login-copy', revision: 0 } });
    expect(saved).toMatchObject({ operation: 'clone-legacy', expectedRevision: 'absent',
      legacyCloneSource: { id: record.id, revision: 3 }, content: { t: 'plain', v: { id: 'login-copy', enabled: false,
        secretBindings: { MASKED: null }, definition: { kind: 'legacy', profile: { ...record.definition.profile,
          id: 'login-copy', name: 'Copy', isBuiltIn: false, createdAt: 20, updatedAt: 20 } } } } });
  });
  it('acknowledges null selection only after its canonical memory CAS without demanding a Profile catalog', async () => {
    const token = `header.${Buffer.from(JSON.stringify({ sub: 'profiles-account' })).toString('base64url')}.signature`;
    let selected: string | null = 'other-profile';
    let revision = 2;
    const memoryUrl = `https://profile-home.test${AUTHORING_MEMORY_ROUTE_V1}/lastUsedProfile`;
    vi.spyOn(axios, 'get').mockImplementation(async url => {
      if (String(url) === 'https://profile-home.test/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 0 } };
      if (String(url) === 'https://profile-home.test/v2/account/settings') return { status: 200,
        data: { version: 5, content: { t: 'plain', v: {} } } };
      if (String(url) === memoryUrl) return { status: 200, data: { status: 'present', revision,
        content: { t: 'plain', v: selected } } };
      throw new Error(`unexpected_null_selection_get:${url}`);
    });
    const memoryPost = vi.spyOn(axios, 'post').mockImplementation(async (url, body: unknown) => {
      expect(String(url)).toBe(memoryUrl);
      const mutation = AuthoringMemoryMutationRequestV1Schema.parse(body);
      expect(mutation.expectedRevision).toBe(revision);
      expect(mutation.content).toEqual({ t: 'plain', v: null });
      selected = null; revision += 1;
      return { status: 200, data: { status: 'updated', revision, cursor: revision } };
    });
    const executor = createActionExecutor(createCliActionDeps({ token, credentials: { token, encryption: null },
      sessionId: 'cli-global', mode: 'plain', ctx: null, serverId: 'profile-home', serverHttpBaseUrl: 'https://profile-home.test' }));
    expect(await executor.execute('launch_profiles.select', { id: null },
      { serverId: 'profile-home', surface: 'cli', bypassApprovals: true }))
      .toMatchObject({ ok: true, result: { status: 'selected', id: null } });
    expect(selected).toBeNull();
    const acknowledgedRevision = revision;
    memoryPost.mockResolvedValueOnce({ status: 409, data: { status: 'conflict', revision: revision + 1 } });
    expect(await executor.execute('launch_profiles.select', { id: null },
      { serverId: 'profile-home', surface: 'cli', bypassApprovals: true }))
      .toMatchObject({ ok: true, result: { status: 'unavailable', reason: 'authoring_memory_revision_conflict' } });
    expect(revision).toBe(acknowledgedRevision);
    expect(memoryPost).toHaveBeenCalledTimes(2);
  });
  it('returns built-ins with unavailable coverage when the private Profile catalog is incomplete', async () => {
    const token = `header.${Buffer.from(JSON.stringify({ sub: 'profiles-account' })).toString('base64url')}.signature`;
    vi.spyOn(axios, 'get').mockImplementation(async url => {
      const path = new URL(String(url)).pathname;
      if (path === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 0 } };
      if (path === '/v1/account/encryption/currentness') return { status: 200, data: { mode: 'plain', version: 1,
        contentKeyFingerprint: null, signingKeyFingerprint: null, updatedAt: 0 } };
      if (path === '/v2/account/settings') return { status: 200, data: { version: 5, content: { t: 'plain', v: {} } } };
      if (path === PROFILE_REFERENCE_GUARD_ROUTE_V1) return { status: 200, data: { status: 'ready', revision: 4 } };
      if (path === PROFILE_TRANSFER_ROUTE_V1) return { status: 200, data: { status: 'absent' } };
      if (path === PROFILE_ROWS_ROUTE_V1) return { status: 200, data: { status: 'listed', rows: [],
        nextCursor: null, complete: false, diagnostics: [], referenceGuardRevision: 4, transferControl: { status: 'absent' } } };
      if (path === '/v1/account/authoring-memory/lastUsedProfile') return { status: 200, data: { status: 'absent' } };
      throw new Error(`unexpected_incomplete_profile_get:${path}`);
    });
    const post = vi.spyOn(axios, 'post').mockRejectedValue(new Error('unexpected_incomplete_profile_write'));
    const executor = createActionExecutor(createCliActionDeps({ token, credentials: { token, encryption: null },
      sessionId: 'cli-global', mode: 'plain', ctx: null, serverId: 'profile-home', serverHttpBaseUrl: 'https://profile-home.test' }));
    const result = await executor.execute('sessions.spawn.profiles.list', {},
      { serverId: 'profile-home', surface: 'cli', bypassApprovals: true });
    expect(result.ok ? true : result).toBe(true);
    const builtIns = listBuiltInSessionPresets().map(({ id }) => ({ id, isBuiltIn: true }));
    expect(result).toMatchObject({ ok: true, result: { items: builtIns, coverage: 'unavailable', truncated: false } });
    expect(post).not.toHaveBeenCalled();
  });
  it('filters configured ACP profiles before limiting the CLI inventory', async () => {
    const backendTargetKey = 'agent:happier.agent.custom-acp/custom-acp:definition:review';
    const token = `header.${Buffer.from(JSON.stringify({ sub: 'profiles-account' })).toString('base64url')}.signature`;
    const rows = [false, true].map(compatible => {
      const id = compatible ? 'compatible' : 'incompatible';
      const profile = { v: SESSION_PRESET_BODY_VERSION, id, name: compatible ? '01 Compatible' : '00 Incompatible',
        compatibilityByTargetKey: { [backendTargetKey]: compatible }, createdAt: 1, updatedAt: 1 };
      const record = ProfileRecordV1Schema.parse({ v: 1, id, enabled: true, promptStack: [], secretBindings: {},
        definition: { kind: 'inline', profile } });
      return { id, revision: 3, content: { t: 'plain', v: record } };
    });
    const transferControl = { status: 'present', revision: 1, content: { t: 'plain', v: { v: 1, phase: 'active',
      sourceSettingsVersion: 5, migratedLogicalRevision: 5,
      inventory: rows.map(({ id, revision }) => ({ kind: 'account_row', id, revision })) } } };
    vi.spyOn(axios, 'get').mockImplementation(async url => {
      const path = new URL(String(url)).pathname;
      if (path === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 0 } };
      if (path === '/v1/account/encryption/currentness') return { status: 200, data: { mode: 'plain', version: 1,
        contentKeyFingerprint: null, signingKeyFingerprint: null, settingsVersion: 5, updatedAt: 0 } };
      if (path === '/v2/account/settings') return { status: 200, data: { version: 5, content: { t: 'plain', v: {} } } };
      if (path === PROFILE_REFERENCE_GUARD_ROUTE_V1) return { status: 200, data: { status: 'ready', revision: 4 } };
      if (path === PROFILE_TRANSFER_ROUTE_V1) return { status: 200, data: transferControl };
      if (path === PROFILE_ROWS_ROUTE_V1) return { status: 200, data: { status: 'listed', rows, nextCursor: null,
        complete: true, diagnostics: [], referenceGuardRevision: 4, transferControl } };
      if (path === '/v1/account/authoring-memory/lastUsedProfile') return { status: 200, data: { status: 'absent' } };
      if (path === '/v1/artifacts') return { status: 200, data: artifactListResponse(String(url), []) };
      throw new Error(`unexpected_profile_get:${path}`);
    });
    const credentials = { token, encryption: null };
    expect(await bootstrapAccountSettingsContext({ credentials, mode: 'blocking' })).toMatchObject({ source: 'network' });
    const deps = createCliActionDeps({ token, credentials,
      sessionId: 'cli-global', mode: 'plain', ctx: null, serverId: 'profile-home', serverHttpBaseUrl: 'https://profile-home.test' });
    await expect(deps.spawnProfilesList?.({ backendTargetKey, limit: 1 })).resolves.toMatchObject({
      items: [{ id: 'compatible' }], totalCount: listBuiltInSessionPresets().length + 1, truncated: true,
    });
  });

  it('changes only the desired favorite preference against the admitted current Settings winner', async () => {
    const token = `header.${Buffer.from(JSON.stringify({ sub: 'profiles-account' })).toString('base64url')}.signature`;
    const post = vi.spyOn(axios, 'post').mockResolvedValue({ status: 200, data: { success: true, version: 6 } });
    vi.spyOn(axios, 'get').mockImplementation(async url => {
      if (String(url).endsWith('/v1/account/encryption')) return { status: 200, data: { mode: 'plain', updatedAt: 0 } };
      if (String(url).endsWith('/v1/account/encryption/currentness')) return { status: 200, data: { mode: 'plain', version: 1,
        contentKeyFingerprint: null, signingKeyFingerprint: null, updatedAt: 0 } };
      if (String(url).endsWith('/v2/account/settings')) return { status: 200, data: { version: 5,
        content: { t: 'plain', v: { favoriteProfiles: ['kept'], profileEnabledById: { kept: false }, futurePreference: { keep: true } } } } };
      throw new Error(`unexpected_favorite_get:${url}`);
    });
    const executor = createActionExecutor(createCliActionDeps({ token, credentials: { token, encryption: null },
      sessionId: 'cli-global', mode: 'plain', ctx: null, serverId: 'profile-home', serverHttpBaseUrl: 'https://profile-home.test' }));
    const favoriteResult = await executor.execute('launch_profiles.favorite.set', { id: 'private', favorite: true },
      { serverId: 'profile-home', surface: 'cli', bypassApprovals: true });
    expect(favoriteResult.ok ? true : favoriteResult).toBe(true);
    expect(favoriteResult)
      .toMatchObject({ ok: true, result: { status: 'updated', id: 'private', favorite: true } });
    expect(post.mock.calls.at(-1)?.[1]).toMatchObject({ expectedVersion: 5, content: { t: 'plain', v: {
      favoriteProfiles: ['private', 'kept'], profileEnabledById: { kept: false }, futurePreference: { keep: true },
    } } });
  });
  it.each([
    ['built-in', 'refresh cancelled'],
    ['built-in', 'refresh unavailable'],
    ['favorite', 'refresh unavailable'],
    ['built-in', 'write conflict'],
    ['favorite', 'write refused'],
  ] as const)('settles the %s preference when the %s', async (preference, scenario) => {
    const token = `header.${Buffer.from(JSON.stringify({ sub: 'profiles-account' })).toString('base64url')}.signature`;
    const credentials = { token, encryption: null };
    const serverHttpBaseUrl = 'https://profile-home.test';
    const initial = { favoriteProfiles: ['kept'] };
    const transferControl = { status: 'absent' };
    const operation = createInvocationSavedSecretOperationContextV1({ credentials, serverHttpBaseUrl,
      snapshot: { source: 'network', rawSettings: initial, settings: accountSettingsParse(initial),
        settingsVersion: 5, loadedAtMs: 1, scopeKey: resolveAccountSettingsScopeKey(credentials), settingsSecretsReadKeys: [] },
      isCurrent: async () => true });
    const cancellation = new AbortController();
    let acknowledged = false;
    let refreshAttempted = false;
    let settingsReadSignal: Pick<AbortSignal, 'aborted'> | undefined;
    const get = vi.spyOn(axios, 'get').mockImplementation(async (url, config) => {
      const home = new URL(String(url));
      expect(home.origin).toBe(serverHttpBaseUrl);
      if (home.pathname === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 0 } };
      if (home.pathname === '/v1/account/encryption/currentness') return { status: 200, data: { mode: 'plain', version: 1,
        contentKeyFingerprint: null, signingKeyFingerprint: null, updatedAt: 0 } };
      if (home.pathname === PROFILE_REFERENCE_GUARD_ROUTE_V1) return { status: 200, data: { status: 'ready', revision: 4 } };
      if (home.pathname === PROFILE_TRANSFER_ROUTE_V1) return { status: 200, data: transferControl };
      if (home.pathname === PROFILE_ROWS_ROUTE_V1) return { status: 200, data: { status: 'listed', rows: [], nextCursor: null,
        complete: true, diagnostics: [], referenceGuardRevision: 4, transferControl } };
      if (home.pathname === '/v1/artifacts') return { status: 200, data: artifactListResponse(String(url), []) };
      expect(home.pathname).toBe('/v2/account/settings');
      if (!acknowledged) return { status: 200, data: { version: 5, content: { t: 'plain', v: initial } } };
      refreshAttempted = true;
      if (scenario === 'refresh unavailable') {
        return { status: 503, data: { error: 'unavailable' } };
      }
      settingsReadSignal = config?.signal;
      cancellation.abort();
      return { status: 200, data: { version: 6,
        content: { t: 'plain', v: { ...initial, profileEnabledById: { 'azure-openai': false } } } } };
    });
    const post = vi.spyOn(axios, 'post').mockImplementation(async url => {
      expect(String(url)).toBe(`${serverHttpBaseUrl}/v2/account/settings`);
      if (scenario === 'write conflict') {
        return { status: 409, data: { success: false, error: 'version-mismatch', currentVersion: 6,
          currentContent: { t: 'plain', v: initial } } };
      }
      if (scenario === 'write refused') {
        return { status: 400, data: { success: false, error: 'invalid', reason: 'tooLarge' } };
      }
      acknowledged = true;
      return { status: 200, data: { success: true, version: 6 } };
    });
    const executor = createActionExecutor(createCliActionDeps({ token, credentials, sessionId: 'cli-global', mode: 'plain', ctx: null,
      serverId: 'profile-home', serverHttpBaseUrl, savedSecretOperationContext: operation }));
    const context = { serverId: 'profile-home', surface: 'cli', bypassApprovals: true, signal: cancellation.signal } as const;
    const result = preference === 'built-in'
      ? await executor.execute('launch_profiles.enabled.set',
        { subject: { kind: 'builtin', id: 'azure-openai' }, enabled: false, expectedSettingsVersion: 5 }, context)
      : await executor.execute('launch_profiles.favorite.set', { id: 'private', favorite: true }, context);
    expect(post).toHaveBeenCalledTimes(1);
    expect(operation.readSnapshot()?.settingsVersion).toBe(5);
    if (scenario === 'write conflict') {
      expect(refreshAttempted).toBe(false);
      expect(result).toMatchObject({ ok: true, result: { status: 'conflict', id: 'azure-openai', revision: 6 } });
    } else if (scenario === 'write refused') {
      expect(refreshAttempted).toBe(false);
      expect(result).toMatchObject({ ok: false });
    } else {
      expect(refreshAttempted, JSON.stringify({ result, requests: get.mock.calls.map(([url]) => url) })).toBe(true);
      if (scenario === 'refresh cancelled') expect(settingsReadSignal?.aborted).toBe(true);
      expect(result).toMatchObject({ ok: true, result: preference === 'built-in'
        ? { status: 'preference-updated', id: 'azure-openai', enabled: false, settingsVersion: 6 }
        : { status: 'updated', id: 'private', favorite: true } });
    }
  });
  it('uses the captured Home row and binds a SavedSecret revision in the same CAS', async () => {
    const token = `header.${Buffer.from(JSON.stringify({ sub: 'profiles-account' })).toString('base64url')}.signature`;
    const record = { v: 1, id: 'private', enabled: false, promptStack: [], secretBindings: { EXISTING: 'secret-kept' },
      definition: { kind: 'inline', profile: { v: SESSION_PRESET_BODY_VERSION, id: 'private', name: 'Private', createdAt: 1, updatedAt: 1,
        extraEnvironmentVariables: [], defaultPermissionModeByTargetKey: {}, defaultPersistenceModeByTargetKey: {}, compatibilityByTargetKey: {} } } };
    const transferControl = { status: 'present', revision: 1, content: { t: 'plain', v: { v: 1, phase: 'active',
      sourceSettingsVersion: 5, migratedLogicalRevision: 0, inventory: [] } } };
    vi.spyOn(globalThis, 'fetch').mockImplementation(async input => {
      const path = new URL(input instanceof Request ? input.url : String(input)).pathname;
      if (path === '/v1/features/authenticated') return Response.json(FeaturesResponseSchema.parse({
        features: { teams: { enabled: true } }, capabilities: {},
      }));
      throw new Error(`unexpected_saved_secret_fetch:${path}`);
    });
    vi.spyOn(axios, 'get').mockImplementation(async (url) => {
      expect(String(url)).toMatch(/^https:\/\/profile-home\.test\//);
      const path = new URL(String(url)).pathname;
      if (path === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 0 } };
      if (path === '/v1/account/encryption/currentness') return { status: 200, data: { mode: 'plain', version: 1,
        contentKeyFingerprint: null, signingKeyFingerprint: null, updatedAt: 0 } };
      if (path === PROFILE_REFERENCE_GUARD_ROUTE_V1) return { status: 200, data: { status: 'ready', revision: 4 } };
      if (path === PROFILE_TRANSFER_ROUTE_V1) return { status: 200, data: transferControl };
      if (path === '/v2/account/settings') return { status: 200, data: { version: 5, content: { t: 'plain', v: {} } } };
      if (path === PROFILE_ROWS_ROUTE_V1) return { status: 200, data: { status: 'listed',
        rows: [{ id: record.id, revision: 3, content: { t: 'plain', v: record } }], nextCursor: null,
        complete: true, diagnostics: [], referenceGuardRevision: 4, transferControl } };
      if (path === '/v1/artifacts') return { status: 200, data: artifactListResponse(String(url), []) };
      if (path === '/v1/account/saved-secrets/resources/materials') return { status: 200,
        data: SavedSecretResourceMaterialsResponseV1Schema.parse({ resources: [{ resourceId: 'secret-selected', encryptionMode: 'plain',
          entry: { ref: 'happier:shared-secret:v1:secret-selected', source: 'shared_resource', relationship: 'owner', name: 'Selected',
            kind: 'token', revision: 7, materialStatus: 'ready', capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true } },
          storedContent: { t: 'plain', v: { v: 1, name: 'Selected', kind: 'token', value: 'selected-boundary-value' } }, recipientEnvelope: null }] }) };
      throw new Error(`unexpected_profile_get:${path}`);
    });
    const post = vi.spyOn(axios, 'post').mockImplementation(async (url, body: unknown) => {
      const path = new URL(String(url)).pathname;
      if (path === PROFILE_RECORD_READ_ROUTE_V1) {
        expect(ProfileRowReadRequestV1Schema.parse(body)).toEqual({ id: record.id, includeTransferControl: true });
        return { status: 200, data: ProfileRowReadWithTransferV1Schema.parse({
          row: { status: 'present', revision: 3, content: { t: 'plain', v: record } }, transferControl,
        }) };
      }
      expect(path).toBe(PROFILE_RECORDS_ROUTE_V1);
      return { status: 200, data: { status: 'updated', revision: 4, cursor: 4, referenceGuardRevision: 5 } };
    });
    const executor = createActionExecutor(createCliActionDeps({ token, credentials: { token, encryption: null },
      sessionId: 'cli-global', mode: 'plain', ctx: null, serverId: 'profile-home', serverHttpBaseUrl: 'https://profile-home.test' }));
    const context = { serverId: 'profile-home', surface: 'cli' as const, bypassApprovals: true };
    const readResult = await executor.execute('launch_profiles.read', { id: 'private' }, context);
    expect(readResult.ok ? true : readResult).toBe(true);
    expect(readResult)
      .toMatchObject({ ok: true, result: { status: 'present', revision: 3, record: { enabled: false } } });
    const bindingResult = await executor.execute('launch_profiles.secrets.select', { id: 'private', expectedRevision: 3, envName: 'TOKEN',
      selection: { kind: 'resource', resourceId: 'secret-selected', expectedResourceRevision: 7 } }, context);
    expect(bindingResult, JSON.stringify(bindingResult))
      .toMatchObject({ ok: true, result: { status: 'updated', id: 'private', revision: 4 } });
    const [mutationUrl, mutationBody] = post.mock.calls.at(-1) ?? [];
    expect(mutationUrl).toBe(`https://profile-home.test${PROFILE_RECORDS_ROUTE_V1}`);
    expect(ProfileRowMutationV1Schema.parse(mutationBody)).toMatchObject({
      id: 'private', expectedRevision: 3, content: { t: 'plain', v: { ...record,
        secretBindings: { EXISTING: 'secret-kept', TOKEN: 'happier:shared-secret:v1:secret-selected' } } },
      savedSecretRevisions: [{ resourceId: 'secret-selected', expectedRevision: 7 }],
    });
  });
  it('creates a Role, a Workflow and a launch profile for the named Team, and passes the Home’s refusal on', async () => {
    const token = `header.${Buffer.from(JSON.stringify({ sub: 'profiles-account' })).toString('base64url')}.signature`;
    const owner = { kind: 'team', teamId: 'release' } as const;
    vi.spyOn(axios, 'get').mockImplementation(async url => {
      const path = new URL(String(url)).pathname;
      if (path === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 0 } };
      if (path === '/v1/account/encryption/currentness') return { status: 200, data: { mode: 'plain', version: 1,
        contentKeyFingerprint: null, signingKeyFingerprint: null, updatedAt: 0 } };
      if (path === '/v2/account/settings') return { status: 200, data: { version: 5, content: { t: 'plain', v: {} } } };
      if (path === '/v1/features') return { status: 200, data: { features: {}, capabilities: {} } };
      if (path === '/v1/artifacts') return { status: 200, data: artifactListResponse(String(url), []) };
      return { status: 404, data: { error: 'Artifact not found' } };
    });
    let refuse = false;
    const created: unknown[] = [];
    vi.spyOn(axios, 'post').mockImplementation(async (url, body: unknown) => {
      expect(new URL(String(url)).pathname).toBe('/v1/artifacts');
      if (!body || typeof body !== 'object' || !('id' in body)) throw new Error('invalid_artifact_create_fixture');
      if (refuse) return { status: 403, data: { error: 'artifact_access_forbidden' } };
      created.push(body);
      // Home answers a create with the row it stored.
      return { status: 200, data: { ...body, encryptionMode: 'plain', headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1,
        owner, access: 'admin', canManageGrants: true, canDelete: true } };
    });
    // Each CLI command opens its own Account settings, so each gets its own executor.
    const executor = () => createActionExecutor(createCliActionDeps({ token, credentials: { token, encryption: null },
      sessionId: 'cli-global', mode: 'plain', ctx: null, resolveServerFeaturesSnapshot: () => ({ status: 'ready', provenance: 'authenticated',
        features: FeaturesResponseSchema.parse({ features: { workflows: { enabled: true } }, capabilities: {} }) }), serverId: 'profile-home', serverHttpBaseUrl: 'https://profile-home.test' }));
    const context = { serverId: 'profile-home', surface: 'cli', bypassApprovals: true } as const;
    const requests = [
      ['roles.create', { owner, role: { name: 'Release lead', instructions: roleInstructionsFromTextV1('Lead the release'), runsAs: { kind: 'session' },
        workspaceWrites: 'deny', secondOpinion: 'off', canDelegateToOtherRoles: true, enabled: true } }],
      ['workflow.definition.create', { owner, definitionId: '11111111-1111-4111-8111-111111111111', metadata: { title: 'Release' },
        definition: { version: 1, inputs: [], defaults: {}, blocks: [{ kind: 'wait', id: 'review', document: { text: 'Review', references: [], attachments: [] } }] } }],
      ['launch_profiles.create', { owner, expectedRevision: 'absent', profile: { v: SESSION_PRESET_BODY_VERSION, id: 'team-preset', name: 'Team preset', createdAt: 1, updatedAt: 1 } }],
    ] as const;
    for (const [action, input] of requests) {
      const result = await executor().execute(action, input, context);
      expect(result, JSON.stringify(result)).toMatchObject({ ok: true });
    }
    expect(created).toEqual(requests.map(() => expect.objectContaining({ owner })));
    refuse = true;
    for (const [action, input] of requests) {
      // Workflow Actions have their own published code for a refused access.
      expect(await executor().execute(action, input, context), action).toMatchObject({ ok: false,
        errorCode: action === 'workflow.definition.create' ? 'run_access_denied' : 'artifact_access_forbidden' });
    }
  });
  it('publishes the canonical private row without copying private metadata into the Artifact or writing a Settings mirror', async () => {
    const token = `header.${Buffer.from(JSON.stringify({ sub: 'profiles-account' })).toString('base64url')}.signature`;
    const record = { v: 1, id: 'private', enabled: false, secretBindings: {},
      promptStack: [{ id: 'private-stack', ref: { kind: 'doc', artifactId: 'private-doc' }, enabled: true, placement: 'system_append' }],
      definition: { kind: 'inline', profile: { v: SESSION_PRESET_BODY_VERSION, id: 'private', name: 'Private', createdAt: 1, updatedAt: 1,
        extraEnvironmentVariables: [], defaultPermissionModeByTargetKey: {}, defaultPersistenceModeByTargetKey: {}, compatibilityByTargetKey: {} } } };
    const artifactRows = new Map<string, Readonly<Record<string, unknown>>>();
    vi.spyOn(axios, 'get').mockImplementation(async url => {
      const path = new URL(String(url)).pathname;
      if (path === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 0 } };
      if (path === '/v1/account/encryption/currentness') return { status: 200, data: { mode: 'plain', version: 1,
        contentKeyFingerprint: null, signingKeyFingerprint: null, updatedAt: 0 } };
      if (path === '/v2/account/settings') return { status: 200, data: { version: 5, content: { t: 'plain', v: {} } } };
      if (path === PROFILE_REFERENCE_GUARD_ROUTE_V1) return { status: 200, data: { status: 'ready', revision: 4 } };
      if (path === PROFILE_TRANSFER_ROUTE_V1) return { status: 200, data: { status: 'absent' } };
      if (path === PROFILE_ROWS_ROUTE_V1) return { status: 200, data: { status: 'listed', rows: [{ id: record.id, revision: 3,
        content: { t: 'plain', v: record } }], nextCursor: null, complete: true, diagnostics: [], referenceGuardRevision: 4,
        transferControl: { status: 'absent' } } };
      if (path === '/v1/artifacts') return { status: 200, data: artifactListResponse(String(url), [...artifactRows.values()]) };
      if (path.startsWith('/v1/artifacts/')) {
        const row = artifactRows.get(decodeURIComponent(path.slice('/v1/artifacts/'.length)));
        if (row) return { status: 200, data: row };
      }
      throw new Error(`unexpected_publish_get:${path}`);
    });
    let artifactId: string | undefined;
    const post = vi.spyOn(axios, 'post').mockImplementation(async (url, body: unknown) => {
      const path = new URL(String(url)).pathname;
      if (path === '/v1/artifacts') {
        if (!body || typeof body !== 'object' || !('id' in body) || typeof body.id !== 'string') throw new Error('invalid_artifact_create_fixture');
        artifactId = body.id;
        artifactRows.set(body.id, { ...body, ownerAccountId: 'profiles-account', access: 'owner', encryptionMode: 'plain',
          publicAudience: 'none', headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 });
        return { status: 200, data: { id: artifactId, headerVersion: 1, bodyVersion: 1 } };
      }
      if (path === PROFILE_RECORDS_ROUTE_V1) return { status: 200,
        data: { status: 'updated', revision: 4, cursor: 4, referenceGuardRevision: 5 } };
      throw new Error(`unexpected_publish_post:${path}`);
    });
    const executor = createActionExecutor(createCliActionDeps({ token, credentials: { token, encryption: null },
      sessionId: 'cli-global', mode: 'plain', ctx: null, serverId: 'profile-home', serverHttpBaseUrl: 'https://profile-home.test' }));
    const result = await executor.execute('launch_profiles.publish', { profileId: 'private' },
      { serverId: 'profile-home', surface: 'cli', bypassApprovals: true });
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { artifactId } });
    expect(artifactId).toBeTypeOf('string');
    expect(post.mock.calls.find(([url]) => new URL(String(url)).pathname === PROFILE_RECORDS_ROUTE_V1)?.[1])
      .toMatchObject({ id: 'private', expectedRevision: 3, content: { t: 'plain', v: { ...record,
        definition: { kind: 'artifact', artifactId } } } });
    expect(post.mock.calls.some(([url]) => new URL(String(url)).pathname === '/v2/account/settings')).toBe(false);
    const created = post.mock.calls.find(([url]) => new URL(String(url)).pathname === '/v1/artifacts')?.[1];
    if (!created || typeof created !== 'object' || !('body' in created) || typeof created.body !== 'string') throw new Error('artifact_create_receipt_missing');
    const openedBody = decodePlainArtifactStoredContent(created.body);
    expect(openedBody).toMatchObject({ body: expect.any(String) });
    expect(JSON.stringify(openedBody)).not.toContain('private-stack');
    expect(JSON.stringify(openedBody)).not.toContain('private-doc');
  });
});
