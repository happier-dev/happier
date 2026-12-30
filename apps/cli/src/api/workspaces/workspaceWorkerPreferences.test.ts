import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import axios, { AxiosHeaders } from 'axios';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildWorkspaceExecutionConfigRowIdV1, WORKSPACE_EXECUTION_CONFIG_ROUTE_V1, WorkspaceExecutionConfigMutationRequestV1Schema,
  WorkspaceExecutionConfigReadRequestV1Schema } from '@happier-dev/protocol/workspaces/workspaceExecutionConfigRowV1';
import { createAccountServerWorkspaceWorkerPreferenceClient } from './workspaceWorkerPreferences';
import { AccountSettingsSchema } from '@happier-dev/protocol';
import { createAccountScopedCryptoMaterialSnapshotV1, resolveAccountContentSecretKey } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { sealWorkspaceExecutionConfigContentV1 } from '@happier-dev/protocol/workspaces/workspaceExecutionConfigClientV1';
import { resolveCliAccountScopedCryptoMaterial } from '@/auth/accountScopedCryptoMaterial';
import { createAutomationAccountEncryptionMaterialSnapshotV1 } from '@/plugins/runtime/automations/automationAccountCurrentness';
import type { StoredCredentials } from '@/persistence';
import { createInvocationSavedSecretOperationContextV1 } from "@/settings/secrets/savedSecretOperationContext";
import { clearActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { resolveAccountSettingsScopeKeyForToken } from '@/settings/accountSettings/accountSettingsScopeKey';
import { createAccountServerActionDeps } from '@/api/accountServerActionDeps';
import { createExternalActionHeaderRefusalError, refuseExternalActionHeaders } from '@/api/externalActionHeaderRefusal';
import { assertActionOutputContract } from '@/testkit/actionOutputContract';
import { createAccountEncryptionCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import { computeAccountEncryptionMigrateKeyFingerprintV1, convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import { deriveAccountXWingSeedV1 } from '@happier-dev/protocol/crypto/keyDerivation';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';

const workspace = { serverId: 'home-a', refId: 'checkout-a' };
const preference = { enabled: false as const, unavailable: 'ask' as const, allowAdHoc: false, scriptOverrides: {} };
const input = {
  token: 'account-token', credentials: { token: 'account-token', encryption: null }, serverHttpBaseUrl: 'https://captured-home.test',
  context: { surface: 'cli' as const, serverId: 'home-a' }, actionId: 'projects.worker.preferences.set',
  resolveRequestHeaders: () => ({ Authorization: 'Bearer account-token' }),
};
const response = (data: unknown, status = 200) => ({ data, status, statusText: 'OK', headers: {}, config: { headers: new AxiosHeaders() } });
afterEach(() => vi.restoreAllMocks());

describe('captured Account workspace preference carrier', () => {
  it.each(['projects.worker.preferences.reset',
    'projects.service.placement.get', 'projects.service.placement.set'] as const)(
    'emits the registered %s contract through the real Account carrier and config projection', async actionId => {
    let row: unknown = { t: 'plain', v: { ...preference, services: {} } };
    let revision = 1;
    vi.spyOn(axios, 'request').mockImplementation(async config => {
      if (config.url?.endsWith('/v1/account/encryption/currentness')) return response(createAccountEncryptionCurrentnessFixture());
      if (config.url?.endsWith('/read')) return response(row === null ? { status: 'absent' }
        : { status: 'present', revision, content: row });
      if (!config.url?.endsWith('/mutate')) throw new Error(`Unexpected HTTP ${config.url}`);
      row = WorkspaceExecutionConfigMutationRequestV1Schema.parse(config.data).content;
      return response({ status: 'updated', revision: ++revision, cursor: revision });
    });
    // Actual placement has no accepted checkout rows; this is unavailable, not fabricated custody.
    vi.spyOn(axios, 'post').mockResolvedValue(response({ status: 'listed', coverage: 'complete', rows: [] }));
    vi.spyOn(axios, 'get').mockResolvedValue(response([]));
    const producer = createAccountServerActionDeps({ token: input.token,
      credentials: { token: input.token, encryption: null }, serverId: workspace.serverId,
      serverHttpBaseUrl: input.serverHttpBaseUrl }).projectWorkerAction!;
    const serviceName = '服务🚀'.repeat(400);
    const actionInput = actionId === 'projects.worker.preferences.reset' ? { workspace, expectedRevision: 1, expected: { kind: 'value', value: preference } }
      : actionId === 'projects.service.placement.get' ? { workspace, serviceName }
      : { workspace, serviceName, expectedRevision: 1, expected: { kind: 'absent' },
        value: { runsOn: { kind: 'workers', destination: { kind: 'machine', machineId: 'worker-世界' } }, unavailable: 'fail' } };
    const output = await producer({ actionId, input: actionInput, context: input.context });
    assertActionOutputContract(actionId, output);
    expect(output).toMatchObject({ status: actionId.endsWith('.get') ? 'ready'
      : actionId === 'projects.worker.preferences.reset' ? 'unchanged' : 'applied' });
  });
  it('awaits requester HTTP authorization and keeps invocation settings independent of daemon Account retirement', async () => {
    let current = true;
    const credentials = { token: 'bob', encryption: null };
    const operationContext = createInvocationSavedSecretOperationContextV1({ credentials,
      snapshot: { source: 'network', settings: AccountSettingsSchema.parse({}), settingsVersion: 1, loadedAtMs: 1,
        scopeKey: resolveAccountSettingsScopeKeyForToken(credentials.token), settingsSecretsReadKeys: [] },
      serverHttpBaseUrl: input.serverHttpBaseUrl, isCurrent: async () => current });
    const request = vi.spyOn(axios, 'request').mockImplementation(async config => {
      expect(config.headers?.['x-requester-proof']).toBe('bob-proof');
      expect(config.headers?.Authorization).toBeUndefined();
      return response(config.url?.endsWith('/v1/account/encryption/currentness') ? createAccountEncryptionCurrentnessFixture()
        : { status: 'present', revision: 1, content: { t: 'plain', v: { ...preference, allowAdHoc: true, services: {} } } });
    });
    const client = await createAccountServerWorkspaceWorkerPreferenceClient({ ...input, credentials, token: credentials.token,
      operationContext, resolveRequestHeaders: async () => ({ 'x-requester-proof': 'bob-proof' }) });
    expect(client).not.toBeNull();
    clearActiveAccountSettingsSnapshot();
    expect(await client!.get({ workspace })).toMatchObject({ status: 'ready', preference: { allowAdHoc: true } });
    current = false;
    const requestsBeforeRetirement = request.mock.calls.length;
    expect(await client!.get({ workspace })).toEqual({ status: 'unavailable' });
    expect(request.mock.calls.length).toBe(requestsBeforeRetirement);
  });

  it.each([
    { operation: 'read', source: 'home', status: 401, code: 'invalid_token' },
    { operation: 'mutate', source: 'home', status: 403, code: 'credential_scope_denied' },
    { operation: 'read', source: 'headers', status: null, code: 'signing_key_missing' },
    { operation: 'mutate', source: 'headers', status: null, code: 'signing_key_missing' },
  ] as const)('preserves a $source refusal of $operation without recovering an acknowledgement', async ({ operation, source, status, code }) => {
    const rowRequests: string[] = [];
    vi.spyOn(axios, 'request').mockImplementation(async (config) => {
      if (config.url?.endsWith('/encryption/currentness')) return response(createAccountEncryptionCurrentnessFixture());
      const requestOperation = config.url!.endsWith('/mutate') ? 'mutate' : 'read';
      rowRequests.push(requestOperation);
      if (requestOperation === operation && status !== null) return response({ error: code }, status);
      return response({ status: 'absent' });
    });
    const client = await createAccountServerWorkspaceWorkerPreferenceClient({
      ...input,
      resolveRequestHeaders(request) {
        if (source === 'headers' && request.path === `${WORKSPACE_EXECUTION_CONFIG_ROUTE_V1}/${operation}`) {
          throw createExternalActionHeaderRefusalError(refuseExternalActionHeaders(code));
        }
        return input.resolveRequestHeaders();
      },
    });
    expect(client).not.toBeNull();
    const result = operation === 'read' ? client!.get({ workspace }) : client!.set({
      workspace, expectedRevision: 'absent', expected: { kind: 'absent' }, next: { ...preference, allowAdHoc: true },
    });
    await expect(result).rejects.toMatchObject(source === 'home' ? { errorCode: code, effectAttempted: false }
      : { failureCause: { errorCode: code }, effectAttempted: false });
    expect(rowRequests).toEqual([
      ...(operation === 'mutate' ? ['read'] : []),
      ...(source === 'home' ? [operation] : []),
    ]);
  });

  it('keeps Plain keyless, addresses the exact checkout and observes a committed lost acknowledgement once', async () => {
    let row: unknown = null;
    let writes = 0;
    const request = vi.spyOn(axios, 'request').mockImplementation(async (config) => {
      expect(config.headers?.Authorization).toBe('Bearer account-token');
      expect(config.url?.startsWith(input.serverHttpBaseUrl)).toBe(true);
      if (config.url?.endsWith('/v1/account/encryption/currentness')) return response(createAccountEncryptionCurrentnessFixture());
      expect(config.url).toContain(WORKSPACE_EXECUTION_CONFIG_ROUTE_V1);
      expect(WorkspaceExecutionConfigReadRequestV1Schema.parse({ address: config.data && typeof config.data === 'object'
        && 'address' in config.data ? config.data.address : undefined }).address).toEqual(workspace);
      if (config.url?.endsWith('/read')) return response(row === null ? { status: 'absent' }
        : { status: 'present', revision: 1, content: row });
      writes++;
      row = WorkspaceExecutionConfigMutationRequestV1Schema.parse(config.data).content;
      throw new Error('committed then disconnected');
    });
    const client = await createAccountServerWorkspaceWorkerPreferenceClient(input);
    expect(client).not.toBeNull();
    const next = { ...preference, allowAdHoc: true };
    expect(await client!.set({ workspace, expectedRevision: 'absent', expected: { kind: 'absent' }, next }))
      .toEqual({ status: 'satisfied', preference: next, provenance: 'saved', revision: 1 });
    expect(row).toEqual({ t: 'plain', v: { ...next, services: {} } });
    expect(writes).toBe(1);
    expect(request.mock.calls.filter(([config]) => config.url?.endsWith('/mutate'))).toHaveLength(1);
  });

  it('withdraws late rows and prevents mutation after the captured credential retires', async () => {
    let current = true;
    let writes = 0;
    vi.spyOn(axios, 'request').mockImplementation(async (config) => {
      if (config.url?.endsWith('/v1/account/encryption/currentness')) return response(createAccountEncryptionCurrentnessFixture());
      if (config.url?.endsWith('/mutate')) writes++;
      current = false;
      return response({ status: 'present', revision: 1, content: { t: 'plain', v: { ...preference, allowAdHoc: true, services: {} } } });
    });
    const client = await createAccountServerWorkspaceWorkerPreferenceClient({ ...input, isCredentialCurrent: () => current });
    expect(await client!.get({ workspace })).toEqual({ status: 'unavailable' });
    expect(await client!.set({ workspace, expectedRevision: 'absent', expected: { kind: 'absent' }, next: preference }))
      .toEqual({ status: 'cancelled' });
    expect(writes).toBe(0);
  });

  it.each(['before rotation', 'after rotation'] as const)('opens preferences and derives Automation identity from Account custody %s', async state => {
    const incumbent: StoredCredentials = {
      token: input.token, encryption: { type: 'legacy', secret: new Uint8Array(32).fill(17) },
    };
    const incumbentMaterial = resolveCliAccountScopedCryptoMaterial(incumbent);
    if (!incumbentMaterial || incumbentMaterial.type === 'contentRoot') throw new Error('Expected predecessor key');
    const credentials: StoredCredentials = state === 'before rotation' ? incumbent : {
      token: input.token, encryption: {
        type: 'legacy', secret: new Uint8Array(32).fill(23), recoveryLocator: new Uint8Array(32).fill(31),
        legacyContentKey: resolveAccountContentSecretKey(incumbentMaterial),
      },
    };
    const content = sealWorkspaceExecutionConfigContentV1({
      rowId: buildWorkspaceExecutionConfigRowIdV1(workspace), mode: 'e2ee', writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), material: incumbentMaterial,
      value: { ...preference, services: {} }, randomBytes: size => new Uint8Array(size).fill(11),
    });
    const previous = createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee', material: incumbentMaterial });
    const contentKeyFingerprint = convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(previous.contentPublicKeyFingerprint);
    let rotatedCurrentness = {};
    if (state === 'after rotation') {
      const current = resolveCliAccountScopedCryptoMaterial(credentials);
      if (!current?.contentRoot) throw new Error('Expected rotated content root');
      const { publicKey, secretKey } = await createXWingDraft11Recipient(deriveAccountXWingSeedV1(current.contentRoot));
      secretKey.fill(0);
      rotatedCurrentness = { accountScopedWriteV2At: 1, rotatedContentKeyFingerprint: computeAccountEncryptionMigrateKeyFingerprintV1(publicKey) };
    }
    vi.spyOn(axios, 'request').mockImplementation(async config => {
      if (config.url?.endsWith('/v1/account/encryption/currentness')) return response(createAccountEncryptionCurrentnessFixture({
        mode: 'e2ee', contentKeyFingerprint, ...rotatedCurrentness,
      }));
      if (config.url?.endsWith('/read')) return response({ status: 'present', revision: 1, content });
      throw new Error(`Unexpected HTTP ${config.url}`);
    });
    const client = await createAccountServerWorkspaceWorkerPreferenceClient({ ...input, credentials });
    expect(client).not.toBeNull();
    expect(await client!.get({ workspace })).toMatchObject({ status: 'ready', preference });
    expect(createAutomationAccountEncryptionMaterialSnapshotV1(credentials)?.material)
      .toEqual(resolveCliAccountScopedCryptoMaterial(credentials));
  });

  it('refuses unknown Account mode and distinguishes absent preferences from locked E2EE content', async () => {
    const request = vi.spyOn(axios, 'request').mockResolvedValue(response({ mode: 'invalid', updatedAt: 1 }));
    expect(await createAccountServerWorkspaceWorkerPreferenceClient(input)).toBeNull();
    expect(request.mock.calls.every(([config]) => config.url?.endsWith('/v1/account/encryption/currentness'))).toBe(true);

    let row: unknown = { status: 'absent' };
    request.mockImplementation(async config => {
      if (config.url?.endsWith('/v1/account/encryption/currentness')) return response(createAccountEncryptionCurrentnessFixture({ mode: 'e2ee' }));
      if (config.url?.endsWith(`${WORKSPACE_EXECUTION_CONFIG_ROUTE_V1}/read`)) return response(row);
      throw new Error(`Unexpected HTTP ${config.url}`);
    });
    const client = await createAccountServerWorkspaceWorkerPreferenceClient(input);
    expect(await client!.get({ workspace })).toMatchObject({ status: 'ready', revision: 'absent', provenance: 'default' });
    row = { status: 'present', revision: 1, content: { t: 'encrypted', c: 'Y2lwaGVydGV4dA==' } };
    expect(await client!.get({ workspace })).toEqual({ status: 'locked' });
  });
});
