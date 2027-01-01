import { AccountModeDowngradeUnverifiedError, admitOwnItemPlainMode } from '@happier-dev/sync-client/account/accountModeAdmission';
import { createTaskResourceClientV1, TaskResourceClientErrorV1, type TaskResourceClientOptionsV1 } from '@happier-dev/protocol/todos/todoActionOperationsV1';
import { readAccountE2eeCustody, type StoredCredentials } from '@/persistence';
import { fetchServerFeaturesSnapshot, readServerIdentityIdFromFeaturesSnapshot } from '@/features/serverFeaturesClient';
import axios from './credentialAxios';
import { buildCurrentAccountStoredContentCompatibilityHttpHeaders } from '@/api/clientCompatibility/cliClientCompatibility';
import { createCliAccountKvCipher, resolveCliAccountContentStorageContext } from './accountKvJsonTransport';
import { decodeBase64, encodeBase64, getRandomBytes, encryptWithDataKey, decryptWithDataKeyResult } from '@/api/encryption';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { openResourceDataKey, readOwnAccountXWingPublicKey, ResourceDataKeyUnavailableError, type ResourceDataKeyHistory } from '@/api/encryption/resourceDataKey';

export function createCliTaskResourceOptions(params: Readonly<{
  credentials: StoredCredentials; accountId: string; serverBaseUrl: string; requireCurrent: () => void; signal?: AbortSignal;
  readHistory?: ResourceDataKeyHistory;
  resolveAuthorizationHeaders: (request: Readonly<{ method: string; path: string; body?: unknown }>) => Readonly<Record<string, string>> | null | Promise<Readonly<Record<string, string>> | null>;
}>): TaskResourceClientOptionsV1 {
  const base = params.serverBaseUrl.replace(/\/+$/, '');
  const headers = async (request: Readonly<{ method: string; path: string; body?: unknown }>) => {
    params.requireCurrent();
    const value = await params.resolveAuthorizationHeaders(request);
    if (!value) throw Object.assign(new Error('not_authenticated'), { code: 'not_authenticated' });
    return value;
  };
  const open = async (ciphertext: string, key: Uint8Array) => {
    const result = decryptWithDataKeyResult(decodeBase64(ciphertext), key);
    if (result.status !== 'authenticated') throw Object.assign(new Error('task_content_invalid'), { code: 'task_content_invalid' });
    return result.value;
  };
  const seal = async (value: unknown, key: Uint8Array) => encodeBase64(encryptWithDataKey(value, key));
  const readHistory = params.readHistory;
  const accountHistory = readHistory ? {
    read: async () => {
      const history = await readHistory.read();
      if (!history) throw new ResourceDataKeyUnavailableError();
      return history;
    },
  } : null;
  // This adapter lives for one captured Action; identity admission is shared across its rows.
  let identityAdmission: ReturnType<typeof resolveCliAccountContentStorageContext> | undefined;
  const accountCipher = async (usage: 'identity' | 'fresh-authority') => {
    const readContext = async () => resolveCliAccountContentStorageContext({ credentials: params.credentials, serverBaseUrl: base,
      signal: params.signal, usage, shouldContinue: () => { params.requireCurrent(); return true; },
      authorizationHeaders: { ...await headers({ method: 'GET', path: '/v1/account/encryption/currentness' }),
        ...buildCurrentAccountStoredContentCompatibilityHttpHeaders() } });
    const admitted = await (usage === 'identity' ? identityAdmission ??= readContext() : readContext());
    if (admitted.mode !== 'e2ee') throw Object.assign(new Error('task_encryption_mode_mismatch'), { code: 'task_encryption_mode_mismatch' });
    return createCliAccountKvCipher(admitted, usage === 'identity' ? accountHistory : null);
  };
  return {
    accountId: params.accountId, contentKeyWithheld: !params.credentials.encryption,
    requireCurrent: params.requireCurrent, signal: params.signal,
    admitPlainItem: own => {
      try { admitOwnItemPlainMode({ own: own && params.accountId === readAccountIdFromToken(params.credentials.token),
        custody: readAccountE2eeCustody(params.credentials) }); }
      catch (error) {
        if (error instanceof AccountModeDowngradeUnverifiedError) throw new TaskResourceClientErrorV1(error.code);
        throw error;
      }
    },
    readHomeId: async () => readServerIdentityIdFromFeaturesSnapshot(await fetchServerFeaturesSnapshot({
      serverUrl: base, signal: params.signal,
    })),
    crypto: {
      randomBytes: getRandomBytes, open, seal,
      openAccount: async ciphertext => {
        const cipher = await accountCipher('identity');
        params.requireCurrent();
        return await cipher.open(ciphertext);
      },
      sealAccount: async value => (await accountCipher('fresh-authority')).sealEncrypted(value),
      openKey: async dataEncryptionKey => (await openResourceDataKey({ credentials: params.credentials, mode: 'e2ee',
        dataEncryptionKey, purpose: 'task', history: params.readHistory })).dataKey,
      readOwnXWingPublicKey: () => readOwnAccountXWingPublicKey(params.credentials),
    },
    request: async request => {
      const response = await axios.request<unknown>({ method: request.method, url: `${base}${request.path}`, data: request.body,
        headers: await headers(request), signal: params.signal, validateStatus: () => true });
      params.requireCurrent();
      return { status: response.status, body: response.data };
    },
  };
}
export function createCliTaskResourceClient(params: Parameters<typeof createCliTaskResourceOptions>[0]) {
  return createTaskResourceClientV1(createCliTaskResourceOptions(params));
}
