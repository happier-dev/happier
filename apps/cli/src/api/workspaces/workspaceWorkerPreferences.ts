import axios from '@/api/client/credentialAxios';
import type { ActionExecutorContext } from '@happier-dev/protocol';
import { createActionExecuteFailureError, isActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { ExternalActionHttpErrorSchema, projectExternalActionHttpFailureV1 } from '@happier-dev/protocol/actions/externalActionHttpError';
import { ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1, type AccountEncryptionCurrentnessResponse } from '@happier-dev/protocol/account/encryptionMode';
import { createWorkspaceExecutionConfigClientV1 } from '@happier-dev/protocol/workspaces/workspaceExecutionConfigClientV1';
import { WORKSPACE_EXECUTION_CONFIG_ROUTE_V1 } from '@happier-dev/protocol/workspaces/workspaceExecutionConfigRowV1';
import { fetchAccountEncryptionCurrentness } from '@/api/client/accountEncryptionCurrentness';
import { readAccountEncryptionCurrentnessForRead } from '@/api/client/accountEncryptionCurrentnessObservation';
import { resolveCliAccountContentStorageForIdentity } from '@/api/client/accountKvJsonTransport';
import { buildCurrentAccountStoredContentCompatibilityHttpHeaders } from '@/api/clientCompatibility/cliClientCompatibility';
import { getRandomBytes } from '@/api/encryption';
import type { StoredCredentials } from '@/persistence';
import { getActiveAccountSettingsSnapshotLifetimeToken } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import type { SavedSecretOperationContextV1 } from '@/settings/secrets/hydrateSavedSecretCatalog';

/** Finite Account/Home-bound row operation, using the incumbent credential lifetime and HTTP carrier. */
export async function createAccountServerWorkspaceWorkerPreferenceClient(input: Readonly<{
  token: string; credentials?: StoredCredentials; serverHttpBaseUrl: string; signal?: AbortSignal;
  context: ActionExecutorContext; actionId: string; isCredentialCurrent?: () => boolean | Promise<boolean>;
  operationContext?: SavedSecretOperationContextV1;
  /** Descriptive reads may borrow already-observed Account encryption currentness. */
  encryptionModeUsage?: 'identity' | 'fresh-authority';
  onRequestIssued?: () => void;
  resolveRequestHeaders(params: Readonly<{context: ActionExecutorContext; effectActionId: string; method: string; path: string; body?: unknown}>): Readonly<Record<string, string>> | null | Promise<Readonly<Record<string, string>> | null>;
}>): Promise<ReturnType<typeof createWorkspaceExecutionConfigClientV1> | null> {
  const lifetime = getActiveAccountSettingsSnapshotLifetimeToken();
  const isCurrent = async () => !input.signal?.aborted && (input.operationContext
    ? input.operationContext.credentials.token === input.token && input.operationContext.serverHttpBaseUrl === input.serverHttpBaseUrl
      && await input.operationContext.isCurrent()
    : lifetime === getActiveAccountSettingsSnapshotLifetimeToken())
    && (!input.isCredentialCurrent || await input.isCredentialCurrent());
  async function authorize(path: string, body?: unknown) {
    if (!await isCurrent()) throw new Error('workspace_execution_config_scope_retired');
    const method = body === undefined ? 'GET' : 'POST';
    // A replayed Project operation can be enclosed by the exact decision root;
    // preparation reads retain that admission rather than claiming another effect.
    const effectActionId = input.context.externalActionExecutionAuthorization?.binding.actionId ?? input.actionId;
    const headers = await input.resolveRequestHeaders({context: input.context, effectActionId, method, path, ...(body === undefined ? {} : {body})});
    if (!headers) throw new Error('workspace_execution_config_authorization_unavailable');
    if (!await isCurrent()) throw new Error('workspace_execution_config_scope_retired');
    return { ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(), ...headers };
  }
  async function request(path: string, body?: unknown, authorized?: Readonly<Record<string, string>>) {
    const method = body === undefined ? 'GET' : 'POST';
    const headers = authorized ?? await authorize(path, body);
    // Account currentness and CAS-preparation reads keep the Action effect pending.
    if (path === `${WORKSPACE_EXECUTION_CONFIG_ROUTE_V1}/mutate`
      || (input.actionId.endsWith('.get') && path === `${WORKSPACE_EXECUTION_CONFIG_ROUTE_V1}/read`)) {
      input.onRequestIssued?.();
    }
    const response = await axios.request<unknown>({ method, url: `${input.serverHttpBaseUrl}${path}`,
      headers: {...headers, 'Content-Type': 'application/json'}, ...(body === undefined ? {} : {data: body}),
      signal: input.signal, validateStatus: () => true });
    return response;
  }
  if (!await isCurrent()) return null;
  const credentials = input.credentials?.token === input.token ? input.credentials : { token: input.token, encryption: null };
  let currentness: AccountEncryptionCurrentnessResponse;
  let authorizationHeaders: Readonly<Record<string, string>>;
  try {
    authorizationHeaders = await authorize(ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1);
    const read = { token: input.token, credentials, serverBaseUrl: input.serverHttpBaseUrl, signal: input.signal,
      allowCredentialRecovery: false };
    currentness = input.encryptionModeUsage === 'identity'
      ? await readAccountEncryptionCurrentnessForRead({ ...read,
        authorizationHeaders })
      : await fetchAccountEncryptionCurrentness({ ...read, request: () => request(ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1, undefined, authorizationHeaders) });
  } catch (error) {
    if (isActionExecuteFailure(error)) throw error;
    return null;
  }
  if (!await isCurrent()) return null;
  const admitted = await resolveCliAccountContentStorageForIdentity({ currentness, credentials,
    predecessor: 'read', signal: input.signal,
    ...(!input.context.externalActionCredential && !input.context.externalActionExecutionAuthorization
      && new Headers(authorizationHeaders).get('authorization') === `Bearer ${input.token}`
      ? { predecessorHistoryHome: { serverBaseUrl: input.serverHttpBaseUrl, authorizationHeaders } } : {}),
  }).catch(() => null);
  if (!await isCurrent()) return null;
  const rowRequest = async (path: string, body: unknown) => {
    const response = await request(path, body);
    if (response.status === 401 || response.status === 403) {
      const refusal = ExternalActionHttpErrorSchema.safeParse(response.data);
      if (refusal.success) {
        throw createActionExecuteFailureError({ ...projectExternalActionHttpFailureV1(refusal.data), effectAttempted: false });
      }
    }
    if (response.status < 200 || (response.status >= 300 && response.status !== 409)) throw new Error(`workspace_execution_config_http_${response.status}`);
    return response.data;
  };
  const crypto = admitted
    ? { mode: admitted.mode, material: admitted.material, writePolicy: admitted.admittedWritePolicy,
      readPredecessorHistory: admitted.readPredecessorHistory, randomBytes: getRandomBytes }
    : currentness.mode === 'plain' ? { mode: 'plain' as const, material: null } : { mode: 'e2ee' as const, material: null };
  return createWorkspaceExecutionConfigClientV1({ ...crypto, isCurrent, signal: input.signal,
    transport: { read: (body) => rowRequest(`${WORKSPACE_EXECUTION_CONFIG_ROUTE_V1}/read`, body),
      mutate: (body) => rowRequest(`${WORKSPACE_EXECUTION_CONFIG_ROUTE_V1}/mutate`, body) },
  });
}
