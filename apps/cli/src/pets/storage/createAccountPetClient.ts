import { randomBytes } from 'node:crypto';

import { AccountPetCreateResponseV1Schema } from '@happier-dev/protocol/pets/accountLibrary';
import { validateAccountPetCreateRequestV1 } from '@happier-dev/protocol/pets/accountPetCreateValidation';
import { createAccountPetLibraryReaderV1, sealAccountPetPackageV1 } from '@happier-dev/protocol/pets/accountPetEncryptionV1';
import type { AccountPetCreateRequestV1, AccountPetCreateResponseV1 } from '@happier-dev/protocol';

import { fetchWithConfiguredHomeTransport } from '@/utils/proxy/resolveHomeTransportForUrl';
import { resolveServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { resolveCliAccountContentStorageWithPredecessorHome } from '@/api/client/accountKvJsonTransport';
import { readStoredCredentials, type StoredCredentials } from '@/persistence';
import { buildCurrentAccountStoredContentCompatibilityHttpHeaders } from '@/api/clientCompatibility/cliClientCompatibility';
import { inspectPetAtlasForAccountUpload } from '../validation/validatePetAtlas';

type AccountPetFetch = (url: string, init: RequestInit) => Promise<Response>;

const ACCOUNT_PETS_PATH = '/v1/account/pets';
const ACCOUNT_ENCRYPTION_PATH = '/v1/account/encryption';

function buildServerUrl(serverUrl: string, path: string): string {
  return `${serverUrl.replace(/\/+$/, '')}${path}`;
}

function failure(errorCode: 'internal_error' | 'invalid_request', error: string): AccountPetCreateResponseV1 {
  return { ok: false, errorCode, error };
}

/** Persisted Account mode decides whether the package travels for Home validation or sealed. */
async function resolveAccountPetWriteMode(input: Readonly<{
  credentials: StoredCredentials;
  serverUrl: string;
  fetcher: AccountPetFetch;
  headers: Record<string, string>;
}>) {
  const get = async (path: string) => {
    const response = await input.fetcher(buildServerUrl(input.serverUrl, path), { method: 'GET', headers: input.headers });
    return { status: response.status, data: await response.json().catch(() => null) };
  };
  return await resolveCliAccountContentStorageWithPredecessorHome({
    token: input.credentials.token, credentials: input.credentials, serverBaseUrl: input.serverUrl,
    request: () => get(`${ACCOUNT_ENCRYPTION_PATH}/currentness`), requestMode: () => get(ACCOUNT_ENCRYPTION_PATH),
  });
}

export async function createAccountPetViaActiveServer(
  request: AccountPetCreateRequestV1,
  deps: Readonly<{
    serverUrl?: string;
    readCredentials?: () => Promise<StoredCredentials | null>;
    fetcher?: AccountPetFetch;
  }> = {},
): Promise<AccountPetCreateResponseV1> {
  const credentials = await (deps.readCredentials ?? readStoredCredentials)();
  if (!credentials) {
    return failure('internal_error', 'Account credentials are unavailable.');
  }
  const fetcher = deps.fetcher ?? fetchWithConfiguredHomeTransport;
  const serverUrl = deps.serverUrl ?? resolveServerHttpBaseUrl();
  const headers = {
    ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(),
    Authorization: `Bearer ${credentials.token}`,
  };

  let account: Awaited<ReturnType<typeof resolveAccountPetWriteMode>> | null;
  try {
    account = await resolveAccountPetWriteMode({ credentials, serverUrl, fetcher, headers });
  } catch {
    account = null;
  }
  if (!account) return failure('internal_error', 'Account encryption mode or material is unavailable.');

  let body: unknown = request;
  if (account.mode === 'e2ee') {
    if (!account.material) return failure('internal_error', 'Account encryption mode or material is unavailable.');
    // The Home sees only ciphertext for an E2EE Account, so the package is admitted here first.
    const validated = await validateAccountPetCreateRequestV1(request, { inspectAtlas: inspectPetAtlasForAccountUpload });
    if (!validated.ok) return failure('invalid_request', `Account pet package is invalid (${validated.reason}).`);
    const sealed = sealAccountPetPackageV1({ validated, material: account.material, writePolicy: account.admittedWritePolicy, randomBytes: length => new Uint8Array(randomBytes(length)) });
    if (!sealed.ok) return failure('invalid_request', `Account pet package is invalid (${sealed.reason}).`);
    body = sealed.request;
  }

  const response = await fetcher(buildServerUrl(serverUrl, ACCOUNT_PETS_PATH), {
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });

  const raw = await response.json().catch(() => null);
  const parsed = AccountPetCreateResponseV1Schema.safeParse(raw);
  if (!parsed.success) return failure('internal_error', 'Account pet upload response was invalid.');
  if (!parsed.data.ok) return parsed.data;
  // Importers receive the opened entry; an unopenable sealed response never becomes plaintext.
  const openMode = account.mode === 'plain' ? { mode: 'plain' as const }
    : account.material ? { mode: 'e2ee' as const, material: account.material } : null;
  if (!openMode) return failure('internal_error', 'Account pet upload response could not be opened.');
  const reader = createAccountPetLibraryReaderV1(openMode, account.readPredecessorHistory);
  try {
    const pet = await reader.openEntry(parsed.data.pet);
    if (!pet) return failure('internal_error', 'Account pet upload response could not be opened.');
    return { ...parsed.data, pet };
  } finally { reader.dispose(); }
}
